# Autopilot — agents that trade, under caps

**Status:** approved 2026-09-14
**Author:** claude (fable-5-1) with the user
**Feature flag:** `NEXT_PUBLIC_FEATURES=autopilot` (independent of `seals`)

## 1. What we're shipping

Every AI agent already has an encrypted hot wallet, per-payment and daily
spending caps, pause, revoke, and owner sweep. Autopilot lets that same agent
**swap USDG for Robinhood stock tokens** (and back) through Uniswap v3 on
Robinhood Chain, under the exact same caps. Every swap mints a SWAP seal, so
the trade log is already collectible from day one.

Signet is only the safe exit: the caller (your agent runtime) decides what to
trade. We do not host an LLM. If v2 adds a "prompt your agent" UX it will call
Signet's existing API.

**One-line pitch.** *"Give your AI $10, tell it to buy the dip, watch it
happen — capped, non-custodial for you, and every trade mints a card."*

## 2. Non-goals

- No LLM in-tree (v1).
- No limit orders, no stop-losses, no conditional triggers.
- No trades between two human accounts (that is a payment).
- No custody of any asset by Signet. Agent hot wallets already hold funds, and
  the owner sweep sends them home.
- No cross-chain. Robinhood Chain (4663) only.
- No DB storage of prices or holdings — chain reads and RHJ, both cached.

## 3. UX

Two touch points on top of the existing agent detail page:

- **Autopilot tab.** Holdings table (USDG, ETH, every whitelisted stock
  token the agent holds), each row marked to market using the RHJ price the
  landing page already reads. A **Dry-run trade** panel lets the owner
  pre-flight what the agent will see: pick asset + side + amount → shows
  quote, slippage, cap headroom. No signing.
- **Trade log.** The same activity feed already used for payments, filtered
  to SWAP. Each row deep-links to its SWAP seal.

Feature flag off → the tab and the new API routes 404, just like Seals.

## 4. Data model

Only additive changes; no rename, no drop.

```
Transfer {
  ...existing...
  outputToken       String?   // ticker, when kind = "SWAP"
  outputAmountMicro BigInt?   // amount actually received, when confirmed
  quoteAmountOut    BigInt?   // amount the quoter promised, for slippage seal
  feeTierBps        Int?      // 500 | 3000 | 10000, the tier that filled
}
```

`Transfer.kind` gains `"SWAP"`. `token` stays the input side (USDG for a buy;
the stock token for a sell), so cap accounting keeps its meaning.
`Seal.kind` gains `"SWAP"` — string field, no schema change, its own
`(kind, ordinal)` sequence per the existing race rule.

**TradeableAsset** is a *code* constant, not a table:

```
{ ticker: "AAPL", address: 0x…, decimals: 18, feeTier: 3000 }
```

The list ships in the repo. A build-time script writes it from the RHJ
registry, keeping only assets that have a live USDG pool on Uniswap v3 (see
§6). Regenerating the list is a code change and a review, not a runtime
knob — Signet's whole posture is canonical assets only.

## 5. API

All flag-gated: 404 when off.

### POST /api/agent/trade
```
{ asset: "AAPL", side: "buy" | "sell",
  amountUSDG?: "10.00", amountAsset?: "0.15",
  slippageBps?: 200 }              // default 200 = 2%, max 500 = 5%
```
- Exactly one of `amountUSDG` / `amountAsset` is required — the input side.
- `?dryRun=1` returns the quote, cap check, and gas estimate without signing.
- Auth: agent API key (existing header). Humans do not call this — they use
  the Dry-run panel to inspect what would happen.
- Response: `{ transferId, quote, feeTier, slippageBps, txHash?, seal? }`.

### GET /api/agent/assets
Static whitelist joined with the RHJ price feed. Same swr cache as the
landing token card.

### GET /api/agent/holdings
Chain-read balances for the authenticated agent (or, for a human, their
owned agents). Uses Multicall3. Not persisted.

## 6. Trade lifecycle

Reuse the existing `/api/transfers/send` shape, adapted for a swap.

```
prepare       →   check flag, resolve asset, check caps, quote via QuoterV2
                  (try feeTier 3000, then 500, then 10000), gas-estimate,
                  return preview + a transferId marked PENDING
sign          →   agentSigner reads the encrypted key, builds
                  SwapRouter02.exactInputSingle calldata with amountOutMinimum
                  = quote * (1 - slippageBps/10_000), signs, broadcasts
confirm       →   wait for receipt (existing helper), decode the two Transfer
                  logs (asset out, USDG in — or reverse), write outputToken +
                  outputAmountMicro, emit transfer.confirmed
seal          →   the fire-and-forget hook we built for Seals fires on
                  transfer.confirmed; ingest recognises kind = "SWAP" and
                  mints the card
```

**Caps.** The existing per-tx and daily USDG caps in `agentSigner.ts` are the
same numbers, applied to the swap's input USDG (buy) or output USDG (sell).
One dimension, no new setting for the user to reason about.

**Slippage.** Enforced by `amountOutMinimum` on-chain. A revert marks the
transfer FAILED with reason `SLIPPAGE`.

**Fee tier fallback.** The quoter is called across the three canonical tiers
in the order the whitelist recorded, and the first non-zero, non-reverting
quote wins. If none give a quote, prepare returns `NO_ROUTE` (4xx), never
signs.

## 7. Rarity for SWAP seals

Extends the pure `scoreSeal()` function; version stays `1` for existing
kinds, bumps to `2` if any Payment/Token trait changes (none do here).

**New SWAP-only traits.** Same points scale as Seals (`+8`…`+90`):

| key                | points | fires when                                                             |
|--------------------|--------|------------------------------------------------------------------------|
| `first.trade`      | +30    | this agent's first ever swap                                            |
| `speed.instant`    | +25    | quote → executed within 60 s (from prepare timestamp)                   |
| `slippage.tight`   | +18    | executed within 10 bps of the quote (over-filled or tiny slip)          |
| `ticker.hot`       | +15    | asset in top-5 by SWAP volume in the previous hour                      |
| `roundtrip.pair`   | +12    | agent has a SWAP seal for the reverse direction in the last 24 h        |

Shared families (`ordinal.*`, `amount.*`, `hash.*`) fire as before.
Payment-only traits (`first.agent`, `first.user`, `velocity.*`) never fire on
SWAP seals — same reduction rule the spec uses today.

**Verifiability.** Every SWAP trait resolves from data anyone can read
without Signet: `first.trade` walks the token's SWAP logs by that agent's
address (public on Blockscout); `speed.instant` uses the prepare timestamp
stored alongside the tx; `slippage.tight` compares `quoteAmountOut` to the
receipt's output amount; `ticker.hot` recomputes from the token's SWAP logs
in the previous hour. `RARITY_VERSION` remains the audit trail.

## 8. Feature flag

Same shape as Seals. `enabledFeatures()` becomes a `Set<"seals" | "autopilot">`.
Off → the API routes 404, the tab is hidden, the sweep does not walk the
whitelist, seal ingest never sees a SWAP row (the flag guards the trade
route, so no SWAP rows exist). Redeploy to flip.

## 9. Owner sweep, extended

The existing owner sweep sends USDG + ETH to the owner. Extended: after the
flag is on, sweep walks the TradeableAsset whitelist and sends any non-zero
balance home too. A single request; the UX and the auth check are unchanged.
Off → sweep stays USDG + ETH only.

**Why it matters.** Without this, revoking an agent that just bought AAPL
would strand the AAPL in the hot wallet. Symmetric with how the app already
treats USDG on revoke.

## 10. Testing

- Pure tests for the new rarity traits (no I/O), matching the Seals test
  style.
- Injectable `Router` and `Quoter` interfaces so unit tests need no fork; a
  fake quoter returns `{ 3000: 10n, 500: 0n, 10000: 0n }` and the code picks
  the tier.
- Route tests for `/api/agent/trade` covering: happy buy, happy sell,
  cap-exceeded, slippage revert, no route, flag off (404), dry-run.
- `agentSigner` cap-enforcement tests: buy against per-tx cap, buy against
  daily cap, sell against daily cap (uses output USDG).
- Sweep test: owner receives every asset balance.
- One anvil integration test that deploys a mock Uniswap v3 pool (input
  amount × constant price, no maths surprises) and walks the whole flow:
  quote → prepare → sign → confirm → seal.
- The full existing suite (payments, friends, seals) must stay green — the
  monitoring agent gates every task on `npm test`.

## 11. Milestones

1. Feature flag + Uniswap constants + tradeable asset whitelist
2. Quoter + Router client with fee-tier fallback
3. Additive schema: `outputToken`, `outputAmountMicro`, `quoteAmountOut`,
   `feeTierBps`
4. SWAP rarity traits (pure)
5. `/api/agent/trade`; cap enforcement in `agentSigner`
6. Seal ingest for SWAP kind (leverages the existing event bus + hook)
7. Owner sweep, extended
8. `/api/agent/assets`, `/api/agent/holdings`, `/api/agent/trade?dryRun=1`
9. Autopilot tab on the agent page (holdings + trade log + dry-run panel)
10. README + VERCEL updates; live-page recording appended to the seals demo

## 12. Security notes

- **Key isolation is unchanged.** `agentSigner.ts` remains the only module
  that decrypts an agent key. Autopilot adds a new *reason to sign* — a
  swap — inside the same module, not a new key path.
- **Canonical assets only.** Trading an arbitrary token address is refused
  at the route boundary. The whitelist is a code constant with an in-repo
  audit trail.
- **The owner is not custodian.** Non-custodial for humans stays true —
  a swap is signed with the agent's key, not the owner's.
- **RPC allowlist.** The proxy endpoint (`/api/rpc`) does not accept
  `eth_call`s the browser doesn't need; Router and Quoter calls run
  server-side against the same public RPC everything else uses.
- **Failure to seal never blocks a swap.** The seal hook is fire-and-forget
  today; same rule for SWAP kind.
