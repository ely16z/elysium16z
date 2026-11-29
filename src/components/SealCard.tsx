"use client";
import Link from "next/link";
import { EXPLORER } from "@/lib/chain";
import { TIER_STYLE, formatSealAmount, partyName, sealPath, shortHash, traitLabel } from "@/lib/seals/display";
import type { SealView } from "@/lib/seals/query";

export function SealCard({ seal, compact = false, linked = true }: { seal: SealView; compact?: boolean; linked?: boolean }) {
  const t = TIER_STYLE[seal.tier];
  const body = (
    <div
      className="glass relative overflow-hidden"
      style={{ borderColor: `${t.color}55`, boxShadow: `0 0 ${compact ? 28 : 48}px ${t.glow}, 0 12px 40px rgba(0,0,0,0.35)` }}
    >
      <span
        className="pointer-events-none absolute -right-16 -top-20 h-56 w-56 rounded-full"
        style={{ background: `radial-gradient(circle, ${t.glow}, transparent 70%)` }}
        aria-hidden
      />
      <div className={compact ? "p-4" : "p-6"}>
        <div className="flex items-center justify-between gap-3">
          <span className="rounded-full border px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-[0.14em]" style={{ color: t.color, borderColor: `${t.color}66` }}>
            {t.label}
          </span>
          <span className="font-[family-name:var(--font-mono)] text-xs text-(--ink-faint)">
            {seal.ordinal !== null ? `#${seal.ordinal}` : "unranked"}
            {seal.ordinalRaced && <span title="assigned out of chain order due to a race"> ·raced</span>}
          </span>
        </div>

        <p className={`mt-3 font-[family-name:var(--font-mono)] tracking-tight ${compact ? "text-2xl" : "text-4xl"}`}>
          {formatSealAmount(seal.amount, seal.decimals)}
          <span className="ml-2 text-[0.5em] font-medium tracking-wider text-(--ink-dim)">{seal.tokenSymbol}</span>
        </p>
        <p className="mt-1 truncate text-sm text-(--ink-dim)">
          {partyName(seal.from, seal.fromAddress)} <span className="text-(--ink-faint)">→</span> {partyName(seal.to, seal.toAddress)}
        </p>

        {seal.provisional && (
          <p className="mt-3 rounded-lg border border-[rgba(103,232,249,0.35)] bg-[rgba(103,232,249,0.08)] px-2.5 py-1.5 text-xs text-(--cyan)">
            indexing — rarity may rise
          </p>
        )}

        {!compact && seal.traits.length > 0 && (
          <ul className="mt-4 flex flex-wrap gap-2">
            {seal.traits.map((tr) => (
              <li key={tr.key} className="rounded-full border border-(--glass-border) px-2.5 py-1 text-xs text-(--ink-dim)">
                {traitLabel(tr.key)} <span style={{ color: t.color }}>+{tr.points}</span>
              </li>
            ))}
          </ul>
        )}
        {!compact && seal.traits.length === 0 && <p className="mt-4 text-xs text-(--ink-faint)">no rarity traits fired — an honest common.</p>}

        <div className="mt-4 flex items-center justify-between text-xs text-(--ink-faint)">
          <span className="font-[family-name:var(--font-mono)]">{shortHash(seal.txHash)}</span>
          <span>
            score {seal.score} · v{seal.rarityVersion}
            {!compact && (
              <>
                {" · "}
                <a className="text-(--cyan) hover:opacity-80" href={`${EXPLORER}/tx/${seal.txHash}`} target="_blank" rel="noreferrer">
                  verify ↗
                </a>
              </>
            )}
          </span>
        </div>
      </div>
    </div>
  );
  return linked && compact ? (
    <Link href={sealPath(seal.txHash)} className="block transition-transform hover:-translate-y-0.5">
      {body}
    </Link>
  ) : (
    body
  );
}
