// Pure rarity scoring for Signet Seals (spec §3).
//
// No I/O, no imports. Every input is public chain data, so anyone can
// recompute a tier from a transaction hash. The function is VERSIONED:
// changing any number below without bumping RARITY_VERSION would silently
// re-tier cards that are already public. Existing rows are never rescored —
// a new version applies to new seals only.

export const RARITY_VERSION = 1;

export type SealKind = "PAYMENT" | "TOKEN" | "SWAP";
export type Tier = "COMMON" | "UNCOMMON" | "RARE" | "EPIC" | "LEGENDARY";
export const TIERS: Tier[] = ["COMMON", "UNCOMMON", "RARE", "EPIC", "LEGENDARY"];

export type TraitKey =
  | "hash.zeros1"
  | "hash.zeros2"
  | "hash.zeros3"
  | "hash.zeros4"
  | "hash.run6"
  | "hash.run7"
  | "hash.run8"
  | "hash.mirror"
  | "amount.round"
  | "amount.power10"
  | "amount.repdigit"
  | "amount.palindrome"
  | "ordinal.genesis"
  | "ordinal.milestone"
  | "first.agent"
  | "first.user"
  | "velocity.fast"
  | "velocity.instant"
  | "time.onTheHour"
  | "time.midnight"
  | "first.trade"
  | "speed.instant"
  | "slippage.tight"
  | "ticker.hot"
  | "roundtrip.pair";

export type TraitDef = { family: string; points: number; appliesTo: "both" | "PAYMENT" | "SWAP"; label: string };

/** The published trait table (spec §3.2). Within a family only the highest fires. */
export const TRAITS: Record<TraitKey, TraitDef> = {
  "hash.zeros1": { family: "zeros", points: 5, appliesTo: "both", label: "hash begins with 0" },
  "hash.zeros2": { family: "zeros", points: 15, appliesTo: "both", label: "hash begins with 00" },
  "hash.zeros3": { family: "zeros", points: 30, appliesTo: "both", label: "hash begins with 000" },
  "hash.zeros4": { family: "zeros", points: 50, appliesTo: "both", label: "hash begins with 0000+" },
  "hash.run6": { family: "run", points: 10, appliesTo: "both", label: "a run of 6 identical hex chars" },
  "hash.run7": { family: "run", points: 20, appliesTo: "both", label: "a run of 7 identical hex chars" },
  "hash.run8": { family: "run", points: 35, appliesTo: "both", label: "a run of 8+ identical hex chars" },
  "hash.mirror": { family: "mirror", points: 40, appliesTo: "both", label: "hash starts with the mirror of its end" },
  "amount.round": { family: "round", points: 8, appliesTo: "both", label: "whole-number amount" },
  "amount.power10": { family: "round", points: 18, appliesTo: "both", label: "amount is a power of ten" },
  "amount.repdigit": { family: "digits", points: 25, appliesTo: "both", label: "every digit identical" },
  "amount.palindrome": { family: "digits", points: 15, appliesTo: "both", label: "palindromic amount" },
  "ordinal.genesis": { family: "ordinal", points: 60, appliesTo: "both", label: "seal #1" },
  "ordinal.milestone": { family: "ordinal", points: 30, appliesTo: "both", label: "milestone seal (#10, #100, #1000, #10000)" },
  "first.agent": { family: "first.agent", points: 12, appliesTo: "PAYMENT", label: "this agent's first payment" },
  "first.user": { family: "first.user", points: 12, appliesTo: "PAYMENT", label: "this user's first payment" },
  "velocity.fast": { family: "velocity", points: 15, appliesTo: "PAYMENT", label: "paid within 60s of being funded" },
  "velocity.instant": { family: "velocity", points: 25, appliesTo: "PAYMENT", label: "paid within 10s of being funded" },
  "time.onTheHour": { family: "time", points: 12, appliesTo: "both", label: "mined exactly on the hour" },
  "time.midnight": { family: "time", points: 30, appliesTo: "both", label: "mined exactly at midnight UTC" },
  "first.trade": { family: "first", points: 30, appliesTo: "SWAP", label: "this agent's first swap" },
  "speed.instant": { family: "velocity", points: 25, appliesTo: "SWAP", label: "quote to execution within 60s" },
  "slippage.tight": { family: "slippage", points: 18, appliesTo: "SWAP", label: "executed within 10 bps of the quote" },
  "ticker.hot": { family: "market", points: 15, appliesTo: "SWAP", label: "asset in the top-5 by hourly SWAP volume" },
  "roundtrip.pair": { family: "market", points: 12, appliesTo: "SWAP", label: "reverse direction traded within the last 24h" },
};

export type FiredTrait = { key: TraitKey; family: string; points: number };

export type SealInput = {
  kind: SealKind;
  txHash: string;
  /** base units (6dp USDC, 18dp sig17z) */
  amount: bigint;
  decimals: number;
  /** 1-based chain-order position within its kind; null = not yet indexed */
  ordinal: number | null;
  blockTime: Date;
  /** PAYMENT-only context — ignored for TOKEN seals */
  isFirstAgentSend?: boolean;
  isFirstUserSend?: boolean;
  /** seconds between the agent's latest FUND block and this SEND block; null = n/a */
  secondsSinceFund?: number | null;
  /** SWAP-only context — ignored for PAYMENT and TOKEN seals */
  swap?: {
    isFirstTrade: boolean;
    /** milliseconds between prepare (quote captured) and receipt block time; null = n/a */
    quoteToExecMs: number | null;
    /** signed bps: 0 = exact fill, positive = under-filled, negative = over-filled; null = n/a */
    slippageBps: number | null;
    tickerHot: boolean;
    roundtripPair: boolean;
  };
};

export type SealScore = { score: number; tier: Tier; traits: FiredTrait[]; rarityVersion: number };

export function tierForScore(score: number): Tier {
  if (score >= 90) return "LEGENDARY";
  if (score >= 50) return "EPIC";
  if (score >= 25) return "RARE";
  if (score >= 10) return "UNCOMMON";
  return "COMMON";
}

/** The 64-char lowercase hex body; the 0x prefix never counts (spec §3.2). */
export function hashBody(txHash: string): string {
  const body = txHash.toLowerCase().replace(/^0x/, "");
  if (!/^[0-9a-f]{64}$/.test(body)) throw new Error("txHash must be 32 bytes of hex");
  return body;
}

export function leadingZeros(body: string): number {
  let n = 0;
  while (n < body.length && body[n] === "0") n++;
  return n;
}

export function longestRun(body: string): number {
  let best = 0;
  let run = 0;
  for (let i = 0; i < body.length; i++) {
    run = i > 0 && body[i] === body[i - 1] ? run + 1 : 1;
    if (run > best) best = run;
  }
  return best;
}

export function isMirror(body: string): boolean {
  return body.slice(0, 6) === body.slice(58).split("").reverse().join("");
}

/**
 * Exact decimal string for base units (spec §3.2): trailing zeros are trimmed
 * after the point only, so `1210` stays `1210` and never becomes `121`.
 */
export function normalizeAmount(amount: bigint, decimals: number): string {
  if (amount < 0n) throw new Error("amount must be non-negative");
  const s = amount.toString().padStart(decimals + 1, "0");
  const intPart = s.slice(0, s.length - decimals);
  const frac = decimals > 0 ? s.slice(s.length - decimals).replace(/0+$/, "") : "";
  return frac ? `${intPart}.${frac}` : intPart;
}

export function digitString(normalized: string): string {
  return normalized.replace(".", "");
}

export function scoreSeal(input: SealInput): SealScore {
  const body = hashBody(input.txHash);
  const candidates: TraitKey[] = [];

  // hash
  const zeros = leadingZeros(body);
  if (zeros >= 1) candidates.push("hash.zeros1");
  if (zeros >= 2) candidates.push("hash.zeros2");
  if (zeros >= 3) candidates.push("hash.zeros3");
  if (zeros >= 4) candidates.push("hash.zeros4");
  const run = longestRun(body);
  if (run >= 6) candidates.push("hash.run6");
  if (run >= 7) candidates.push("hash.run7");
  if (run >= 8) candidates.push("hash.run8");
  if (isMirror(body)) candidates.push("hash.mirror");

  // amount
  const norm = normalizeAmount(input.amount, input.decimals);
  const digits = digitString(norm);
  const whole = !norm.includes(".");
  if (whole && norm !== "0") candidates.push("amount.round");
  if (whole && /^10+$/.test(norm)) candidates.push("amount.power10");
  if (digits.length >= 2 && /^(.)\1*$/.test(digits)) candidates.push("amount.repdigit");
  if (digits.length >= 3 && digits === digits.split("").reverse().join("")) candidates.push("amount.palindrome");

  // ordinal
  if (input.ordinal === 1) candidates.push("ordinal.genesis");
  if (input.ordinal !== null && [10, 100, 1000, 10000].includes(input.ordinal)) candidates.push("ordinal.milestone");

  // payment context (filtered by appliesTo below)
  if (input.isFirstAgentSend) candidates.push("first.agent");
  if (input.isFirstUserSend) candidates.push("first.user");
  const v = input.secondsSinceFund;
  if (v !== undefined && v !== null && v >= 0) {
    if (v <= 60) candidates.push("velocity.fast");
    if (v <= 10) candidates.push("velocity.instant");
  }

  // swap context (filtered by appliesTo below)
  const sw = input.swap;
  if (sw) {
    if (sw.isFirstTrade) candidates.push("first.trade");
    if (sw.quoteToExecMs !== null && sw.quoteToExecMs <= 60_000) candidates.push("speed.instant");
    if (sw.slippageBps !== null && Math.abs(sw.slippageBps) <= 10) candidates.push("slippage.tight");
    if (sw.tickerHot) candidates.push("ticker.hot");
    if (sw.roundtripPair) candidates.push("roundtrip.pair");
  }

  // time
  const t = input.blockTime;
  if (t.getUTCSeconds() === 0 && t.getUTCMinutes() === 0) {
    candidates.push("time.onTheHour");
    if (t.getUTCHours() === 0) candidates.push("time.midnight");
  }

  // Family reduction: highest points per family; kind-scoped traits never
  // fire on a seal of the wrong kind (PAYMENT-only on TOKEN/SWAP, SWAP-only
  // on PAYMENT/TOKEN).
  const byFamily = new Map<string, FiredTrait>();
  for (const key of candidates) {
    const def = TRAITS[key];
    if (def.appliesTo === "PAYMENT" && input.kind !== "PAYMENT") continue;
    if (def.appliesTo === "SWAP" && input.kind !== "SWAP") continue;
    const cur = byFamily.get(def.family);
    if (!cur || def.points > cur.points) byFamily.set(def.family, { key, family: def.family, points: def.points });
  }
  const traits = [...byFamily.values()].sort((a, b) => b.points - a.points || a.key.localeCompare(b.key));
  const score = traits.reduce((sum, tr) => sum + tr.points, 0);
  return { score, tier: tierForScore(score), traits, rarityVersion: RARITY_VERSION };
}
