// HMAC-signed webhook delivery with retries. Secrets are AES-encrypted at
// rest and never leave the server after creation. Delivery is fire-and-forget
// off the event bus — a dead endpoint never blocks a payment.
import type { SignetEvent } from "./events";
import { onEvent } from "./events";
import { db } from "./db";
import { env } from "./env";
import { aesDecrypt, hmacSign } from "./secrets";

const MAX_ATTEMPTS = 5;
const BACKOFF_S = [1, 3, 9, 27, 81];

export type DeliveryDeps = {
  fetchImpl: typeof fetch;
  delayMs: (attempt: number) => number;
};

const realDeps: DeliveryDeps = {
  fetchImpl: fetch,
  delayMs: (attempt) => BACKOFF_S[Math.min(attempt, BACKOFF_S.length - 1)] * 1000,
};

export async function deliverWebhooks(e: SignetEvent, deps: DeliveryDeps = realDeps): Promise<void> {
  const hooks = await db.webhook.findMany({
    where: { userId: { in: e.forUserIds }, active: true },
  });
  const matching = hooks.filter((h) => h.events === "*" || h.events.split(",").map((s) => s.trim()).includes(e.type));
  await Promise.all(matching.map((hook) => deliverOne(hook.id, hook.url, hook.encSecret, e, deps)));
}

async function deliverOne(
  webhookId: string,
  url: string,
  encSecret: string,
  e: SignetEvent,
  deps: DeliveryDeps,
): Promise<void> {
  const body = JSON.stringify({ id: e.id, type: e.type, data: e.data, at: e.at });
  const delivery = await db.webhookDelivery.create({
    data: { webhookId, event: e.type, payload: body, status: "PENDING" },
  });
  let secret: string;
  try {
    secret = aesDecrypt(encSecret, env.agentKeyEncryptionKey);
  } catch {
    await db.webhookDelivery.update({ where: { id: delivery.id }, data: { status: "FAILED", lastError: "secret decrypt failed" } });
    return;
  }

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, deps.delayMs(attempt - 1)));
    const timestamp = Math.floor(Date.now() / 1000).toString();
    try {
      const res = await deps.fetchImpl(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "X-Signet-Timestamp": timestamp,
          "X-Signet-Signature": `sha256=${hmacSign(secret, timestamp, body)}`,
        },
        body,
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) {
        await db.webhookDelivery.update({
          where: { id: delivery.id },
          data: { status: "DELIVERED", attempts: attempt + 1, deliveredAt: new Date() },
        });
        return;
      }
      await db.webhookDelivery.update({
        where: { id: delivery.id },
        data: { attempts: attempt + 1, lastError: `HTTP ${res.status}` },
      });
    } catch (err) {
      await db.webhookDelivery.update({
        where: { id: delivery.id },
        data: { attempts: attempt + 1, lastError: (err as Error).message?.slice(0, 200) ?? "fetch failed" },
      });
    }
  }
  await db.webhookDelivery.update({ where: { id: delivery.id }, data: { status: "FAILED" } });
}

// Wire the bus exactly once per process.
const g = globalThis as unknown as { __signetWebhooksWired?: boolean };
if (!g.__signetWebhooksWired) {
  g.__signetWebhooksWired = true;
  onEvent((e) => {
    void deliverWebhooks(e).catch((err) => console.error("[webhooks] delivery crashed", err));
  });
}
