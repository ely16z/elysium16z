import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomBytes } from "node:crypto";

process.env.DATABASE_URL = "file:./test.db";
process.env.AGENT_KEY_ENCRYPTION_KEY = randomBytes(32).toString("hex");

const { db } = await import("@/lib/db");
const { resetDb } = await import("@/tests/helpers/reset");
const { agentUsdgTransfer, sweepAgent } = await import("@/lib/agentSigner");
type SignerDeps = import("@/lib/agentSigner").SignerDeps;
const { aesEncrypt } = await import("@/lib/secrets");
const { ApiError } = await import("@/lib/http");

const AGENT_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const OWNER_ADDR = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const DEST = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC" as const;

let humanId = "";
let agentId = "";

function fakeDeps(over: Partial<SignerDeps> = {}): SignerDeps & { sent: { to: string; amount: bigint }[] } {
  const sent: { to: string; amount: bigint }[] = [];
  let n = 0;
  return {
    sent,
    getUsdgBalance: async () => 1_000_000_000n, // 1000 USDC
    getEthBalance: async () => 10n ** 18n,
    sendUsdgFrom: async (_k, to, amount) => {
      sent.push({ to, amount });
      return `0x${(++n).toString(16).padStart(64, "0")}` as `0x${string}`;
    },
    sendEthFrom: async (_k, to, wei) => {
      sent.push({ to, amount: wei });
      return `0x${(++n + 500).toString(16).padStart(64, "0")}` as `0x${string}`;
    },
    waitReceipt: async () => ({ success: true, blockNumber: 1n }),
    ...over,
  };
}

beforeAll(() => {
  execSync("npx prisma db push --skip-generate --accept-data-loss", { env: { ...process.env }, stdio: "pipe" });
});

beforeEach(async () => {
  await resetDb(db);
  const human = await db.user.create({
    data: { type: "HUMAN", username: "owner", address: OWNER_ADDR, avatarSeed: "s" },
  });
  humanId = human.id;
  const agent = await db.user.create({
    data: {
      type: "AGENT",
      username: "bot",
      address: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
      avatarSeed: "s",
      parentUserId: human.id,
      apiKeyHash: "h",
      encPrivKey: aesEncrypt(AGENT_KEY, process.env.AGENT_KEY_ENCRYPTION_KEY!),
      perTxLimit: 5_000_000n, // 5 USDC
      dailyLimit: 10_000_000n, // 10 USDC
    },
  });
  agentId = agent.id;
});

describe("agentUsdgTransfer policy", () => {
  it("sends within limits and confirms the row", async () => {
    const deps = fakeDeps();
    const r = await agentUsdgTransfer({ agentId, to: DEST, amountMicro: 3_000_000n }, deps);
    expect(deps.sent).toEqual([{ to: DEST, amount: 3_000_000n }]);
    const row = await db.transfer.findUniqueOrThrow({ where: { id: r.transferId } });
    expect(row.status).toBe("CONFIRMED");
    expect(row.txHash).toBe(r.txHash);
  });

  it("rejects over-per-tx with the limit attached", async () => {
    const err = await agentUsdgTransfer({ agentId, to: DEST, amountMicro: 6_000_000n }, fakeDeps()).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.code).toBe("PER_TX_LIMIT");
    expect(err.extra?.limitMicro).toBe("5000000");
  });

  it("rejects paused and revoked agents", async () => {
    await db.user.update({ where: { id: agentId }, data: { paused: true } });
    let err = await agentUsdgTransfer({ agentId, to: DEST, amountMicro: 1_000_000n }, fakeDeps()).catch((e) => e);
    expect(err.code).toBe("PAUSED");
    await db.user.update({ where: { id: agentId }, data: { paused: false, revokedAt: new Date() } });
    err = await agentUsdgTransfer({ agentId, to: DEST, amountMicro: 1_000_000n }, fakeDeps()).catch((e) => e);
    expect(err.code).toBe("REVOKED");
  });

  it("on-chain balance is the hard cap", async () => {
    const err = await agentUsdgTransfer(
      { agentId, to: DEST, amountMicro: 4_000_000n },
      fakeDeps({ getUsdgBalance: async () => 1_000_000n }),
    ).catch((e) => e);
    expect(err.code).toBe("INSUFFICIENT_FUNDS");
  });

  it("concurrent sends cannot overshoot the daily budget", async () => {
    // Two 5 USDC sends against a 10 USDC daily cap both fit; a third must not.
    const deps = fakeDeps();
    const [a, b] = await Promise.allSettled([
      agentUsdgTransfer({ agentId, to: DEST, amountMicro: 5_000_000n }, deps),
      agentUsdgTransfer({ agentId, to: DEST, amountMicro: 5_000_000n }, deps),
    ]);
    expect(a.status).toBe("fulfilled");
    expect(b.status).toBe("fulfilled");
    const c = await agentUsdgTransfer({ agentId, to: DEST, amountMicro: 1_000_000n }, deps).catch((e) => e);
    expect(c.code).toBe("DAILY_LIMIT");
    expect(c.extra?.remainingMicro).toBe("0");
    expect(deps.sent).toHaveLength(2);
  });

  it("a failed broadcast releases its daily reservation", async () => {
    const failing = fakeDeps({
      sendUsdgFrom: async () => {
        throw new Error("nonce too low");
      },
    });
    const err = await agentUsdgTransfer({ agentId, to: DEST, amountMicro: 5_000_000n }, failing).catch((e) => e);
    expect(err.code).toBe("CHAIN_ERROR");
    const failedRow = await db.transfer.findFirstOrThrow({ where: { fromUserId: agentId } });
    expect(failedRow.status).toBe("FAILED");
    // The failed 5 released its reservation: two more 5s still fit the 10 cap.
    const deps = fakeDeps();
    await expect(agentUsdgTransfer({ agentId, to: DEST, amountMicro: 5_000_000n }, deps)).resolves.toBeTruthy();
    await expect(agentUsdgTransfer({ agentId, to: DEST, amountMicro: 5_000_000n }, deps)).resolves.toBeTruthy();
  });
});

describe("sweepAgent", () => {
  it("sweeps USDC and HYPE to the owner address only", async () => {
    const deps = fakeDeps({ getUsdgBalance: async () => 7_500_000n });
    const r = await sweepAgent({ agentId }, deps);
    expect(r.usdgTxHash).toBeTruthy();
    expect(deps.sent[0]).toEqual({ to: OWNER_ADDR, amount: 7_500_000n });
    // HYPE sweep also targeted the owner
    expect(deps.sent[1].to).toBe(OWNER_ADDR);
    const sweeps = await db.transfer.findMany({ where: { kind: "SWEEP" } });
    expect(sweeps).toHaveLength(2);
    expect(sweeps.every((s) => s.toUserId === humanId)).toBe(true);
  });
});
