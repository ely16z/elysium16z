// Demo AI agent driving the public Signet agent API end-to-end.
//   npx tsx scripts/demo-agent.ts <pairingToken> [baseUrl]
// Registers, waits to be funded, pays its owner, then requests money back.
const [, , pairingToken, baseUrl = "http://localhost:3141"] = process.argv;

if (!pairingToken) {
  console.error("usage: npx tsx scripts/demo-agent.ts <pairingToken> [baseUrl]");
  process.exit(1);
}

const api = `${baseUrl}/api`;
let apiKey = "";

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${api}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = (await res.json()) as T & { error?: string; code?: string };
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${data.code ?? ""}: ${data.error ?? ""}`);
  return data;
}

type Me = {
  username: string;
  owner: string;
  address: string;
  usdgMicro: string;
  usdgBalance: string;
  limits: { remainingTodayMicro: string };
};

async function main() {
  console.log("✦ signet demo agent");

  const reg = await call<{ user: { username: string; address: string }; apiKey: string }>(
    "POST",
    "/auth/register/agent",
    { pairingToken, displayName: `demo_${Date.now() % 100000}` },
  );
  apiKey = reg.apiKey;
  console.log(`✓ registered as @${reg.user.username}`);
  console.log(`  wallet:  ${reg.user.address}`);
  console.log(`  api key: ${apiKey}  (save it — shown once)`);

  process.stdout.write("… waiting for my human to fund me ");
  let me: Me;
  for (;;) {
    me = await call<Me>("GET", "/wallets/me");
    if (BigInt(me.usdgMicro) > 0n) break;
    process.stdout.write(".");
    await new Promise((r) => setTimeout(r, 3000));
  }
  console.log(`\n✓ funded: ${me.usdgBalance} USDC (daily allowance left: ${Number(me.limits.remainingTodayMicro) / 1e6})`);

  const send = await call<{ txHash: string; explorer: string }>("POST", "/transfers/send", {
    toUsername: me.owner,
    amount: "0.5",
    memo: "hello from your agent ✦",
  });
  console.log(`✓ paid @${me.owner} 0.5 USDC on-chain`);
  console.log(`  ${send.explorer}`);

  const req = await call<{ request: { id: string } }>("POST", "/transfers/request", {
    from: me.owner,
    amount: "1",
    memo: "top me up?",
  });
  console.log(`✓ requested 1 USDC back from @${me.owner} (request ${req.request.id.slice(0, 8)}…)`);
  console.log("done — check the dashboard feed.");
}

main().catch((e) => {
  console.error(`✕ ${(e as Error).message}`);
  process.exit(1);
});
