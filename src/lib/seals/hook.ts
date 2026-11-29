// Event bus → seal ingest. Registered once per process, and only when the
// flag is on (see instrumentation.ts). Fire-and-forget: nothing here may
// block, slow, or fail a transfer (spec §7).
import { onEvent } from "../events";
import { ingestTransfer } from "./ingest";

const g = globalThis as unknown as { __signetSealHookOff?: () => void };

export function registerSealHook(ingest: (transferId: string) => Promise<unknown> = ingestTransfer): () => void {
  if (g.__signetSealHookOff) return g.__signetSealHookOff;
  const unsubscribe = onEvent((e) => {
    if (e.type !== "transfer.confirmed") return;
    const id = e.data.transferId;
    if (typeof id !== "string") return;
    void ingest(id).catch((err) => console.error("[seals] ingest failed for transfer", id, err));
  });
  const off = () => {
    unsubscribe();
    g.__signetSealHookOff = undefined;
  };
  g.__signetSealHookOff = off;
  return off;
}
