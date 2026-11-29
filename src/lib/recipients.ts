// Recipient resolution: "@username", "username", or a raw 0x address.
import { getAddress, isAddress } from "viem";
import type { User } from "@prisma/client";
import { db } from "./db";
import { ApiError } from "./http";

export type ResolvedRecipient = { toAddress: `0x${string}`; toUser: User | null };

export async function resolveRecipient(to: string): Promise<ResolvedRecipient> {
  const raw = to.trim();
  if (isAddress(raw)) {
    const addr = getAddress(raw);
    const user = await db.user.findUnique({ where: { address: addr } });
    return { toAddress: addr, toUser: user };
  }
  const username = raw.replace(/^@/, "").toLowerCase();
  if (!/^[a-z0-9_]{3,20}$/.test(username)) {
    throw new ApiError(400, "BAD_RECIPIENT", "recipient must be an @username or 0x address");
  }
  const user = await db.user.findUnique({ where: { username } });
  if (!user || user.revokedAt) {
    throw new ApiError(404, "RECIPIENT_NOT_FOUND", `no user @${username}`);
  }
  return { toAddress: user.address as `0x${string}`, toUser: user };
}
