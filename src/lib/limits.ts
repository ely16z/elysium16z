// Pure spending-policy engine for agent hot wallets. No IO — callers load
// state (spent24h, on-chain balance) and pass it in. Check order is part of
// the contract: revoked → paused → amount → per-tx → daily → balance.

export type SpendInput = {
  amountMicro: bigint;
  perTxLimitMicro: bigint;
  dailyLimitMicro: bigint;
  spent24hMicro: bigint;
  balanceMicro: bigint;
  paused: boolean;
  revoked: boolean;
};

export type SpendRejectCode =
  | "REVOKED"
  | "PAUSED"
  | "INVALID_AMOUNT"
  | "PER_TX_LIMIT"
  | "DAILY_LIMIT"
  | "INSUFFICIENT_FUNDS";

export type SpendCheck =
  | { ok: true }
  | { ok: false; code: SpendRejectCode; limitMicro?: bigint; remainingMicro?: bigint };

export function checkSpend(i: SpendInput): SpendCheck {
  if (i.revoked) return { ok: false, code: "REVOKED" };
  if (i.paused) return { ok: false, code: "PAUSED" };
  if (i.amountMicro <= 0n) return { ok: false, code: "INVALID_AMOUNT" };
  if (i.amountMicro > i.perTxLimitMicro) {
    return { ok: false, code: "PER_TX_LIMIT", limitMicro: i.perTxLimitMicro };
  }
  if (i.spent24hMicro + i.amountMicro > i.dailyLimitMicro) {
    const remaining = i.dailyLimitMicro - i.spent24hMicro;
    return {
      ok: false,
      code: "DAILY_LIMIT",
      limitMicro: i.dailyLimitMicro,
      remainingMicro: remaining > 0n ? remaining : 0n,
    };
  }
  if (i.amountMicro > i.balanceMicro) {
    return { ok: false, code: "INSUFFICIENT_FUNDS", remainingMicro: i.balanceMicro };
  }
  return { ok: true };
}
