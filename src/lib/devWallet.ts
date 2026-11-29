"use client";
// Dev-only EIP-6963 wallet shim, LOCAL MODE ONLY. Announces a synthetic
// provider backed by one of anvil's well-known dev keys so the full UI works
// without a wallet extension. Never bundled into mainnet behavior: the
// provider refuses to exist unless chainMode === "local".
import {
  createWalletClient,
  createPublicClient,
  http,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { CHAIN_ID, LOCAL_RPC, makeChain } from "./chain";

const DEV_KEYS: Hex[] = [
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
];

export const DEV_WALLET_LS_KEY = "signet:devwallet";

export function installDevWallet(chainMode: "local" | "mainnet"): void {
  if (chainMode !== "local" || typeof window === "undefined") return;

  let index: number | null = null;
  const fromQuery = new URLSearchParams(window.location.search).get("devwallet");
  try {
    if (fromQuery !== null) {
      localStorage.setItem(DEV_WALLET_LS_KEY, fromQuery);
      index = Number(fromQuery);
    } else {
      const saved = localStorage.getItem(DEV_WALLET_LS_KEY);
      index = saved === null ? null : Number(saved);
    }
  } catch {
    index = fromQuery === null ? null : Number(fromQuery);
  }
  if (index === null || !Number.isInteger(index) || index < 0 || index >= DEV_KEYS.length) return;

  const account = privateKeyToAccount(DEV_KEYS[index]);
  const chain = makeChain(LOCAL_RPC);
  const wallet = createWalletClient({ account, chain, transport: http(LOCAL_RPC) });
  const pub = createPublicClient({ chain, transport: http(LOCAL_RPC) });

  const provider = {
    async request({ method, params }: { method: string; params?: unknown[] | object }): Promise<unknown> {
      const p = (params ?? []) as unknown[];
      switch (method) {
        case "eth_requestAccounts":
        case "eth_accounts":
          return [account.address];
        case "eth_chainId":
          return `0x${CHAIN_ID.toString(16)}`;
        case "personal_sign": {
          // params: [hexMessage, address]
          const hex = p[0] as Hex;
          const message = Buffer.from(hex.slice(2), "hex").toString("utf8");
          return account.signMessage({ message });
        }
        case "eth_sendTransaction": {
          const tx = p[0] as { to: Hex; data?: Hex; value?: Hex };
          return wallet.sendTransaction({
            to: tx.to,
            data: tx.data,
            value: tx.value ? BigInt(tx.value) : undefined,
          });
        }
        case "wallet_switchEthereumChain":
        case "wallet_addEthereumChain":
          return null; // always on the local chain
        default:
          return pub.request({ method, params } as Parameters<typeof pub.request>[0]);
      }
    },
    on() {},
    removeListener() {},
  };

  const detail = Object.freeze({
    info: {
      uuid: `signet-dev-${index}`,
      name: `Demo wallet #${index}`,
      icon: "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>",
      rdns: `dev.signet.wallet${index}`,
    },
    provider,
  });
  const announce = () => window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail }));
  window.addEventListener("eip6963:requestProvider", announce);
  announce();
}
