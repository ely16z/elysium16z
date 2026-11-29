// Bring the production database up to date with prisma/schema.prisma before
// `next build`, so a deploy can never run ahead of its schema — Prisma selects
// every column of a model, so one missing column breaks every read. Only on
// Vercel *production* builds: previews share the database and must not reshape
// it, and local builds keep using `npm run db:push` explicitly. Additive
// changes apply; anything that would lose data fails the build instead.
import { execFileSync } from "node:child_process";

if (process.env.VERCEL_ENV === "production") {
  execFileSync("node", ["scripts/prisma-setup.mjs", "db", "push", "--skip-generate"], { stdio: "inherit", env: { ...process.env, DATABASE_URL: process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL } });
} else {
  console.log("[prisma] not a Vercel production build — schema sync skipped");
}
