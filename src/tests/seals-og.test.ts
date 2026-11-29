import { execSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

process.env.DATABASE_URL = "file:./test.db";
process.env.NEXT_PUBLIC_FEATURES = "seals";

const { db } = await import("@/lib/db");
const { resetDb } = await import("@/tests/helpers/reset");
const { TIERS } = await import("@/lib/seals/rarity");
const image = await import("@/app/api/seal/[hash]/image/route");

const hx = (n: number) => `0x${n.toString(16).padStart(64, "3")}`;

beforeAll(async () => {
  execSync("npx prisma db push --skip-generate --accept-data-loss", { env: { ...process.env }, stdio: "pipe" });
  await resetDb(db);
  await db.user.create({ data: { type: "HUMAN", username: "nova", address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266", avatarSeed: "n" } });
  let i = 1;
  for (const tier of TIERS) {
    await db.seal.create({
      data: {
        kind: i % 2 ? "PAYMENT" : "TOKEN",
        txHash: hx(i),
        logIndex: 0,
        blockNumber: BigInt(i),
        blockTime: new Date(),
        fromAddress: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
        toAddress: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
        amount: i % 2 ? "1234567" : "5000000000000000000",
        tokenSymbol: i % 2 ? "USDC" : "sig17z",
        ordinal: i,
        score: i * 20,
        tier,
        traits: JSON.stringify([{ key: "amount.round", family: "round", points: 8 }]),
      },
    });
    i++;
  }
});
afterAll(() => {
  delete process.env.NEXT_PUBLIC_FEATURES;
});

describe("OG image route", () => {
  it("renders a PNG for every tier", async () => {
    for (let i = 1; i <= TIERS.length; i++) {
      const res = await image.GET(new Request(`http://t/api/seal/${hx(i)}/image`), { params: Promise.resolve({ hash: hx(i) }) });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("image/png");
      const bytes = new Uint8Array(await res.arrayBuffer());
      expect(bytes.length).toBeGreaterThan(1000);
      expect([...bytes.slice(1, 4)].map((b) => String.fromCharCode(b)).join("")).toBe("PNG");
    }
  });

  it("404s for malformed and unknown hashes, and when the flag is off", async () => {
    expect((await image.GET(new Request("http://t/x"), { params: Promise.resolve({ hash: "nope" }) })).status).toBe(404);
    expect((await image.GET(new Request("http://t/x"), { params: Promise.resolve({ hash: hx(99) }) })).status).toBe(404);
    process.env.NEXT_PUBLIC_FEATURES = "";
    try {
      expect((await image.GET(new Request("http://t/x"), { params: Promise.resolve({ hash: hx(1) }) })).status).toBe(404);
    } finally {
      process.env.NEXT_PUBLIC_FEATURES = "seals";
    }
  });
});
