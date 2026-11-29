import { env } from "@/lib/env";
import { z } from "zod";
import { db } from "@/lib/db";
import { emitEvent } from "@/lib/events";
import { rejectAgentBearer, requireHuman } from "@/lib/guards";
import { ApiError, handler, json, readJson } from "@/lib/http";
import { resolveRecipient } from "@/lib/recipients";
import { publicTransfer } from "@/lib/serialize";
import { parseUsdg } from "@/lib/usdg";
import { verifyEthTransferTx, verifyTopupTx, verifyUsdgTransferTx } from "@/lib/verifyTransfer";

const Body = z.object({
  txHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/).transform((hash) => hash.toLowerCase()),
  to: z.string(),
  amount: z.string(), // USDC decimal string, or wei string when token is HYPE
  token: z.enum(["USDC", "HYPE"]).default("USDC"),
  kind: z.enum(["SEND", "FUND", "GAS_FUND", "TOPUP"]).default("SEND"),
  memo: z.string().max(280).optional(),
  requestId: z.string().optional(),
  minOutMicro: z.string().regex(/^[1-9]\d{0,38}$/).optional(), // TOPUP only: the swap's guarded minimum
});

// Record a wallet-signed transfer AFTER verifying it on-chain. The client's
// claim is recomputed and checked against the receipt before anything is
// written to the ledger.
export const POST = handler(async (req) => {
  rejectAgentBearer(req);
  const { user } = await requireHuman(req);
  const body = Body.parse(await readJson(req));

  // Idempotency on txHash.
  const existing = await db.transfer.findUnique({
    where: { txHash: body.txHash },
    include: { fromUser: true, toUser: true },
  });
  if (existing) return json({ transfer: publicTransfer(existing) });

  const from = user.address as `0x${string}`;

  if (body.kind === "TOPUP") {
    if (env.chainMode !== "mainnet") throw new ApiError(409, "NO_ROUTE", "Swap top-ups require Elysium Mainnet.");
    if (!body.minOutMicro) throw new ApiError(400, "BAD_REQUEST", "TOPUP needs minOutMicro");
    const topup = await verifyTopupTx({
      txHash: body.txHash as `0x${string}`,
      recipient: from,
      minOutMicro: BigInt(body.minOutMicro),
    });
    if (!topup.ok) throw new ApiError(422, "TX_MISMATCH", `on-chain verification failed: ${topup.reason}`);
    const transfer = await db.transfer.create({
      data: {
        kind: "TOPUP",
        fromUserId: user.id,
        toUserId: user.id,
        fromAddress: from,
        toAddress: from,
        amountMicro: topup.amountMicro,
        token: "USDC",
        memo: body.memo ?? "HYPE → USDC top-up",
        status: "CONFIRMED",
        txHash: body.txHash,
        blockNumber: topup.blockNumber,
        confirmedAt: new Date(),
      },
      include: { fromUser: true, toUser: true },
    });
    emitEvent({
      type: "transfer.confirmed",
      forUserIds: [user.id],
      data: { transferId: transfer.id, txHash: body.txHash, amountMicro: topup.amountMicro.toString(), kind: "TOPUP" },
    });
    return json({ transfer: publicTransfer(transfer) }, 201);
  }

  const { toAddress, toUser } = await resolveRecipient(body.to);

  if (body.kind === "GAS_FUND" && body.token !== "HYPE") {
    throw new ApiError(400, "BAD_REQUEST", "GAS_FUND records an HYPE transfer");
  }
  if (body.kind !== "GAS_FUND" && body.token !== "USDC") {
    throw new ApiError(400, "BAD_REQUEST", "only GAS_FUND may record HYPE");
  }
  if (body.kind === "FUND" || body.kind === "GAS_FUND") {
    if (!toUser || toUser.type !== "AGENT" || toUser.parentUserId !== user.id) {
      throw new ApiError(403, "NOT_YOUR_AGENT", "funding target must be one of your own agents");
    }
  }

  const amountMicro = body.token === "USDC" ? parseUsdg(body.amount) : BigInt(body.amount);
  const verdict =
    body.token === "USDC"
      ? await verifyUsdgTransferTx({
          txHash: body.txHash as `0x${string}`,
          expectedFrom: from,
          expectedTo: toAddress,
          expectedAmountMicro: amountMicro,
        })
      : await verifyEthTransferTx({
          txHash: body.txHash as `0x${string}`,
          expectedFrom: from,
          expectedTo: toAddress,
          expectedWei: amountMicro,
        });
  if (!verdict.ok) throw new ApiError(422, "TX_MISMATCH", `on-chain verification failed: ${verdict.reason}`);

  let requestRow = null;
  if (body.requestId) {
    requestRow = await db.paymentRequest.findUnique({ where: { id: body.requestId } });
    if (!requestRow || requestRow.status !== "PENDING" || requestRow.payerId !== user.id) {
      throw new ApiError(409, "BAD_REQUEST_STATE", "payment request is missing, resolved, or not yours to pay");
    }
    if (!toUser || toUser.id !== requestRow.requesterId || amountMicro !== requestRow.amountMicro) {
      throw new ApiError(409, "REQUEST_MISMATCH", "payment does not match the request's recipient and amount");
    }
  }

  const transfer = await db.transfer.create({
    data: {
      kind: body.kind,
      fromUserId: user.id,
      toUserId: toUser?.id ?? null,
      fromAddress: from,
      toAddress,
      amountMicro,
      token: body.token,
      memo: body.memo ?? null,
      status: "CONFIRMED",
      txHash: body.txHash,
      blockNumber: verdict.blockNumber,
      requestId: body.requestId ?? null,
      confirmedAt: new Date(),
    },
    include: { fromUser: true, toUser: true },
  });

  if (requestRow) {
    await db.paymentRequest.update({
      where: { id: requestRow.id },
      data: { status: "PAID", transferId: transfer.id, resolvedAt: new Date() },
    });
    emitEvent({
      type: "request.paid",
      forUserIds: [requestRow.requesterId, requestRow.payerId],
      data: { requestId: requestRow.id, transferId: transfer.id },
    });
  }

  emitEvent({
    type: "transfer.confirmed",
    forUserIds: [user.id, ...(toUser ? [toUser.id, ...(toUser.parentUserId ? [toUser.parentUserId] : [])] : [])],
    data: { transferId: transfer.id, txHash: body.txHash, amountMicro: amountMicro.toString(), kind: body.kind },
  });
  if (toUser) {
    emitEvent({
      type: "transfer.received",
      forUserIds: [toUser.id, ...(toUser.parentUserId ? [toUser.parentUserId] : [])],
      data: { transferId: transfer.id, from: user.username, amountMicro: amountMicro.toString() },
    });
  }

  return json({ transfer: publicTransfer(transfer) }, 201);
});
