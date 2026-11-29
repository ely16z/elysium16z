"use client";
// Human send: prepare → preflight → wallet signature → on-chain receipt →
// server verification. Also pays incoming requests when opened with one.
import { useEffect, useState } from "react";
import { postJson, type RequestRow, type TransferRow, type UserSummary, type WalletData } from "@/lib/apiTypes";
import { txUrl } from "@/lib/format";
import { sendUsdg, describeTxError } from "@/lib/tx";
import { parseUsdg, formatUsdg } from "@/lib/usdg";
import { useWallet } from "@/lib/wallet";
import { Amount } from "./Amount";
import { Button } from "./Button";
import { Field } from "./Field";
import { Modal } from "./Modal";
import { RecipientPicker } from "./RecipientPicker";
import { useToast } from "./Toast";

type Stage = "form" | "signing" | "done";

export function SendModal({
  open,
  onClose,
  me,
  prefillRequest,
  prefillTo = null,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  me: WalletData | null;
  prefillRequest: RequestRow | null;
  prefillTo?: UserSummary | null;
  onDone: () => void;
}) {
  const wallet = useWallet();
  const { toast } = useToast();
  const [to, setTo] = useState("");
  const [picked, setPicked] = useState<UserSummary | null>(null);
  const [amount, setAmount] = useState("");
  const [memo, setMemo] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [stage, setStage] = useState<Stage>("form");
  const [statusLine, setStatusLine] = useState("");
  const [doneHash, setDoneHash] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setStage("form");
      setError(null);
      setDoneHash(null);
      setStatusLine("");
      if (prefillRequest?.requester) {
        setTo(`@${prefillRequest.requester.username}`);
        setPicked(prefillRequest.requester);
        setAmount(formatUsdg(BigInt(prefillRequest.amountMicro)));
        setMemo(prefillRequest.memo ? `pays: ${prefillRequest.memo}` : "");
      } else if (prefillTo) {
        setTo(`@${prefillTo.username}`);
        setPicked(prefillTo);
        setAmount("");
        setMemo("");
      } else {
        setTo("");
        setPicked(null);
        setAmount("");
        setMemo("");
      }
    }
  }, [open, prefillRequest, prefillTo]);

  async function submit() {
    setError(null);
    let amountMicro: bigint;
    try {
      amountMicro = parseUsdg(amount);
    } catch (e) {
      setError((e as Error).message);
      return;
    }
    if (me && amountMicro > BigInt(me.usdgMicro)) {
      setError(`that's more than your ${formatUsdg(BigInt(me.usdgMicro))} USDC balance`);
      return;
    }
    const provider = wallet.getProvider();
    if (!provider || !wallet.address) {
      setError("wallet not connected — reload and sign in again");
      return;
    }
    setStage("signing");
    try {
      setStatusLine("Checking recipient…");
      const prep = await postJson<{ toAddress: `0x${string}` }>("/api/transfers/prepare", {
        to,
        amount,
        memo: memo || undefined,
      });
      setStatusLine("Pre-flight passed. Confirm in your wallet…");
      const txHash = await sendUsdg({
        provider,
        from: wallet.address,
        to: prep.toAddress,
        amountMicro,
      });
      setStatusLine("On-chain ✓ — recording…");
      await postJson<{ transfer: TransferRow }>("/api/transfers/record", {
        txHash,
        to,
        amount,
        memo: memo || undefined,
        requestId: prefillRequest?.id,
      });
      setDoneHash(txHash);
      setStage("done");
    } catch (e) {
      setStage("form");
      setError(describeTxError(e));
    }
  }

  const title = prefillRequest ? "Pay request" : "Send USDC";
  return (
    <Modal open={open} onClose={stage === "signing" ? () => {} : onClose} title={title}>
      {stage === "done" ? (
        <div className="aurora-pulse space-y-4 py-2 text-center">
          <p className="text-4xl">✦</p>
          <p className="text-lg">
            Sent <Amount micro={parseUsdg(amount || "0").toString()} /> to <span className="font-medium">{to}</span>
          </p>
          {doneHash && (
            <a className="text-sm text-(--cyan) hover:underline" href={txUrl(doneHash)} target="_blank" rel="noreferrer">
              View on explorer ↗
            </a>
          )}
          <Button className="w-full" onClick={onDone}>
            Done
          </Button>
        </div>
      ) : (
        <div className="space-y-4">
          <RecipientPicker value={to} onChange={setTo} onPick={setPicked} autoFocus={!prefillRequest} />
          {picked?.type === "AGENT" && (
            <p className="rounded-xl border border-[rgba(167,139,250,0.3)] bg-[rgba(167,139,250,0.08)] px-3 py-2 text-xs text-(--violet)">
              ✦ @{picked.username} is an AI agent — you&apos;d be funding its allowance wallet.
            </p>
          )}
          <Field
            label="Amount"
            placeholder="0.00"
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            suffix="USDC"
            hint={me ? `balance: ${formatUsdg(BigInt(me.usdgMicro))} USDC` : undefined}
            disabled={!!prefillRequest}
          />
          <Field label="Memo (optional)" placeholder="what's it for?" value={memo} maxLength={280} onChange={(e) => setMemo(e.target.value)} />
          {error && <p className="text-sm text-(--danger)">{error}</p>}
          {stage === "signing" ? (
            <div className="space-y-2">
              <div className="shimmer h-2 w-full" />
              <p className="text-center text-sm text-(--ink-dim)">{statusLine}</p>
            </div>
          ) : (
            <Button className="w-full" onClick={() => void submit()} disabled={!to || !amount}>
              {prefillRequest ? "Pay" : "Review in wallet"} →
            </Button>
          )}
        </div>
      )}
    </Modal>
  );
}
