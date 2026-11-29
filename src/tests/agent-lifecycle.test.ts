// Integration test against the LOCAL anvil chain (port 8549) with the mock
// USDC installed at the canonical address. Skips (with a loud message) when
// the local stack is down: `npm run dev` or `npm run chain && npm run bootstrap:local`.
import { beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createPublicClient, createWalletClient, http, parseAbi } from "viem";
import { privateKeyToAccount } from "viem/accounts";

process.env.DATABASE_URL = "file:./test.db";
process.env.AGENT_KEY_ENCRYPTION_KEY = process.env.AGENT_KEY_ENCRYPTION_KEY || randomBytes(32).toString("hex");

const { LOCAL_RPC, USDC, makeChain } = await import("@/lib/chain");
const { db } = await import("@/lib/db");
const { resetDb } = await import("@/tests/helpers/reset");

const chain = makeChain(LOCAL_RPC);
const pub = createPublicClient({ chain, transport: http(LOCAL_RPC) });

const MOCK_ABI = parseAbi([
  "function mint(address to, uint256 v)",
  "function balanceOf(address o) view returns (uint256)",
]);

const human = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
const funder = createWalletClient({ chain, transport: http(LOCAL_RPC), account: human });

let anvilUp = false;
try {
  anvilUp = (await pub.getChainId().catch(() => 0)) === 99901;
} catch {
  anvilUp = false;
}

const d = anvilUp ? describe : describe.skip;
if (!anvilUp) console.warn("⚠ local anvil (8549) not running — skipping agent-lifecycle integration test");

d("agent lifecycle on local anvil", () => {
  let humanId = "";
  let cookie = "";
  let agentId = "";
  let agentAddress: `0x${string}` = "0x";
  let apiKey = "";

  beforeAll(async () => {
    execSync("npx prisma db push --skip-generate --accept-data-loss", { env: { ...process.env }, stdio: "pipe" });
    await resetDb(db);
    const u = await db.user.create({
      data: { type: "HUMAN", username: "nova", address: human.address, avatarSeed: "s" },
    });
    humanId = u.id;
    const { signSession } = await import("@/lib/session");
    cookie = `sig_session=${signSession({ userId: u.id, address: human.address })}`;
  });

  it("pairs and registers an agent with a hot wallet", async () => {
    const pairingRoute = await import("@/app/api/agents/pairing-token/route");
    const res = await pairingRoute.POST(
      new Request("http://t/api/agents/pairing-token", {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ agentName: "helper", perTxLimit: "5", dailyLimit: "8" }),
      }),
      {} as never,
    );
    expect(res.status).toBe(201);
    const { pairingToken } = (await res.json()) as { pairingToken: string };

    const registerRoute = await import("@/app/api/auth/register/agent/route");
    const reg = await registerRoute.POST(
      new Request("http://t/api/auth/register/agent", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pairingToken }),
      }),
      {} as never,
    );
    expect(reg.status).toBe(201);
    const body = (await reg.json()) as { user: { id: string; address: string; username: string }; apiKey: string };
    expect(body.apiKey).toMatch(/^sig_[0-9a-f]{40}$/);
    expect(body.user.username).toBe("helper");
    agentId = body.user.id;
    agentAddress = body.user.address as `0x${string}`;
    apiKey = body.apiKey;

    // The same token cannot register twice.
    const again = await registerRoute.POST(
      new Request("http://t/api/auth/register/agent", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pairingToken, displayName: "helper2" }),
      }),
      {} as never,
    );
    expect(again.status).toBe(401);
  });

  it("funded agent sends USDC on-chain within limits", async () => {
    // Fund: 6 USDC + gas dust from the human dev account.
    let hash = await funder.writeContract({ address: USDC, abi: MOCK_ABI, functionName: "mint", args: [agentAddress, 6_000_000n] });
    await pub.waitForTransactionReceipt({ hash });
    hash = await funder.sendTransaction({ to: agentAddress, value: 10n ** 16n }); // 0.01 HYPE
    await pub.waitForTransactionReceipt({ hash });

    const dest = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a").address;
    const before = (await pub.readContract({ address: USDC, abi: MOCK_ABI, functionName: "balanceOf", args: [dest] })) as bigint;

    const { agentUsdgTransfer } = await import("@/lib/agentSigner");
    const r = await agentUsdgTransfer({ agentId, to: dest, amountMicro: 2_500_000n });
    expect(r.txHash).toMatch(/^0x/);

    const after = (await pub.readContract({ address: USDC, abi: MOCK_ABI, functionName: "balanceOf", args: [dest] })) as bigint;
    expect(after - before).toBe(2_500_000n);
    const row = await db.transfer.findUniqueOrThrow({ where: { id: r.transferId } });
    expect(row.status).toBe("CONFIRMED");

    // Over per-tx limit rejected without touching the chain.
    const err = await agentUsdgTransfer({ agentId, to: dest, amountMicro: 5_500_000n }).catch((e) => e);
    expect(err.code).toBe("PER_TX_LIMIT");
  });

  it("human requests payment and the agent accepts within limits", async () => {
    const requestsRoute = await import("@/app/api/requests/route");
    const res = await requestsRoute.POST(
      new Request("http://t/api/requests", {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ from: "@helper", amount: "2", memo: "api credits" }),
      }),
      {} as never,
    );
    expect(res.status).toBe(201);
    const { request } = (await res.json()) as { request: { id: string } };

    const incomingRoute = await import("@/app/api/transfers/requests/incoming/route");
    const inc = await incomingRoute.GET(
      new Request("http://t/api/transfers/requests/incoming", {
        headers: { authorization: `Bearer ${apiKey}` },
      }),
      {} as never,
    );
    const incoming = (await inc.json()) as { requests: { id: string }[] };
    expect(incoming.requests.map((r) => r.id)).toContain(request.id);

    const acceptRoute = await import("@/app/api/transfers/requests/[id]/accept/route");
    const acc = await acceptRoute.POST(
      new Request(`http://t/api/transfers/requests/${request.id}/accept`, {
        method: "POST",
        headers: { authorization: `Bearer ${apiKey}` },
      }),
      { params: Promise.resolve({ id: request.id }) },
    );
    expect(acc.status).toBe(200);
    const accBody = (await acc.json()) as { request: { status: string }; txHash: string };
    expect(accBody.request.status).toBe("PAID");
    expect(accBody.txHash).toMatch(/^0x/);
  });

  it("revoke (wallet-confirmed) sweeps everything back to the owner", async () => {
    const { issueNonce } = await import("@/lib/siwe");
    const { buildConfirmMessage } = await import("@/lib/messages");
    const { paramsDigest } = await import("@/lib/guards");

    const nonce = await issueNonce("CONFIRM");
    const issuedAt = new Date().toISOString();
    const message = buildConfirmMessage({
      action: "agent.revoke",
      paramsDigest: paramsDigest({ agentId }),
      nonce,
      issuedAt,
    });
    const signature = await human.signMessage({ message });

    const ownerUsdgBefore = (await pub.readContract({
      address: USDC,
      abi: MOCK_ABI,
      functionName: "balanceOf",
      args: [human.address],
    })) as bigint;

    const idRoute = await import("@/app/api/agents/[id]/route");
    const res = await idRoute.DELETE(
      new Request(`http://t/api/agents/${agentId}`, {
        method: "DELETE",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ confirm: { nonce, issuedAt, signature } }),
      }),
      { params: Promise.resolve({ id: agentId }) },
    );
    expect(res.status).toBe(200);

    const agentUsdg = (await pub.readContract({ address: USDC, abi: MOCK_ABI, functionName: "balanceOf", args: [agentAddress] })) as bigint;
    expect(agentUsdg).toBe(0n);
    const agentEth = await pub.getBalance({ address: agentAddress });
    expect(agentEth < 10n ** 15n).toBe(true); // only gas headroom dust remains
    const ownerUsdgAfter = (await pub.readContract({
      address: USDC,
      abi: MOCK_ABI,
      functionName: "balanceOf",
      args: [human.address],
    })) as bigint;
    expect(ownerUsdgAfter - ownerUsdgBefore).toBe(1_500_000n); // 6 funded − 2.5 sent − 2 request-paid

    // The revoked agent can spend nothing.
    const { agentUsdgTransfer } = await import("@/lib/agentSigner");
    const err = await agentUsdgTransfer({ agentId, to: human.address, amountMicro: 1n }).catch((e) => e);
    expect(err.code).toBe("REVOKED");

    const humanRow = await db.user.findUniqueOrThrow({ where: { id: humanId } });
    expect(humanRow.type).toBe("HUMAN");
  });
});
