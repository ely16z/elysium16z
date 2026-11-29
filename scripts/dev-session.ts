// Dev helper: print a session cookie for a local user, for curl testing.
//   npx tsx scripts/dev-session.ts [username]
// Local development only — uses whatever SESSION_SECRET the dev server uses.
import { PrismaClient } from "@prisma/client";
import { signSession } from "../src/lib/session";

const username = process.argv[2] ?? "nova";
process.env.DATABASE_URL = process.env.DATABASE_URL ?? "file:./prisma/dev.db";

async function main() {
  const db = new PrismaClient();
  const u = await db.user.findUniqueOrThrow({ where: { username } });
  console.log(`sig_session=${signSession({ userId: u.id, address: u.address })}`);
  await db.$disconnect();
}

void main();
