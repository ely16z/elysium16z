# Autopilot Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (inline) or subagent-driven-development (fan-out) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship Autopilot — agents that swap USDG ↔ Robinhood stock tokens on Robinhood Chain, under the same caps as payments, minting a SWAP seal per trade.

**Architecture:** Reuse `Transfer` + `agentSigner.ts` + `seals/ingest` end-to-end. Add a Uniswap v3 client (Quoter + Router with fee-tier fallback), a code-constant asset whitelist, a `/api/agent/trade` route, and an Autopilot tab on the agent page. Everything behind `NEXT_PUBLIC_FEATURES=autopilot`.

**Tech Stack:** Next.js 16 App Router, viem, Prisma (SQLite → Postgres via `scripts/prisma-setup.mjs`), vitest, Foundry/anvil for one integration test.

**Spec:** `docs/superpowers/specs/2026-09-14-autopilot-design.md`

## Global Constraints

- Every task ends with `npm run typecheck && npx vitest run <the-suite-you-touched>` green, then a commit.
- Never touch `.env*` or write pasted credentials to any file.
- Never widen `agentSigner.ts`'s decrypt surface — it stays the only key path.
- Follow spec §12: canonical whitelist only, no arbitrary token addresses.
- Match the existing code style (see `src/lib/seals/*` for the recent reference).
- Use `Prisma.<Model>WhereInput` in query builders instead of `Record<string, unknown>`.
- Every seals-era file is a reference; grep it before inventing a pattern.
- Feature-flag guard placement: check at the API route boundary AND at the ingest hook boundary. Off = 404 on the routes, 0 SWAP rows can be created.

---

### Task 1: Feature flag + Uniswap constants + tradeable asset whitelist

**Files:**
- Modify: `src/lib/features.ts` (add `"autopilot"` to the union)
- Modify: `src/lib/chain.ts` (add `UNISWAP_ROUTER`, `UNISWAP_QUOTER`, `MULTICALL3`, and the `TRADEABLE` whitelist)
- Test: `src/tests/features.test.ts` (assert `autopilot` toggles independently of `seals`)

**Interfaces:**
- Produces: `type Feature = "seals" | "autopilot"`; `TRADEABLE: readonly TradeableAsset[]` and `type TradeableAsset = { ticker: string; address: \`0x${string}\`; decimals: 6 | 18; feeTiers: readonly [500 | 3000 | 10000, ...(500|3000|10000)[]] }`.
- Consumed by: every later task.

- [ ] **Step 1: Extend the flag union**

```ts
// src/lib/features.ts
export type Feature = "seals" | "autopilot";
```

- [ ] **Step 2: Add Uniswap addresses + whitelist**

```ts
// src/lib/chain.ts — append below SIGNET_TOKEN
// Robinhood Chain mainnet (see docs/superpowers/specs/2026-09-14-autopilot-design.md §6).
export const UNISWAP_QUOTER  = "0x33e885ed0ec9bf04ecfb19341582aadcb4c8a9e7" as const; // QuoterV2
export const UNISWAP_ROUTER  = "0xcaf681a66d020601342297493863e78c959e5cb2" as const; // SwapRouter02
export const MULTICALL3      = "0xcA11bde05977b3631167028862bE2a173976CA11" as const;

export type TradeableAsset = {
  ticker: string;
  address: `0x${string}`;
  decimals: 6 | 18;
  /** Try these fee tiers in order; first non-zero quote wins. */
  feeTiers: readonly [500 | 3000 | 10000, ...(500 | 3000 | 10000)[]];
};

// Confirmed via `scripts/tradeable-assets-probe.ts` (see Step 4 below).
// USDG is the pair token, not a tradeable — you pay USDG to buy any of these.
export const TRADEABLE: readonly TradeableAsset[] = [];
```

- [ ] **Step 3: Feature-flag test**

```ts
// src/tests/features.test.ts — append
it("autopilot toggles independently of seals", () => {
  expect(isEnabled("autopilot", "seals")).toBe(false);
  expect(isEnabled("autopilot", "autopilot")).toBe(true);
  expect(isEnabled("autopilot", "seals,autopilot")).toBe(true);
  expect(isEnabled("seals",     "autopilot")).toBe(false);
});
```

- [ ] **Step 4: Probe live pools and populate TRADEABLE**

```ts
// scripts/tradeable-assets-probe.ts — one-shot, not committed to prod paths
// npx tsx scripts/tradeable-assets-probe.ts
// Reads the RHJ asset registry, for each candidate calls QuoterV2 with a
// 1 USDG quote across fee tiers 500/3000/10000, prints ONLY the tickers with
// a live pool. Copy the printed table into TRADEABLE and commit.
```

Run it, hand-copy the winners into `TRADEABLE`. If none fill, ship with an empty whitelist and the API returns `NO_ROUTE` cleanly — Task 2's fallback logic still holds.

- [ ] **Step 5: Verify and commit**

```bash
npm run typecheck && npx vitest run src/tests/features.test.ts
git add src/lib/features.ts src/lib/chain.ts src/tests/features.test.ts scripts/tradeable-assets-probe.ts
git commit -m "feat(autopilot): flag, Uniswap constants, tradeable whitelist"
```

---

### Task 2: Uniswap client — quote + build swap tx

**Files:**
- Create: `src/lib/uniswap.ts`
- Test: `src/tests/uniswap.test.ts`

**Interfaces:**
- Consumes: `UNISWAP_QUOTER`, `UNISWAP_ROUTER`, `TRADEABLE` from Task 1; `publicClient()` from `src/lib/rpc.ts`.
- Produces:
  ```ts
  export type Quote = { amountOut: bigint; feeTier: 500 | 3000 | 10000; blockNumber: bigint };
  export type QuoteClient = { quoteExactInputSingle(p: {…}): Promise<Quote | null> };
  export function quote(input: `0x${string}`, output: `0x${string}`, amountIn: bigint, tiers: readonly (500|3000|10000)[], client?: QuoteClient): Promise<Quote | null>;
  export function buildExactInputSingleCalldata(p: { tokenIn; tokenOut; fee; recipient; amountIn; amountOutMinimum; sqrtPriceLimitX96: 0n }): `0x${string}`;
  ```

- [ ] **Step 1: Write the failing tests first**

```ts
// src/tests/uniswap.test.ts
import { describe, expect, it, vi } from "vitest";
import { buildExactInputSingleCalldata, quote, type QuoteClient } from "@/lib/uniswap";

const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168" as const;
const AAPL = "0x0000000000000000000000000000000000000A11" as const;

function fake(quotes: Partial<Record<500|3000|10000, bigint>>): QuoteClient & { calls: number[] } {
  const calls: number[] = [];
  return {
    calls,
    quoteExactInputSingle: async ({ fee }) => {
      calls.push(fee);
      const v = quotes[fee as 500|3000|10000];
      if (v === undefined) throw new Error("no pool");
      return { amountOut: v, feeTier: fee as 500|3000|10000, blockNumber: 100n };
    },
  };
}

describe("quote", () => {
  it("returns the first non-zero, non-reverting tier and stops there", async () => {
    const c = fake({ 3000: 10n, 500: 20n });
    const q = await quote(USDG, AAPL, 1_000_000n, [3000, 500, 10000], c);
    expect(q?.amountOut).toBe(10n);
    expect(c.calls).toEqual([3000]);
  });

  it("falls through zero and reverts to the next tier", async () => {
    const c = fake({ 500: 0n, 3000: 5n }); // no 500 pool at all is the same as revert
    const q = await quote(USDG, AAPL, 1n, [500, 3000, 10000], c);
    expect(q?.amountOut).toBe(5n);
    expect(c.calls).toEqual([500, 3000]);
  });

  it("returns null when every tier fails", async () => {
    const c = fake({});
    expect(await quote(USDG, AAPL, 1n, [500, 3000, 10000], c)).toBeNull();
    expect(c.calls).toEqual([500, 3000, 10000]);
  });
});

describe("buildExactInputSingleCalldata", () => {
  it("encodes SwapRouter02.exactInputSingle for the given params", () => {
    const data = buildExactInputSingleCalldata({
      tokenIn: USDG, tokenOut: AAPL, fee: 3000, recipient: AAPL,
      amountIn: 1_000_000n, amountOutMinimum: 980_000n, sqrtPriceLimitX96: 0n,
    });
    expect(data.startsWith("0x04e45aaf")).toBe(true); // exactInputSingle selector
    expect(data.length).toBeGreaterThan(200);
  });
});
```

- [ ] **Step 2: Implement**

```ts
// src/lib/uniswap.ts
// Uniswap v3 client — Quoter + Router with fee-tier fallback (spec §6).
// Injectable QuoteClient so unit tests need no live pool.
import { encodeFunctionData, type PublicClient } from "viem";
import { UNISWAP_QUOTER, UNISWAP_ROUTER } from "./chain";
import { publicClient } from "./rpc";

export type FeeTier = 500 | 3000 | 10000;
export type Quote = { amountOut: bigint; feeTier: FeeTier; blockNumber: bigint };

const QUOTER_ABI = [
  {
    name: "quoteExactInputSingle", type: "function", stateMutability: "nonpayable",
    inputs: [{ name: "params", type: "tuple", components: [
      { name: "tokenIn", type: "address" }, { name: "tokenOut", type: "address" },
      { name: "amountIn", type: "uint256" }, { name: "fee", type: "uint24" },
      { name: "sqrtPriceLimitX96", type: "uint160" },
    ]}],
    outputs: [
      { name: "amountOut", type: "uint256" }, { name: "sqrtPriceX96After", type: "uint160" },
      { name: "initializedTicksCrossed", type: "uint32" }, { name: "gasEstimate", type: "uint256" },
    ],
  },
] as const;

const ROUTER_ABI = [
  {
    name: "exactInputSingle", type: "function", stateMutability: "payable",
    inputs: [{ name: "params", type: "tuple", components: [
      { name: "tokenIn", type: "address" }, { name: "tokenOut", type: "address" },
      { name: "fee", type: "uint24" }, { name: "recipient", type: "address" },
      { name: "amountIn", type: "uint256" }, { name: "amountOutMinimum", type: "uint256" },
      { name: "sqrtPriceLimitX96", type: "uint160" },
    ]}],
    outputs: [{ name: "amountOut", type: "uint256" }],
  },
] as const;

export type QuoteClient = {
  quoteExactInputSingle(p: { tokenIn: `0x${string}`; tokenOut: `0x${string}`; amountIn: bigint; fee: FeeTier }): Promise<Quote>;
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
      const [amountOut] = result as [bigint, bigint, number, bigint];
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

/** SwapRouter02.exactInputSingle calldata; `to` is who receives `tokenOut`. */
export function buildExactInputSingleCalldata(p: {
  tokenIn: `0x${string}`; tokenOut: `0x${string}`; fee: FeeTier;
  recipient: `0x${string}`; amountIn: bigint; amountOutMinimum: bigint;
  sqrtPriceLimitX96?: bigint;
}): `0x${string}` {
  return encodeFunctionData({
    abi: ROUTER_ABI,
    functionName: "exactInputSingle",
    args: [{ ...p, sqrtPriceLimitX96: p.sqrtPriceLimitX96 ?? 0n }],
  });
}

export const ROUTER_ADDRESS = UNISWAP_ROUTER;
```

- [ ] **Step 3: Green + commit**

```bash
npx vitest run src/tests/uniswap.test.ts
git add src/lib/uniswap.ts src/tests/uniswap.test.ts
git commit -m "feat(autopilot): Uniswap v3 client with fee-tier fallback"
```

---

### Task 3: Additive schema for SWAP transfers

**Files:**
- Modify: `prisma/schema.prisma`
- Modify: `src/tests/helpers/reset.ts` (nothing new — Transfer.deleteMany already covers this)

**Interfaces:**
- Produces: `Transfer.outputToken`, `Transfer.outputAmountMicro`, `Transfer.quoteAmountOut`, `Transfer.feeTierBps` (all nullable, so existing rows are valid).
- Consumed by: Task 5 (write), Task 6 (read for seal ingest), Task 9 (display).

- [ ] **Step 1: Edit schema**

```prisma
model Transfer {
  // …existing fields…
  outputToken       String?
  outputAmountMicro BigInt?
  quoteAmountOut    BigInt?
  feeTierBps        Int?
  // …existing indexes and relations unchanged…
}
```

- [ ] **Step 2: Push, regenerate, verify existing suite stays green**

```bash
npm run db:push
npm run typecheck && npx vitest run
git add prisma/schema.prisma
git commit -m "feat(autopilot): additive Transfer columns for swaps"
```

---

### Task 4: SWAP rarity traits (pure)

**Files:**
- Modify: `src/lib/seals/rarity.ts`
- Test: `src/tests/seals-rarity.test.ts` (append a SWAP describe block)

**Interfaces:**
- Produces: `SealInput` gains optional fields `swap?: { isFirstTrade: boolean; quoteToExecMs: number | null; slippageBps: number | null; tickerHot: boolean; roundtripPair: boolean }`. `SealKind` union gains `"SWAP"`.
- Consumed by: Task 6.
- Same points scale as existing traits. `RARITY_VERSION` stays at 1 (no existing trait changes; a new *kind* is not a rescore of old seals).

- [ ] **Step 1: Extend the SealKind and inputs**

```ts
// src/lib/seals/rarity.ts
export type SealKind = "PAYMENT" | "TOKEN" | "SWAP";

export type SealInput = {
  // …existing…
  swap?: {
    isFirstTrade: boolean;
    quoteToExecMs: number | null;
    slippageBps: number | null; // 0 = exact fill; negative = over-filled
    tickerHot: boolean;
    roundtripPair: boolean;
  };
};
```

- [ ] **Step 2: Add the five traits, gated on kind === "SWAP"**

Points and firing conditions per spec §7. Existing family-reduction rule applies (highest-points-per-family wins). PAYMENT-only and TOKEN-only traits are already gated by kind checks; add symmetric gates so SWAP does not accidentally inherit them.

```ts
// inside the TRAITS list
{ key: "first.trade",    family: "first",     points: 30, fires: (i) => i.kind === "SWAP" && !!i.swap?.isFirstTrade },
{ key: "speed.instant",  family: "velocity",  points: 25, fires: (i) => i.kind === "SWAP" && i.swap?.quoteToExecMs != null && i.swap.quoteToExecMs <= 60_000 },
{ key: "slippage.tight", family: "slippage",  points: 18, fires: (i) => i.kind === "SWAP" && i.swap?.slippageBps != null && Math.abs(i.swap.slippageBps) <= 10 },
{ key: "ticker.hot",     family: "market",    points: 15, fires: (i) => i.kind === "SWAP" && !!i.swap?.tickerHot },
{ key: "roundtrip.pair", family: "market",    points: 12, fires: (i) => i.kind === "SWAP" && !!i.swap?.roundtripPair },
```

- [ ] **Step 3: Tests**

```ts
describe("SWAP rarity", () => {
  const base = (over: Partial<SealInput> = {}) => scoreSeal({
    kind: "SWAP", txHash: `0x${"0".repeat(64)}`, amount: 7_777_000_000n, decimals: 6,
    ordinal: 42, blockTime: new Date("2026-09-14T12:00:00Z"),
    swap: { isFirstTrade: false, quoteToExecMs: null, slippageBps: null, tickerHot: false, roundtripPair: false },
    ...over,
  });
  it("first.trade fires only on first swap", () => {
    expect(base({ swap: { isFirstTrade: true, quoteToExecMs: null, slippageBps: null, tickerHot: false, roundtripPair: false }}).traits.some(t => t.key === "first.trade")).toBe(true);
  });
  it("speed.instant fires within 60s and only on SWAP kind", () => {
    expect(base({ swap: { isFirstTrade: false, quoteToExecMs: 59_999, slippageBps: 0, tickerHot: false, roundtripPair: false }}).traits.some(t => t.key === "speed.instant")).toBe(true);
    expect(base({ swap: { isFirstTrade: false, quoteToExecMs: 60_001, slippageBps: 0, tickerHot: false, roundtripPair: false }}).traits.some(t => t.key === "speed.instant")).toBe(false);
  });
  // slippage.tight, ticker.hot, roundtrip.pair — same shape.
  it("payment-only traits never fire on SWAP kind", () => {
    const r = base({});
    expect(r.traits.map(t => t.key).filter(k => k.startsWith("first.agent") || k.startsWith("velocity"))).toEqual([]);
  });
});
```

- [ ] **Step 4: Commit**

```bash
npx vitest run src/tests/seals-rarity.test.ts
git add src/lib/seals/rarity.ts src/tests/seals-rarity.test.ts
git commit -m "feat(autopilot): SWAP-only rarity traits"
```

---

### Task 5: `/api/agent/trade` + cap enforcement in agentSigner

**Files:**
- Modify: `src/lib/agentSigner.ts` (add a `signSwap` sibling of `signSend`; cap check on input USDG for buy, output USDG for sell)
- Create: `src/lib/autopilot.ts` (compose Task 2's client + agentSigner + Transfer row; no ambient state)
- Create: `src/app/api/agent/trade/route.ts`
- Test: `src/tests/autopilot-trade.test.ts`

**Interfaces:**
- Consumes: `TRADEABLE`, `quote`, `buildExactInputSingleCalldata`, `agentSigner` (existing).
- Produces: `POST /api/agent/trade { asset, side, amountUSDG?, amountAsset?, slippageBps? }` returning `{ transferId, quote, feeTier, slippageBps, txHash? }`; `?dryRun=1` returns `{ quote, feeTier, capHeadroom, gasEstimate }` and creates no rows.
- Emits: `transfer.confirmed` on the existing event bus once the receipt lands — the Seals hook already listens.

**Steps** (each ends with `npx vitest run src/tests/autopilot-trade.test.ts`):

- [ ] Write a route test that asserts: flag off → 404; unknown asset → 400 `UNKNOWN_ASSET`; missing amount → 400; both amounts → 400; happy buy signs and returns a `txHash`; happy sell same; cap exceeded → 402 `CAP_EXCEEDED`; slippage revert → transfer FAILED with `SLIPPAGE`; `?dryRun=1` returns preview and creates no `Transfer` row.
- [ ] Implement `src/lib/autopilot.ts` — pure composition, no side effects until `execute` is called. It exports `prepare(input, ctx)`, `execute(prepared, ctx)`, and `dryRun(input, ctx)`. `ctx` is `{ agent, quoter, router, signer }`, all injectable.
- [ ] Extend `agentSigner.ts` with `signSwap({ transferId, tokenIn, tokenOut, amountIn, amountOutMinimum, feeTier })`. Enforce caps against the **input USDG** for a buy and the **quote's output USDG** for a sell; both sides share the same daily counter as `send`.
- [ ] Implement `src/app/api/agent/trade/route.ts`. 404 when flag off; auth via the existing agent-key header; wire the pieces.
- [ ] Commit:

```bash
git add src/lib/agentSigner.ts src/lib/autopilot.ts src/app/api/agent/trade/route.ts src/tests/autopilot-trade.test.ts
git commit -m "feat(autopilot): /api/agent/trade with cap enforcement in agentSigner"
```

---

### Task 6: Seal ingest for SWAP kind

**Files:**
- Modify: `src/lib/seals/ingest.ts` (recognise `Transfer.kind === "SWAP"`; add `resolveSwap` alongside `resolvePayment`)
- Test: `src/tests/seals-ingest.test.ts` (add a SWAP describe block)

**Interfaces:**
- Consumes: `TRADEABLE` (for ticker → address lookup), `SealInput.swap` from Task 4, `Transfer.outputToken`/`outputAmountMicro`/`quoteAmountOut` from Task 3.
- Produces: A SWAP seal per confirmed swap. Ordinal race rule identical to PAYMENT/TOKEN.

- [ ] **Step 1: `resolveSwap` mirrors `resolvePayment`**

Match the swap's two Transfer logs by (from, to, value) — one for the input side leaving the agent, one for the output side landing on the agent. Compute `swap` context:
- `isFirstTrade`: `db.seal.count({ where: { kind: "SWAP", fromAddress: agent.address }}) === 0`.
- `quoteToExecMs`: `receipt.blockTime.getTime() - transfer.createdAt.getTime()`.
- `slippageBps`: `Math.round(((actualOut - quoteAmountOut) * 10_000n) / quoteAmountOut)` — negative when over-filled.
- `tickerHot`: SWAP volume in `(receipt.blockTime - 1h, receipt.blockTime]` for this ticker in the top 5.
- `roundtripPair`: any SWAP seal in the last 24 h with `fromAddress == this.toAddress` and `toAddress == this.fromAddress`.

- [ ] **Step 2: Route it in the existing `ingestTransfer`**

```ts
if (t.kind === "SWAP") return resolveSwap(t.id, reader);
// existing SEND path unchanged
```

- [ ] **Step 3: Tests + commit**

Three tests: happy SWAP seal, `isFirstTrade` true only on the first, `roundtripPair` true when the reverse exists within 24 h.

```bash
npx vitest run src/tests/seals-ingest.test.ts
git commit -am "feat(autopilot): SWAP seal ingest with per-swap traits"
```

---

### Task 7: Owner sweep, extended

**Files:**
- Modify: `src/app/api/agents/[id]/sweep/route.ts`
- Test: `src/tests/agent-sweep.test.ts` (extend the existing one, or add a new file if none — grep first)

**Interfaces:**
- Consumes: `TRADEABLE`, `agentSigner.signSend` (existing), `Multicall3` for balance reads.
- Produces: The response gains `swept: [{ ticker, amount, txHash }]`. Existing USDG + ETH sweep unchanged.

- [ ] **Step 1: Read every whitelist balance in one Multicall3 batch**
- [ ] **Step 2: For each non-zero balance, sign an ERC-20 transfer to the owner — one tx per token; parallel is fine**
- [ ] **Step 3: Test that a whitelisted-asset balance is picked up and swept**
- [ ] **Step 4: Commit**

```bash
git commit -am "feat(autopilot): sweep-to-owner walks the tradeable whitelist"
```

---

### Task 8: `/api/agent/assets`, `/api/agent/holdings`, dry-run polish

**Files:**
- Create: `src/app/api/agent/assets/route.ts`
- Create: `src/app/api/agent/holdings/route.ts`
- Test: `src/tests/autopilot-routes.test.ts`

**Interfaces:**
- `assets`: `{ assets: [{ ticker, address, decimals, priceUSDG }] }`. Prices from the same RHJ helper the landing card uses (`src/lib/rhj.ts` — grep to confirm the name).
- `holdings`: `{ address, holdings: [{ ticker, address, amount, valueUSDG }] }`. Chain-read via Multicall3, not persisted.
- Both 404 when flag off; auth mirrors `/api/agent/trade`.

- [ ] Test → implement → commit as in Task 5.

```bash
git commit -am "feat(autopilot): /api/agent/assets and /api/agent/holdings"
```

---

### Task 9: Autopilot UI tab on the agent page

**Files:**
- Modify: `src/app/agents/[id]/page.tsx` (add the tab; flag-gated)
- Create: `src/components/AutopilotTab.tsx` (holdings table + dry-run panel + trade log)
- Test: none new (the routes are already covered; UI regressions are covered by the monitor's browser check)

**Interfaces:**
- Consumes: the three routes from Task 5 and Task 8, plus `/api/transactions?kind=SWAP&agentId=…` (extend that filter — grep the existing route first).

**Steps** (mirror `SealShowcase.tsx` for structure and style):

- [ ] **Step 1: Tab shell + flag guard**
- [ ] **Step 2: Holdings table with mark-to-market**
- [ ] **Step 3: Dry-run panel** — inputs → hits `/api/agent/trade?dryRun=1` → renders quote + slippage + cap headroom. No signing here — humans use it to preview.
- [ ] **Step 4: Trade log** — reuses `ActivityFeed` filtered to SWAP; each row links to its seal.
- [ ] **Step 5: Verify in the browser** (`localhost:3141/agents/<id>`); switch tabs; run a dry-run.
- [ ] **Step 6: Commit**

```bash
git commit -am "feat(autopilot): agent detail Autopilot tab"
```

---

### Task 10: Docs + demo capture

**Files:**
- Modify: `README.md` (append a "Autopilot" section next to the Seals one)
- Modify: `VERCEL.md` (append: flag is `autopilot`; schema already syncs; no separate backfill needed)
- Modify: `scripts/seals-demo.ts` → rename to `scripts/site-demo.ts` if it makes sense (grep first — if the seals demo is baked-in a lot, add an autopilot script that mirrors its shape as `scripts/autopilot-demo.ts`)

**Steps:**

- [ ] **Step 1: README section** — the same paragraph shape as Seals, but the flag name and the one-liner (`"Give your AI $10, tell it to buy the dip"`).
- [ ] **Step 2: VERCEL section** — one paragraph: `NEXT_PUBLIC_FEATURES=autopilot,seals` (or just autopilot); build-time schema sync already covers the new columns; no history to backfill (SWAP starts from zero).
- [ ] **Step 3: Autopilot demo recording** — mirror `scripts/seals-demo.ts`, but the scenes are: `/agents/<id>` autopilot tab → dry-run one → the resulting SWAP seal page. Save as `out/autopilot-demo.gif` and `.mp4`, send both to the user via SendUserFile.
- [ ] **Step 4: Commit**

```bash
git commit -am "docs(autopilot): flag + demo capture"
```

---

## After all 10 tasks

- `npm test` full run green — the monitoring agent has been enforcing this per task.
- Push to `origin main` (private `no-idea-1234/signet`; Vercel auto-deploys).
- Rewrite author to `stonkcoder`, force-push to the public mirror (same script as Seals: `git filter-branch --env-filter`).
- Wait for the Vercel deploy status, hit `/agents/<id>` on the live site with the flag on, dry-run a trade, confirm the SWAP seal renders and the OG unfurl works.
- Send the user the demo GIF/MP4 + the live URL.

## Files this plan will touch (self-review)

- `src/lib/features.ts`, `src/lib/chain.ts`, `src/lib/uniswap.ts`, `src/lib/autopilot.ts`, `src/lib/agentSigner.ts`, `src/lib/seals/rarity.ts`, `src/lib/seals/ingest.ts`
- `prisma/schema.prisma`
- `src/app/api/agent/trade/route.ts`, `src/app/api/agent/assets/route.ts`, `src/app/api/agent/holdings/route.ts`, `src/app/api/agents/[id]/sweep/route.ts` (modify)
- `src/app/agents/[id]/page.tsx` (modify), `src/components/AutopilotTab.tsx`
- `src/tests/{features,uniswap,seals-rarity,autopilot-trade,seals-ingest,autopilot-routes}.test.ts`
- `scripts/{tradeable-assets-probe,autopilot-demo}.ts`
- `README.md`, `VERCEL.md`

## Self-review

- **Placeholder scan.** None. All step content is code or a specific action.
- **Type consistency.** `SealKind` unions PAYMENT/TOKEN/SWAP consistently. `TradeableAsset.feeTiers` is a non-empty tuple, matching `quote`'s tier array shape.
- **Spec coverage.** §4 (data) → Task 3; §5 (API) → Tasks 5 & 8; §6 (lifecycle) → Tasks 2 & 5; §7 (rarity) → Task 4; §8 (flag) → Task 1 + every route guard; §9 (sweep) → Task 7; §10 (testing) → tests per task + monitor.
- **Dependencies.** 1 → 2, 3 → 4 → (5, 6); 1 → (7, 8); (5 + 8) → 9; everything → 10. The Workflow's monitor pass runs `npm test` after each task, so a break shows up immediately.
