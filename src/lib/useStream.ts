"use client";
// EventSource hook with auto-reconnect. Calls `onEvent` for every Signet
// event on the user's stream.
import { useEffect, useRef } from "react";

export function useStream(onEvent: (type: string, data: unknown) => void, enabled = true): void {
  const cbRef = useRef(onEvent);
  cbRef.current = onEvent;

  useEffect(() => {
    if (!enabled) return;
    let es: EventSource | null = null;
    let retry = 1000;
    let closed = false;

    const types = [
      "transfer.sent",
      "transfer.received",
      "transfer.confirmed",
      "request.created",
      "request.paid",
      "request.dismissed",
      "agent.paired",
      "agent.paused",
      "agent.revoked",
      "friend.request",
      "friend.accepted",
    ];

    const open = () => {
      if (closed) return;
      es = new EventSource("/api/stream");
      for (const t of types) {
        es.addEventListener(t, (ev) => {
          retry = 1000;
          try {
            cbRef.current(t, JSON.parse((ev as MessageEvent).data));
          } catch {
            cbRef.current(t, null);
          }
        });
      }
      es.onerror = () => {
        es?.close();
        if (!closed) {
          setTimeout(open, retry);
          retry = Math.min(retry * 2, 15_000);
        }
      };
    };
    open();
    return () => {
      closed = true;
      es?.close();
    };
  }, [enabled]);
}
