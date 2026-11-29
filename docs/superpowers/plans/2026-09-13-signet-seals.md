# Signet Seals Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every confirmed Signet payment and every `$sig17z` token transfer deterministically becomes a public, shareable, provably-ranked collectible card, behind the `seals` feature flag.

**Architecture:** A pure, versioned rarity function (`rarity.ts`) scores a transaction from public chain data only. An idempotent ingest path turns confirmed `Transfer` rows and token `Transfer` logs into `Seal` rows with chain-order ordinals. Read models feed a public seal page, an OG image route, and a gallery. Everything is gated by `NEXT_PUBLIC_FEATURES=seals` and can never block a transfer.

**Tech Stack:** Next.js 16 (App Router), viem, Prisma (SQLite locally / Postgres in production via `scripts/prisma-setup.mjs`), `next/og` for images, vitest. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-09-12-signet-seals-design.md` — read it first; the plan argues from it and every task cites the section it implements.

## Global Constraints

- Feature flag is `NEXT_PUBLIC_FEATURES=seals` (comma-separated, case-insensitive). Off when unset. Off means: `/seals` and `/seal/*` return 404, nav entry absent, event hook not registered, no token scanning. (Spec §7)
- **Nothing in the seal path may block, slow, or fail a transfer.** Ingest triggered from the event bus is fire-and-forget with its own error logging. (Spec §7)
- `RARITY_VERSION = 1`. Changing any point value or threshold without bumping it is a spec violation. Persisted seals are **never rescored**. (Spec §3.4)
- Ordinals follow chain order `(blockNumber, logIndex)` within a kind; on a race, append with `ordinalRaced = true`; `@@unique([kind, ordinal])` is enforced by the database. (Spec §4)
- Provisional (on-demand) renders are **never persisted**, and exist only for a confirmed-but-uningested Signet `Transfer` or a not-yet-scanned `$sig17z` log. Any other hash 404s. (Spec §6)
- Privacy: a seal is listed only if every participating Signet user has `sealsPublic = true`; the preference lives on `User`, is evaluated at read time, and never writes to `Seal`. `/seal/<hash>` is never hidden. `mine` ignores the filter. (Spec §8)
- Amount traits use the normalisation in spec §3.2 exactly: trim trailing zeros after the point only; `1210` is not `121`.
- Tailwind v4 CSS-variable syntax in this repo is `text-(--ink)`, **not** `text-[--ink]`. Existing design tokens: `--teal --cyan --violet --magenta --ink --ink-dim --ink-faint --glass --glass-border --danger --ok`; classes `glass`, `glass-hover`, `aurora-text`, `aurora-pulse`, `shimmer`.
- Tests live in `src/tests/*.test.ts`, run with `npx vitest run <file>`; DB-backed suites set `process.env.DATABASE_URL = "file:./test.db"`, run `npx prisma db push --skip-generate --accept-data-loss` in `beforeAll`, and call `resetDb(db)` from `src/tests/helpers/reset.ts`. Anvil-backed suites skip with a warning when `http://127.0.0.1:8549` is down.
- Commits end with `Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>`.

---

## File map

| File | Status | Responsibility |
|---|---|---|
| `src/lib/features.ts` | create | Flag parsing, server + client safe |
| `prisma/schema.prisma` | modify | `Seal` model, `User.sealsPublic`, `Transfer.seal` relation |
| `src/tests/helpers/reset.ts` | modify | Delete seals first |
| `src/lib/seals/rarity.ts` | create | Pure scoring + normalisation (spec §3) |
| `src/lib/seals/display.ts` | create | Client-safe tier palette, amount formatting, share text, trait labels |
| `src/lib/seals/ingest.ts` | create | Receipt reader, payment/token ingest, ordinal assignment, backfill |
| `src/lib/seals/hook.ts` | create | Event-bus → ingest, registered only when flag on |
| `src/lib/seals/tokenLogs.ts` | create | Bounded `$sig17z` log scan, deployment-block finder, cached refresh |
| `src/lib/seals/query.ts` | create | Read models: list (privacy-aware), by-hash incl. provisional |
| `src/instrumentation.ts` | modify | Register hook when enabled |
| `scripts/seals-backfill.ts` | create | Ascending backfill: payments then token logs |
| `src/app/api/seals/route.ts` | create | `GET ?tab=&cursor=` |
| `src/app/api/seal/[hash]/route.ts` | create | `GET` one seal (JSON) |
| `src/app/api/seal/[hash]/image/route.tsx` | create | OG image 1200×630 |
| `src/app/api/me/seals-public/route.ts` | create | `POST { enabled }` |
| `src/lib/serialize.ts` | modify | expose `sealsPublic` on humans |
| `src/lib/useSession.ts` | modify | `sealsPublic` on `SessionUser` |
| `src/components/SealCard.tsx` | create | The card (page + gallery) |
| `src/components/ShareSealButton.tsx` | create | X intent share |
| `src/app/seal/[hash]/page.tsx` | create | Public page + metadata |
| `src/app/seals/page.tsx` | create | Gallery + showcase |
| `src/components/Nav.tsx` | modify | Flag-gated "Seals" link |
| `src/components/ActivityFeed.tsx` | modify | "seal ✦" link per confirmed tx |
| `src/app/settings/page.tsx` | modify | Privacy toggle |
| `src/app/page.tsx` | modify | "Seals" header link when enabled |
| `.env.example`, `README.md`, `VERCEL.md` | modify | Flag, backfill, deploy notes |

---

### Task 1: Feature flag, `Seal` model, test reset

Implements spec §4 (schema) and §7 (flag).

**Files:**
- Create: `src/lib/features.ts`
- Modify: `prisma/schema.prisma`
- Modify: `src/tests/helpers/reset.ts`
- Modify: `.env.example`
- Test: `src/tests/features.test.ts`

**Interfaces:**
- Produces: `isEnabled(feature: "seals", raw?: string): boolean`, `enabledFeatures(raw?: string): Set<string>`; Prisma models `Seal` (compound uniques named `txHash_logIndex` and `kind_ordinal`), `User.sealsPublic: boolean`, `Transfer.seal?: Seal`.

- [ ] **Step 1: Write the failing test**

```ts
// src/tests/features.test.ts
import { describe, expect, it } from "vitest";
import { enabledFeatures, isEnabled } from "@/lib/features";

describe("feature flags", () => {
  it("is off when unset, empty, or only separators", () => {
    expect(isEnabled("seals", undefined)).toBe(false);
    expect(isEnabled("seals", "")).toBe(false);
    expect(isEnabled("seals", " , ")).toBe(false);
  });

  it("parses a comma-separated list, case-insensitively, ignoring whitespace", () => {
    expect(isEnabled("seals", "seals")).toBe(true);
    expect(isEnabled("seals", " Seals , other ")).toBe(true);
    expect(isEnabled("seals", "other")).toBe(false);
    expect([...enabledFeatures("a, b,,c")]).toEqual(["a", "b", "c"]);
  });
});
```

- [ ] **Step 2: Run it — expect failure**

Run: `npx vitest run src/tests/features.test.ts`
Expected: FAIL — cannot find module `@/lib/features`.

- [ ] **Step 3: Implement the flag module**

```ts
// src/lib/features.ts
// Feature flags: NEXT_PUBLIC_FEATURES is a comma-separated list, readable on
// the server and inlined into the client at build time — so flipping a flag
// is a redeploy, not a runtime switch (spec §7).
export type Feature = "seals";

export function enabledFeatures(raw: string | undefined = process.env.NEXT_PUBLIC_FEATURES): Set<string> {
  return new Set(
    (raw ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
}

export function isEnabled(feature: Feature, raw?: string): boolean {
  return enabledFeatures(raw === undefined ? process.env.NEXT_PUBLIC_FEATURES : raw).has(feature);
}
```

- [ ] **Step 4: Add the schema**

Append to `prisma/schema.prisma`:

```prisma
// Signet Seals — a deterministic collectible per on-chain transfer (spec §4).
// Rows are never rescored: `rarityVersion` pins the function that produced
// `score`. Ordinals are chain-order and unique per kind; a race appends with
// `ordinalRaced = true` rather than renumbering anything already public.
model Seal {
  id            String    @id @default(uuid())
  kind          String // "PAYMENT" | "TOKEN"
  txHash        String
  logIndex      Int       @default(0)
  blockNumber   BigInt
  blockTime     DateTime
  fromAddress   String
  toAddress     String
  amount        String // base units as a decimal string (6dp USDG / 18dp sig17z)
  tokenSymbol   String // "USDG" | "sig17z"
  ordinal       Int // 1-based chain-order position within its kind
  ordinalRaced  Boolean   @default(false)
  score         Int
  tier          String // COMMON | UNCOMMON | RARE | EPIC | LEGENDARY
  traits        String // JSON array of { key, family, points }
  rarityVersion Int       @default(1)
  transferId    String?   @unique
  transfer      Transfer? @relation(fields: [transferId], references: [id])
  createdAt     DateTime  @default(now())

  @@unique([txHash, logIndex])
  @@unique([kind, ordinal])
  @@index([tier, blockTime])
  @@index([score])
}
```

In `model User`, after `revokedAt DateTime?` add:

```prisma
  // Seals privacy (spec §8): evaluated at read time, never written to Seal.
  sealsPublic Boolean @default(true)
```

In `model Transfer`, after `confirmedAt DateTime?` add:

```prisma
  seal Seal?
```

- [ ] **Step 5: Reset helper and env example**

In `src/tests/helpers/reset.ts`, make the first line of the function body:

```ts
  await db.seal.deleteMany();
```

Append to `.env.example`:

```
# Feature flags, comma-separated. Inlined at build time — changing this needs a
# redeploy. Currently: seals
NEXT_PUBLIC_FEATURES=
```

- [ ] **Step 6: Push schema, regenerate, run the test**

Run: `DATABASE_URL="file:./dev.db" node scripts/prisma-setup.mjs db push && npx vitest run src/tests/features.test.ts`
Expected: schema in sync, client regenerated for sqlite, 2 tests PASS.

- [ ] **Step 7: Full suite still green, then commit**

Run: `npm test`
Expected: all previous tests pass (the reset helper now clears seals first).

```bash
git add src/lib/features.ts prisma/schema.prisma src/tests/helpers/reset.ts .env.example src/tests/features.test.ts
git commit -m "feat(seals): feature flag and Seal model

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 2: Rarity — normalisation and pure scoring

Implements spec §3 in full. This is the module that must be right; the tests are the contract.

**Files:**
- Create: `src/lib/seals/rarity.ts`
- Test: `src/tests/seals-rarity.test.ts`

**Interfaces:**
- Produces:
  - `RARITY_VERSION: 1`
  - `type SealKind = "PAYMENT" | "TOKEN"`, `type Tier`, `TIERS: Tier[]`
  - `type TraitKey` (20 keys), `TRAITS: Record<TraitKey, { family: string; points: number; appliesTo: "both" | "PAYMENT"; label: string }>`
  - `type FiredTrait = { key: TraitKey; family: string; points: number }`
  - `type SealInput = { kind; txHash: string; amount: bigint; decimals: number; ordinal: number | null; blockTime: Date; isFirstAgentSend?: boolean; isFirstUserSend?: boolean; secondsSinceFund?: number | null }`
  - `type SealScore = { score: number; tier: Tier; traits: FiredTrait[]; rarityVersion: number }`
  - `scoreSeal(input: SealInput): SealScore`, `tierForScore(n: number): Tier`, `normalizeAmount(amount: bigint, decimals: number): string`, `digitString(s: string): string`, `hashBody(txHash: string): string`, `leadingZeros`, `longestRun`, `isMirror`.

- [ ] **Step 1: Write the failing tests**

```ts
// src/tests/seals-rarity.test.ts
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
    amount: 1_500_000n, // 1.5 USDG — fires nothing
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
```

- [ ] **Step 2: Run — expect failure**

Run: `npx vitest run src/tests/seals-rarity.test.ts`
Expected: FAIL — cannot find module `@/lib/seals/rarity`.

- [ ] **Step 3: Implement `rarity.ts`**

```ts
// src/lib/seals/rarity.ts
// Pure rarity scoring for Signet Seals (spec §3).
//
// No I/O, no imports. Every input is public chain data, so anyone can
// recompute a tier from a transaction hash. The function is VERSIONED:
// changing any number below without bumping RARITY_VERSION would silently
// re-tier cards that are already public. Existing rows are never rescored —
// a new version applies to new seals only.

export const RARITY_VERSION = 1;

export type SealKind = "PAYMENT" | "TOKEN";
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
  | "time.midnight";

export type TraitDef = { family: string; points: number; appliesTo: "both" | "PAYMENT"; label: string };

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
};

export type FiredTrait = { key: TraitKey; family: string; points: number };

export type SealInput = {
  kind: SealKind;
  txHash: string;
  /** base units (6dp USDG, 18dp sig17z) */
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

  // time
  const t = input.blockTime;
  if (t.getUTCSeconds() === 0 && t.getUTCMinutes() === 0) {
    candidates.push("time.onTheHour");
    if (t.getUTCHours() === 0) candidates.push("time.midnight");
  }

  // Family reduction: highest points per family; PAYMENT-only traits never
  // fire on TOKEN seals.
  const byFamily = new Map<string, FiredTrait>();
  for (const key of candidates) {
    const def = TRAITS[key];
    if (def.appliesTo === "PAYMENT" && input.kind !== "PAYMENT") continue;
    const cur = byFamily.get(def.family);
    if (!cur || def.points > cur.points) byFamily.set(def.family, { key, family: def.family, points: def.points });
  }
  const traits = [...byFamily.values()].sort((a, b) => b.points - a.points || a.key.localeCompare(b.key));
  const score = traits.reduce((sum, tr) => sum + tr.points, 0);
  return { score, tier: tierForScore(score), traits, rarityVersion: RARITY_VERSION };
}
```

- [ ] **Step 4: Run — expect pass**

Run: `npx vitest run src/tests/seals-rarity.test.ts`
Expected: all tests PASS. If the fuzz assertion fails, the scoring is too generous — do not lower the threshold; find the trait that fires too often.

- [ ] **Step 5: Commit**

```bash
git add src/lib/seals/rarity.ts src/tests/seals-rarity.test.ts
git commit -m "feat(seals): pure, versioned rarity scoring

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 3: Ingest — receipts, ordinals, payment and token seals, backfill

Implements spec §4 (ordinals, race rule) and §6 (ingestion). Chain access is behind an injectable `ChainReader` so the unit tests need no node; Task 9 exercises the real reader on anvil.

**Files:**
- Create: `src/lib/seals/ingest.ts`
- Test: `src/tests/seals-ingest.test.ts`

**Interfaces:**
- Consumes: `scoreSeal`, `SealInput`, `SealKind` from `rarity.ts`; Prisma `Seal`, `Transfer`, `User`; `ERC20_ABI`, `USDG`, `USDG_DECIMALS`, `SIGNET_TOKEN` from `chain.ts`; `publicClient` from `rpc.ts`.
- Produces:
  - `type DecodedTransfer = { token: \`0x\${string}\`; logIndex: number; from: \`0x\${string}\`; to: \`0x\${string}\`; value: bigint }`
  - `type ReceiptInfo = { success: boolean; blockNumber: bigint; transfers: DecodedTransfer[] }`
  - `type ChainReader = { getReceipt(txHash): Promise<ReceiptInfo | null>; getBlockTime(blockNumber: bigint): Promise<Date> }` and `chainReader: ChainReader` (viem-backed)
  - `type TokenLog = { txHash; logIndex: number; blockNumber: bigint; from; to; value: bigint }`
  - `type IngestResult = { seal: Seal; created: boolean } | { seal: null; skipped: string }`
  - `ingestTransfer(transferId: string, reader?: ChainReader): Promise<IngestResult>`
  - `ingestTokenLog(log: TokenLog, reader?: ChainReader): Promise<IngestResult>`
  - `backfillTransfers(reader?: ChainReader): Promise<{ created: number; skipped: number }>` — resolves every eligible transfer's log index first, then ingests in ascending `(blockNumber, logIndex)` order.
  - `resolvePayment(transferId, reader): Promise<NewSeal | { skipped: string }>` — used by Task 5 for provisional renders.
  - `type NewSeal` (exported) with fields `kind, txHash, logIndex, blockNumber, blockTime, fromAddress, toAddress, amount, decimals, tokenSymbol, transferId, ctx`.

- [ ] **Step 1: Write the failing tests**

```ts
// src/tests/seals-ingest.test.ts
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

process.env.DATABASE_URL = "file:./test.db";

const { db } = await import("@/lib/db");
const { resetDb } = await import("@/tests/helpers/reset");
const { USDG, SIGNET_TOKEN } = await import("@/lib/chain");
const { ingestTransfer, ingestTokenLog, backfillTransfers } = await import("@/lib/seals/ingest");
const { scoreSeal } = await import("@/lib/seals/rarity");
type ChainReader = import("@/lib/seals/ingest").ChainReader;
type ReceiptInfo = import("@/lib/seals/ingest").ReceiptInfo;

const HUMAN = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const AGENT = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const OTHER = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const POOL = "0x1000000000000000000000000000000000000001";

// Deterministic, unique, random-looking hashes. Hash-derived traits are random by
// design, so assertions below compare the NON-hash traits where exactness matters.
const hx = (n: number) => `0x${createHash("sha256").update(`seal-${n}`).digest("hex")}` as `0x${string}`;
const nonHash = (traits: string) => (JSON.parse(traits) as { key: string }[]).map((t) => t.key).filter((k) => !k.startsWith("hash."));

/** A reader backed by explicit receipts and block timestamps. */
function fakeReader(receipts: Record<string, ReceiptInfo>, times: Record<string, string> = {}): ChainReader {
  return {
    getReceipt: async (h) => receipts[h] ?? null,
    getBlockTime: async (b) => new Date(times[b.toString()] ?? "2026-03-04T12:34:56Z"),
  };
}

function usdgReceipt(block: number, logIndex: number, from: string, to: string, value: bigint): ReceiptInfo {
  return { success: true, blockNumber: BigInt(block), transfers: [{ token: USDG, logIndex, from: from as `0x${string}`, to: to as `0x${string}`, value }] };
}

let humanId = "";
let agentId = "";

beforeAll(() => {
  execSync("npx prisma db push --skip-generate --accept-data-loss", { env: { ...process.env }, stdio: "pipe" });
});

beforeEach(async () => {
  await resetDb(db);
  humanId = (await db.user.create({ data: { type: "HUMAN", username: "nova", address: HUMAN, avatarSeed: "a" } })).id;
  agentId = (
    await db.user.create({
      data: { type: "AGENT", username: "bot", address: AGENT, avatarSeed: "b", parentUserId: humanId, apiKeyHash: "h" },
    })
  ).id;
});

async function confirmedTransfer(p: {
  kind: string;
  fromUserId: string | null;
  toUserId: string | null;
  from: string;
  to: string;
  micro: bigint;
  hash: `0x${string}`;
  block: number;
  token?: string;
  confirmedAt?: string;
}) {
  return db.transfer.create({
    data: {
      kind: p.kind,
      fromUserId: p.fromUserId,
      toUserId: p.toUserId,
      fromAddress: p.from,
      toAddress: p.to,
      amountMicro: p.micro,
      token: p.token ?? "USDG",
      status: "CONFIRMED",
      txHash: p.hash,
      blockNumber: BigInt(p.block),
      confirmedAt: new Date(p.confirmedAt ?? "2026-03-04T12:34:56Z"),
    },
  });
}

describe("ingestTransfer", () => {
  it("creates one seal, is idempotent, and links the transfer", async () => {
    const t = await confirmedTransfer({ kind: "SEND", fromUserId: humanId, toUserId: null, from: HUMAN, to: OTHER, micro: 1_500_000n, hash: hx(1), block: 100 });
    const reader = fakeReader({ [hx(1)]: usdgReceipt(100, 3, HUMAN, OTHER, 1_500_000n) });

    const first = await ingestTransfer(t.id, reader);
    expect(first.seal?.txHash).toBe(hx(1));
    expect(first.seal?.logIndex).toBe(3);
    expect(first.seal?.kind).toBe("PAYMENT");
    expect(first.seal?.transferId).toBe(t.id);
    expect(first.seal?.ordinal).toBe(1);
    expect("created" in first && first.created).toBe(true);

    const again = await ingestTransfer(t.id, reader);
    expect("created" in again && again.created).toBe(false);
    expect(await db.seal.count()).toBe(1);
  });

  it("skips non-USDG, unconfirmed, and unmatched rows without throwing", async () => {
    const eth = await confirmedTransfer({ kind: "GAS_FUND", fromUserId: humanId, toUserId: agentId, from: HUMAN, to: AGENT, micro: 1n, hash: hx(2), block: 101, token: "ETH" });
    expect((await ingestTransfer(eth.id)).seal).toBeNull();

    const pending = await db.transfer.create({
      data: { kind: "SEND", fromAddress: AGENT, toAddress: OTHER, amountMicro: 1n, token: "USDG", status: "PENDING" },
    });
    expect((await ingestTransfer(pending.id)).seal).toBeNull();

    const mismatch = await confirmedTransfer({ kind: "SEND", fromUserId: humanId, toUserId: null, from: HUMAN, to: OTHER, micro: 999n, hash: hx(3), block: 102 });
    const reader = fakeReader({ [hx(3)]: usdgReceipt(102, 0, HUMAN, OTHER, 1n) });
    const r = await ingestTransfer(mismatch.id, reader);
    expect(r.seal).toBeNull();
    expect("skipped" in r && r.skipped).toMatch(/no USDG Transfer log/);
  });

  it("matches a TOPUP on recipient + amount, since its USDG comes from the pool", async () => {
    const t = await confirmedTransfer({ kind: "TOPUP", fromUserId: humanId, toUserId: humanId, from: HUMAN, to: HUMAN, micro: 4_000_000n, hash: hx(4), block: 103 });
    const reader = fakeReader({ [hx(4)]: usdgReceipt(103, 7, POOL, HUMAN, 4_000_000n) });
    const r = await ingestTransfer(t.id, reader);
    expect(r.seal?.fromAddress).toBe(POOL);
    expect(r.seal?.logIndex).toBe(7);
  });

  it("scores first.agent and velocity from block timestamps", async () => {
    await confirmedTransfer({ kind: "FUND", fromUserId: humanId, toUserId: agentId, from: HUMAN, to: AGENT, micro: 5_000_000n, hash: hx(5), block: 200 });
    const send = await confirmedTransfer({ kind: "SEND", fromUserId: agentId, toUserId: humanId, from: AGENT, to: HUMAN, micro: 1_000_000n, hash: hx(6), block: 201 });
    const reader = fakeReader(
      { [hx(6)]: usdgReceipt(201, 0, AGENT, HUMAN, 1_000_000n) },
      { "200": "2026-03-04T12:00:00Z", "201": "2026-03-04T12:00:07Z" },
    );
    const r = await ingestTransfer(send.id, reader);
    const keys = JSON.parse(r.seal!.traits).map((t: { key: string }) => t.key);
    expect(keys).toContain("first.agent");
    expect(keys).toContain("velocity.instant");
    expect(keys).toContain("amount.round");
  });

  it("first.user fires only for the human's first SEND", async () => {
    const a = await confirmedTransfer({ kind: "SEND", fromUserId: humanId, toUserId: null, from: HUMAN, to: OTHER, micro: 1n, hash: hx(7), block: 300 });
    const b = await confirmedTransfer({ kind: "SEND", fromUserId: humanId, toUserId: null, from: HUMAN, to: OTHER, micro: 2n, hash: hx(8), block: 301 });
    const reader = fakeReader({ [hx(7)]: usdgReceipt(300, 0, HUMAN, OTHER, 1n), [hx(8)]: usdgReceipt(301, 0, HUMAN, OTHER, 2n) });
    const ra = await ingestTransfer(a.id, reader);
    const rb = await ingestTransfer(b.id, reader);
    expect(JSON.parse(ra.seal!.traits).map((t: { key: string }) => t.key)).toContain("first.user");
    expect(JSON.parse(rb.seal!.traits).map((t: { key: string }) => t.key)).not.toContain("first.user");
  });
});

describe("ordinals", () => {
  it("backfill assigns chain-order ordinals regardless of insertion order", async () => {
    // Inserted newest-first on purpose.
    const c = await confirmedTransfer({ kind: "SEND", fromUserId: humanId, toUserId: null, from: HUMAN, to: OTHER, micro: 3n, hash: hx(13), block: 30 });
    const a = await confirmedTransfer({ kind: "SEND", fromUserId: humanId, toUserId: null, from: HUMAN, to: OTHER, micro: 1n, hash: hx(11), block: 10 });
    const b = await confirmedTransfer({ kind: "SEND", fromUserId: humanId, toUserId: null, from: HUMAN, to: OTHER, micro: 2n, hash: hx(12), block: 20 });
    const reader = fakeReader({
      [hx(11)]: usdgReceipt(10, 0, HUMAN, OTHER, 1n),
      [hx(12)]: usdgReceipt(20, 0, HUMAN, OTHER, 2n),
      [hx(13)]: usdgReceipt(30, 0, HUMAN, OTHER, 3n),
    });
    const r = await backfillTransfers(reader);
    expect(r.created).toBe(3);
    const ord = async (id: string) => (await db.seal.findUniqueOrThrow({ where: { transferId: id } })).ordinal;
    expect([await ord(a.id), await ord(b.id), await ord(c.id)]).toEqual([1, 2, 3]);
    expect((await db.seal.findMany()).every((s) => !s.ordinalRaced)).toBe(true);
  });

  it("race rule: an earlier-chain seal arriving late appends and is flagged, never renumbers", async () => {
    const later = await confirmedTransfer({ kind: "SEND", fromUserId: humanId, toUserId: null, from: HUMAN, to: OTHER, micro: 1n, hash: hx(21), block: 500 });
    const earlier = await confirmedTransfer({ kind: "SEND", fromUserId: humanId, toUserId: null, from: HUMAN, to: OTHER, micro: 2n, hash: hx(22), block: 499 });
    const reader = fakeReader({ [hx(21)]: usdgReceipt(500, 0, HUMAN, OTHER, 1n), [hx(22)]: usdgReceipt(499, 0, HUMAN, OTHER, 2n) });

    const first = await ingestTransfer(later.id, reader);
    const second = await ingestTransfer(earlier.id, reader);
    expect(first.seal?.ordinal).toBe(1);
    expect(first.seal?.ordinalRaced).toBe(false);
    expect(second.seal?.ordinal).toBe(2);
    expect(second.seal?.ordinalRaced).toBe(true);
    // The public seal was not touched.
    expect((await db.seal.findUniqueOrThrow({ where: { id: first.seal!.id } })).ordinal).toBe(1);
  });

  it("PAYMENT and TOKEN ordinals are independent sequences", async () => {
    const t = await confirmedTransfer({ kind: "SEND", fromUserId: humanId, toUserId: null, from: HUMAN, to: OTHER, micro: 1n, hash: hx(31), block: 700 });
    const reader = fakeReader({ [hx(31)]: usdgReceipt(700, 0, HUMAN, OTHER, 1n) });
    await ingestTransfer(t.id, reader);
    const tok = await ingestTokenLog({ txHash: hx(32), logIndex: 0, blockNumber: 701n, from: OTHER as `0x${string}`, to: HUMAN as `0x${string}`, value: 10n ** 18n }, reader);
    expect(tok.seal?.kind).toBe("TOKEN");
    expect(tok.seal?.ordinal).toBe(1);
    expect(tok.seal?.tokenSymbol).toBe(SIGNET_TOKEN.symbol);
    expect(nonHash(tok.seal!.traits)).toEqual(["ordinal.genesis", "amount.round"]);
  });

  it("stored score equals an independent recomputation", async () => {
    const t = await confirmedTransfer({ kind: "SEND", fromUserId: humanId, toUserId: null, from: HUMAN, to: OTHER, micro: 100_000_000n, hash: hx(41), block: 800 });
    const reader = fakeReader({ [hx(41)]: usdgReceipt(800, 2, HUMAN, OTHER, 100_000_000n) }, { "800": "2026-05-05T09:00:00Z" });
    const r = await ingestTransfer(t.id, reader);
    const s = r.seal!;
    const again = scoreSeal({ kind: "PAYMENT", txHash: s.txHash, amount: BigInt(s.amount), decimals: 6, ordinal: s.ordinal, blockTime: s.blockTime, isFirstUserSend: true });
    expect(again.score).toBe(s.score);
    expect(again.tier).toBe(s.tier);
    expect(again.traits).toEqual(JSON.parse(s.traits));
  });
});

describe("ingestTokenLog", () => {
  it("is idempotent on (txHash, logIndex)", async () => {
    const log = { txHash: hx(51), logIndex: 4, blockNumber: 900n, from: OTHER as `0x${string}`, to: HUMAN as `0x${string}`, value: 5n * 10n ** 18n };
    const a = await ingestTokenLog(log, fakeReader({}));
    const b = await ingestTokenLog(log, fakeReader({}));
    expect("created" in a && a.created).toBe(true);
    expect("created" in b && b.created).toBe(false);
    expect(await db.seal.count()).toBe(1);
  });
});
```

- [ ] **Step 2: Run — expect failure**

Run: `npx vitest run src/tests/seals-ingest.test.ts`
Expected: FAIL — cannot find module `@/lib/seals/ingest`.

- [ ] **Step 3: Implement `ingest.ts`**

```ts
// src/lib/seals/ingest.ts
// Turn confirmed Signet transfers and $sig17z Transfer logs into Seal rows
// (spec §4, §6). Idempotent on (txHash, logIndex). Ordinals are chain-order
// within a kind; a late-arriving earlier-chain seal appends with
// ordinalRaced = true instead of renumbering anything already public.
import { Prisma, type Seal, type Transfer, type User } from "@prisma/client";
import { getAddress, parseEventLogs } from "viem";
import { ERC20_ABI, SIGNET_TOKEN, USDG, USDG_DECIMALS } from "../chain";
import { db } from "../db";
import { publicClient } from "../rpc";
import { scoreSeal, type SealInput, type SealKind } from "./rarity";

export type DecodedTransfer = {
  token: `0x${string}`;
  logIndex: number;
  from: `0x${string}`;
  to: `0x${string}`;
  value: bigint;
};

export type ReceiptInfo = { success: boolean; blockNumber: bigint; transfers: DecodedTransfer[] };

/** The only chain access this module needs; tests inject a fake. */
export type ChainReader = {
  getReceipt(txHash: `0x${string}`): Promise<ReceiptInfo | null>;
  getBlockTime(blockNumber: bigint): Promise<Date>;
};

const WATCHED = new Set<string>([getAddress(USDG), getAddress(SIGNET_TOKEN.address)]);

export const chainReader: ChainReader = {
  async getReceipt(txHash) {
    const receipt = await publicClient().getTransactionReceipt({ hash: txHash }).catch(() => null);
    if (!receipt) return null;
    const logs = parseEventLogs({
      abi: ERC20_ABI,
      eventName: "Transfer",
      logs: receipt.logs.filter((l) => WATCHED.has(getAddress(l.address))),
    });
    return {
      success: receipt.status === "success",
      blockNumber: receipt.blockNumber,
      transfers: logs.map((l) => ({
        token: getAddress(l.address),
        logIndex: Number(l.logIndex ?? 0),
        from: getAddress(l.args.from),
        to: getAddress(l.args.to),
        value: l.args.value,
      })),
    };
  },
  async getBlockTime(blockNumber) {
    const block = await publicClient().getBlock({ blockNumber });
    return new Date(Number(block.timestamp) * 1000);
  },
};

export type TokenLog = {
  txHash: `0x${string}`;
  logIndex: number;
  blockNumber: bigint;
  from: `0x${string}`;
  to: `0x${string}`;
  value: bigint;
};

export type IngestResult = { seal: Seal; created: boolean } | { seal: null; skipped: string };

export type NewSeal = {
  kind: SealKind;
  txHash: string;
  logIndex: number;
  blockNumber: bigint;
  blockTime: Date;
  fromAddress: string;
  toAddress: string;
  amount: bigint;
  decimals: number;
  tokenSymbol: string;
  transferId: string | null;
  ctx: Pick<SealInput, "isFirstAgentSend" | "isFirstUserSend" | "secondsSinceFund">;
};

type TransferWithSender = Transfer & { fromUser: User | null };

function matchUsdgLog(transfers: DecodedTransfer[], t: Transfer): DecodedTransfer | null {
  const usdg = transfers.filter((x) => x.token === getAddress(USDG));
  const exact = usdg.find(
    (x) => x.from === getAddress(t.fromAddress) && x.to === getAddress(t.toAddress) && x.value === t.amountMicro,
  );
  if (exact) return exact;
  // A Top-up's USDG arrives from the pool, not from the row's sender — the
  // record route verified it on recipient + amount, so match the same way.
  if (t.kind === "TOPUP") {
    return usdg.find((x) => x.to === getAddress(t.toAddress) && x.value === t.amountMicro) ?? null;
  }
  return null;
}

/** PAYMENT-only rarity context, computed from Signet's own ledger + block times. */
async function paymentContext(t: TransferWithSender, blockTime: Date, reader: ChainReader): Promise<NewSeal["ctx"]> {
  const sender = t.fromUser;
  if (!sender || t.kind !== "SEND") return {};
  const block = t.blockNumber ?? 0n;
  const earlierSends = await db.transfer.count({
    where: {
      fromUserId: sender.id,
      kind: "SEND",
      status: "CONFIRMED",
      NOT: { id: t.id },
      OR: [
        { blockNumber: { lt: block } },
        { blockNumber: block, confirmedAt: { lt: t.confirmedAt ?? new Date(0) } },
      ],
    },
  });
  const isFirst = earlierSends === 0;
  const ctx: NewSeal["ctx"] = {
    isFirstAgentSend: sender.type === "AGENT" && isFirst,
    isFirstUserSend: sender.type === "HUMAN" && isFirst,
    secondsSinceFund: null,
  };
  if (sender.type === "AGENT") {
    const fund = await db.transfer.findFirst({
      where: { toUserId: sender.id, kind: "FUND", status: "CONFIRMED", blockNumber: { lte: block } },
      orderBy: [{ blockNumber: "desc" }, { confirmedAt: "desc" }],
    });
    if (fund?.blockNumber != null) {
      const fundTime = await reader.getBlockTime(fund.blockNumber);
      ctx.secondsSinceFund = Math.max(0, Math.round((blockTime.getTime() - fundTime.getTime()) / 1000));
    }
  }
  return ctx;
}

/** Everything needed to seal a confirmed transfer, or why it can't be. */
export async function resolvePayment(transferId: string, reader: ChainReader = chainReader): Promise<NewSeal | { skipped: string }> {
  const t = await db.transfer.findUnique({ where: { id: transferId }, include: { fromUser: true } });
  if (!t) return { skipped: "transfer not found" };
  if (t.status !== "CONFIRMED" || !t.txHash) return { skipped: "not a confirmed on-chain transfer" };
  if (t.token !== "USDG") return { skipped: "only USDG transfers become seals" };

  const receipt = await reader.getReceipt(t.txHash as `0x${string}`);
  if (!receipt || !receipt.success) return { skipped: "receipt missing or reverted" };
  const log = matchUsdgLog(receipt.transfers, t);
  if (!log) return { skipped: "no USDG Transfer log matches sender, recipient, and amount" };

  const blockTime = await reader.getBlockTime(receipt.blockNumber);
  return {
    kind: "PAYMENT",
    txHash: t.txHash,
    logIndex: log.logIndex,
    blockNumber: receipt.blockNumber,
    blockTime,
    fromAddress: log.from,
    toAddress: log.to,
    amount: log.value,
    decimals: USDG_DECIMALS,
    tokenSymbol: "USDG",
    transferId: t.id,
    ctx: await paymentContext(t, blockTime, reader),
  };
}

/**
 * Insert with a chain-order ordinal. Idempotent on (txHash, logIndex). If the
 * chain-order slot is already held (a later-chain seal was persisted first),
 * append and flag — never renumber a public seal.
 */
async function insertSeal(n: NewSeal): Promise<IngestResult> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const before = await db.seal.count({
      where: {
        kind: n.kind,
        OR: [{ blockNumber: { lt: n.blockNumber } }, { blockNumber: n.blockNumber, logIndex: { lt: n.logIndex } }],
      },
    });
    let ordinal = before + 1;
    let ordinalRaced = false;
    const taken = await db.seal.findUnique({ where: { kind_ordinal: { kind: n.kind, ordinal } } });
    if (taken) {
      const max = await db.seal.aggregate({ where: { kind: n.kind }, _max: { ordinal: true } });
      ordinal = (max._max.ordinal ?? 0) + 1;
      ordinalRaced = true;
    }
    const scored = scoreSeal({
      kind: n.kind,
      txHash: n.txHash,
      amount: n.amount,
      decimals: n.decimals,
      ordinal,
      blockTime: n.blockTime,
      ...n.ctx,
    });
    try {
      const seal = await db.seal.create({
        data: {
          kind: n.kind,
          txHash: n.txHash,
          logIndex: n.logIndex,
          blockNumber: n.blockNumber,
          blockTime: n.blockTime,
          fromAddress: n.fromAddress,
          toAddress: n.toAddress,
          amount: n.amount.toString(),
          tokenSymbol: n.tokenSymbol,
          ordinal,
          ordinalRaced,
          score: scored.score,
          tier: scored.tier,
          traits: JSON.stringify(scored.traits),
          rarityVersion: scored.rarityVersion,
          transferId: n.transferId,
        },
      });
      return { seal, created: true };
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        const dup = await db.seal.findUnique({ where: { txHash_logIndex: { txHash: n.txHash, logIndex: n.logIndex } } });
        if (dup) return { seal: dup, created: false };
        continue; // the ordinal collided with a concurrent insert — recompute
      }
      throw e;
    }
  }
  throw new Error(`seal ordinal for ${n.txHash}:${n.logIndex} could not be assigned after 5 attempts`);
}

export async function ingestTransfer(transferId: string, reader: ChainReader = chainReader): Promise<IngestResult> {
  const existing = await db.seal.findUnique({ where: { transferId } });
  if (existing) return { seal: existing, created: false };
  const resolved = await resolvePayment(transferId, reader);
  if ("skipped" in resolved) return { seal: null, skipped: resolved.skipped };
  return insertSeal(resolved);
}

export async function ingestTokenLog(log: TokenLog, reader: ChainReader = chainReader): Promise<IngestResult> {
  const existing = await db.seal.findUnique({ where: { txHash_logIndex: { txHash: log.txHash, logIndex: log.logIndex } } });
  if (existing) return { seal: existing, created: false };
  const blockTime = await reader.getBlockTime(log.blockNumber);
  return insertSeal({
    kind: "TOKEN",
    txHash: log.txHash,
    logIndex: log.logIndex,
    blockNumber: log.blockNumber,
    blockTime,
    fromAddress: getAddress(log.from),
    toAddress: getAddress(log.to),
    amount: log.value,
    decimals: SIGNET_TOKEN.decimals,
    tokenSymbol: SIGNET_TOKEN.symbol,
    transferId: null,
    ctx: {},
  });
}

/**
 * Seal every confirmed USDG transfer that has no seal yet, in ascending chain
 * order. Resolves every log index first so the sort is exact (spec §6).
 */
export async function backfillTransfers(reader: ChainReader = chainReader): Promise<{ created: number; skipped: number }> {
  const rows = await db.transfer.findMany({
    where: { status: "CONFIRMED", token: "USDG", txHash: { not: null }, seal: null },
    select: { id: true },
  });
  const resolved: NewSeal[] = [];
  let skipped = 0;
  for (const { id } of rows) {
    const r = await resolvePayment(id, reader);
    if ("skipped" in r) skipped++;
    else resolved.push(r);
  }
  resolved.sort((a, b) => (a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1));
  let created = 0;
  for (const n of resolved) {
    const r = await insertSeal(n);
    if (r.seal && "created" in r && r.created) created++;
  }
  return { created, skipped };
}
```

- [ ] **Step 4: Run — expect pass**

Run: `npx vitest run src/tests/seals-ingest.test.ts`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/seals/ingest.ts src/tests/seals-ingest.test.ts
git commit -m "feat(seals): ingest with chain-order ordinals and the race rule

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 4: Event hook, instrumentation, backfill script

Implements spec §6 (live ingestion) and §7 (hook only when enabled, never blocking a transfer).

**Files:**
- Create: `src/lib/seals/hook.ts`
- Modify: `src/instrumentation.ts`
- Create: `scripts/seals-backfill.ts`
- Modify: `package.json` (script `seals:backfill`)
- Test: `src/tests/seals-hook.test.ts`

**Interfaces:**
- Consumes: `onEvent` from `events.ts`; `ingestTransfer` from `ingest.ts`; `backfillTransfers`.
- Produces: `registerSealHook(ingest?: (id: string) => Promise<unknown>): () => void` — idempotent per process; returns an unregister function.

- [ ] **Step 1: Write the failing test**

```ts
// src/tests/seals-hook.test.ts
import { describe, expect, it } from "vitest";
import { emitEvent } from "@/lib/events";
import { registerSealHook } from "@/lib/seals/hook";

describe("seal hook", () => {
  it("ingests on transfer.confirmed only, never throws into the bus, and unregisters", async () => {
    const seen: string[] = [];
    const off = registerSealHook(async (id) => {
      seen.push(id);
      if (id === "boom") throw new Error("ingest failed");
    });

    emitEvent({ type: "transfer.confirmed", forUserIds: [], data: { transferId: "t1" } });
    emitEvent({ type: "transfer.sent", forUserIds: [], data: { transferId: "t2" } });
    emitEvent({ type: "transfer.confirmed", forUserIds: [], data: {} });
    expect(() => emitEvent({ type: "transfer.confirmed", forUserIds: [], data: { transferId: "boom" } })).not.toThrow();
    await new Promise((r) => setTimeout(r, 10));
    expect(seen).toEqual(["t1", "boom"]);

    off();
    emitEvent({ type: "transfer.confirmed", forUserIds: [], data: { transferId: "t3" } });
    await new Promise((r) => setTimeout(r, 10));
    expect(seen).toEqual(["t1", "boom"]);
  });

  it("registering twice does not double-ingest", async () => {
    const seen: string[] = [];
    const off1 = registerSealHook(async (id) => {
      seen.push(id);
    });
    const off2 = registerSealHook(async (id) => {
      seen.push(`dup:${id}`);
    });
    emitEvent({ type: "transfer.confirmed", forUserIds: [], data: { transferId: "once" } });
    await new Promise((r) => setTimeout(r, 10));
    expect(seen).toEqual(["once"]);
    off1();
    off2();
  });
});
```

- [ ] **Step 2: Run — expect failure**

Run: `npx vitest run src/tests/seals-hook.test.ts`
Expected: FAIL — cannot find module `@/lib/seals/hook`.

- [ ] **Step 3: Implement the hook**

```ts
// src/lib/seals/hook.ts
// Event bus → seal ingest. Registered once per process, and only when the
// flag is on (see instrumentation.ts). Fire-and-forget: nothing here may
// block, slow, or fail a transfer (spec §7).
import { onEvent } from "../events";
import { ingestTransfer } from "./ingest";

const g = globalThis as unknown as { __signetSealHookOff?: () => void };

export function registerSealHook(ingest: (transferId: string) => Promise<unknown> = ingestTransfer): () => void {
  if (g.__signetSealHookOff) return g.__signetSealHookOff;
  const unsubscribe = onEvent((e) => {
    if (e.type !== "transfer.confirmed") return;
    const id = e.data.transferId;
    if (typeof id !== "string") return;
    void ingest(id).catch((err) => console.error("[seals] ingest failed for transfer", id, err));
  });
  const off = () => {
    unsubscribe();
    g.__signetSealHookOff = undefined;
  };
  g.__signetSealHookOff = off;
  return off;
}
```

- [ ] **Step 4: Wire instrumentation**

Replace the body of `register()` in `src/instrumentation.ts`:

```ts
// Next.js instrumentation hook — runs once per server boot.
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("./lib/webhooks"); // wire event bus → webhook delivery
    const { isEnabled } = await import("./lib/features");
    if (isEnabled("seals")) {
      const { registerSealHook } = await import("./lib/seals/hook");
      registerSealHook(); // spec §7: not registered at all when the flag is off
    }
    const { settlePendingTransfers } = await import("./lib/boot");
    await settlePendingTransfers();
  }
}
```

- [ ] **Step 5: Backfill script (payments now; token logs are appended in Task 6)**

```ts
// scripts/seals-backfill.ts
// Backfill seals in ascending chain order so ordinals are final before the
// flag goes live (spec §6). Idempotent — safe to re-run any time.
//   npx tsx scripts/seals-backfill.ts
import { backfillTransfers } from "../src/lib/seals/ingest";

async function main() {
  console.log("✦ signet seals backfill");
  const payments = await backfillTransfers();
  console.log(`  payments: ${payments.created} sealed, ${payments.skipped} skipped`);
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error("✕ backfill failed:", e);
    process.exit(1);
  });
```

Add to `package.json` scripts: `"seals:backfill": "tsx scripts/seals-backfill.ts"`.

- [ ] **Step 6: Run tests, typecheck, commit**

Run: `npx vitest run src/tests/seals-hook.test.ts && npm run typecheck`
Expected: PASS, no type errors.

```bash
git add src/lib/seals/hook.ts src/instrumentation.ts scripts/seals-backfill.ts package.json src/tests/seals-hook.test.ts
git commit -m "feat(seals): flag-gated event hook and backfill script

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 5: Read models and API — list with privacy, by-hash with provisional, privacy toggle

Implements spec §6 (on-demand render), §8 (privacy), and the JSON half of §5.

**Files:**
- Create: `src/lib/seals/query.ts`
- Create: `src/app/api/seals/route.ts`
- Create: `src/app/api/seal/[hash]/route.ts`
- Create: `src/app/api/me/seals-public/route.ts`
- Modify: `src/lib/serialize.ts` (`sealsPublic` on humans)
- Modify: `src/lib/useSession.ts` (`sealsPublic?: boolean` on `SessionUser`)
- Test: `src/tests/seals-query.test.ts`

**Interfaces:**
- Consumes: `resolvePayment`, `chainReader`, `ChainReader` from `ingest.ts`; `scoreSeal` from `rarity.ts`; `isEnabled`; `readSession`, `requireHuman`, `rejectAgentBearer` from `guards.ts`; `handler`, `json`, `readJson`, `ApiError` from `http.ts`.
- Produces:
  - `type SealParty = { username: string; avatarSeed: string; type: "HUMAN" | "AGENT" } | null`
  - `type SealView = { id: string | null; kind; txHash; logIndex; blockNumber: string; blockTime: string; fromAddress; toAddress; amount: string; decimals: number; tokenSymbol; ordinal: number | null; ordinalRaced: boolean; score; tier; traits: FiredTrait[]; rarityVersion; provisional: boolean; from: SealParty; to: SealParty }`
  - `listSeals(p: { tab: "latest" | "rarest" | "mine"; cursor?: string | null; limit?: number; viewerAddress?: string | null }): Promise<{ seals: SealView[]; nextCursor: string | null }>`
  - `getSealsByHash(txHash: string, reader?: ChainReader): Promise<{ seals: SealView[]; provisional: boolean } | null>`
  - `HASH_RE = /^0x[0-9a-fA-F]{64}$/`
  - Routes: `GET /api/seals?tab=&cursor=&limit=` → `{ seals, nextCursor }`; `GET /api/seal/[hash]` → `{ seals, provisional }`; `POST /api/me/seals-public { enabled: boolean }` → `{ user }`. All three return `404 { code: "NOT_FOUND" }` when the flag is off.

- [ ] **Step 1: Write the failing tests**

```ts
// src/tests/seals-query.test.ts
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

process.env.DATABASE_URL = "file:./test.db";
process.env.NEXT_PUBLIC_FEATURES = "seals";

const { db } = await import("@/lib/db");
const { resetDb } = await import("@/tests/helpers/reset");
const { signSession } = await import("@/lib/session");
const { listSeals, getSealsByHash } = await import("@/lib/seals/query");
const { USDG } = await import("@/lib/chain");
const listRoute = await import("@/app/api/seals/route");
const oneRoute = await import("@/app/api/seal/[hash]/route");
const toggleRoute = await import("@/app/api/me/seals-public/route");
type ChainReader = import("@/lib/seals/ingest").ChainReader;

const ALICE = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const BOB = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const CAROL = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const STRANGER = "0x9000000000000000000000000000000000000009";
const hx = (n: number) => `0x${createHash("sha256").update(`query-${n}`).digest("hex")}`;

let alice = { id: "", cookie: "" };
let bob = { id: "", cookie: "" };

async function seal(p: { hash: string; block: number; from: string; to: string; score: number; tier: string; ordinal: number; kind?: string }) {
  return db.seal.create({
    data: {
      kind: p.kind ?? "PAYMENT",
      txHash: p.hash,
      logIndex: 0,
      blockNumber: BigInt(p.block),
      blockTime: new Date(1_700_000_000_000 + p.block * 1000),
      fromAddress: p.from,
      toAddress: p.to,
      amount: "1000000",
      tokenSymbol: "USDG",
      ordinal: p.ordinal,
      score: p.score,
      tier: p.tier,
      traits: "[]",
    },
  });
}

beforeAll(() => {
  execSync("npx prisma db push --skip-generate --accept-data-loss", { env: { ...process.env }, stdio: "pipe" });
});
afterAll(() => {
  delete process.env.NEXT_PUBLIC_FEATURES;
});

beforeEach(async () => {
  await resetDb(db);
  const a = await db.user.create({ data: { type: "HUMAN", username: "alice", address: ALICE, avatarSeed: "a" } });
  const b = await db.user.create({ data: { type: "HUMAN", username: "bob", address: BOB, avatarSeed: "b" } });
  await db.user.create({ data: { type: "HUMAN", username: "carol", address: CAROL, avatarSeed: "c" } });
  alice = { id: a.id, cookie: `sig_session=${signSession({ userId: a.id, address: ALICE })}` };
  bob = { id: b.id, cookie: `sig_session=${signSession({ userId: b.id, address: BOB })}` };
  // Three payment seals + one token seal between strangers.
  await seal({ hash: hx(1), block: 10, from: ALICE, to: BOB, score: 5, tier: "COMMON", ordinal: 1 });
  await seal({ hash: hx(2), block: 20, from: ALICE, to: CAROL, score: 50, tier: "EPIC", ordinal: 2 });
  await seal({ hash: hx(3), block: 30, from: CAROL, to: ALICE, score: 15, tier: "UNCOMMON", ordinal: 3 });
  await seal({ hash: hx(4), block: 40, from: STRANGER, to: STRANGER, score: 90, tier: "LEGENDARY", ordinal: 1, kind: "TOKEN" });
});

describe("listSeals", () => {
  it("latest is newest chain-first; rarest is score-desc; usernames resolved", async () => {
    const latest = await listSeals({ tab: "latest" });
    expect(latest.seals.map((s) => s.txHash)).toEqual([hx(4), hx(3), hx(2), hx(1)]);
    expect(latest.seals[1].to?.username).toBe("alice");
    expect(latest.seals[0].from).toBeNull(); // stranger: no Signet account

    const rarest = await listSeals({ tab: "rarest" });
    expect(rarest.seals.map((s) => s.score)).toEqual([90, 50, 15, 5]);
  });

  it("paginates with a cursor and never repeats", async () => {
    const p1 = await listSeals({ tab: "latest", limit: 3 });
    expect(p1.seals).toHaveLength(3);
    expect(p1.nextCursor).toBeTruthy();
    const p2 = await listSeals({ tab: "latest", limit: 3, cursor: p1.nextCursor });
    expect(p2.seals.map((s) => s.txHash)).toEqual([hx(1)]);
    expect(p2.nextCursor).toBeNull();
  });

  it("mine = sender or recipient, ignores the privacy filter, empty without a viewer", async () => {
    await db.user.update({ where: { id: bob.id }, data: { sealsPublic: false } });
    const mine = await listSeals({ tab: "mine", viewerAddress: ALICE });
    expect(mine.seals.map((s) => s.txHash).sort()).toEqual([hx(1), hx(2), hx(3)].sort());
    expect((await listSeals({ tab: "mine" })).seals).toEqual([]);
  });

  it("privacy: either party opting out unlists; both out then one in stays unlisted; no Seal writes", async () => {
    const before = await db.seal.findMany({ orderBy: { txHash: "asc" } });

    await db.user.update({ where: { id: bob.id }, data: { sealsPublic: false } });
    let latest = await listSeals({ tab: "latest" });
    expect(latest.seals.map((s) => s.txHash)).toEqual([hx(4), hx(3), hx(2)]); // hx(1) involves bob

    await db.user.update({ where: { id: alice.id }, data: { sealsPublic: false } });
    latest = await listSeals({ tab: "latest" });
    expect(latest.seals.map((s) => s.txHash)).toEqual([hx(4)]); // every payment involves alice

    await db.user.update({ where: { id: bob.id }, data: { sealsPublic: true } });
    latest = await listSeals({ tab: "latest" });
    expect(latest.seals.map((s) => s.txHash)).toEqual([hx(4)]); // alice still objects

    await db.user.update({ where: { id: alice.id }, data: { sealsPublic: true } });
    latest = await listSeals({ tab: "latest" });
    expect(latest.seals).toHaveLength(4);

    expect(await db.seal.findMany({ orderBy: { txHash: "asc" } })).toEqual(before);
  });
});

describe("getSealsByHash", () => {
  it("returns indexed seals, null for unknown, and a provisional card that writes nothing", async () => {
    const found = await getSealsByHash(hx(2));
    expect(found?.provisional).toBe(false);
    expect(found?.seals[0].tier).toBe("EPIC");

    expect(await getSealsByHash(hx(99))).toBeNull();

    // A confirmed Signet transfer that the indexer hasn't reached yet.
    const t = await db.transfer.create({
      data: {
        kind: "SEND", fromUserId: alice.id, toUserId: bob.id, fromAddress: ALICE, toAddress: BOB,
        amountMicro: 7_000_000n, token: "USDG", status: "CONFIRMED", txHash: hx(50), blockNumber: 500n, confirmedAt: new Date(),
      },
    });
    const reader: ChainReader = {
      getReceipt: async () => ({ success: true, blockNumber: 500n, transfers: [{ token: USDG, logIndex: 1, from: ALICE, to: BOB, value: 7_000_000n }] }),
      getBlockTime: async () => new Date("2026-06-01T10:00:00Z"),
    };
    const prov = await getSealsByHash(hx(50), reader);
    expect(prov?.provisional).toBe(true);
    expect(prov?.seals[0].ordinal).toBeNull();
    expect(prov?.seals[0].traits.map((x) => x.key).filter((k) => !k.startsWith("hash."))).toEqual(["time.onTheHour", "amount.round"]);
    expect(await db.seal.count({ where: { txHash: hx(50) } })).toBe(0);
    expect(t.id).toBeTruthy();
  });
});

describe("routes", () => {
  const get = (url: string, cookie?: string) => new Request(`http://t${url}`, { headers: cookie ? { cookie } : {} });

  it("GET /api/seals and /api/seal/:hash serve JSON; malformed and unknown hashes 404", async () => {
    const list = await listRoute.GET(get("/api/seals?tab=rarest&limit=2"), {} as never);
    expect(list.status).toBe(200);
    expect(((await list.json()) as { seals: { score: number }[] }).seals.map((s) => s.score)).toEqual([90, 50]);

    const one = await oneRoute.GET(get(`/api/seal/${hx(2)}`), { params: Promise.resolve({ hash: hx(2) }) });
    expect(one.status).toBe(200);
    expect((await oneRoute.GET(get("/api/seal/nope"), { params: Promise.resolve({ hash: "nope" }) })).status).toBe(404);
    expect((await oneRoute.GET(get(`/api/seal/${hx(99)}`), { params: Promise.resolve({ hash: hx(99) }) })).status).toBe(404);
  });

  it("POST /api/me/seals-public flips the preference and returns it", async () => {
    const res = await toggleRoute.POST(
      new Request("http://t/api/me/seals-public", { method: "POST", headers: { "content-type": "application/json", cookie: alice.cookie }, body: JSON.stringify({ enabled: false }) }),
      {} as never,
    );
    expect(res.status).toBe(200);
    expect(((await res.json()) as { user: { sealsPublic: boolean } }).user.sealsPublic).toBe(false);
    expect((await db.user.findUniqueOrThrow({ where: { id: alice.id } })).sealsPublic).toBe(false);
  });

  it("every seal route is 404 when the flag is off", async () => {
    process.env.NEXT_PUBLIC_FEATURES = "";
    try {
      expect((await listRoute.GET(get("/api/seals"), {} as never)).status).toBe(404);
      expect((await oneRoute.GET(get(`/api/seal/${hx(2)}`), { params: Promise.resolve({ hash: hx(2) }) })).status).toBe(404);
      const t = await toggleRoute.POST(
        new Request("http://t/api/me/seals-public", { method: "POST", headers: { "content-type": "application/json", cookie: alice.cookie }, body: JSON.stringify({ enabled: true }) }),
        {} as never,
      );
      expect(t.status).toBe(404);
    } finally {
      process.env.NEXT_PUBLIC_FEATURES = "seals";
    }
  });
});
```

- [ ] **Step 2: Run — expect failure**

Run: `npx vitest run src/tests/seals-query.test.ts`
Expected: FAIL — cannot find module `@/lib/seals/query`.

- [ ] **Step 3: Implement `query.ts`**

```ts
// src/lib/seals/query.ts
// Read models for seals: privacy-aware listings (spec §8) and lookup by hash
// with a never-persisted provisional render for seals-to-be (spec §6).
import { Prisma, type Seal } from "@prisma/client";
import { getAddress } from "viem";
import { SIGNET_TOKEN, USDG_DECIMALS } from "../chain";
import { db } from "../db";
import { chainReader, resolvePayment, type ChainReader } from "./ingest";
import { scoreSeal, type FiredTrait, type SealKind, type Tier } from "./rarity";

export const HASH_RE = /^0x[0-9a-fA-F]{64}$/;

export type SealParty = { username: string; avatarSeed: string; type: "HUMAN" | "AGENT" } | null;

export type SealView = {
  id: string | null;
  kind: SealKind;
  txHash: string;
  logIndex: number;
  blockNumber: string;
  blockTime: string;
  fromAddress: string;
  toAddress: string;
  amount: string;
  decimals: number;
  tokenSymbol: string;
  ordinal: number | null;
  ordinalRaced: boolean;
  score: number;
  tier: Tier;
  traits: FiredTrait[];
  rarityVersion: number;
  provisional: boolean;
  from: SealParty;
  to: SealParty;
};

type PartyMap = Map<string, SealParty>;

async function partiesFor(addresses: string[]): Promise<PartyMap> {
  const unique = [...new Set(addresses.map((a) => getAddress(a)))];
  const users = unique.length ? await db.user.findMany({ where: { address: { in: unique } } }) : [];
  const map: PartyMap = new Map();
  for (const u of users) map.set(u.address, { username: u.username, avatarSeed: u.avatarSeed, type: u.type as "HUMAN" | "AGENT" });
  return map;
}

function decimalsFor(symbol: string): number {
  return symbol === SIGNET_TOKEN.symbol ? SIGNET_TOKEN.decimals : USDG_DECIMALS;
}

function toView(s: Seal, parties: PartyMap): SealView {
  return {
    id: s.id,
    kind: s.kind as SealKind,
    txHash: s.txHash,
    logIndex: s.logIndex,
    blockNumber: s.blockNumber.toString(),
    blockTime: s.blockTime.toISOString(),
    fromAddress: s.fromAddress,
    toAddress: s.toAddress,
    amount: s.amount,
    decimals: decimalsFor(s.tokenSymbol),
    tokenSymbol: s.tokenSymbol,
    ordinal: s.ordinal,
    ordinalRaced: s.ordinalRaced,
    score: s.score,
    tier: s.tier as Tier,
    traits: JSON.parse(s.traits) as FiredTrait[],
    rarityVersion: s.rarityVersion,
    provisional: false,
    from: parties.get(getAddress(s.fromAddress)) ?? null,
    to: parties.get(getAddress(s.toAddress)) ?? null,
  };
}

/** Addresses of Signet users who opted out of public listings. */
async function optedOutAddresses(): Promise<string[]> {
  const users = await db.user.findMany({ where: { sealsPublic: false }, select: { address: true } });
  return users.map((u) => u.address);
}

export async function listSeals(p: {
  tab: "latest" | "rarest" | "mine";
  cursor?: string | null;
  limit?: number;
  viewerAddress?: string | null;
}): Promise<{ seals: SealView[]; nextCursor: string | null }> {
  const limit = Math.min(Math.max(p.limit ?? 24, 1), 60);

  let where: Prisma.SealWhereInput;
  if (p.tab === "mine") {
    if (!p.viewerAddress) return { seals: [], nextCursor: null };
    const me = getAddress(p.viewerAddress);
    where = { OR: [{ fromAddress: me }, { toAddress: me }] };
  } else {
    // Spec §8: listed only if every participating Signet user consents.
    const hidden = await optedOutAddresses();
    where = hidden.length ? { fromAddress: { notIn: hidden }, toAddress: { notIn: hidden } } : {};
  }

  const orderBy =
    p.tab === "rarest"
      ? [{ score: "desc" as const }, { blockNumber: "desc" as const }, { logIndex: "desc" as const }]
      : [{ blockNumber: "desc" as const }, { logIndex: "desc" as const }];

  const rows = await db.seal.findMany({
    where,
    orderBy,
    take: limit + 1,
    ...(p.cursor ? { cursor: { id: p.cursor }, skip: 1 } : {}),
  });
  // Cursor = last row of THIS page; the next query skips it. Using the popped
  // lookahead row here would silently drop one seal at every page boundary.
  let nextCursor: string | null = null;
  if (rows.length > limit) {
    rows.pop();
    nextCursor = rows[rows.length - 1].id;
  }
  const parties = await partiesFor(rows.flatMap((r) => [r.fromAddress, r.toAddress]));
  return { seals: rows.map((r) => toView(r, parties)), nextCursor };
}

export async function getSealsByHash(
  txHash: string,
  reader: ChainReader = chainReader,
): Promise<{ seals: SealView[]; provisional: boolean } | null> {
  if (!HASH_RE.test(txHash)) return null;
  const hash = txHash.toLowerCase();

  const rows = await db.seal.findMany({
    where: { txHash: { in: [hash, txHash] } },
    orderBy: { logIndex: "asc" },
  });
  if (rows.length) {
    const parties = await partiesFor(rows.flatMap((r) => [r.fromAddress, r.toAddress]));
    return { seals: rows.map((r) => toView(r, parties)), provisional: false };
  }

  // Provisional: a confirmed Signet payment the indexer hasn't reached.
  const transfer = await db.transfer.findFirst({ where: { txHash: { in: [hash, txHash] } } });
  if (transfer) {
    const resolved = await resolvePayment(transfer.id, reader);
    if ("skipped" in resolved) return null;
    // Ordinal and payment-context traits are omitted until indexed (spec §6).
    const scored = scoreSeal({
      kind: "PAYMENT",
      txHash: resolved.txHash,
      amount: resolved.amount,
      decimals: resolved.decimals,
      ordinal: null,
      blockTime: resolved.blockTime,
    });
    const parties = await partiesFor([resolved.fromAddress, resolved.toAddress]);
    return {
      provisional: true,
      seals: [
        {
          id: null,
          kind: "PAYMENT",
          txHash: resolved.txHash,
          logIndex: resolved.logIndex,
          blockNumber: resolved.blockNumber.toString(),
          blockTime: resolved.blockTime.toISOString(),
          fromAddress: resolved.fromAddress,
          toAddress: resolved.toAddress,
          amount: resolved.amount.toString(),
          decimals: resolved.decimals,
          tokenSymbol: resolved.tokenSymbol,
          ordinal: null,
          ordinalRaced: false,
          score: scored.score,
          tier: scored.tier,
          traits: scored.traits,
          rarityVersion: scored.rarityVersion,
          provisional: true,
          from: parties.get(getAddress(resolved.fromAddress)) ?? null,
          to: parties.get(getAddress(resolved.toAddress)) ?? null,
        },
      ],
    };
  }

  // Provisional: a $sig17z transfer the scanner hasn't reached.
  const receipt = await reader.getReceipt(txHash as `0x${string}`);
  if (!receipt || !receipt.success) return null;
  const tokenLogs = receipt.transfers.filter((t) => t.token === getAddress(SIGNET_TOKEN.address));
  if (!tokenLogs.length) return null;
  const blockTime = await reader.getBlockTime(receipt.blockNumber);
  const parties = await partiesFor(tokenLogs.flatMap((l) => [l.from, l.to]));
  return {
    provisional: true,
    seals: tokenLogs
      .sort((a, b) => a.logIndex - b.logIndex)
      .map((l) => {
        const scored = scoreSeal({ kind: "TOKEN", txHash, amount: l.value, decimals: SIGNET_TOKEN.decimals, ordinal: null, blockTime });
        return {
          id: null,
          kind: "TOKEN" as const,
          txHash,
          logIndex: l.logIndex,
          blockNumber: receipt.blockNumber.toString(),
          blockTime: blockTime.toISOString(),
          fromAddress: l.from,
          toAddress: l.to,
          amount: l.value.toString(),
          decimals: SIGNET_TOKEN.decimals,
          tokenSymbol: SIGNET_TOKEN.symbol,
          ordinal: null,
          ordinalRaced: false,
          score: scored.score,
          tier: scored.tier,
          traits: scored.traits,
          rarityVersion: scored.rarityVersion,
          provisional: true,
          from: parties.get(l.from) ?? null,
          to: parties.get(l.to) ?? null,
        };
      }),
  };
}
```

- [ ] **Step 4: The three routes**

```ts
// src/app/api/seals/route.ts
import { isEnabled } from "@/lib/features";
import { readSession } from "@/lib/guards";
import { ApiError, handler, json } from "@/lib/http";
import { listSeals } from "@/lib/seals/query";

export const GET = handler(async (req) => {
  if (!isEnabled("seals")) throw new ApiError(404, "NOT_FOUND", "not found");
  const url = new URL(req.url);
  const tabParam = url.searchParams.get("tab") ?? "latest";
  const tab = tabParam === "rarest" || tabParam === "mine" ? tabParam : "latest";
  const session = readSession(req);
  if (tab !== "mine") {
    // Token seals are discovered lazily; never let the scan delay a listing.
    void import("@/lib/seals/tokenLogs")
      .then((m) => m.refreshRecentTokenSeals())
      .catch((e) => console.error("[seals] token refresh failed", e));
  }
  const result = await listSeals({
    tab,
    cursor: url.searchParams.get("cursor"),
    limit: Number(url.searchParams.get("limit") ?? 24) || 24,
    viewerAddress: session?.address ?? null,
  });
  return json(result);
});
```

Until Task 6 lands, create `src/lib/seals/tokenLogs.ts` with just `export async function refreshRecentTokenSeals(): Promise<number> { return 0; }` so this compiles; Task 6 replaces it.

```ts
// src/app/api/seal/[hash]/route.ts
import { isEnabled } from "@/lib/features";
import { ApiError, handler, json } from "@/lib/http";
import { HASH_RE, getSealsByHash } from "@/lib/seals/query";

type Ctx = { params: Promise<{ hash: string }> };

export const GET = handler<Ctx>(async (_req, ctx) => {
  if (!isEnabled("seals")) throw new ApiError(404, "NOT_FOUND", "not found");
  const { hash } = await ctx.params;
  if (!HASH_RE.test(hash)) throw new ApiError(404, "NOT_FOUND", "not a transaction hash");
  const found = await getSealsByHash(hash);
  if (!found) throw new ApiError(404, "NOT_FOUND", "no seal for this transaction");
  return json(found);
});
```

```ts
// src/app/api/me/seals-public/route.ts
import { z } from "zod";
import { db } from "@/lib/db";
import { isEnabled } from "@/lib/features";
import { rejectAgentBearer, requireHuman } from "@/lib/guards";
import { ApiError, handler, json, readJson } from "@/lib/http";
import { publicUser } from "@/lib/serialize";

const Body = z.object({ enabled: z.boolean() });

// Spec §8: the preference lives on User and is evaluated at read time.
export const POST = handler(async (req) => {
  if (!isEnabled("seals")) throw new ApiError(404, "NOT_FOUND", "not found");
  rejectAgentBearer(req);
  const { user } = await requireHuman(req);
  const { enabled } = Body.parse(await readJson(req));
  const updated = await db.user.update({ where: { id: user.id }, data: { sealsPublic: enabled } });
  return json({ user: publicUser(updated) });
});
```

In `src/lib/serialize.ts`, inside `publicUser`, add `sealsPublic: u.sealsPublic,` right after `createdAt`. In `src/lib/useSession.ts`, add `sealsPublic?: boolean;` to `SessionUser`.

- [ ] **Step 5: Run, typecheck, commit**

Run: `npx vitest run src/tests/seals-query.test.ts && npm run typecheck`
Expected: PASS, clean.

```bash
git add src/lib/seals/query.ts src/lib/seals/tokenLogs.ts src/app/api/seals/route.ts "src/app/api/seal/[hash]/route.ts" src/app/api/me/seals-public/route.ts src/lib/serialize.ts src/lib/useSession.ts src/tests/seals-query.test.ts
git commit -m "feat(seals): privacy-aware listings, by-hash lookup with provisional render, privacy toggle

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 6: `$sig17z` token-log scanning

Implements spec §6 (token seals) with a bounded, chunked, cached scan and a history backfill from the deployment block.

**Files:**
- Replace: `src/lib/seals/tokenLogs.ts`
- Modify: `scripts/seals-backfill.ts`
- Test: `src/tests/seals-token-logs.test.ts`

**Interfaces:**
- Consumes: `ingestTokenLog`, `TokenLog`, `chainReader`; `swr` from `cache.ts`; `publicClient`; `env.chainMode`; `SIGNET_TOKEN`.
- Produces:
  - `TRANSFER_EVENT` (viem ABI item)
  - `type LogClient = { getLogs(args): Promise<RawTransferLog[]>; getBlockNumber(): Promise<bigint>; getCode(args: { address }): Promise<string | undefined> }`
  - `scanTokenTransfers(p: { fromBlock: bigint; toBlock: bigint; chunk?: bigint; client?: LogClient }): Promise<TokenLog[]>` — ascending `(blockNumber, logIndex)`
  - `findDeploymentBlock(client: LogClient, address, latest: bigint): Promise<bigint>` — binary search on `getCode`
  - `refreshRecentTokenSeals(p?: { window?: bigint; client?: LogClient }): Promise<number>` — cached via `swr("seals:token-scan", 60_000, 10 * 60_000, …)`; returns seals created; `0` and no RPC in local mode
  - `backfillTokenLogs(p?: { client?: LogClient }): Promise<{ created: number; skipped: number }>`

- [ ] **Step 1: Write the failing test**

```ts
// src/tests/seals-token-logs.test.ts
import { describe, expect, it } from "vitest";
import { findDeploymentBlock, scanTokenTransfers, type LogClient } from "@/lib/seals/tokenLogs";
import { SIGNET_TOKEN } from "@/lib/chain";

const A = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" as const;
const B = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" as const;

function fakeClient(logs: { block: bigint; logIndex: number; hash: `0x${string}` }[], deployedAt = 0n): LogClient & { calls: [bigint, bigint][] } {
  const calls: [bigint, bigint][] = [];
  return {
    calls,
    async getLogs({ fromBlock, toBlock }) {
      calls.push([fromBlock, toBlock]);
      return logs
        .filter((l) => l.block >= fromBlock && l.block <= toBlock)
        .map((l) => ({ blockNumber: l.block, logIndex: l.logIndex, transactionHash: l.hash, args: { from: A, to: B, value: 10n ** 18n } }));
    },
    async getBlockNumber() {
      return 10_000n;
    },
    async getCode({ blockNumber }: { address: `0x${string}`; blockNumber?: bigint }) {
      return (blockNumber ?? 10_000n) >= deployedAt ? "0x6080" : "0x";
    },
  };
}

describe("scanTokenTransfers", () => {
  it("chunks the range, returns ascending (block, logIndex), and covers the last partial chunk", async () => {
    const c = fakeClient([
      { block: 4_500n, logIndex: 2, hash: `0x${"a".repeat(64)}` },
      { block: 4_500n, logIndex: 1, hash: `0x${"b".repeat(64)}` },
      { block: 1_200n, logIndex: 0, hash: `0x${"c".repeat(64)}` },
    ]);
    const out = await scanTokenTransfers({ fromBlock: 1_000n, toBlock: 5_000n, chunk: 2_000n, client: c });
    expect(c.calls).toEqual([
      [1_000n, 2_999n],
      [3_000n, 4_999n],
      [5_000n, 5_000n],
    ]);
    expect(out.map((l) => [l.blockNumber, l.logIndex])).toEqual([
      [1_200n, 0],
      [4_500n, 1],
      [4_500n, 2],
    ]);
    expect(out[0].from).toBe(A);
    expect(out[0].value).toBe(10n ** 18n);
  });

  it("returns nothing for an inverted range without calling the node", async () => {
    const c = fakeClient([]);
    expect(await scanTokenTransfers({ fromBlock: 10n, toBlock: 5n, client: c })).toEqual([]);
    expect(c.calls).toEqual([]);
  });
});

describe("findDeploymentBlock", () => {
  it("binary-searches the first block with code", async () => {
    const DEPLOYED = 6_789n;
    const client: LogClient = {
      getLogs: async () => [],
      getBlockNumber: async () => 10_000n,
      getCode: async ({ blockNumber }: { address: string; blockNumber?: bigint }) => ((blockNumber ?? 10_000n) >= DEPLOYED ? "0x6080" : "0x"),
    };
    expect(await findDeploymentBlock(client, SIGNET_TOKEN.address, 10_000n)).toBe(DEPLOYED);
  });
});
```

- [ ] **Step 2: Run — expect failure**

Run: `npx vitest run src/tests/seals-token-logs.test.ts`
Expected: FAIL — `scanTokenTransfers` is not exported by the Task 5 stub.

- [ ] **Step 3: Implement `tokenLogs.ts`**

```ts
// src/lib/seals/tokenLogs.ts
// Bounded, chunked scan of the $sig17z contract's Transfer logs (spec §6).
// The recent-window refresh is cached with swr so page loads don't re-scan;
// the history backfill starts at the contract's deployment block.
import { parseAbiItem } from "viem";
import { SIGNET_TOKEN } from "../chain";
import { swr } from "../cache";
import { env } from "../env";
import { publicClient } from "../rpc";
import { chainReader, ingestTokenLog, type ChainReader, type TokenLog } from "./ingest";

export const TRANSFER_EVENT = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");

export type RawTransferLog = {
  blockNumber: bigint | null;
  logIndex: number | null;
  transactionHash: `0x${string}` | null;
  args: { from?: `0x${string}`; to?: `0x${string}`; value?: bigint };
};

/** The slice of a viem PublicClient this module needs; tests inject a fake. */
export type LogClient = {
  getLogs(args: { address: `0x${string}`; event: typeof TRANSFER_EVENT; fromBlock: bigint; toBlock: bigint }): Promise<RawTransferLog[]>;
  getBlockNumber(): Promise<bigint>;
  getCode(args: { address: `0x${string}`; blockNumber?: bigint }): Promise<string | undefined>;
};

const DEFAULT_CHUNK = 2_000n;

export async function scanTokenTransfers(p: {
  fromBlock: bigint;
  toBlock: bigint;
  chunk?: bigint;
  client?: LogClient;
}): Promise<TokenLog[]> {
  const client = p.client ?? (publicClient() as unknown as LogClient);
  const chunk = p.chunk ?? DEFAULT_CHUNK;
  const out: TokenLog[] = [];
  for (let from = p.fromBlock; from <= p.toBlock; from += chunk) {
    const to = from + chunk - 1n < p.toBlock ? from + chunk - 1n : p.toBlock;
    const logs = await client.getLogs({ address: SIGNET_TOKEN.address, event: TRANSFER_EVENT, fromBlock: from, toBlock: to });
    for (const l of logs) {
      if (l.blockNumber === null || l.logIndex === null || !l.transactionHash) continue;
      if (!l.args.from || !l.args.to || l.args.value === undefined) continue;
      out.push({
        txHash: l.transactionHash,
        logIndex: l.logIndex,
        blockNumber: l.blockNumber,
        from: l.args.from,
        to: l.args.to,
        value: l.args.value,
      });
    }
  }
  out.sort((a, b) => (a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1));
  return out;
}

/** First block at which the contract has code — a binary search over getCode. */
export async function findDeploymentBlock(client: LogClient, address: `0x${string}`, latest: bigint): Promise<bigint> {
  let lo = 0n;
  let hi = latest;
  while (lo < hi) {
    const mid = (lo + hi) / 2n;
    const code = await client.getCode({ address, blockNumber: mid });
    if (code && code !== "0x") hi = mid;
    else lo = mid + 1n;
  }
  return lo;
}

async function ingestAll(logs: TokenLog[], reader: ChainReader): Promise<{ created: number; skipped: number }> {
  let created = 0;
  let skipped = 0;
  for (const log of logs) {
    const r = await ingestTokenLog(log, reader);
    if (r.seal && "created" in r && r.created) created++;
    else if (!r.seal) skipped++;
  }
  return { created, skipped };
}

/**
 * Scan the most recent `window` blocks and ingest what's new. Cached: at most
 * one scan per minute, whatever the request rate. No-op in local mode, where
 * the token contract does not exist.
 */
export async function refreshRecentTokenSeals(p: { window?: bigint; client?: LogClient; reader?: ChainReader } = {}): Promise<number> {
  if (env.chainMode === "local") return 0;
  const hit = await swr("seals:token-scan", 60_000, 10 * 60_000, async () => {
    const client = p.client ?? (publicClient() as unknown as LogClient);
    const latest = await client.getBlockNumber();
    const window = p.window ?? 10_000n;
    const fromBlock = latest > window ? latest - window : 0n;
    const logs = await scanTokenTransfers({ fromBlock, toBlock: latest, client });
    const r = await ingestAll(logs, p.reader ?? chainReader);
    return r.created;
  });
  return hit?.value ?? 0;
}

/** Full history from the deployment block. Idempotent; used by the backfill script. */
export async function backfillTokenLogs(p: { client?: LogClient; reader?: ChainReader } = {}): Promise<{ created: number; skipped: number }> {
  if (env.chainMode === "local") return { created: 0, skipped: 0 };
  const client = p.client ?? (publicClient() as unknown as LogClient);
  const latest = await client.getBlockNumber();
  const start = await findDeploymentBlock(client, SIGNET_TOKEN.address, latest);
  const logs = await scanTokenTransfers({ fromBlock: start, toBlock: latest, client });
  return ingestAll(logs, p.reader ?? chainReader);
}
```

- [ ] **Step 4: Extend the backfill script**

Replace `scripts/seals-backfill.ts` `main()` body:

```ts
import { backfillTransfers } from "../src/lib/seals/ingest";
import { backfillTokenLogs } from "../src/lib/seals/tokenLogs";

async function main() {
  console.log("✦ signet seals backfill");
  const payments = await backfillTransfers();
  console.log(`  payments: ${payments.created} sealed, ${payments.skipped} skipped`);
  const tokens = await backfillTokenLogs();
  console.log(`  $sig17z:  ${tokens.created} sealed, ${tokens.skipped} skipped`);
}
```

- [ ] **Step 5: Run, typecheck, commit**

Run: `npx vitest run src/tests/seals-token-logs.test.ts src/tests/seals-query.test.ts && npm run typecheck`
Expected: PASS, clean (the Task 5 route now resolves the real `refreshRecentTokenSeals`).

```bash
git add src/lib/seals/tokenLogs.ts scripts/seals-backfill.ts src/tests/seals-token-logs.test.ts
git commit -m "feat(seals): bounded \$sig17z log scan with cached refresh and history backfill

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 7: The card — display helpers, `SealCard`, OG image, public seal page

Implements spec §5 (card, page, image) and §1 goal 1.

**Files:**
- Create: `src/lib/seals/display.ts` (client-safe; no db, no node imports)
- Create: `src/components/SealCard.tsx`
- Create: `src/components/ShareSealButton.tsx`
- Create: `src/app/api/seal/[hash]/image/route.tsx`
- Create: `src/app/seal/[hash]/page.tsx`
- Test: `src/tests/seals-og.test.ts`

**Interfaces:**
- Consumes: `SealView` from `query.ts`; `TRAITS`, `Tier`, `normalizeAmount` from `rarity.ts`; `SOCIALS`, `EXPLORER` from `chain.ts`; `copyText` from `lib/clipboard.ts`.
- Produces:
  - `TIER_STYLE: Record<Tier, { label: string; color: string; glow: string; rank: number }>`
  - `formatSealAmount(amount: string, decimals: number): string` — normalised, thousands-grouped integer part
  - `shortHash(h: string): string`, `traitLabel(key: TraitKey): string`
  - `sealPath(txHash): string` → `/seal/<hash>`; `shareText(seal: SealView, url: string): string`
  - `<SealCard seal compact? />`, `<ShareSealButton seal url />`

- [ ] **Step 1: Write the failing OG test**

```ts
// src/tests/seals-og.test.ts
import { execSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

process.env.DATABASE_URL = "file:./test.db";
process.env.NEXT_PUBLIC_FEATURES = "seals";

const { db } = await import("@/lib/db");
const { resetDb } = await import("@/tests/helpers/reset");
const { TIERS } = await import("@/lib/seals/rarity");
const image = await import("@/app/api/seal/[hash]/image/route");

const hx = (n: number) => `0x${n.toString(16).padStart(64, "3")}`;

beforeAll(async () => {
  execSync("npx prisma db push --skip-generate --accept-data-loss", { env: { ...process.env }, stdio: "pipe" });
  await resetDb(db);
  await db.user.create({ data: { type: "HUMAN", username: "nova", address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266", avatarSeed: "n" } });
  let i = 1;
  for (const tier of TIERS) {
    await db.seal.create({
      data: {
        kind: i % 2 ? "PAYMENT" : "TOKEN",
        txHash: hx(i),
        logIndex: 0,
        blockNumber: BigInt(i),
        blockTime: new Date(),
        fromAddress: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
        toAddress: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
        amount: i % 2 ? "1234567" : "5000000000000000000",
        tokenSymbol: i % 2 ? "USDG" : "sig17z",
        ordinal: i,
        score: i * 20,
        tier,
        traits: JSON.stringify([{ key: "amount.round", family: "round", points: 8 }]),
      },
    });
    i++;
  }
});
afterAll(() => {
  delete process.env.NEXT_PUBLIC_FEATURES;
});

describe("OG image route", () => {
  it("renders a PNG for every tier", async () => {
    for (let i = 1; i <= TIERS.length; i++) {
      const res = await image.GET(new Request(`http://t/api/seal/${hx(i)}/image`), { params: Promise.resolve({ hash: hx(i) }) });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("image/png");
      const bytes = new Uint8Array(await res.arrayBuffer());
      expect(bytes.length).toBeGreaterThan(1000);
      expect([...bytes.slice(1, 4)].map((b) => String.fromCharCode(b)).join("")).toBe("PNG");
    }
  });

  it("404s for malformed and unknown hashes, and when the flag is off", async () => {
    expect((await image.GET(new Request("http://t/x"), { params: Promise.resolve({ hash: "nope" }) })).status).toBe(404);
    expect((await image.GET(new Request("http://t/x"), { params: Promise.resolve({ hash: hx(99) }) })).status).toBe(404);
    process.env.NEXT_PUBLIC_FEATURES = "";
    try {
      expect((await image.GET(new Request("http://t/x"), { params: Promise.resolve({ hash: hx(1) }) })).status).toBe(404);
    } finally {
      process.env.NEXT_PUBLIC_FEATURES = "seals";
    }
  });
});
```

- [ ] **Step 2: Run — expect failure**

Run: `npx vitest run src/tests/seals-og.test.ts`
Expected: FAIL — cannot find the image route module.

- [ ] **Step 3: Display helpers**

```ts
// src/lib/seals/display.ts
// Client-safe presentation helpers for seals. No db, no node imports.
import { SOCIALS } from "../chain";
import { TRAITS, normalizeAmount, type Tier, type TraitKey } from "./rarity";
import type { SealView } from "./query";

export const TIER_STYLE: Record<Tier, { label: string; color: string; glow: string; rank: number }> = {
  COMMON: { label: "Common", color: "#93a1b7", glow: "rgba(147,161,183,0.22)", rank: 0 },
  UNCOMMON: { label: "Uncommon", color: "#5eead4", glow: "rgba(94,234,212,0.32)", rank: 1 },
  RARE: { label: "Rare", color: "#67e8f9", glow: "rgba(103,232,249,0.38)", rank: 2 },
  EPIC: { label: "Epic", color: "#a78bfa", glow: "rgba(167,139,250,0.45)", rank: 3 },
  LEGENDARY: { label: "Legendary", color: "#f0abfc", glow: "rgba(240,171,252,0.55)", rank: 4 },
};

/** Normalised amount with a grouped integer part: 1234567 (6dp) → "1.234567"; 100000000 → "100". */
export function formatSealAmount(amount: string, decimals: number): string {
  const norm = normalizeAmount(BigInt(amount), decimals);
  const [int, frac] = norm.split(".");
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return frac ? `${grouped}.${frac}` : grouped;
}

export function shortHash(h: string): string {
  return `${h.slice(0, 10)}…${h.slice(-6)}`;
}

export function traitLabel(key: TraitKey): string {
  return TRAITS[key]?.label ?? key;
}

export function sealPath(txHash: string): string {
  return `/seal/${txHash}`;
}

export function partyName(p: SealView["from"], address: string): string {
  return p ? `@${p.username}` : `${address.slice(0, 6)}…${address.slice(-4)}`;
}

export function shareText(seal: SealView, url: string): string {
  const tier = TIER_STYLE[seal.tier].label;
  const amount = `${formatSealAmount(seal.amount, seal.decimals)} ${seal.tokenSymbol}`;
  const ord = seal.ordinal ? ` · seal #${seal.ordinal}` : "";
  return `${tier} seal — ${amount} on Signet${ord}\n$${SOCIALS.xHandle.replace("@", "")} ${url}`;
}

export function xIntentUrl(text: string): string {
  return `https://x.com/intent/tweet?text=${encodeURIComponent(text)}`;
}
```

- [ ] **Step 4: `SealCard` and `ShareSealButton`**

```tsx
// src/components/SealCard.tsx
"use client";
import Link from "next/link";
import { EXPLORER } from "@/lib/chain";
import { TIER_STYLE, formatSealAmount, partyName, sealPath, shortHash, traitLabel } from "@/lib/seals/display";
import type { SealView } from "@/lib/seals/query";

export function SealCard({ seal, compact = false, linked = true }: { seal: SealView; compact?: boolean; linked?: boolean }) {
  const t = TIER_STYLE[seal.tier];
  const body = (
    <div
      className="glass relative overflow-hidden"
      style={{ borderColor: `${t.color}55`, boxShadow: `0 0 ${compact ? 28 : 48}px ${t.glow}, 0 12px 40px rgba(0,0,0,0.35)` }}
    >
      <span
        className="pointer-events-none absolute -right-16 -top-20 h-56 w-56 rounded-full"
        style={{ background: `radial-gradient(circle, ${t.glow}, transparent 70%)` }}
        aria-hidden
      />
      <div className={compact ? "p-4" : "p-6"}>
        <div className="flex items-center justify-between gap-3">
          <span className="rounded-full border px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-[0.14em]" style={{ color: t.color, borderColor: `${t.color}66` }}>
            {t.label}
          </span>
          <span className="font-[family-name:var(--font-mono)] text-xs text-(--ink-faint)">
            {seal.ordinal !== null ? `#${seal.ordinal}` : "unranked"}
            {seal.ordinalRaced && <span title="assigned out of chain order due to a race"> ·raced</span>}
          </span>
        </div>

        <p className={`mt-3 font-[family-name:var(--font-mono)] tracking-tight ${compact ? "text-2xl" : "text-4xl"}`}>
          {formatSealAmount(seal.amount, seal.decimals)}
          <span className="ml-2 text-[0.5em] font-medium tracking-wider text-(--ink-dim)">{seal.tokenSymbol}</span>
        </p>
        <p className="mt-1 truncate text-sm text-(--ink-dim)">
          {partyName(seal.from, seal.fromAddress)} <span className="text-(--ink-faint)">→</span> {partyName(seal.to, seal.toAddress)}
        </p>

        {seal.provisional && (
          <p className="mt-3 rounded-lg border border-[rgba(103,232,249,0.35)] bg-[rgba(103,232,249,0.08)] px-2.5 py-1.5 text-xs text-(--cyan)">
            indexing — rarity may rise
          </p>
        )}

        {!compact && seal.traits.length > 0 && (
          <ul className="mt-4 flex flex-wrap gap-2">
            {seal.traits.map((tr) => (
              <li key={tr.key} className="rounded-full border border-(--glass-border) px-2.5 py-1 text-xs text-(--ink-dim)">
                {traitLabel(tr.key)} <span style={{ color: t.color }}>+{tr.points}</span>
              </li>
            ))}
          </ul>
        )}
        {!compact && seal.traits.length === 0 && <p className="mt-4 text-xs text-(--ink-faint)">no rarity traits fired — an honest common.</p>}

        <div className="mt-4 flex items-center justify-between text-xs text-(--ink-faint)">
          <span className="font-[family-name:var(--font-mono)]">{shortHash(seal.txHash)}</span>
          <span>
            score {seal.score} · v{seal.rarityVersion}
            {!compact && (
              <>
                {" · "}
                <a className="text-(--cyan) hover:opacity-80" href={`${EXPLORER}/tx/${seal.txHash}`} target="_blank" rel="noreferrer">
                  verify ↗
                </a>
              </>
            )}
          </span>
        </div>
      </div>
    </div>
  );
  return linked && compact ? (
    <Link href={sealPath(seal.txHash)} className="block transition-transform hover:-translate-y-0.5">
      {body}
    </Link>
  ) : (
    body
  );
}
```

```tsx
// src/components/ShareSealButton.tsx
"use client";
import { useState } from "react";
import { copyText } from "@/lib/clipboard";
import { shareText, xIntentUrl } from "@/lib/seals/display";
import type { SealView } from "@/lib/seals/query";
import { XIcon } from "./Icons";

export function ShareSealButton({ seal, url }: { seal: SealView; url: string }) {
  const [copied, setCopied] = useState<"idle" | "ok" | "fail">("idle");
  const text = shareText(seal, url);
  return (
    <div className="flex flex-wrap gap-2">
      <a
        href={xIntentUrl(text)}
        target="_blank"
        rel="noreferrer"
        className="inline-flex cursor-pointer items-center gap-2 rounded-2xl bg-gradient-to-r from-(--teal) via-(--cyan) to-(--violet) px-5 py-2.5 text-sm font-semibold text-[#06202a] glow-cta hover:brightness-110"
      >
        <XIcon /> Share on X
      </a>
      <button
        className={`cursor-pointer rounded-2xl border border-(--glass-border) px-4 py-2.5 text-sm ${copied === "fail" ? "text-(--danger)" : "text-(--ink-dim)"} hover:text-(--ink)`}
        onClick={() => {
          void copyText(url).then((ok) => {
            setCopied(ok ? "ok" : "fail");
            setTimeout(() => setCopied("idle"), 1800);
          });
        }}
      >
        {copied === "ok" ? "link copied ✓" : copied === "fail" ? "copy failed — select the URL" : "copy link"}
      </button>
    </div>
  );
}
```

- [ ] **Step 5: OG image route**

```tsx
// src/app/api/seal/[hash]/image/route.tsx
// 1200×630 card for link unfurls. Satori (next/og) needs display:flex on any
// element with more than one child; keep every wrapper flex.
import { ImageResponse } from "next/og";
import { isEnabled } from "@/lib/features";
import { TIER_STYLE, formatSealAmount, partyName, shortHash, traitLabel } from "@/lib/seals/display";
import { HASH_RE, getSealsByHash } from "@/lib/seals/query";

type Ctx = { params: Promise<{ hash: string }> };

export async function GET(_req: Request, ctx: Ctx): Promise<Response> {
  if (!isEnabled("seals")) return new Response("Not found", { status: 404 });
  const { hash } = await ctx.params;
  if (!HASH_RE.test(hash)) return new Response("Not found", { status: 404 });
  const found = await getSealsByHash(hash);
  if (!found) return new Response("Not found", { status: 404 });
  const s = found.seals[0];
  const t = TIER_STYLE[s.tier];
  const amount = `${formatSealAmount(s.amount, s.decimals)} ${s.tokenSymbol}`;

  return new ImageResponse(
    (
      <div
        style={{
          width: 1200,
          height: 630,
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: 64,
          background: "linear-gradient(135deg, #070b14 0%, #0b1020 55%, #070b14 100%)",
          color: "#e6edf7",
          fontFamily: "sans-serif",
          position: "relative",
        }}
      >
        <div style={{ position: "absolute", right: -120, top: -160, width: 520, height: 520, borderRadius: 999, background: `radial-gradient(circle, ${t.glow}, transparent 68%)`, display: "flex" }} />
        <div style={{ position: "absolute", left: -140, bottom: -220, width: 520, height: 520, borderRadius: 999, background: "radial-gradient(circle, rgba(94,234,212,0.18), transparent 68%)", display: "flex" }} />

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
            <div style={{ display: "flex", fontSize: 34, fontWeight: 700, letterSpacing: -1 }}>signet</div>
            <div style={{ display: "flex", fontSize: 22, color: "#93a1b7" }}>✦ seal</div>
          </div>
          <div style={{ display: "flex", padding: "10px 20px", borderRadius: 999, border: `2px solid ${t.color}`, color: t.color, fontSize: 26, fontWeight: 700, letterSpacing: 3, textTransform: "uppercase" }}>
            {t.label}
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "flex", fontSize: 92, fontWeight: 700, letterSpacing: -3, lineHeight: 1 }}>{amount}</div>
          <div style={{ display: "flex", fontSize: 30, color: "#93a1b7" }}>
            {partyName(s.from, s.fromAddress)} → {partyName(s.to, s.toAddress)}
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginTop: 8 }}>
            {s.traits.slice(0, 4).map((tr) => (
              <div key={tr.key} style={{ display: "flex", padding: "8px 16px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.14)", fontSize: 22, color: "#93a1b7" }}>
                {traitLabel(tr.key)} <span style={{ color: t.color, marginLeft: 8 }}>+{tr.points}</span>
              </div>
            ))}
          </div>
        </div>

        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 24, color: "#5c6a80" }}>
          <div style={{ display: "flex" }}>{s.ordinal !== null ? `seal #${s.ordinal}` : "unranked"} · score {s.score}</div>
          <div style={{ display: "flex" }}>{shortHash(s.txHash)} · Robinhood Chain</div>
        </div>
      </div>
    ),
    { width: 1200, height: 630 },
  );
}
```

- [ ] **Step 6: Public seal page**

```tsx
// src/app/seal/[hash]/page.tsx
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { SealCard } from "@/components/SealCard";
import { ShareSealButton } from "@/components/ShareSealButton";
import { EXPLORER } from "@/lib/chain";
import { getEnv } from "@/lib/env";
import { isEnabled } from "@/lib/features";
import { TIER_STYLE, formatSealAmount } from "@/lib/seals/display";
import { HASH_RE, getSealsByHash } from "@/lib/seals/query";

type Props = { params: Promise<{ hash: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { hash } = await params;
  if (!isEnabled("seals") || !HASH_RE.test(hash)) return {};
  const found = await getSealsByHash(hash);
  if (!found) return {};
  const s = found.seals[0];
  const title = `${TIER_STYLE[s.tier].label} seal — ${formatSealAmount(s.amount, s.decimals)} ${s.tokenSymbol}`;
  const site = getEnv().siteUrl;
  const image = `${site}/api/seal/${hash}/image`;
  return {
    title: `${title} · signet`,
    description: "A provably-ranked collectible derived from a real transaction on Robinhood Chain. Anyone can recompute its rarity from the hash.",
    openGraph: { title, images: [{ url: image, width: 1200, height: 630 }] },
    twitter: { card: "summary_large_image", title, images: [image] },
  };
}

export default async function SealPage({ params }: Props) {
  if (!isEnabled("seals")) notFound();
  const { hash } = await params;
  if (!HASH_RE.test(hash)) notFound();
  const found = await getSealsByHash(hash);
  if (!found) notFound();
  const [primary, ...siblings] = found.seals;
  const url = `${getEnv().siteUrl}/seal/${hash}`;

  return (
    <main className="mx-auto max-w-2xl space-y-6 px-5 py-10">
      <header className="flex items-center justify-between">
        <Link href="/" className="font-[family-name:var(--font-display)] text-xl font-bold">
          <span className="aurora-text">signet</span>
        </Link>
        <Link href="/seals" className="text-sm text-(--ink-dim) hover:text-(--ink)">
          all seals →
        </Link>
      </header>

      <SealCard seal={primary} linked={false} />
      <ShareSealButton seal={primary} url={url} />

      {siblings.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-xs font-medium uppercase tracking-[0.14em] text-(--ink-dim)">Also in this transaction</h2>
          {siblings.map((s) => (
            <SealCard key={`${s.txHash}-${s.logIndex}`} seal={s} compact linked={false} />
          ))}
        </section>
      )}

      <section className="glass p-5 text-sm leading-relaxed text-(--ink-dim)">
        <h2 className="mb-2 font-[family-name:var(--font-display)] text-base font-semibold text-(--ink)">Check it yourself</h2>
        <p>
          Every trait above is computed from public chain data — the transaction hash, the amount, the block time, and
          the seal&apos;s position in chain order. Nothing is rolled. Open the transaction on{" "}
          <a className="text-(--cyan) hover:underline" href={`${EXPLORER}/tx/${hash}`} target="_blank" rel="noreferrer">
            Blockscout
          </a>{" "}
          and the same hash gives the same tier for anyone, forever. Scoring function version {primary.rarityVersion}.
        </p>
      </section>
    </main>
  );
}
```

- [ ] **Step 7: Run, typecheck, commit**

Run: `npx vitest run src/tests/seals-og.test.ts && npm run typecheck`
Expected: PASS (5 PNGs), clean.

```bash
git add src/lib/seals/display.ts src/components/SealCard.tsx src/components/ShareSealButton.tsx "src/app/api/seal/[hash]/image/route.tsx" "src/app/seal/[hash]/page.tsx" src/tests/seals-og.test.ts
git commit -m "feat(seals): seal card, OG image, public seal page

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 8: Gallery, showcase mode, entry points, privacy toggle

Implements spec §5 (gallery), §8 (settings), §11 (showcase = video source), and the flag-gated nav from §7.

**Files:**
- Create: `src/app/seals/page.tsx`
- Create: `src/components/SealShowcase.tsx`
- Modify: `src/components/Nav.tsx`, `src/components/ActivityFeed.tsx`, `src/app/settings/page.tsx`, `src/app/page.tsx`

**Interfaces:**
- Consumes: `GET /api/seals`, `POST /api/me/seals-public`, `SealCard`, `isEnabled`, `useSession`, `useToast`, `postJson`.
- Produces: `/seals` (tabs `latest | rarest | mine`, "load more", showcase toggle; `?showcase=1` opens it directly); `<SealShowcase seals onClose />` full-screen auto-cycle every 4s, Escape closes.

- [ ] **Step 1: Gallery page**

```tsx
// src/app/seals/page.tsx
"use client";
import { notFound, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useState } from "react";
import { Button } from "@/components/Button";
import { Nav } from "@/components/Nav";
import { SealCard } from "@/components/SealCard";
import { SealShowcase } from "@/components/SealShowcase";
import { getJson } from "@/lib/apiTypes";
import { isEnabled } from "@/lib/features";
import type { SealView } from "@/lib/seals/query";
import { useSession } from "@/lib/useSession";

type Tab = "latest" | "rarest" | "mine";

// useSearchParams needs a Suspense boundary in a client page.
export default function SealsPage() {
  if (!isEnabled("seals")) notFound();
  return (
    <Suspense fallback={null}>
      <SealsInner />
    </Suspense>
  );
}

function SealsInner() {
  const search = useSearchParams();
  const { user } = useSession();
  const [tab, setTab] = useState<Tab>("latest");
  const [seals, setSeals] = useState<SealView[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [showcase, setShowcase] = useState(search.get("showcase") === "1");
  const [rarest, setRarest] = useState<SealView[]>([]);

  const load = useCallback(async (t: Tab, after: string | null) => {
    setLoading(true);
    try {
      const r = await getJson<{ seals: SealView[]; nextCursor: string | null }>(`/api/seals?tab=${t}&limit=24${after ? `&cursor=${after}` : ""}`);
      setSeals((prev) => (after ? [...prev, ...r.seals] : r.seals));
      setCursor(r.nextCursor);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(tab, null);
  }, [tab, load]);

  useEffect(() => {
    if (!showcase) return;
    void getJson<{ seals: SealView[] }>("/api/seals?tab=rarest&limit=12").then((r) => setRarest(r.seals));
  }, [showcase]);

  const tabs: { key: Tab; label: string }[] = [
    { key: "latest", label: "Latest" },
    { key: "rarest", label: "Rarest" },
    ...(user ? [{ key: "mine" as Tab, label: "Mine" }] : []),
  ];

  return (
    <>
      <Nav />
      <main className="mx-auto max-w-6xl space-y-6 px-5 py-8">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="font-[family-name:var(--font-display)] text-3xl font-bold">
              Seals <span className="aurora-text">✦</span>
            </h1>
            <p className="mt-1 max-w-xl text-sm text-(--ink-dim)">
              Every payment on Signet and every $sig17z transfer is a seal. Rarity is computed from public chain data —
              open any card and check the math yourself.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <div className="glass flex p-1">
              {tabs.map((t) => (
                <button
                  key={t.key}
                  onClick={() => setTab(t.key)}
                  className={`cursor-pointer rounded-xl px-3.5 py-1.5 text-sm transition-colors ${tab === t.key ? "bg-(--glass-strong) text-(--ink)" : "text-(--ink-dim) hover:text-(--ink)"}`}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <Button variant="ghost" onClick={() => setShowcase(true)}>
              Showcase
            </Button>
          </div>
        </div>

        {loading && seals.length === 0 ? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <div key={i} className="shimmer h-44" />
            ))}
          </div>
        ) : seals.length === 0 ? (
          <div className="glass py-16 text-center">
            <p className="text-3xl">✦</p>
            <p className="mt-2 text-sm text-(--ink-dim)">
              {tab === "mine" ? "You haven't made or received a sealed payment yet." : "No seals yet — the first payment mints seal #1."}
            </p>
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {seals.map((s) => (
              <SealCard key={`${s.txHash}-${s.logIndex}`} seal={s} compact />
            ))}
          </div>
        )}

        {cursor && (
          <div className="flex justify-center">
            <Button variant="ghost" loading={loading} onClick={() => void load(tab, cursor)}>
              Load more
            </Button>
          </div>
        )}
      </main>

      {showcase && <SealShowcase seals={rarest} onClose={() => setShowcase(false)} />}
    </>
  );
}
```

- [ ] **Step 2: Showcase component**

```tsx
// src/components/SealShowcase.tsx
"use client";
// Full-screen auto-cycling display of the rarest seals — the demo-video
// source (spec §11). Escape or the ✕ closes it.
import { useEffect, useState } from "react";
import type { SealView } from "@/lib/seals/query";
import { SealCard } from "./SealCard";

export function SealShowcase({ seals, onClose, intervalMs = 4000 }: { seals: SealView[]; onClose: () => void; intervalMs?: number }) {
  const [i, setI] = useState(0);
  const [pulse, setPulse] = useState(0);

  useEffect(() => {
    if (seals.length < 2) return;
    const id = setInterval(() => {
      setI((n) => (n + 1) % seals.length);
      setPulse((p) => p + 1);
    }, intervalMs);
    return () => clearInterval(id);
  }, [seals.length, intervalMs]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const seal = seals[i];
  return (
    <div className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-[rgba(4,7,14,0.92)] p-6 backdrop-blur-md" role="dialog" aria-label="Seal showcase">
      <button onClick={onClose} aria-label="Close showcase" className="absolute right-5 top-5 cursor-pointer rounded-lg px-3 py-1.5 text-(--ink-dim) hover:bg-(--glass) hover:text-(--ink)">
        ✕
      </button>
      <p className="mb-6 text-xs font-medium uppercase tracking-[0.2em] text-(--ink-dim)">rarest seals on signet</p>
      {seal ? (
        <div key={pulse} className="aurora-pulse w-full max-w-xl">
          <SealCard seal={seal} linked={false} />
        </div>
      ) : (
        <p className="text-sm text-(--ink-dim)">No seals to show yet.</p>
      )}
      {seals.length > 1 && (
        <div className="mt-6 flex gap-1.5">
          {seals.map((s, k) => (
            <span key={`${s.txHash}-${s.logIndex}`} className="h-1.5 w-6 rounded-full transition-colors" style={{ background: k === i ? "var(--teal)" : "rgba(255,255,255,0.12)" }} />
          ))}
        </div>
      )}
    </div>
  );
}
```

- [ ] **Step 3: Entry points and the privacy toggle**

In `src/components/Nav.tsx`, import `isEnabled` from `@/lib/features` and change `LINKS` to:

```ts
const LINKS = [
  { href: "/home", label: "Home" },
  { href: "/friends", label: "Friends" },
  ...(isEnabled("seals") ? [{ href: "/seals", label: "Seals" }] : []),
  { href: "/skill", label: "Agent API" },
  { href: "/settings", label: "Settings" },
];
```

In `src/components/ActivityFeed.tsx`, import `Link` from `next/link` and `isEnabled` from `@/lib/features`; directly after the `tx ↗` anchor inside `TransferLine`, add:

```tsx
          {t.txHash && t.status === "CONFIRMED" && t.token === "USDG" && isEnabled("seals") && (
            <Link className="text-(--cyan) transition-opacity hover:opacity-80" href={`/seal/${t.txHash}`}>
              seal ✦
            </Link>
          )}
```

In `src/app/page.tsx` header nav, before the `Agent API` link, add:

```tsx
          {isEnabled("seals") && (
            <Link href="/seals" className="transition-colors hover:text-(--ink)">
              Seals ✦
            </Link>
          )}
```

(import `isEnabled` from `@/lib/features`).

In `src/app/settings/page.tsx`, import `isEnabled` from `@/lib/features`, add state `const [sealsPublic, setSealsPublic] = useState(true);` initialised from `user.sealsPublic ?? true` in the existing `useEffect` that sets the username, and insert this section before the Custody card:

```tsx
        {isEnabled("seals") && (
          <Glass>
            <h2 className="mb-1 font-[family-name:var(--font-display)] text-lg font-semibold">Seals</h2>
            <p className="mb-4 text-sm text-(--ink-dim)">
              Every payment you make or receive is a seal. This controls whether yours appear in the public gallery
              and showcase. A seal is listed only when everyone in it has this on. It does not hide the seal&apos;s own
              page — that is public chain data either way.
            </p>
            <label className="flex cursor-pointer items-center gap-3 text-sm">
              <input
                type="checkbox"
                checked={sealsPublic}
                onChange={(e) => {
                  const enabled = e.target.checked;
                  setSealsPublic(enabled);
                  void postJson("/api/me/seals-public", { enabled })
                    .then(() => toast(enabled ? "Your seals are listed" : "Your seals are unlisted", "ok"))
                    .catch((err) => {
                      setSealsPublic(!enabled);
                      toast((err as Error).message, "err");
                    });
                }}
              />
              show my payments in the public gallery
            </label>
          </Glass>
        )}
```

- [ ] **Step 4: Verify in the browser**

Start the local stack with the flag: `NEXT_PUBLIC_FEATURES=seals npm run dev` (or `NEXT_PUBLIC_FEATURES=seals npx next dev -p 3141` against a running anvil). Seed seals with `NEXT_PUBLIC_FEATURES=seals npm run seals:backfill` (payments only in local mode).
- `/seals` shows cards; tabs switch; `Mine` appears when signed in; showcase cycles and Escape closes it.
- `/seal/<hash>` from a card renders the full card, traits, share buttons, and the "Check it yourself" section; view-source contains `og:image`.
- `/api/seal/<hash>/image` returns a PNG that looks right.
- With `NEXT_PUBLIC_FEATURES` unset: `/seals` and `/seal/<hash>` are 404 and the nav has no Seals link.

- [ ] **Step 5: Typecheck, full suite, commit**

Run: `npm run typecheck && npm test`

```bash
git add src/app/seals/page.tsx src/components/SealShowcase.tsx src/components/Nav.tsx src/components/ActivityFeed.tsx src/app/settings/page.tsx src/app/page.tsx
git commit -m "feat(seals): gallery with showcase mode, entry points, privacy toggle

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 9: End-to-end on anvil, docs, env

Implements spec §9 (E2E) and §10 (deployment notes).

**Files:**
- Create: `src/tests/seals-anvil.test.ts`
- Modify: `README.md`, `VERCEL.md`

- [ ] **Step 1: Write the anvil test (skips when anvil is down, like the other integration suites)**

```ts
// src/tests/seals-anvil.test.ts
// Real chain path: a genuine USDG transfer on local anvil → ingest with the
// real ChainReader → stored tier equals an independent recomputation.
import { execSync } from "node:child_process";
import { beforeAll, describe, expect, it } from "vitest";
import { createPublicClient, createWalletClient, http, parseAbi } from "viem";
import { privateKeyToAccount } from "viem/accounts";

process.env.DATABASE_URL = "file:./test.db";

const { LOCAL_RPC, USDG, makeChain } = await import("@/lib/chain");
const { db } = await import("@/lib/db");
const { resetDb } = await import("@/tests/helpers/reset");
const { ingestTransfer } = await import("@/lib/seals/ingest");
const { scoreSeal } = await import("@/lib/seals/rarity");
const { getSealsByHash } = await import("@/lib/seals/query");

const chain = makeChain(LOCAL_RPC);
const pub = createPublicClient({ chain, transport: http(LOCAL_RPC) });
const sender = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
const wallet = createWalletClient({ chain, transport: http(LOCAL_RPC), account: sender });
const DEST = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" as const;
const MOCK_ABI = parseAbi(["function transfer(address to, uint256 v) returns (bool)"]);

let anvilUp = false;
try {
  anvilUp = (await pub.getChainId().catch(() => 0)) === 4663;
} catch {
  anvilUp = false;
}
const d = anvilUp ? describe : describe.skip;
if (!anvilUp) console.warn("⚠ local anvil (8549) not running — skipping seals-anvil test");

d("seals on local anvil", () => {
  beforeAll(async () => {
    execSync("npx prisma db push --skip-generate --accept-data-loss", { env: { ...process.env }, stdio: "pipe" });
    await resetDb(db);
  });

  it("seals a real transfer and the stored tier recomputes identically", async () => {
    const human = await db.user.create({ data: { type: "HUMAN", username: "nova", address: sender.address, avatarSeed: "n" } });
    const hash = await wallet.writeContract({ address: USDG, abi: MOCK_ABI, functionName: "transfer", args: [DEST, 2_500_000n] });
    const receipt = await pub.waitForTransactionReceipt({ hash });

    // Provisional before ingest: no row written.
    const t = await db.transfer.create({
      data: {
        kind: "SEND", fromUserId: human.id, fromAddress: sender.address, toAddress: DEST, amountMicro: 2_500_000n,
        token: "USDG", status: "CONFIRMED", txHash: hash, blockNumber: receipt.blockNumber, confirmedAt: new Date(),
      },
    });
    const prov = await getSealsByHash(hash);
    expect(prov?.provisional).toBe(true);
    expect(await db.seal.count()).toBe(0);

    const r = await ingestTransfer(t.id);
    const s = r.seal!;
    expect(s.ordinal).toBe(1);
    expect(s.blockNumber).toBe(receipt.blockNumber);

    const block = await pub.getBlock({ blockNumber: receipt.blockNumber });
    const again = scoreSeal({
      kind: "PAYMENT",
      txHash: hash,
      amount: 2_500_000n,
      decimals: 6,
      ordinal: 1,
      blockTime: new Date(Number(block.timestamp) * 1000),
      isFirstUserSend: true,
    });
    expect(again.tier).toBe(s.tier);
    expect(again.score).toBe(s.score);
    expect(again.traits).toEqual(JSON.parse(s.traits));
    expect(JSON.parse(s.traits).map((x: { key: string }) => x.key)).toContain("ordinal.genesis");

    const indexed = await getSealsByHash(hash);
    expect(indexed?.provisional).toBe(false);
    expect(indexed?.seals[0].ordinal).toBe(1);
  });
});
```

- [ ] **Step 2: Run against a running anvil**

Run: `npx vitest run src/tests/seals-anvil.test.ts`
Expected: PASS (or a loud skip if anvil is down — start it with `anvil --chain-id 4663 --port 8549 --silent` and `npx tsx scripts/bootstrap-local.ts`).

- [ ] **Step 3: Docs**

Add to `README.md` after the Deploying section:

```markdown
## Seals (feature flag)

Every confirmed payment and every `$sig17z` transfer is a **seal** — a
collectible card at `/seal/<txHash>` whose rarity is computed purely from
public chain data, so anyone can recompute a tier from the hash. Gallery at
`/seals`, with a showcase mode (`/seals?showcase=1`).

Enable with `NEXT_PUBLIC_FEATURES=seals` (a build-time flag — redeploy to
change it). Before enabling in production, create the table and backfill in
chain order so ordinals are final:

```bash
DATABASE_URL="postgres://…" npm run db:push
DATABASE_URL="postgres://…" NEXT_PUBLIC_FEATURES=seals npm run seals:backfill
```

Design: `docs/superpowers/specs/2026-09-12-signet-seals-design.md`.
```

Add to `VERCEL.md` under "After deploying":

```markdown
6. **Seals** (optional): run `npm run db:push` for the `Seal` table and
   `npm run seals:backfill` against production, *then* set
   `NEXT_PUBLIC_FEATURES=seals` and redeploy. Backfill first — ordinals are
   assigned in chain order and must be final before cards go public.
```

- [ ] **Step 4: Full suite and commit**

Run: `npm test && npm run e2e`

```bash
git add src/tests/seals-anvil.test.ts README.md VERCEL.md
git commit -m "test(seals): real-chain round trip on anvil; document the flag and backfill

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 10: The demo artefact

Implements spec §11 without inventing a separate asset: the OG images the app already renders become the frames.

**Files:**
- Create: `scripts/seals-demo-gif.ts`
- Modify: `package.json` (script `seals:demo`)

- [ ] **Step 1: Check tooling**

Run: `command -v ffmpeg && ffmpeg -version | head -1`
If ffmpeg is absent, stop here and hand over the showcase URL plus the OG PNGs — do not install anything.

- [ ] **Step 2: Frame exporter**

```ts
// scripts/seals-demo-gif.ts
// Render the rarest seals' OG cards to PNG frames and stitch a looping GIF
// with ffmpeg. Run against a server with the flag on:
//   npx tsx scripts/seals-demo-gif.ts http://localhost:3141 out/seals-demo.gif
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const [, , base = "http://localhost:3141", out = "out/seals-demo.gif"] = process.argv;

async function main() {
  const res = await fetch(`${base}/api/seals?tab=rarest&limit=8`);
  if (!res.ok) throw new Error(`${base}/api/seals → ${res.status} (is NEXT_PUBLIC_FEATURES=seals set?)`);
  const { seals } = (await res.json()) as { seals: { txHash: string }[] };
  if (seals.length === 0) throw new Error("no seals to render — run the backfill or make a payment first");
  const dir = path.join(path.dirname(out), "frames");
  mkdirSync(dir, { recursive: true });
  let i = 0;
  for (const s of seals) {
    const png = await fetch(`${base}/api/seal/${s.txHash}/image`);
    if (!png.ok) continue;
    writeFileSync(path.join(dir, `frame-${String(i++).padStart(2, "0")}.png`), Buffer.from(await png.arrayBuffer()));
  }
  // 1 fps frames → palette-optimised GIF at 600px wide, looping forever.
  execFileSync("ffmpeg", ["-y", "-framerate", "0.5", "-i", path.join(dir, "frame-%02d.png"), "-vf", "scale=600:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse", "-loop", "0", out], { stdio: "inherit" });
  console.log(`✓ wrote ${out} (${i} frames)`);
}

main().catch((e) => {
  console.error("✕", (e as Error).message);
  process.exit(1);
});
```

Add to `package.json` scripts: `"seals:demo": "tsx scripts/seals-demo-gif.ts"`. Add `out/` to `.gitignore`.

- [ ] **Step 3: Produce it and hand it over**

Run (with the flagged dev server up and seals backfilled): `npm run seals:demo -- http://localhost:3141 out/seals-demo.gif`
Then send `out/seals-demo.gif` to the user with `SendUserFile`, alongside the live `/seals?showcase=1` URL.

```bash
git add scripts/seals-demo-gif.ts package.json .gitignore
git commit -m "chore(seals): demo GIF exporter from the OG cards

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```
