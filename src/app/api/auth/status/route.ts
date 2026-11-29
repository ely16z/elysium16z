import { getAddress, isAddress } from "viem";
import { db } from "@/lib/db";
import { ApiError, handler, json } from "@/lib/http";
import { clientIp, rateLimit } from "@/lib/rateLimit";

export const USERNAME_RE = /^[a-z0-9_]{3,20}$/;
export const USERNAME_RULE = "3–20 characters: a–z, 0–9, _";

// Signature-free pre-check for onboarding: is this wallet already registered,
// and is this @username free? Read-only and side-effect-free, so the UI can
// answer both questions BEFORE asking anyone to sign anything. Usernames are
// public by design (you pay people by @name), same as /api/users/search.
export const GET = handler(async (req) => {
  if (!rateLimit("auth-status", clientIp(req), 60, 60_000)) {
    throw new ApiError(429, "RATE_LIMITED", "too many requests");
  }
  const params = new URL(req.url).searchParams;
  const address = params.get("address");
  const username = params.get("username")?.trim().replace(/^@/, "").toLowerCase();
  if (!address && !username) {
    throw new ApiError(400, "BAD_REQUEST", "pass address, username, or both");
  }

  const out: {
    known?: boolean;
    username?: string;
    usernameAvailable?: boolean;
    usernameError?: string;
  } = {};

  if (address) {
    if (!isAddress(address)) throw new ApiError(400, "BAD_ADDRESS", "not a valid EVM address");
    const user = await db.user.findUnique({ where: { address: getAddress(address) } });
    out.known = user !== null && user.type === "HUMAN";
    if (out.known && user) out.username = user.username;
  }

  if (username !== undefined) {
    if (!USERNAME_RE.test(username)) {
      out.usernameAvailable = false;
      out.usernameError = USERNAME_RULE;
    } else {
      out.usernameAvailable = (await db.user.findUnique({ where: { username } })) === null;
    }
  }

  return json(out);
});
