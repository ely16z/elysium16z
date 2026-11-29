// CoinGecko HYPE/USD quote (server-side only). Demo key optional; keyless
// fallback keeps working with lower rate limits. Ported/trimmed from WARDIAL.
import { fetchJson, swr } from "./cache";
import { env } from "./env";

const BASE = "https://api.coingecko.com/api/v3";

async function fetchEthUsd(): Promise<number> {
  const headers: Record<string, string> = env.geckoApiKey ? { "x-cg-demo-api-key": env.geckoApiKey } : {};
  const raw = (await fetchJson(`${BASE}/simple/price?ids=hyperliquid&vs_currencies=usd`, 7000, headers)) as {
    hyperliquid?: { usd?: number };
  };
  const usd = raw?.hyperliquid?.usd;
  if (typeof usd !== "number" || !Number.isFinite(usd) || usd <= 0) throw new Error("bad eth price");
  return usd;
}

/** null = unavailable; callers must render "—", never a fake number. */
export async function ethUsd(): Promise<number | null> {
  const hit = await swr("gecko:ethusd", 60_000, 30 * 60_000, fetchEthUsd);
  return hit ? hit.value : null;
}
