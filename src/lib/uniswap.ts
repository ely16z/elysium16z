// Uniswap v3 client for Autopilot — Quoter + Router with fee-tier fallback
// (spec §6). The QuoteClient is injectable so unit tests need no live pool;
// the live-network client is a thin wrapper over `publicClient()` that keeps
// the ABI in one place. Router calldata is a pure encode — no I/O.
import { encodeFunctionData, type PublicClient } from "viem";
import { UNISWAP_QUOTER, UNISWAP_ROUTER } from "./chain";
import { publicClient } from "./rpc";

export type FeeTier = 500 | 3000 | 10000;
export type Quote = { amountOut: bigint; feeTier: FeeTier; blockNumber: bigint };

const QUOTER_ABI = [
  {
    name: "quoteExactInputSingle",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      {
        name: "params",
        type: "tuple",
        components: [
          { name: "tokenIn", type: "address" },
          { name: "tokenOut", type: "address" },
          { name: "amountIn", type: "uint256" },
          { name: "fee", type: "uint24" },
          { name: "sqrtPriceLimitX96", type: "uint160" },
        ],
      },
    ],
    outputs: [
      { name: "amountOut", type: "uint256" },
      { name: "sqrtPriceX96After", type: "uint160" },
      { name: "initializedTicksCrossed", type: "uint32" },
      { name: "gasEstimate", type: "uint256" },
    ],
  },
] as const;

const ROUTER_ABI = [
  {
    name: "exactInputSingle",
    type: "function",
    stateMutability: "payable",
    inputs: [
      {
        name: "params",
        type: "tuple",
        components: [
          { name: "tokenIn", type: "address" },
          { name: "tokenOut", type: "address" },
          { name: "fee", type: "uint24" },
          { name: "recipient", type: "address" },
          { name: "amountIn", type: "uint256" },
          { name: "amountOutMinimum", type: "uint256" },
          { name: "sqrtPriceLimitX96", type: "uint160" },
        ],
      },
    ],
    outputs: [{ name: "amountOut", type: "uint256" }],
  },
] as const;

export type QuoteClient = {
  quoteExactInputSingle(p: {
    tokenIn: `0x${string}`;
    tokenOut: `0x${string}`;
    amountIn: bigint;
    fee: FeeTier;
  }): Promise<Quote>;
};

/** Live-network QuoteClient using a shared publicClient. */
export function makeQuoteClient(client: PublicClient = publicClient()): QuoteClient {
  return {
    async quoteExactInputSingle({ tokenIn, tokenOut, amountIn, fee }) {
      // QuoterV2's quote functions are non-view: use simulateContract (eth_call).
      const { result } = await client.simulateContract({
        address: UNISWAP_QUOTER,
        abi: QUOTER_ABI,
        functionName: "quoteExactInputSingle",
        args: [{ tokenIn, tokenOut, amountIn, fee, sqrtPriceLimitX96: 0n }],
      });
      const [amountOut] = result as unknown as [bigint, bigint, number, bigint];
      const blockNumber = await client.getBlockNumber();
      return { amountOut, feeTier: fee, blockNumber };
    },
  };
}

/** Try tiers in order; return the first tier whose pool answers with a non-zero quote. */
export async function quote(
  tokenIn: `0x${string}`,
  tokenOut: `0x${string}`,
  amountIn: bigint,
  tiers: readonly FeeTier[],
  qc: QuoteClient = makeQuoteClient(),
): Promise<Quote | null> {
  for (const fee of tiers) {
    try {
      const q = await qc.quoteExactInputSingle({ tokenIn, tokenOut, amountIn, fee });
      if (q.amountOut > 0n) return q;
    } catch {
      // no pool at this tier or the pool reverted — try the next
    }
  }
  return null;
}

/** SwapRouter02.exactInputSingle calldata; `recipient` is who receives `tokenOut`. */
export function buildExactInputSingleCalldata(p: {
  tokenIn: `0x${string}`;
  tokenOut: `0x${string}`;
  fee: FeeTier;
  recipient: `0x${string}`;
  amountIn: bigint;
  amountOutMinimum: bigint;
  sqrtPriceLimitX96?: bigint;
}): `0x${string}` {
  return encodeFunctionData({
    abi: ROUTER_ABI,
    functionName: "exactInputSingle",
    args: [{ ...p, sqrtPriceLimitX96: p.sqrtPriceLimitX96 ?? 0n }],
  });
}

export const ROUTER_ADDRESS = UNISWAP_ROUTER;
