// Display helpers shared across the UI.
import { EXPLORER } from "./chain";

export function shortAddr(a: string): string {
  return a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a;
}

export function txUrl(hash: string): string {
  return `${EXPLORER}/tx/${hash}`;
}

export function addrUrl(a: string): string {
  return `${EXPLORER}/address/${a}`;
}

export function timeAgo(iso: string): string {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export function formatEth(wei: bigint, dp = 5): string {
  const s = (Number(wei) / 1e18).toFixed(dp);
  return s.replace(/\.?0+$/, "") || "0";
}
