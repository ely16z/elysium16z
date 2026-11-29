"use client";
// Toast notifications. Also listens for `signet:log` events from the wallet
// layer so low-level wallet messages surface in the same place.
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import type { ReactNode } from "react";

type Toast = { id: number; text: string; kind: "ok" | "err" | "info" };
type ToastCtx = { toast: (text: string, kind?: Toast["kind"]) => void };

const Ctx = createContext<ToastCtx | null>(null);
let nextId = 1;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);

  const toast = useCallback((text: string, kind: Toast["kind"] = "info") => {
    const id = nextId++;
    setToasts((t) => [...t.slice(-3), { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 5200);
  }, []);

  useEffect(() => {
    const onLog = (e: Event) => {
      const { text, kind } = (e as CustomEvent).detail as { text: string; kind: "ok" | "err" };
      toast(text, kind);
    };
    window.addEventListener("signet:log", onLog as EventListener);
    return () => window.removeEventListener("signet:log", onLog as EventListener);
  }, [toast]);

  return (
    <Ctx.Provider value={{ toast }}>
      {children}
      <div className="pointer-events-none fixed bottom-5 left-1/2 z-[60] flex w-full max-w-sm -translate-x-1/2 flex-col gap-2 px-4">
        {toasts.map((t) => (
          <div
            key={t.id}
            role="status"
            className={`glass pointer-events-auto px-4 py-3 text-sm shadow-[0_10px_40px_rgba(0,0,0,0.5)] ${
              t.kind === "err"
                ? "border-[rgba(253,164,175,0.4)] text-(--danger)"
                : t.kind === "ok"
                  ? "border-[rgba(110,231,183,0.35)] text-(--ok)"
                  : "text-(--ink)"
            }`}
            style={{ background: "var(--bg-raised)" }}
          >
            {t.text}
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}

export function useToast(): ToastCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error("useToast outside ToastProvider");
  return v;
}
