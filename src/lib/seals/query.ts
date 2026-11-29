import { env } from "../env";
// Read models for seals: privacy-aware listings (spec §8) and lookup by hash
// with a never-persisted provisional render for seals-to-be (spec §6).
import { Prisma, type Seal } from "@prisma/client";
import { getAddress } from "viem";
import { SIGNET_TOKEN, USDC, USDC_DECIMALS } from "../chain";
import { db } from "../db";
import { chainReader, resolvePayment, type ChainReader } from "./ingest";
import { scoreSeal, type FiredTrait, type SealKind, type Tier } from "./rarity";

export const HASH_RE = /^0x[0-9a-fA-F]{64}$/;

export type SealParty = { username: string; avatarSeed: string; type: "HUMAN" | "AGENT" } | null;

export type SealView = {
  id: string | null;
  kind: SealKind;
  txHash: string;
  logIndex: number;
  blockNumber: string;
  blockTime: string;
  fromAddress: string;
  toAddress: string;
  amount: string;
  decimals: number;
  tokenSymbol: string;
  ordinal: number | null;
  ordinalRaced: boolean;
  score: number;
  tier: Tier;
  traits: FiredTrait[];
  rarityVersion: number;
  provisional: boolean;
  from: SealParty;
  to: SealParty;
};

type PartyMap = Map<string, SealParty>;

async function partiesFor(addresses: string[]): Promise<PartyMap> {
  const unique = [...new Set(addresses.map((a) => getAddress(a)))];
  const users = unique.length ? await db.user.findMany({ where: { address: { in: unique } } }) : [];
  const map: PartyMap = new Map();
  for (const u of users) map.set(u.address, { username: u.username, avatarSeed: u.avatarSeed, type: u.type as "HUMAN" | "AGENT" });
  return map;
}

function decimalsFor(symbol: string): number {
  return symbol === SIGNET_TOKEN.symbol ? SIGNET_TOKEN.decimals : USDC_DECIMALS;
}

function toView(s: Seal, parties: PartyMap): SealView {
  return {
    id: s.id,
    kind: s.kind as SealKind,
    txHash: s.txHash,
    logIndex: s.logIndex,
    blockNumber: s.blockNumber.toString(),
    blockTime: s.blockTime.toISOString(),
    fromAddress: s.fromAddress,
    toAddress: s.toAddress,
    amount: s.amount,
    decimals: decimalsFor(s.tokenSymbol),
    tokenSymbol: s.tokenSymbol,
    ordinal: s.ordinal,
    ordinalRaced: s.ordinalRaced,
    score: s.score,
    tier: s.tier as Tier,
    traits: JSON.parse(s.traits) as FiredTrait[],
    rarityVersion: s.rarityVersion,
    provisional: false,
    from: parties.get(getAddress(s.fromAddress)) ?? null,
    to: parties.get(getAddress(s.toAddress)) ?? null,
  };
}

/** Addresses of Signet users who opted out of public listings. */
async function optedOutAddresses(): Promise<string[]> {
  const users = await db.user.findMany({ where: { sealsPublic: false }, select: { address: true } });
  return users.map((u) => u.address);
}

export async function listSeals(p: {
  tab: "latest" | "rarest" | "mine";
  cursor?: string | null;
  limit?: number;
  viewerAddress?: string | null;
}): Promise<{ seals: SealView[]; nextCursor: string | null }> {
  const limit = Math.min(Math.max(p.limit ?? 24, 1), 60);

  let where: Prisma.SealWhereInput;
  if (p.tab === "mine") {
    if (!p.viewerAddress) return { seals: [], nextCursor: null };
    const me = getAddress(p.viewerAddress);
    where = { OR: [{ fromAddress: me }, { toAddress: me }] };
  } else {
    // Spec §8: listed only if every participating Signet user consents.
    const hidden = await optedOutAddresses();
    where = hidden.length ? { fromAddress: { notIn: hidden }, toAddress: { notIn: hidden } } : {};
  }

  const orderBy =
    p.tab === "rarest"
      ? [{ score: "desc" as const }, { blockNumber: "desc" as const }, { logIndex: "desc" as const }]
      : [{ blockNumber: "desc" as const }, { logIndex: "desc" as const }];

  const rows = await db.seal.findMany({
    where,
    orderBy,
    take: limit + 1,
    ...(p.cursor ? { cursor: { id: p.cursor }, skip: 1 } : {}),
  });
  // Cursor = last row of THIS page; the next query skips it. Using the popped
  // lookahead row here would silently drop one seal at every page boundary.
  let nextCursor: string | null = null;
  if (rows.length > limit) {
    rows.pop();
    nextCursor = rows[rows.length - 1].id;
  }
  const parties = await partiesFor(rows.flatMap((r) => [r.fromAddress, r.toAddress]));
  return { seals: rows.map((r) => toView(r, parties)), nextCursor };
}

export async function getSealsByHash(
  txHash: string,
  reader: ChainReader = chainReader,
): Promise<{ seals: SealView[]; provisional: boolean } | null> {
  if (!HASH_RE.test(txHash)) return null;
  const hash = txHash.toLowerCase();

  const rows = await db.seal.findMany({
    where: { txHash: { in: [hash, txHash] } },
    orderBy: { logIndex: "asc" },
  });
  if (rows.length) {
    const parties = await partiesFor(rows.flatMap((r) => [r.fromAddress, r.toAddress]));
    return { seals: rows.map((r) => toView(r, parties)), provisional: false };
  }

  // Provisional: a confirmed Signet payment the indexer hasn't reached.
  const transfer = await db.transfer.findFirst({ where: { txHash: { in: [hash, txHash] } } });
  if (transfer) {
    const resolved = await resolvePayment(transfer.id, reader);
    if ("skipped" in resolved) return null;
    // Ordinal and payment-context traits are omitted until indexed (spec §6).
    const scored = scoreSeal({
      kind: "PAYMENT",
      txHash: resolved.txHash,
      amount: resolved.amount,
      decimals: resolved.decimals,
      ordinal: null,
      blockTime: resolved.blockTime,
    });
    const parties = await partiesFor([resolved.fromAddress, resolved.toAddress]);
    return {
      provisional: true,
      seals: [
        {
          id: null,
          kind: "PAYMENT",
          txHash: resolved.txHash,
          logIndex: resolved.logIndex,
          blockNumber: resolved.blockNumber.toString(),
          blockTime: resolved.blockTime.toISOString(),
          fromAddress: resolved.fromAddress,
          toAddress: resolved.toAddress,
          amount: resolved.amount.toString(),
          decimals: resolved.decimals,
          tokenSymbol: resolved.tokenSymbol,
          ordinal: null,
          ordinalRaced: false,
          score: scored.score,
          tier: scored.tier,
          traits: scored.traits,
          rarityVersion: scored.rarityVersion,
          provisional: true,
          from: parties.get(getAddress(resolved.fromAddress)) ?? null,
          to: parties.get(getAddress(resolved.toAddress)) ?? null,
        },
      ],
    };
  }

  // Generate a provisional seal directly from a public token transfer receipt.
  const token = env.chainMode === "mainnet" ? { address: USDC, decimals: USDC_DECIMALS, symbol: "USDC" } : SIGNET_TOKEN;
  const receipt = await reader.getReceipt(txHash as `0x${string}`);
  if (!receipt || !receipt.success) return null;
  const tokenLogs = receipt.transfers.filter((t) => t.token === getAddress(token.address));
  if (!tokenLogs.length) return null;
  const blockTime = await reader.getBlockTime(receipt.blockNumber);
  const parties = await partiesFor(tokenLogs.flatMap((l) => [l.from, l.to]));
  return {
    provisional: true,
    seals: tokenLogs
      .sort((a, b) => a.logIndex - b.logIndex)
      .map((l) => {
        const scored = scoreSeal({ kind: "TOKEN", txHash, amount: l.value, decimals: token.decimals, ordinal: null, blockTime });
        return {
          id: null,
          kind: "TOKEN" as const,
          txHash,
          logIndex: l.logIndex,
          blockNumber: receipt.blockNumber.toString(),
          blockTime: blockTime.toISOString(),
          fromAddress: l.from,
          toAddress: l.to,
          amount: l.value.toString(),
          decimals: token.decimals,
          tokenSymbol: token.symbol,
          ordinal: null,
          ordinalRaced: false,
          score: scored.score,
          tier: scored.tier,
          traits: scored.traits,
          rarityVersion: scored.rarityVersion,
          provisional: true,
          from: parties.get(l.from) ?? null,
          to: parties.get(l.to) ?? null,
        };
      }),
  };
}
