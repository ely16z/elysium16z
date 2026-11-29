"use client";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { Avatar } from "@/components/Avatar";
import { Button } from "@/components/Button";
import { Field } from "@/components/Field";
import { Glass } from "@/components/Glass";
import { Nav } from "@/components/Nav";
import { useToast } from "@/components/Toast";
import { getJson, postJson } from "@/lib/apiTypes";
import { walletConfirm } from "@/lib/confirm";
import { isEnabled } from "@/lib/features";
import { useSession } from "@/lib/useSession";

type WebhookRow = { id: string; url: string; events: string; delivered: number; failed: number };

export default function SettingsPage() {
  const router = useRouter();
  const { user, loading, refresh, wallet } = useSession();
  const { toast } = useToast();
  const [username, setUsername] = useState("");
  const [hooks, setHooks] = useState<WebhookRow[]>([]);
  const [hookUrl, setHookUrl] = useState("");
  const [newSecret, setNewSecret] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [sealsPublic, setSealsPublic] = useState(true);

  const load = useCallback(async () => {
    const r = await getJson<{ webhooks: WebhookRow[] }>("/api/webhooks").catch(() => ({ webhooks: [] }));
    setHooks(r.webhooks);
  }, []);

  useEffect(() => {
    if (!loading && !user) router.replace("/");
    if (user) {
      setUsername(user.username);
      setSealsPublic(user.sealsPublic ?? true);
      void load();
    }
  }, [loading, user, router, load]);

  if (!user) return null;

  async function saveUsername() {
    setBusy("username");
    try {
      await postJson("/api/me/username", { username });
      toast(`You are now @${username}`, "ok");
      void refresh();
    } catch (e) {
      toast((e as Error).message, "err");
    } finally {
      setBusy(null);
    }
  }

  async function addWebhook() {
    setBusy("hook");
    try {
      const provider = wallet.getProvider();
      if (!provider || !wallet.address) throw new Error("wallet not connected — reload and sign in");
      const confirm = await walletConfirm(provider, wallet.address, "webhooks.create", {
        url: hookUrl,
        events: "*",
      });
      const r = await postJson<{ secret: string }>("/api/webhooks", { url: hookUrl, events: "*", confirm });
      setNewSecret(r.secret);
      setHookUrl("");
      void load();
    } catch (e) {
      toast((e as Error).message, "err");
    } finally {
      setBusy(null);
    }
  }

  async function removeWebhook(id: string) {
    try {
      const provider = wallet.getProvider();
      if (!provider || !wallet.address) throw new Error("wallet not connected");
      const confirm = await walletConfirm(provider, wallet.address, "webhooks.delete", { webhookId: id });
      await postJson(`/api/webhooks/${id}`, { confirm }, "DELETE");
      toast("Webhook removed", "ok");
      void load();
    } catch (e) {
      toast((e as Error).message, "err");
    }
  }

  return (
    <>
      <Nav />
      <main className="mx-auto max-w-3xl space-y-5 px-5 py-6">
        <Glass>
          <h1 className="mb-4 font-[family-name:var(--font-display)] text-lg font-semibold">Profile</h1>
          <div className="flex items-center gap-4">
            <Avatar seed={user.avatarSeed} size={52} />
            <div className="flex-1">
              <Field label="Username" value={username} onChange={(e) => setUsername(e.target.value.toLowerCase())} suffix="@" />
            </div>
            <Button variant="ghost" loading={busy === "username"} onClick={() => void saveUsername()} disabled={username === user.username}>
              Save
            </Button>
          </div>
          <p className="mt-3 font-[family-name:var(--font-mono)] text-xs text-(--ink-faint)">{user.address}</p>
        </Glass>

        <Glass>
          <h2 className="mb-1 font-[family-name:var(--font-display)] text-lg font-semibold">Webhooks</h2>
          <p className="mb-4 text-sm text-(--ink-dim)">
            Get HMAC-signed POSTs for every payment, request, and agent event. Creating one asks for a wallet
            signature.
          </p>
          {newSecret && (
            <div className="mb-4 rounded-xl border border-[rgba(110,231,183,0.35)] bg-[rgba(110,231,183,0.07)] p-3.5">
              <p className="text-xs text-(--ok)">Signing secret — save it now, it cannot be retrieved later:</p>
              <p className="mt-1 break-all font-[family-name:var(--font-mono)] text-sm">{newSecret}</p>
            </div>
          )}
          <div className="flex items-start gap-3">
            <div className="flex-1">
              <Field placeholder="https://your-server.example/hooks/signet" value={hookUrl} onChange={(e) => setHookUrl(e.target.value)} />
            </div>
            <Button variant="ghost" loading={busy === "hook"} onClick={() => void addWebhook()} disabled={!hookUrl}>
              Add
            </Button>
          </div>
          {hooks.length > 0 && (
            <div className="mt-4 divide-y divide-[rgba(255,255,255,0.05)]">
              {hooks.map((h) => (
                <div key={h.id} className="flex items-center gap-3 py-2.5 text-sm">
                  <span className="flex-1 truncate font-[family-name:var(--font-mono)] text-xs">{h.url}</span>
                  <span className="text-xs text-(--ink-faint)">
                    ✓{h.delivered} ✕{h.failed}
                  </span>
                  <button className="cursor-pointer text-xs text-(--ink-faint) hover:text-(--danger)" onClick={() => void removeWebhook(h.id)}>
                    remove
                  </button>
                </div>
              ))}
            </div>
          )}
        </Glass>

        {isEnabled("seals") && (
          <Glass>
            <h2 className="mb-1 font-[family-name:var(--font-display)] text-lg font-semibold">Seals</h2>
            <p className="mb-4 text-sm text-(--ink-dim)">
              Every payment you make or receive is a seal. This controls whether yours appear in the public gallery
              and showcase. A seal is listed only when everyone in it has this on. It does not hide the seal&apos;s own
              page — that is public chain data either way.
            </p>
            <label className="flex cursor-pointer items-center gap-3 text-sm">
              <input
                type="checkbox"
                checked={sealsPublic}
                onChange={(e) => {
                  const enabled = e.target.checked;
                  setSealsPublic(enabled);
                  void postJson("/api/me/seals-public", { enabled })
                    .then(() => toast(enabled ? "Your seals are listed" : "Your seals are unlisted", "ok"))
                    .catch((err) => {
                      setSealsPublic(!enabled);
                      toast((err as Error).message, "err");
                    });
                }}
              />
              show my payments in the public gallery
            </label>
          </Glass>
        )}

        <Glass>
          <h2 className="mb-2 font-[family-name:var(--font-display)] text-lg font-semibold">Custody</h2>
          <p className="text-sm leading-relaxed text-(--ink-dim)">
            ely16z never holds your keys or your money — your balance lives at your address, and every human
            payment is signed by your wallet. The only server-managed keys are your agents&apos; small allowance
            wallets, which you can pause, sweep, or revoke above any time. There is no account to delete: sign out
            and your money is exactly where it always was — with you.
          </p>
        </Glass>
      </main>
    </>
  );
}
