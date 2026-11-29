// Real chain path: a genuine USDC transfer on local anvil → ingest with the
// real ChainReader → stored tier equals an independent recomputation.
import { execSync } from "node:child_process";
import { beforeAll, describe, expect, it } from "vitest";
import { createPublicClient, createWalletClient, http, parseAbi } from "viem";
import { privateKeyToAccount } from "viem/accounts";

process.env.DATABASE_URL = "file:./test.db";

const { LOCAL_RPC, USDC, makeChain } = await import("@/lib/chain");
const { db } = await import("@/lib/db");
const { resetDb } = await import("@/tests/helpers/reset");
const { ingestTransfer } = await import("@/lib/seals/ingest");
const { scoreSeal } = await import("@/lib/seals/rarity");
const { getSealsByHash } = await import("@/lib/seals/query");

const chain = makeChain(LOCAL_RPC);
const pub = createPublicClient({ chain, transport: http(LOCAL_RPC) });
const sender = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
const wallet = createWalletClient({ chain, transport: http(LOCAL_RPC), account: sender });
const DEST = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" as const;
const MOCK_ABI = parseAbi(["function transfer(address to, uint256 v) returns (bool)"]);

let anvilUp = false;
try {
  anvilUp = (await pub.getChainId().catch(() => 0)) === 99901;
} catch {
  anvilUp = false;
}
const d = anvilUp ? describe : describe.skip;
if (!anvilUp) console.warn("⚠ local anvil (8549) not running — skipping seals-anvil test");

d("seals on local anvil", () => {
  beforeAll(async () => {
    execSync("npx prisma db push --skip-generate --accept-data-loss", { env: { ...process.env }, stdio: "pipe" });
    await resetDb(db);
  });

  it("seals a real transfer and the stored tier recomputes identically", async () => {
    const human = await db.user.create({ data: { type: "HUMAN", username: "nova", address: sender.address, avatarSeed: "n" } });
    const hash = await wallet.writeContract({ address: USDC, abi: MOCK_ABI, functionName: "transfer", args: [DEST, 2_500_000n] });
    const receipt = await pub.waitForTransactionReceipt({ hash });

    // Provisional before ingest: no row written.
    const t = await db.transfer.create({
      data: {
        kind: "SEND", fromUserId: human.id, fromAddress: sender.address, toAddress: DEST, amountMicro: 2_500_000n,
        token: "USDC", status: "CONFIRMED", txHash: hash, blockNumber: receipt.blockNumber, confirmedAt: new Date(),
      },
    });
    const prov = await getSealsByHash(hash);
    expect(prov?.provisional).toBe(true);
    expect(await db.seal.count()).toBe(0);

    const r = await ingestTransfer(t.id);
    const s = r.seal!;
    expect(s.ordinal).toBe(1);
    expect(s.blockNumber).toBe(receipt.blockNumber);

    const block = await pub.getBlock({ blockNumber: receipt.blockNumber });
    const again = scoreSeal({
      kind: "PAYMENT",
      txHash: hash,
      amount: 2_500_000n,
      decimals: 6,
      ordinal: 1,
      blockTime: new Date(Number(block.timestamp) * 1000),
      isFirstUserSend: true,
    });
    expect(again.tier).toBe(s.tier);
    expect(again.score).toBe(s.score);
    expect(again.traits).toEqual(JSON.parse(s.traits));
    expect(JSON.parse(s.traits).map((x: { key: string }) => x.key)).toContain("ordinal.genesis");

    const indexed = await getSealsByHash(hash);
    expect(indexed?.provisional).toBe(false);
    expect(indexed?.seals[0].ordinal).toBe(1);
  });
});
