"use client";
import Link from "next/link";
import type { AgentRow } from "@/lib/apiTypes";
import { formatUsdg } from "@/lib/usdg";
import { Amount } from "./Amount";
import { Avatar } from "./Avatar";
import { Glass } from "./Glass";

export function SpendMeter({ spent, daily }: { spent: string; daily: string | null }) {
  const spentN = BigInt(spent);
  const dailyN = daily ? BigInt(daily) : 0n;
  const pct = dailyN > 0n ? Number((spentN * 100n) / dailyN) : 0;
  return (
    <div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[rgba(255,255,255,0.07)]">
        <div
          className="h-full rounded-full transition-all duration-500"
          style={{
            width: `${Math.min(pct, 100)}%`,
            background:
              pct >= 90
                ? "var(--danger)"
                : "linear-gradient(90deg, var(--teal), var(--cyan))",
          }}
        />
      </div>
      <p className="mt-1 text-[11px] text-(--ink-faint)">
        {formatUsdg(spentN)} / {daily ? formatUsdg(dailyN) : "∞"} USDC today
      </p>
    </div>
  );
}

export function AgentCards({ agents, onPair }: { agents: AgentRow[]; onPair: () => void }) {
  const active = agents.filter((a) => !a.revoked);
  return (
    <Glass pad={false} className="px-5 py-2">
      <div className="flex items-center justify-between border-b border-(--glass-border) py-3">
        <h2 className="text-xs font-medium uppercase tracking-[0.14em] text-(--ink-dim)">Your agents</h2>
        <button className="cursor-pointer text-xs text-(--teal) transition-opacity hover:opacity-80" onClick={onPair}>
          + Pair agent
        </button>
      </div>
      {active.length === 0 ? (
        <div className="py-8 text-center">
          <p className="text-2xl">🤖</p>
          <p className="mx-auto mt-2 max-w-[24ch] text-sm text-(--ink-dim)">
            No agents yet. Pair one and put it on an allowance.
          </p>
        </div>
      ) : (
        <div className="divide-y divide-[rgba(255,255,255,0.05)]">
          {active.map((a) => (
            <Link key={a.id} href={`/agents/${a.id}`} className="block py-3 transition-opacity hover:opacity-90">
              <div className="flex items-center gap-3">
                <Avatar seed={a.avatarSeed} size={36} agent />
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 text-sm font-medium">
                    @{a.username}
                    {a.paused && (
                      <span className="rounded-full border border-[rgba(253,164,175,0.35)] px-2 py-0.5 text-[10px] text-(--danger)">
                        paused
                      </span>
                    )}
                  </p>
                  <div className="mt-1.5">
                    <SpendMeter spent={a.spentTodayMicro} daily={a.dailyLimit} />
                  </div>
                </div>
                <Amount micro={a.usdgMicro} size="sm" />
              </div>
            </Link>
          ))}
        </div>
      )}
    </Glass>
  );
}
