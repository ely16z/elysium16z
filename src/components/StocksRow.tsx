"use client";
import type { WalletData } from "@/lib/apiTypes";
import { addrUrl } from "@/lib/format";

// Read-only Stock Token holdings from the canonical registry. Hidden when
// empty (local mode, or simply no holdings).
export function StocksRow({ stocks }: { stocks: WalletData["stocks"] }) {
  if (stocks.length === 0) return null;
  return (
    <div>
      <h2 className="mb-2 text-xs font-medium uppercase tracking-[0.14em] text-(--ink-dim)">Stock tokens</h2>
      <div className="flex gap-2.5 overflow-x-auto pb-1">
        {stocks.map((s) => (
          <a
            key={s.address}
            href={addrUrl(s.address)}
            target="_blank"
            rel="noreferrer"
            className="glass glass-hover flex shrink-0 items-center gap-2.5 px-3.5 py-2"
            title={s.name}
          >
            <span className="font-[family-name:var(--font-mono)] text-sm font-semibold text-(--cyan)">{s.symbol}</span>
            <span className="text-xs text-(--ink-dim)">{s.balance}</span>
            {s.usd !== null && <span className="text-xs text-(--ink-faint)">≈ ${s.usd.toFixed(2)}</span>}
          </a>
        ))}
      </div>
    </div>
  );
}
