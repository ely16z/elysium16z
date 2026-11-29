"use client";
import { notFound, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useState } from "react";
import { Button } from "@/components/Button";
import { Nav } from "@/components/Nav";
import { SealCard } from "@/components/SealCard";
import { SealShowcase } from "@/components/SealShowcase";
import { getJson } from "@/lib/apiTypes";
import { isEnabled } from "@/lib/features";
import type { SealView } from "@/lib/seals/query";
import { useSession } from "@/lib/useSession";

type Tab = "latest" | "rarest" | "mine";

// useSearchParams needs a Suspense boundary in a client page.
export default function SealsPage() {
  if (!isEnabled("seals")) notFound();
  return (
    <Suspense fallback={null}>
      <SealsInner />
    </Suspense>
  );
}

function SealsInner() {
  const search = useSearchParams();
  const router = useRouter();
  const [hash, setHash] = useState("");
  const validHash = /^0x[0-9a-fA-F]{64}$/.test(hash.trim());
  const { user } = useSession();
  const [tab, setTab] = useState<Tab>("latest");
  const [seals, setSeals] = useState<SealView[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [showcase, setShowcase] = useState(search.get("showcase") === "1");
  const [rarest, setRarest] = useState<SealView[]>([]);

  const load = useCallback(async (t: Tab, after: string | null) => {
    setLoading(true);
    try {
      const r = await getJson<{ seals: SealView[]; nextCursor: string | null }>(`/api/seals?tab=${t}&limit=24${after ? `&cursor=${after}` : ""}`);
      setSeals((prev) => (after ? [...prev, ...r.seals] : r.seals));
      setCursor(r.nextCursor);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(tab, null);
  }, [tab, load]);

  useEffect(() => {
    if (!showcase) return;
    void getJson<{ seals: SealView[] }>("/api/seals?tab=rarest&limit=12").then((r) => setRarest(r.seals));
  }, [showcase]);

  const tabs: { key: Tab; label: string }[] = [
    { key: "latest", label: "Latest" },
    { key: "rarest", label: "Rarest" },
    ...(user ? [{ key: "mine" as Tab, label: "Mine" }] : []),
  ];

  return (
    <>
      <Nav />
      <main className="mx-auto max-w-6xl space-y-6 px-5 py-8">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="font-[family-name:var(--font-display)] text-3xl font-bold">
              Seals <span className="aurora-text">✦</span>
            </h1>
            <p className="mt-1 max-w-xl text-sm text-(--ink-dim)">
              Browse seals for confirmed ely16z payments, or look up a USDC transfer by its transaction hash.
              Seal rarity is computed from public chain data.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <div className="glass flex p-1">
              {tabs.map((t) => (
                <button
                  key={t.key}
                  onClick={() => setTab(t.key)}
                  className={`cursor-pointer rounded-xl px-3.5 py-1.5 text-sm transition-colors ${tab === t.key ? "bg-(--glass-strong) text-(--ink)" : "text-(--ink-dim) hover:text-(--ink)"}`}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <Button variant="ghost" onClick={() => setShowcase(true)}>
              Showcase
            </Button>
          </div>
        </div>

        <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
          event.preventDefault();
          if (validHash) router.push(`/seal/${hash.trim().toLowerCase()}`);
        }}>
          <label className="flex min-w-56 flex-1 flex-col gap-1 text-sm">
            Transaction hash
            <input className="glass px-3 py-2 font-mono" value={hash} onChange={(event) => setHash(event.target.value)} placeholder="0x…" />
          </label>
          <Button type="submit" disabled={!validHash}>Look up seal</Button>
        </form>

        {loading && seals.length === 0 ? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <div key={i} className="shimmer h-44" />
            ))}
          </div>
        ) : seals.length === 0 ? (
          <div className="glass py-16 text-center">
            <p className="text-3xl">✦</p>
            <p className="mt-2 text-sm text-(--ink-dim)">
              {tab === "mine" ? "You haven't made or received a sealed payment yet." : "No confirmed payment seals yet."}
            </p>
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {seals.map((s) => (
              <SealCard key={`${s.txHash}-${s.logIndex}`} seal={s} compact />
            ))}
          </div>
        )}

        {cursor && (
          <div className="flex justify-center">
            <Button variant="ghost" loading={loading} onClick={() => void load(tab, cursor)}>
              Load more
            </Button>
          </div>
        )}
      </main>

      {showcase && <SealShowcase seals={rarest} onClose={() => setShowcase(false)} />}
    </>
  );
}
