import { describe, expect, it } from "vitest";
import { buildExactInputSingleCalldata, quote, type QuoteClient } from "@/lib/uniswap";

const USDC = "0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65" as const;
const AAPL = "0x0000000000000000000000000000000000000a11" as const;

function fake(quotes: Partial<Record<500 | 3000 | 10000, bigint>>): QuoteClient & { calls: number[] } {
  const calls: number[] = [];
  return {
    calls,
    quoteExactInputSingle: async ({ fee }) => {
      calls.push(fee);
      const v = quotes[fee as 500 | 3000 | 10000];
      if (v === undefined) throw new Error("no pool");
      return { amountOut: v, feeTier: fee as 500 | 3000 | 10000, blockNumber: 100n };
    },
  };
}

describe("quote", () => {
  it("returns the first non-zero, non-reverting tier and stops there", async () => {
    const c = fake({ 3000: 10n, 500: 20n });
    const q = await quote(USDC, AAPL, 1_000_000n, [3000, 500, 10000], c);
    expect(q?.amountOut).toBe(10n);
    expect(c.calls).toEqual([3000]);
  });

  it("falls through zero and reverts to the next tier", async () => {
    const c = fake({ 500: 0n, 3000: 5n }); // no 500 pool at all is the same as revert
    const q = await quote(USDC, AAPL, 1n, [500, 3000, 10000], c);
    expect(q?.amountOut).toBe(5n);
    expect(c.calls).toEqual([500, 3000]);
  });

  it("returns null when every tier fails", async () => {
    const c = fake({});
    expect(await quote(USDC, AAPL, 1n, [500, 3000, 10000], c)).toBeNull();
    expect(c.calls).toEqual([500, 3000, 10000]);
  });
});

describe("buildExactInputSingleCalldata", () => {
  it("encodes SwapRouter02.exactInputSingle for the given params", () => {
    const data = buildExactInputSingleCalldata({
      tokenIn: USDC,
      tokenOut: AAPL,
      fee: 3000,
      recipient: AAPL,
      amountIn: 1_000_000n,
      amountOutMinimum: 980_000n,
      sqrtPriceLimitX96: 0n,
    });
    expect(data.startsWith("0x04e45aaf")).toBe(true); // exactInputSingle selector
    expect(data.length).toBeGreaterThan(200);
  });
});
