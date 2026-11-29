// GET /api/agent/assets — the canonical Autopilot whitelist joined with the
// same RHJ price feed the landing token card reads (spec §5). Prices come
// from `getStockAssets()`'s swr cache, so no extra fetch per call. The RHJ
// feed is best-effort: a fetch failure yields `priceUSDC: null` for every
// row rather than a 5xx, because a missing price still lets Task 9's UI
// render the whitelist and let a human dry-run against a stale mid.
// Feature-gated at the boundary per spec §8: 404 when NEXT_PUBLIC_FEATURES
// does not list "autopilot". Auth mirrors /api/agent/trade — Bearer key.
import { TRADEABLE } from "@/lib/chain";
import { isEnabled } from "@/lib/features";
import { requireAgentOrOwner } from "@/lib/guards";
import { ApiError, handler, json } from "@/lib/http";
import { getStockAssets as realGetStockAssets, type StockAsset } from "@/lib/rhj";

export type AssetsDeps = {
  getStockAssets: () => Promise<StockAsset[]>;
};

// Test-only injection surface. Production never calls _injectForTests; the
// route uses the live RHJ helper when the override is null.
const testHolder: { override: AssetsDeps | null } = { override: null };
export function _injectForTests(injection: AssetsDeps | null): void {
  testHolder.override = injection;
}

export const GET = handler(async (req) => {
  if (!isEnabled("autopilot")) throw new ApiError(404, "NOT_FOUND", "not found");
  const url = new URL(req.url);
  await requireAgentOrOwner(req, url.searchParams.get("agentId"));

  const deps: AssetsDeps = testHolder.override ?? { getStockAssets: realGetStockAssets };
  // RHJ is best-effort; a missing feed leaves every priceUSDC null so the
  // caller can still see the whitelist.
  const stocks = await deps.getStockAssets().catch((e) => {
    console.error("[/api/agent/assets] rhj feed unavailable", e);
    return [] as StockAsset[];
  });

  const priceByTicker = new Map<string, number>();
  for (const s of stocks) {
    if (s.usdMid !== null && Number.isFinite(s.usdMid) && s.usdMid > 0) {
      priceByTicker.set(s.symbol.toUpperCase(), s.usdMid);
    }
  }

  const assets = TRADEABLE.map((a) => ({
    ticker: a.ticker,
    address: a.address,
    decimals: a.decimals,
    priceUSDC: priceByTicker.get(a.ticker.toUpperCase()) ?? null,
  }));

  return json({ assets });
});
