import { ERC20_ABI } from "@/lib/chain";
import { ethBalance, usdgBalance } from "@/lib/erc20";
import { ethUsd } from "@/lib/gecko";
import { rejectAgentBearer, requireHuman } from "@/lib/guards";
import { handler, json } from "@/lib/http";
import { getStockAssets } from "@/lib/rhj";
import { publicClient } from "@/lib/rpc";

// Live balances for the signed-in human: USDC, gas HYPE, and read-only
// Stock Token holdings from the canonical registry.
export const GET = handler(async (req) => {
  rejectAgentBearer(req);
  const { user } = await requireHuman(req);
  const address = user.address as `0x${string}`;

  const [usdgMicro, ethWei, ethQuote, assets] = await Promise.all([
    usdgBalance(address),
    ethBalance(address),
    ethUsd(),
    getStockAssets().catch(() => []),
  ]);

  type Holding = { symbol: string; name: string; address: string; balance: string; usd: number | null };
  let stocks: Holding[] = [];
  if (assets.length > 0) {
    const client = publicClient();
    const balances = await client.multicall({
      contracts: assets.map((a) => ({
        address: a.address,
        abi: ERC20_ABI,
        functionName: "balanceOf" as const,
        args: [address] as const,
      })),
      allowFailure: true,
    });
    const held = assets
      .map((a, i) => ({ asset: a, raw: balances[i].status === "success" ? (balances[i].result as bigint) : 0n }))
      .filter((h) => h.raw > 0n);
    if (held.length > 0) {
      const decimals = await client.multicall({
        contracts: held.map((h) => ({
          address: h.asset.address,
          abi: ERC20_ABI,
          functionName: "decimals" as const,
        })),
        allowFailure: true,
      });
      stocks = held.map((h, i) => {
        const dec = decimals[i].status === "success" ? Number(decimals[i].result) : 18;
        const units = Number(h.raw) / 10 ** dec; // display only — never money math
        return {
          symbol: h.asset.symbol,
          name: h.asset.name,
          address: h.asset.address,
          balance: units.toLocaleString("en-US", { maximumFractionDigits: 6 }),
          usd: h.asset.usdMid !== null ? units * h.asset.usdMid : null,
        };
      });
    }
  }

  return json({
    address,
    usdgMicro: usdgMicro.toString(),
    ethWei: ethWei.toString(),
    usdgUsd: Number(usdgMicro) / 1e6, // USDC ≈ $1; display only
    ethUsd: ethQuote !== null ? (Number(ethWei) / 1e18) * ethQuote : null,
    stocks,
  });
});
