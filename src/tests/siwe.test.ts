import { beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { privateKeyToAccount } from "viem/accounts";

process.env.DATABASE_URL = "file:./test.db";

const { db } = await import("@/lib/db");
const { buildLoginMessage, buildConfirmMessage } = await import("@/lib/messages");
const { verifySignedMessage, issueNonce, consumeNonce } = await import("@/lib/siwe");

// Anvil well-known key #0 — dev-only.
const account = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");

beforeAll(() => {
  execSync("npx prisma db push --skip-generate --accept-data-loss", { env: { ...process.env }, stdio: "pipe" });
});

describe("messages", () => {
  it("login message contains the contract fields", () => {
    const m = buildLoginMessage({ address: account.address, nonce: "abc", issuedAt: "2026-09-10T00:00:00.000Z" });
    expect(m).toContain("signet wants you to sign in");
    expect(m).toContain(`Address: ${account.address}`);
    expect(m).toContain("Chain: 99901");
    expect(m).toContain("Nonce: abc");
    expect(m).toContain("Purpose: login");
  });

  it("confirm message embeds action and digest", () => {
    const m = buildConfirmMessage({ action: "agent.revoke", paramsDigest: "d".repeat(64), nonce: "n1", issuedAt: "2026-09-10T00:00:00.000Z" });
    expect(m).toContain("signet action confirmation");
    expect(m).toContain("Action: agent.revoke");
    expect(m).toContain(`Params: ${"d".repeat(64)}`);
  });
});

describe("verifySignedMessage", () => {
  it("accepts a genuine signature and rejects the wrong address", async () => {
    const message = buildLoginMessage({ address: account.address, nonce: "xyz", issuedAt: new Date().toISOString() });
    const signature = await account.signMessage({ message });
    expect(await verifySignedMessage({ address: account.address, message, signature })).toBe(true);
    expect(
      await verifySignedMessage({ address: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", message, signature }),
    ).toBe(false);
  });
});

describe("nonces", () => {
  it("single-use within purpose", async () => {
    const nonce = await issueNonce("LOGIN");
    expect(nonce).toMatch(/^[0-9a-f]+$/);
    expect(await consumeNonce(nonce, "LOGIN")).toBe(true);
    expect(await consumeNonce(nonce, "LOGIN")).toBe(false);
  });

  it("purpose must match", async () => {
    const nonce = await issueNonce("CONFIRM");
    expect(await consumeNonce(nonce, "LOGIN")).toBe(false);
    expect(await consumeNonce(nonce, "CONFIRM")).toBe(true);
  });

  it("expired nonce rejects", async () => {
    const nonce = await issueNonce("LOGIN");
    await db.siweNonce.update({ where: { nonce }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await consumeNonce(nonce, "LOGIN")).toBe(false);
  });
});
