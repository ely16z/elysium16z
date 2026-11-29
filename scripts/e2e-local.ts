// Black-box end-to-end against the RUNNING local stack (anvil :8549 + web
// :3141). Drives only public HTTP APIs + wallet-equivalent signing in node.
//   npm run dev   (in another terminal)
//   npm run e2e
import { createPublicClient, createWalletClient, http, parseAbi } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { createServer } from "node:http";
import { createHmac } from "node:crypto";

const BASE = process.env.E2E_BASE ?? "http://localhost:3141";
const RPC = "http://127.0.0.1:8549";
const USDC = "0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65" as const;

const chain = {
  id: 99901,
  name: "local",
  nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
  rpcUrls: { default: { http: [RPC] } },
} as const;

const MOCK_ABI = parseAbi([
  "function mint(address to, uint256 v)",
  "function transfer(address to, uint256 v) returns (bool)",
  "function balanceOf(address o) view returns (uint256)",
]);

// Anvil dev keys — sender = the e2e human, receiver = a second human.
const HUMAN_KEY = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a"; // #2
const human = privateKeyToAccount(HUMAN_KEY);
const pub = createPublicClient({ chain, transport: http(RPC) });
const wallet = createWalletClient({ chain, transport: http(RPC), account: human });

let cookie = "";
let agentKey = "";
let passed = 0;

function ok(name: string, cond: unknown, detail = ""): void {
  if (!cond) {
    console.error(`✕ ${name} ${detail}`);
    process.exit(1);
  }
  passed += 1;
  console.log(`✓ ${name}`);
}

async function api<T>(
  method: string,
  path: string,
  body?: unknown,
  auth?: "human" | "agent",
): Promise<{ status: number; data: T }> {
  const res = await fetch(`${BASE}/api${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(auth === "human" ? { cookie } : {}),
      ...(auth === "agent" ? { authorization: `Bearer ${agentKey}` } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const setCookie = res.headers.get("set-cookie");
  if (setCookie?.includes("sig_session=") && !setCookie.includes("Max-Age=0")) {
    cookie = setCookie.split(";")[0];
  }
  return { status: res.status, data: (await res.json().catch(() => ({}))) as T };
}

async function main() {
  const suffix = `${Date.now() % 1_000_000}`;
  const username = `e2e_${suffix}`;

  // ── SIWE login (node plays the wallet) ──────────────────────────────────
  const nonce = await api<{ message: string }>("POST", "/auth/nonce", { address: human.address });
  const signature = await human.signMessage({ message: nonce.data.message });
  const verify = await api<{ user?: { username: string }; needsUsername?: boolean }>("POST", "/auth/verify", {
    address: human.address,
    message: nonce.data.message,
    signature,
    username,
  });
  ok("SIWE login + registration", verify.status === 200 && cookie, JSON.stringify(verify.data));

  const me = await api<{ user: { username: string } }>("GET", "/me", undefined, "human");
  ok("session works on /me", me.data.user?.username?.startsWith("e2e_"));
  // Re-runs reuse the same dev address, so the username from the FIRST run wins.
  const myName = me.data.user.username;

  // ── pair + register an agent ────────────────────────────────────────────
  const tok = await api<{ pairingToken: string }>(
    "POST",
    "/agents/pairing-token",
    { agentName: `e2ebot_${suffix}`, perTxLimit: "1", dailyLimit: "2" },
    "human",
  );
  ok("pairing token issued", tok.status === 201);

  const reg = await api<{ user: { id: string; address: `0x${string}` }; apiKey: string }>(
    "POST",
    "/auth/register/agent",
    { pairingToken: tok.data.pairingToken },
  );
  ok("agent registered", reg.status === 201 && /^sig_/.test(reg.data.apiKey));
  agentKey = reg.data.apiKey;
  const agentAddr = reg.data.user.address;
  const agentId = reg.data.user.id;

  const replay = await api("POST", "/auth/register/agent", { pairingToken: tok.data.pairingToken });
  ok("pairing token is single-use", replay.status === 401);

  // ── human funds the agent (wallet-signed + verified record) ─────────────
  // Ensure the human has USDC on the mock token first (dev chain convenience).
  const mint = await wallet.writeContract({ address: USDC, abi: MOCK_ABI, functionName: "mint", args: [human.address, 10_000_000n] });
  await pub.waitForTransactionReceipt({ hash: mint });

  const fundHash = await wallet.writeContract({ address: USDC, abi: MOCK_ABI, functionName: "transfer", args: [agentAddr, 3_000_000n] });
  await pub.waitForTransactionReceipt({ hash: fundHash });
  const fundRec = await api("POST", "/transfers/record", { txHash: fundHash, to: agentAddr, amount: "3", kind: "FUND" }, "human");
  ok("FUND verified + recorded", fundRec.status === 201, JSON.stringify(fundRec.data));

  const gasHash = await wallet.sendTransaction({ to: agentAddr, value: 300_000_000_000_000n });
  await pub.waitForTransactionReceipt({ hash: gasHash });
  const gasRec = await api(
    "POST",
    "/transfers/record",
    { txHash: gasHash, to: agentAddr, amount: "300000000000000", token: "HYPE", kind: "GAS_FUND" },
    "human",
  );
  ok("GAS_FUND verified + recorded", gasRec.status === 201);

  const lieRec = await api("POST", "/transfers/record", { txHash: fundHash, to: agentAddr, amount: "999", kind: "SEND" }, "human");
  ok("mismatched record rejected (idempotency returns original)", lieRec.status === 200 || lieRec.status === 422);

  // ── webhook (human, wallet-confirmed) + local listener ──────────────────
  const received: { sig: string; ts: string; body: string }[] = [];
  const listener = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString()));
    req.on("end", () => {
      received.push({
        sig: req.headers["x-signet-signature"] as string,
        ts: req.headers["x-signet-timestamp"] as string,
        body,
      });
      res.writeHead(200).end("ok");
    });
  });
  await new Promise<void>((r) => listener.listen(39177, r));

  // Wallet-signed confirmation, computed exactly like the client does.
  const { createHash } = await import("node:crypto");
  const canonical = (v: unknown): string => {
    if (v === null || typeof v !== "object") return JSON.stringify(v);
    if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
  };
  // Wallet-signed confirmation for a sensitive action, exactly as the client
  // builds it: sha256 over canonical JSON of the params, inside the message.
  const signConfirm = async (action: string, actionParams: unknown) => {
    const n = await api<{ nonce: string; issuedAt: string }>("POST", "/auth/nonce", {
      address: human.address,
      purpose: "CONFIRM",
    });
    const message = [
      "signet action confirmation",
      "",
      `Action: ${action}`,
      `Params: ${createHash("sha256").update(canonical(actionParams)).digest("hex")}`,
      `Nonce: ${n.data.nonce}`,
      `Issued: ${n.data.issuedAt}`,
    ].join("\n");
    return { nonce: n.data.nonce, issuedAt: n.data.issuedAt, signature: await human.signMessage({ message }) };
  };

  // Each run leaves a webhook behind otherwise, and 5 per user is the cap.
  const existing = await api<{ webhooks: { id: string }[] }>("GET", "/webhooks", undefined, "human");
  for (const old of existing.data.webhooks ?? []) {
    await api("DELETE", `/webhooks/${old.id}`, { confirm: await signConfirm("webhooks.delete", { webhookId: old.id }) }, "human");
  }

  const params = { url: "http://localhost:39177/hook", events: "*" };
  const hook = await api<{ webhook: { id: string }; secret: string }>(
    "POST",
    "/webhooks",
    { ...params, confirm: await signConfirm("webhooks.create", params) },
    "human",
  );
  ok("webhook created (wallet-confirmed)", hook.status === 201 && hook.data.secret?.startsWith("whsec_"));

  // ── agent spends inside policy ──────────────────────────────────────────
  const send1 = await api<{ txHash: string }>("POST", "/transfers/send", { toUsername: myName, amount: "0.8", memo: "e2e pay" }, "agent");
  ok("agent send within limits lands on-chain", send1.status === 201 && /^0x/.test(send1.data.txHash));

  const overTx = await api<{ code: string }>("POST", "/transfers/send", { toUsername: myName, amount: "1.5" }, "agent");
  ok("over per-tx rejected", overTx.status === 403 && overTx.data.code === "PER_TX_LIMIT");

  const send2 = await api("POST", "/transfers/send", { toUsername: myName, amount: "1" }, "agent");
  ok("second send fits daily cap", send2.status === 201);

  const overDaily = await api<{ code: string }>("POST", "/transfers/send", { toUsername: myName, amount: "0.5" }, "agent");
  ok("daily cap exhausted → DAILY_LIMIT", overDaily.status === 403 && overDaily.data.code === "DAILY_LIMIT");

  // pause blocks
  const pause = await api("PATCH", `/agents/${agentId}`, { paused: true }, "human");
  ok("pause applied", pause.status === 200);
  const paused = await api<{ code: string }>("POST", "/transfers/send", { toUsername: myName, amount: "0.1" }, "agent");
  ok("paused agent rejected", paused.status === 403 && paused.data.code === "PAUSED");
  await api("PATCH", `/agents/${agentId}`, { paused: false }, "human");

  // ── requests: human asks, agent accepts (hits daily cap → dismiss path) ─
  const reqRes = await api<{ request: { id: string } }>("POST", "/requests", { from: `e2ebot_${suffix}`, amount: "0.5", memo: "refund" }, "human");
  ok("payment request created", reqRes.status === 201);
  const incoming = await api<{ requests: { id: string }[] }>("GET", "/transfers/requests/incoming", undefined, "agent");
  ok("agent sees incoming request", incoming.data.requests.some((r) => r.id === reqRes.data.request.id));
  const accept = await api<{ code?: string }>("POST", `/transfers/requests/${reqRes.data.request.id}/accept`, undefined, "agent");
  ok("accept hits exhausted daily cap", accept.status === 403 && accept.data.code === "DAILY_LIMIT");
  const dismiss = await api("POST", `/transfers/requests/${reqRes.data.request.id}/dismiss`, undefined, "agent");
  ok("agent dismisses instead", dismiss.status === 200);

  // ── webhook delivery arrived with a valid HMAC ──────────────────────────
  await new Promise((r) => setTimeout(r, 1500));
  ok("webhook deliveries received", received.length > 0, `got ${received.length}`);
  // Earlier e2e runs may have left webhooks on this URL with other secrets —
  // at least one delivery must verify against THIS run's secret.
  const verified = received.some(
    (d) => d.sig === `sha256=${createHmac("sha256", hook.data.secret).update(`${d.ts}.${d.body}`).digest("hex")}`,
  );
  ok("webhook HMAC verifies", verified, `checked ${received.length} deliveries`);
  listener.close();

  // ── friends quickflow (uses the existing nova user if present) ─────────
  const search = await api<{ users: { username: string }[] }>("GET", `/users/search?q=e2e_`, undefined, "human");
  ok("user search finds self", search.data.users.some((u) => u.username === myName));

  // ── revoke sweeps everything home ───────────────────────────────────────
  const balBefore = (await pub.readContract({ address: USDC, abi: MOCK_ABI, functionName: "balanceOf", args: [human.address] })) as bigint;
  const revoke = await api("DELETE", `/agents/${agentId}`, { confirm: await signConfirm("agent.revoke", { agentId }) }, "human");
  ok("revoke (wallet-confirmed) succeeds", revoke.status === 200);

  const agentUsdg = (await pub.readContract({ address: USDC, abi: MOCK_ABI, functionName: "balanceOf", args: [agentAddr] })) as bigint;
  ok("agent USDC fully swept", agentUsdg === 0n);
  const balAfter = (await pub.readContract({ address: USDC, abi: MOCK_ABI, functionName: "balanceOf", args: [human.address] })) as bigint;
  ok("owner received the sweep", balAfter > balBefore, `${balBefore} → ${balAfter}`);

  const dead = await api("GET", "/wallets/me", undefined, "agent");
  ok("revoked key is dead", dead.status === 401);

  await api("DELETE", `/webhooks/${hook.data.webhook.id}`, { confirm: await signConfirm("webhooks.delete", { webhookId: hook.data.webhook.id }) }, "human");

  console.log(`\n★ e2e complete — ${passed} checks passed`);
}

main().catch((e) => {
  console.error("✕ e2e crashed:", e);
  process.exit(1);
});
