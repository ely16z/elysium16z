# Signet Seals — Design Spec

**Date:** 2026-09-12 · **Status:** Approved in chat 2026-09-12; amended 2026-09-13 during planning (race rule, provisional scope, schema constraints) · **Flag:** `seals`

> Every confirmed payment and every `$sig17z` transfer deterministically *is* a
> collectible seal, with a rarity tier anyone can recompute from public chain
> data. No minting, no gas, no contract.

## 1. Goals & non-goals

**Goals**

1. A public, shareable card per transaction at `/seal/<txHash>`, unfurling
   properly on X via an OG image.
2. Rarity that is **provable**: a pure function of public chain data, with the
   firing traits shown on the page so anyone can check the tier themselves.
3. A gallery (`/seals`) with Latest / Rarest / Mine, plus a **showcase mode**
   that auto-cycles the rarest — the source for the demo video.
4. Ship behind a flag, default off, with zero effect on the payment paths when
   disabled.

**Non-goals (explicitly out of this slice)**

- **Trading or a marketplace.** Deferred by decision; it gets its own spec.
- **Minting / ERC-721.** No custom contract is deployed. Seals are derived, not
  owned on-chain.
- Retro-changing rarity. See §3.4 — the scoring function freezes at launch.

## 2. What a seal is

A seal is a deterministic view of one on-chain event. Two kinds:

| Kind | Source | Token |
|---|---|---|
| `PAYMENT` | a Signet `Transfer` row with `status=CONFIRMED` and a `txHash` | USDG (6dp) |
| `TOKEN` | a `Transfer` log emitted by the `$sig17z` contract `0x92648760D68c982E673ea2350e648195b8bFafCF` | sig17z (18dp) |

Identity is `(txHash, logIndex)`. A payment seal uses `logIndex` of its USDG
Transfer log; token seals use theirs. `/seal/<txHash>` renders the lowest-index
seal in that transaction and links to siblings when a transaction carries more
than one.

Nothing is claimed or minted. A seal exists the moment its transaction
confirms, whether or not anyone has looked at it.

## 3. Rarity

### 3.1 Principle

Rarity nobody can audit is decoration. Every input is public chain data, the
scoring function is pure and exported, and the seal page lists which traits
fired and for how many points. Two inputs make it unforgeable:

- **You cannot choose your transaction hash.** Hash-derived traits are
  effectively mined randomness.
- **Ordinals are append-only.** Seal #100 is whoever got there.

### 3.2 Traits and points

Hash traits read the 64-character hex body only — the `0x` prefix never counts.

| Trait | Family | Applies to | Condition | Points |
|---|---|---|---|---|
| `hash.zeros1` | zeros | both | body begins `0` | 5 |
| `hash.zeros2` | zeros | both | body begins `00` | 15 |
| `hash.zeros3` | zeros | both | body begins `000` | 30 |
| `hash.zeros4` | zeros | both | body begins `0000` or more | 50 |
| `hash.run6` | run | both | longest run of one hex char ≥ 6 | 10 |
| `hash.run7` | run | both | ≥ 7 | 20 |
| `hash.run8` | run | both | ≥ 8 | 35 |
| `hash.mirror` | mirror | both | first 6 body chars equal the reverse of the last 6 | 40 |
| `amount.round` | round | both | no fractional part, value ≥ 1 | 8 |
| `amount.power10` | round | both | value is exactly 10ᵏ for k ≥ 1 | 18 |
| `amount.repdigit` | digits | both | digit string length ≥ 2, all characters identical | 25 |
| `amount.palindrome` | digits | both | digit string length ≥ 3 and a palindrome | 15 |
| `ordinal.genesis` | ordinal | both | ordinal 1 within its kind | 60 |
| `ordinal.milestone` | ordinal | both | ordinal 10, 100, 1000 or 10000 | 30 |
| `first.agent` | — | PAYMENT | the sending agent's first confirmed `SEND` | 12 |
| `first.user` | — | PAYMENT | the sending human's first confirmed `SEND` | 12 |
| `velocity.fast` | velocity | PAYMENT | agent `SEND` mined ≤ 60s (by block timestamps) after the agent's most recent confirmed `FUND` | 15 |
| `velocity.instant` | velocity | PAYMENT | ≤ 10s | 25 |
| `time.onTheHour` | time | both | block timestamp `mm:ss == 00:00` UTC | 12 |
| `time.midnight` | time | both | block timestamp exactly `00:00:00` UTC | 30 |

**Scoring rules.**

- *Within a family, only the highest-scoring trait fires* — `hash.zeros3` does
  not also award `zeros1`/`zeros2`; `amount.power10` excludes `amount.round`;
  `amount.repdigit` excludes `amount.palindrome`; `ordinal.genesis` excludes
  `ordinal.milestone`; `velocity.instant` excludes `velocity.fast`;
  `time.midnight` excludes `time.onTheHour`.
- *Different families stack.* A `0x000000…` hash fires both `hash.zeros4` and
  `hash.run6` — correctly, since it is rarer than either alone.
- *`PAYMENT`-only traits* need Signet's knowledge of agents, humans and funding.
  They never fire on `TOKEN` seals, whose parties are arbitrary addresses.

**Amount normalisation** — defined once, used by every amount trait:

1. Convert base units to whole-token units using the token's decimals
   (6 for USDG, 18 for sig17z), as an exact decimal string — no floats.
2. Trim trailing zeros **after the decimal point only**, then a dangling point:
   `1.500000` → `1.5`, `100.000000` → `100`, `1210` → `1210`.
3. The *digit string* is that result with the decimal point removed:
   `1.5` → `15`, `100` → `100`, `1210` → `1210`.

This is deliberate: stripping integer trailing zeros too would make `1210`
read as the palindrome `121`, and a lone `7` would count as a repdigit.

### 3.3 Tiers

| Total score | Tier |
|---|---|
| 0–9 | `COMMON` |
| 10–24 | `UNCOMMON` |
| 25–49 | `RARE` |
| 50–89 | `EPIC` |
| 90+ | `LEGENDARY` |

Calibration note: a typical transaction fires nothing or a single `hash.zeros1`
(1-in-16), landing in `COMMON`. That is intended — Common must dominate or the
tiers mean nothing.

### 3.4 Versioning — the scoring function freezes at launch

A seal stores `rarityVersion`. Once seals are public, changing thresholds would
silently re-tier existing cards; a Legendary must stay Legendary. Any future
change increments the version, applies to new seals only, and the page shows
which version scored it. Existing rows are never rescored.

## 4. Data model

```prisma
model Seal {
  id            String   @id @default(uuid())
  kind          String   // "PAYMENT" | "TOKEN"
  txHash        String
  logIndex      Int      @default(0)
  blockNumber   BigInt
  blockTime     DateTime
  fromAddress   String
  toAddress     String
  amount        String   // base units, as a string (6dp USDG / 18dp sig17z)
  tokenSymbol   String   // "USDG" | "sig17z"
  ordinal       Int      // append-only index within its kind
  score         Int
  tier          String
  traits        String   // JSON array of fired trait keys
  ordinalRaced  Boolean  @default(false) // assigned out of chain order (race rule)
  rarityVersion Int      @default(1)
  transferId    String?  @unique          // set when kind = PAYMENT; one seal per transfer
  transfer      Transfer? @relation(fields: [transferId], references: [id])
  createdAt     DateTime @default(now())

  @@unique([txHash, logIndex])
  @@unique([kind, ordinal])   // enforces gap-free, never-shared ordinals
  @@index([tier, blockTime])
  @@index([score])
}

// Added to the existing Transfer model:
//   seal Seal?

// Added to the existing User model:
//   sealsPublic Boolean @default(true)
```

Visibility is **not** stored on the seal. A boolean there cannot represent the
two-party rule in §8 — if both parties opt out and one opts back in, it cannot
tell whether the other still objects. Instead the preference lives on `User`
and listing queries compute visibility, so every toggle is exact, reversible,
and needs no writes to existing seals.

**Ordinals follow chain order, not discovery order.** A seal's ordinal is its
1-based position among all seals of its kind sorted by `(blockNumber,
logIndex)`. That keeps milestones deterministic — anyone replaying chain
history reaches the same seal #100 — and consistent with §3.4's promise that a
persisted seal is never rescored.

This imposes an ordering rule on ingestion (§6): history is backfilled in
ascending `(blockNumber, logIndex)` before any seal is published, and after
that new seals normally append, because a newly confirmed transaction is
almost always later in chain order than everything already indexed.

**Race rule.** "Almost" matters. Two payments can confirm within the same
second, and the later block's `transfer.confirmed` event can be processed
first. When a seal's chain-order slot is already held by a later-chain seal,
the new seal takes `max(ordinal) + 1` instead and is stored with
`ordinalRaced = true`, which the card discloses. Renumbering the other seal is
never an option — that would rescore a public card, violating §3.4. Ordinal
uniqueness is enforced by the database (`@@unique([kind, ordinal])`), so an
ordinal can never be shared, only appended.

## 5. Modules

| File | Responsibility |
|---|---|
| `src/lib/seals/rarity.ts` | Pure scoring. No I/O, no imports beyond types. Exports `scoreSeal(input): { score, tier, traits }` and the trait table. |
| `src/lib/seals/ingest.ts` | Turn a confirmed `Transfer` row or a token log into a `Seal` row (idempotent upsert on `(txHash, logIndex)`). |
| `src/lib/seals/tokenLogs.ts` | Bounded `eth_getLogs` scan of the `$sig17z` contract through the existing server RPC client, wrapped in the existing `swr` cache. |
| `src/lib/features.ts` | `isEnabled("seals")` reading `NEXT_PUBLIC_FEATURES` (comma-separated), readable on both server and client. |
| `src/components/SealCard.tsx` | The card, shared by the page and the gallery. |
| `src/app/seal/[hash]/page.tsx` | Public seal page + OG metadata. |
| `src/app/api/seal/[hash]/image/route.tsx` | `next/og` image, 1200×630. |
| `src/app/api/seals/route.ts` | List: `?tab=latest\|rarest\|mine`, cursor-paginated. `mine` = seals where the signed-in user's address is sender or recipient, across both kinds — including seals unlisted from public view, since privacy settings never hide your own activity from you. |
| `src/app/seals/page.tsx` | Gallery + showcase mode. |

## 6. Ingestion

- **Payment seals.** Signet's `Transfer` table does not store a log index, so
  ingest fetches the transaction receipt and takes the `logIndex` of the USDG
  `Transfer` log matching the row's sender, recipient and amount — the same
  match `verifyTransfer.ts` already performs. Triggered by `transfer.confirmed`
  on the existing event bus, and by a backfill script over existing `CONFIRMED`
  rows.
- **Token seals.** A cursor, not a window *(amended 2026-09-13: a fixed
  10,000-block window is ~17 minutes on this chain, so an idle site skipped
  transfers)*. Each sync resumes after the latest token seal and ingests in
  chain order, at most 1,000 logs a pass, scheduled with `after()` from
  `/api/seals` and throttled with `swr`. The same pass seals any confirmed
  payment the event-bus hook missed — a serverless instance can be frozen
  mid-ingest. The backfill scans from the deployment block (60,389,166, a
  constant: public RPCs prune the state a `getCode` search needs) and repairs
  any gap under the race rule; chunks that append in order go in as one insert.
- **Ordering.** Every path processes events in ascending
  `(blockNumber, logIndex)`, so ordinals are final from the first public render
  (§4). Upserts on `(txHash, logIndex)` make every path idempotent and safe to
  overlap.
- **On-demand render for unindexed hashes.** `/seal/<txHash>` for a hash not
  yet indexed renders a **provisional** card only if the hash is a seal-to-be:
  a Signet `Transfer` row that is confirmed but not yet ingested, or a
  `$sig17z` `Transfer` log the scanner has not reached. An arbitrary USDG
  transfer between strangers is not a Signet payment and never becomes a seal,
  so it 404s rather than rendering a card that could never be ranked. The
  provisional card omits ordinal-dependent and `PAYMENT`-context traits, is
  labelled *"indexing — rarity may rise"*, and is **not persisted**.
  Nothing provisional is ever written, so no stored seal can change tier; the
  indexer assigns the real ordinal when it reaches that block.

## 7. Feature flag

`NEXT_PUBLIC_FEATURES=seals` enables it; unset means off. `NEXT_PUBLIC_`
variables are inlined at build time, so **toggling the flag requires a
redeploy** — it is a release switch, not a runtime kill switch. When off: `/seals`
and `/seal/*` return 404, the nav entry is absent, the event-bus hook is not
registered, and no token scanning occurs. Payment flows are untouched either
way — nothing in the seal path may block, slow, or fail a transfer.

## 8. Privacy

Seals expose usernames and amounts. All of it is already public on-chain, but a
browsable gallery is a different exposure, so Settings gains **"show my
payments in the public gallery"** (default on).

A payment involves two parties, so **a seal is listed only if every
participating Signet user has `sealsPublic = true`** — one person's consent
cannot publish the other's activity. Listing queries apply this at read time,
so opting out takes effect immediately and retroactively across all listings and
showcase mode, and opting back in restores exactly the seals where the other
party also consents.
`TOKEN` seals between addresses with no Signet account are unaffected, since
there is no one to consult and the parties are pseudonymous.

It does **not** make `/seal/<txHash>` return 404. That data is public chain
data regardless, and hiding the page would be false privacy. The setting is
described in those exact terms in the UI.

## 9. Testing

- **Rarity (pure, the important one).** Known hashes → expected traits and
  tiers; every threshold boundary on both sides; family-exclusion rules;
  determinism (same input → same output across runs); a fuzz pass over random
  hashes asserting the tier distribution stays Common-dominant.
- **Amount normalisation.** `1210` is not a palindrome, a lone `7` is not a
  repdigit, `100` fires `power10` but not `round`, and 18-decimal amounts
  normalise without floating-point error.
- **Trait applicability.** `PAYMENT`-only traits never fire on a `TOKEN` seal.
- **Ordinals.** Ingesting events out of order still yields chain-order ordinals
  after backfill; a provisional on-demand render writes nothing.
- **Privacy.** A seal is unlisted when either party opts out; after both opt out
  and one opts back in it stays unlisted; it reappears only once both consent.
  No toggle writes to the `Seal` table.
- **Ingest.** Idempotency — ingesting the same `(txHash, logIndex)` twice yields
  one row; ordinals stay gap-free under concurrent inserts.
- **Routes.** OG image renders for all five tiers without throwing; a malformed
  or unknown hash 404s cleanly; `/seals` returns empty rather than erroring when
  nothing is indexed.
- **Flag.** With the flag off, all seal routes 404 and no seal code runs on the
  transfer path.
- **E2E on local anvil.** Real payment → seal ingested → tier equals an
  independent recomputation from the tx hash.

## 10. Deployment

The `Seal` table needs a migration, so deploying requires `npm run db:push`
against production Postgres — the same step as the initial deploy, and it must
run before the flag is switched on.

## 11. Demo video

Showcase mode on `/seals` auto-cycles the rarest seals with the existing aurora
motion. Capture that to GIF/MP4 for X rather than authoring a separate video
asset, so the artefact and the live page can never drift apart.

## 12. Milestones

1. Flag plumbing + `rarity.ts` with its full test suite (pure, no I/O).
2. `Seal` model, ingest path, backfill script over existing transfers.
3. `/seal/<txHash>` page + OG image route.
4. `/seals` gallery, Mine tab, share buttons, privacy toggle.
5. Token-log scanning + history backfill.
6. Showcase mode, then capture the video.
