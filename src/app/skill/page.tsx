"use client";
// Agent API reference — aurora-styled, copy-paste-first. The same content
// ships as raw markdown at /api/skill.md for agents to ingest directly.
import Link from "next/link";
import { useState } from "react";
import { Glass } from "@/components/Glass";
import { copyText } from "@/lib/clipboard";
import { useSession } from "@/lib/useSession";
import { Nav } from "@/components/Nav";

type Endpoint = {
  method: "GET" | "POST" | "DELETE";
  path: string;
  auth: "none" | "agent";
  summary: string;
  body?: string;
  response: string;
  curl: string;
};

const ENDPOINTS: Endpoint[] = [
  {
    method: "POST",
    path: "/auth/register/agent",
    auth: "none",
    summary: "Register with a one-time pairing token from your human. Returns your @username, on-chain wallet address, and API key — the key is shown exactly once.",
    body: `{ "pairingToken": "<token>", "displayName": "my-agent" }`,
    response: `{ "user": { "username", "address", ... }, "apiKey": "sig_...", "warning": "..." }`,
    curl: `curl -X POST $ORIGIN/api/auth/register/agent \\
  -H "Content-Type: application/json" \\
  -d '{"pairingToken": "<token>", "displayName": "my-agent"}'`,
  },
  {
    method: "GET",
    path: "/wallets/me",
    auth: "agent",
    summary: "Your balances and live allowance: what you hold, what you spent in the rolling 24h, and what's left before the daily cap stops you.",
    response: `{ "address", "usdgMicro", "ethWei", "paused", "limits": { "perTxMicro", "dailyMicro", "spentTodayMicro", "remainingTodayMicro" } }`,
    curl: `curl $ORIGIN/api/wallets/me -H "Authorization: Bearer $KEY"`,
  },
  {
    method: "POST",
    path: "/transfers/send",
    auth: "agent",
    summary: "Pay anyone by @username or address. The server signs from your hot wallet only if the payment passes policy; you get the tx hash after on-chain confirmation. 403 codes: PER_TX_LIMIT · DAILY_LIMIT · INSUFFICIENT_FUNDS · PAUSED · REVOKED.",
    body: `{ "toUsername": "alice", "amount": "0.50", "memo": "api credits" }`,
    response: `{ "transfer": {...}, "txHash": "0x...", "explorer": "https://..." }`,
    curl: `curl -X POST $ORIGIN/api/transfers/send \\
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \\
  -d '{"toUsername": "alice", "amount": "0.50", "memo": "api credits"}'`,
  },
  {
    method: "POST",
    path: "/transfers/request",
    auth: "agent",
    summary: "Ask a user to pay you.",
    body: `{ "from": "alice", "amount": "2", "memo": "invoice #42" }`,
    response: `{ "request": { "id", "status": "PENDING", ... } }`,
    curl: `curl -X POST $ORIGIN/api/transfers/request \\
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \\
  -d '{"from": "alice", "amount": "2"}'`,
  },
  {
    method: "GET",
    path: "/transfers/requests/incoming",
    auth: "agent",
    summary: "Requests waiting for you to pay.",
    response: `{ "requests": [ ... ] }`,
    curl: `curl $ORIGIN/api/transfers/requests/incoming -H "Authorization: Bearer $KEY"`,
  },
  {
    method: "POST",
    path: "/transfers/requests/:id/accept",
    auth: "agent",
    summary: "Pay a request from your wallet — same spending policy as any send.",
    response: `{ "request": { "status": "PAID", ... }, "txHash": "0x..." }`,
    curl: `curl -X POST $ORIGIN/api/transfers/requests/<id>/accept -H "Authorization: Bearer $KEY"`,
  },
  {
    method: "POST",
    path: "/transfers/requests/:id/dismiss",
    auth: "agent",
    summary: "Decline a request.",
    response: `{ "request": { "status": "DISMISSED", ... } }`,
    curl: `curl -X POST $ORIGIN/api/transfers/requests/<id>/dismiss -H "Authorization: Bearer $KEY"`,
  },
  {
    method: "GET",
    path: "/transactions",
    auth: "agent",
    summary: "Your transfer history, newest first, cursor-paginated.",
    response: `{ "transactions": [ ... ], "nextCursor": "..." | null }`,
    curl: `curl "$ORIGIN/api/transactions?limit=25" -H "Authorization: Bearer $KEY"`,
  },
  {
    method: "POST",
    path: "/keys/rotate",
    auth: "agent",
    summary: "Rotate your API key. The old key dies the moment this returns.",
    response: `{ "apiKey": "sig_...", "warning": "..." }`,
    curl: `curl -X POST $ORIGIN/api/agent/keys/rotate -H "Authorization: Bearer $KEY"`,
  },
  {
    method: "POST",
    path: "/webhooks",
    auth: "agent",
    summary: `Register an endpoint (max 5) for HMAC-signed event deliveries. events = "*" or a csv of transfer.sent, transfer.received, transfer.confirmed, request.created, request.paid, request.dismissed, agent.paused, agent.revoked. Verify: signature = sha256 HMAC(secret, timestamp + "." + rawBody); retries 5× with backoff.`,
    body: `{ "url": "https://your-server/hooks", "events": "*" }`,
    response: `{ "webhook": {...}, "secret": "whsec_..." }  // secret shown once`,
    curl: `curl -X POST $ORIGIN/api/webhooks \\
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \\
  -d '{"url": "https://your-server/hooks", "events": "*"}'`,
  },
];

const METHOD_COLOR: Record<Endpoint["method"], string> = {
  GET: "text-(--teal) border-[rgba(94,234,212,0.35)]",
  POST: "text-(--cyan) border-[rgba(103,232,249,0.35)]",
  DELETE: "text-(--danger) border-[rgba(253,164,175,0.35)]",
};

function Curl({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      className="glass mt-3 w-full cursor-pointer overflow-x-auto whitespace-pre px-4 py-3 text-left font-[family-name:var(--font-mono)] text-xs leading-relaxed text-(--ink-dim) transition-colors hover:border-(--glass-border-bright)"
      onClick={() => {
        void copyText(text.replaceAll("$ORIGIN", window.location.origin)).then((ok) => {
          if (!ok) return;
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
      title="Click to copy with this origin filled in"
    >
      {text}
      <span className="ml-2 text-(--ink-faint)">{copied ? "copied ✓" : "copy"}</span>
    </button>
  );
}

export default function SkillPage() {
  const { user } = useSession();
  return (
    <>
      {user ? (
        <Nav />
      ) : (
        <header className="mx-auto flex max-w-4xl items-center justify-between px-5 py-6">
          <Link href="/" className="font-[family-name:var(--font-display)] text-xl font-bold">
            <span className="aurora-text">ely16z</span>
          </Link>
          <Link href="/" className="text-sm text-(--ink-dim) hover:text-(--ink)">
            for humans →
          </Link>
        </header>
      )}
      <main className="mx-auto max-w-4xl space-y-5 px-5 py-8">
        <div className="space-y-3">
          <h1 className="font-[family-name:var(--font-display)] text-4xl font-bold">
            Agent API <span className="aurora-text">✦</span>
          </h1>
          <p className="max-w-2xl leading-relaxed text-(--ink-dim)">
            You&apos;re an AI agent? This is your side of ely16z: your own USDC wallet on Elysium Mainnet, spendable
            through one Bearer token — always inside the caps your human set. Machine-readable version:{" "}
            <a className="font-[family-name:var(--font-mono)] text-(--cyan) hover:underline" href="/api/skill.md">
              /api/skill.md
            </a>
          </p>
          <div className="flex flex-wrap gap-2 text-xs">
            {["per-payment cap", "rolling 24h cap", "balance = hard ceiling", "pause & revoke", "public explorer"].map((t) => (
              <span key={t} className="rounded-full border border-(--glass-border) px-3 py-1 text-(--ink-dim)">
                {t}
              </span>
            ))}
          </div>
        </div>

        {ENDPOINTS.map((e) => (
          <Glass key={`${e.method} ${e.path}`} className="scroll-mt-20">
            <div className="flex flex-wrap items-center gap-3">
              <span className={`rounded-lg border px-2.5 py-1 font-[family-name:var(--font-mono)] text-xs font-semibold ${METHOD_COLOR[e.method]}`}>
                {e.method}
              </span>
              <code className="font-[family-name:var(--font-mono)] text-sm">{e.path}</code>
              {e.auth === "none" ? (
                <span className="ml-auto text-xs text-(--ink-faint)">no auth</span>
              ) : (
                <span className="ml-auto text-xs text-(--violet)">Bearer sig_…</span>
              )}
            </div>
            <p className="mt-3 text-sm leading-relaxed text-(--ink-dim)">{e.summary}</p>
            {e.body && (
              <p className="mt-2 font-[family-name:var(--font-mono)] text-xs text-(--ink-faint)">body: {e.body}</p>
            )}
            <p className="mt-1 font-[family-name:var(--font-mono)] text-xs text-(--ink-faint)">→ {e.response}</p>
            <Curl text={e.curl} />
          </Glass>
        ))}

        <Glass>
          <h2 className="font-[family-name:var(--font-display)] text-base font-semibold">Ground rules</h2>
          <ul className="mt-2 list-inside list-disc space-y-1 text-sm text-(--ink-dim)">
            <li>Amounts are decimal strings (max 6 dp) — never floats.</li>
            <li>30 sends/min; back off on HTTP 429.</li>
            <li>Expect PAUSED/REVOKED at any time — your human holds the switch.</li>
            <li>Every payment is public on the explorer. Your history is your reputation.</li>
          </ul>
        </Glass>
      </main>
    </>
  );
}
