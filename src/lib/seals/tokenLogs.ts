// $sig17z Transfer logs → token seals (spec §6). A cursor, not a window: a sync
// resumes after the latest token seal and ingests in chain order, so nothing is
// missed however long the site sits idle, and a pass cut short by a serverless
// timeout simply resumes on the next one.
import { parseAbiItem } from "viem";
import { SIGNET_TOKEN } from "../chain";
import { db } from "../db";
import { publicClient } from "../rpc";
import { byChainOrder, chainReader, ingestTokenLogs, type ChainReader, type TokenLog } from "./ingest";

export const TRANSFER_EVENT = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");

export type RawTransferLog = {
  blockNumber: bigint | null;
  logIndex: number | null;
  transactionHash: `0x${string}` | null;
  args: { from?: `0x${string}`; to?: `0x${string}`; value?: bigint };
};

/** The slice of a viem PublicClient this module needs; tests inject a fake. */
export type LogClient = {
  getLogs(args: { address: `0x${string}`; event: typeof TRANSFER_EVENT; fromBlock: bigint; toBlock: bigint }): Promise<RawTransferLog[]>;
  getBlockNumber(): Promise<bigint>;
};

/** A range this small failing means the node is down, not that the range is too big. */
const MIN_SPAN = 1_000n;

/**
 * Every Transfer log in [fromBlock, toBlock], ascending. Asks for the whole
 * range at once — Elysium Mainnet's public RPC returns the token's entire
 * history in one call — and halves the span whenever a node refuses one.
 */
export async function scanTokenTransfers(p: { fromBlock: bigint; toBlock: bigint; client?: LogClient }): Promise<TokenLog[]> {
  const client = p.client ?? (publicClient() as unknown as LogClient);
  const out: TokenLog[] = [];
  let span = p.toBlock - p.fromBlock + 1n;
  for (let from = p.fromBlock; from <= p.toBlock; ) {
    const to = from + span - 1n < p.toBlock ? from + span - 1n : p.toBlock;
    let logs: RawTransferLog[];
    try {
      logs = await client.getLogs({ address: SIGNET_TOKEN.address, event: TRANSFER_EVENT, fromBlock: from, toBlock: to });
    } catch (e) {
      if (to - from + 1n <= MIN_SPAN) throw e;
      span = (to - from + 1n) / 2n;
      continue;
    }
    for (const l of logs) {
      if (l.blockNumber === null || l.logIndex === null || !l.transactionHash) continue;
      if (!l.args.from || !l.args.to || l.args.value === undefined) continue;
      out.push({
        txHash: l.transactionHash,
        logIndex: l.logIndex,
        blockNumber: l.blockNumber,
        from: l.args.from,
        to: l.args.to,
        value: l.args.value,
      });
    }
    from = to + 1n;
  }
  return out.sort(byChainOrder);
}

export type TokenSyncResult = { created: number; existing: number; fromBlock: bigint; toBlock: bigint; done: boolean };

/**
 * Seal the $sig17z transfers after the latest token seal — scanning from that
 * seal's block, or from the deployment block when there is none. `maxLogs`
 * bounds one pass for request-bound callers; `done` says whether it caught up.
 */
export async function syncTokenSeals(p: { maxLogs?: number; client?: LogClient; reader?: ChainReader } = {}): Promise<TokenSyncResult> {
  const client = p.client ?? (publicClient() as unknown as LogClient);
  const last = await db.seal.findFirst({
    where: { kind: "TOKEN" },
    orderBy: [{ blockNumber: "desc" }, { logIndex: "desc" }],
    select: { blockNumber: true, logIndex: true },
  });
  const fromBlock = last?.blockNumber ?? BigInt(SIGNET_TOKEN.deployBlock);
  const toBlock = await client.getBlockNumber();
  const ahead = (await scanTokenTransfers({ fromBlock, toBlock, client })).filter((l) => !last || byChainOrder(l, last) > 0);
  const pass = p.maxLogs === undefined ? ahead : ahead.slice(0, p.maxLogs);
  const r = await ingestTokenLogs(pass, p.reader ?? chainReader);
  return { ...r, fromBlock, toBlock, done: pass.length === ahead.length };
}

/**
 * The token's whole history from its deployment block. Unlike a sync it also
 * reaches logs older than the latest seal, so it repairs any gap. Idempotent;
 * used by the backfill script.
 */
export async function backfillTokenLogs(p: { client?: LogClient; reader?: ChainReader } = {}): Promise<{ created: number; existing: number }> {
  const client = p.client ?? (publicClient() as unknown as LogClient);
  const toBlock = await client.getBlockNumber();
  const logs = await scanTokenTransfers({ fromBlock: BigInt(SIGNET_TOKEN.deployBlock), toBlock, client });
  return ingestTokenLogs(logs, p.reader ?? chainReader);
}
