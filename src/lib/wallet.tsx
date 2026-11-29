"use client";
// EIP-6963 wallet layer — dependency-free, non-custodial. Ported from
// WARDIAL. Reads go through our API; the wallet provider is only ever asked
// to connect, switch chains, and sign.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { CHAIN_ID, LOCAL_WALLET_CHAIN_PARAMS, WALLET_CHAIN_PARAMS } from "./chain";
import { installDevWallet } from "./devWallet";

export type Eip1193 = {
  request: (args: { method: string; params?: unknown[] | object }) => Promise<unknown>;
  on?: (event: string, cb: (...a: unknown[]) => void) => void;
  removeListener?: (event: string, cb: (...a: unknown[]) => void) => void;
};

type AnnouncedWallet = { rdns: string; name: string; provider: Eip1193 };

type WalletCtx = {
  wallets: AnnouncedWallet[];
  address: string | null;
  chainId: number | null;
  onChain: boolean;
  connecting: boolean;
  provider: Eip1193 | null;
  chainMode: "local" | "mainnet";
  connect: (rdns?: string) => Promise<string | null>;
  disconnect: () => void;
  switchChain: () => Promise<void>;
  /** Synchronous access to the active provider (React state can lag connect()). */
  getProvider: () => Eip1193 | null;
};

const Ctx = createContext<WalletCtx | null>(null);
const LS_KEY = "signet:wallet";

export function emitLog(text: string, kind: "ok" | "err"): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("signet:log", { detail: { text, kind } }));
}

export function WalletProvider({
  children,
  chainMode,
}: {
  children: React.ReactNode;
  chainMode: "local" | "mainnet";
}) {
  const [wallets, setWallets] = useState<AnnouncedWallet[]>([]);
  const [address, setAddress] = useState<string | null>(null);
  const [chainId, setChainId] = useState<number | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [provider, setProvider] = useState<Eip1193 | null>(null);
  const activeRef = useRef<Eip1193 | null>(null);
  // Latched while an eth_requestAccounts popup is genuinely unresolved in the
  // wallet — firing a second request makes MetaMask reject with -32002.
  const requestInFlightRef = useRef(false);

  useEffect(() => {
    installDevWallet(chainMode);
    const found = new Map<string, AnnouncedWallet>();
    const onAnnounce = (e: Event) => {
      const detail = (e as CustomEvent).detail as {
        info?: { rdns?: string; name?: string };
        provider?: Eip1193;
      };
      if (!detail?.provider || !detail.info?.rdns) return;
      found.set(detail.info.rdns, {
        rdns: detail.info.rdns,
        name: detail.info.name ?? detail.info.rdns,
        provider: detail.provider,
      });
      setWallets([...found.values()]);
    };
    window.addEventListener("eip6963:announceProvider", onAnnounce as EventListener);
    window.dispatchEvent(new Event("eip6963:requestProvider"));
    const legacyTimer = setTimeout(() => {
      const eth = (window as unknown as { ethereum?: Eip1193 }).ethereum;
      if (found.size === 0 && eth) {
        found.set("injected", { rdns: "injected", name: "Injected wallet", provider: eth });
        setWallets([...found.values()]);
      }
    }, 400);
    return () => {
      window.removeEventListener("eip6963:announceProvider", onAnnounce as EventListener);
      clearTimeout(legacyTimer);
    };
  }, [chainMode]);

  const bind = useCallback((p: Eip1193) => {
    if (activeRef.current === p) {
      setProvider(p);
      return; // listeners already attached — don't stack duplicates
    }
    activeRef.current = p;
    setProvider(p);
    p.on?.("accountsChanged", (...a: unknown[]) => {
      const accs = a[0] as string[] | undefined;
      setAddress(accs && accs.length > 0 ? accs[0] : null);
    });
    p.on?.("chainChanged", (...a: unknown[]) => {
      const id = a[0] as string | undefined;
      setChainId(id ? parseInt(id, 16) : null);
    });
  }, []);

  const connect = useCallback(
    async (rdns?: string): Promise<string | null> => {
      const target =
        wallets.find((w) => w.rdns === rdns) ??
        wallets.find((w) => {
          try {
            return w.rdns === localStorage.getItem(LS_KEY);
          } catch {
            return false;
          }
        }) ??
        wallets[0];
      if (!target) {
        emitLog("No wallet found. Install MetaMask or Rabby, then reload.", "err");
        return null;
      }
      if (requestInFlightRef.current) {
        emitLog("Your wallet already has a connect request open — approve or dismiss it there first.", "err");
        return null;
      }
      setConnecting(true);
      let abandonedByTimeout = false;
      try {
        requestInFlightRef.current = true;
        const raw = target.provider.request({ method: "eth_requestAccounts" }) as Promise<string[]>;
        // The latch opens only when the wallet settles the request; a late
        // approval after our UI timeout is still honored.
        raw
          .then((accs) => {
            if (abandonedByTimeout && Array.isArray(accs) && accs.length > 0) {
              setAddress(accs[0]);
              bind(target.provider);
              void target.provider
                .request({ method: "eth_chainId" })
                .then((cid) => setChainId(parseInt(cid as string, 16)))
                .catch(() => {});
              try {
                localStorage.setItem(LS_KEY, target.rdns);
              } catch {
                /* fine */
              }
            }
          })
          .catch(() => {
            /* settled with rejection — latch release below is what matters */
          })
          .finally(() => {
            requestInFlightRef.current = false;
          });

        const timeout = new Promise<never>((_, rej) =>
          setTimeout(() => {
            abandonedByTimeout = true;
            rej(new Error("Wallet did not answer in 45s — it may be locked. Approving its popup will still connect."));
          }, 45_000),
        );
        const accs = (await Promise.race([raw, timeout])) as string[];
        const cid = (await Promise.race([target.provider.request({ method: "eth_chainId" }), timeout])) as string;
        setAddress(accs[0] ?? null);
        setChainId(parseInt(cid, 16));
        bind(target.provider);
        try {
          localStorage.setItem(LS_KEY, target.rdns);
        } catch {
          /* fine */
        }
        return accs[0] ?? null;
      } catch (e) {
        const err = e as { code?: number; message?: string };
        if (err?.code === 4001 || /rejected|denied/i.test(err?.message ?? "")) {
          emitLog("Connection declined in wallet.", "err");
        } else if (err?.code === -32002 || /already pending/i.test(err?.message ?? "")) {
          emitLog("Your wallet already has a connect request waiting — approve or dismiss it, then retry.", "err");
        } else {
          emitLog(err?.message?.slice(0, 160) ?? "Wallet connection failed.", "err");
        }
        return null;
      } finally {
        setConnecting(false);
      }
    },
    [wallets, bind],
  );

  // Silent restore of a previously-approved wallet.
  useEffect(() => {
    if (address || wallets.length === 0) return;
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(LS_KEY);
    } catch {
      /* fine */
    }
    const target = wallets.find((w) => w.rdns === saved);
    if (!target) return;
    (async () => {
      try {
        const accs = (await target.provider.request({ method: "eth_accounts" })) as string[];
        if (accs.length > 0) {
          const cid = (await target.provider.request({ method: "eth_chainId" })) as string;
          setAddress(accs[0]);
          setChainId(parseInt(cid, 16));
          bind(target.provider);
        }
      } catch {
        /* no silent session */
      }
    })();
  }, [wallets, address, bind]);

  const switchChain = useCallback(async () => {
    const p = activeRef.current;
    if (!p) throw new Error("No connected wallet.");
    const params = chainMode === "local" ? LOCAL_WALLET_CHAIN_PARAMS : WALLET_CHAIN_PARAMS;
    try {
      await p.request({ method: "wallet_switchEthereumChain", params: [{ chainId: params.chainId }] });
    } catch (e) {
      const code = (e as { code?: number })?.code;
      if (code === 4902) {
        await p.request({ method: "wallet_addEthereumChain", params: [params] });
      } else throw e;
    }
    const raw = await p.request({ method: "eth_chainId" });
    const selected = typeof raw === "string" ? Number.parseInt(raw, 16) : Number.NaN;
    if (selected !== CHAIN_ID) {
      throw new Error(`Wallet is still on chain ${Number.isFinite(selected) ? selected : "?"} — switch to Elysium Mainnet (99901).`);
    }
    setChainId(selected);
  }, [chainMode]);

  const disconnect = useCallback(() => {
    setAddress(null);
    setChainId(null);
    activeRef.current = null;
    setProvider(null);
    try {
      localStorage.removeItem(LS_KEY);
    } catch {
      /* fine */
    }
  }, []);

  const value = useMemo(
    () => ({
      wallets,
      address,
      chainId,
      onChain: chainId === CHAIN_ID,
      connecting,
      provider,
      chainMode,
      connect,
      disconnect,
      switchChain,
      getProvider: () => activeRef.current,
    }),
    [wallets, address, chainId, connecting, provider, chainMode, connect, disconnect, switchChain],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useWallet(): WalletCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error("useWallet outside WalletProvider");
  return v;
}
