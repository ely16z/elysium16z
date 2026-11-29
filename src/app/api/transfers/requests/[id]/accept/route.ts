import { agentUsdgTransfer } from "@/lib/agentSigner";
import { db } from "@/lib/db";
import { emitEvent } from "@/lib/events";
import { requireAgent } from "@/lib/guards";
import { ApiError, handler, json } from "@/lib/http";
import { publicRequest } from "@/lib/serialize";
import { formatUsdg } from "@/lib/usdg";

type Ctx = { params: Promise<{ id: string }> };

// Agent accepts a payment request: pays it from the hot wallet, inside the
// same spending policy as any other agent send.
export const POST = handler<Ctx>(async (req, ctx) => {
  const { agent } = await requireAgent(req);
  const { id } = await ctx.params;
  const request = await db.paymentRequest.findUnique({ where: { id }, include: { requester: true } });
  if (!request || request.payerId !== agent.id) {
    throw new ApiError(404, "REQUEST_NOT_FOUND", "no such request for this agent");
  }
  if (request.status !== "PENDING") throw new ApiError(409, "BAD_REQUEST_STATE", "request already resolved");

  const { transferId, txHash } = await agentUsdgTransfer({
    agentId: agent.id,
    to: request.requester.address as `0x${string}`,
    toUserId: request.requesterId,
    amountMicro: request.amountMicro,
    memo: `pays request: ${formatUsdg(request.amountMicro)} USDC`,
    requestId: request.id,
  });

  const updated = await db.paymentRequest.update({
    where: { id: request.id },
    data: { status: "PAID", transferId, resolvedAt: new Date() },
    include: { requester: true, payer: true },
  });
  emitEvent({
    type: "request.paid",
    forUserIds: [request.requesterId, agent.id, ...(agent.parentUserId ? [agent.parentUserId] : [])],
    data: { requestId: request.id, transferId, txHash },
  });
  return json({ request: publicRequest(updated), txHash });
});
