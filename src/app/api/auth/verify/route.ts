import { z } from "zod";
import { getAddress, isAddress } from "viem";
import { db } from "@/lib/db";
import { ApiError, handler, json, readJson } from "@/lib/http";
import { buildLoginMessage } from "@/lib/messages";
import { clientIp, rateLimit } from "@/lib/rateLimit";
import { randomToken } from "@/lib/secrets";
import { publicUser } from "@/lib/serialize";
import { sessionCookieHeader, signSession } from "@/lib/session";
import { consumeNonce, verifySignedMessage } from "@/lib/siwe";

const Body = z.object({
  address: z.string(),
  message: z.string().max(2000),
  signature: z.string().regex(/^0x[0-9a-fA-F]+$/),
  username: z
    .string()
    .regex(/^[a-z0-9_]{3,20}$/, "3-20 chars: a-z, 0-9, _")
    .optional(),
});

export const POST = handler(async (req) => {
  if (!rateLimit("auth", clientIp(req), 20, 60_000)) {
    throw new ApiError(429, "RATE_LIMITED", "too many requests");
  }
  const body = Body.parse(await readJson(req));
  if (!isAddress(body.address)) throw new ApiError(400, "BAD_ADDRESS", "not a valid EVM address");
  const address = getAddress(body.address);

  // The message must be exactly what we would build from its own fields —
  // pull nonce/issuedAt out and rebuild to rule out doctored text.
  const nonce = body.message.match(/^Nonce: (.+)$/m)?.[1];
  const issuedAt = body.message.match(/^Issued: (.+)$/m)?.[1];
  if (!nonce || !issuedAt || body.message !== buildLoginMessage({ address, nonce, issuedAt })) {
    throw new ApiError(400, "BAD_MESSAGE", "login message is not in the expected format");
  }

  if (!(await verifySignedMessage({ address, message: body.message, signature: body.signature as `0x${string}` }))) {
    throw new ApiError(401, "BAD_SIGNATURE", "signature does not match the address");
  }

  let user = await db.user.findUnique({ where: { address } });
  if (user && user.type !== "HUMAN") {
    throw new ApiError(403, "AGENT_ADDRESS", "this address belongs to an agent wallet");
  }

  // Everything that can reject the request runs BEFORE the nonce is consumed,
  // so a missing or already-taken username costs the user an error message
  // rather than a fresh wallet signature. The nonce still gates the session:
  // no path below issues a cookie without consuming it first, so a replayed
  // signature can only ever re-earn the same error.
  if (!user) {
    if (!body.username) {
      return json({ needsUsername: true }, 200);
    }
    const taken = await db.user.findUnique({ where: { username: body.username } });
    if (taken) throw new ApiError(409, "USERNAME_TAKEN", `@${body.username} is taken`);
  }

  if (!(await consumeNonce(nonce, "LOGIN"))) {
    throw new ApiError(401, "NONCE_EXPIRED", "nonce already used or expired — request a new one");
  }

  if (!user) {
    try {
      user = await db.user.create({
        data: {
          type: "HUMAN",
          username: body.username!,
          address,
          avatarSeed: randomToken(8),
        },
      });
    } catch {
      // Lost a concurrent race for the same name between the check and here.
      throw new ApiError(409, "USERNAME_TAKEN", `@${body.username} is taken`);
    }
  }

  const token = signSession({ userId: user.id, address });
  return json(
    { user: publicUser(user) },
    { status: 200, headers: { "set-cookie": sessionCookieHeader(token) } },
  );
});
