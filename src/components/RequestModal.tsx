"use client";
import { useEffect, useState } from "react";
import { postJson, type UserSummary } from "@/lib/apiTypes";
import { Button } from "./Button";
import { Field } from "./Field";
import { Modal } from "./Modal";
import { RecipientPicker } from "./RecipientPicker";
import { useToast } from "./Toast";

export function RequestModal({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const [from, setFrom] = useState("");
  const [picked, setPicked] = useState<UserSummary | null>(null);
  const [amount, setAmount] = useState("");
  const [memo, setMemo] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setFrom("");
      setPicked(null);
      setAmount("");
      setMemo("");
      setError(null);
    }
  }, [open]);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await postJson("/api/requests", { from, amount, memo: memo || undefined });
      toast(`Request sent to ${from}`, "ok");
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="Request USDC">
      <div className="space-y-4">
        <RecipientPicker value={from} onChange={setFrom} onPick={setPicked} label="From" autoFocus />
        {picked?.type === "AGENT" && (
          <p className="text-xs text-(--violet)">✦ Agents auto-pay requests only within their owner&apos;s limits.</p>
        )}
        <Field
          label="Amount"
          placeholder="0.00"
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          suffix="USDC"
        />
        <Field label="Memo (optional)" placeholder="what's it for?" value={memo} maxLength={280} onChange={(e) => setMemo(e.target.value)} />
        {error && <p className="text-sm text-(--danger)">{error}</p>}
        <Button className="w-full" loading={busy} onClick={() => void submit()} disabled={!from || !amount}>
          Request
        </Button>
      </div>
    </Modal>
  );
}
