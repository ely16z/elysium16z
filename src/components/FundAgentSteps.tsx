"use client";
// Guided agent funding: two sequential wallet signatures — USDC allowance,
// then a sliver of HYPE so the agent can pay gas. Used by the pairing wizard
// and the agent admin page.
import { useState } from "react";
import { postJson, type WalletData } from "@/lib/apiTypes";
import { describeTxError, sendEth, sendUsdg } from "@/lib/tx";
import { formatUsdg, parseUsdg } from "@/lib/usdg";
import { useWallet } from "@/lib/wallet";
import { Button } from "./Button";
import { Field } from "./Field";

export const GAS_DUST_WEI = 300_000_000_000_000n; // 0.0003 HYPE

export function FundAgentSteps({
  agent,
  me,
  defaultAmount = "5",
  onFunded,
}: {
  agent: { id: string; username: string; address: string };
  me: WalletData | null;
  defaultAmount?: string;
  onFunded: () => void;
}) {
  const wallet = useWallet();
  const [amount, setAmount] = useState(defaultAmount);
  const [error, setError] = useState<string | null>(null);
  const [phase, setPhase] = useState<"idle" | "usdg" | "eth" | "done">("idle");

  async function fund() {
    setError(null);
    let amountMicro: bigint;
    try {
      amountMicro = parseUsdg(amount);
    } catch (e) {
      setError((e as Error).message);
      return;
    }
    const provider = wallet.getProvider();
    if (!provider || !wallet.address) {
      setError("wallet not connected");
      return;
    }
    try {
      setPhase("usdg");
      const usdgHash = await sendUsdg({
        provider,
        from: wallet.address,
        to: agent.address as `0x${string}`,
        amountMicro,
      });
      await postJson("/api/transfers/record", {
        txHash: usdgHash,
        to: agent.address,
        amount,
        kind: "FUND",
        memo: `allowance for @${agent.username}`,
      });

      setPhase("eth");
      const ethHash = await sendEth({
        provider,
        from: wallet.address,
        to: agent.address as `0x${string}`,
        wei: GAS_DUST_WEI,
      });
      await postJson("/api/transfers/record", {
        txHash: ethHash,
        to: agent.address,
        amount: GAS_DUST_WEI.toString(),
        token: "HYPE",
        kind: "GAS_FUND",
      });

      setPhase("done");
      onFunded();
    } catch (e) {
      setPhase("idle");
      setError(describeTxError(e));
    }
  }

  const steps = [
    { key: "usdg", label: `Send ${amount || "…"} USDC allowance` },
    { key: "eth", label: "Send 0.0003 HYPE for gas" },
  ];
  const phaseIndex = phase === "usdg" ? 0 : phase === "eth" ? 1 : phase === "done" ? 2 : -1;

  return (
    <div className="space-y-4">
      <Field
        label="Allowance to fund"
        inputMode="decimal"
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
        suffix="USDC"
        hint={me ? `your balance: ${formatUsdg(BigInt(me.usdgMicro))} USDC — fund only what you trust the agent with` : undefined}
        disabled={phase !== "idle"}
      />
      <ol className="space-y-2">
        {steps.map((s, i) => (
          <li key={s.key} className="flex items-center gap-2.5 text-sm">
            <span
              className={`flex h-5 w-5 items-center justify-center rounded-full border text-[10px] ${
                phaseIndex > i
                  ? "border-[rgba(110,231,183,0.5)] text-(--ok)"
                  : phaseIndex === i
                    ? "border-[rgba(103,232,249,0.6)] text-(--cyan)"
                    : "border-(--glass-border) text-(--ink-faint)"
              }`}
            >
              {phaseIndex > i ? "✓" : i + 1}
            </span>
            <span className={phaseIndex === i ? "text-(--ink)" : "text-(--ink-dim)"}>
              {s.label}
              {phaseIndex === i && <span className="ml-2 text-xs text-(--cyan)">confirm in wallet…</span>}
            </span>
          </li>
        ))}
      </ol>
      {error && <p className="text-sm text-(--danger)">{error}</p>}
      <Button className="w-full" loading={phase === "usdg" || phase === "eth"} onClick={() => void fund()}>
        Fund @{agent.username} — 2 signatures
      </Button>
    </div>
  );
}
