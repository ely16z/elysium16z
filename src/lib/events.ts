// In-process event bus feeding the SSE stream and webhook delivery.
export type SignetEventType =
  | "transfer.sent"
  | "transfer.received"
  | "transfer.confirmed"
  | "request.created"
  | "request.paid"
  | "request.dismissed"
  | "agent.paired"
  | "agent.paused"
  | "agent.revoked"
  | "friend.request"
  | "friend.accepted";

export type SignetEvent = {
  id: string;
  type: SignetEventType;
  /** users whose feeds/streams/webhooks should see this event */
  forUserIds: string[];
  data: Record<string, unknown>;
  at: string;
};

type Listener = (e: SignetEvent) => void;

const globalBus = globalThis as unknown as { __signetBus?: Set<Listener> };
const listeners: Set<Listener> = globalBus.__signetBus ?? new Set();
globalBus.__signetBus = listeners;

let seq = 0;

export function emitEvent(e: Omit<SignetEvent, "id" | "at">): void {
  const full: SignetEvent = { ...e, id: `evt_${Date.now()}_${seq++}`, at: new Date().toISOString() };
  for (const cb of listeners) {
    try {
      cb(full);
    } catch (err) {
      console.error("[events] listener failed", err);
    }
  }
}

/** Subscribe to every event (callers filter by forUserIds). Returns unsubscribe. */
export function onEvent(cb: Listener): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}
