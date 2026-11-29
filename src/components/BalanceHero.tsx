"use client";
import { useState } from "react";
import type { WalletData } from "@/lib/apiTypes";
import { addrUrl, formatEth, shortAddr } from "@/lib/format";
import { copyText } from "@/lib/clipboard";
import { Amount } from "./Amount";
import { Glass } from "./Glass";

const LOW_GAS_WEI = 200_000_000_000_000n; // 0.0002 HYPE

export function BalanceHero({ wallet, pulse }: { wallet: WalletData | null; pulse: number }) {
  const [copied, setCopied] = useState(false);

  return (
    <Glass key={pulse} className={`relative overflow-hidden ${pulse ? "aurora-pulse" : ""}`}>
      <span
        className="pointer-events-none absolute -right-16 -top-20 h-56 w-56 rounded-full opacity-20"
        style={{ background: "radial-gradient(circle, var(--teal), transparent 70%)" }}
        aria-hidden
      />
      <p className="text-xs font-medium uppercase tracking-[0.14em] text-(--ink-dim)">Your balance</p>
      <div className="mt-2">
        {wallet ? (
          <Amount micro={wallet.usdgMicro} size="xl" />
        ) : (
          <span className="shimmer inline-block h-12 w-64" />
        )}
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2 text-xs">
        {wallet && (
          <>
            <span
              className={`rounded-full border px-3 py-1 ${
                BigInt(wallet.ethWei) < LOW_GAS_WEI
                  ? "border-[rgba(253,164,175,0.4)] text-(--danger)"
                  : "border-(--glass-border) text-(--ink-dim)"
              }`}
              title="Gas balance — every on-chain payment burns a little HYPE"
            >
              ⛽ {formatEth(BigInt(wallet.ethWei))} HYPE
              {BigInt(wallet.ethWei) < LOW_GAS_WEI ? " — low gas" : ""}
            </span>
            {wallet.ethUsd !== null && (
              <span className="rounded-full border border-(--glass-border) px-3 py-1 text-(--ink-dim)">
                HYPE ≈ ${wallet.ethUsd.toFixed(2)}
              </span>
            )}
            <button
              className="cursor-pointer rounded-full border border-(--glass-border) px-3 py-1 font-[family-name:var(--font-mono)] text-(--ink-dim) transition-colors hover:border-(--glass-border-bright) hover:text-(--ink)"
              onClick={() => {
                void copyText(wallet.address).then((ok) => {
                  if (!ok) return;
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                });
              }}
              title="Copy address"
            >
              {copied ? "copied ✓" : shortAddr(wallet.address)}
            </button>
            <a
              className="rounded-full border border-(--glass-border) px-3 py-1 text-(--ink-dim) transition-colors hover:border-(--glass-border-bright) hover:text-(--ink)"
              href={addrUrl(wallet.address)}
              target="_blank"
              rel="noreferrer"
            >
              Explorer ↗
            </a>
          </>
        )}
      </div>
    </Glass>
  );
}
