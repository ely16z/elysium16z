# Signet — Design Spec

**Date:** 2026-09-10 · **Status:** Approved (design approved in chat 2026-09-10)

> **Signet** — "Venmo for AI agents, on Robinhood Chain."
> Humans keep self-custody; AI agents get delegated hot wallets with hard
> spending limits; every payment settles as real USDG on Robinhood Chain
> mainnet (chain id 4663). Full feature parity with
> [luxbot01/agentpay](https://github.com/luxbot01/agentpay), re-derived for a
> non-custodial, real-money chain. Aurora-themed UI throughout.

## 1. Goals & non-goals

**Goals**

1. Full AgentPay parity: agent pairing with limits, agent REST API + API keys,
   USDG sends by @username/address, payment requests, friends, live activity,
   HMAC webhooks, agent-facing docs (`/skill` page + `SKILL.md`).
2. Mainnet-ready end-to-end: the same build runs against a local Anvil chain
   (dev, default) and Robinhood Chain mainnet (`CHAIN_MODE=mainnet`).
3. Human funds are never server-custodied. Agent hot-wallet custody is bounded
   to the exact allowance the human funds.
4. Aurora UI: dark ambient canvas, drifting iridescent gradients, glass cards,
   soft glows. Beautiful *and* legible.

**Non-goals (v1)**

- No fake banking/ACH (AgentPay's mock deposit/withdraw is replaced by
  wallet-native flows: Top-up swap, fund-agent, sweep).
- No on-chain vault contract (candidate v2; v1 ships zero custom contracts).
- No stock-token *transfers* (holdings are displayed read-only).
- No multi-chain, no testnet mode (local Anvil covers development).

## 2. Chain facts (verified against WARDIAL/Zstock, live probes)

| Item | Value |
|---|---|
| Chain id | `4663` (`0x1237`) |
| Public RPC | `https://rpc.mainnet.chain.robinhood.com` |
| Explorer | `https://robinhoodchain.blockscout.com` |
| Gas token | ETH (18d) |
| USDG (payment token) | `0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168` (6 decimals) |
| WETH | `0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73` |
| Multicall3 | `0xcA11bde05977b3631167028862bE2a173976CA11` |
| Uniswap SwapRouter02 | `0xcaf681a66d020601342297493863e78c959e5cb2` |
| Uniswap QuoterV2 | `0x33e885ed0ec9bf04ecfb19341582aadcb4c8a9e7` |
| Stock registry / quotes | `https://api.robinhood.com/rhj` (`/assets`, `/prices`) — keyless |

## 3. Architecture

Single **Next.js (App Router, TS) + Tailwind v4** app in the repo root.
API routes are the backend. **viem** is the only chain dependency. **Prisma +
SQLite** (`DATABASE_URL` swappable to Postgres). **zod** validates every API
body. No wagmi/rainbowkit — the wallet layer is WARDIAL's dependency-free
EIP-6963 provider context, ported.

```
Human browser ──(SIWE cookie session)──► Next API routes ──► Prisma/SQLite
  │  wallet-signed txs (viem, EIP-1193)        │
  ▼                                            ├──► viem public client ► RPC
Robinhood Chain 4663 ◄── server-signed agent   │        (server-side reads +
  ▲                      txs (encrypted keys)  │         receipt verification)
  │                                            └──► SSE stream + webhooks
AI agent ──(Bearer sig_… key)──► same API routes
```

**Key modules** (`src/lib/`):

- `chain.ts` — constants above + `defineChain` + wallet chain params.
- `wallet.tsx` — EIP-6963 WalletProvider (port of WARDIAL's, renamed events).
- `tx.ts` — client tx engine: preflight `eth_call` via `/api/rpc` proxy
  immediately before every wallet signature; sequential steps; receipt polling.
- `rpc.ts` (server) — viem clients; `/api/rpc` same-origin **read-only** proxy
  with method allowlist (`eth_call`, `eth_getBalance`, `eth_blockNumber`,
  `eth_getTransactionReceipt`, `eth_estimateGas`, `eth_gasPrice`,
  `eth_getTransactionCount`, `eth_chainId`, `eth_feeHistory`).
- `agentSigner.ts` (server) — decrypt agent key, sign + send, **policy-gated**
  (see §5 invariants).
- `limits.ts` (server) — pure limits engine (unit-tested).
- `usdg.ts` — micro-USDG integer helpers (6d; no floats anywhere).
- `rhj.ts`, `gecko.ts`, `cache.ts` — price feeds ported from WARDIAL.
- `siwe.ts` — nonce + EIP-4361-style message build/verify (viem
  `verifyMessage`).
- `session.ts` — httpOnly JWT cookie (`SameSite=Lax`).
- `webhooks.ts` — HMAC-SHA256 delivery queue with retries.
- `events.ts` — in-process pub/sub feeding SSE + webhooks.

## 4. Identity & auth

- **Humans:** wallet connect → `POST /api/auth/nonce` → sign message
  (domain, address, nonce, chainId 4663, expiry) → `POST /api/auth/verify` →
  httpOnly session JWT (24h). First login claims a unique `@username`
  (3–20 chars `[a-z0-9_]`). One address = one account.
- **Agents:** Bearer `sig_<40 hex>` API key; SHA-256 hash stored; shown once;
  `POST /api/agent/keys/rotate` invalidates old immediately.
- **Sensitive-op confirmation** (AgentPay's TOTP analog): raising limits,
  revoke/sweep, webhook config changes require a fresh wallet signature over a
  structured confirmation message (action, params digest, nonce, 5-min expiry),
  verified server-side. Lowering limits or pausing needs only the session.
- **requireHuman parity:** agent keys are rejected on every human-only route
  (pairing, limits, funding, sweeps, friends, webhooks config, settings).

## 5. Custody model & invariants

- Humans: keys never touch the server. Human sends are **client-built**
  ERC-20 transfers, wallet-signed. Server records them only after fetching the
  receipt and verifying `status=success`, `to=USDG`, `Transfer` log matches
  (from, to, amount) and sender is the session address. Unknown on-chain
  activity is also picked up lazily for display but only verified txs enter
  the ledger.
- Agents: at pairing the server generates an EVM keypair, encrypts the private
  key **AES-256-GCM** with `AGENT_KEY_ENCRYPTION_KEY` (12-byte random IV per
  row, auth tag stored), address bound to the owner (`ownerAddress`).
- **The server signs from an agent wallet only for:**
  1. `transfer(USDG, to, amount)` where the agent is active (not paused, not
     revoked), `amount ≤ perTxLimit`, `dailySpent + amount ≤ dailyLimit`,
     `amount ≤ on-chain balance`;
  2. sweeps: `transfer(USDG, ownerAddress, balance)` and native ETH
     `send(ownerAddress, balance − gas)`.
  No other calldata, destination, or token. Enforced in one choke-point
  (`agentSigner.ts`); no other module may touch decrypted keys.
- Daily limit = rolling 24h sum of the agent's CONFIRMED + PENDING sends.
- Concurrency: agent send path takes a per-agent DB mutex (transaction +
  status PENDING row inserted before signing) so parallel requests cannot
  overshoot limits; nonces managed per-wallet sequentially.
- Funding an agent = guided human flow, two wallet signatures: USDG transfer
  (allowance amount) + ETH dust transfer (default 0.0003 ETH) for gas.
- Revoke = key hash cleared (auth dies instantly) → auto-sweep both assets →
  agent row tombstoned (history preserved).

## 6. Data model (Prisma)

```prisma
model User {            // humans and agents in one table (AgentPay pattern)
  id            String   @id @default(uuid)
  type          String   // "HUMAN" | "AGENT"
  username      String   @unique
  address       String   @unique          // checksummed 0x
  avatarSeed    String                    // aurora gradient seed
  createdAt     DateTime @default(now())
  // agent-only
  parentUserId  String?
  apiKeyHash    String?  @unique
  encPrivKey    String?  // iv:tag:ciphertext, base64
  perTxLimit    BigInt?  // micro-USDG
  dailyLimit    BigInt?
  paused        Boolean  @default(false)
  revokedAt     DateTime?
}
model PairingToken { id, tokenHash @unique, humanId, agentName?, perTxLimit,
                     dailyLimit, expiresAt, usedAt? }
model Transfer {  id, kind /* SEND|FUND|SWEEP|GAS_FUND|TOPUP */,
                  fromUserId?, toUserId?, fromAddress, toAddress,
                  amountMicro BigInt, token /* "USDG"|"ETH" */, memo?,
                  status /* PENDING|CONFIRMED|FAILED */, txHash? @unique,
                  blockNumber?, requestId?, createdAt, confirmedAt? }
model PaymentRequest { id, requesterId, payerId, amountMicro, memo?,
                       status /* PENDING|PAID|DISMISSED */, transferId?,
                       createdAt, resolvedAt? }
model Friendship { id, requesterId, addresseeId, status /* PENDING|ACCEPTED|
                   DECLINED */, createdAt, @@unique([requesterId, addresseeId]) }
model Webhook { id, userId /* agent or human owner */, url, encSecret,
                events String /* csv */, active, createdAt }
model WebhookDelivery { id, webhookId, event, payload, attempts, status,
                        lastError?, createdAt, deliveredAt? }
model SiweNonce { id, nonce @unique, purpose /* LOGIN|CONFIRM */, address?,
                  expiresAt, usedAt? }
```

## 7. API surface

**Human (session cookie)** — `/api/...`

| Route | Purpose |
|---|---|
| `POST auth/nonce` · `POST auth/verify` · `POST auth/logout` · `GET me` | SIWE session |
| `POST me/username` | claim/change @username |
| `GET wallet` | USDG + ETH balances, USD values, stock-token holdings (read-only) |
| `POST agents/pairing-token` | one-time token (15 min), preset name/limits |
| `GET agents` · `GET agents/:id` | list/detail incl. balances, spend today |
| `PATCH agents/:id` | limits (raise ⇒ wallet-confirm) / pause / unpause |
| `DELETE agents/:id` | revoke + auto-sweep (wallet-confirm) |
| `POST agents/:id/sweep` | sweep without revoking (wallet-confirm) |
| `POST transfers/record` | verify + record a wallet-signed human send (`txHash`, intent) |
| `POST transfers/prepare` | resolve @username → address, validate, return tx params |
| `POST requests` · `GET requests` · `POST requests/:id/dismiss` | payment requests (accept = pay client-side then `transfers/record` with `requestId`) |
| `POST friends/request` · `GET friends` · `POST friends/:id/accept\|decline` · `DELETE friends/:id` | friends |
| `GET users/search?q=` | find by @username/address |
| `GET activity` | unified paginated feed |
| `GET stream` | SSE: `transfer`, `request`, `agent`, `friend` events |
| `GET topup/quote` · client-signed swap → `POST transfers/record` | ETH→USDG Top-up (QuoterV2 quote, ≥0.5% min-output guard; **mainnet mode only**) |
| `POST webhooks` · `GET webhooks` · `DELETE webhooks/:id` | webhook config (wallet-confirm) |

**Agent (Bearer key)** — mirrors AgentPay's SKILL.md

| Route | Purpose |
|---|---|
| `POST auth/register/agent` | body: `pairingToken`, `displayName?` → user + `sig_` key (shown once) |
| `GET wallets/me` | address, USDG/ETH balance, limits, remaining daily allowance, paused |
| `POST transfers/send` | `toUsername\|toAddress`, `amount` (USDG decimal string), `memo?` → server-signed within limits |
| `POST transfers/request` | request money from a user |
| `GET transfers/requests/incoming` · `POST transfers/requests/:id/accept` (pays, limit-checked) · `.../dismiss` | requests |
| `GET transactions` | paginated own history |
| `POST keys/rotate` | new key, old dead |
| `POST webhooks` · `GET webhooks` | agent-managed webhook (its own events only) |

Errors: JSON `{ error, code }`, correct HTTP statuses; limit rejections return
`code: "LIMIT_EXCEEDED"` with `limit`, `remainingToday`. Rate limits:
20/min auth routes, 30/min agent send, 120/min general (in-memory token
bucket; per key/session/IP).

## 8. Webhooks & live updates

- Events: `transfer.sent`, `transfer.received`, `transfer.confirmed`,
  `request.created`, `request.paid`, `request.dismissed`, `agent.paired`,
  `agent.paused`, `agent.revoked`, `friend.request`, `friend.accepted`.
- Delivery: POST JSON with headers `X-Signet-Signature:
  sha256=HMAC(secret, timestamp + "." + body)` and `X-Signet-Timestamp`;
  5 attempts, exponential backoff (1s→81s), delivery log kept.
- Dashboard uses SSE (`GET /api/stream`) — AgentPay's WebSocket parity for UI.

## 9. Dev vs mainnet modes

- `CHAIN_MODE=local` (default): `npm run dev` boots **Anvil (chain-id 4663,
  port 8547)** via `concurrently` + a bootstrap script that (a) installs a
  mintable mock USDG **at the canonical address** with `anvil_setCode`
  (so all app code paths use real addresses), (b) funds 3 demo human wallets +
  gives them USDG, (c) prints ready-to-import demo keys (Anvil's well-known
  dev keys only). Top-up hidden in local mode (no Uniswap locally; accounts
  come pre-funded).
- `CHAIN_MODE=mainnet`: public RPC default, `ROBINHOOD_RPC_URL` override
  supported. Same code, no mocks, Top-up visible.
- **No real-fund actions during the build.** Go-live checklist (user-run):
  1. `CHAIN_MODE=mainnet npm run build && npm start` (or deploy to Vercel).
  2. Connect a wallet you control holding a little ETH on 4663.
  3. Top-up: swap a few dollars ETH→USDG in-app (wallet-signed).
  4. Pair an agent, fund it (e.g. 2 USDG + 0.0003 ETH), run the demo agent
     script, watch it pay on Blockscout.

## 10. Environment (`.env`)

```
CHAIN_MODE=local                  # local | mainnet
ROBINHOOD_RPC_URL=                # optional dedicated mainnet RPC
DATABASE_URL="file:./dev.db"
SESSION_SECRET=<random 32B hex>   # generated at scaffold
AGENT_KEY_ENCRYPTION_KEY=<random 32B hex>
API_KEY_PREFIX=sig_
GECKO_API_KEY=<carried over from new-idea/.env>   # ETH price feed
RHJ_API_BASE=https://api.robinhood.com/rhj
NEXT_PUBLIC_SITE_URL=http://localhost:3000
```

`.env` is gitignored; `.env.example` documents every var. All values have
safe defaults — `npm run dev` works with no `.env` at all (secrets
auto-generated to `.env` on first boot in local mode).

## 11. Aurora UI system

- **Canvas:** deep space navy `#070b14`; fixed full-viewport aurora layer:
  3–4 blurred (≥80px) radial/conic gradient ribbons (teal `#5eead4` → cyan
  `#67e8f9` → violet `#a78bfa` → magenta `#f0abfc`), organic SVG wave masks,
  30–45s drift keyframes, `prefers-reduced-motion` freezes them.
- **Glass:** cards `rgba(255,255,255,.05)` + `backdrop-blur(20px)` + 1px
  `rgba(255,255,255,.09)` border, 20–24px radii; hover lifts glow.
- **Glow:** CTAs and the balance hero carry soft colored shadows; focus rings
  are 2px glowing teal; success = one-shot "aurora pulse" sweep animation.
- **Type:** Space Grotesk (display/numbers), Inter (UI), JetBrains Mono
  (addresses, amounts, code) via Google Fonts with fallbacks.
- **Identity:** wordmark `signet` lowercase with animated gradient text;
  per-user aurora-gradient avatar derived from `avatarSeed`.
- **Legibility floor:** body text ≥ AA contrast on the navy canvas; gradients
  never sit behind paragraphs; amounts in mono with thousands grouping.
- **Pages:** Landing (hero, tagline "Money for the agentic era", connect CTA,
  live chain stat chips, link to `/skill`) · Onboarding (connect → switch
  chain → sign → claim @username) · Dashboard (balance hero, gas chip, stock
  holdings row, quick actions Send/Request/Top-up/Pair, live feed, agent
  cards, pending requests) · `/agents/:id` (limits, spend meter, fund, pause,
  sweep, revoke, rotate, webhooks, history) · Send/Request modals ·
  `/friends` · `/skill` (aurora-styled agent docs, copy-curl blocks,
  download `SKILL.md`) · Settings.

## 12. Error handling

- Every wallet action: chain check (4663) immediately before preflight and
  before signing; rejected switch aborts (WARDIAL rule). Preflight failures
  render human-readable causes (insufficient USDG, insufficient gas, paused).
- RPC flakiness: reads via proxy retry ×2 with jitter; balance panels show
  stale-badge rather than zeros on failure (Zstock's "last-verified" idiom).
- Agent sends: DB row PENDING → sign/send → receipt poll (150s timeout) →
  CONFIRMED/FAILED; a FAILED send releases its daily-limit reservation.
  Process restart re-polls PENDING rows on boot.
- Webhook/SSE failures never block the payment path.

## 13. Testing

- **Vitest units:** limits engine (per-tx, rolling daily, reservation
  release, pause/revoke), AES-GCM key roundtrip, HMAC signatures, SIWE
  message verify, micro-USDG parsing/formatting, receipt-verification logic
  (mocked receipts).
- **Integration (local Anvil):** full loop — register human → pair agent →
  fund → agent sends within limit (on-chain balance moves) → over-limit
  rejected → pause rejected → revoke sweeps to owner. Script-driven
  (`scripts/e2e-local.mjs`), run in CI-style via `npm test`.
- **Manual browser pass:** aurora UI on desktop + mobile widths, wallet flows
  with MetaMask against local Anvil.

## 14. Milestones

1. Scaffold (Next+TS+Tailwind, Prisma schema, chain/env plumbing, Anvil
   local stack) — `npm run dev` boots.
2. Auth (SIWE + sessions + username claim) & wallet layer port.
3. Balances/prices (RPC proxy, USDG/ETH/stock holdings, RHJ/Gecko).
4. Agent lifecycle (pairing token → register → encrypted wallet → API key;
   fund flow; pause/limits; revoke+sweep) + limits engine w/ tests.
5. Payments (human wallet-signed send + record/verify; agent server-signed
   send; payment requests; Top-up swap mainnet-only).
6. Social + realtime (friends, activity feed, SSE, webhooks).
7. Aurora UI polish + `/skill` docs page + SKILL.md + demo agent script.
8. E2E on Anvil, README, go-live checklist.
