import { describe, expect, it } from "vitest";
import { emitEvent } from "@/lib/events";
import { registerSealHook } from "@/lib/seals/hook";

describe("seal hook", () => {
  it("ingests on transfer.confirmed only, never throws into the bus, and unregisters", async () => {
    const seen: string[] = [];
    const off = registerSealHook(async (id) => {
      seen.push(id);
      if (id === "boom") throw new Error("ingest failed");
    });

    emitEvent({ type: "transfer.confirmed", forUserIds: [], data: { transferId: "t1" } });
    emitEvent({ type: "transfer.sent", forUserIds: [], data: { transferId: "t2" } });
    emitEvent({ type: "transfer.confirmed", forUserIds: [], data: {} });
    expect(() => emitEvent({ type: "transfer.confirmed", forUserIds: [], data: { transferId: "boom" } })).not.toThrow();
    await new Promise((r) => setTimeout(r, 10));
    expect(seen).toEqual(["t1", "boom"]);

    off();
    emitEvent({ type: "transfer.confirmed", forUserIds: [], data: { transferId: "t3" } });
    await new Promise((r) => setTimeout(r, 10));
    expect(seen).toEqual(["t1", "boom"]);
  });

  it("registering twice does not double-ingest", async () => {
    const seen: string[] = [];
    const off1 = registerSealHook(async (id) => {
      seen.push(id);
    });
    const off2 = registerSealHook(async (id) => {
      seen.push(`dup:${id}`);
    });
    emitEvent({ type: "transfer.confirmed", forUserIds: [], data: { transferId: "once" } });
    await new Promise((r) => setTimeout(r, 10));
    expect(seen).toEqual(["once"]);
    off1();
    off2();
  });
});
