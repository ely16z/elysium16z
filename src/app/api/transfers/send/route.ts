import { z } from "zod";
import { agentUsdgTransfer } from "@/lib/agentSigner";
import { db } from "@/lib/db";
import { requireAgent } from "@/lib/guards";
import { ApiError, handler, json, readJson } from "@/lib/http";
import { clientIp, rateLimit } from "@/lib/rateLimit";
import { resolveRecipient } from "@/lib/recipients";
import { publicTransfer } from "@/lib/serialize";
import { txUrl } from "@/lib/format";
import { parseUsdg } from "@/lib/usdg";

const Body = z.object({
  toUsername: z.string().optional(),
  toAddress: z.string().optional(),
  amount: z.string(),
  memo: z.string().max(280).optional(),
});

// Agent send: server-signed from the agent hot wallet, inside the spending
// policy. This is the endpoint AI agents live on.
export const POST = handler(async (req) => {
  const { agent } = await requireAgent(req);
  if (!rateLimit("agent-send", agent.id, 30, 60_000)) {
    throw new ApiError(429, "RATE_LIMITED", "too many sends — slow down");
  }
  const body = Body.parse(await readJson(req));
  const target = body.toUsername ?? body.toAddress;
  if (!target) throw new ApiError(400, "BAD_RECIPIENT", "provide toUsername or toAddress");
  const amountMicro = parseUsdg(body.amount);
  const { toAddress, toUser } = await resolveRecipient(target);
  if (toAddress.toLowerCase() === agent.address.toLowerCase()) {
    throw new ApiError(400, "SELF_SEND", "agent cannot send to itself");
  }

  const { transferId, txHash } = await agentUsdgTransfer({
    agentId: agent.id,
    to: toAddress,
    toUserId: toUser?.id,
    amountMicro,
    memo: body.memo,
  });
  const transfer = await db.transfer.findUniqueOrThrow({
    where: { id: transferId },
    include: { fromUser: true, toUser: true },
  });
  return json({ transfer: publicTransfer(transfer), txHash, explorer: txUrl(txHash) }, 201);
});
