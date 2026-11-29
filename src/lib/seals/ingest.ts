// Turn confirmed Signet transfers and $sig17z Transfer logs into Seal rows
// (spec §4, §6). Idempotent on (txHash, logIndex). Ordinals are chain-order
// within a kind; a late-arriving earlier-chain seal appends with
// ordinalRaced = true instead of renumbering anything already public.
import { Prisma, type Seal, type Transfer, type User } from "@prisma/client";
import { getAddress, parseEventLogs } from "viem";
import { ERC20_ABI, SIGNET_TOKEN, TRADEABLE, USDC, USDC_DECIMALS, type TradeableAsset } from "../chain";
import { db } from "../db";
import { isEnabled } from "../features";
import { publicClient } from "../rpc";
import { scoreSeal, type SealInput, type SealKind } from "./rarity";

export type DecodedTransfer = {
  token: `0x${string}`;
  logIndex: number;
  from: `0x${string}`;
  to: `0x${string}`;
  value: bigint;
};

export type ReceiptInfo = { success: boolean; blockNumber: bigint; transfers: DecodedTransfer[] };

/** The only chain access this module needs; tests inject a fake. */
export type ChainReader = {
  getReceipt(txHash: `0x${string}`): Promise<ReceiptInfo | null>;
  getBlockTime(blockNumber: bigint): Promise<Date>;
};

// USDC + $sig17z are always watched; whitelisted assets join whenever the
// autopilot list has them, so SWAP receipts have both legs decoded.
const WATCHED = new Set<string>([
  getAddress(USDC),
  getAddress(SIGNET_TOKEN.address),
  ...TRADEABLE.map((a) => getAddress(a.address)),
]);

export const chainReader: ChainReader = {
  async getReceipt(txHash) {
    const receipt = await publicClient().getTransactionReceipt({ hash: txHash }).catch(() => null);
    if (!receipt) return null;
    const logs = parseEventLogs({
      abi: ERC20_ABI,
      eventName: "Transfer",
      logs: receipt.logs.filter((l) => WATCHED.has(getAddress(l.address))),
    });
    return {
      success: receipt.status === "success",
      blockNumber: receipt.blockNumber,
      transfers: logs.map((l) => ({
        token: getAddress(l.address),
        logIndex: Number(l.logIndex ?? 0),
        from: getAddress(l.args.from),
        to: getAddress(l.args.to),
        value: l.args.value,
      })),
    };
  },
  async getBlockTime(blockNumber) {
    const block = await publicClient().getBlock({ blockNumber });
    return new Date(Number(block.timestamp) * 1000);
  },
};

export type TokenLog = {
  txHash: `0x${string}`;
  logIndex: number;
  blockNumber: bigint;
  from: `0x${string}`;
  to: `0x${string}`;
  value: bigint;
};

export type IngestResult = { seal: Seal; created: boolean } | { seal: null; skipped: string };

export type NewSeal = {
  kind: SealKind;
  txHash: string;
  logIndex: number;
  blockNumber: bigint;
  blockTime: Date;
  fromAddress: string;
  toAddress: string;
  amount: bigint;
  decimals: number;
  tokenSymbol: string;
  transferId: string | null;
  ctx: Pick<SealInput, "isFirstAgentSend" | "isFirstUserSend" | "secondsSinceFund" | "swap">;
};

/** Ascending (blockNumber, logIndex) — the order ordinals follow. */
export function byChainOrder(a: { blockNumber: bigint; logIndex: number }, b: { blockNumber: bigint; logIndex: number }): number {
  return a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1;
}

type TransferWithSender = Transfer & { fromUser: User | null };

function matchUsdgLog(transfers: DecodedTransfer[], t: Transfer): DecodedTransfer | null {
  const usdg = transfers.filter((x) => x.token === getAddress(USDC));
  const exact = usdg.find(
    (x) => x.from === getAddress(t.fromAddress) && x.to === getAddress(t.toAddress) && x.value === t.amountMicro,
  );
  if (exact) return exact;
  // A Top-up's USDC arrives from the pool, not from the row's sender — the
  // record route verified it on recipient + amount, so match the same way.
  if (t.kind === "TOPUP") {
    return usdg.find((x) => x.to === getAddress(t.toAddress) && x.value === t.amountMicro) ?? null;
  }
  return null;
}

/** PAYMENT-only rarity context, computed from Signet's own ledger + block times. */
async function paymentContext(t: TransferWithSender, blockTime: Date, reader: ChainReader): Promise<NewSeal["ctx"]> {
  const sender = t.fromUser;
  if (!sender || t.kind !== "SEND") return {};
  const block = t.blockNumber ?? 0n;
  const earlierSends = await db.transfer.count({
    where: {
      fromUserId: sender.id,
      kind: "SEND",
      status: "CONFIRMED",
      NOT: { id: t.id },
      OR: [
        { blockNumber: { lt: block } },
        { blockNumber: block, confirmedAt: { lt: t.confirmedAt ?? new Date(0) } },
      ],
    },
  });
  const isFirst = earlierSends === 0;
  const ctx: NewSeal["ctx"] = {
    isFirstAgentSend: sender.type === "AGENT" && isFirst,
    isFirstUserSend: sender.type === "HUMAN" && isFirst,
    secondsSinceFund: null,
  };
  if (sender.type === "AGENT") {
    const fund = await db.transfer.findFirst({
      where: { toUserId: sender.id, kind: "FUND", status: "CONFIRMED", blockNumber: { lte: block } },
      orderBy: [{ blockNumber: "desc" }, { confirmedAt: "desc" }],
    });
    if (fund?.blockNumber != null) {
      const fundTime = await reader.getBlockTime(fund.blockNumber);
      ctx.secondsSinceFund = Math.max(0, Math.round((blockTime.getTime() - fundTime.getTime()) / 1000));
    }
  }
  return ctx;
}

/** Everything needed to seal a confirmed transfer, or why it can't be. */
export async function resolvePayment(transferId: string, reader: ChainReader = chainReader): Promise<NewSeal | { skipped: string }> {
  const t = await db.transfer.findUnique({ where: { id: transferId }, include: { fromUser: true } });
  if (!t) return { skipped: "transfer not found" };
  if (t.status !== "CONFIRMED" || !t.txHash) return { skipped: "not a confirmed on-chain transfer" };
  // A SWAP's input USDC log incidentally matches a PAYMENT row (agent → router,
  // amount = amountIn) — steer callers to resolveSwap instead of quietly minting
  // the wrong kind for the same tx.
  if (t.kind === "SWAP") return { skipped: "SWAP transfers use resolveSwap" };
  if (t.token !== "USDC") return { skipped: "only USDC transfers become seals" };

  const receipt = await reader.getReceipt(t.txHash as `0x${string}`);
  if (!receipt || !receipt.success) return { skipped: "receipt missing or reverted" };
  const log = matchUsdgLog(receipt.transfers, t);
  if (!log) return { skipped: "no USDC Transfer log matches sender, recipient, and amount" };

  const blockTime = await reader.getBlockTime(receipt.blockNumber);
  return {
    kind: "PAYMENT",
    txHash: t.txHash,
    logIndex: log.logIndex,
    blockNumber: receipt.blockNumber,
    blockTime,
    fromAddress: log.from,
    toAddress: log.to,
    amount: log.value,
    decimals: USDC_DECIMALS,
    tokenSymbol: "USDC",
    transferId: t.id,
    ctx: await paymentContext(t, blockTime, reader),
  };
}

/** Looks up a ticker in USDC + the whitelist; returns the checksummed token address. */
function assetAddress(ticker: string, tradeable: readonly TradeableAsset[]): `0x${string}` | null {
  if (ticker === "USDC") return getAddress(USDC) as `0x${string}`;
  const a = tradeable.find((x) => x.ticker === ticker);
  return a ? (getAddress(a.address) as `0x${string}`) : null;
}

/** Base-unit decimals for USDC + the whitelist; null when the ticker is unknown. */
function assetDecimals(ticker: string, tradeable: readonly TradeableAsset[]): number | null {
  if (ticker === "USDC") return USDC_DECIMALS;
  return tradeable.find((x) => x.ticker === ticker)?.decimals ?? null;
}

/** The non-USDC ticker of a swap — the asset whose price the SWAP was tracking. */
function swapTicker(r: { token: string; outputToken: string | null }): string | null {
  if (r.token === "USDC") return r.outputToken;
  if (r.outputToken === "USDC") return r.token;
  return null;
}

/** USDC micro-volume of a swap — the input side for buys, the output side for sells. */
function swapUsdgVolume(r: { token: string; amountMicro: bigint; outputAmountMicro: bigint | null }): bigint {
  if (r.token === "USDC") return r.amountMicro;
  if (r.outputAmountMicro != null) return r.outputAmountMicro;
  return 0n;
}

/** SWAP-only rarity context (spec §7): first-trade, quote-to-exec delta, slippage, hot list, roundtrip. */
async function swapContext(
  t: Transfer,
  agent: `0x${string}`,
  inputAddr: `0x${string}`,
  blockTime: Date,
): Promise<NewSeal["ctx"]> {
  const priorSwaps = await db.seal.count({ where: { kind: "SWAP", fromAddress: agent } });
  const isFirstTrade = priorSwaps === 0;

  const quoteToExecMs = Math.max(0, blockTime.getTime() - t.createdAt.getTime());

  const quote = t.quoteAmountOut;
  const actualOut = t.outputAmountMicro;
  let slippageBps: number | null = null;
  if (quote != null && quote > 0n && actualOut != null) {
    // Signed bps: positive = under-filled, negative = over-filled — matches
    // `SealInput.swap.slippageBps` (spec §7).
    slippageBps = Number(((quote - actualOut) * 10_000n) / quote);
  }

  // Ticker.hot: top-5 by USDC-normalized volume in the previous hour. Confirmed
  // timestamps stand in for on-chain block times; both live inside the same
  // seconds-wide window.
  const hourAgo = new Date(blockTime.getTime() - 60 * 60 * 1000);
  const recent = await db.transfer.findMany({
    where: {
      kind: "SWAP",
      status: "CONFIRMED",
      confirmedAt: { gt: hourAgo, lte: blockTime },
    },
    select: { token: true, outputToken: true, amountMicro: true, outputAmountMicro: true },
  });
  const volumeByTicker = new Map<string, bigint>();
  for (const r of recent) {
    const tk = swapTicker(r);
    if (!tk) continue;
    volumeByTicker.set(tk, (volumeByTicker.get(tk) ?? 0n) + swapUsdgVolume(r));
  }
  const top5 = [...volumeByTicker.entries()]
    .sort((a, b) => (b[1] > a[1] ? 1 : b[1] < a[1] ? -1 : 0))
    .slice(0, 5)
    .map(([tk]) => tk);
  const thisTicker = swapTicker(t);
  const tickerHot = !!thisTicker && top5.includes(thisTicker);

  // Roundtrip.pair: a prior SWAP seal, same trader, whose OUTPUT was the token
  // we're now spending — i.e. the reverse direction of this trade.
  const dayAgo = new Date(blockTime.getTime() - 24 * 60 * 60 * 1000);
  const reverse = await db.seal.findFirst({
    where: {
      kind: "SWAP",
      fromAddress: agent,
      toAddress: inputAddr,
      blockTime: { gte: dayAgo, lt: blockTime },
    },
  });
  const roundtripPair = !!reverse;

  return { swap: { isFirstTrade, quoteToExecMs, slippageBps, tickerHot, roundtripPair } };
}

/** SWAP counterpart to resolvePayment — matches the two Transfer legs of one swap. */
export async function resolveSwap(
  transferId: string,
  reader: ChainReader = chainReader,
  tradeable: readonly TradeableAsset[] = TRADEABLE,
): Promise<NewSeal | { skipped: string }> {
  const t = await db.transfer.findUnique({ where: { id: transferId } });
  if (!t) return { skipped: "transfer not found" };
  if (t.kind !== "SWAP") return { skipped: "not a SWAP transfer" };
  if (t.status !== "CONFIRMED" || !t.txHash) return { skipped: "not a confirmed on-chain transfer" };
  if (!t.outputToken || t.outputAmountMicro == null) return { skipped: "SWAP missing output side" };

  const inputAddr = assetAddress(t.token, tradeable);
  const outputAddr = assetAddress(t.outputToken, tradeable);
  if (!inputAddr || !outputAddr) return { skipped: `unknown swap asset ${t.token}→${t.outputToken}` };

  const receipt = await reader.getReceipt(t.txHash as `0x${string}`);
  if (!receipt || !receipt.success) return { skipped: "receipt missing or reverted" };

  const agent = getAddress(t.fromAddress) as `0x${string}`;
  const inputLog = receipt.transfers.find(
    (x) => getAddress(x.token) === inputAddr && getAddress(x.from) === agent && x.value === t.amountMicro,
  );
  const outputLog = receipt.transfers.find(
    (x) => getAddress(x.token) === outputAddr && getAddress(x.to) === agent && x.value === t.outputAmountMicro,
  );
  if (!inputLog || !outputLog) return { skipped: "no matching SWAP Transfer logs" };

  const decimals = assetDecimals(t.outputToken, tradeable);
  if (decimals == null) return { skipped: `unknown output decimals for ${t.outputToken}` };

  const blockTime = await reader.getBlockTime(receipt.blockNumber);
  return {
    kind: "SWAP",
    txHash: t.txHash,
    logIndex: outputLog.logIndex,
    blockNumber: receipt.blockNumber,
    blockTime,
    fromAddress: agent,
    toAddress: outputAddr,
    amount: outputLog.value,
    decimals,
    tokenSymbol: t.outputToken,
    transferId: t.id,
    ctx: await swapContext(t, agent, inputAddr, blockTime),
  };
}

/** The row for a seal at `ordinal`, scored against that ordinal. */
function sealRow(n: NewSeal, ordinal: number, ordinalRaced: boolean): Prisma.SealCreateManyInput {
  const scored = scoreSeal({
    kind: n.kind,
    txHash: n.txHash,
    amount: n.amount,
    decimals: n.decimals,
    ordinal,
    blockTime: n.blockTime,
    ...n.ctx,
  });
  return {
    kind: n.kind,
    txHash: n.txHash,
    logIndex: n.logIndex,
    blockNumber: n.blockNumber,
    blockTime: n.blockTime,
    fromAddress: n.fromAddress,
    toAddress: n.toAddress,
    amount: n.amount.toString(),
    tokenSymbol: n.tokenSymbol,
    ordinal,
    ordinalRaced,
    score: scored.score,
    tier: scored.tier,
    traits: JSON.stringify(scored.traits),
    rarityVersion: scored.rarityVersion,
    transferId: n.transferId,
  };
}

/**
 * Insert with a chain-order ordinal. Idempotent on (txHash, logIndex). If the
 * chain-order slot is already held (a later-chain seal was persisted first),
 * append and flag — never renumber a public seal.
 */
async function insertSeal(n: NewSeal): Promise<IngestResult> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const before = await db.seal.count({
      where: {
        kind: n.kind,
        OR: [{ blockNumber: { lt: n.blockNumber } }, { blockNumber: n.blockNumber, logIndex: { lt: n.logIndex } }],
      },
    });
    let ordinal = before + 1;
    let ordinalRaced = false;
    const taken = await db.seal.findUnique({ where: { kind_ordinal: { kind: n.kind, ordinal } } });
    if (taken) {
      const max = await db.seal.aggregate({ where: { kind: n.kind }, _max: { ordinal: true } });
      ordinal = (max._max.ordinal ?? 0) + 1;
      ordinalRaced = true;
    }
    try {
      const seal = await db.seal.create({ data: sealRow(n, ordinal, ordinalRaced) });
      return { seal, created: true };
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        const dup = await db.seal.findUnique({ where: { txHash_logIndex: { txHash: n.txHash, logIndex: n.logIndex } } });
        if (dup) return { seal: dup, created: false };
        continue; // the ordinal collided with a concurrent insert — recompute
      }
      throw e;
    }
  }
  throw new Error(`seal ordinal for ${n.txHash}:${n.logIndex} could not be assigned after 5 attempts`);
}

export async function ingestTransfer(
  transferId: string,
  reader: ChainReader = chainReader,
  tradeable: readonly TradeableAsset[] = TRADEABLE,
): Promise<IngestResult> {
  const existing = await db.seal.findUnique({ where: { transferId } });
  if (existing) return { seal: existing, created: false };

  // Dispatch by kind. The route guard (spec §8) already blocks SWAP rows from
  // being written when the flag is off; this check is the belt-and-braces the
  // plan asks for at the ingest boundary.
  const kindRow = await db.transfer.findUnique({ where: { id: transferId }, select: { kind: true } });
  if (!kindRow) return { seal: null, skipped: "transfer not found" };

  let resolved: NewSeal | { skipped: string };
  if (kindRow.kind === "SWAP") {
    if (!isEnabled("autopilot")) return { seal: null, skipped: "autopilot flag off" };
    resolved = await resolveSwap(transferId, reader, tradeable);
  } else {
    resolved = await resolvePayment(transferId, reader);
  }
  if ("skipped" in resolved) return { seal: null, skipped: resolved.skipped };
  return insertSeal(resolved);
}

function tokenSeal(log: TokenLog, blockTime: Date): NewSeal {
  return {
    kind: "TOKEN",
    txHash: log.txHash,
    logIndex: log.logIndex,
    blockNumber: log.blockNumber,
    blockTime,
    fromAddress: getAddress(log.from),
    toAddress: getAddress(log.to),
    amount: log.value,
    decimals: SIGNET_TOKEN.decimals,
    tokenSymbol: SIGNET_TOKEN.symbol,
    transferId: null,
    ctx: {},
  };
}

export async function ingestTokenLog(log: TokenLog, reader: ChainReader = chainReader): Promise<IngestResult> {
  const existing = await db.seal.findUnique({ where: { txHash_logIndex: { txHash: log.txHash, logIndex: log.logIndex } } });
  if (existing) return { seal: existing, created: false };
  return insertSeal(tokenSeal(log, await reader.getBlockTime(log.blockNumber)));
}

/**
 * Seal every confirmed USDC transfer that has no seal yet, in ascending chain
 * order. Resolves every log index first so the sort is exact (spec §6).
 */
export async function backfillTransfers(reader: ChainReader = chainReader): Promise<{ created: number; skipped: number }> {
  const rows = await db.transfer.findMany({
    where: { status: "CONFIRMED", token: "USDC", txHash: { not: null }, seal: null },
    select: { id: true },
  });
  const resolved: NewSeal[] = [];
  let skipped = 0;
  for (const { id } of rows) {
    const r = await resolvePayment(id, reader);
    if ("skipped" in r) skipped++;
    else resolved.push(r);
  }
  resolved.sort(byChainOrder);
  let created = 0;
  for (const n of resolved) {
    const r = await insertSeal(n);
    if (r.seal && "created" in r && r.created) created++;
  }
  return { created, skipped };
}

const BULK_CHUNK = 250;
const BLOCK_TIME_CONCURRENCY = 8;

/** Adds the timestamps `into` lacks for `blocks`, a few requests at a time. */
async function fillBlockTimes(into: Map<bigint, Date>, blocks: bigint[], reader: ChainReader): Promise<void> {
  const missing = [...new Set(blocks)].filter((b) => !into.has(b));
  let next = 0;
  const worker = async () => {
    while (next < missing.length) {
      const b = missing[next++];
      into.set(b, await reader.getBlockTime(b));
    }
  };
  await Promise.all(Array.from({ length: Math.min(BLOCK_TIME_CONCURRENCY, missing.length) }, worker));
}

/**
 * Seal many $sig17z Transfer logs with exactly the outcome of ingestTokenLog
 * one by one in chain order, in far fewer round trips. While every unsealed log
 * lands after the latest token seal, ordinals are simply the next numbers, so a
 * chunk goes in as one insert; a concurrent writer makes that insert fail whole
 * and the chunk is re-read. A log older than an existing seal takes the
 * one-by-one path, which owns the race rule.
 */
export async function ingestTokenLogs(logs: TokenLog[], reader: ChainReader = chainReader): Promise<{ created: number; existing: number }> {
  const sorted = [...logs].sort(byChainOrder);
  const times = new Map<bigint, Date>();
  let created = 0;
  for (let i = 0; i < sorted.length; i += BULK_CHUNK) {
    created += await ingestTokenChunk(sorted.slice(i, i + BULK_CHUNK), times, reader);
  }
  return { created, existing: sorted.length - created };
}

async function ingestTokenChunk(chunk: TokenLog[], times: Map<bigint, Date>, reader: ChainReader): Promise<number> {
  const unsealed = async () => {
    const sealed = await db.seal.findMany({
      where: { txHash: { in: [...new Set(chunk.map((l) => l.txHash))] } },
      select: { txHash: true, logIndex: true },
    });
    const have = new Set(sealed.map((s) => `${s.txHash}:${s.logIndex}`));
    return chunk.filter((l) => !have.has(`${l.txHash}:${l.logIndex}`));
  };
  if ((await unsealed()).length === 0) return 0;
  await fillBlockTimes(times, chunk.map((l) => l.blockNumber), reader);

  for (let attempt = 0; attempt < 3; attempt++) {
    const fresh = await unsealed(); // re-read: fetching block times is the slow part
    if (fresh.length === 0) return 0;
    const [agg, latest] = await Promise.all([
      db.seal.aggregate({ where: { kind: "TOKEN" }, _count: { _all: true }, _max: { ordinal: true } }),
      db.seal.findFirst({
        where: { kind: "TOKEN" },
        orderBy: [{ blockNumber: "desc" }, { logIndex: "desc" }],
        select: { blockNumber: true, logIndex: true },
      }),
    ]);
    const count = agg._count._all;
    const appendsInOrder = (agg._max.ordinal ?? 0) === count && (!latest || byChainOrder(latest, fresh[0]) < 0);
    if (!appendsInOrder) break;
    try {
      await db.seal.createMany({
        data: fresh.map((l, k) => sealRow(tokenSeal(l, times.get(l.blockNumber)!), count + k + 1, false)),
      });
      return fresh.length;
    } catch (e) {
      if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")) throw e;
    }
  }

  const cached: ChainReader = { ...reader, getBlockTime: async (b) => times.get(b) ?? reader.getBlockTime(b) };
  let created = 0;
  for (const log of chunk) {
    const r = await ingestTokenLog(log, cached);
    if ("created" in r && r.created) created++;
  }
  return created;
}
