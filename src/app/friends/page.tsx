"use client";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { Avatar } from "@/components/Avatar";
import { Button } from "@/components/Button";
import { Glass } from "@/components/Glass";
import { Nav } from "@/components/Nav";
import { SendModal } from "@/components/SendModal";
import { useToast } from "@/components/Toast";
import { getJson, postJson, type UserSummary, type WalletData } from "@/lib/apiTypes";
import { RecipientPicker } from "@/components/RecipientPicker";
import { useSession } from "@/lib/useSession";

type FriendLists = {
  friends: { id: string; user: UserSummary }[];
  incoming: { id: string; user: UserSummary }[];
  outgoing: { id: string; user: UserSummary }[];
};

export default function FriendsPage() {
  const router = useRouter();
  const { user, loading } = useSession();
  const { toast } = useToast();
  const [lists, setLists] = useState<FriendLists | null>(null);
  const [me, setMe] = useState<WalletData | null>(null);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<UserSummary | null>(null);
  const [sendTo, setSendTo] = useState<UserSummary | null>(null);

  const refresh = useCallback(async () => {
    const [f, w] = await Promise.allSettled([getJson<FriendLists>("/api/friends"), getJson<WalletData>("/api/wallet")]);
    if (f.status === "fulfilled") setLists(f.value);
    if (w.status === "fulfilled") setMe(w.value);
  }, []);

  useEffect(() => {
    if (!loading && !user) router.replace("/");
    if (user) void refresh();
  }, [loading, user, router, refresh]);

  if (!user) return null;

  async function sendRequest() {
    const username = (picked?.username ?? query.replace(/^@/, "")).toLowerCase();
    if (!username) return;
    try {
      await postJson("/api/friends/request", { username });
      toast(`Friend request sent to @${username}`, "ok");
      setQuery("");
      setPicked(null);
      void refresh();
    } catch (e) {
      toast((e as Error).message, "err");
    }
  }

  async function act(path: string, msg: string, method = "POST") {
    try {
      await postJson(path, undefined, method);
      toast(msg, "ok");
      void refresh();
    } catch (e) {
      toast((e as Error).message, "err");
    }
  }

  return (
    <>
      <Nav />
      <main className="mx-auto max-w-3xl space-y-5 px-5 py-6">
        <Glass>
          <h1 className="mb-3 font-[family-name:var(--font-display)] text-lg font-semibold">Add a friend</h1>
          <div className="flex items-start gap-3">
            <div className="flex-1">
              <RecipientPicker value={query} onChange={setQuery} onPick={setPicked} label="" />
            </div>
            <Button onClick={() => void sendRequest()} disabled={!query}>
              Request
            </Button>
          </div>
        </Glass>

        {lists && lists.incoming.length > 0 && (
          <Glass pad={false} className="border-[rgba(240,171,252,0.25)] px-5 py-2">
            <h2 className="border-b border-(--glass-border) py-3 text-xs font-medium uppercase tracking-[0.14em] text-(--magenta)">
              Incoming requests
            </h2>
            <div className="divide-y divide-[rgba(255,255,255,0.05)]">
              {lists.incoming.map((r) => (
                <div key={r.id} className="flex items-center gap-3 py-3">
                  <Avatar seed={r.user.avatarSeed} size={34} />
                  <span className="flex-1 text-sm font-medium">@{r.user.username}</span>
                  <Button variant="ghost" className="px-3.5 py-1.5 text-xs" onClick={() => void act(`/api/friends/${r.id}/accept`, `You and @${r.user.username} are now friends`)}>
                    Accept
                  </Button>
                  <button
                    className="cursor-pointer px-2 py-1.5 text-xs text-(--ink-faint) hover:text-(--ink-dim)"
                    onClick={() => void act(`/api/friends/${r.id}/decline`, "Request declined")}
                  >
                    Decline
                  </button>
                </div>
              ))}
            </div>
          </Glass>
        )}

        <Glass pad={false} className="px-5 py-2">
          <h2 className="border-b border-(--glass-border) py-3 text-xs font-medium uppercase tracking-[0.14em] text-(--ink-dim)">
            Friends {lists ? `· ${lists.friends.length}` : ""}
          </h2>
          {!lists || lists.friends.length === 0 ? (
            <p className="py-10 text-center text-sm text-(--ink-dim)">
              No friends yet — request someone by @username above.
            </p>
          ) : (
            <div className="divide-y divide-[rgba(255,255,255,0.05)]">
              {lists.friends.map((f) => (
                <div key={f.id} className="flex items-center gap-3 py-3">
                  <Avatar seed={f.user.avatarSeed} size={36} />
                  <span className="flex-1 text-sm font-medium">@{f.user.username}</span>
                  <Button variant="ghost" className="px-3.5 py-1.5 text-xs" onClick={() => setSendTo(f.user)}>
                    Send
                  </Button>
                  <button
                    className="cursor-pointer px-2 py-1.5 text-xs text-(--ink-faint) hover:text-(--danger)"
                    onClick={() => void act(`/api/friends/${f.id}`, "Unfriended", "DELETE")}
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          )}
        </Glass>

        {lists && lists.outgoing.length > 0 && (
          <p className="text-center text-xs text-(--ink-faint)">
            waiting on: {lists.outgoing.map((o) => `@${o.user.username}`).join(", ")}
          </p>
        )}
      </main>

      <SendModal
        open={sendTo !== null}
        onClose={() => setSendTo(null)}
        me={me}
        prefillRequest={null}
        prefillTo={sendTo}
        onDone={() => {
          setSendTo(null);
          void refresh();
        }}
      />
    </>
  );
}
