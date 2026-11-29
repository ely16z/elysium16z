"use client";
import type { RequestRow } from "@/lib/apiTypes";
import { postJson } from "@/lib/apiTypes";
import { timeAgo } from "@/lib/format";
import { Amount } from "./Amount";
import { Avatar } from "./Avatar";
import { Glass } from "./Glass";
import { useToast } from "./Toast";

export function RequestsPanel({
  requests,
  onPay,
  onChanged,
}: {
  requests: RequestRow[];
  onPay: (r: RequestRow) => void;
  onChanged: () => void;
}) {
  const { toast } = useToast();
  const pending = requests.filter((r) => r.status === "PENDING");
  if (pending.length === 0) return null;
  return (
    <Glass pad={false} className="border-[rgba(240,171,252,0.25)] px-5 py-2">
      <h2 className="border-b border-(--glass-border) py-3 text-xs font-medium uppercase tracking-[0.14em] text-(--magenta)">
        Requests for you
      </h2>
      <div className="divide-y divide-[rgba(255,255,255,0.05)]">
        {pending.map((r) => (
          <div key={r.id} className="flex items-center gap-3 py-3">
            <Avatar seed={r.requester?.avatarSeed ?? "?"} size={34} agent={r.requester?.type === "AGENT"} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm">
                <span className="font-medium">@{r.requester?.username}</span>{" "}
                <span className="text-(--ink-dim)">asks for</span> <Amount micro={r.amountMicro} size="sm" />
              </p>
              <p className="mt-0.5 truncate text-xs text-(--ink-faint)">
                {r.memo ? `“${r.memo}” · ` : ""}
                {timeAgo(r.createdAt)}
              </p>
            </div>
            <div className="flex gap-2">
              <button
                className="cursor-pointer rounded-xl bg-gradient-to-r from-(--teal) to-(--cyan) px-3.5 py-1.5 text-xs font-semibold text-[#06202a] transition-all hover:brightness-110"
                onClick={() => onPay(r)}
              >
                Pay
              </button>
              <button
                className="cursor-pointer rounded-xl border border-(--glass-border) px-3 py-1.5 text-xs text-(--ink-dim) transition-colors hover:text-(--ink)"
                onClick={() => {
                  void postJson(`/api/requests/${r.id}/dismiss`)
                    .then(onChanged)
                    .catch((e) => toast((e as Error).message, "err"));
                }}
              >
                Dismiss
              </button>
            </div>
          </div>
        ))}
      </div>
    </Glass>
  );
}
