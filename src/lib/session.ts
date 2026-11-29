// Compact HMAC-signed session tokens in an httpOnly cookie. Payload is
// base64url(JSON{userId,address,exp}) + "." + base64url(HMAC-SHA256).
import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "./env";

export const SESSION_COOKIE = "sig_session";
export const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

export type SessionPayload = { userId: string; address: string };

function sig(payloadB64: string): string {
  return createHmac("sha256", env.sessionSecret).update(payloadB64).digest("base64url");
}

export function signSession(p: SessionPayload): string {
  const payload = Buffer.from(
    JSON.stringify({ ...p, exp: Date.now() + SESSION_TTL_MS }),
  ).toString("base64url");
  return `${payload}.${sig(payload)}`;
}

export function verifySession(token: string): SessionPayload | null {
  const [payload, mac] = token.split(".");
  if (!payload || !mac) return null;
  const expected = sig(payload);
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString()) as SessionPayload & { exp: number };
    if (typeof data.exp !== "number" || data.exp < Date.now()) return null;
    if (typeof data.userId !== "string" || typeof data.address !== "string") return null;
    return { userId: data.userId, address: data.address };
  } catch {
    return null;
  }
}

export function sessionCookieHeader(token: string): string {
  const secure = env.siteUrl.startsWith("https") ? "; Secure" : "";
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL_MS / 1000}${secure}`;
}

export function clearSessionCookieHeader(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}
