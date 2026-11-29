"use client";
// Agent mission control: allowance, limits, pause, fund, sweep, revoke.
// Limit increases, sweeps, and revokes need a wallet-signed confirmation.
// Autopilot tab (spec §3) is gated behind NEXT_PUBLIC_FEATURES=autopilot.
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { Amount } from "@/components/Amount";
import { AutopilotTab } from "@/components/AutopilotTab";
import { Avatar } from "@/components/Avatar";
import { SpendMeter } from "@/components/AgentCards";
import { Button } from "@/components/Button";
import { Field } from "@/components/Field";
import { FundAgentSteps } from "@/components/FundAgentSteps";
import { Glass } from "@/components/Glass";
import { Modal } from "@/components/Modal";
import { Nav } from "@/components/Nav";
import { useToast } from "@/components/Toast";
import { getJson, postJson, type ActivityItem, type AgentRow, type WalletData } from "@/lib/apiTypes";
import { walletConfirm } from "@/lib/confirm";
import { isEnabled } from "@/lib/features";
import { addrUrl, formatEth, shortAddr } from "@/lib/format";
import { formatUsdg } from "@/lib/usdg";
import { useSession } from "@/lib/useSession";

type TabKey = "controls" | "autopilot";

export default function AgentPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { user, loading, wallet } = useSession();
  const { toast } = useToast();
  const [agent, setAgent] = useState<AgentRow | null>(null);
  const [me, setMe] = useState<WalletData | null>(null);
  const [activity, setActivity] = useState<ActivityItem[]>([]);
  const [perTx, setPerTx] = useState("");
  const [daily, setDaily] = useState("");
  const [fundOpen, setFundOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const autopilotOn = isEnabled("autopilot");
  const [tab, setTab] = useState<TabKey>("controls");

  const refresh = useCallback(async () => {
    try {
      const [a, w, act] = await Promise.all([
        getJson<{ agent: AgentRow }>(`/api/agents/${id}`),
        getJson<WalletData>("/api/wallet").catch(() => null),
        getJson<{ items: ActivityItem[] }>("/api/activity?limit=50").catch(() => ({ items: [] })),
      ]);
      setAgent(a.agent);
      setMe(w);
      setPerTx(a.agent.perTxLimit ? formatUsdg(BigInt(a.agent.perTxLimit)) : "");
      setDaily(a.agent.dailyLimit ? formatUsdg(BigInt(a.agent.dailyLimit)) : "");
      setActivity(
        act.items.filter(
          (i) =>
            i.type === "transfer" &&
            i.transfer.kind !== "SWAP" && // SWAPs live under the Autopilot tab.
            (i.transfer.fromAddress === a.agent.address || i.transfer.toAddress === a.agent.address),
        ),
      );
    } catch {
      router.replace("/home");
    }
  }, [id, router]);

  useEffect(() => {
    if (!loading && !user) router.replace("/");
    if (user) void refresh();
  }, [loading, user, router, refresh]);

  if (!agent || !user) return null;

  async function confirmed(action: string, params: unknown) {
    const provider = wallet.getProvider();
    if (!provider || !wallet.address) throw new Error("wallet not connected");
    return walletConfirm(provider, wallet.address, action, params);
  }

  async function saveLimits() {
    if (!agent) return;
    setBusy("limits");
    try {
      const increases =
        (perTx && agent.perTxLimit && BigInt(formatMicro(perTx)) > BigInt(agent.perTxLimit)) ||
        (daily && agent.dailyLimit && BigInt(formatMicro(daily)) > BigInt(agent.dailyLimit));
      const confirm = increases
        ? await confirmed("agent.limits", { agentId: agent.id, perTxLimit: perTx, dailyLimit: daily })
        : undefined;
      await postJson(`/api/agents/${agent.id}`, { perTxLimit: perTx, dailyLimit: daily, confirm }, "PATCH");
      toast("Limits updated", "ok");
      void refresh();
    } catch (e) {
      toast((e as Error).message, "err");
    } finally {
      setBusy(null);
    }
  }

  async function togglePause() {
    if (!agent) return;
    setBusy("pause");
    try {
      await postJson(`/api/agents/${agent.id}`, { paused: !agent.paused }, "PATCH");
      toast(agent.paused ? "Agent resumed" : "Agent paused — sends now reject", "ok");
      void refresh();
    } catch (e) {
      toast((e as Error).message, "err");
    } finally {
      setBusy(null);
    }
  }

  async function sweep() {
    if (!agent) return;
    setBusy("sweep");
    try {
      const confirm = await confirmed("agent.sweep", { agentId: agent.id });
      await postJson(`/api/agents/${agent.id}/sweep`, { confirm });
      toast("Swept back to your wallet", "ok");
      void refresh();
    } catch (e) {
      toast((e as Error).message, "err");
    } finally {
      setBusy(null);
    }
  }

  async function revoke() {
    if (!agent) return;
    if (!window.confirm(`Revoke @${agent.username}? Its API key dies immediately and all funds sweep back to you.`)) return;
    setBusy("revoke");
    try {
      const confirm = await confirmed("agent.revoke", { agentId: agent.id });
      await postJson(`/api/agents/${agent.id}`, { confirm }, "DELETE");
      toast(`@${agent.username} revoked — funds swept home`, "ok");
      router.push("/home");
    } catch (e) {
      toast((e as Error).message, "err");
      setBusy(null);
    }
  }

  return (
    <>
      <Nav />
      <main className="mx-auto max-w-4xl space-y-5 px-5 py-6">
        <Link href="/home" className="text-sm text-(--ink-dim) transition-colors hover:text-(--ink)">
          ← Home
        </Link>

        <Glass className="relative overflow-hidden">
          <span
            className="pointer-events-none absolute -right-14 -top-16 h-48 w-48 rounded-full opacity-20"
            style={{ background: "radial-gradient(circle, var(--violet), transparent 70%)" }}
            aria-hidden
          />
          <div className="flex flex-wrap items-center gap-4">
            <Avatar seed={agent.avatarSeed} size={56} agent />
            <div className="min-w-0 flex-1">
              <h1 className="flex items-center gap-2.5 font-[family-name:var(--font-display)] text-2xl font-bold">
                @{agent.username}
                {agent.paused && (
                  <span className="rounded-full border border-[rgba(253,164,175,0.35)] px-2.5 py-0.5 text-xs font-normal text-(--danger)">
                    paused
                  </span>
                )}
                {agent.revoked && (
                  <span className="rounded-full border border-(--glass-border) px-2.5 py-0.5 text-xs font-normal text-(--ink-faint)">
                    revoked
                  </span>
                )}
              </h1>
              <p className="mt-1 flex items-center gap-3 text-xs text-(--ink-dim)">
                <a className="font-[family-name:var(--font-mono)] hover:text-(--ink)" href={addrUrl(agent.address)} target="_blank" rel="noreferrer">
                  {shortAddr(agent.address)} ↗
                </a>
                <span>⛽ {formatEth(BigInt(agent.ethWei))} HYPE</span>
              </p>
            </div>
            <div className="text-right">
              <Amount micro={agent.usdgMicro} />
              <p className="mt-0.5 text-xs text-(--ink-faint)">allowance wallet</p>
            </div>
          </div>
          {!agent.revoked && (
            <div className="mt-5">
              <SpendMeter spent={agent.spentTodayMicro} daily={agent.dailyLimit} />
            </div>
          )}
        </Glass>

        {autopilotOn && !agent.revoked && (
          <div className="flex gap-1 rounded-2xl border border-(--glass-border) bg-[rgba(255,255,255,0.03)] p-1 text-sm">
            {(
              [
                { key: "controls", label: "Controls" },
                { key: "autopilot", label: "Autopilot" },
              ] as { key: TabKey; label: string }[]
            ).map((t) => (
              <button
                key={t.key}
                onClick={() => setTab(t.key)}
                className={`flex-1 cursor-pointer rounded-xl px-4 py-2 transition-colors ${
                  tab === t.key
                    ? "bg-(--glass) text-(--ink)"
                    : "text-(--ink-dim) hover:text-(--ink)"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        )}

        {(!autopilotOn || agent.revoked || tab === "controls") && (
          <>
            {!agent.revoked && (
              <div className="grid gap-5 md:grid-cols-2">
                <Glass>
                  <h2 className="mb-3 text-xs font-medium uppercase tracking-[0.14em] text-(--ink-dim)">Spending limits</h2>
                  <div className="space-y-3">
                    <Field label="Per-payment cap" inputMode="decimal" value={perTx} onChange={(e) => setPerTx(e.target.value)} suffix="USDC" />
                    <Field
                      label="Daily cap"
                      inputMode="decimal"
                      value={daily}
                      onChange={(e) => setDaily(e.target.value)}
                      suffix="USDC"
                      hint="raising a cap asks for a wallet signature"
                    />
                    <Button variant="ghost" className="w-full" loading={busy === "limits"} onClick={() => void saveLimits()}>
                      Save limits
                    </Button>
                  </div>
                </Glass>

                <Glass>
                  <h2 className="mb-3 text-xs font-medium uppercase tracking-[0.14em] text-(--ink-dim)">Controls</h2>
                  <div className="space-y-2.5">
                    <Button variant="ghost" className="w-full" onClick={() => setFundOpen(true)}>
                      Fund allowance
                    </Button>
                    <Button variant="ghost" className="w-full" loading={busy === "pause"} onClick={() => void togglePause()}>
                      {agent.paused ? "Resume agent" : "Pause agent"}
                    </Button>
                    <Button variant="ghost" className="w-full" loading={busy === "sweep"} onClick={() => void sweep()}>
                      Sweep funds home
                    </Button>
                    <Button variant="danger" className="w-full" loading={busy === "revoke"} onClick={() => void revoke()}>
                      Revoke agent
                    </Button>
                    <p className="text-center text-[11px] text-(--ink-faint)">
                      revoke kills the API key instantly and sweeps everything back
                    </p>
                  </div>
                </Glass>
              </div>
            )}

            <Glass pad={false} className="px-5 py-2">
              <h2 className="border-b border-(--glass-border) py-3 text-xs font-medium uppercase tracking-[0.14em] text-(--ink-dim)">
                Agent activity
              </h2>
              {activity.length === 0 ? (
                <p className="py-8 text-center text-sm text-(--ink-dim)">Nothing yet — this agent hasn&apos;t moved money.</p>
              ) : (
                <div className="divide-y divide-[rgba(255,255,255,0.05)]">
                  {activity.map(
                    (i) =>
                      i.type === "transfer" && (
                        <div key={i.transfer.id} className="flex items-center justify-between py-3 text-sm">
                          <span className="text-(--ink-dim)">
                            {i.transfer.kind.toLowerCase()} → {i.transfer.to ? `@${i.transfer.to.username}` : shortAddr(i.transfer.toAddress)}
                            {i.transfer.memo ? ` · “${i.transfer.memo}”` : ""}
                          </span>
                          {i.transfer.token === "USDC" ? (
                            <Amount micro={i.transfer.amountMicro} size="sm" />
                          ) : (
                            <span className="font-[family-name:var(--font-mono)] text-xs text-(--ink-dim)">
                              {formatEth(BigInt(i.transfer.amountMicro))} HYPE
                            </span>
                          )}
                        </div>
                      ),
                  )}
                </div>
              )}
            </Glass>
          </>
        )}

        {autopilotOn && !agent.revoked && tab === "autopilot" && (
          <AutopilotTab agent={agent} ownerUsername={user.username} />
        )}
      </main>

      <Modal open={fundOpen} onClose={() => setFundOpen(false)} title={`Fund @${agent.username}`}>
        <FundAgentSteps
          agent={agent}
          me={me}
          onFunded={() => {
            setFundOpen(false);
            toast("Allowance funded", "ok");
            void refresh();
          }}
        />
      </Modal>
    </>
  );
}

function formatMicro(usdg: string): string {
  const [w, f = ""] = usdg.trim().split(".");
  return `${BigInt(w || "0") * 1_000_000n + BigInt(f.padEnd(6, "0").slice(0, 6) || "0")}`;
}
