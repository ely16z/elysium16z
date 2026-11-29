// Public serializers — the only shapes that leave the API. Secrets
// (encPrivKey, apiKeyHash, encSecret) never pass through here.
import type { PaymentRequest, Transfer, User } from "@prisma/client";

export function publicUser(u: User) {
  return {
    id: u.id,
    type: u.type as "HUMAN" | "AGENT",
    username: u.username,
    address: u.address,
    avatarSeed: u.avatarSeed,
    createdAt: u.createdAt.toISOString(),
    sealsPublic: u.sealsPublic,
    ...(u.type === "AGENT"
      ? {
          parentUserId: u.parentUserId,
          perTxLimit: u.perTxLimit?.toString() ?? null,
          dailyLimit: u.dailyLimit?.toString() ?? null,
          paused: u.paused,
          revoked: u.revokedAt !== null,
        }
      : {}),
  };
}

export function publicTransfer(t: Transfer & { fromUser?: User | null; toUser?: User | null }) {
  return {
    id: t.id,
    kind: t.kind,
    from: t.fromUser ? { username: t.fromUser.username, avatarSeed: t.fromUser.avatarSeed, type: t.fromUser.type } : null,
    to: t.toUser ? { username: t.toUser.username, avatarSeed: t.toUser.avatarSeed, type: t.toUser.type } : null,
    fromAddress: t.fromAddress,
    toAddress: t.toAddress,
    amountMicro: t.amountMicro.toString(),
    token: t.token,
    memo: t.memo,
    status: t.status,
    txHash: t.txHash,
    blockNumber: t.blockNumber?.toString() ?? null,
    requestId: t.requestId,
    createdAt: t.createdAt.toISOString(),
    confirmedAt: t.confirmedAt?.toISOString() ?? null,
    // Autopilot (spec §4). Non-SWAP rows leave every field null.
    outputToken: t.outputToken,
    outputAmountMicro: t.outputAmountMicro?.toString() ?? null,
    quoteAmountOut: t.quoteAmountOut?.toString() ?? null,
    feeTierBps: t.feeTierBps,
  };
}

export function publicRequest(r: PaymentRequest & { requester?: User; payer?: User }) {
  return {
    id: r.id,
    requester: r.requester ? { id: r.requester.id, username: r.requester.username, avatarSeed: r.requester.avatarSeed, address: r.requester.address } : undefined,
    payer: r.payer ? { id: r.payer.id, username: r.payer.username, avatarSeed: r.payer.avatarSeed, address: r.payer.address } : undefined,
    amountMicro: r.amountMicro.toString(),
    memo: r.memo,
    status: r.status,
    transferId: r.transferId,
    createdAt: r.createdAt.toISOString(),
    resolvedAt: r.resolvedAt?.toISOString() ?? null,
  };
}
