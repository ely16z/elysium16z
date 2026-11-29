// THE choke point for agent hot-wallet keys. This is the only module allowed
// to decrypt an agent's private key, and it signs exactly three shapes of
// transaction:
//   1. a USDC transfer that passed the spending policy (checkSpend),
//   2. a sweep of USDC/HYPE to the agent's bound owner address (never a
//      caller-supplied destination), and
//   3. an Autopilot swap on the canonical Uniswap v3 router (spec §6), whose
//      calldata is built here and whose USDC-equivalent must clear the same
//      per-tx / daily caps as a SEND.
// Anything else must not be added here without revisiting the spec's §5 and
// §12 invariants.
import { createWalletClient, getAddress, http, parseEventLogs, publicActions, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { CHAIN_ID, ERC20_ABI, TRADEABLE, UNISWAP_ROUTER, USDC, makeChain, type TradeableAsset } from "./chain";
import { db } from "./db";
import { emitEvent } from "./events";
import { env } from "./env";
import { usdgBalance, ethBalance } from "./erc20";
import { isEnabled } from "./features";
import { ApiError } from "./http";
import { checkSpend, type SpendCheck } from "./limits";
import { publicClient } from "./rpc";
import { aesDecrypt } from "./secrets";
import { spent24h } from "./spend";
import { buildExactInputSingleCalldata, type FeeTier } from "./uniswap";

// ── injectable chain ops (unit tests swap these for fakes) ──────────────────
export type SignerDeps = {
  getUsdgBalance: (addr: string) => Promise<bigint>;
  getEthBalance: (addr: string) => Promise<bigint>;
  sendUsdgFrom: (privKey: Hex, to: `0x${string}`, amountMicro: bigint) => Promise<`0x${string}`>;
  sendEthFrom: (privKey: Hex, to: `0x${string}`, wei: bigint) => Promise<`0x${string}` | null>;
  waitReceipt: (hash: `0x${string}`) => Promise<{ success: boolean; blockNumber: bigint }>;
  /**
   * Batch balance read for many ERC-20 tokens (Autopilot sweep walk — spec §9).
   * Optional so pre-Autopilot fake deps stay valid; realDeps always provides
   * it. Skipped when isEnabled("autopilot") is false or the whitelist is empty.
   */
  getTokenBalances?: (tokens: readonly `0x${string}`[], addr: string) => Promise<bigint[]>;
  /** ERC-20 transfer of `token` from `privKey`'s account to `to`. */
  sendTokenFrom?: (privKey: Hex, token: `0x${string}`, to: `0x${string}`, amount: bigint) => Promise<`0x${string}`>;
};

function walletFor(privKey: Hex) {
  const chain = makeChain(env.rpcUrl);
  return createWalletClient({
    account: privateKeyToAccount(privKey),
    chain,
    transport: http(env.rpcUrl),
  }).extend(publicActions);
}

export const realDeps: SignerDeps = {
  getUsdgBalance: usdgBalance,
  getEthBalance: ethBalance,
  sendUsdgFrom: async (privKey, to, amountMicro) => {
    const client = walletFor(privKey);
    const simulated=await (async () => {
      if(await client.getChainId() !== CHAIN_ID) throw Error("Elysium RPC chain mismatch");
      const simulation=await client.simulateContract({
        address: USDC, abi: ERC20_ABI, functionName: "transfer", args: [to, amountMicro],
      });
      if(simulation.result !== true) throw Error("USDC simulation returned false");
      return simulation;
    })().catch(() => {
      throw new ApiError(502,"TRANSFER_NOT_BROADCAST","Elysium USDC transfer failed preflight");
    });
    return client.writeContract(simulated.request);
  },
  sendEthFrom: async (privKey, to, wei) => {
    const client = walletFor(privKey);
    if(await client.getChainId() !== CHAIN_ID) throw new ApiError(502,"WRONG_NETWORK","Elysium RPC chain mismatch");
    const gasPrice = await client.getGasPrice();
    const keep = 21_000n * gasPrice * 2n; // leave room for this tx's own gas
    const amount = wei - keep;
    if (amount <= 0n) return null;
    return client.sendTransaction({ to, value: amount });
  },
  waitReceipt: async (hash) => {
    // Waiting for a receipt is a read: use the shared public client rather
    // than standing up a wallet client around a placeholder key.
    const receipt = await publicClient().waitForTransactionReceipt({ hash, timeout: 150_000 });
    return { success: receipt.status === "success", blockNumber: receipt.blockNumber };
  },
  getTokenBalances: async (tokens, addr) => {
    // One Multicall3 batch — the whole whitelist in a single RPC round trip.
    if (tokens.length === 0) return [];
    const results = await publicClient().multicall({
      contracts: tokens.map((t) => ({
        address: t,
        abi: ERC20_ABI,
        functionName: "balanceOf" as const,
        args: [getAddress(addr)] as const,
      })),
      allowFailure: true,
    });
    return results.map((r) => (r.status === "success" ? (r.result as bigint) : 0n));
  },
  sendTokenFrom: async (privKey, token, to, amount) => {
    const client = walletFor(privKey);
    return client.writeContract({
      address: token,
      abi: ERC20_ABI,
      functionName: "transfer",
      args: [to, amount],
    });
  },
};

// ── per-agent mutex: serializes policy check + nonce use per hot wallet ─────
const chains = new Map<string, Promise<unknown>>();

function withAgentLock<T>(agentId: string, fn: () => Promise<T>): Promise<T> {
  const prev = chains.get(agentId) ?? Promise.resolve();
  const run = () => env.chainMode === "mainnet"
    ? db.$transaction(async (tx) => {
        // Hold a transaction-scoped lock on a separate connection. The callback
        // commits reservations on the ordinary client before broadcasting.
        await tx.$queryRaw`SELECT 1::int AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${agentId}::text, 99901))) held`;
        return fn();
      }, { maxWait: 5000, timeout: 180000 })
    : fn();
  const next = prev.then(run, run);
  const tail = next.catch(() => {});
  chains.set(agentId, tail);
  void tail.finally(() => {
    if(chains.get(agentId) === tail) chains.delete(agentId);
  });
  return next;
}

export type AgentTransferResult = { transferId: string; txHash: `0x${string}` };

/**
 * Policy-gated USDC transfer from an agent hot wallet. Inserts a PENDING
 * Transfer inside the lock (reserving daily budget), signs and broadcasts,
 * then confirms/fails the row when the receipt lands.
 */
export async function agentUsdgTransfer(
  p: { agentId: string; to: `0x${string}`; toUserId?: string; amountMicro: bigint; memo?: string; requestId?: string },
  deps: SignerDeps = realDeps,
): Promise<AgentTransferResult> {
  const { transferId, txHash, ownerId } = await withAgentLock(p.agentId, async () => {
    const agent = await db.user.findUnique({ where: { id: p.agentId } });
    if (!agent || agent.type !== "AGENT" || !agent.encPrivKey || agent.perTxLimit === null || agent.dailyLimit === null) {
      throw new ApiError(404, "AGENT_NOT_FOUND", "agent not found");
    }
    const [spent, balance] = await Promise.all([spent24h(agent.id), deps.getUsdgBalance(agent.address)]);
    const verdict = checkSpend({
      amountMicro: p.amountMicro,
      perTxLimitMicro: agent.perTxLimit,
      dailyLimitMicro: agent.dailyLimit,
      spent24hMicro: spent,
      balanceMicro: balance,
      paused: agent.paused,
      revoked: agent.revokedAt !== null,
    });
    if (!verdict.ok) {
      throw new ApiError(403, verdict.code, spendMessage(verdict.code), {
        ...(verdict.limitMicro !== undefined ? { limitMicro: verdict.limitMicro.toString() } : {}),
        ...(verdict.remainingMicro !== undefined ? { remainingMicro: verdict.remainingMicro.toString() } : {}),
      });
    }

    // Reservation: the PENDING row counts toward spent24h for concurrent calls.
    const row = await db.transfer.create({
      data: {
        kind: "SEND",
        fromUserId: agent.id,
        toUserId: p.toUserId ?? null,
        fromAddress: agent.address,
        toAddress: p.to,
        amountMicro: p.amountMicro,
        token: "USDC",
        memo: p.memo ?? null,
        status: "PENDING",
        requestId: p.requestId ?? null,
      },
    });

    let hash: `0x${string}`;
    try {
      const privKey = aesDecrypt(agent.encPrivKey, env.agentKeyEncryptionKey) as Hex;
      hash = await deps.sendUsdgFrom(privKey, p.to, p.amountMicro);
    } catch (e) {
      // A mainnet RPC timeout does not prove a payment was rejected.
      if(env.chainMode !== "mainnet" || (e instanceof ApiError && e.code === "TRANSFER_NOT_BROADCAST")) {
        await db.transfer.update({ where: { id: row.id }, data: { status: "FAILED" } });
      }
      throw e instanceof ApiError ? e : new ApiError(502, "CHAIN_ERROR", `broadcast failed: ${(e as Error).message?.slice(0, 120)}`);
    }
    await db.transfer.update({ where: { id: row.id }, data: { txHash: hash } });
    return { transferId: row.id, txHash: hash, ownerId: agent.parentUserId };
  });

  emitEvent({
    type: "transfer.sent",
    forUserIds: [p.agentId, ...(ownerId ? [ownerId] : []), ...(p.toUserId ? [p.toUserId] : [])],
    data: { transferId, txHash, amountMicro: p.amountMicro.toString(), memo: p.memo ?? null },
  });

  // Receipt settlement happens outside the lock — the tx is already ordered.
  try {
    const receipt = await deps.waitReceipt(txHash);
    await db.transfer.update({
      where: { id: transferId },
      data: {
        status: receipt.success ? "CONFIRMED" : "FAILED",
        blockNumber: receipt.blockNumber,
        confirmedAt: receipt.success ? new Date() : null,
      },
    });
    emitEvent({
      type: receipt.success ? "transfer.confirmed" : "transfer.sent",
      forUserIds: [p.agentId, ...(ownerId ? [ownerId] : []), ...(p.toUserId ? [p.toUserId] : [])],
      data: { transferId, txHash, success: receipt.success },
    });
    if (!receipt.success) throw new ApiError(502, "TX_REVERTED", "transfer reverted on-chain");
  } catch (e) {
    if (e instanceof ApiError) throw e;
    // Receipt timeout: leave PENDING; the boot re-poller settles it later.
  }
  return { transferId, txHash };
}

function spendMessage(code: string): string {
  switch (code) {
    case "REVOKED":
      return "this agent's access was revoked by its owner";
    case "PAUSED":
      return "this agent is paused by its owner";
    case "INVALID_AMOUNT":
      return "amount must be positive";
    case "PER_TX_LIMIT":
      return "amount exceeds the per-transaction limit";
    case "DAILY_LIMIT":
      return "amount exceeds today's remaining allowance";
    case "INSUFFICIENT_FUNDS":
      return "agent wallet balance is too low — ask your owner to fund it";
    default:
      return "spend rejected";
  }
}

export type SweptToken = { ticker: string; amount: bigint; txHash: `0x${string}` };
export type SweepResult = {
  usdgTxHash: `0x${string}` | null;
  ethTxHash: `0x${string}` | null;
  /**
   * ERC-20 whitelist balances that went home this sweep. Empty unless
   * NEXT_PUBLIC_FEATURES contains "autopilot" (spec §9 — off = USDC + HYPE only).
   */
  swept: SweptToken[];
};

/**
 * Sweep an agent wallet home. Destination is ALWAYS the owner's address from
 * the database — never a parameter. Extended per spec §9: with the autopilot
 * flag on, walks the canonical TRADEABLE whitelist and sends any non-zero
 * balance home too, so revoking an agent that just bought AAPL does not
 * strand the AAPL in its hot wallet.
 */
export async function sweepAgent(p: { agentId: string }, deps: SignerDeps = realDeps): Promise<SweepResult> {
  return withAgentLock(p.agentId, async () => {
    const agent = await db.user.findUnique({ where: { id: p.agentId }, include: { parent: true } });
    if (!agent || agent.type !== "AGENT" || !agent.encPrivKey || !agent.parent) {
      throw new ApiError(404, "AGENT_NOT_FOUND", "agent not found");
    }
    const owner = agent.parent.address as `0x${string}`;
    const privKey = aesDecrypt(agent.encPrivKey, env.agentKeyEncryptionKey) as Hex;

    let usdgTxHash: `0x${string}` | null = null;
    const usdg = await deps.getUsdgBalance(agent.address);
    if (usdg > 0n) {
      usdgTxHash = await deps.sendUsdgFrom(privKey, owner, usdg);
      const receipt = await deps.waitReceipt(usdgTxHash);
      await db.transfer.create({
        data: {
          kind: "SWEEP",
          fromUserId: agent.id,
          toUserId: agent.parent.id,
          fromAddress: agent.address,
          toAddress: owner,
          amountMicro: usdg,
          token: "USDC",
          status: receipt.success ? "CONFIRMED" : "FAILED",
          txHash: usdgTxHash,
          blockNumber: receipt.blockNumber,
          confirmedAt: receipt.success ? new Date() : null,
        },
      });
    }

    let ethTxHash: `0x${string}` | null = null;
    const eth = await deps.getEthBalance(agent.address);
    if (eth > 0n) {
      ethTxHash = await deps.sendEthFrom(privKey, owner, eth);
      if (ethTxHash) {
        const receipt = await deps.waitReceipt(ethTxHash);
        const swept = await deps.getEthBalance(agent.address);
        await db.transfer.create({
          data: {
            kind: "SWEEP",
            fromUserId: agent.id,
            toUserId: agent.parent.id,
            fromAddress: agent.address,
            toAddress: owner,
            amountMicro: eth - swept, // actual amount moved (wei)
            token: "HYPE",
            status: receipt.success ? "CONFIRMED" : "FAILED",
            txHash: ethTxHash,
            blockNumber: receipt.blockNumber,
            confirmedAt: receipt.success ? new Date() : null,
          },
        });
      }
    }

    // Autopilot whitelist walk (spec §9). Flag off → USDC + HYPE only; flag on →
    // read every whitelist balance in one Multicall3 batch, then transfer each
    // non-zero balance home one tx at a time (sequential to keep nonces sane).
    const swept: SweptToken[] = [];
    if (
      isEnabled("autopilot") &&
      TRADEABLE.length > 0 &&
      deps.getTokenBalances !== undefined &&
      deps.sendTokenFrom !== undefined
    ) {
      const addresses = TRADEABLE.map((a) => a.address);
      const balances = await deps.getTokenBalances(addresses, agent.address);
      for (let i = 0; i < TRADEABLE.length; i++) {
        const asset = TRADEABLE[i];
        const balance = balances[i] ?? 0n;
        if (balance <= 0n) continue;
        const txHash = await deps.sendTokenFrom(privKey, asset.address, owner, balance);
        const receipt = await deps.waitReceipt(txHash);
        await db.transfer.create({
          data: {
            kind: "SWEEP",
            fromUserId: agent.id,
            toUserId: agent.parent.id,
            fromAddress: agent.address,
            toAddress: owner,
            amountMicro: balance,
            token: asset.ticker,
            status: receipt.success ? "CONFIRMED" : "FAILED",
            txHash,
            blockNumber: receipt.blockNumber,
            confirmedAt: receipt.success ? new Date() : null,
          },
        });
        swept.push({ ticker: asset.ticker, amount: balance, txHash });
      }
    }

    return { usdgTxHash, ethTxHash, swept };
  });
}

// ── Autopilot swap signing (spec §6, §12) ───────────────────────────────────
// Same lock, same daily counter, same key path — a swap is just a differently
// shaped "reason to sign". Cap accounting is USDC-denominated: input USDC for
// a buy, quote's output USDC for a sell.
export type SwapDeps = SignerDeps & {
  /** Balance of an arbitrary ERC-20 held by `addr` (used for the sell input side). */
  getTokenBalance: (token: `0x${string}`, addr: string) => Promise<bigint>;
  /** Broadcast an already-encoded exactInputSingle to the canonical router. */
  sendSwapFrom: (privKey: Hex, calldata: `0x${string}`) => Promise<`0x${string}`>;
  /** Wait for the swap receipt and decode the agent's `tokenOut` credit. */
  waitSwapReceipt: (
    hash: `0x${string}`,
    tokenOut: `0x${string}`,
    agentAddress: `0x${string}`,
  ) => Promise<{ success: boolean; blockNumber: bigint; outputAmountMicro: bigint | null }>;
};

export const realSwapDeps: SwapDeps = {
  ...realDeps,
  getTokenBalance: async (token, addr) => {
    return (await publicClient().readContract({
      address: token,
      abi: ERC20_ABI,
      functionName: "balanceOf",
      args: [getAddress(addr)],
    })) as bigint;
  },
  sendSwapFrom: async (privKey, data) => {
    const client = walletFor(privKey);
    return client.sendTransaction({ to: UNISWAP_ROUTER, data, value: 0n });
  },
  waitSwapReceipt: async (hash, tokenOut, agentAddress) => {
    const receipt = await publicClient().waitForTransactionReceipt({ hash, timeout: 150_000 });
    if (receipt.status !== "success") {
      return { success: false, blockNumber: receipt.blockNumber, outputAmountMicro: null };
    }
    // The router forwards tokenOut to `recipient` (the agent), so we look for a
    // Transfer log on tokenOut whose `to` is the agent's checksum address.
    const wanted = getAddress(tokenOut);
    const agent = getAddress(agentAddress);
    const logs = parseEventLogs({
      abi: ERC20_ABI,
      eventName: "Transfer",
      logs: receipt.logs.filter((l) => getAddress(l.address) === wanted),
    });
    const credited = logs.find((l) => getAddress(l.args.to) === agent);
    return {
      success: true,
      blockNumber: receipt.blockNumber,
      outputAmountMicro: credited ? credited.args.value : null,
    };
  },
};

export type AgentSwapParams = {
  agentId: string;
  side: "buy" | "sell";
  asset: TradeableAsset;
  tokenIn: `0x${string}`;
  tokenOut: `0x${string}`;
  amountIn: bigint;
  amountOutMinimum: bigint;
  quoteAmountOut: bigint;
  feeTier: FeeTier;
  /** USDC-denominated cap check basis: input USDC (buy) or quote output USDC (sell). */
  usdgEquivalentMicro: bigint;
  slippageBps: number;
};

export type AgentSwapResult = { transferId: string; txHash: `0x${string}`; outputAmountMicro: bigint | null };

/** Map a `checkSpend` verdict onto the Autopilot HTTP surface (spec test list). */
function throwOnSwapVerdict(v: SpendCheck): void {
  if (v.ok) return;
  const extra = {
    ...(v.limitMicro !== undefined ? { limitMicro: v.limitMicro.toString() } : {}),
    ...(v.remainingMicro !== undefined ? { remainingMicro: v.remainingMicro.toString() } : {}),
  };
  switch (v.code) {
    case "REVOKED":
      throw new ApiError(403, "REVOKED", "this agent's access was revoked by its owner");
    case "PAUSED":
      throw new ApiError(403, "PAUSED", "this agent is paused by its owner");
    case "INVALID_AMOUNT":
      throw new ApiError(400, "INVALID_AMOUNT", "amount must be positive");
    case "PER_TX_LIMIT":
    case "DAILY_LIMIT":
      throw new ApiError(402, "CAP_EXCEEDED", "swap exceeds the agent's spending cap", { cap: v.code, ...extra });
    default:
      throw new ApiError(400, "BAD_REQUEST", "swap rejected", extra);
  }
}

/**
 * Sign and broadcast a policy-gated Uniswap swap. Row semantics:
 *   - kind = "SWAP", token = input ticker (USDC for buy, asset ticker for sell)
 *   - amountMicro = input amount (base units of `tokenIn`)
 *   - outputToken = output ticker; outputAmountMicro is written on confirm
 *   - quoteAmountOut + feeTierBps carry the promised-vs-actual for the seal
 * The row is created INSIDE the per-agent lock so a concurrent call sees the
 * reservation via spent24h before broadcasting.
 */
export async function agentSwap(p: AgentSwapParams, deps: SwapDeps = realSwapDeps): Promise<AgentSwapResult> {
  if (p.amountIn <= 0n || p.usdgEquivalentMicro <= 0n) {
    throw new ApiError(400, "INVALID_AMOUNT", "amount must be positive");
  }

  const { transferId, txHash, ownerId, agentAddress } = await withAgentLock(p.agentId, async () => {
    const agent = await db.user.findUnique({ where: { id: p.agentId } });
    if (!agent || agent.type !== "AGENT" || !agent.encPrivKey || agent.perTxLimit === null || agent.dailyLimit === null) {
      throw new ApiError(404, "AGENT_NOT_FOUND", "agent not found");
    }
    const spent = await spent24h(agent.id);

    // Cap check (USDC-equivalent). We suppress checkSpend's balance check by
    // passing usdgEquivalentMicro as balance — real balance is verified below
    // in the token whose units actually leave the agent.
    const verdict = checkSpend({
      amountMicro: p.usdgEquivalentMicro,
      perTxLimitMicro: agent.perTxLimit,
      dailyLimitMicro: agent.dailyLimit,
      spent24hMicro: spent,
      balanceMicro: p.usdgEquivalentMicro,
      paused: agent.paused,
      revoked: agent.revokedAt !== null,
    });
    throwOnSwapVerdict(verdict);

    // Balance check on the actual input token.
    const inputBalance =
      p.side === "buy"
        ? await deps.getUsdgBalance(agent.address)
        : await deps.getTokenBalance(p.asset.address, agent.address);
    if (p.amountIn > inputBalance) {
      throw new ApiError(402, "INSUFFICIENT_FUNDS", "agent wallet balance is too low — ask your owner to fund it", {
        balance: inputBalance.toString(),
      });
    }

    // Reservation — this row counts toward spent24h for concurrent callers.
    const token = p.side === "buy" ? "USDC" : p.asset.ticker;
    const outputToken = p.side === "buy" ? p.asset.ticker : "USDC";
    const row = await db.transfer.create({
      data: {
        kind: "SWAP",
        fromUserId: agent.id,
        toUserId: null,
        fromAddress: agent.address,
        toAddress: UNISWAP_ROUTER,
        amountMicro: p.amountIn,
        token,
        status: "PENDING",
        outputToken,
        outputAmountMicro: null,
        quoteAmountOut: p.quoteAmountOut,
        feeTierBps: p.feeTier,
      },
    });

    let hash: `0x${string}`;
    try {
      const privKey = aesDecrypt(agent.encPrivKey, env.agentKeyEncryptionKey) as Hex;
      const calldata = buildExactInputSingleCalldata({
        tokenIn: p.tokenIn,
        tokenOut: p.tokenOut,
        fee: p.feeTier,
        recipient: agent.address as `0x${string}`,
        amountIn: p.amountIn,
        amountOutMinimum: p.amountOutMinimum,
      });
      hash = await deps.sendSwapFrom(privKey, calldata);
    } catch (e) {
      await db.transfer.update({ where: { id: row.id }, data: { status: "FAILED" } });
      throw e instanceof ApiError
        ? e
        : new ApiError(502, "CHAIN_ERROR", `broadcast failed: ${(e as Error).message?.slice(0, 120)}`);
    }
    await db.transfer.update({ where: { id: row.id }, data: { txHash: hash } });
    return { transferId: row.id, txHash: hash, ownerId: agent.parentUserId, agentAddress: agent.address as `0x${string}` };
  });

  emitEvent({
    type: "transfer.sent",
    forUserIds: [p.agentId, ...(ownerId ? [ownerId] : [])],
    data: { transferId, txHash, side: p.side, asset: p.asset.ticker },
  });

  // Receipt settlement lives outside the lock — the tx is already ordered.
  let outputAmountMicro: bigint | null = null;
  try {
    const receipt = await deps.waitSwapReceipt(txHash, p.tokenOut, agentAddress);
    outputAmountMicro = receipt.outputAmountMicro;
    await db.transfer.update({
      where: { id: transferId },
      data: {
        status: receipt.success ? "CONFIRMED" : "FAILED",
        blockNumber: receipt.blockNumber,
        confirmedAt: receipt.success ? new Date() : null,
        outputAmountMicro: receipt.outputAmountMicro,
      },
    });
    emitEvent({
      type: receipt.success ? "transfer.confirmed" : "transfer.sent",
      forUserIds: [p.agentId, ...(ownerId ? [ownerId] : [])],
      data: { transferId, txHash, success: receipt.success },
    });
    if (!receipt.success) {
      throw new ApiError(502, "SLIPPAGE", "swap reverted on-chain (likely amountOutMinimum)");
    }
  } catch (e) {
    if (e instanceof ApiError) throw e;
    // Receipt timeout: leave PENDING; the boot re-poller settles it later.
  }
  return { transferId, txHash, outputAmountMicro };
}

