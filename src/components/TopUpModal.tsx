"use client";
import { useEffect, useState } from "react";
import { encodeTopup, TOPUP_ROUTER } from "@/lib/elysiumSwap";
import { getJson, postJson, type WalletData } from "@/lib/apiTypes";
import { formatEth, txUrl } from "@/lib/format";
import { describeTxError, sendTx } from "@/lib/tx";
import { formatUsdg } from "@/lib/usdg";
import { useWallet } from "@/lib/wallet";
import { Amount } from "./Amount";
import { Button } from "./Button";
import { Field } from "./Field";
import { Modal } from "./Modal";

type Quote = {
  deadline: number;
  fee: number;
  ethWei: string;
  usdgOutMicro: string;
  minOutMicro: string;
};

export function TopUpModal({
  open,
  onClose,
  me,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  me: WalletData | null;
  onDone: () => void;
}) {
  const wallet = useWallet();
  const [eth, setEth] = useState("0.002");
  const [quote, setQuote] = useState<Quote | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [doneHash, setDoneHash] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setError(null);
      setDoneHash(null);
      setQuote(null);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setQuote(null);
    const wei = toWei(eth);
    if (wei === null || wei <= 0n) return;
    let active = true;
    const timer = setTimeout(() => {
      void getJson<Quote>(`/api/topup/quote?ethWei=${wei}`)
        .then((q) => {
          if (!active) return;
          setQuote(q);
          setError(null);
        })
        .catch((e) => { if (active) setError((e as Error).message); });
    }, 350);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [eth, open]);

  async function swap() {
    if (!quote || toWei(eth) !== BigInt(quote.ethWei)) return;
    if (Date.now() / 1000 >= quote.deadline) {
      setError("Quote expired. Change the amount to get a fresh quote.");
      return;
    }
    const provider = wallet.getProvider();
    if (!provider || !wallet.address) {
      setError("wallet not connected");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const data = encodeTopup(BigInt(quote.ethWei), BigInt(quote.minOutMicro), BigInt(quote.deadline));
      const txHash = await sendTx(provider, {
        from: wallet.address,
        to: TOPUP_ROUTER,
        data,
        value: BigInt(quote.ethWei),
      });
      setDoneHash(txHash);
      await postJson("/api/transfers/record", {
        txHash,
        to: wallet.address,
        amount: "0",
        kind: "TOPUP",
        minOutMicro: quote.minOutMicro,
      });
    } catch (e) {
      setError(describeTxError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="Top up USDC">
      {doneHash ? (
        <div className="aurora-pulse space-y-4 py-2 text-center">
          <p className="text-4xl">◇</p>
          <p className="text-lg">Top-up confirmed</p>
          <a className="text-sm text-(--cyan) hover:underline" href={txUrl(doneHash)} target="_blank" rel="noreferrer">
            View on explorer ↗
          </a>
          {error && <p className="text-sm text-(--danger)">The swap confirmed onchain. ely16z could not record it: {error}</p>}
          <Button className="w-full" onClick={onDone}>
            Done
          </Button>
        </div>
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-(--ink-dim)">
            Swap a little gas HYPE into USDC on Uniswap v4 — wallet-signed, with a 0.5% minimum-output guard.
          </p>
          <Field
            label="HYPE to swap"
            inputMode="decimal"
            value={eth}
            onChange={(e) => setEth(e.target.value)}
            suffix="HYPE"
            hint={me ? `gas balance: ${formatEth(BigInt(me.ethWei))} HYPE` : undefined}
          />
          {quote && (
            <div className="glass space-y-1 px-4 py-3 text-sm">
              <p>
                You receive ≈ <Amount micro={quote.usdgOutMicro} size="sm" />
              </p>
              <p className="text-xs text-(--ink-faint)">
                minimum received if the swap succeeds {formatUsdg(BigInt(quote.minOutMicro))} USDC · {quote.fee / 10_000}% pool
              </p>
            </div>
          )}
          {error && <p className="text-sm text-(--danger)">{error}</p>}
          <Button className="w-full" loading={busy} disabled={!quote} onClick={() => void swap()}>
            Swap in wallet →
          </Button>
        </div>
      )}
    </Modal>
  );
}

function toWei(eth: string): bigint | null {
  if (!/^\d+(\.\d+)?$/.test(eth.trim())) return null;
  const [w, f = ""] = eth.trim().split(".");
  if (w.length > 20 || f.length > 18) return null;
  return BigInt(w) * 10n ** 18n + BigInt(f.padEnd(18, "0") || "0");
}
