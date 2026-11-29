import { env } from "@/lib/env";
import { handler, json, readJson, ApiError } from "@/lib/http";
import { clientIp, rateLimit } from "@/lib/rateLimit";
import { isAllowedRpc } from "@/lib/rpc";

// Same-origin READ-ONLY JSON-RPC proxy. The browser never learns the RPC URL
// and can never submit transactions through us — writes go via the wallet.
export const POST = handler(async (req) => {
  if (!rateLimit("rpc", clientIp(req), 240, 60_000)) {
    throw new ApiError(429, "RATE_LIMITED", "too many requests");
  }
  const body = await readJson(req);
  if (!isAllowedRpc(body)) {
    throw new ApiError(403, "METHOD_NOT_ALLOWED", "method not allowed through the proxy");
  }
  const upstream = await fetch(env.rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  return json(await upstream.json(), upstream.status);
});
