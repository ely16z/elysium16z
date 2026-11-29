// Server-side SIWE-style verification and single-use nonces.
import { verifyMessage } from "viem";
import { db } from "./db";
import { randomToken } from "./secrets";

export const NONCE_TTL_MS = 5 * 60 * 1000;

export type NoncePurpose = "LOGIN" | "CONFIRM";

export async function issueNonce(purpose: NoncePurpose): Promise<string> {
  const nonce = randomToken(16);
  await db.siweNonce.create({
    data: { nonce, purpose, expiresAt: new Date(Date.now() + NONCE_TTL_MS) },
  });
  return nonce;
}

/** Atomically consume a nonce: true only for the first, unexpired, purpose-matching use. */
export async function consumeNonce(nonce: string, purpose: NoncePurpose): Promise<boolean> {
  const { count } = await db.siweNonce.updateMany({
    where: { nonce, purpose, usedAt: null, expiresAt: { gt: new Date() } },
    data: { usedAt: new Date() },
  });
  return count === 1;
}

export async function verifySignedMessage(a: {
  address: `0x${string}`;
  message: string;
  signature: `0x${string}`;
}): Promise<boolean> {
  try {
    return await verifyMessage({ address: a.address, message: a.message, signature: a.signature });
  } catch {
    return false;
  }
}
