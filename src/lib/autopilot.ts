// Autopilot composition — assembles Task 2's Uniswap client, Task 5's swap
// signer, and the canonical whitelist (spec §12) into the three pure entry
// points the trade route uses: `prepare` (quote + slippage math),
// `dryRun` (prepare + cap headroom, no signing), and `execute` (prepare +
// signer call). All side effects live in the injected ctx — this module
// touches neither the database nor the RPC directly, so unit tests need no
// fixtures beyond a fake QuoteClient.
import type { User } from "@prisma/client";
import { TRADEABLE, USDC, USDC_DECIMALS, type TradeableAsset } from "./chain";
import { ApiError } from "./http";
import { quote as runQuote, type FeeTier, type Quote, type QuoteClient } from "./uniswap";
import type { AgentSwapParams, AgentSwapResult } from "./agentSigner";

export type Side = "buy" | "sell";

export type PrepareInput = {
  /** Ticker — must resolve in the whitelist (spec §12). */
  asset: string;
  side: Side;
  /** USDC micro-amount for a buy (input) or sell target size (not used). */
  amountUSDC?: bigint;
  /** Asset base-unit amount for a sell (input). */
  amountAsset?: bigint;
  /** 0..500 bps, default 200 (spec §5). */
  slippageBps?: number;
};

export type Prepared = {
  asset: TradeableAsset;
  side: Side;
  tokenIn: `0x${string}`;
  tokenOut: `0x${string}`;
  amountIn: bigint;
  quote: Quote;
  amountOutMinimum: bigint;
  slippageBps: number;
  /** USDC-denominated basis for cap accounting. */
  usdgEquivalentMicro: bigint;
};

/** Everything `prepare` / `dryRun` needs — pure IO seams. */
export type AutopilotCtx = {
  agent: User;
  quoter: QuoteClient;
  /** Optional test override; defaults to the canonical whitelist. */
  tradeable?: readonly TradeableAsset[];
};

/** Extra IO for the write path — the signer is what actually broadcasts. */
export type ExecuteCtx = AutopilotCtx & {
  signer: (params: AgentSwapParams) => Promise<AgentSwapResult>;
};

export type DryRunResult = {
  quote: Quote;
  feeTier: FeeTier;
  amountOutMinimum: bigint;
  slippageBps: number;
  capHeadroom: bigint;
  /** Placeholder — spec §5 lists gasEstimate; on-chain estimate lands with Task 8. */
  gasEstimate: bigint | null;
};

export type ExecuteResult = {
  transferId: string;
  txHash: `0x${string}`;
  quote: Quote;
  feeTier: FeeTier;
  slippageBps: number;
  amountOutMinimum: bigint;
  outputAmountMicro: bigint | null;
};

const DEFAULT_SLIPPAGE_BPS = 200;
const MAX_SLIPPAGE_BPS = 500;

/** Parse a decimal-string amount into base units, given the token's decimals. */
export function parseTokenAmount(input: string, decimals: number): bigint {
  const s = input.trim();
  if (!/^\d+(\.\d+)?$/.test(s)) throw new ApiError(400, "INVALID_AMOUNT", `invalid amount: "${input}"`);
  const [whole, frac = ""] = s.split(".");
  if (frac.length > decimals) {
    throw new ApiError(400, "INVALID_AMOUNT", `amount has more than ${decimals} decimal places`);
  }
  const scale = 10n ** BigInt(decimals);
  const wholePart = BigInt(whole) * scale;
  const fracPart = BigInt(frac.padEnd(decimals, "0") || "0");
  return wholePart + fracPart;
}

/** Resolve a ticker against the whitelist (spec §12). Case-sensitive by design. */
export function resolveAsset(ticker: string, list: readonly TradeableAsset[] = TRADEABLE): TradeableAsset {
  const asset = list.find((a) => a.ticker === ticker);
  if (!asset) throw new ApiError(400, "UNKNOWN_ASSET", `unknown tradeable asset: ${ticker}`);
  return asset;
}

function clampSlippage(bps: number | undefined): number {
  const v = bps ?? DEFAULT_SLIPPAGE_BPS;
  if (!Number.isInteger(v) || v < 0) {
    throw new ApiError(400, "BAD_SLIPPAGE", "slippage bps must be a non-negative integer");
  }
  if (v > MAX_SLIPPAGE_BPS) {
    throw new ApiError(400, "BAD_SLIPPAGE", `slippage bps cannot exceed ${MAX_SLIPPAGE_BPS} (5%)`);
  }
  return v;
}

/** Choose amount + tokenIn/tokenOut from side + whichever amount* was given. */
export function normaliseAmounts(
  input: PrepareInput,
  asset: TradeableAsset,
): { amountIn: bigint; tokenIn: `0x${string}`; tokenOut: `0x${string}` } {
  const hasUsdg = input.amountUSDC !== undefined && input.amountUSDC !== null;
  const hasAsset = input.amountAsset !== undefined && input.amountAsset !== null;
  if (hasUsdg && hasAsset) {
    throw new ApiError(400, "BAD_AMOUNT", "provide exactly one of amountUSDC or amountAsset");
  }
  if (!hasUsdg && !hasAsset) {
    throw new ApiError(400, "BAD_AMOUNT", "provide amountUSDC or amountAsset");
  }
  if (input.side === "buy") {
    if (!hasUsdg) throw new ApiError(400, "BAD_AMOUNT", "a buy must specify amountUSDC");
    const amt = input.amountUSDC!;
    if (amt <= 0n) throw new ApiError(400, "INVALID_AMOUNT", "amount must be positive");
    return { amountIn: amt, tokenIn: USDC, tokenOut: asset.address };
  }
  // sell
  if (!hasAsset) throw new ApiError(400, "BAD_AMOUNT", "a sell must specify amountAsset");
  const amt = input.amountAsset!;
  if (amt <= 0n) throw new ApiError(400, "INVALID_AMOUNT", "amount must be positive");
  return { amountIn: amt, tokenIn: asset.address, tokenOut: USDC };
}

/** Whitelist lookup → quote → slippage math. No DB, no signing. */
export async function prepare(input: PrepareInput, ctx: AutopilotCtx): Promise<Prepared> {
  const asset = resolveAsset(input.asset, ctx.tradeable);
  const { amountIn, tokenIn, tokenOut } = normaliseAmounts(input, asset);
  const slippageBps = clampSlippage(input.slippageBps);
  const q = await runQuote(tokenIn, tokenOut, amountIn, asset.feeTiers, ctx.quoter);
  if (!q) {
    throw new ApiError(400, "NO_ROUTE", `no Uniswap v3 pool for ${asset.ticker} across the whitelisted fee tiers`);
  }
  const amountOutMinimum = (q.amountOut * BigInt(10_000 - slippageBps)) / 10_000n;
  const usdgEquivalentMicro = input.side === "buy" ? amountIn : q.amountOut;
  return {
    asset,
    side: input.side,
    tokenIn,
    tokenOut,
    amountIn,
    quote: q,
    amountOutMinimum,
    slippageBps,
    usdgEquivalentMicro,
  };
}

/** Preview: what a signed swap would look like right now. Writes nothing. */
export async function dryRun(
  input: PrepareInput,
  ctx: AutopilotCtx & { spent24h?: bigint },
): Promise<DryRunResult> {
  const prep = await prepare(input, ctx);
  const spent = ctx.spent24h ?? 0n;
  const daily = ctx.agent.dailyLimit ?? 0n;
  const raw = daily - spent - prep.usdgEquivalentMicro;
  const capHeadroom = raw > 0n ? raw : 0n;
  return {
    quote: prep.quote,
    feeTier: prep.quote.feeTier,
    amountOutMinimum: prep.amountOutMinimum,
    slippageBps: prep.slippageBps,
    capHeadroom,
    gasEstimate: null,
  };
}

/** Fire the signer. Any cap / balance / slippage error propagates as ApiError. */
export async function execute(prep: Prepared, ctx: ExecuteCtx): Promise<ExecuteResult> {
  const { transferId, txHash, outputAmountMicro } = await ctx.signer({
    agentId: ctx.agent.id,
    side: prep.side,
    asset: prep.asset,
    tokenIn: prep.tokenIn,
    tokenOut: prep.tokenOut,
    amountIn: prep.amountIn,
    amountOutMinimum: prep.amountOutMinimum,
    quoteAmountOut: prep.quote.amountOut,
    feeTier: prep.quote.feeTier,
    usdgEquivalentMicro: prep.usdgEquivalentMicro,
    slippageBps: prep.slippageBps,
  });
  return {
    transferId,
    txHash,
    quote: prep.quote,
    feeTier: prep.quote.feeTier,
    slippageBps: prep.slippageBps,
    amountOutMinimum: prep.amountOutMinimum,
    outputAmountMicro,
  };
}

/** USDC has 6dp; re-exported so callers can share a single source. */
export const USDC_MICRO_DECIMALS = USDC_DECIMALS;
