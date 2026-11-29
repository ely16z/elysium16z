"use client";
import Link from "next/link";
import { useState } from "react";
import type { ActivityItem, TransferRow } from "@/lib/apiTypes";
import { isEnabled } from "@/lib/features";
import { timeAgo, txUrl } from "@/lib/format";
import { Amount } from "./Amount";
import { Avatar } from "./Avatar";
import { Glass } from "./Glass";

const KIND_LABEL: Record<Exclude<TransferRow["kind"], "SWAP">, string> = {
  SEND: "paid",
  FUND: "funded",
  SWEEP: "swept back to",
  GAS_FUND: "gassed up",
  TOPUP: "topped up",
};

function SwapLine({ t }: { t: TransferRow }) {
  // SWAP rows always originate from the agent (fromUserId), and `token` is
  // the input ticker — USDC for a buy, the stock ticker for a sell (spec §4).
  const isBuy = t.token === "USDC";
  const verb = isBuy ? "bought" : "sold";
  const asset = isBuy ? t.outputToken : t.token;
  const inputDp = isBuy ? 6 : 18; // USDC is 6dp; stock tokens are 18dp.
  const outputDp = isBuy ? 18 : 6;
  const inputAmount = Number(t.amountMicro) / 10 ** inputDp;
  const outputAmount = t.outputAmountMicro !== null ? Number(t.outputAmountMicro) / 10 ** outputDp : null;
  return (
    <div className="flex items-center gap-3 py-3">
      <Avatar seed={t.from?.avatarSeed ?? t.fromAddress} size={34} agent={t.from?.type === "AGENT"} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm">
          <span className="font-medium">{t.from ? `@${t.from.username}` : "agent"}</span>{" "}
          <span className="text-(--ink-dim)">{verb}</span>{" "}
          <span className="font-medium">{asset ?? "?"}</span>
          {t.feeTierBps !== null && (
            <span className="text-(--ink-faint)"> · {t.feeTierBps / 100}bp</span>
          )}
        </p>
        <p className="mt-0.5 flex items-center gap-2 text-xs text-(--ink-faint)">
          {timeAgo(t.createdAt)}
          {t.status === "PENDING" && <span className="text-(--cyan)">confirming…</span>}
          {t.status === "FAILED" && <span className="text-(--danger)">failed</span>}
          {t.txHash && (
            <a className="transition-colors hover:text-(--ink-dim)" href={txUrl(t.txHash)} target="_blank" rel="noreferrer">
              tx ↗
            </a>
          )}
          {t.txHash && t.status === "CONFIRMED" && isEnabled("seals") && (
            <Link className="text-(--cyan) transition-opacity hover:opacity-80" href={`/seal/${t.txHash}`}>
              seal ✦
            </Link>
          )}
        </p>
      </div>
      <div className="text-right">
        <p className="font-[family-name:var(--font-mono)] text-sm">
          {isBuy ? "+" : "-"}
          {outputAmount !== null ? outputAmount.toLocaleString("en-US", { maximumFractionDigits: 6 }) : "…"}{" "}
          <span className="text-(--ink-dim)">{isBuy ? t.outputToken ?? "?" : "USDC"}</span>
        </p>
        <p className="mt-0.5 text-[11px] text-(--ink-faint)">
          {inputAmount.toLocaleString("en-US", { maximumFractionDigits: 6 })} {t.token}
        </p>
      </div>
    </div>
  );
}

function TransferLine({ t, me }: { t: TransferRow; me: string }) {
  if (t.kind === "SWAP") return <SwapLine t={t} />;
  const outgoing = t.from?.username === me || (t.from === null && t.to === null);
  const other = outgoing ? t.to : t.from;
  const isEth = t.token === "HYPE";
  return (
    <div className="flex items-center gap-3 py-3">
      <Avatar seed={(other ?? t.from ?? t.to)?.avatarSeed ?? t.toAddress} size={34} agent={other?.type === "AGENT"} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm">
          <span className="font-medium">{t.from ? `@${t.from.username}` : "external"}</span>{" "}
          <span className="text-(--ink-dim)">{KIND_LABEL[t.kind]}</span>{" "}
          <span className="font-medium">{t.to ? `@${t.to.username}` : "an address"}</span>
          {t.memo && <span className="text-(--ink-dim)"> · “{t.memo}”</span>}
        </p>
        <p className="mt-0.5 flex items-center gap-2 text-xs text-(--ink-faint)">
          {timeAgo(t.createdAt)}
          {t.status === "PENDING" && <span className="text-(--cyan)">confirming…</span>}
          {t.status === "FAILED" && <span className="text-(--danger)">failed</span>}
          {t.txHash && (
            <a className="transition-colors hover:text-(--ink-dim)" href={txUrl(t.txHash)} target="_blank" rel="noreferrer">
              tx ↗
            </a>
          )}
          {t.txHash && t.status === "CONFIRMED" && t.token === "USDC" && isEnabled("seals") && (
            <Link className="text-(--cyan) transition-opacity hover:opacity-80" href={`/seal/${t.txHash}`}>
              seal ✦
            </Link>
          )}
        </p>
      </div>
      {isEth ? (
        <span className="font-[family-name:var(--font-mono)] text-sm text-(--ink-dim)">
          {(Number(t.amountMicro) / 1e18).toFixed(4)} HYPE
        </span>
      ) : (
        <Amount micro={t.amountMicro} size="sm" sign={outgoing ? "-" : "+"} />
      )}
    </div>
  );
}

export function ActivityFeed({
  items,
  me,
  loading,
  onLoadMore,
  hasMore,
}: {
  items: ActivityItem[];
  me: string;
  loading: boolean;
  onLoadMore: () => void;
  hasMore: boolean;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Glass pad={false} className="px-5 py-2">
      <h2 className="border-b border-(--glass-border) py-3 text-xs font-medium uppercase tracking-[0.14em] text-(--ink-dim)">
        Activity
      </h2>
      {loading ? (
        <div className="space-y-3 py-4">
          {[0, 1, 2].map((i) => (
            <div key={i} className="shimmer h-10 w-full" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="py-10 text-center">
          <p className="text-3xl">✦</p>
          <p className="mt-2 text-sm text-(--ink-dim)">Quiet skies. Send your first payment to light them up.</p>
        </div>
      ) : (
        <div className="divide-y divide-[rgba(255,255,255,0.05)]">
          {items.map((item) =>
            item.type === "transfer" ? (
              <TransferLine key={item.transfer.id} t={item.transfer} me={me} />
            ) : (
              <div key={item.request.id} className="flex items-center gap-3 py-3">
                <Avatar seed={item.request.requester?.avatarSeed ?? "?"} size={34} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm">
                    <span className="font-medium">@{item.request.requester?.username}</span>{" "}
                    <span className="text-(--ink-dim)">requested from</span>{" "}
                    <span className="font-medium">@{item.request.payer?.username}</span>
                    {item.request.memo && <span className="text-(--ink-dim)"> · “{item.request.memo}”</span>}
                  </p>
                  <p className="mt-0.5 text-xs text-(--ink-faint)">
                    {timeAgo(item.request.createdAt)} ·{" "}
                    {item.request.status === "PENDING" ? "awaiting" : item.request.status.toLowerCase()}
                  </p>
                </div>
                <Amount micro={item.request.amountMicro} size="sm" />
              </div>
            ),
          )}
        </div>
      )}
      {hasMore && !loading && (
        <button
          className="w-full cursor-pointer border-t border-(--glass-border) py-3 text-xs text-(--ink-dim) transition-colors hover:text-(--ink)"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            Promise.resolve(onLoadMore()).finally(() => setBusy(false));
          }}
        >
          {busy ? "loading…" : "Load more"}
        </button>
      )}
    </Glass>
  );
}
