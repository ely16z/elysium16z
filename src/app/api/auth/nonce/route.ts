import { z } from "zod";
import { handler, json, readJson, ApiError } from "@/lib/http";
import { issueNonce } from "@/lib/siwe";
import { buildLoginMessage } from "@/lib/messages";
import { clientIp, rateLimit } from "@/lib/rateLimit";
import { getAddress, isAddress } from "viem";

const Body = z.object({ address: z.string(), purpose: z.enum(["LOGIN", "CONFIRM"]).default("LOGIN") });

export const POST = handler(async (req) => {
  if (!rateLimit("auth", clientIp(req), 20, 60_000)) {
    throw new ApiError(429, "RATE_LIMITED", "too many requests");
  }
  const { address, purpose } = Body.parse(await readJson(req));
  if (!isAddress(address)) throw new ApiError(400, "BAD_ADDRESS", "not a valid EVM address");
  const nonce = await issueNonce(purpose);
  const issuedAt = new Date().toISOString();
  return json({
    nonce,
    issuedAt,
    ...(purpose === "LOGIN"
      ? { message: buildLoginMessage({ address: getAddress(address), nonce, issuedAt }) }
      : {}),
  });
});
