// Request guards: cookie-session humans, Bearer-key agents, and wallet-signed
// confirmations for sensitive human actions (Signet's TOTP analog).
import { createHash } from "node:crypto";
import type { User } from "@prisma/client";
import { db } from "./db";
import { env } from "./env";
import { ApiError } from "./http";
import { buildConfirmMessage, canonicalJson } from "./messages";
import { hashApiKey } from "./secrets";
import { SESSION_COOKIE, verifySession, type SessionPayload } from "./session";
import { consumeNonce, verifySignedMessage } from "./siwe";

export type HumanCtx = { user: User; session: SessionPayload };
export type AgentCtx = { agent: User; owner: User };

export function readSession(req: Request): SessionPayload | null {
  const cookie = req.headers.get("cookie") ?? "";
  const match = cookie.match(new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([^;]+)`));
  if (!match) return null;
  return verifySession(match[1]);
}

export async function requireHuman(req: Request): Promise<HumanCtx> {
  const session = readSession(req);
  if (!session) throw new ApiError(401, "UNAUTHENTICATED", "sign in with your wallet");
  const user = await db.user.findUnique({ where: { id: session.userId } });
  if (!user || user.type !== "HUMAN") {
    throw new ApiError(401, "UNAUTHENTICATED", "sign in with your wallet");
  }
  return { user, session };
}

export async function requireAgent(req: Request): Promise<AgentCtx> {
  const auth = req.headers.get("authorization") ?? "";
  const key = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!key) throw new ApiError(401, "UNAUTHENTICATED", "missing Bearer API key");
  const agent = await db.user.findUnique({ where: { apiKeyHash: hashApiKey(key) } });
  if (!agent || agent.type !== "AGENT" || agent.revokedAt) {
    throw new ApiError(401, "UNAUTHENTICATED", "invalid API key");
  }
  const owner = agent.parentUserId ? await db.user.findUnique({ where: { id: agent.parentUserId } }) : null;
  if (!owner) throw new ApiError(401, "UNAUTHENTICATED", "agent has no owner");
  return { agent, owner };
}

/** Human-only route hit with an agent key → explicit HUMAN_ONLY (agentpay's requireHuman). */
export function rejectAgentBearer(req: Request): void {
  const auth = req.headers.get("authorization") ?? "";
  // Read the configured prefix rather than hardcoding it, so changing
  // API_KEY_PREFIX cannot silently stop this guard from firing.
  if (auth.startsWith(`Bearer ${env.apiKeyPrefix}`)) {
    throw new ApiError(403, "HUMAN_ONLY", "this endpoint is for humans; agents cannot call it");
  }
}

/**
 * Dual-audience guard for Autopilot read/preview routes (spec §5): the agent
 * itself with its Bearer key, or its human owner with a session cookie plus
 * `?agentId=` in the URL. The owner path is what the flag-gated Autopilot tab
 * uses — the human never sees the API key after registration, so it can only
 * dry-run / read holdings by proving session ownership of the agent. With
 * no credential at all, returns 401 so the existing "no key → 401" contract
 * on the agent routes is preserved.
 */
export async function requireAgentOrOwner(
  req: Request,
  agentId: string | null,
): Promise<AgentCtx> {
  const auth = req.headers.get("authorization") ?? "";
  if (auth.startsWith("Bearer ")) return requireAgent(req);
  const session = readSession(req);
  if (!session) throw new ApiError(401, "UNAUTHENTICATED", "sign in or send a Bearer API key");
  if (!agentId) {
    throw new ApiError(400, "AGENT_ID_REQUIRED", "agentId query parameter required for session auth");
  }
  const { user } = await requireHuman(req);
  const agent = await db.user.findUnique({ where: { id: agentId } });
  if (!agent || agent.type !== "AGENT" || agent.parentUserId !== user.id) {
    throw new ApiError(404, "AGENT_NOT_FOUND", "no such agent on your account");
  }
  return { agent, owner: user };
}

export type ConfirmProof = { nonce: string; issuedAt: string; signature: `0x${string}` };

export function paramsDigest(params: unknown): string {
  return createHash("sha256").update(canonicalJson(params)).digest("hex");
}

/**
 * Verify a wallet-signed confirmation for a sensitive action. The client
 * signed buildConfirmMessage({action, paramsDigest, nonce, issuedAt}) with the
 * session wallet; the nonce is single-use with purpose CONFIRM.
 */
export async function verifyConfirm(a: {
  session: SessionPayload;
  confirm: ConfirmProof | undefined;
  action: string;
  params: unknown;
}): Promise<void> {
  if (!a.confirm) {
    throw new ApiError(428, "CONFIRM_REQUIRED", "this action needs a wallet-signed confirmation", {
      action: a.action,
      paramsDigest: paramsDigest(a.params),
    });
  }
  const message = buildConfirmMessage({
    action: a.action,
    paramsDigest: paramsDigest(a.params),
    nonce: a.confirm.nonce,
    issuedAt: a.confirm.issuedAt,
  });
  const ok = await verifySignedMessage({
    address: a.session.address as `0x${string}`,
    message,
    signature: a.confirm.signature,
  });
  if (!ok) throw new ApiError(403, "CONFIRM_INVALID", "confirmation signature does not match");
  if (!(await consumeNonce(a.confirm.nonce, "CONFIRM"))) {
    throw new ApiError(403, "CONFIRM_EXPIRED", "confirmation nonce is used or expired");
  }
}
