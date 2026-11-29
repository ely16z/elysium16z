"use client";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { ActivityFeed } from "@/components/ActivityFeed";
import { AgentCards } from "@/components/AgentCards";
import { BalanceHero } from "@/components/BalanceHero";
import { Nav } from "@/components/Nav";
import { PairAgentWizard } from "@/components/PairAgentWizard";
import { QuickActions, type QuickAction } from "@/components/QuickActions";
import { RequestModal } from "@/components/RequestModal";
import { RequestsPanel } from "@/components/RequestsPanel";
import { SendModal } from "@/components/SendModal";
import { StocksRow } from "@/components/StocksRow";
import { TopUpModal } from "@/components/TopUpModal";
import { getJson, type ActivityItem, type AgentRow, type RequestRow, type WalletData } from "@/lib/apiTypes";
import { useSession } from "@/lib/useSession";
import { useStream } from "@/lib/useStream";

export default function Home() {
  const router = useRouter();
  const { user, loading, wallet: walletCtx } = useSession();
  const [wallet, setWallet] = useState<WalletData | null>(null);
  const [agents, setAgents] = useState<AgentRow[]>([]);
  const [requests, setRequests] = useState<RequestRow[]>([]);
  const [activity, setActivity] = useState<ActivityItem[]>([]);
  const [activityLoading, setActivityLoading] = useState(true);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [modal, setModal] = useState<QuickAction | null>(null);
  const [prefill, setPrefill] = useState<RequestRow | null>(null);
  const [pulse, setPulse] = useState(0);

  const refreshAll = useCallback(async () => {
    const [w, a, r, act] = await Promise.allSettled([
      getJson<WalletData>("/api/wallet"),
      getJson<{ agents: AgentRow[] }>("/api/agents"),
      getJson<{ requests: RequestRow[] }>("/api/requests?box=incoming"),
      getJson<{ items: ActivityItem[]; nextBefore: string | null }>("/api/activity"),
    ]);
    if (w.status === "fulfilled") setWallet(w.value);
    if (a.status === "fulfilled") setAgents(a.value.agents);
    if (r.status === "fulfilled") setRequests(r.value.requests);
    if (act.status === "fulfilled") {
      setActivity(act.value.items);
      setNextBefore(act.value.nextBefore);
    }
    setActivityLoading(false);
  }, []);

  useEffect(() => {
    if (!loading && !user) router.replace("/");
  }, [loading, user, router]);

  useEffect(() => {
    if (user) void refreshAll();
  }, [user, refreshAll]);

  useStream(
    useCallback(
      (type: string) => {
        void refreshAll();
        if (type === "transfer.confirmed" || type === "transfer.received") setPulse((p) => p + 1);
      },
      [refreshAll],
    ),
    !!user,
  );

  const loadMore = useCallback(async () => {
    if (!nextBefore) return;
    const more = await getJson<{ items: ActivityItem[]; nextBefore: string | null }>(
      `/api/activity?before=${encodeURIComponent(nextBefore)}`,
    );
    setActivity((a) => [...a, ...more.items]);
    setNextBefore(more.nextBefore);
  }, [nextBefore]);

  if (loading || !user) return null;

  return (
    <>
      <Nav />
      <main className="mx-auto max-w-6xl space-y-5 px-5 py-6">
        <div className="grid gap-5 lg:grid-cols-[1fr_360px]">
          <div className="space-y-5">
            <BalanceHero wallet={wallet} pulse={pulse} />
            <QuickActions
              chainMode={walletCtx.chainMode}
              onAction={(a) => {
                setPrefill(null);
                setModal(a);
              }}
            />
            {wallet && <StocksRow stocks={wallet.stocks} />}
            <ActivityFeed
              items={activity}
              me={user.username}
              loading={activityLoading}
              onLoadMore={() => void loadMore()}
              hasMore={nextBefore !== null}
            />
          </div>
          <div className="space-y-5">
            <RequestsPanel
              requests={requests}
              onPay={(r) => {
                setPrefill(r);
                setModal("send");
              }}
              onChanged={() => void refreshAll()}
            />
            <AgentCards agents={agents} onPair={() => setModal("pair")} />
          </div>
        </div>
      </main>

      <SendModal
        open={modal === "send"}
        onClose={() => setModal(null)}
        me={wallet}
        prefillRequest={prefill}
        onDone={() => {
          setModal(null);
          setPulse((p) => p + 1);
          void refreshAll();
        }}
      />
      <RequestModal
        open={modal === "request"}
        onClose={() => setModal(null)}
        onDone={() => {
          setModal(null);
          void refreshAll();
        }}
      />
      <PairAgentWizard
        open={modal === "pair"}
        onClose={() => {
          setModal(null);
          void refreshAll();
        }}
        me={wallet}
      />
      <TopUpModal
        open={modal === "topup"}
        onClose={() => setModal(null)}
        me={wallet}
        onDone={() => {
          setModal(null);
          setPulse((p) => p + 1);
          void refreshAll();
        }}
      />
    </>
  );
}
