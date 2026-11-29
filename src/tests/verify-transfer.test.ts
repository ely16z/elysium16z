// Receipt verification against the local anvil chain.
import { describe, expect, it } from "vitest";
import { createPublicClient, createWalletClient, http, parseAbi } from "viem";
import { privateKeyToAccount } from "viem/accounts";

process.env.DATABASE_URL = "file:./test.db";

const { LOCAL_RPC, USDC, makeChain } = await import("@/lib/chain");
const { verifyUsdgTransferTx, verifyEthTransferTx } = await import("@/lib/verifyTransfer");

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
if (!anvilUp) console.warn("⚠ local anvil (8549) not running — skipping verify-transfer test");

d("verifyUsdgTransferTx", () => {
  it("accepts a genuine matching transfer and rejects mismatches", async () => {
    const hash = await wallet.writeContract({
      address: USDC,
      abi: MOCK_ABI,
      functionName: "transfer",
      args: [DEST, 1_230_000n],
    });
    await pub.waitForTransactionReceipt({ hash });

    const ok = await verifyUsdgTransferTx({
      txHash: hash,
      expectedFrom: sender.address,
      expectedTo: DEST,
      expectedAmountMicro: 1_230_000n,
    });
    expect(ok).toEqual({ ok: true, blockNumber: expect.any(BigInt) });

    const wrongAmount = await verifyUsdgTransferTx({
      txHash: hash,
      expectedFrom: sender.address,
      expectedTo: DEST,
      expectedAmountMicro: 999n,
    });
    expect(wrongAmount.ok).toBe(false);

    const wrongFrom = await verifyUsdgTransferTx({
      txHash: hash,
      expectedFrom: DEST,
      expectedTo: DEST,
      expectedAmountMicro: 1_230_000n,
    });
    expect(wrongFrom.ok).toBe(false);
  });

  it("rejects a nonexistent hash quickly", async () => {
    const r = await verifyUsdgTransferTx({
      txHash: `0x${"ab".repeat(32)}`,
      expectedFrom: sender.address,
      expectedTo: DEST,
      expectedAmountMicro: 1n,
    });
    expect(r.ok).toBe(false);
  });
});

d("verifyEthTransferTx", () => {
  it("accepts a genuine native transfer", async () => {
    const hash = await wallet.sendTransaction({ to: DEST, value: 12_345n });
    await pub.waitForTransactionReceipt({ hash });
    const ok = await verifyEthTransferTx({
      txHash: hash,
      expectedFrom: sender.address,
      expectedTo: DEST,
      expectedWei: 12_345n,
    });
    expect(ok.ok).toBe(true);
    const bad = await verifyEthTransferTx({
      txHash: hash,
      expectedFrom: sender.address,
      expectedTo: DEST,
      expectedWei: 999_999n,
    });
    expect(bad.ok).toBe(false);
  });
});
