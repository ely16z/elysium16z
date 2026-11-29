// Shared test-db reset: every table, FK-safe order. All db-backed suites use
// this so no suite trips over another's leftovers in the shared test.db.
import type { PrismaClient } from "@prisma/client";

export async function resetDb(db: PrismaClient): Promise<void> {
  await db.seal.deleteMany();
  await db.webhookDelivery.deleteMany();
  await db.webhook.deleteMany();
  await db.paymentRequest.deleteMany();
  await db.transfer.deleteMany();
  await db.friendship.deleteMany();
  await db.pairingToken.deleteMany();
  await db.siweNonce.deleteMany();
  await db.user.deleteMany();
}
