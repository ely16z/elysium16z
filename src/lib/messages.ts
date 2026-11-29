// Pure message builders shared by server verification and the client signer.
// Client-safe: no node imports, no db. The exact text is part of the auth
// contract — the server rebuilds these strings and verifies signatures over
// them, so any edit here is a breaking change.
import { CHAIN_ID } from "./chain";

export function buildLoginMessage(a: { address: string; nonce: string; issuedAt: string }): string {
  return [
    "signet wants you to sign in with your wallet.",
    "",
    `Address: ${a.address}`,
    `Chain: ${CHAIN_ID}`,
    `Nonce: ${a.nonce}`,
    `Issued: ${a.issuedAt}`,
    "Purpose: login",
  ].join("\n");
}

export function buildConfirmMessage(a: {
  action: string;
  paramsDigest: string;
  nonce: string;
  issuedAt: string;
}): string {
  return [
    "signet action confirmation",
    "",
    `Action: ${a.action}`,
    `Params: ${a.paramsDigest}`,
    `Nonce: ${a.nonce}`,
    `Issued: ${a.issuedAt}`,
  ].join("\n");
}

/** Canonical JSON (sorted keys, no whitespace) — digest input for confirms. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}
