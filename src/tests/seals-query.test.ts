import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

process.env.DATABASE_URL = "file:./test.db";
process.env.NEXT_PUBLIC_FEATURES = "seals";

const { db } = await import("@/lib/db");
const { resetDb } = await import("@/tests/helpers/reset");
const { signSession } = await import("@/lib/session");
const { listSeals, getSealsByHash } = await import("@/lib/seals/query");
const { USDC } = await import("@/lib/chain");
const listRoute = await import("@/app/api/seals/route");
const oneRoute = await import("@/app/api/seal/[hash]/route");
const toggleRoute = await import("@/app/api/me/seals-public/route");
type ChainReader = import("@/lib/seals/ingest").ChainReader;

const ALICE = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const BOB = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const CAROL = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const STRANGER = "0x9000000000000000000000000000000000000009";
const hx = (n: number) => `0x${createHash("sha256").update(`query-${n}`).digest("hex")}`;

let alice = { id: "", cookie: "" };
let bob = { id: "", cookie: "" };

async function seal(p: { hash: string; block: number; from: string; to: string; score: number; tier: string; ordinal: number; kind?: string }) {
  return db.seal.create({
    data: {
      kind: p.kind ?? "PAYMENT",
      txHash: p.hash,
      logIndex: 0,
      blockNumber: BigInt(p.block),
      blockTime: new Date(1_700_000_000_000 + p.block * 1000),
      fromAddress: p.from,
      toAddress: p.to,
      amount: "1000000",
      tokenSymbol: "USDC",
      ordinal: p.ordinal,
      score: p.score,
      tier: p.tier,
      traits: "[]",
    },
  });
}

beforeAll(() => {
  execSync("npx prisma db push --skip-generate --accept-data-loss", { env: { ...process.env }, stdio: "pipe" });
});
afterAll(() => {
  delete process.env.NEXT_PUBLIC_FEATURES;
});

beforeEach(async () => {
  await resetDb(db);
  const a = await db.user.create({ data: { type: "HUMAN", username: "alice", address: ALICE, avatarSeed: "a" } });
  const b = await db.user.create({ data: { type: "HUMAN", username: "bob", address: BOB, avatarSeed: "b" } });
  await db.user.create({ data: { type: "HUMAN", username: "carol", address: CAROL, avatarSeed: "c" } });
  alice = { id: a.id, cookie: `sig_session=${signSession({ userId: a.id, address: ALICE })}` };
  bob = { id: b.id, cookie: `sig_session=${signSession({ userId: b.id, address: BOB })}` };
  // Three payment seals + one token seal between strangers.
  await seal({ hash: hx(1), block: 10, from: ALICE, to: BOB, score: 5, tier: "COMMON", ordinal: 1 });
  await seal({ hash: hx(2), block: 20, from: ALICE, to: CAROL, score: 50, tier: "EPIC", ordinal: 2 });
  await seal({ hash: hx(3), block: 30, from: CAROL, to: ALICE, score: 15, tier: "UNCOMMON", ordinal: 3 });
  await seal({ hash: hx(4), block: 40, from: STRANGER, to: STRANGER, score: 90, tier: "LEGENDARY", ordinal: 1, kind: "TOKEN" });
});

describe("listSeals", () => {
  it("latest is newest chain-first; rarest is score-desc; usernames resolved", async () => {
    const latest = await listSeals({ tab: "latest" });
    expect(latest.seals.map((s) => s.txHash)).toEqual([hx(4), hx(3), hx(2), hx(1)]);
    expect(latest.seals[1].to?.username).toBe("alice");
    expect(latest.seals[0].from).toBeNull(); // stranger: no Signet account

    const rarest = await listSeals({ tab: "rarest" });
    expect(rarest.seals.map((s) => s.score)).toEqual([90, 50, 15, 5]);
  });

  it("paginates with a cursor and never repeats", async () => {
    const p1 = await listSeals({ tab: "latest", limit: 3 });
    expect(p1.seals).toHaveLength(3);
    expect(p1.nextCursor).toBeTruthy();
    const p2 = await listSeals({ tab: "latest", limit: 3, cursor: p1.nextCursor });
    expect(p2.seals.map((s) => s.txHash)).toEqual([hx(1)]);
    expect(p2.nextCursor).toBeNull();
  });

  it("mine = sender or recipient, ignores the privacy filter, empty without a viewer", async () => {
    await db.user.update({ where: { id: bob.id }, data: { sealsPublic: false } });
    const mine = await listSeals({ tab: "mine", viewerAddress: ALICE });
    expect(mine.seals.map((s) => s.txHash).sort()).toEqual([hx(1), hx(2), hx(3)].sort());
    expect((await listSeals({ tab: "mine" })).seals).toEqual([]);
  });

  it("privacy: either party opting out unlists; both out then one in stays unlisted; no Seal writes", async () => {
    const before = await db.seal.findMany({ orderBy: { txHash: "asc" } });

    await db.user.update({ where: { id: bob.id }, data: { sealsPublic: false } });
    let latest = await listSeals({ tab: "latest" });
    expect(latest.seals.map((s) => s.txHash)).toEqual([hx(4), hx(3), hx(2)]); // hx(1) involves bob

    await db.user.update({ where: { id: alice.id }, data: { sealsPublic: false } });
    latest = await listSeals({ tab: "latest" });
    expect(latest.seals.map((s) => s.txHash)).toEqual([hx(4)]); // every payment involves alice

    await db.user.update({ where: { id: bob.id }, data: { sealsPublic: true } });
    latest = await listSeals({ tab: "latest" });
    expect(latest.seals.map((s) => s.txHash)).toEqual([hx(4)]); // alice still objects

    await db.user.update({ where: { id: alice.id }, data: { sealsPublic: true } });
    latest = await listSeals({ tab: "latest" });
    expect(latest.seals).toHaveLength(4);

    expect(await db.seal.findMany({ orderBy: { txHash: "asc" } })).toEqual(before);
  });
});

describe("getSealsByHash", () => {
  it("returns indexed seals, null for unknown, and a provisional card that writes nothing", async () => {
    const found = await getSealsByHash(hx(2));
    expect(found?.provisional).toBe(false);
    expect(found?.seals[0].tier).toBe("EPIC");

    expect(await getSealsByHash(hx(99))).toBeNull();

    // A confirmed Signet transfer that the indexer hasn't reached yet.
    const t = await db.transfer.create({
      data: {
        kind: "SEND", fromUserId: alice.id, toUserId: bob.id, fromAddress: ALICE, toAddress: BOB,
        amountMicro: 7_000_000n, token: "USDC", status: "CONFIRMED", txHash: hx(50), blockNumber: 500n, confirmedAt: new Date(),
      },
    });
    const reader: ChainReader = {
      getReceipt: async () => ({ success: true, blockNumber: 500n, transfers: [{ token: USDC, logIndex: 1, from: ALICE, to: BOB, value: 7_000_000n }] }),
      getBlockTime: async () => new Date("2026-06-01T10:00:00Z"),
    };
    const prov = await getSealsByHash(hx(50), reader);
    expect(prov?.provisional).toBe(true);
    expect(prov?.seals[0].ordinal).toBeNull();
    expect(prov?.seals[0].traits.map((x) => x.key).filter((k) => !k.startsWith("hash."))).toEqual(["time.onTheHour", "amount.round"]);
    expect(await db.seal.count({ where: { txHash: hx(50) } })).toBe(0);
    expect(t.id).toBeTruthy();
  });
});

describe("routes", () => {
  const get = (url: string, cookie?: string) => new Request(`http://t${url}`, { headers: cookie ? { cookie } : {} });

  it("GET /api/seals and /api/seal/:hash serve JSON; malformed and unknown hashes 404", async () => {
    const list = await listRoute.GET(get("/api/seals?tab=rarest&limit=2"), {} as never);
    expect(list.status).toBe(200);
    expect(((await list.json()) as { seals: { score: number }[] }).seals.map((s) => s.score)).toEqual([90, 50]);

    const one = await oneRoute.GET(get(`/api/seal/${hx(2)}`), { params: Promise.resolve({ hash: hx(2) }) });
    expect(one.status).toBe(200);
    expect((await oneRoute.GET(get("/api/seal/nope"), { params: Promise.resolve({ hash: "nope" }) })).status).toBe(404);
    expect((await oneRoute.GET(get(`/api/seal/${hx(99)}`), { params: Promise.resolve({ hash: hx(99) }) })).status).toBe(404);
  });

  it("POST /api/me/seals-public flips the preference and returns it", async () => {
    const res = await toggleRoute.POST(
      new Request("http://t/api/me/seals-public", { method: "POST", headers: { "content-type": "application/json", cookie: alice.cookie }, body: JSON.stringify({ enabled: false }) }),
      {} as never,
    );
    expect(res.status).toBe(200);
    expect(((await res.json()) as { user: { sealsPublic: boolean } }).user.sealsPublic).toBe(false);
    expect((await db.user.findUniqueOrThrow({ where: { id: alice.id } })).sealsPublic).toBe(false);
  });

  it("every seal route is 404 when the flag is off", async () => {
    process.env.NEXT_PUBLIC_FEATURES = "";
    try {
      expect((await listRoute.GET(get("/api/seals"), {} as never)).status).toBe(404);
      expect((await oneRoute.GET(get(`/api/seal/${hx(2)}`), { params: Promise.resolve({ hash: hx(2) }) })).status).toBe(404);
      const t = await toggleRoute.POST(
        new Request("http://t/api/me/seals-public", { method: "POST", headers: { "content-type": "application/json", cookie: alice.cookie }, body: JSON.stringify({ enabled: true }) }),
        {} as never,
      );
      expect(t.status).toBe(404);
    } finally {
      process.env.NEXT_PUBLIC_FEATURES = "seals";
    }
  });
});
