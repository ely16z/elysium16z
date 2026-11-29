// Server-side viem clients + the read-only RPC proxy policy. The browser and
// all server reads go through env.rpcUrl; the user's wallet talks to the
// public RPC directly and never to our proxy.
import { createPublicClient, http, type PublicClient } from "viem";
import { makeChain } from "./chain";
import { env } from "./env";

let cached: { url: string; client: PublicClient } | null = null;

export function publicClient(): PublicClient {
  const url = env.rpcUrl;
  if (!cached || cached.url !== url) {
    cached = {
      url,
      client: createPublicClient({
        chain: makeChain(url),
        transport: http(url, { retryCount: 2, timeout: 15_000 }),
      }),
    };
  }
  return cached.client;
}

export const ALLOWED_METHODS = new Set([
  "eth_call",
  "eth_getBalance",
  "eth_blockNumber",
  "eth_getTransactionReceipt",
  "eth_estimateGas",
  "eth_gasPrice",
  "eth_getTransactionCount",
  "eth_chainId",
  "eth_feeHistory",
]);

const MAX_BATCH = 10;

function allowedOne(item: unknown): boolean {
  return (
    !!item &&
    typeof item === "object" &&
    typeof (item as { method?: unknown }).method === "string" &&
    ALLOWED_METHODS.has((item as { method: string }).method)
  );
}

export function isAllowedRpc(body: unknown): boolean {
  if (Array.isArray(body)) {
    return body.length > 0 && body.length <= MAX_BATCH && body.every(allowedOne);
  }
  return allowedOne(body);
}
