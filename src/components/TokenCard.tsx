import { USDC_DECIMALS } from "@/lib/chain";

export function TokenCard() {
  return (
    <div className="glass p-5 sm:p-6">
      <div className="flex flex-wrap items-center gap-2.5">
        <h2 className="font-[family-name:var(--font-display)] text-lg font-semibold tracking-tight">
          Payment token
        </h2>
        <span className="rounded-full border border-(--glass-border) px-2.5 py-0.5 font-[family-name:var(--font-mono)] text-xs text-(--cyan)">
          USDC
        </span>
      </div>
      <p className="mt-2 text-sm text-(--ink-dim)">
        Bridged USDC · {USDC_DECIMALS} decimals · Elysium Mainnet
      </p>
    </div>
  );
}
