// Next.js instrumentation hook — runs once per server boot.
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("./lib/webhooks"); // wire event bus → webhook delivery
    const { isEnabled } = await import("./lib/features");
    if (isEnabled("seals")) {
      const { registerSealHook } = await import("./lib/seals/hook");
      registerSealHook(); // spec §7: not registered at all when the flag is off
    }
    const { settlePendingTransfers } = await import("./lib/boot");
    await settlePendingTransfers();
  }
}
