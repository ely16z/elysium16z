// Client-safe presentation helpers for seals. No db, no node imports.
import { SOCIALS } from "../chain";
import { TRAITS, normalizeAmount, type Tier, type TraitKey } from "./rarity";
import type { SealView } from "./query";

export const TIER_STYLE: Record<Tier, { label: string; color: string; glow: string; rank: number }> = {
  COMMON: { label: "Common", color: "#93a1b7", glow: "rgba(147,161,183,0.22)", rank: 0 },
  UNCOMMON: { label: "Uncommon", color: "#5eead4", glow: "rgba(94,234,212,0.32)", rank: 1 },
  RARE: { label: "Rare", color: "#67e8f9", glow: "rgba(103,232,249,0.38)", rank: 2 },
  EPIC: { label: "Epic", color: "#a78bfa", glow: "rgba(167,139,250,0.45)", rank: 3 },
  LEGENDARY: { label: "Legendary", color: "#f0abfc", glow: "rgba(240,171,252,0.55)", rank: 4 },
};

/** Normalised amount with a grouped integer part: 1234567 (6dp) → "1.234567"; 100000000 → "100". */
export function formatSealAmount(amount: string, decimals: number): string {
  const norm = normalizeAmount(BigInt(amount), decimals);
  const [int, frac] = norm.split(".");
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return frac ? `${grouped}.${frac}` : grouped;
}

export function shortHash(h: string): string {
  return `${h.slice(0, 10)}…${h.slice(-6)}`;
}

export function traitLabel(key: TraitKey): string {
  return TRAITS[key]?.label ?? key;
}

export function sealPath(txHash: string): string {
  return `/seal/${txHash}`;
}

export function partyName(p: SealView["from"], address: string): string {
  return p ? `@${p.username}` : `${address.slice(0, 6)}…${address.slice(-4)}`;
}

export function shareText(seal: SealView, url: string): string {
  const tier = TIER_STYLE[seal.tier].label;
  const amount = `${formatSealAmount(seal.amount, seal.decimals)} ${seal.tokenSymbol}`;
  const ord = seal.ordinal ? ` · seal #${seal.ordinal}` : "";
  return `${tier} seal — ${amount} on Signet${ord}\n$${SOCIALS.xHandle.replace("@", "")} ${url}`;
}

export function xIntentUrl(text: string): string {
  return `https://x.com/intent/tweet?text=${encodeURIComponent(text)}`;
}

/** How long showcase mode holds each seal — the demo capture paces itself by it. */
export const SHOWCASE_INTERVAL_MS = 4000;
