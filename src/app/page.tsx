import Link from "next/link";
import { XIcon } from "@/components/Icons";
import { ConnectFlow } from "@/components/ConnectFlow";
import { TokenCard } from "@/components/TokenCard";
import { getEnv } from "@/lib/env";
import { isEnabled } from "@/lib/features";
import { CHAIN_ID, EXPLORER } from "@/lib/chain";

const FEATURES = [
  { title: "Pair an agent", body: "Give each agent a dedicated wallet and its own API key." },
  { title: "Set spending limits", body: "Choose how much an agent can send per payment and over 24 hours." },
  { title: "Verify payments", body: "Follow USDC transfers on the Elysium explorer." },
];

export default function Landing() {
  const { chainMode } = getEnv();
  return (
    <main className="ely-shell">
      <header className="ely-header">
        <Link href="/" className="ely-wordmark" aria-label="ely16z home">ely<span>16</span>z</Link>
        <nav aria-label="Main navigation">
          {isEnabled("seals") && <Link href="/seals">Seals</Link>}
          <Link href="/skill">Agent API</Link>
          <a href={EXPLORER} target="_blank" rel="noreferrer">Explorer</a>
        </nav>
      </header>

      <section className="ely-hero">
        <div className="ely-intro">
          <p className="ely-label ely-network">{chainMode === "mainnet" ? "Elysium Mainnet" : "Local development network"}</p>
          <h1>Agent payments<br className="hidden sm:block" /> <span>with limits.</span></h1>
          <p className="ely-description">Give each AI agent a wallet for USDC and set how much it can spend. You approve funding from your own wallet.</p>
          <div className="ely-actions">
            <ConnectFlow big />
            <Link href="/skill" className="ely-secondary">Read the agent docs</Link>
          </div>
        </div>

        <aside className="ely-policy" aria-labelledby="policy-title">
          <div className="ely-policy-header">
            <h2 id="policy-title">Agent spending policy</h2>
            <span>Example</span>
          </div>
          <div className="ely-policy-value"><span>$25.00</span><small>Daily limit</small></div>
          <dl>
            <div><dt>Per payment</dt><dd>5.00 USDC</dd></div>
            <div><dt>Settlement asset</dt><dd>USDC</dd></div>
            <div><dt>Chain ID</dt><dd>{CHAIN_ID}</dd></div>
          </dl>
        </aside>
      </section>

      <section className="ely-features" aria-label="How it works">
        {FEATURES.map(({ title, body }) => (
          <article key={title}>
            <h2>{title}</h2>
            <p>{body}</p>
          </article>
        ))}
      </section>

      <section className="ely-token" aria-label="Payment token details"><TokenCard /></section>
      <section className="glass mb-8 p-5 sm:p-6" aria-labelledby="ely-contract-title">
        <h2 id="ely-contract-title" className="font-[family-name:var(--font-display)] text-lg font-semibold">
          ely16z contract address
        </h2>
        <p className="mt-2 break-all font-mono text-sm">
          0x595bd48d4cbdd4d53db6dc3f775f4df70acedbd9
        </p>
      </section>
      <footer className="ely-footer">
        <span>ely16z on Elysium</span>
        <a className="inline-flex items-center gap-2" href="https://x.com/elysium16z" target="_blank" rel="noreferrer" aria-label="ely16z on X">
          <XIcon />
          <span>@elysium16z</span>
        </a>
      </footer>
    </main>
  );
}
