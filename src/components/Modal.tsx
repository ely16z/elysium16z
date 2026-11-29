"use client";
import { useEffect, useRef } from "react";
import type { ReactNode } from "react";

type Props = { open: boolean; onClose: () => void; title: string; children: ReactNode; wide?: boolean };

export function Modal({ open, onClose, title, children, wide }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  // Callers pass `onClose` as an inline arrow, so its identity changes on every
  // render. Keep it in a ref so the focus effect below depends only on `open` —
  // otherwise each keystroke re-runs the effect and steals focus.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCloseRef.current();
      if (e.key === "Tab" && ref.current) {
        // Minimal focus trap.
        const focusables = ref.current.querySelectorAll<HTMLElement>(
          'button, a[href], input, textarea, select, [tabindex]:not([tabindex="-1"])',
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    // Focus the first real field. The close button precedes it in the DOM, so a
    // combined "input, button" selector would land on ✕ instead. Never steal
    // focus that is already inside the dialog.
    const t = setTimeout(() => {
      const root = ref.current;
      if (!root || root.contains(document.activeElement)) return;
      const field = root.querySelector<HTMLElement>("input:not([disabled]), textarea, select");
      (field ?? root.querySelector<HTMLElement>("button:not([data-modal-close])"))?.focus();
    }, 40);
    return () => {
      document.removeEventListener("keydown", onKey);
      clearTimeout(t);
    };
  }, [open]);

  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[rgba(4,7,14,0.72)] p-4 backdrop-blur-sm"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div
        ref={ref}
        className={`glass w-full ${wide ? "max-w-2xl" : "max-w-md"} p-6 shadow-[0_24px_80px_rgba(0,0,0,0.55)]`}
        style={{ background: "var(--bg-raised)" }}
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="font-[family-name:var(--font-display)] text-lg font-semibold">{title}</h2>
          <button
            onClick={onClose}
            aria-label="Close"
            data-modal-close
            className="cursor-pointer rounded-lg px-2 py-1 text-(--ink-dim) transition-colors hover:bg-(--glass) hover:text-(--ink)"
          >
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
