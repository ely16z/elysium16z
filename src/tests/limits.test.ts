import { describe, expect, it } from "vitest";
import { checkSpend, type SpendInput } from "@/lib/limits";

const base: SpendInput = {
  amountMicro: 1_000_000n, // 1 USDC
  perTxLimitMicro: 5_000_000n, // 5
  dailyLimitMicro: 10_000_000n, // 10
  spent24hMicro: 0n,
  balanceMicro: 100_000_000n, // 100
  paused: false,
  revoked: false,
};

describe("checkSpend", () => {
  it("allows a normal spend", () => {
    expect(checkSpend(base)).toEqual({ ok: true });
  });

  it("revoked wins over everything", () => {
    const r = checkSpend({ ...base, revoked: true, paused: true, amountMicro: 0n });
    expect(r).toEqual({ ok: false, code: "REVOKED" });
  });

  it("paused rejects", () => {
    expect(checkSpend({ ...base, paused: true })).toEqual({ ok: false, code: "PAUSED" });
  });

  it("zero or negative amount rejects", () => {
    expect(checkSpend({ ...base, amountMicro: 0n })).toEqual({ ok: false, code: "INVALID_AMOUNT" });
    expect(checkSpend({ ...base, amountMicro: -5n })).toEqual({ ok: false, code: "INVALID_AMOUNT" });
  });

  it("per-tx boundary: equal passes, over fails with limit info", () => {
    expect(checkSpend({ ...base, amountMicro: 5_000_000n })).toEqual({ ok: true });
    expect(checkSpend({ ...base, amountMicro: 5_000_001n })).toEqual({
      ok: false,
      code: "PER_TX_LIMIT",
      limitMicro: 5_000_000n,
    });
  });

  it("daily boundary: exact fill passes, over fails with remaining", () => {
    expect(checkSpend({ ...base, spent24hMicro: 5_000_000n, amountMicro: 5_000_000n })).toEqual({ ok: true });
    expect(checkSpend({ ...base, spent24hMicro: 6_000_000n, amountMicro: 5_000_000n })).toEqual({
      ok: false,
      code: "DAILY_LIMIT",
      limitMicro: 10_000_000n,
      remainingMicro: 4_000_000n,
    });
  });

  it("daily remaining never negative", () => {
    const r = checkSpend({ ...base, spent24hMicro: 12_000_000n, amountMicro: 1_000_000n });
    expect(r).toEqual({ ok: false, code: "DAILY_LIMIT", limitMicro: 10_000_000n, remainingMicro: 0n });
  });

  it("insufficient on-chain balance is the hard cap", () => {
    const r = checkSpend({ ...base, balanceMicro: 500_000n });
    expect(r).toEqual({ ok: false, code: "INSUFFICIENT_FUNDS", remainingMicro: 500_000n });
  });

  it("check order: per-tx before daily before balance", () => {
    const r = checkSpend({
      ...base,
      amountMicro: 20_000_000n, // violates all three
      spent24hMicro: 10_000_000n,
      balanceMicro: 0n,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("PER_TX_LIMIT");
  });
});
