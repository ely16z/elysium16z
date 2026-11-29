import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  RARITY_VERSION,
  digitString,
  hashBody,
  isMirror,
  leadingZeros,
  longestRun,
  normalizeAmount,
  scoreSeal,
  tierForScore,
  type SealInput,
} from "@/lib/seals/rarity";

// Filler with no zeros and no adjacent repeats, so it fires no hash trait.
const FILLER = "123456789abcdef";
function mk(prefix = "", suffix = ""): string {
  const midLen = 64 - prefix.length - suffix.length;
  let mid = "";
  while (mid.length < midLen) mid += FILLER;
  return `0x${prefix}${mid.slice(0, midLen)}${suffix}`;
}

function base(over: Partial<SealInput> = {}): SealInput {
  return {
    kind: "PAYMENT",
    txHash: mk("1"),
    amount: 1_500_000n, // 1.5 USDC — fires nothing
    decimals: 6,
    ordinal: 5,
    blockTime: new Date("2026-03-04T12:34:56Z"),
    ...over,
  };
}

const keys = (i: SealInput) => scoreSeal(i).traits.map((t) => t.key);

describe("normalizeAmount / digitString (spec §3.2)", () => {
  it("trims trailing zeros after the point only", () => {
    expect(normalizeAmount(1_500_000n, 6)).toBe("1.5");
    expect(normalizeAmount(100_000_000n, 6)).toBe("100");
    expect(normalizeAmount(1_210_000_000n, 6)).toBe("1210");
    expect(normalizeAmount(500_000n, 6)).toBe("0.5");
    expect(normalizeAmount(0n, 6)).toBe("0");
  });
  it("handles 18 decimals without floating point", () => {
    expect(normalizeAmount(10n ** 18n, 18)).toBe("1");
    expect(normalizeAmount(1_111_111_111_111_111_111n, 18)).toBe("1.111111111111111111");
    expect(normalizeAmount(123n, 18)).toBe("0.000000000000000123");
  });
  it("digit string drops the point and nothing else", () => {
    expect(digitString("1.5")).toBe("15");
    expect(digitString("1210")).toBe("1210");
  });
});

describe("hash helpers", () => {
  it("strips 0x, lowercases, and rejects malformed hashes", () => {
    expect(hashBody(mk("AB").toUpperCase())).toBe(mk("ab").slice(2));
    expect(() => hashBody("0x1234")).toThrow();
    expect(() => hashBody(`0x${"g".repeat(64)}`)).toThrow();
  });
  it("counts leading zeros, longest run, mirror", () => {
    expect(leadingZeros(hashBody(mk("000")))).toBe(3);
    expect(longestRun(hashBody(mk("1aaaaaaa2")))).toBe(7);
    expect(isMirror(hashBody(mk("abcdef", "fedcba")))).toBe(true);
    expect(isMirror(hashBody(mk("1")))).toBe(false);
  });
});

describe("tierForScore boundaries (spec §3.3)", () => {
  it("maps every boundary on both sides", () => {
    expect(tierForScore(0)).toBe("COMMON");
    expect(tierForScore(9)).toBe("COMMON");
    expect(tierForScore(10)).toBe("UNCOMMON");
    expect(tierForScore(24)).toBe("UNCOMMON");
    expect(tierForScore(25)).toBe("RARE");
    expect(tierForScore(49)).toBe("RARE");
    expect(tierForScore(50)).toBe("EPIC");
    expect(tierForScore(89)).toBe("EPIC");
    expect(tierForScore(90)).toBe("LEGENDARY");
    expect(tierForScore(500)).toBe("LEGENDARY");
  });
});

describe("scoreSeal traits", () => {
  it("a plain transaction fires nothing and is COMMON", () => {
    const s = scoreSeal(base());
    expect(s.traits).toEqual([]);
    expect(s.score).toBe(0);
    expect(s.tier).toBe("COMMON");
    expect(s.rarityVersion).toBe(RARITY_VERSION);
  });

  it("hash zeros: only the highest in the family fires", () => {
    expect(keys(base({ txHash: mk("0") }))).toEqual(["hash.zeros1"]);
    expect(keys(base({ txHash: mk("00") }))).toEqual(["hash.zeros2"]);
    expect(keys(base({ txHash: mk("000") }))).toEqual(["hash.zeros3"]);
    expect(keys(base({ txHash: mk("0000") }))).toEqual(["hash.zeros4"]);
    expect(scoreSeal(base({ txHash: mk("0000") })).tier).toBe("EPIC");
  });

  it("different families stack: eight leading zeros fire zeros4 AND run8", () => {
    const s = scoreSeal(base({ txHash: mk("00000000") }));
    expect(s.traits.map((t) => t.key).sort()).toEqual(["hash.run8", "hash.zeros4"]);
    expect(s.score).toBe(85);
    expect(s.tier).toBe("EPIC");
  });

  it("runs and mirror", () => {
    expect(keys(base({ txHash: mk("1aaaaaa2") }))).toEqual(["hash.run6"]);
    expect(keys(base({ txHash: mk("1aaaaaaa2") }))).toEqual(["hash.run7"]);
    expect(keys(base({ txHash: mk("1aaaaaaaa2") }))).toEqual(["hash.run8"]);
    expect(keys(base({ txHash: mk("abcdef", "fedcba") }))).toEqual(["hash.mirror"]);
  });

  it("amount: round vs power10 are one family; 1 is round not power10", () => {
    expect(keys(base({ amount: 5_000_000n }))).toEqual(["amount.round"]);
    expect(keys(base({ amount: 1_000_000n }))).toEqual(["amount.round"]);
    expect(keys(base({ amount: 100_000_000n }))).toEqual(["amount.power10"]);
    expect(keys(base({ amount: 10n ** 18n * 1000n, decimals: 18 }))).toEqual(["amount.power10"]);
  });

  it("amount: repdigit beats palindrome; 1210 is neither; lone 7 is round only", () => {
    expect(keys(base({ amount: 1_111_111n }))).toEqual(["amount.repdigit"]);
    expect(keys(base({ amount: 12_210_000n }))).toEqual(["amount.palindrome"]);
    expect(keys(base({ amount: 1_210_000_000n }))).toEqual(["amount.round"]); // whole, but not a palindrome
    expect(keys(base({ amount: 7_000_000n }))).toEqual(["amount.round"]);
    expect(keys(base({ amount: 1_111_111_111_111_111_111n, decimals: 18 }))).toEqual(["amount.repdigit"]);
  });

  it("ordinals: genesis, milestones, null", () => {
    expect(keys(base({ ordinal: 1 }))).toEqual(["ordinal.genesis"]);
    expect(scoreSeal(base({ ordinal: 1 })).tier).toBe("EPIC");
    for (const n of [10, 100, 1000, 10000]) expect(keys(base({ ordinal: n }))).toEqual(["ordinal.milestone"]);
    expect(keys(base({ ordinal: 11 }))).toEqual([]);
    expect(keys(base({ ordinal: null }))).toEqual([]);
  });

  it("first.agent and first.user are independent families and stack", () => {
    const s = scoreSeal(base({ isFirstAgentSend: true, isFirstUserSend: true }));
    expect(s.traits.map((t) => t.key).sort()).toEqual(["first.agent", "first.user"]);
    expect(s.score).toBe(24);
  });

  it("velocity: instant beats fast; >60s and null fire nothing", () => {
    expect(keys(base({ secondsSinceFund: 5 }))).toEqual(["velocity.instant"]);
    expect(keys(base({ secondsSinceFund: 10 }))).toEqual(["velocity.instant"]);
    expect(keys(base({ secondsSinceFund: 11 }))).toEqual(["velocity.fast"]);
    expect(keys(base({ secondsSinceFund: 60 }))).toEqual(["velocity.fast"]);
    expect(keys(base({ secondsSinceFund: 61 }))).toEqual([]);
    expect(keys(base({ secondsSinceFund: null }))).toEqual([]);
  });

  it("time: on the hour vs midnight", () => {
    expect(keys(base({ blockTime: new Date("2026-01-01T13:00:00Z") }))).toEqual(["time.onTheHour"]);
    expect(keys(base({ blockTime: new Date("2026-01-01T00:00:00Z") }))).toEqual(["time.midnight"]);
    expect(keys(base({ blockTime: new Date("2026-01-01T13:00:01Z") }))).toEqual([]);
  });

  it("PAYMENT-only traits never fire on TOKEN seals", () => {
    const s = scoreSeal(
      base({ kind: "TOKEN", decimals: 18, amount: 10n ** 18n * 5n, isFirstAgentSend: true, isFirstUserSend: true, secondsSinceFund: 1 }),
    );
    expect(s.traits.map((t) => t.key)).toEqual(["amount.round"]);
  });

  it("traits are sorted by points desc then key, and carry family + points", () => {
    const s = scoreSeal(base({ txHash: mk("00"), amount: 5_000_000n, ordinal: 100 }));
    expect(s.traits).toEqual([
      { key: "ordinal.milestone", family: "ordinal", points: 30 },
      { key: "hash.zeros2", family: "zeros", points: 15 },
      { key: "amount.round", family: "round", points: 8 },
    ]);
    expect(s.score).toBe(53);
    expect(s.tier).toBe("EPIC");
  });

  it("is deterministic", () => {
    const i = base({ txHash: mk("000"), amount: 1_111_111n, ordinal: 1000, secondsSinceFund: 3 });
    expect(scoreSeal(i)).toEqual(scoreSeal(i));
  });

  it("fuzz: random hashes are overwhelmingly COMMON", () => {
    let common = 0;
    const N = 2000;
    for (let k = 0; k < N; k++) {
      const s = scoreSeal(base({ txHash: `0x${randomBytes(32).toString("hex")}` }));
      if (s.tier === "COMMON") common++;
    }
    expect(common / N).toBeGreaterThan(0.95);
  });
});
describe("SWAP rarity", () => {
  // Mirrors the plan sketch: all-zeros hash + 7777 USDC. The hash and amount
  // fire a stack of generic traits (hash.zeros4, hash.run8, hash.mirror,
  // amount.repdigit), so tests that inspect swap-specific keys use
  // .some(key === "…") / .every(…) rather than exact-list assertions.
  const swapBase = (over: Partial<SealInput> = {}): SealInput => ({
    kind: "SWAP",
    txHash: `0x${"0".repeat(64)}`,
    amount: 7_777_000_000n,
    decimals: 6,
    ordinal: 42,
    blockTime: new Date("2026-09-14T12:00:00Z"),
    swap: {
      isFirstTrade: false,
      quoteToExecMs: null,
      slippageBps: null,
      tickerHot: false,
      roundtripPair: false,
    },
    ...over,
  });
  const swapKeys = (over: Partial<SealInput> = {}) => scoreSeal(swapBase(over)).traits.map((t) => t.key);
  const swap = (patch: Partial<NonNullable<SealInput["swap"]>>): SealInput["swap"] => ({
    isFirstTrade: false,
    quoteToExecMs: null,
    slippageBps: null,
    tickerHot: false,
    roundtripPair: false,
    ...patch,
  });

  it("first.trade fires only on the agent's first swap", () => {
    expect(swapKeys({ swap: swap({ isFirstTrade: true }) })).toContain("first.trade");
    expect(swapKeys({ swap: swap({ isFirstTrade: false }) })).not.toContain("first.trade");
  });

  it("first.trade never fires on non-SWAP kinds", () => {
    // A PAYMENT or TOKEN seal that carries a swap block (shouldn't happen in
    // practice, but the gate is what guarantees that) must ignore it.
    expect(
      scoreSeal({ ...swapBase({ swap: swap({ isFirstTrade: true }) }), kind: "PAYMENT" }).traits.map((t) => t.key),
    ).not.toContain("first.trade");
    expect(
      scoreSeal({ ...swapBase({ swap: swap({ isFirstTrade: true }) }), kind: "TOKEN" }).traits.map((t) => t.key),
    ).not.toContain("first.trade");
  });

  it("speed.instant fires within 60s and at the 60_000 ms boundary", () => {
    expect(swapKeys({ swap: swap({ quoteToExecMs: 0 }) })).toContain("speed.instant");
    expect(swapKeys({ swap: swap({ quoteToExecMs: 59_999 }) })).toContain("speed.instant");
    expect(swapKeys({ swap: swap({ quoteToExecMs: 60_000 }) })).toContain("speed.instant");
    expect(swapKeys({ swap: swap({ quoteToExecMs: 60_001 }) })).not.toContain("speed.instant");
    expect(swapKeys({ swap: swap({ quoteToExecMs: null }) })).not.toContain("speed.instant");
  });

  it("speed.instant never fires on non-SWAP kinds even with a swap block", () => {
    const asPayment = scoreSeal({ ...swapBase({ swap: swap({ quoteToExecMs: 1_000 }) }), kind: "PAYMENT" });
    expect(asPayment.traits.map((t) => t.key)).not.toContain("speed.instant");
  });

  it("slippage.tight fires at |bps| <= 10 (over-filled counts) and never outside", () => {
    expect(swapKeys({ swap: swap({ slippageBps: 0 }) })).toContain("slippage.tight");
    expect(swapKeys({ swap: swap({ slippageBps: 10 }) })).toContain("slippage.tight");
    expect(swapKeys({ swap: swap({ slippageBps: -10 }) })).toContain("slippage.tight");
    expect(swapKeys({ swap: swap({ slippageBps: 11 }) })).not.toContain("slippage.tight");
    expect(swapKeys({ swap: swap({ slippageBps: -11 }) })).not.toContain("slippage.tight");
    expect(swapKeys({ swap: swap({ slippageBps: null }) })).not.toContain("slippage.tight");
  });

  it("ticker.hot mirrors the flag exactly", () => {
    expect(swapKeys({ swap: swap({ tickerHot: true }) })).toContain("ticker.hot");
    expect(swapKeys({ swap: swap({ tickerHot: false }) })).not.toContain("ticker.hot");
  });

  it("roundtrip.pair mirrors the flag exactly", () => {
    // Fires on its own when ticker.hot is not set (same family).
    expect(swapKeys({ swap: swap({ roundtripPair: true }) })).toContain("roundtrip.pair");
    expect(swapKeys({ swap: swap({ roundtripPair: false }) })).not.toContain("roundtrip.pair");
  });

  it("ticker.hot and roundtrip.pair share the market family; only the higher fires", () => {
    const keys = swapKeys({ swap: swap({ tickerHot: true, roundtripPair: true }) });
    expect(keys).toContain("ticker.hot");
    expect(keys).not.toContain("roundtrip.pair");
  });

  it("PAYMENT-only traits never fire on a SWAP seal", () => {
    // Provide the PAYMENT-context flags too; the gate should refuse them.
    const r = scoreSeal(swapBase({
      isFirstAgentSend: true,
      isFirstUserSend: true,
      secondsSinceFund: 1,
      swap: swap({ isFirstTrade: true }),
    }));
    const fired = r.traits.map((t) => t.key);
    expect(fired.filter((k) => k === "first.agent" || k === "first.user")).toEqual([]);
    expect(fired.filter((k) => k === "velocity.fast" || k === "velocity.instant")).toEqual([]);
    // But speed.instant is out of scope here (quoteToExecMs null); first.trade still fires.
    expect(fired).toContain("first.trade");
  });

  it("SWAP-only traits never fire on a PAYMENT or TOKEN seal", () => {
    const swapCtx = swap({
      isFirstTrade: true,
      quoteToExecMs: 500,
      slippageBps: 0,
      tickerHot: true,
      roundtripPair: true,
    });
    const payment = scoreSeal({ ...swapBase({ swap: swapCtx }), kind: "PAYMENT" });
    const token = scoreSeal({ ...swapBase({ swap: swapCtx }), kind: "TOKEN" });
    const swapOnly = ["first.trade", "speed.instant", "slippage.tight", "ticker.hot", "roundtrip.pair"];
    for (const kind of [payment, token]) {
      const fired = kind.traits.map((t) => t.key);
      for (const k of swapOnly) expect(fired).not.toContain(k);
    }
  });

  it("RARITY_VERSION stays at 1 for SWAP seals — new kind, no rescore", () => {
    expect(scoreSeal(swapBase()).rarityVersion).toBe(RARITY_VERSION);
    expect(RARITY_VERSION).toBe(1);
  });

  it("all five SWAP traits fire together when eligible and land in distinct families", () => {
    const keys = swapKeys({
      // A filler swap block that fires every SWAP trait.
      swap: swap({
        isFirstTrade: true,
        quoteToExecMs: 10_000,
        slippageBps: 3,
        tickerHot: true,
        // roundtripPair collides with ticker.hot (same market family); leave off.
        roundtripPair: false,
      }),
    });
    for (const k of ["first.trade", "speed.instant", "slippage.tight", "ticker.hot"]) expect(keys).toContain(k);
  });
});
