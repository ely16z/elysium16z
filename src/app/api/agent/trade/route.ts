// POST /api/agent/trade — Autopilot's only agent-facing write route.
// Feature-gated at the boundary per spec §8: 404 when NEXT_PUBLIC_FEATURES
// does not list "autopilot" (this same guard is what keeps the ingest side
// from ever seeing a SWAP row — spec §12). Auth is the existing agent
// Bearer key; humans use the flag-gated Autopilot tab to dry-run instead.
import { z } from "zod";
import { agentSwap, realSwapDeps, type AgentSwapParams, type AgentSwapResult, type SwapDeps } from "@/lib/agentSigner";
import * as autopilot from "@/lib/autopilot";
import { isEnabled } from "@/lib/features";
import { requireAgent, requireAgentOrOwner } from "@/lib/guards";
import { ApiError, handler, json, readJson } from "@/lib/http";
import { rateLimit } from "@/lib/rateLimit";
import { makeQuoteClient, type QuoteClient } from "@/lib/uniswap";
import { spent24h } from "@/lib/spend";
import { txUrl } from "@/lib/format";

const Body = z.object({
  asset: z.string().min(1).max(16),
  side: z.enum(["buy", "sell"]),
  amountUSDC: z.string().optional(),
  amountAsset: z.string().optional(),
  slippageBps: z.number().int().min(0).max(500).optional(),
});

// Test-only injection surface. Production never calls _injectForTests; the
// route uses live clients (makeQuoteClient() + realSwapDeps) when the
// override is null. Kept explicit so a grep for _inject shows every test
// call site.
type Injection = { quoter: QuoteClient; swapDeps: SwapDeps } | null;
const testHolder: { override: Injection } = { override: null };
export function _injectForTests(injection: Injection): void {
  testHolder.override = injection;
}

function serializeQuote(q: import("@/lib/uniswap").Quote) {
  return {
    amountOut: q.amountOut.toString(),
    feeTier: q.feeTier,
    blockNumber: q.blockNumber.toString(),
  };
}

export const POST = handler(async (req) => {
  if (!isEnabled("autopilot")) throw new ApiError(404, "NOT_FOUND", "not found");

  const url = new URL(req.url);
  const isDryRun = url.searchParams.get("dryRun") === "1";
  // Dry-run has no side effects — the flag-gated Autopilot tab uses it from
  // the owner's browser (no API key on the client). Signed trades still need
  // agent Bearer auth. Rate-limit both paths on the agent id we resolve.
  const { agent } = isDryRun
    ? await requireAgentOrOwner(req, url.searchParams.get("agentId"))
    : await requireAgent(req);
  if (!rateLimit("agent-trade", agent.id, 30, 60_000)) {
    throw new ApiError(429, "RATE_LIMITED", "too many trades — slow down");
  }
  const body = Body.parse(await readJson(req));

  // Resolve the ticker BEFORE parsing amountAsset — the asset's decimals
  // decide how the caller's decimal string maps to base units.
  const asset = autopilot.resolveAsset(body.asset);

  const amountUSDC =
    body.amountUSDC !== undefined ? autopilot.parseTokenAmount(body.amountUSDC, autopilot.USDC_MICRO_DECIMALS) : undefined;
  const amountAsset =
    body.amountAsset !== undefined ? autopilot.parseTokenAmount(body.amountAsset, asset.decimals) : undefined;

  const input: autopilot.PrepareInput = {
    asset: asset.ticker,
    side: body.side,
    amountUSDC,
    amountAsset,
    slippageBps: body.slippageBps,
  };

  const inject = testHolder.override;
  const quoter: QuoteClient = inject?.quoter ?? makeQuoteClient();
  const swapDeps: SwapDeps = inject?.swapDeps ?? realSwapDeps;

  if (isDryRun) {
    const spent = await spent24h(agent.id);
    const preview = await autopilot.dryRun(input, { agent, quoter, spent24h: spent });
    return json({
      quote: serializeQuote(preview.quote),
      feeTier: preview.feeTier,
      amountOutMinimum: preview.amountOutMinimum.toString(),
      slippageBps: preview.slippageBps,
      capHeadroom: preview.capHeadroom.toString(),
      gasEstimate: preview.gasEstimate?.toString() ?? null,
    });
  }

  const prep = await autopilot.prepare(input, { agent, quoter });
  const result = await autopilot.execute(prep, {
    agent,
    quoter,
    signer: (params: AgentSwapParams): Promise<AgentSwapResult> => agentSwap(params, swapDeps),
  });

  return json(
    {
      transferId: result.transferId,
      txHash: result.txHash,
      explorer: txUrl(result.txHash),
      quote: serializeQuote(result.quote),
      feeTier: result.feeTier,
      slippageBps: result.slippageBps,
      amountOutMinimum: result.amountOutMinimum.toString(),
      outputAmountMicro: result.outputAmountMicro?.toString() ?? null,
    },
    201,
  );
});
