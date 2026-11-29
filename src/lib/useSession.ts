"use client";
// Client session state + the full SIWE login flow:
// connect wallet → ensure chain 99901 → sign nonce → verify → (claim @username).
import { useCallback, useEffect, useState } from "react";
import { useWallet } from "./wallet";
import { ensureChainOnProvider, utf8ToHex } from "./tx";

export type SessionUser = {
  id: string;
  type: "HUMAN" | "AGENT";
  username: string;
  address: string;
  avatarSeed: string;
  sealsPublic?: boolean;
};

type LoginResult = { ok: true } | { ok: false; needsUsername?: boolean; error?: string };

/** What a signature-free pre-check told us about the connected wallet. */
export type ConnectResult =
  | { ok: true; address: string; known: boolean; username?: string }
  | { ok: false; error: string };

export function useSession() {
  const wallet = useWallet();
  const [user, setUser] = useState<SessionUser | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/me");
      if (res.ok) {
        const body = (await res.json()) as { user: SessionUser };
        setUser(body.user);
      } else {
        setUser(null);
      }
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  /**
   * Connect the wallet and ask the server what it knows about this address —
   * no signature is requested here. Lets the UI collect a @username first, so
   * signing in costs exactly one wallet prompt.
   */
  const connectWallet = useCallback(
    async (rdns?: string): Promise<ConnectResult> => {
      const address = wallet.address && !rdns ? wallet.address : await wallet.connect(rdns);
      if (!address) return { ok: false, error: "wallet connection failed" };
      try {
        const res = await fetch(`/api/auth/status?address=${address}`);
        if (!res.ok) {
          // Say what actually broke — a wallet that connected fine should not
          // look like a wallet problem.
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          return { ok: false, error: body.error ? `signet isn't ready: ${body.error}` : "could not reach signet" };
        }
        const status = (await res.json()) as { known: boolean; username?: string };
        return { ok: true, address, known: status.known, username: status.username };
      } catch {
        return { ok: false, error: "could not reach signet" };
      }
    },
    [wallet],
  );

  const login = useCallback(
    async (username?: string, rdns?: string): Promise<LoginResult> => {
      let address = wallet.address;
      if (!address || rdns) {
        address = await wallet.connect(rdns);
        if (!address) return { ok: false, error: "wallet connection failed" };
      }
      const provider = wallet.getProvider();
      if (!provider) return { ok: false, error: "no wallet provider" };
      try {
        await ensureChainOnProvider(provider, wallet.chainMode);
      } catch (e) {
        return { ok: false, error: (e as Error).message };
      }

      const nres = await fetch("/api/auth/nonce", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ address }),
      });
      if (!nres.ok) return { ok: false, error: "could not get a login nonce" };
      const { message } = (await nres.json()) as { message: string };

      let signature: string;
      try {
        signature = (await provider.request({
          method: "personal_sign",
          params: [utf8ToHex(message), address],
        })) as string;
      } catch {
        return { ok: false, error: "signature declined" };
      }

      const vres = await fetch("/api/auth/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ address, message, signature, username }),
      });
      const body = (await vres.json()) as { user?: SessionUser; needsUsername?: boolean; error?: string };
      if (vres.ok && body.needsUsername) return { ok: false, needsUsername: true };
      if (!vres.ok) return { ok: false, error: body.error ?? "login failed" };
      setUser(body.user ?? null);
      return { ok: true };
    },
    [wallet],
  );

  const logout = useCallback(async () => {
    await fetch("/api/auth/logout", { method: "POST" });
    setUser(null);
    wallet.disconnect();
  }, [wallet]);

  return { user, loading, login, logout, refresh, connectWallet, wallet };
}
