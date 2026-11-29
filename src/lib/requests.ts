// Shared payment-request operations used by both human and agent routes.
import type { User } from "@prisma/client";
import { db } from "./db";
import { emitEvent } from "./events";
import { ApiError } from "./http";
import { resolveRecipient } from "./recipients";
import { parseUsdg } from "./usdg";

export async function createRequest(p: {
  requester: User;
  from: string; // the user being asked to pay
  amount: string;
  memo?: string;
}) {
  const amountMicro = parseUsdg(p.amount);
  const { toUser: payer } = await resolveRecipient(p.from);
  if (!payer) throw new ApiError(404, "RECIPIENT_NOT_FOUND", "you can only request from Signet users");
  if (payer.id === p.requester.id) throw new ApiError(400, "SELF_REQUEST", "you cannot request from yourself");

  const request = await db.paymentRequest.create({
    data: {
      requesterId: p.requester.id,
      payerId: payer.id,
      amountMicro,
      memo: p.memo ?? null,
      status: "PENDING",
    },
    include: { requester: true, payer: true },
  });
  emitEvent({
    type: "request.created",
    forUserIds: [p.requester.id, payer.id, ...(payer.parentUserId ? [payer.parentUserId] : [])],
    data: { requestId: request.id, from: p.requester.username, amountMicro: amountMicro.toString(), memo: p.memo ?? null },
  });
  return request;
}

export async function dismissRequest(p: { id: string; payerId: string }) {
  const request = await db.paymentRequest.findUnique({ where: { id: p.id } });
  if (!request || request.payerId !== p.payerId) {
    throw new ApiError(404, "REQUEST_NOT_FOUND", "no such request to dismiss");
  }
  if (request.status !== "PENDING") throw new ApiError(409, "BAD_REQUEST_STATE", "request already resolved");
  const updated = await db.paymentRequest.update({
    where: { id: p.id },
    data: { status: "DISMISSED", resolvedAt: new Date() },
    include: { requester: true, payer: true },
  });
  emitEvent({
    type: "request.dismissed",
    forUserIds: [updated.requesterId, updated.payerId],
    data: { requestId: updated.id },
  });
  return updated;
}
