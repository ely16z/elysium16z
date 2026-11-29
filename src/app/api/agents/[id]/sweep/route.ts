import { z } from "zod";
import { sweepAgent } from "@/lib/agentSigner";
import { db } from "@/lib/db";
import { rejectAgentBearer, requireHuman, verifyConfirm, type ConfirmProof } from "@/lib/guards";
import { ApiError, handler, json, readJson } from "@/lib/http";

type Ctx = { params: Promise<{ id: string }> };

const Body = z.object({
  confirm: z
    .object({ nonce: z.string(), issuedAt: z.string(), signature: z.string().regex(/^0x[0-9a-fA-F]+$/) })
    .optional(),
});

// Sweep an agent's USDC + HYPE back to the owner without revoking it. When
// NEXT_PUBLIC_FEATURES contains "autopilot" (spec §9), the sweep also walks
// the canonical TRADEABLE whitelist and sends any non-zero token balance
// home — the response's `sweep.swept` array records each ticker/amount/txHash.
export const POST = handler<Ctx>(async (req, ctx) => {
  rejectAgentBearer(req);
  const { id } = await ctx.params;
  const { user, session } = await requireHuman(req);
  const agent = await db.user.findUnique({ where: { id } });
  if (!agent || agent.type !== "AGENT" || agent.parentUserId !== user.id) {
    throw new ApiError(404, "AGENT_NOT_FOUND", "no such agent on your account");
  }
  const body = Body.parse(await readJson(req).catch(() => ({})));
  await verifyConfirm({
    session,
    confirm: body.confirm as ConfirmProof | undefined,
    action: "agent.sweep",
    params: { agentId: agent.id },
  });
  const sweep = await sweepAgent({ agentId: agent.id });
  return json({ ok: true, sweep });
});
