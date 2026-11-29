"use client";
// Three-step pairing: ① name + limits → one-time token ② agent registers via
// API (we poll until it appears) ③ fund the allowance. Resumable by design —
// closing after step 1 is fine; the token stays valid for 15 minutes.
import { useCallback, useEffect, useRef, useState } from "react";
import { getJson, postJson, type AgentRow, type WalletData } from "@/lib/apiTypes";
import { copyText } from "@/lib/clipboard";
import { Button } from "./Button";
import { Field } from "./Field";
import { FundAgentSteps } from "./FundAgentSteps";
import { Modal } from "./Modal";

type Step = "form" | "token" | "fund" | "done";

export function PairAgentWizard({
  open,
  onClose,
  me,
}: {
  open: boolean;
  onClose: () => void;
  me: WalletData | null;
}) {
  const [step, setStep] = useState<Step>("form");
  const [agentName, setAgentName] = useState("");
  const [perTx, setPerTx] = useState("1");
  const [daily, setDaily] = useState("5");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [token, setToken] = useState("");
  const [expiresAt, setExpiresAt] = useState<number>(0);
  const [now, setNow] = useState(Date.now());
  const [copied, setCopied] = useState<"token" | "curl" | null>(null);
  const [agent, setAgent] = useState<AgentRow | null>(null);
  const knownIds = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (open) {
      setStep("form");
      setError(null);
      setToken("");
      setAgent(null);
      setAgentName("");
      setPerTx("1");
      setDaily("5");
    }
  }, [open]);

  // Countdown tick + poll for the newly-registered agent while showing the token.
  useEffect(() => {
    if (step !== "token" || !open) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const poll = setInterval(() => {
      void getJson<{ agents: AgentRow[] }>("/api/agents").then((r) => {
        const fresh = r.agents.find((a) => !knownIds.current.has(a.id) && !a.revoked);
        if (fresh) {
          setAgent(fresh);
          setStep("fund");
        }
      });
    }, 2500);
    return () => {
      clearInterval(tick);
      clearInterval(poll);
    };
  }, [step, open]);

  const createToken = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const existing = await getJson<{ agents: AgentRow[] }>("/api/agents");
      knownIds.current = new Set(existing.agents.map((a) => a.id));
      const r = await postJson<{ pairingToken: string; expiresAt: string }>("/api/agents/pairing-token", {
        agentName: agentName || undefined,
        perTxLimit: perTx,
        dailyLimit: daily,
      });
      setToken(r.pairingToken);
      setExpiresAt(new Date(r.expiresAt).getTime());
      setStep("token");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, [agentName, perTx, daily]);

  const secondsLeft = Math.max(0, Math.floor((expiresAt - now) / 1000));
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const curl = `curl -X POST ${origin}/api/auth/register/agent \\
  -H "Content-Type: application/json" \\
  -d '{"pairingToken": "${token}"${agentName ? "" : ', "displayName": "my-agent"'}}'`;

  function copy(what: "token" | "curl", text: string) {
    void copyText(text).then((ok) => {
      // Failing silently here would leave the human unable to hand the token
      // to their agent, with no idea why.
      if (!ok) {
        setError("Could not reach the clipboard — select the token above and copy it manually.");
        return;
      }
      setCopied(what);
      setTimeout(() => setCopied(null), 1500);
    });
  }

  return (
    <Modal open={open} onClose={onClose} title="Pair an AI agent" wide={step === "token"}>
      {step === "form" && (
        <div className="space-y-4">
          <p className="text-sm text-(--ink-dim)">
            Your agent gets its own wallet and API key, capped by the limits you set here. You fund it next —
            it can never spend more than you give it.
          </p>
          <Field
            label="Agent @username (optional — the agent can pick its own)"
            placeholder="helper_bot"
            value={agentName}
            onChange={(e) => setAgentName(e.target.value.toLowerCase())}
          />
          <div className="grid grid-cols-2 gap-3">
            <Field label="Per-payment cap" inputMode="decimal" value={perTx} onChange={(e) => setPerTx(e.target.value)} suffix="USDC" />
            <Field label="Daily cap" inputMode="decimal" value={daily} onChange={(e) => setDaily(e.target.value)} suffix="USDC" />
          </div>
          {error && <p className="text-sm text-(--danger)">{error}</p>}
          <Button className="w-full" loading={busy} onClick={() => void createToken()}>
            Create pairing token
          </Button>
        </div>
      )}

      {step === "token" && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <p className="text-sm text-(--ink-dim)">Give this one-time token to your agent:</p>
            <span
              className={`rounded-full border px-2.5 py-1 font-[family-name:var(--font-mono)] text-xs ${
                secondsLeft < 120 ? "border-[rgba(253,164,175,0.4)] text-(--danger)" : "border-(--glass-border) text-(--ink-dim)"
              }`}
            >
              {Math.floor(secondsLeft / 60)}:{String(secondsLeft % 60).padStart(2, "0")}
            </span>
          </div>
          <button
            className="glass w-full cursor-pointer break-all px-4 py-3 text-left font-[family-name:var(--font-mono)] text-sm text-(--cyan) transition-colors hover:border-(--glass-border-bright)"
            onClick={() => copy("token", token)}
            title="Click to copy"
          >
            {token}
            <span className="ml-2 text-xs text-(--ink-faint)">{copied === "token" ? "copied ✓" : "copy"}</span>
          </button>
          <div>
            <p className="mb-1.5 text-xs text-(--ink-dim)">Or have it register itself:</p>
            <button
              className="glass w-full cursor-pointer overflow-x-auto whitespace-pre px-4 py-3 text-left font-[family-name:var(--font-mono)] text-xs text-(--ink-dim) transition-colors hover:border-(--glass-border-bright)"
              onClick={() => copy("curl", curl)}
              title="Click to copy"
            >
              {curl}
              {copied === "curl" && <span className="ml-2 text-(--ok)">copied ✓</span>}
            </button>
          </div>
          {error && <p className="text-sm text-(--danger)">{error}</p>}
          <div className="flex items-center gap-2 text-sm text-(--ink-dim)">
            <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-(--cyan) border-t-transparent" />
            Waiting for the agent to register… full API docs at <code className="text-(--cyan)">/skill</code>
          </div>
        </div>
      )}

      {step === "fund" && agent && (
        <div className="space-y-4">
          <p className="rounded-xl border border-[rgba(110,231,183,0.3)] bg-[rgba(110,231,183,0.07)] px-3.5 py-2.5 text-sm text-(--ok)">
            ✓ <span className="font-medium">@{agent.username}</span> registered and got its API key. Now put it on
            allowance.
          </p>
          <FundAgentSteps agent={agent} me={me} onFunded={() => setStep("done")} />
          <button className="w-full cursor-pointer text-center text-xs text-(--ink-faint) hover:text-(--ink-dim)" onClick={onClose}>
            fund later
          </button>
        </div>
      )}

      {step === "done" && agent && (
        <div className="aurora-pulse space-y-4 py-2 text-center">
          <p className="text-4xl">✦</p>
          <p className="text-lg">
            <span className="font-medium">@{agent.username}</span> is live and funded.
          </p>
          <p className="text-sm text-(--ink-dim)">
            It can now pay anyone — up to {perTx} USDC per payment, {daily} USDC a day, and never more than its
            wallet holds.
          </p>
          <Button className="w-full" onClick={onClose}>
            Done
          </Button>
        </div>
      )}
    </Modal>
  );
}
