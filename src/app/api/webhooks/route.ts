import { z } from "zod";
import { db } from "@/lib/db";
import { readSession, requireAgent, requireHuman, verifyConfirm, type ConfirmProof } from "@/lib/guards";
import { ApiError, handler, json, readJson } from "@/lib/http";
import { aesEncrypt, randomToken } from "@/lib/secrets";
import { env } from "@/lib/env";

const EVENT_RE = /^(\*|[a-z]+\.[a-z]+(,[a-z]+\.[a-z]+)*)$/;

const Body = z.object({
  url: z.url().refine((u) => u.startsWith("https://") || u.startsWith("http://localhost") || u.startsWith("http://127.0.0.1"), {
    message: "webhook URLs must be https (localhost allowed for dev)",
  }),
  events: z.string().regex(EVENT_RE, 'comma-separated event types or "*"').default("*"),
  confirm: z
    .object({ nonce: z.string(), issuedAt: z.string(), signature: z.string().regex(/^0x[0-9a-fA-F]+$/) })
    .optional(),
});

// Create a webhook. Agents manage their own (their key IS their proof);
// humans confirm with a wallet signature (sensitive standing config).
export const POST = handler(async (req) => {
  const auth = req.headers.get("authorization") ?? "";
  const body = Body.parse(await readJson(req));
  let userId: string;
  if (auth.startsWith("Bearer ")) {
    const { agent } = await requireAgent(req);
    userId = agent.id;
  } else {
    const { user, session } = await requireHuman(req);
    await verifyConfirm({
      session,
      confirm: body.confirm as ConfirmProof | undefined,
      action: "webhooks.create",
      params: { url: body.url, events: body.events },
    });
    userId = user.id;
  }
  const count = await db.webhook.count({ where: { userId, active: true } });
  if (count >= 5) throw new ApiError(409, "TOO_MANY_WEBHOOKS", "limit of 5 active webhooks per user");

  const secret = `whsec_${randomToken(24)}`;
  const hook = await db.webhook.create({
    data: { userId, url: body.url, events: body.events, encSecret: aesEncrypt(secret, env.agentKeyEncryptionKey) },
  });
  return json(
    {
      webhook: { id: hook.id, url: hook.url, events: hook.events, active: hook.active, createdAt: hook.createdAt },
      secret,
      warning: "Save this signing secret now. It cannot be retrieved later.",
    },
    201,
  );
});

export const GET = handler(async (req) => {
  const auth = req.headers.get("authorization") ?? "";
  let userId: string;
  if (auth.startsWith("Bearer ")) {
    userId = (await requireAgent(req)).agent.id;
  } else {
    const session = readSession(req);
    if (!session) throw new ApiError(401, "UNAUTHENTICATED", "sign in first");
    userId = session.userId;
  }
  const hooks = await db.webhook.findMany({
    where: { userId, active: true },
    orderBy: { createdAt: "desc" },
  });
  const deliveries = await db.webhookDelivery.groupBy({
    by: ["webhookId", "status"],
    where: { webhookId: { in: hooks.map((h) => h.id) } },
    _count: true,
  });
  return json({
    webhooks: hooks.map((h) => ({
      id: h.id,
      url: h.url,
      events: h.events,
      active: h.active,
      createdAt: h.createdAt,
      delivered: deliveries.find((d) => d.webhookId === h.id && d.status === "DELIVERED")?._count ?? 0,
      failed: deliveries.find((d) => d.webhookId === h.id && d.status === "FAILED")?._count ?? 0,
    })),
  });
});
