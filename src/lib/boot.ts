// Boot-time recovery: settle Transfer rows left PENDING by a process restart.
import { env } from "./env";
import { db } from "./db";
import { publicClient } from "./rpc";

let ran = false;

export async function settlePendingTransfers(): Promise<void> {
  if (ran) return;
  ran = true;
  try {
    const pending = await db.transfer.findMany({ where: { status: "PENDING" }, take: 200 });
    if (pending.length === 0) return;
    const client = publicClient();
    for (const t of pending) {
      if (t.txHash) {
        const receipt = await client
          .getTransactionReceipt({ hash: t.txHash as `0x${string}` })
          .catch(() => null);
        if (receipt) {
          await db.transfer.update({
            where: { id: t.id },
            data: {
              status: receipt.status === "success" ? "CONFIRMED" : "FAILED",
              blockNumber: receipt.blockNumber,
              confirmedAt: receipt.status === "success" ? new Date() : null,
            },
          });
          continue;
        }
      }
      // No hash (or no receipt) and stale → the broadcast never landed.
      if (env.chainMode !== "mainnet" && Date.now() - t.createdAt.getTime() > 5 * 60_000) {
        await db.transfer.update({ where: { id: t.id }, data: { status: "FAILED" } });
      }
    }
    console.log(`[boot] settled ${pending.length} pending transfer(s)`);
  } catch (e) {
    console.error("[boot] pending-transfer settlement failed", e);
  }
}
