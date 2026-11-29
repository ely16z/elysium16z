"use client";
// The flag-gated Autopilot tab on the agent detail page (spec §3). Three
// panels stacked in a single column:
//   1. Holdings — mark-to-market table of the agent's USDC + whitelisted stock
//      balances, read live via /api/agent/holdings (session-authed for the
//      owner viewing this page; see requireAgentOrOwner in guards.ts).
//   2. Dry-run — the owner previews a hypothetical swap with no signing. The
//      form hits /api/agent/trade?dryRun=1 which returns quote + slippage +
//      cap headroom, but never touches the agent's key.
//   3. Trade log — the same ActivityFeed used on /home, filtered to SWAP
//      transfers this agent is either side of, via /api/transactions with
//      the new kind + agentId filter (see the route for the auth story).
// Every network read is scoped to the passed-in `agent.id`; the tab renders
// nothing on its own (`isEnabled("autopilot")` is checked one level up).
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ActivityFeed } from "@/components/ActivityFeed";
import { Button } from "@/components/Button";
import { Field } from "@/components/Field";
import { Glass } from "@/components/Glass";
import { useToast } from "@/components/Toast";
import { getJson, postJson, type ActivityItem, type AgentRow, type TransferRow } from "@/lib/apiTypes";
import { TRADEABLE, USDC_DECIMALS } from "@/lib/chain";

type Holding = { ticker: string; address: string; amount: string; valueUSDC: number | null };
type Asset = { ticker: string; address: string; decimals: number; priceUSDC: number | null };

type QuoteResp = {
  quote: { amountOut: string; feeTier: number; blockNumber: string };
  feeTier: number;
  amountOutMinimum: string;
  slippageBps: number;
  capHeadroom: string;
  gasEstimate: string | null;
};

type Side = "buy" | "sell";

function decimalsFor(ticker: string): number {
  if (ticker === "USDC") return USDC_DECIMALS;
  const asset = TRADEABLE.find((a) => a.ticker === ticker);
  return asset?.decimals ?? 18;
}

function formatBaseUnits(raw: string, decimals: number, maxFrac = 6): string {
  const n = Number(raw) / 10 ** decimals; // display only — never money math (spec §6).
  return n.toLocaleString("en-US", { maximumFractionDigits: maxFrac });
}

function HoldingsCard({
  address,
  holdings,
  assets,
  loading,
  onRefresh,
}: {
  address: string;
  holdings: Holding[];
  assets: Asset[];
  loading: boolean;
  onRefresh: () => void;
}) {
  const priceMap = new Map(assets.map((a) => [a.ticker.toUpperCase(), a.priceUSDC]));
  // Show USDC first, then every held stock, then the rest of the whitelist at 0.
  const heldTickers = new Set(holdings.map((h) => h.ticker));
  const zeroFills: Holding[] = TRADEABLE.filter((a) => !heldTickers.has(a.ticker)).map((a) => ({
    ticker: a.ticker,
    address: a.address,
    amount: "0",
    valueUSDC: null,
  }));
  const rows = [...holdings, ...zeroFills];
  const total = rows.reduce((acc, r) => acc + (r.valueUSDC ?? 0), 0);
  return (
    <Glass pad={false} className="px-5 py-2">
      <div className="flex items-center justify-between border-b border-(--glass-border) py-3">
        <h2 className="text-xs font-medium uppercase tracking-[0.14em] text-(--ink-dim)">Holdings</h2>
        <button
          className="cursor-pointer text-xs text-(--ink-faint) transition-colors hover:text-(--ink-dim) disabled:opacity-50"
          onClick={onRefresh}
          disabled={loading}
        >
          {loading ? "loading…" : "refresh"}
        </button>
      </div>
      {loading && rows.length === 0 ? (
        <div className="space-y-3 py-4">
          {[0, 1, 2].map((i) => (
            <div key={i} className="shimmer h-9 w-full" />
          ))}
        </div>
      ) : rows.length === 0 ? (
        <p className="py-8 text-center text-sm text-(--ink-dim)">
          No tradeable assets on the whitelist yet — nothing to hold.
        </p>
      ) : (
        <div className="divide-y divide-[rgba(255,255,255,0.05)]">
          {rows.map((h) => {
            const price = priceMap.get(h.ticker.toUpperCase());
            const decimals = h.ticker === "USDC" ? USDC_DECIMALS : decimalsFor(h.ticker);
            return (
              <div key={h.ticker} className="flex items-center justify-between py-3 text-sm">
                <div>
                  <p className="font-[family-name:var(--font-mono)] font-semibold text-(--cyan)">{h.ticker}</p>
                  <p className="mt-0.5 text-[11px] text-(--ink-faint)">
                    {price !== null && price !== undefined ? `$${price.toFixed(2)} mid` : "no price"}
                  </p>
                </div>
                <div className="text-right">
                  <p className="font-[family-name:var(--font-mono)]">
                    {formatBaseUnits(h.amount, decimals)}
                  </p>
                  <p className="mt-0.5 text-[11px] text-(--ink-faint)">
                    {h.valueUSDC !== null ? `≈ ${h.valueUSDC.toFixed(2)} USDC` : "—"}
                  </p>
                </div>
              </div>
            );
          })}
          <div className="flex items-center justify-between py-3 text-xs text-(--ink-dim)">
            <span>Marked to market</span>
            <span className="font-[family-name:var(--font-mono)]">≈ {total.toFixed(2)} USDC</span>
          </div>
        </div>
      )}
      <p className="border-t border-(--glass-border) py-2 text-[11px] text-(--ink-faint)">
        chain-read for {address.slice(0, 6)}…{address.slice(-4)}; prices from RHJ, best-effort
      </p>
    </Glass>
  );
}

function DryRunCard({ agentId }: { agentId: string }) {
  const { toast } = useToast();
  const [ticker, setTicker] = useState<string>(TRADEABLE[0]?.ticker ?? "");
  const [side, setSide] = useState<Side>("buy");
  const [amount, setAmount] = useState("");
  const [slippageBps, setSlippageBps] = useState("200");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<QuoteResp | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (!ticker) {
      setError("no whitelisted assets to trade");
      return;
    }
    if (!amount.trim()) {
      setError("enter an amount");
      return;
    }
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const body: Record<string, unknown> = { asset: ticker, side, slippageBps: Number(slippageBps) || undefined };
      if (side === "buy") body.amountUSDC = amount;
      else body.amountAsset = amount;
      const q = await postJson<QuoteResp>(`/api/agent/trade?dryRun=1&agentId=${encodeURIComponent(agentId)}`, body);
      setResult(q);
    } catch (e) {
      const msg = (e as Error).message || "quote failed";
      setError(msg);
      toast(msg, "err");
    } finally {
      setBusy(false);
    }
  }

  const assetDp = decimalsFor(ticker);
  const outputDp = side === "buy" ? assetDp : USDC_DECIMALS;
  const inputSuffix = side === "buy" ? "USDC" : ticker;
  const inputHint =
    side === "buy" ? "USDC you would spend" : `${ticker || "asset"} you would sell`;

  return (
    <Glass>
      <div className="flex items-center justify-between">
        <h2 className="text-xs font-medium uppercase tracking-[0.14em] text-(--ink-dim)">Dry-run trade</h2>
        <span className="text-[11px] text-(--ink-faint)">preview only — no signing</span>
      </div>
      {TRADEABLE.length === 0 ? (
        <p className="mt-4 text-sm text-(--ink-dim)">
          The tradeable whitelist is empty on this deploy. Populate <code className="text-(--ink)">TRADEABLE</code> in{" "}
          <code className="text-(--ink)">src/lib/chain.ts</code> before a dry-run can quote.
        </p>
      ) : (
        <div className="mt-3 space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium tracking-wide text-(--ink-dim)">Asset</span>
              <select
                className="w-full rounded-xl border border-(--glass-border) bg-[rgba(255,255,255,0.04)] px-3.5 py-2.5 text-sm text-(--ink) focus:border-[rgba(94,234,212,0.5)] focus:bg-[rgba(255,255,255,0.06)]"
                value={ticker}
                onChange={(e) => setTicker(e.target.value)}
              >
                {TRADEABLE.map((a) => (
                  <option key={a.ticker} value={a.ticker}>
                    {a.ticker}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium tracking-wide text-(--ink-dim)">Side</span>
              <select
                className="w-full rounded-xl border border-(--glass-border) bg-[rgba(255,255,255,0.04)] px-3.5 py-2.5 text-sm text-(--ink) focus:border-[rgba(94,234,212,0.5)] focus:bg-[rgba(255,255,255,0.06)]"
                value={side}
                onChange={(e) => setSide(e.target.value as Side)}
              >
                <option value="buy">Buy (spend USDC)</option>
                <option value="sell">Sell (spend {ticker || "asset"})</option>
              </select>
            </label>
          </div>
          <Field
            label="Amount in"
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            suffix={inputSuffix}
            hint={inputHint}
          />
          <Field
            label="Slippage cap (bps)"
            inputMode="numeric"
            value={slippageBps}
            onChange={(e) => setSlippageBps(e.target.value)}
            suffix="bps"
            hint="200 bps = 2%, max 500 (spec §5)"
          />
          <Button variant="ghost" className="w-full" onClick={() => void submit()} loading={busy}>
            Preview trade
          </Button>
          {error && <p className="text-xs text-(--danger)">{error}</p>}
          {result && (
            <div className="mt-3 space-y-1.5 rounded-xl border border-(--glass-border) bg-[rgba(255,255,255,0.03)] p-3.5 text-sm">
              <div className="flex justify-between">
                <span className="text-(--ink-dim)">quote</span>
                <span className="font-[family-name:var(--font-mono)]">
                  {formatBaseUnits(result.quote.amountOut, outputDp)} {side === "buy" ? ticker : "USDC"}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-(--ink-dim)">min out (after slippage)</span>
                <span className="font-[family-name:var(--font-mono)]">
                  {formatBaseUnits(result.amountOutMinimum, outputDp)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-(--ink-dim)">fee tier</span>
                <span className="font-[family-name:var(--font-mono)]">
                  {result.feeTier / 100}bp · {result.slippageBps}bps slippage
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-(--ink-dim)">daily cap headroom</span>
                <span className="font-[family-name:var(--font-mono)]">
                  {formatBaseUnits(result.capHeadroom, USDC_DECIMALS)} USDC
                </span>
              </div>
              {result.gasEstimate && (
                <div className="flex justify-between">
                  <span className="text-(--ink-dim)">gas estimate</span>
                  <span className="font-[family-name:var(--font-mono)]">{result.gasEstimate}</span>
                </div>
              )}
            </div>
          )}
          <p className="text-[11px] text-(--ink-faint)">
            The agent uses <code>POST /api/agent/trade</code> with its Bearer key to actually sign. See{" "}
            <Link href="/skill" className="text-(--cyan) hover:opacity-80">
              skill docs
            </Link>{" "}
            for the shape.
          </p>
        </div>
      )}
    </Glass>
  );
}

export function AutopilotTab({ agent, ownerUsername }: { agent: AgentRow; ownerUsername: string }) {
  const { toast } = useToast();
  const [holdings, setHoldings] = useState<Holding[]>([]);
  const [address, setAddress] = useState<string>(agent.address);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [trades, setTrades] = useState<TransferRow[]>([]);
  const [holdingsLoading, setHoldingsLoading] = useState(true);
  const [tradesLoading, setTradesLoading] = useState(true);
  const [nextCursor, setNextCursor] = useState<string | null>(null);

  const loadHoldings = useCallback(async () => {
    setHoldingsLoading(true);
    try {
      const q = `?agentId=${encodeURIComponent(agent.id)}`;
      const [h, a] = await Promise.all([
        getJson<{ address: string; holdings: Holding[] }>(`/api/agent/holdings${q}`),
        getJson<{ assets: Asset[] }>(`/api/agent/assets${q}`),
      ]);
      setHoldings(h.holdings);
      setAddress(h.address);
      setAssets(a.assets);
    } catch (e) {
      toast((e as Error).message, "err");
    } finally {
      setHoldingsLoading(false);
    }
  }, [agent.id, toast]);

  const loadTrades = useCallback(
    async (cursor?: string | null) => {
      setTradesLoading(true);
      try {
        const params = new URLSearchParams({ agentId: agent.id, kind: "SWAP", limit: "25" });
        if (cursor) params.set("cursor", cursor);
        const r = await getJson<{ transactions: TransferRow[]; nextCursor: string | null }>(
          `/api/transactions?${params.toString()}`,
        );
        setTrades((prev) => (cursor ? [...prev, ...r.transactions] : r.transactions));
        setNextCursor(r.nextCursor);
      } catch (e) {
        toast((e as Error).message, "err");
      } finally {
        setTradesLoading(false);
      }
    },
    [agent.id, toast],
  );

  useEffect(() => {
    void loadHoldings();
    void loadTrades();
  }, [loadHoldings, loadTrades]);

  const activityItems: ActivityItem[] = trades.map((t) => ({
    at: t.createdAt,
    type: "transfer" as const,
    transfer: t,
  }));

  return (
    <div className="space-y-5">
      <HoldingsCard
        address={address}
        holdings={holdings}
        assets={assets}
        loading={holdingsLoading}
        onRefresh={() => void loadHoldings()}
      />
      <DryRunCard agentId={agent.id} />
      <div>
        <ActivityFeed
          items={activityItems}
          me={ownerUsername}
          loading={tradesLoading && trades.length === 0}
          onLoadMore={() => void loadTrades(nextCursor)}
          hasMore={nextCursor !== null}
        />
      </div>
    </div>
  );
}
