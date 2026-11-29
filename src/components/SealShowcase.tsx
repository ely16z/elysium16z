"use client";
// Full-screen auto-cycling display of the rarest seals — the demo-video
// source (spec §11). Escape or the ✕ closes it.
import { useEffect, useState } from "react";
import { SHOWCASE_INTERVAL_MS } from "@/lib/seals/display";
import type { SealView } from "@/lib/seals/query";
import { SealCard } from "./SealCard";

export function SealShowcase({ seals, onClose, intervalMs = SHOWCASE_INTERVAL_MS }: { seals: SealView[]; onClose: () => void; intervalMs?: number }) {
  const [i, setI] = useState(0);
  const [pulse, setPulse] = useState(0);

  useEffect(() => {
    if (seals.length < 2) return;
    const id = setInterval(() => {
      setI((n) => (n + 1) % seals.length);
      setPulse((p) => p + 1);
    }, intervalMs);
    return () => clearInterval(id);
  }, [seals.length, intervalMs]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const seal = seals[i];
  return (
    <div className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-(--bg) p-6 backdrop-blur-md" role="dialog" aria-label="Seal showcase">
      <button onClick={onClose} aria-label="Close showcase" className="absolute right-5 top-5 cursor-pointer rounded-lg px-3 py-1.5 text-(--ink-dim) hover:bg-(--glass) hover:text-(--ink)">
        ✕
      </button>
      <p className="mb-6 text-xs font-medium uppercase tracking-[0.2em] text-(--ink-dim)">rarest seals on ely16z</p>
      {seal ? (
        <div key={pulse} className="aurora-pulse w-full max-w-xl">
          <SealCard seal={seal} linked={false} />
        </div>
      ) : (
        <p className="text-sm text-(--ink-dim)">No seals to show yet.</p>
      )}
      {seals.length > 1 && (
        <div className="mt-6 flex gap-1.5">
          {seals.map((s, k) => (
            <span key={`${s.txHash}-${s.logIndex}`} className="h-1.5 w-6 rounded-full transition-colors" style={{ background: k === i ? "var(--teal)" : "rgba(255,255,255,0.12)" }} />
          ))}
        </div>
      )}
    </div>
  );
}
