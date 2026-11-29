// On-chain verification of wallet-signed transfers before they enter the
// ledger. The client's claim is never trusted: the receipt must exist, have
// succeeded, and carry a Transfer log (or native value) matching exactly.
import { decodeFunctionData, getAddress, parseEventLogs } from "viem";
import { ERC20_ABI, USDC } from "./chain";
import { env } from "./env";
import { encodeTopup, POOL_MANAGER, TOPUP_ROUTER, TOPUP_ROUTER_ABI } from "./elysiumSwap";
import { publicClient } from "./rpc";

export type VerifyResult = { ok: true; blockNumber: bigint } | { ok: false; reason: string };

export async function verifyUsdgTransferTx(p: {
  txHash: `0x${string}`;
  expectedFrom: `0x${string}`;
  expectedTo: `0x${string}`;
  expectedAmountMicro: bigint;
}): Promise<VerifyResult> {
  const client = publicClient();
  const receipt = await client.getTransactionReceipt({ hash: p.txHash }).catch(() => null);
  if (!receipt) return { ok: false, reason: "transaction not found or not yet mined" };
  if (receipt.status !== "success") return { ok: false, reason: "transaction reverted" };

  const logs = parseEventLogs({
    abi: ERC20_ABI,
    eventName: "Transfer",
    logs: receipt.logs.filter((l) => getAddress(l.address) === USDC),
  });
  const match = logs.find(
    (l) =>
      getAddress(l.args.from) === getAddress(p.expectedFrom) &&
      getAddress(l.args.to) === getAddress(p.expectedTo) &&
      l.args.value === p.expectedAmountMicro,
  );
  if (!match) return { ok: false, reason: "no USDC Transfer log matching sender, recipient, and amount" };
  return { ok: true, blockNumber: receipt.blockNumber };
}

/**
 * Verify a Top-up swap: the receipt must contain a USDC Transfer INTO the
 * user's address of at least `minOutMicro` (the swap's guarded minimum).
 * Returns the actual amount received.
 */
export async function verifyTopupTx(p: {
  txHash: `0x${string}`;
  recipient: `0x${string}`;
  minOutMicro: bigint;
}): Promise<{ ok: true; blockNumber: bigint; amountMicro: bigint } | { ok: false; reason: string }> {
  const client = publicClient();
  const receipt = await client.getTransactionReceipt({ hash: p.txHash }).catch(() => null);
  if (!receipt) return { ok: false, reason: "transaction not found or not yet mined" };
  if (receipt.status !== "success") return { ok: false, reason: "transaction reverted" };
  const mainnet = env.chainMode === "mainnet";
  if (mainnet) {
    const tx = await client.getTransaction({ hash: p.txHash }).catch(() => null);
    if (!tx?.to || getAddress(tx.to) !== getAddress(TOPUP_ROUTER) || getAddress(tx.from) !== getAddress(p.recipient) || tx.value <= 0n) {
      return { ok: false, reason: "transaction was not submitted to the top-up router by this wallet" };
    }
    try {
      const { args } = decodeFunctionData({ abi: TOPUP_ROUTER_ABI, data: tx.input });
      if (tx.input.toLowerCase() !== encodeTopup(tx.value, p.minOutMicro, args[2]).toLowerCase()) {
        return { ok: false, reason: "transaction does not match the guarded top-up" };
      }
    } catch {
      return { ok: false, reason: "transaction does not match the guarded top-up" };
    }
  }
  const logs = parseEventLogs({
    abi: ERC20_ABI,
    eventName: "Transfer",
    logs: receipt.logs.filter((l) => getAddress(l.address) === USDC),
  });
  const match = logs.find((l) =>
    getAddress(l.args.to) === getAddress(p.recipient) &&
    l.args.value >= p.minOutMicro &&
    (!mainnet || getAddress(l.args.from) === getAddress(POOL_MANAGER)),
  );
  if (!match) return { ok: false, reason: "no USDC credited to your address at or above the guarded minimum" };
  return { ok: true, blockNumber: receipt.blockNumber, amountMicro: match.args.value };
}

export async function verifyEthTransferTx(p: {
  txHash: `0x${string}`;
  expectedFrom: `0x${string}`;
  expectedTo: `0x${string}`;
  expectedWei: bigint;
}): Promise<VerifyResult> {
  const client = publicClient();
  const [receipt, tx] = await Promise.all([
    client.getTransactionReceipt({ hash: p.txHash }).catch(() => null),
    client.getTransaction({ hash: p.txHash }).catch(() => null),
  ]);
  if (!receipt || !tx) return { ok: false, reason: "transaction not found or not yet mined" };
  if (receipt.status !== "success") return { ok: false, reason: "transaction reverted" };
  if (getAddress(tx.from) !== getAddress(p.expectedFrom)) return { ok: false, reason: "wrong sender" };
  if (!tx.to || getAddress(tx.to) !== getAddress(p.expectedTo)) return { ok: false, reason: "wrong recipient" };
  if (tx.value !== p.expectedWei) return { ok: false, reason: "wrong amount" };
  return { ok: true, blockNumber: receipt.blockNumber };
}
