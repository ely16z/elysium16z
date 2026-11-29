"use client";
// Client side of wallet-signed confirmations for sensitive actions
// (Signet's TOTP analog). Builds the exact message the server rebuilds.
import { buildConfirmMessage, canonicalJson } from "./messages";
import { utf8ToHex } from "./tx";
import type { Eip1193 } from "./wallet";

export type ConfirmProof = { nonce: string; issuedAt: string; signature: string };

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Ask the user's wallet to sign a confirmation for `action` over `params`.
 * The params object must be EXACTLY what the API route digests server-side.
 */
export async function walletConfirm(
  provider: Eip1193,
  address: string,
  action: string,
  params: unknown,
): Promise<ConfirmProof> {
  const nres = await fetch("/api/auth/nonce", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ address, purpose: "CONFIRM" }),
  });
  if (!nres.ok) throw new Error("could not get a confirmation nonce");
  const { nonce, issuedAt } = (await nres.json()) as { nonce: string; issuedAt: string };

  const message = buildConfirmMessage({
    action,
    paramsDigest: await sha256Hex(canonicalJson(params)),
    nonce,
    issuedAt,
  });
  const signature = (await provider.request({
    method: "personal_sign",
    params: [utf8ToHex(message), address],
  })) as string;
  return { nonce, issuedAt, signature };
}
