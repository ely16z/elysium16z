"use client";
// Component gallery — kept as a living style reference at /dev/ui.
import { useState } from "react";
import { Amount } from "@/components/Amount";
import { Avatar } from "@/components/Avatar";
import { Button } from "@/components/Button";
import { Field } from "@/components/Field";
import { Glass } from "@/components/Glass";
import { Modal } from "@/components/Modal";
import { useToast } from "@/components/Toast";

export default function UiGallery() {
  const [open, setOpen] = useState(false);
  const [pulse, setPulse] = useState(0);
  const { toast } = useToast();

  return (
    <main className="mx-auto max-w-3xl space-y-6 px-5 py-12">
      <h1 className="font-[family-name:var(--font-display)] text-4xl font-bold">
        <span className="aurora-text">signet</span> <span className="text-(--ink-dim)">ui</span>
      </h1>

      <Glass>
        <h2 className="mb-3 text-sm font-medium text-(--ink-dim)">Buttons</h2>
        <div className="flex flex-wrap gap-3">
          <Button>Send USDC</Button>
          <Button variant="ghost">Request</Button>
          <Button variant="danger">Revoke agent</Button>
          <Button loading>Signing…</Button>
        </div>
      </Glass>

      <Glass hover>
        <h2 className="mb-3 text-sm font-medium text-(--ink-dim)">Amounts (hover me)</h2>
        <div className="flex flex-col gap-2">
          <Amount micro="1234567890" size="xl" />
          <Amount micro="5000000" sign="+" />
          <Amount micro="250000" size="sm" sign="-" />
        </div>
      </Glass>

      <Glass>
        <h2 className="mb-3 text-sm font-medium text-(--ink-dim)">Avatars</h2>
        <div className="flex items-center gap-3">
          <Avatar seed="nova" size={44} />
          <Avatar seed="helper-bot" size={44} agent />
          <Avatar seed="alice" />
          <Avatar seed="bob" size={28} />
        </div>
      </Glass>

      <Glass>
        <h2 className="mb-3 text-sm font-medium text-(--ink-dim)">Fields</h2>
        <div className="space-y-3">
          <Field label="Recipient" placeholder="@username or 0x address" />
          <Field label="Amount" placeholder="0.00" suffix="USDC" />
          <Field label="With error" defaultValue="12.3456789" error="USDC supports at most 6 decimal places" />
        </div>
      </Glass>

      <Glass key={pulse} className={pulse ? "aurora-pulse" : ""}>
        <h2 className="mb-3 text-sm font-medium text-(--ink-dim)">Effects</h2>
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="ghost" onClick={() => setPulse((p) => p + 1)}>
            Trigger aurora pulse
          </Button>
          <Button variant="ghost" onClick={() => toast("Payment confirmed on-chain", "ok")}>
            Toast ok
          </Button>
          <Button variant="ghost" onClick={() => toast("Signature declined in wallet.", "err")}>
            Toast err
          </Button>
          <Button variant="ghost" onClick={() => setOpen(true)}>
            Open modal
          </Button>
          <span className="shimmer inline-block h-6 w-32" />
        </div>
      </Glass>

      <Modal open={open} onClose={() => setOpen(false)} title="Send USDC">
        <div className="space-y-3">
          <Field label="Recipient" placeholder="@alice" />
          <Field label="Amount" placeholder="5.00" suffix="USDC" />
          <Button className="w-full">Preview & sign</Button>
        </div>
      </Modal>
    </main>
  );
}
