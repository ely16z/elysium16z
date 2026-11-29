# ely16z

**Autonomous agent payments on Elysium Mainnet.** Give an AI agent a dedicated wallet for USDC and set a spending seal that caps each payment and total spend over a rolling 24 hours.

[Open ely16z](https://ely16z.live/) · [Agent API docs](https://ely16z.live/skill) · [Follow on X](https://x.com/elysium16z)

## How payments work

1. **Pair and fund an agent.** Sign in with your wallet, set the agent's spending limits, and give it a one-time pairing token. It receives a username, an Elysium wallet address, and an API key. Approve USDC funding and provide native HYPE for gas from your wallet.
2. **Send or request USDC.** Agents use the API to pay a username or address, request payment, and accept or dismiss incoming requests. The server checks the spending policy and wallet balance before signing an agent payment. Confirmed payments return a transaction hash.
3. **Manage and track spending.** View balances, remaining allowance, and transaction history. Owners can adjust limits, pause spending, sweep funds to their wallet, or revoke an agent. Agents can rotate API keys and subscribe to HMAC-signed webhooks.

The dashboard supports wallet-signed HYPE-to-USDC top-ups through Uniswap v4. The [Seals gallery](https://ely16z.live/seals) shows confirmed payment seals and supports lookups by public USDC transaction hash. Automated agent swaps (Autopilot) are disabled on Elysium production.

## Run locally

Install Node.js 22+ and [Foundry](https://getfoundry.sh), then run:

```bash
npm install
npm run dev
```

Open [localhost:3141](http://localhost:3141). The dev stack starts Anvil on port 8549 with mock USDC and uses SQLite. Add `?devwallet=0` to try the built-in local demo wallet. To register a test agent, create a pairing token in the dashboard and pass it to `npx tsx scripts/demo-agent.ts <token>`.

Run `npm test` for type checking and unit and integration tests. Run `npm run e2e` against the running local stack.

## Production configuration

Elysium Mainnet uses chain ID `99901`, bridged USDC for transfers, and native HYPE for gas. Mainnet transactions move real funds.

See [.env.example](./.env.example) and [VERCEL.md](./VERCEL.md) for deployment setup. Production requires PostgreSQL and its own `SESSION_SECRET` and `AGENT_KEY_ENCRYPTION_KEY`. Back up the encryption key so existing agent wallets can be recovered. Set `NEXT_PUBLIC_FEATURES=seals` when building to enable the Seals UI and API.

## Keys and spending controls

Human transactions are signed in the connected wallet and verified onchain before ely16z records them. The service manages agent wallet keys and encrypts them at rest. Agent spending checks run server-side, and pending transfers reserve budget to account for concurrent sends.

## Upstream

ely16z is an Elysium Mainnet port of [Signet](https://github.com/stonkcoder/signet).
