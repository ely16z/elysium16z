import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

process.env.DATABASE_URL = "file:./test.db";

const { db } = await import("@/lib/db");
const { resetDb } = await import("@/tests/helpers/reset");
const { SIGNET_TOKEN } = await import("@/lib/chain");
const { ingestTokenLog } = await import("@/lib/seals/ingest");
const { backfillTokenLogs, scanTokenTransfers, syncTokenSeals } = await import("@/lib/seals/tokenLogs");
type LogClient = import("@/lib/seals/tokenLogs").LogClient;
type ChainReader = import("@/lib/seals/ingest").ChainReader;

const A = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" as const;
const B = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" as const;
const DEPLOY = BigInt(SIGNET_TOKEN.deployBlock);
const hx = (n: number) => `0x${createHash("sha256").update(`token-${n}`).digest("hex")}` as `0x${string}`;

type FakeLog = { block: bigint; logIndex: number; hash: `0x${string}` };

function fakeClient(logs: FakeLog[], opts: { maxSpan?: bigint; fail?: boolean } = {}): LogClient & { calls: [bigint, bigint][] } {
  const calls: [bigint, bigint][] = [];
  return {
    calls,
    async getLogs({ fromBlock, toBlock }) {
      calls.push([fromBlock, toBlock]);
      if (opts.fail) throw new Error("node down");
      if (opts.maxSpan !== undefined && toBlock - fromBlock + 1n > opts.maxSpan) throw new Error("block range too large");
      return logs
        .filter((l) => l.block >= fromBlock && l.block <= toBlock)
        .map((l) => ({ blockNumber: l.block, logIndex: l.logIndex, transactionHash: l.hash, args: { from: A, to: B, value: 10n ** 18n } }));
    },
    async getBlockNumber() {
      return DEPLOY + 10_000n;
    },
  };
}

const reader: ChainReader = {
  getReceipt: async () => null,
  getBlockTime: async (b) => new Date(Date.UTC(2026, 6, 1) + Number(b % 86_400n) * 1000),
};

const chainOrder = async () =>
  (await db.seal.findMany({ where: { kind: "TOKEN" }, orderBy: [{ blockNumber: "asc" }, { logIndex: "asc" }] })).map((s) => [
    s.blockNumber,
    s.logIndex,
    s.ordinal,
    s.ordinalRaced,
  ]);

describe("scanTokenTransfers", () => {
  it("asks for the whole range at once and returns ascending (block, logIndex)", async () => {
    const c = fakeClient([
      { block: 4_500n, logIndex: 2, hash: hx(1) },
      { block: 4_500n, logIndex: 1, hash: hx(2) },
      { block: 1_200n, logIndex: 0, hash: hx(3) },
    ]);
    const out = await scanTokenTransfers({ fromBlock: 1_000n, toBlock: 5_000n, client: c });
    expect(c.calls).toEqual([[1_000n, 5_000n]]);
    expect(out.map((l) => [l.blockNumber, l.logIndex])).toEqual([
      [1_200n, 0],
      [4_500n, 1],
      [4_500n, 2],
    ]);
    expect(out[0].from).toBe(A);
    expect(out[0].value).toBe(10n ** 18n);
  });

  it("halves a range the node refuses and still covers every block exactly once", async () => {
    const logs = [1_000n, 2_999n, 3_000n, 7_777n, 9_000n].map((block, i) => ({ block, logIndex: 0, hash: hx(10 + i) }));
    const c = fakeClient(logs, { maxSpan: 2_000n });
    const out = await scanTokenTransfers({ fromBlock: 1_000n, toBlock: 9_000n, client: c });
    expect(out.map((l) => l.blockNumber)).toEqual(logs.map((l) => l.block));
    const served = c.calls.filter(([f, t]) => t - f + 1n <= 2_000n);
    expect(served[0][0]).toBe(1_000n);
    expect(served.at(-1)![1]).toBe(9_000n);
    for (let i = 1; i < served.length; i++) expect(served[i][0]).toBe(served[i - 1][1] + 1n);
  });

  it("gives up after a few halvings when the node itself is failing", async () => {
    const c = fakeClient([], { fail: true });
    await expect(scanTokenTransfers({ fromBlock: 1n, toBlock: 10_000n, client: c })).rejects.toThrow("node down");
    expect(c.calls.length).toBeLessThanOrEqual(6);
  });

  it("returns nothing for an inverted range without calling the node", async () => {
    const c = fakeClient([]);
    expect(await scanTokenTransfers({ fromBlock: 10n, toBlock: 5n, client: c })).toEqual([]);
    expect(c.calls).toEqual([]);
  });
});

describe("syncTokenSeals", () => {
  beforeAll(() => {
    execSync("npx prisma db push --skip-generate --accept-data-loss", { env: { ...process.env }, stdio: "pipe" });
  });
  beforeEach(async () => {
    await resetDb(db);
  });

  it("starts at the deployment block and seals in chain order", async () => {
    const c = fakeClient([
      { block: DEPLOY + 5n, logIndex: 1, hash: hx(21) },
      { block: DEPLOY, logIndex: 38, hash: hx(20) },
      { block: DEPLOY + 5n, logIndex: 0, hash: hx(22) },
    ]);
    const r = await syncTokenSeals({ client: c, reader });
    expect(c.calls[0][0]).toBe(DEPLOY);
    expect(r).toMatchObject({ created: 3, existing: 0, fromBlock: DEPLOY, done: true });
    expect(await chainOrder()).toEqual([
      [DEPLOY, 38, 1, false],
      [DEPLOY + 5n, 0, 2, false],
      [DEPLOY + 5n, 1, 3, false],
    ]);
  });

  it("resumes after the latest token seal, one bounded pass at a time", async () => {
    const logs: FakeLog[] = [0, 10, 20, 30, 40].map((d, i) => ({ block: DEPLOY + BigInt(d), logIndex: 0, hash: hx(30 + i) }));
    logs.push({ block: DEPLOY + 20n, logIndex: 1, hash: hx(39) }); // a pass can stop mid-block
    const c = fakeClient(logs);
    expect(await syncTokenSeals({ client: c, reader, maxLogs: 3 })).toMatchObject({ created: 3, done: false });
    expect(await syncTokenSeals({ client: c, reader, maxLogs: 3 })).toMatchObject({ created: 3, done: true, fromBlock: DEPLOY + 20n });
    expect(await syncTokenSeals({ client: c, reader, maxLogs: 3 })).toMatchObject({ created: 0, done: true });
    const seals = await chainOrder();
    expect(seals.map((s) => [s[0], s[1]])).toEqual([
      [DEPLOY, 0],
      [DEPLOY + 10n, 0],
      [DEPLOY + 20n, 0],
      [DEPLOY + 20n, 1],
      [DEPLOY + 30n, 0],
      [DEPLOY + 40n, 0],
    ]);
    expect(seals.map((s) => [s[2], s[3]])).toEqual(seals.map((_, i) => [i + 1, false]));
  });

  it("is not moved by payment seals", async () => {
    await db.seal.create({
      data: {
        kind: "PAYMENT", txHash: hx(49), blockNumber: DEPLOY + 9_000n, blockTime: new Date(), fromAddress: A, toAddress: B,
        amount: "1", tokenSymbol: "USDC", ordinal: 1, score: 0, tier: "COMMON", traits: "[]",
      },
    });
    const c = fakeClient([{ block: DEPLOY + 1n, logIndex: 0, hash: hx(40) }]);
    expect((await syncTokenSeals({ client: c, reader })).created).toBe(1);
    expect(c.calls[0][0]).toBe(DEPLOY);
  });
});

describe("backfillTokenLogs", () => {
  beforeEach(async () => {
    await resetDb(db);
  });

  it("reaches history older than the latest seal and appends it under the race rule", async () => {
    const logs = [0n, 1n, 2n].map((d, i) => ({ block: DEPLOY + d, logIndex: 0, hash: hx(50 + i) }));
    const c = fakeClient(logs);
    await ingestTokenLog({ txHash: hx(52), logIndex: 0, blockNumber: DEPLOY + 2n, from: A, to: B, value: 1n }, reader);
    expect((await syncTokenSeals({ client: c, reader })).created).toBe(0); // a sync only looks forward
    expect(await backfillTokenLogs({ client: c, reader })).toEqual({ created: 2, existing: 1 });
    expect(await chainOrder()).toEqual([
      [DEPLOY, 0, 2, true],
      [DEPLOY + 1n, 0, 3, true],
      [DEPLOY + 2n, 0, 1, false],
    ]);
  });
});
