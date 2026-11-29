// 1200×630 card for link unfurls. Satori (next/og) needs display:flex on any
// element with more than one child; keep every wrapper flex.
import { ImageResponse } from "next/og";
import { isEnabled } from "@/lib/features";
import { TIER_STYLE, formatSealAmount, partyName, shortHash, traitLabel } from "@/lib/seals/display";
import { HASH_RE, getSealsByHash } from "@/lib/seals/query";

type Ctx = { params: Promise<{ hash: string }> };

export async function GET(_req: Request, ctx: Ctx): Promise<Response> {
  if (!isEnabled("seals")) return new Response("Not found", { status: 404 });
  const { hash } = await ctx.params;
  if (!HASH_RE.test(hash)) return new Response("Not found", { status: 404 });
  const found = await getSealsByHash(hash);
  if (!found) return new Response("Not found", { status: 404 });
  const s = found.seals[0];
  const t = TIER_STYLE[s.tier];
  const amount = `${formatSealAmount(s.amount, s.decimals)} ${s.tokenSymbol}`;

  return new ImageResponse(
    (
      <div
        style={{
          width: 1200,
          height: 630,
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: 64,
          background: "linear-gradient(135deg, #070b14 0%, #0b1020 55%, #070b14 100%)",
          color: "#e6edf7",
          fontFamily: "sans-serif",
          position: "relative",
        }}
      >
        <div style={{ position: "absolute", right: -120, top: -160, width: 520, height: 520, borderRadius: 999, background: `radial-gradient(circle, ${t.glow}, transparent 68%)`, display: "flex" }} />
        <div style={{ position: "absolute", left: -140, bottom: -220, width: 520, height: 520, borderRadius: 999, background: "radial-gradient(circle, rgba(94,234,212,0.18), transparent 68%)", display: "flex" }} />

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
            <div style={{ display: "flex", fontSize: 34, fontWeight: 700, letterSpacing: -1 }}>ely16z</div>
            <div style={{ display: "flex", fontSize: 22, color: "#93a1b7" }}>✦ seal</div>
          </div>
          <div style={{ display: "flex", padding: "10px 20px", borderRadius: 999, border: `2px solid ${t.color}`, color: t.color, fontSize: 26, fontWeight: 700, letterSpacing: 3, textTransform: "uppercase" }}>
            {t.label}
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "flex", fontSize: 92, fontWeight: 700, letterSpacing: -3, lineHeight: 1 }}>{amount}</div>
          <div style={{ display: "flex", fontSize: 30, color: "#93a1b7" }}>
            {partyName(s.from, s.fromAddress)} → {partyName(s.to, s.toAddress)}
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginTop: 8 }}>
            {s.traits.slice(0, 4).map((tr) => (
              <div key={tr.key} style={{ display: "flex", padding: "8px 16px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.14)", fontSize: 22, color: "#93a1b7" }}>
                {traitLabel(tr.key)} <span style={{ color: t.color, marginLeft: 8 }}>+{tr.points}</span>
              </div>
            ))}
          </div>
        </div>

        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 24, color: "#5c6a80" }}>
          <div style={{ display: "flex" }}>{s.ordinal !== null ? `seal #${s.ordinal}` : "unranked"} · score {s.score}</div>
          <div style={{ display: "flex" }}>{shortHash(s.txHash)} · Elysium Mainnet</div>
        </div>
      </div>
    ),
    { width: 1200, height: 630 },
  );
}
