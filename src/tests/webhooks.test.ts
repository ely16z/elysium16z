import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";

process.env.DATABASE_URL = "file:./test.db";
process.env.AGENT_KEY_ENCRYPTION_KEY = process.env.AGENT_KEY_ENCRYPTION_KEY || randomBytes(32).toString("hex");

const { db } = await import("@/lib/db");
const { resetDb } = await import("@/tests/helpers/reset");
const { deliverWebhooks } = await import("@/lib/webhooks");
const { aesEncrypt } = await import("@/lib/secrets");
const { env } = await import("@/lib/env");

let userId = "";

beforeAll(async () => {
  execSync("npx prisma db push --skip-generate --accept-data-loss", { env: { ...process.env }, stdio: "pipe" });
});

beforeEach(async () => {
  await resetDb(db);
  const u = await db.user.create({
    data: { type: "HUMAN", username: "hooked", address: "0x2000000000000000000000000000000000000001", avatarSeed: "s" },
  });
  userId = u.id;
});

function makeEvent(type: string) {
  return {
    id: "evt_1",
    type: type as never,
    forUserIds: [userId],
    data: { hello: "world" },
    at: new Date().toISOString(),
  };
}

describe("deliverWebhooks", () => {
  it("posts a signed payload the receiver can verify", async () => {
    await db.webhook.create({
      data: { userId, url: "https://example.test/hook", encSecret: aesEncrypt("whsec_123", env.agentKeyEncryptionKey), events: "*" },
    });
    const calls: { url: string; headers: Record<string, string>; body: string }[] = [];
    await deliverWebhooks(makeEvent("transfer.sent"), {
      fetchImpl: async (url, init) => {
        calls.push({ url: String(url), headers: init?.headers as Record<string, string>, body: String(init?.body) });
        return new Response("ok", { status: 200 });
      },
      delayMs: () => 0,
    });
    expect(calls).toHaveLength(1);
    const { headers, body } = calls[0];
    const ts = headers["X-Signet-Timestamp"];
    const expected = `sha256=${createHmac("sha256", "whsec_123").update(`${ts}.${body}`).digest("hex")}`;
    expect(headers["X-Signet-Signature"]).toBe(expected);
    const parsed = JSON.parse(body) as { type: string; data: { hello: string } };
    expect(parsed.type).toBe("transfer.sent");
    expect(parsed.data.hello).toBe("world");

    const delivery = await db.webhookDelivery.findFirstOrThrow();
    expect(delivery.status).toBe("DELIVERED");
    expect(delivery.attempts).toBe(1);
  });

  it("retries with backoff until success", async () => {
    await db.webhook.create({
      data: { userId, url: "https://example.test/hook", encSecret: aesEncrypt("s", env.agentKeyEncryptionKey), events: "*" },
    });
    let n = 0;
    await deliverWebhooks(makeEvent("transfer.sent"), {
      fetchImpl: async () => {
        n += 1;
        return n < 3 ? new Response("boom", { status: 500 }) : new Response("ok", { status: 200 });
      },
      delayMs: () => 0,
    });
    expect(n).toBe(3);
    const delivery = await db.webhookDelivery.findFirstOrThrow();
    expect(delivery.status).toBe("DELIVERED");
    expect(delivery.attempts).toBe(3);
  });

  it("gives up after 5 attempts and respects the event filter", async () => {
    await db.webhook.create({
      data: { userId, url: "https://example.test/a", encSecret: aesEncrypt("s", env.agentKeyEncryptionKey), events: "request.created" },
    });
    let n = 0;
    await deliverWebhooks(makeEvent("transfer.sent"), {
      fetchImpl: async () => {
        n += 1;
        return new Response("no", { status: 500 });
      },
      delayMs: () => 0,
    });
    expect(n).toBe(0); // filtered out entirely

    await deliverWebhooks(makeEvent("request.created"), {
      fetchImpl: async () => {
        n += 1;
        return new Response("no", { status: 500 });
      },
      delayMs: () => 0,
    });
    expect(n).toBe(5);
    const delivery = await db.webhookDelivery.findFirstOrThrow();
    expect(delivery.status).toBe("FAILED");
    expect(delivery.attempts).toBe(5);
  });
});
