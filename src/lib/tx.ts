"use client";
// Client-side execution engine, ported from WARDIAL: every write is
// preflight-checked via eth_call through the same-origin RPC proxy
// immediately before the wallet is asked to sign; steps run strictly
// sequentially, each awaiting its receipt. Non-custodial — the only sender
// is the user's own wallet.
import { encodeFunctionData, numberToHex } from "viem";
import { CHAIN_ID, ERC20_ABI, LOCAL_WALLET_CHAIN_PARAMS, USDC, WALLET_CHAIN_PARAMS } from "./chain";
import type { Eip1193 } from "./wallet";

/** UTF-8 → 0x hex for personal_sign (browser-safe, no Buffer). */
export function utf8ToHex(s: string): `0x${string}` {
  const bytes = new TextEncoder().encode(s);
  let hex = "0x";
  for (const b of bytes) hex += b.toString(16).padStart(2, "0");
  return hex as `0x${string}`;
}

/** Switch (or add) chain 99901 on a provider; throws if the wallet stays elsewhere. */
export async function ensureChainOnProvider(provider: Eip1193, chainMode: "local" | "mainnet"): Promise<void> {
  const params = chainMode === "local" ? LOCAL_WALLET_CHAIN_PARAMS : WALLET_CHAIN_PARAMS;
  try {
    await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: params.chainId }] });
  } catch (e) {
    if ((e as { code?: number })?.code === 4902) {
      await provider.request({ method: "wallet_addEthereumChain", params: [params] });
    } else throw e;
  }
  const raw = await provider.request({ method: "eth_chainId" });
  const selected = typeof raw === "string" ? Number.parseInt(raw, 16) : Number.NaN;
  if (selected !== CHAIN_ID) {
    throw new Error(`Wallet is still on chain ${Number.isFinite(selected) ? selected : "?"} — switch to Elysium Mainnet (99901).`);
  }
}

const PROXY = "/api/rpc";
const RECEIPT_POLL_MS = 1500;
const RECEIPT_TIMEOUT_MS = 150_000;

export type TxStage = "preflight" | "sign" | "receipt";

export class TxError extends Error {
  stage: TxStage;
  constructor(stage: TxStage, message: string) {
    super(message);
    this.stage = stage;
  }
}

let rpcId = 1;
export async function proxyRpc(method: string, params: unknown[]): Promise<unknown> {
  const res = await fetch(PROXY, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: rpcId++, method, params }),
  });
  const json = (await res.json()) as { result?: unknown; error?: { message?: string } | string };
  if (json.error) {
    const msg = typeof json.error === "string" ? json.error : (json.error.message ?? "RPC error");
    throw new Error(msg);
  }
  return json.result;
}

export function describeTxError(e: unknown): string {
  if (e instanceof TxError) return e.message;
  const err = e as { code?: number; message?: string };
  if (err?.code === 4001 || /rejected|denied/i.test(err?.message ?? "")) return "Signature declined in wallet.";
  if (/revert|execution reverted/i.test(err?.message ?? "")) {
    return "Pre-flight reverted — check your balance and the amount.";
  }
  return (err?.message ?? "Transaction failed.").slice(0, 140);
}

async function assertWalletChain(provider: Eip1193): Promise<void> {
  const raw = await provider.request({ method: "eth_chainId" });
  const chainId = typeof raw === "string" ? Number.parseInt(raw, 16) : Number.NaN;
  if (chainId !== CHAIN_ID) {
    throw new TxError("preflight", `Wallet is on chain ${Number.isFinite(chainId) ? chainId : "?"} — switch to Elysium Mainnet (99901) and retry.`);
  }
}

type TxRequest = { from: string; to: string; data?: `0x${string}`; value?: bigint };

/** Simulate, sign via wallet, await receipt. Returns the tx hash. */
export async function sendTx(provider: Eip1193, tx: TxRequest): Promise<`0x${string}`> {
  await assertWalletChain(provider);
  const callObj: Record<string, string> = { from: tx.from, to: tx.to };
  if (tx.data) callObj.data = tx.data;
  if (tx.value !== undefined) callObj.value = numberToHex(tx.value);
  try {
    await proxyRpc("eth_call", [callObj, "latest"]); // free revert-check before the wallet opens
  } catch (e) {
    throw new TxError("preflight", describeTxError(e));
  }
  await assertWalletChain(provider); // chain may have changed while the preflight ran

  let hash: `0x${string}`;
  try {
    hash = (await provider.request({ method: "eth_sendTransaction", params: [callObj] })) as `0x${string}`;
  } catch (e) {
    throw new TxError("sign", describeTxError(e));
  }

  const deadline = Date.now() + RECEIPT_TIMEOUT_MS;
  for (;;) {
    const receipt = (await proxyRpc("eth_getTransactionReceipt", [hash]).catch(() => null)) as {
      status?: string;
    } | null;
    if (receipt) {
      if (receipt.status === "0x0") throw new TxError("receipt", "Transaction reverted on-chain.");
      return hash;
    }
    if (Date.now() > deadline) {
      throw new TxError("receipt", "No receipt after 150s — check the explorer for your transaction.");
    }
    await new Promise((r) => setTimeout(r, RECEIPT_POLL_MS));
  }
}

/** Wallet-signed USDC transfer (human sends, agent funding). */
export async function sendUsdg(p: {
  provider: Eip1193;
  from: string;
  to: `0x${string}`;
  amountMicro: bigint;
}): Promise<`0x${string}`> {
  const data = encodeFunctionData({ abi: ERC20_ABI, functionName: "transfer", args: [p.to, p.amountMicro] });
  return sendTx(p.provider, { from: p.from, to: USDC, data });
}

/** Wallet-signed native HYPE transfer (agent gas dust). */
export async function sendEth(p: {
  provider: Eip1193;
  from: string;
  to: `0x${string}`;
  wei: bigint;
}): Promise<`0x${string}`> {
  return sendTx(p.provider, { from: p.from, to: p.to, value: p.wei });
}

export type Step = { label: string; run: () => Promise<string | null> };
export type StepUpdate = {
  index: number;
  total: number;
  label: string;
  status: "preflight" | "done";
  txHash?: string;
};

/** Strictly sequential multi-step execution with progress callbacks. */
export async function runSteps(steps: Step[], onUpdate: (u: StepUpdate) => void): Promise<void> {
  for (let i = 0; i < steps.length; i++) {
    onUpdate({ index: i, total: steps.length, label: steps[i].label, status: "preflight" });
    const hash = await steps[i].run();
    onUpdate({ index: i, total: steps.length, label: steps[i].label, status: "done", txHash: hash ?? undefined });
  }
}
