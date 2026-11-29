import { z } from "zod";
import { sweepAgent } from "@/lib/agentSigner";
import { db } from "@/lib/db";
import { emitEvent } from "@/lib/events";
import { ethBalance, usdgBalance } from "@/lib/erc20";
import { rejectAgentBearer, requireHuman, verifyConfirm, type ConfirmProof } from "@/lib/guards";
import { ApiError, handler, json, readJson } from "@/lib/http";
import { publicUser } from "@/lib/serialize";
import { spent24h } from "@/lib/spend";
import { parseUsdg } from "@/lib/usdg";

type Ctx = { params: Promise<{ id: string }> };

async function ownedAgent(req: Request, id: string) {
  const { user, session } = await requireHuman(req);
  const agent = await db.user.findUnique({ where: { id } });
  if (!agent || agent.type !== "AGENT" || agent.parentUserId !== user.id) {
    throw new ApiError(404, "AGENT_NOT_FOUND", "no such agent on your account");
  }
  return { user, session, agent };
}

export const GET = handler<Ctx>(async (req, ctx) => {
  rejectAgentBearer(req);
  const { id } = await ctx.params;
  const { agent } = await ownedAgent(req, id);
  const [usdg, eth, spent] = agent.revokedAt
    ? [0n, 0n, 0n]
    : await Promise.all([
        usdgBalance(agent.address).catch(() => 0n),
        ethBalance(agent.address).catch(() => 0n),
        spent24h(agent.id),
      ]);
  const daily = agent.dailyLimit ?? 0n;
  return json({
    agent: {
      ...publicUser(agent),
      usdgMicro: usdg.toString(),
      ethWei: eth.toString(),
      spentTodayMicro: spent.toString(),
      remainingTodayMicro: (daily > spent ? daily - spent : 0n).toString(),
    },
  });
});

const Confirm = z.object({
  nonce: z.string(),
  issuedAt: z.string(),
  signature: z.string().regex(/^0x[0-9a-fA-F]+$/),
});

const PatchBody = z.object({
  perTxLimit: z.string().optional(),
  dailyLimit: z.string().optional(),
  paused: z.boolean().optional(),
  confirm: Confirm.optional(),
});

export const PATCH = handler<Ctx>(async (req, ctx) => {
  rejectAgentBearer(req);
  const { id } = await ctx.params;
  const { session, agent } = await ownedAgent(req, id);
  if (agent.revokedAt) throw new ApiError(409, "AGENT_REVOKED", "this agent is revoked");
  const body = PatchBody.parse(await readJson(req));

  const newPerTx = body.perTxLimit !== undefined ? parseUsdg(body.perTxLimit) : null;
  const newDaily = body.dailyLimit !== undefined ? parseUsdg(body.dailyLimit) : null;

  // A limit INCREASE widens what the agent can spend — wallet confirmation
  // required (Signet's TOTP analog). Decreases and pause need only the session.
  const increases =
    (newPerTx !== null && newPerTx > (agent.perTxLimit ?? 0n)) ||
    (newDaily !== null && newDaily > (agent.dailyLimit ?? 0n));
  if (increases) {
    await verifyConfirm({
      session,
      confirm: body.confirm as ConfirmProof | undefined,
      action: "agent.limits",
      params: { agentId: agent.id, perTxLimit: body.perTxLimit ?? null, dailyLimit: body.dailyLimit ?? null },
    });
  }

  const updated = await db.user.update({
    where: { id: agent.id },
    data: {
      ...(newPerTx !== null ? { perTxLimit: newPerTx } : {}),
      ...(newDaily !== null ? { dailyLimit: newDaily } : {}),
      ...(body.paused !== undefined ? { paused: body.paused } : {}),
    },
  });
  if (body.paused !== undefined) {
    emitEvent({
      type: "agent.paused",
      forUserIds: [session.userId, agent.id],
      data: { agentId: agent.id, paused: body.paused },
    });
  }
  return json({ agent: publicUser(updated) });
});

const DeleteBody = z.object({ confirm: Confirm.optional() });

export const DELETE = handler<Ctx>(async (req, ctx) => {
  rejectAgentBearer(req);
  const { id } = await ctx.params;
  const { session, agent } = await ownedAgent(req, id);
  if (agent.revokedAt) throw new ApiError(409, "AGENT_REVOKED", "already revoked");
  const body = DeleteBody.parse(await readJson(req).catch(() => ({})));
  await verifyConfirm({
    session,
    confirm: body.confirm as ConfirmProof | undefined,
    action: "agent.revoke",
    params: { agentId: agent.id },
  });

  // Kill auth first — the key dies even if the sweep hits chain trouble.
  await db.user.update({ where: { id: agent.id }, data: { revokedAt: new Date(), apiKeyHash: null, paused: true } });
  const sweep = await sweepAgent({ agentId: agent.id }).catch((e) => {
    console.error("[revoke] sweep failed", e);
    return null;
  });
  emitEvent({
    type: "agent.revoked",
    forUserIds: [session.userId, agent.id],
    data: { agentId: agent.id, sweep: sweep ? { usdg: sweep.usdgTxHash, eth: sweep.ethTxHash } : null },
  });
  return json({ ok: true, sweep });
});
