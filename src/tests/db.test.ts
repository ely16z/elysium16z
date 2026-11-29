import { beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";

process.env.DATABASE_URL = "file:./test.db";

// Import after DATABASE_URL is set so the client binds to the test db.
const { db } = await import("@/lib/db");
const { resetDb } = await import("@/tests/helpers/reset");

beforeAll(async () => {
  execSync("npx prisma db push --skip-generate --accept-data-loss", {
    env: { ...process.env },
    stdio: "pipe",
  });
  await resetDb(db);
});

describe("db", () => {
  it("creates a human and enforces unique usernames", async () => {
    const u = await db.user.create({
      data: {
        type: "HUMAN",
        username: "nova",
        address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
        avatarSeed: "seed1",
      },
    });
    expect(u.id).toBeTruthy();
    await expect(
      db.user.create({
        data: { type: "HUMAN", username: "nova", address: "0x0000000000000000000000000000000000000001", avatarSeed: "x" },
      }),
    ).rejects.toThrow();
  });

  it("creates an agent with bigint limits that roundtrip", async () => {
    const human = await db.user.findUniqueOrThrow({ where: { username: "nova" } });
    const agent = await db.user.create({
      data: {
        type: "AGENT",
        username: "helper_bot",
        address: "0x0000000000000000000000000000000000000002",
        avatarSeed: "seed2",
        parentUserId: human.id,
        apiKeyHash: "abc123",
        encPrivKey: "v1:iv:tag:ct",
        perTxLimit: 5_000_000n,
        dailyLimit: 123_456_789_012n,
      },
    });
    const loaded = await db.user.findUniqueOrThrow({ where: { id: agent.id }, include: { parent: true } });
    expect(loaded.dailyLimit).toBe(123_456_789_012n);
    expect(loaded.parent?.username).toBe("nova");
  });
});
