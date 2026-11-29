// GET /api/agent/holdings — chain-read balances for the authenticated agent
// (spec §5, §3). USDC plus every whitelisted stock the agent actually holds,
// each row marked to market against the same RHJ price feed the landing
// token card reads. Zero-balance whitelist tokens are omitted; USDC stays
// (it is the pair token — Autopilot's UI wants to see the trading balance
// even when it is empty).
//
// Not persisted: one Multicall3 round trip per request, same shape as the
// sweep in agentSigner.ts (spec §9). A chain failure surfaces as 502
// CHAIN_UNAVAILABLE — the RHJ feed is best-effort so a missing price only
// nulls the affected row.
//
// Feature-gated at the boundary per spec §8: 404 when NEXT_PUBLIC_FEATURES
// does not list "autopilot". Auth mirrors /api/agent/trade — Bearer key.
import { getAddress } from "viem";
import { ERC20_ABI, TRADEABLE, USDC, USDC_DECIMALS } from "@/lib/chain";
import { isEnabled } from "@/lib/features";
import { requireAgentOrOwner } from "@/lib/guards";
import { ApiError, handler, json } from "@/lib/http";
import { getStockAssets as realGetStockAssets, type StockAsset } from "@/lib/rhj";
import { publicClient } from "@/lib/rpc";

export type HoldingsDeps = {
  getStockAssets: () => Promise<StockAsset[]>;
  /** One Multicall3 batch: `balanceOf(address)` on every token in order. */
  getTokenBalances: (address: `0x${string}`, tokens: readonly `0x${string}`[]) => Promise<bigint[]>;
};

async function liveTokenBalances(
  address: `0x${string}`,
  tokens: readonly `0x${string}`[],
): Promise<bigint[]> {
  if (tokens.length === 0) return [];
  const results = await publicClient().multicall({
    contracts: tokens.map((t) => ({
      address: t,
      abi: ERC20_ABI,
      functionName: "balanceOf" as const,
      args: [getAddress(address)] as const,
    })),
    allowFailure: true,
  });
  return results.map((r) => (r.status === "success" ? (r.result as bigint) : 0n));
}

// Test-only injection surface. Production uses live RHJ + Multicall3.
const testHolder: { override: HoldingsDeps | null } = { override: null };
export function _injectForTests(injection: HoldingsDeps | null): void {
  testHolder.override = injection;
}

export const GET = handler(async (req) => {
  if (!isEnabled("autopilot")) throw new ApiError(404, "NOT_FOUND", "not found");
  const url = new URL(req.url);
  const { agent } = await requireAgentOrOwner(req, url.searchParams.get("agentId"));

  const deps: HoldingsDeps =
    testHolder.override ?? { getStockAssets: realGetStockAssets, getTokenBalances: liveTokenBalances };

  const address = agent.address as `0x${string}`;
  // USDC first, then the whitelist in canonical order — the caller decodes
  // by position; tests pin the same order.
  const tokens: readonly `0x${string}`[] = [USDC, ...TRADEABLE.map((a) => a.address)];

  let balances: bigint[];
  try {
    balances = await deps.getTokenBalances(address, tokens);
  } catch (e) {
    console.error("[/api/agent/holdings] multicall failed", e);
    throw new ApiError(502, "CHAIN_UNAVAILABLE", "could not read balances from the chain");
  }

  // RHJ is best-effort; a missing feed leaves every stock valueUSDC null.
  const stocks = await deps.getStockAssets().catch((e) => {
    console.error("[/api/agent/holdings] rhj feed unavailable", e);
    return [] as StockAsset[];
  });
  const priceByTicker = new Map<string, number>();
  for (const s of stocks) {
    if (s.usdMid !== null && Number.isFinite(s.usdMid) && s.usdMid > 0) {
      priceByTicker.set(s.symbol.toUpperCase(), s.usdMid);
    }
  }

  const holdings: {
    ticker: string;
    address: string;
    amount: string;
    valueUSDC: number | null;
  }[] = [];

  // USDC is always emitted so the UI can render a "spendable" row even at 0.
  // Display math is float on purpose — value is never used for on-chain math.
  const usdgAmount = balances[0] ?? 0n;
  holdings.push({
    ticker: "USDC",
    address: USDC,
    amount: usdgAmount.toString(),
    valueUSDC: Number(usdgAmount) / 10 ** USDC_DECIMALS,
  });

  for (let i = 0; i < TRADEABLE.length; i++) {
    const asset = TRADEABLE[i];
    const raw = balances[i + 1] ?? 0n;
    if (raw <= 0n) continue;
    const price = priceByTicker.get(asset.ticker.toUpperCase()) ?? null;
    const units = Number(raw) / 10 ** asset.decimals; // display only
    holdings.push({
      ticker: asset.ticker,
      address: asset.address,
      amount: raw.toString(),
      valueUSDC: price !== null ? units * price : null,
    });
  }

  return json({ address, holdings });
});
