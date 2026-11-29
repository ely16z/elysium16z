"use client";
// The dashboard's four verbs. Top-up only exists on mainnet — local demo
// accounts come pre-funded.
const ACTIONS = [
  { key: "send", icon: "↗", label: "Send" },
  { key: "request", icon: "↙", label: "Request" },
  { key: "topup", icon: "◇", label: "Top up" },
  { key: "pair", icon: "✦", label: "Pair agent" },
] as const;

export type QuickAction = (typeof ACTIONS)[number]["key"];

export function QuickActions({
  onAction,
  chainMode,
}: {
  onAction: (a: QuickAction) => void;
  chainMode: "local" | "mainnet";
}) {
  const visible = ACTIONS.filter((a) => a.key !== "topup" || chainMode === "mainnet");
  return (
    <div className={`grid gap-3 ${visible.length === 4 ? "grid-cols-4" : "grid-cols-3"}`}>
      {visible.map((a) => (
        <button
          key={a.key}
          onClick={() => onAction(a.key)}
          className="glass glass-hover flex cursor-pointer flex-col items-center gap-1.5 py-4"
        >
          <span
            className="flex h-9 w-9 items-center justify-center rounded-full text-base"
            style={{ background: "linear-gradient(135deg, rgba(94,234,212,0.18), rgba(167,139,250,0.18))" }}
          >
            {a.icon}
          </span>
          <span className="text-xs text-(--ink-dim)">{a.label}</span>
        </button>
      ))}
    </div>
  );
}
