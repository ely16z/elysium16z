// Prisma's datasource `provider` cannot be an env var, but this app runs on
// SQLite locally (zero setup) and Postgres in production. Derive the schema
// from DATABASE_URL's protocol, then run the requested prisma command against
// it: `node scripts/prisma-setup.mjs generate`, `... db push`, etc.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const SOURCE = "prisma/schema.prisma";
const DERIVED_DIR = "prisma/.generated";
const DERIVED = `${DERIVED_DIR}/schema.prisma`;

const url = process.env.DATABASE_URL ?? "";
const isPostgres = /^postgres(ql)?:\/\//.test(url);

// On Vercel the database is never SQLite — the filesystem is read-only and
// ephemeral. Fail the build loudly rather than shipping a client bound to the
// wrong engine, which only shows up as 500s at runtime.
if (process.env.VERCEL && !isPostgres) {
  console.error(
    `[prisma] DATABASE_URL is ${url ? "not a postgres:// URL" : "missing"} during the Vercel build.\n` +
      "         Add a Postgres database (Prisma Postgres / Vercel Postgres / Neon) and make sure\n" +
      "         DATABASE_URL is exposed to the Build step, then redeploy. See VERCEL.md.",
  );
  process.exit(1);
}

let schema = SOURCE;
if (isPostgres) {
  const src = readFileSync(SOURCE, "utf8");
  const swapped = src.replace(/provider\s*=\s*"sqlite"/, 'provider = "postgresql"');
  if (swapped === src) {
    console.error("[prisma] could not find the sqlite provider line to swap in", SOURCE);
    process.exit(1);
  }
  mkdirSync(DERIVED_DIR, { recursive: true });
  writeFileSync(DERIVED, swapped);
  schema = DERIVED;
}

console.log(`[prisma] provider=${isPostgres ? "postgresql" : "sqlite"} schema=${schema}`);
execFileSync("npx", ["prisma", ...process.argv.slice(2), `--schema=${schema}`], { stdio: "inherit" });
