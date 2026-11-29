import { formatUsdgFull } from "@/lib/usdg";

// Mono, grouped USDC amount with a token chip. `micro` arrives as a string
// from the API (bigint-safe).
export function Amount({
  micro,
  size = "md",
  sign,
}: {
  micro: string;
  size?: "sm" | "md" | "xl";
  sign?: "+" | "-";
}) {
  const cls = { sm: "text-sm", md: "text-base", xl: "text-[clamp(1.75rem,8.5vw,3rem)] tracking-tight" }[size];
  const color = sign === "+" ? "text-(--ok)" : sign === "-" ? "text-(--ink)" : "";
  return (
    <span className={`font-[family-name:var(--font-mono)] ${cls} ${color}`}>
      {sign}
      {formatUsdgFull(BigInt(micro))}
      <span className={`ml-1.5 align-middle text-[0.55em] font-medium tracking-wider text-(--ink-dim)`}>USDC</span>
    </span>
  );
}
