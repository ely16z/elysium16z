// Client-side mirrors of the API's serialized shapes (see src/lib/serialize.ts).
export type UserSummary = {
  id: string;
  username: string;
  avatarSeed: string;
  address?: string;
  type?: "HUMAN" | "AGENT";
};

export type WalletData = {
  address: string;
  usdgMicro: string;
  ethWei: string;
  usdgUsd: number;
  ethUsd: number | null;
  stocks: { symbol: string; name: string; address: string; balance: string; usd: number | null }[];
};

export type AgentRow = {
  id: string;
  username: string;
  address: string;
  avatarSeed: string;
  perTxLimit: string | null;
  dailyLimit: string | null;
  paused: boolean;
  revoked: boolean;
  usdgMicro: string;
  ethWei: string;
  spentTodayMicro: string;
  remainingTodayMicro: string;
  createdAt: string;
};

export type TransferRow = {
  id: string;
  kind: "SEND" | "FUND" | "SWEEP" | "GAS_FUND" | "TOPUP" | "SWAP";
  from: { username: string; avatarSeed: string; type: string } | null;
  to: { username: string; avatarSeed: string; type: string } | null;
  fromAddress: string;
  toAddress: string;
  amountMicro: string;
  /** "USDC" | "HYPE" for payments; the input ticker for SWAP rows (spec §4). */
  token: string;
  memo: string | null;
  status: "PENDING" | "CONFIRMED" | "FAILED";
  txHash: string | null;
  requestId: string | null;
  createdAt: string;
  // Autopilot (spec §4). Non-SWAP rows carry null in every field.
  outputToken: string | null;
  outputAmountMicro: string | null;
  quoteAmountOut: string | null;
  feeTierBps: number | null;
};

export type RequestRow = {
  id: string;
  requester?: UserSummary;
  payer?: UserSummary;
  amountMicro: string;
  memo: string | null;
  status: "PENDING" | "PAID" | "DISMISSED";
  createdAt: string;
};

export type ActivityItem =
  | { at: string; type: "transfer"; transfer: TransferRow }
  | { at: string; type: "request"; request: RequestRow };

export async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} → ${res.status}`);
  return (await res.json()) as T;
}

export async function postJson<T>(url: string, body?: unknown, method = "POST"): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: { "content-type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string; code?: string };
  if (!res.ok) {
    const err = new Error(data.error ?? `${url} → ${res.status}`) as Error & { code?: string; status?: number };
    err.code = data.code;
    err.status = res.status;
    throw err;
  }
  return data;
}
