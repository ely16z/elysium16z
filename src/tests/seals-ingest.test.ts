import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

process.env.DATABASE_URL = "file:./test.db";
// Enable both flags so the SWAP describe block below exercises the ingest
// path that guards on `autopilot` (Global Constraints in the plan).
process.env.NEXT_PUBLIC_FEATURES = "seals,autopilot";

const { db } = await import("@/lib/db");
const { resetDb } = await import("@/tests/helpers/reset");
const { USDC, SIGNET_TOKEN } = await import("@/lib/chain");
const { ingestTransfer, ingestTokenLog, ingestTokenLogs, backfillTransfers, resolveSwap } = await import("@/lib/seals/ingest");
const { scoreSeal } = await import("@/lib/seals/rarity");
type ChainReader = import("@/lib/seals/ingest").ChainReader;
type ReceiptInfo = import("@/lib/seals/ingest").ReceiptInfo;
type TradeableAsset = import("@/lib/chain").TradeableAsset;
type DecodedTransfer = import("@/lib/seals/ingest").DecodedTransfer;

const HUMAN = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const AGENT = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const OTHER = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const POOL = "0x1000000000000000000000000000000000000001";

// Deterministic, unique, random-looking hashes. Hash-derived traits are random by
// design, so assertions below compare the NON-hash traits where exactness matters.
const hx = (n: number) => `0x${createHash("sha256").update(`seal-${n}`).digest("hex")}` as `0x${string}`;
const nonHash = (traits: string) => (JSON.parse(traits) as { key: string }[]).map((t) => t.key).filter((k) => !k.startsWith("hash."));

/** A reader backed by explicit receipts and block timestamps. */
function fakeReader(receipts: Record<string, ReceiptInfo>, times: Record<string, string> = {}): ChainReader {
  return {
    getReceipt: async (h) => receipts[h] ?? null,
    getBlockTime: async (b) => new Date(times[b.toString()] ?? "2026-03-04T12:34:56Z"),
  };
}

function usdgReceipt(block: number, logIndex: number, from: string, to: string, value: bigint): ReceiptInfo {
  return { success: true, blockNumber: BigInt(block), transfers: [{ token: USDC, logIndex, from: from as `0x${string}`, to: to as `0x${string}`, value }] };
}

let humanId = "";
let agentId = "";

beforeAll(() => {
  execSync("npx prisma db push --skip-generate --accept-data-loss", { env: { ...process.env }, stdio: "pipe" });
});

beforeEach(async () => {
  await resetDb(db);
  humanId = (await db.user.create({ data: { type: "HUMAN", username: "nova", address: HUMAN, avatarSeed: "a" } })).id;
  agentId = (
    await db.user.create({
      data: { type: "AGENT", username: "bot", address: AGENT, avatarSeed: "b", parentUserId: humanId, apiKeyHash: "h" },
    })
  ).id;
});

async function confirmedTransfer(p: {
  kind: string;
  fromUserId: string | null;
  toUserId: string | null;
  from: string;
  to: string;
  micro: bigint;
  hash: `0x${string}`;
  block: number;
  token?: string;
  confirmedAt?: string;
}) {
  return db.transfer.create({
    data: {
      kind: p.kind,
      fromUserId: p.fromUserId,
      toUserId: p.toUserId,
      fromAddress: p.from,
      toAddress: p.to,
      amountMicro: p.micro,
      token: p.token ?? "USDC",
      status: "CONFIRMED",
      txHash: p.hash,
      blockNumber: BigInt(p.block),
      confirmedAt: new Date(p.confirmedAt ?? "2026-03-04T12:34:56Z"),
    },
  });
}

describe("ingestTransfer", () => {
  it("creates one seal, is idempotent, and links the transfer", async () => {
    const t = await confirmedTransfer({ kind: "SEND", fromUserId: humanId, toUserId: null, from: HUMAN, to: OTHER, micro: 1_500_000n, hash: hx(1), block: 100 });
    const reader = fakeReader({ [hx(1)]: usdgReceipt(100, 3, HUMAN, OTHER, 1_500_000n) });

    const first = await ingestTransfer(t.id, reader);
    expect(first.seal?.txHash).toBe(hx(1));
    expect(first.seal?.logIndex).toBe(3);
    expect(first.seal?.kind).toBe("PAYMENT");
    expect(first.seal?.transferId).toBe(t.id);
    expect(first.seal?.ordinal).toBe(1);
    expect("created" in first && first.created).toBe(true);

    const again = await ingestTransfer(t.id, reader);
    expect("created" in again && again.created).toBe(false);
    expect(await db.seal.count()).toBe(1);
  });

  it("skips non-USDC, unconfirmed, and unmatched rows without throwing", async () => {
    const eth = await confirmedTransfer({ kind: "GAS_FUND", fromUserId: humanId, toUserId: agentId, from: HUMAN, to: AGENT, micro: 1n, hash: hx(2), block: 101, token: "HYPE" });
    expect((await ingestTransfer(eth.id)).seal).toBeNull();

    const pending = await db.transfer.create({
      data: { kind: "SEND", fromAddress: AGENT, toAddress: OTHER, amountMicro: 1n, token: "USDC", status: "PENDING" },
    });
    expect((await ingestTransfer(pending.id)).seal).toBeNull();

    const mismatch = await confirmedTransfer({ kind: "SEND", fromUserId: humanId, toUserId: null, from: HUMAN, to: OTHER, micro: 999n, hash: hx(3), block: 102 });
    const reader = fakeReader({ [hx(3)]: usdgReceipt(102, 0, HUMAN, OTHER, 1n) });
    const r = await ingestTransfer(mismatch.id, reader);
    expect(r.seal).toBeNull();
    expect("skipped" in r && r.skipped).toMatch(/no USDC Transfer log/);
  });

  it("matches a TOPUP on recipient + amount, since its USDC comes from the pool", async () => {
    const t = await confirmedTransfer({ kind: "TOPUP", fromUserId: humanId, toUserId: humanId, from: HUMAN, to: HUMAN, micro: 4_000_000n, hash: hx(4), block: 103 });
    const reader = fakeReader({ [hx(4)]: usdgReceipt(103, 7, POOL, HUMAN, 4_000_000n) });
    const r = await ingestTransfer(t.id, reader);
    expect(r.seal?.fromAddress).toBe(POOL);
    expect(r.seal?.logIndex).toBe(7);
  });

  it("scores first.agent and velocity from block timestamps", async () => {
    await confirmedTransfer({ kind: "FUND", fromUserId: humanId, toUserId: agentId, from: HUMAN, to: AGENT, micro: 5_000_000n, hash: hx(5), block: 200 });
    const send = await confirmedTransfer({ kind: "SEND", fromUserId: agentId, toUserId: humanId, from: AGENT, to: HUMAN, micro: 1_000_000n, hash: hx(6), block: 201 });
    const reader = fakeReader(
      { [hx(6)]: usdgReceipt(201, 0, AGENT, HUMAN, 1_000_000n) },
      { "200": "2026-03-04T12:00:00Z", "201": "2026-03-04T12:00:07Z" },
    );
    const r = await ingestTransfer(send.id, reader);
    const keys = JSON.parse(r.seal!.traits).map((t: { key: string }) => t.key);
    expect(keys).toContain("first.agent");
    expect(keys).toContain("velocity.instant");
    expect(keys).toContain("amount.round");
  });

  it("first.user fires only for the human's first SEND", async () => {
    const a = await confirmedTransfer({ kind: "SEND", fromUserId: humanId, toUserId: null, from: HUMAN, to: OTHER, micro: 1n, hash: hx(7), block: 300 });
    const b = await confirmedTransfer({ kind: "SEND", fromUserId: humanId, toUserId: null, from: HUMAN, to: OTHER, micro: 2n, hash: hx(8), block: 301 });
    const reader = fakeReader({ [hx(7)]: usdgReceipt(300, 0, HUMAN, OTHER, 1n), [hx(8)]: usdgReceipt(301, 0, HUMAN, OTHER, 2n) });
    const ra = await ingestTransfer(a.id, reader);
    const rb = await ingestTransfer(b.id, reader);
    expect(JSON.parse(ra.seal!.traits).map((t: { key: string }) => t.key)).toContain("first.user");
    expect(JSON.parse(rb.seal!.traits).map((t: { key: string }) => t.key)).not.toContain("first.user");
  });
});

describe("ordinals", () => {
  it("backfill assigns chain-order ordinals regardless of insertion order", async () => {
    // Inserted newest-first on purpose.
    const c = await confirmedTransfer({ kind: "SEND", fromUserId: humanId, toUserId: null, from: HUMAN, to: OTHER, micro: 3n, hash: hx(13), block: 30 });
    const a = await confirmedTransfer({ kind: "SEND", fromUserId: humanId, toUserId: null, from: HUMAN, to: OTHER, micro: 1n, hash: hx(11), block: 10 });
    const b = await confirmedTransfer({ kind: "SEND", fromUserId: humanId, toUserId: null, from: HUMAN, to: OTHER, micro: 2n, hash: hx(12), block: 20 });
    const reader = fakeReader({
      [hx(11)]: usdgReceipt(10, 0, HUMAN, OTHER, 1n),
      [hx(12)]: usdgReceipt(20, 0, HUMAN, OTHER, 2n),
      [hx(13)]: usdgReceipt(30, 0, HUMAN, OTHER, 3n),
    });
    const r = await backfillTransfers(reader);
    expect(r.created).toBe(3);
    const ord = async (id: string) => (await db.seal.findUniqueOrThrow({ where: { transferId: id } })).ordinal;
    expect([await ord(a.id), await ord(b.id), await ord(c.id)]).toEqual([1, 2, 3]);
    expect((await db.seal.findMany()).every((s) => !s.ordinalRaced)).toBe(true);
  });

  it("race rule: an earlier-chain seal arriving late appends and is flagged, never renumbers", async () => {
    const later = await confirmedTransfer({ kind: "SEND", fromUserId: humanId, toUserId: null, from: HUMAN, to: OTHER, micro: 1n, hash: hx(21), block: 500 });
    const earlier = await confirmedTransfer({ kind: "SEND", fromUserId: humanId, toUserId: null, from: HUMAN, to: OTHER, micro: 2n, hash: hx(22), block: 499 });
    const reader = fakeReader({ [hx(21)]: usdgReceipt(500, 0, HUMAN, OTHER, 1n), [hx(22)]: usdgReceipt(499, 0, HUMAN, OTHER, 2n) });

    const first = await ingestTransfer(later.id, reader);
    const second = await ingestTransfer(earlier.id, reader);
    expect(first.seal?.ordinal).toBe(1);
    expect(first.seal?.ordinalRaced).toBe(false);
    expect(second.seal?.ordinal).toBe(2);
    expect(second.seal?.ordinalRaced).toBe(true);
    // The public seal was not touched.
    expect((await db.seal.findUniqueOrThrow({ where: { id: first.seal!.id } })).ordinal).toBe(1);
  });

  it("PAYMENT and TOKEN ordinals are independent sequences", async () => {
    const t = await confirmedTransfer({ kind: "SEND", fromUserId: humanId, toUserId: null, from: HUMAN, to: OTHER, micro: 1n, hash: hx(31), block: 700 });
    const reader = fakeReader({ [hx(31)]: usdgReceipt(700, 0, HUMAN, OTHER, 1n) });
    await ingestTransfer(t.id, reader);
    const tok = await ingestTokenLog({ txHash: hx(32), logIndex: 0, blockNumber: 701n, from: OTHER as `0x${string}`, to: HUMAN as `0x${string}`, value: 10n ** 18n }, reader);
    expect(tok.seal?.kind).toBe("TOKEN");
    expect(tok.seal?.ordinal).toBe(1);
    expect(tok.seal?.tokenSymbol).toBe(SIGNET_TOKEN.symbol);
    expect(nonHash(tok.seal!.traits)).toEqual(["ordinal.genesis", "amount.round"]);
  });

  it("stored score equals an independent recomputation", async () => {
    const t = await confirmedTransfer({ kind: "SEND", fromUserId: humanId, toUserId: null, from: HUMAN, to: OTHER, micro: 100_000_000n, hash: hx(41), block: 800 });
    const reader = fakeReader({ [hx(41)]: usdgReceipt(800, 2, HUMAN, OTHER, 100_000_000n) }, { "800": "2026-05-05T09:00:00Z" });
    const r = await ingestTransfer(t.id, reader);
    const s = r.seal!;
    const again = scoreSeal({ kind: "PAYMENT", txHash: s.txHash, amount: BigInt(s.amount), decimals: 6, ordinal: s.ordinal, blockTime: s.blockTime, isFirstUserSend: true });
    expect(again.score).toBe(s.score);
    expect(again.tier).toBe(s.tier);
    expect(again.traits).toEqual(JSON.parse(s.traits));
  });
});

describe("ingestTokenLog", () => {
  it("is idempotent on (txHash, logIndex)", async () => {
    const log = { txHash: hx(51), logIndex: 4, blockNumber: 900n, from: OTHER as `0x${string}`, to: HUMAN as `0x${string}`, value: 5n * 10n ** 18n };
    const a = await ingestTokenLog(log, fakeReader({}));
    const b = await ingestTokenLog(log, fakeReader({}));
    expect("created" in a && a.created).toBe(true);
    expect("created" in b && b.created).toBe(false);
    expect(await db.seal.count()).toBe(1);
  });
});

describe("ingestTokenLogs", () => {
  // Blocks of three logs each, one transaction per log.
  const tokenLogs = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      txHash: hx(1_000 + i),
      logIndex: i % 3,
      blockNumber: 10_000n + BigInt(Math.floor(i / 3)),
      from: OTHER as `0x${string}`,
      to: HUMAN as `0x${string}`,
      value: BigInt(i + 1) * 10n ** 17n,
    }));
  const timed: ChainReader = { getReceipt: async () => null, getBlockTime: async (b) => new Date(Date.UTC(2026, 2, 4) + Number(b) * 997) };
  const snapshot = async () =>
    (await db.seal.findMany({ orderBy: [{ blockNumber: "asc" }, { logIndex: "asc" }] })).map((s) => [
      s.txHash, s.logIndex, s.ordinal, s.ordinalRaced, s.score, s.tier, s.traits, s.blockTime.toISOString(),
    ]);

  it("matches ingestTokenLog one by one, across chunk boundaries and in any input order", async () => {
    const logs = tokenLogs(300);
    expect(await ingestTokenLogs([...logs].reverse(), timed)).toEqual({ created: 300, existing: 0 });
    const bulk = await snapshot();
    await db.seal.deleteMany();
    for (const l of logs) await ingestTokenLog(l, timed);
    expect(bulk).toEqual(await snapshot());
  });

  it("is idempotent", async () => {
    const logs = tokenLogs(20);
    await ingestTokenLogs(logs, timed);
    expect(await ingestTokenLogs(logs, timed)).toEqual({ created: 0, existing: 20 });
    expect(await db.seal.count()).toBe(20);
  });

  it("absorbs a concurrent in-order writer without disturbing ordinals", async () => {
    const logs = tokenLogs(12);
    let raced = false;
    const racing: ChainReader = {
      ...timed,
      getBlockTime: async (b) => {
        if (!raced) {
          raced = true;
          await ingestTokenLog(logs[0], timed);
        }
        return timed.getBlockTime(b);
      },
    };
    expect(await ingestTokenLogs(logs, racing)).toEqual({ created: 11, existing: 1 });
    expect((await snapshot()).map((s) => [s[2], s[3]])).toEqual(logs.map((_, i) => [i + 1, false]));
  });

  it("hands logs older than an existing seal to the race rule", async () => {
    const logs = tokenLogs(4);
    await ingestTokenLog(logs[2], timed);
    expect(await ingestTokenLogs(logs, timed)).toEqual({ created: 3, existing: 1 });
    expect((await snapshot()).map((s) => [s[2], s[3]])).toEqual([[2, true], [3, true], [1, false], [4, false]]);
  });
});

// -----------------------------------------------------------------------------
// SWAP kind (Autopilot — spec §7). Uses an injected `tradeable` list so tests
// do not need TRADEABLE populated in the shipped whitelist.
// -----------------------------------------------------------------------------

const AAPL_ADDR = "0x00000000000000000000000000000000000000A1" as const;
const GOOG_ADDR = "0x00000000000000000000000000000000000000A2" as const;
const ROUTER = "0x2000000000000000000000000000000000000001" as const;

const MOCK_TRADEABLE: readonly TradeableAsset[] = [
  { ticker: "AAPL", address: AAPL_ADDR, decimals: 18, feeTiers: [3000] },
  { ticker: "GOOG", address: GOOG_ADDR, decimals: 18, feeTiers: [3000] },
];

function swapReceipt(p: {
  block: number;
  input: { token: string; logIndex: number; from: string; to: string; value: bigint };
  output: { token: string; logIndex: number; from: string; to: string; value: bigint };
}): ReceiptInfo {
  const asLog = (l: typeof p.input): DecodedTransfer => ({
    token: l.token as `0x${string}`,
    logIndex: l.logIndex,
    from: l.from as `0x${string}`,
    to: l.to as `0x${string}`,
    value: l.value,
  });
  return { success: true, blockNumber: BigInt(p.block), transfers: [asLog(p.input), asLog(p.output)] };
}

async function swapTransfer(p: {
  from: string;
  inputTicker: string;
  outputTicker: string;
  amountMicro: bigint;
  outputAmountMicro: bigint;
  quoteAmountOut: bigint;
  hash: `0x${string}`;
  block: number;
  createdAt?: string;
  confirmedAt?: string;
}) {
  return db.transfer.create({
    data: {
      kind: "SWAP",
      fromUserId: agentId,
      toUserId: null,
      fromAddress: p.from,
      toAddress: ROUTER,
      amountMicro: p.amountMicro,
      token: p.inputTicker,
      status: "CONFIRMED",
      txHash: p.hash,
      blockNumber: BigInt(p.block),
      outputToken: p.outputTicker,
      outputAmountMicro: p.outputAmountMicro,
      quoteAmountOut: p.quoteAmountOut,
      feeTierBps: 3000,
      createdAt: new Date(p.createdAt ?? "2026-03-04T12:00:00Z"),
      confirmedAt: new Date(p.confirmedAt ?? "2026-03-04T12:34:56Z"),
    },
  });
}

describe("ingest SWAP", () => {
  it("mints a SWAP seal keyed to the received leg, and is idempotent", async () => {
    const half = 5n * 10n ** 17n; // 0.5 AAPL
    const t = await swapTransfer({
      from: AGENT,
      inputTicker: "USDC",
      outputTicker: "AAPL",
      amountMicro: 1_000_000n,
      outputAmountMicro: half,
      quoteAmountOut: half,
      hash: hx(100),
      block: 1000,
    });
    const reader = fakeReader({
      [hx(100)]: swapReceipt({
        block: 1000,
        input: { token: USDC, logIndex: 0, from: AGENT, to: ROUTER, value: 1_000_000n },
        output: { token: AAPL_ADDR, logIndex: 1, from: ROUTER, to: AGENT, value: half },
      }),
    });

    const r = await ingestTransfer(t.id, reader, MOCK_TRADEABLE);
    expect(r.seal?.kind).toBe("SWAP");
    expect(r.seal?.tokenSymbol).toBe("AAPL");
    expect(r.seal?.fromAddress).toBe(AGENT);
    expect(r.seal?.toAddress.toLowerCase()).toBe(AAPL_ADDR.toLowerCase());
    expect(r.seal?.amount).toBe(half.toString());
    expect(r.seal?.logIndex).toBe(1);
    expect(r.seal?.ordinal).toBe(1);
    expect(r.seal?.transferId).toBe(t.id);
    // Exact fill against the quote → slippage.tight fires.
    const keys = JSON.parse(r.seal!.traits).map((x: { key: string }) => x.key);
    expect(keys).toContain("slippage.tight");

    const again = await ingestTransfer(t.id, reader, MOCK_TRADEABLE);
    expect("created" in again && again.created).toBe(false);
    expect(await db.seal.count({ where: { kind: "SWAP" } })).toBe(1);
  });

  it("first.trade fires only on the agent's first swap", async () => {
    const buy = (block: number, hash: `0x${string}`) =>
      swapTransfer({
        from: AGENT,
        inputTicker: "USDC",
        outputTicker: "AAPL",
        amountMicro: 1_000_000n,
        outputAmountMicro: 5n * 10n ** 17n,
        quoteAmountOut: 5n * 10n ** 17n,
        hash,
        block,
      });
    const t1 = await buy(1001, hx(101));
    const t2 = await buy(1002, hx(102));
    const swap = (block: number) => ({
      block,
      input: { token: USDC, logIndex: 0, from: AGENT, to: ROUTER, value: 1_000_000n },
      output: { token: AAPL_ADDR, logIndex: 1, from: ROUTER, to: AGENT, value: 5n * 10n ** 17n },
    });
    const reader = fakeReader({
      [hx(101)]: swapReceipt(swap(1001)),
      [hx(102)]: swapReceipt(swap(1002)),
    });

    const r1 = await ingestTransfer(t1.id, reader, MOCK_TRADEABLE);
    const r2 = await ingestTransfer(t2.id, reader, MOCK_TRADEABLE);
    const keys = (t: string) => JSON.parse(t).map((x: { key: string }) => x.key);
    expect(keys(r1.seal!.traits)).toContain("first.trade");
    expect(keys(r2.seal!.traits)).not.toContain("first.trade");
    // Ordinals within the SWAP kind are their own sequence.
    expect([r1.seal!.ordinal, r2.seal!.ordinal]).toEqual([1, 2]);
  });

  it("roundtripPair flips to true when the reverse pair traded within the last 24h", async () => {
    // Verified via resolveSwap's context: ticker.hot and roundtrip.pair share
    // the "market" family (see seals-rarity), and the higher-scoring ticker.hot
    // dominates whenever the current swap sits alone in the previous-hour
    // window — so the trait alone is not a reliable signal here. The plan asks
    // for the roundtripPair flag itself; inspect it directly.
    const half = 5n * 10n ** 17n;
    const buy = await swapTransfer({
      from: AGENT,
      inputTicker: "USDC",
      outputTicker: "AAPL",
      amountMicro: 1_000_000n,
      outputAmountMicro: half,
      quoteAmountOut: half,
      hash: hx(200),
      block: 2000,
      createdAt: "2026-03-04T10:00:00Z",
      confirmedAt: "2026-03-04T10:00:30Z",
    });
    const sell = await swapTransfer({
      from: AGENT,
      inputTicker: "AAPL",
      outputTicker: "USDC",
      amountMicro: half,
      outputAmountMicro: 1_100_000n,
      quoteAmountOut: 1_100_000n,
      hash: hx(201),
      block: 2001,
      createdAt: "2026-03-04T20:00:00Z",
      confirmedAt: "2026-03-04T20:00:30Z",
    });
    // A third swap where nothing traded in the reverse direction — used to
    // prove `roundtripPair` is `false` when the reverse is missing.
    const soloBuy = await swapTransfer({
      from: AGENT,
      inputTicker: "USDC",
      outputTicker: "GOOG",
      amountMicro: 1_000_000n,
      outputAmountMicro: half,
      quoteAmountOut: half,
      hash: hx(202),
      block: 2002,
      createdAt: "2026-03-04T21:00:00Z",
      confirmedAt: "2026-03-04T21:00:30Z",
    });
    const reader = fakeReader(
      {
        [hx(200)]: swapReceipt({
          block: 2000,
          input: { token: USDC, logIndex: 0, from: AGENT, to: ROUTER, value: 1_000_000n },
          output: { token: AAPL_ADDR, logIndex: 1, from: ROUTER, to: AGENT, value: half },
        }),
        [hx(201)]: swapReceipt({
          block: 2001,
          input: { token: AAPL_ADDR, logIndex: 0, from: AGENT, to: ROUTER, value: half },
          output: { token: USDC, logIndex: 1, from: ROUTER, to: AGENT, value: 1_100_000n },
        }),
        [hx(202)]: swapReceipt({
          block: 2002,
          input: { token: USDC, logIndex: 0, from: AGENT, to: ROUTER, value: 1_000_000n },
          output: { token: GOOG_ADDR, logIndex: 1, from: ROUTER, to: AGENT, value: half },
        }),
      },
      {
        "2000": "2026-03-04T10:00:30Z",
        "2001": "2026-03-04T20:00:30Z",
        "2002": "2026-03-04T21:00:30Z",
      },
    );

    // Ingest the buy so it becomes the seal the sell can pair with.
    const rbuy = await resolveSwap(buy.id, reader, MOCK_TRADEABLE);
    expect("skipped" in rbuy).toBe(false);
    if (!("skipped" in rbuy)) expect(rbuy.ctx.swap!.roundtripPair).toBe(false);
    await ingestTransfer(buy.id, reader, MOCK_TRADEABLE);

    // The sell sees the buy that received AAPL (its input token) within 24h.
    const rsell = await resolveSwap(sell.id, reader, MOCK_TRADEABLE);
    if ("skipped" in rsell) throw new Error(`sell skipped: ${rsell.skipped}`);
    expect(rsell.ctx.swap!.roundtripPair).toBe(true);

    // A GOOG buy after the AAPL round-trip has no reverse-direction match.
    const rsolo = await resolveSwap(soloBuy.id, reader, MOCK_TRADEABLE);
    if ("skipped" in rsolo) throw new Error(`solo skipped: ${rsolo.skipped}`);
    expect(rsolo.ctx.swap!.roundtripPair).toBe(false);
  });
});
