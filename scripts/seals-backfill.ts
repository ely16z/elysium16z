// Backfill seals in ascending chain order so ordinals are final before the
// flag goes live (spec §6). Idempotent — safe to re-run any time.
//   npx tsx scripts/seals-backfill.ts
import { backfillTransfers } from "../src/lib/seals/ingest";
import { backfillTokenLogs } from "../src/lib/seals/tokenLogs";

async function main() {
  console.log("✦ signet seals backfill");
  const payments = await backfillTransfers();
  console.log(`  payments: ${payments.created} sealed, ${payments.skipped} skipped`);
  const tokens = await backfillTokenLogs();
  console.log(`  $sig17z:  ${tokens.created} sealed, ${tokens.existing} already sealed`);
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error("✕ backfill failed:", e);
    process.exit(1);
  });
