import { swr } from "../cache";
import { backfillTransfers } from "./ingest";

export async function refreshSeals(): Promise<void> {
  await swr("seals:refresh", 60_000, 10 * 60_000, async () => {
    try {
      return await backfillTransfers();
    } catch (e) {
      console.error("[seals] refresh failed", e);
      throw e;
    }
  });
}
