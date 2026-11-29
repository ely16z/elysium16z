// Boots the local stack: waits for anvil, installs mock USDC + demo funds,
// ensures .env secrets exist, pushes the Prisma schema, then runs `next dev`.
import { spawn, execSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { LOCAL_RPC } from "../src/lib/chain";
import { bootstrapLocal } from "./bootstrap-local";

async function waitForAnvil(timeoutMs = 20_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(LOCAL_RPC, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
      });
      const json = (await res.json()) as { result?: string };
      if (json.result === "0x1863d") return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`anvil did not come up on ${LOCAL_RPC}`);
}

function ensureEnvSecrets(): void {
  const envPath = ".env";
  const current = existsSync(envPath) ? readFileSync(envPath, "utf8") : "";
  const lines: string[] = [];
  if (!/^DATABASE_URL=/m.test(current)) {
    lines.push(`DATABASE_URL="file:./dev.db"`);
  }
  if (!/^SESSION_SECRET=/m.test(current)) {
    lines.push(`SESSION_SECRET=${randomBytes(32).toString("hex")}`);
  }
  if (!/^AGENT_KEY_ENCRYPTION_KEY=/m.test(current)) {
    lines.push(`AGENT_KEY_ENCRYPTION_KEY=${randomBytes(32).toString("hex")}`);
  }
  if (lines.length) {
    appendFileSync(envPath, `${current.endsWith("\n") || current === "" ? "" : "\n"}${lines.join("\n")}\n`);
    console.log(`[stack] generated ${lines.length} secret(s) into .env`);
  }
}

async function main() {
  await waitForAnvil();
  await bootstrapLocal();
  ensureEnvSecrets();
  if (existsSync("prisma/schema.prisma")) {
    execSync("npx prisma db push --skip-generate", { stdio: "inherit" });
  }
  const web = spawn("npx", ["next", "dev", "-p", "3141"], { stdio: "inherit" });
  web.on("exit", (code) => process.exit(code ?? 0));
}

main().catch((e) => {
  console.error("[stack] failed:", e);
  process.exit(1);
});
