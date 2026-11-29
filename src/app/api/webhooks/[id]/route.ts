import { z } from "zod";
import { db } from "@/lib/db";
import { requireAgent, requireHuman, verifyConfirm, type ConfirmProof } from "@/lib/guards";
import { ApiError, handler, json, readJson } from "@/lib/http";

type Ctx = { params: Promise<{ id: string }> };

const Body = z.object({
  confirm: z
    .object({ nonce: z.string(), issuedAt: z.string(), signature: z.string().regex(/^0x[0-9a-fA-F]+$/) })
    .optional(),
});

export const DELETE = handler<Ctx>(async (req, ctx) => {
  const { id } = await ctx.params;
  const auth = req.headers.get("authorization") ?? "";
  let userId: string;
  if (auth.startsWith("Bearer ")) {
    userId = (await requireAgent(req)).agent.id;
  } else {
    const { user, session } = await requireHuman(req);
    const body = Body.parse(await readJson(req).catch(() => ({})));
    await verifyConfirm({
      session,
      confirm: body.confirm as ConfirmProof | undefined,
      action: "webhooks.delete",
      params: { webhookId: id },
    });
    userId = user.id;
  }
  const hook = await db.webhook.findUnique({ where: { id } });
  if (!hook || hook.userId !== userId) throw new ApiError(404, "WEBHOOK_NOT_FOUND", "no such webhook");
  await db.webhook.update({ where: { id }, data: { active: false } });
  return json({ ok: true });
});
