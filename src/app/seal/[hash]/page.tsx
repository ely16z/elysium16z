import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { SealCard } from "@/components/SealCard";
import { ShareSealButton } from "@/components/ShareSealButton";
import { EXPLORER } from "@/lib/chain";
import { getEnv } from "@/lib/env";
import { isEnabled } from "@/lib/features";
import { TIER_STYLE, formatSealAmount } from "@/lib/seals/display";
import { HASH_RE, getSealsByHash } from "@/lib/seals/query";

type Props = { params: Promise<{ hash: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { hash } = await params;
  if (!isEnabled("seals") || !HASH_RE.test(hash)) return {};
  const found = await getSealsByHash(hash);
  if (!found) return {};
  const s = found.seals[0];
  const title = `${TIER_STYLE[s.tier].label} seal — ${formatSealAmount(s.amount, s.decimals)} ${s.tokenSymbol}`;
  const site = getEnv().siteUrl;
  const image = `${site}/api/seal/${hash}/image`;
  return {
    title: `${title} · ely16z`,
    description: "A provably-ranked collectible derived from a real transaction on Elysium Mainnet. Anyone can recompute its rarity from the hash.",
    openGraph: { title, images: [{ url: image, width: 1200, height: 630 }] },
    twitter: { card: "summary_large_image", title, images: [image] },
  };
}

export default async function SealPage({ params }: Props) {
  if (!isEnabled("seals")) notFound();
  const { hash } = await params;
  if (!HASH_RE.test(hash)) notFound();
  const found = await getSealsByHash(hash);
  if (!found) notFound();
  const [primary, ...siblings] = found.seals;
  const url = `${getEnv().siteUrl}/seal/${hash}`;

  return (
    <main className="mx-auto max-w-2xl space-y-6 px-5 py-10">
      <header className="flex items-center justify-between">
        <Link href="/" className="font-[family-name:var(--font-display)] text-xl font-bold">
          <span className="aurora-text">ely16z</span>
        </Link>
        <Link href="/seals" className="text-sm text-(--ink-dim) hover:text-(--ink)">
          all seals →
        </Link>
      </header>

      <SealCard seal={primary} linked={false} />
      <ShareSealButton seal={primary} url={url} />

      {siblings.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-xs font-medium uppercase tracking-[0.14em] text-(--ink-dim)">Also in this transaction</h2>
          {siblings.map((s) => (
            <SealCard key={`${s.txHash}-${s.logIndex}`} seal={s} compact linked={false} />
          ))}
        </section>
      )}

      <section className="glass p-5 text-sm leading-relaxed text-(--ink-dim)">
        <h2 className="mb-2 font-[family-name:var(--font-display)] text-base font-semibold text-(--ink)">Check it yourself</h2>
        <p>
          Every trait above is computed from public chain data — the transaction hash, the amount, the block time, and
          the seal&apos;s position in chain order. Nothing is rolled. Open the transaction on{" "}
          <a className="text-(--cyan) hover:underline" href={`${EXPLORER}/tx/${hash}`} target="_blank" rel="noreferrer">
            Blockscout
          </a>{" "}
          and the same hash gives the same tier for anyone, forever. Scoring function version {primary.rarityVersion}.
        </p>
      </section>
    </main>
  );
}
