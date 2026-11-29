# Deploying Signet to Vercel

`.env.vercel` (gitignored, generated locally) holds ready-to-import values:
**Vercel → Project → Settings → Environment Variables → Import .env**.

`CHAIN_MODE=mainnet` moves **real USDC**. Read the whole page first.

## Before it will run: three changes

### 1. Postgres instead of SQLite — required

Vercel's filesystem is read-only and ephemeral, so SQLite cannot work. A
database is **not** optional for this app, whatever the "Optional Integrations"
panel implies — without one there are no accounts, agents, or history.

**Prisma Postgres** (Vercel Marketplace) is the smoothest choice: it sets
`DATABASE_URL` on the project for you and pools connections by default, which
is what serverless needs. Vercel Postgres/Neon and Supabase work equally well
— any plain `postgres://` URL is fine.

Because the integration sets `DATABASE_URL` itself, `.env.vercel` deliberately
leaves that variable commented out: importing a blank value would overwrite the
one the integration provisioned.

**The provider switch is automatic.** Prisma won't accept an env var for
`provider`, so `scripts/prisma-setup.mjs` reads `DATABASE_URL`: a `postgres://`
URL derives a Postgres schema into `prisma/.generated/`, anything else uses the
SQLite schema unchanged. Local dev stays zero-setup; the Vercel build fails
loudly if `DATABASE_URL` is missing rather than shipping a client bound to the
wrong engine.

**You must create the tables once.** Nothing does this at deploy time — schema
changes during a build are a bad idea for an app that moves money. Grab the
`postgres://` URL from the Vercel dashboard and run:

```bash
DATABASE_URL="postgres://…" npm run db:push
```

Until you do, every database-backed route returns 500 and the UI reports
"could not reach signet" when you connect a wallet.

One caveat worth knowing: the test suite runs against SQLite while production
is Postgres. Every column type and query in this app is portable across both,
but that gap is real — if it ever matters, point the tests at a Postgres
database with `DATABASE_URL`.

### 2. Generate the Prisma client during the build

Vercel caches `node_modules`, so the client must be regenerated per build:

```json
"scripts": { "build": "prisma generate && next build" }
```

### 3. Decide what to do about single-process state

Four pieces of the app currently live in one process's memory. They are correct
on a single long-lived server and degrade on serverless, where each request may
hit a different instance:

| What | File | Behaviour across instances |
|---|---|---|
| Event bus feeding SSE | `src/lib/events.ts` | A dashboard connected to instance A never sees events emitted on instance B — the live feed goes quiet (a refresh still shows the truth, since it re-reads the database). |
| Per-agent send mutex | `src/lib/agentSigner.ts` | Two concurrent agent sends on different instances can both pass the daily-limit check. The per-tx limit and the agent's **on-chain balance** still cap the damage, so the worst case is overspending the daily cap up to the funded allowance. |
| Rate limiter | `src/lib/rateLimit.ts` | Limits apply per instance, so effective limits are looser. |
| Pending-transfer settler | `src/lib/boot.ts` | Runs on each cold start rather than once. Harmless but repeated. |

**Two honest options:**

- **Run it as one process** — Railway, Fly, Render, or any small VM with
  `npm run build && npm start`. Everything above behaves exactly as designed
  and tested. This is what I'd pick for a real deployment today.
- **Stay on Vercel** and accept the degradation, or replace the three memory
  maps with shared state: Postgres advisory locks (or a `SELECT … FOR UPDATE`
  on the agent row) for the send mutex, Redis/Upstash for rate limits, and
  Postgres `LISTEN/NOTIFY` or polling for the live feed. The mutex is the only
  one that touches money — do that one first.

## Environment variables

| Var | Notes |
|---|---|
| `CHAIN_MODE` | `mainnet`. The app now **refuses to boot** on mainnet without the two secrets below. |
| `DATABASE_URL` | Pooled Postgres connection string. Set automatically by the Prisma Postgres / Vercel Postgres integration — don't overwrite it with a blank import. |
| `SESSION_SECRET` | Pre-generated. Changing it signs everyone out. |
| `AGENT_KEY_ENCRYPTION_KEY` | Pre-generated. **Back it up.** Losing or rotating it makes existing agent wallets undecryptable — their funds can never be swept home. |
| `ELYSIUM_RPC_URL` | Optional but recommended; the public RPC is rate-limited and not intended for production traffic. |
| `GECKO_API_KEY` | Optional, display-only HYPE/USD price. |
| `NEXT_PUBLIC_SITE_URL` | Your real domain. Anything `https://` also makes the session cookie `Secure`. |
| `API_KEY_PREFIX`, `RHJ_API_BASE` | Leave as-is. |

## After deploying

1. Open the site, connect a wallet holding a little HYPE on chain 99901, claim a
   username (one signature).
2. **Top up** a few dollars of HYPE → USDC.
3. Pair an agent with small caps, fund it, and confirm a payment lands on
   [Blockscout](https://elysium.kinetiq.xyz).
4. Keep the caps small. This is a personal project, not audited financial
   infrastructure.
5. **Seals** (optional feature; the flag is off by default). Set
   `NEXT_PUBLIC_FEATURES=seals` and redeploy — that's all. Production builds
   sync the schema (`scripts/prisma-sync.mjs`), and visits to `/seals` import
   the token's history and keep seals current, in chain order.
6. **Autopilot** (optional feature; the flag is off by default). Set
   `NEXT_PUBLIC_FEATURES=autopilot` (or combine with seals:
   `NEXT_PUBLIC_FEATURES=autopilot,seals`) and redeploy — that's all. The
   build-time schema sync (`scripts/prisma-sync.mjs`) already covers the
   additive `Transfer` columns (`outputToken`, `outputAmountMicro`,
   `quoteAmountOut`, `feeTierBps`), and there is no history to backfill —
   SWAP starts from zero. The tradeable whitelist lives in code
   (`src/lib/chain.ts` → `TRADEABLE`); rerun
   `CHAIN_MODE=mainnet npx tsx scripts/tradeable-assets-probe.ts` against a
   mainnet-configured checkout when the RHJ registry changes and commit the
   printed table — never a runtime knob.
