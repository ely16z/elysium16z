// Task 5 (Autopilot) — /api/agent/trade + agentSigner.agentSwap.
// Composition tests exercise the pure prepare/dryRun paths; policy tests
// exercise the signer's cap and slippage handling; route tests wire the
// whole thing behind the flag and Bearer auth.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomBytes } from "node:crypto";

process.env.DATABASE_URL = "file:./test.db";
process.env.AGENT_KEY_ENCRYPTION_KEY = randomBytes(32).toString("hex");
process.env.NEXT_PUBLIC_FEATURES = "autopilot";

const { db } = await import("@/lib/db");
const { resetDb } = await import("@/tests/helpers/reset");
const chainMod = await import("@/lib/chain");
const { USDC, UNISWAP_ROUTER } = chainMod;
type TradeableAsset = import("@/lib/chain").TradeableAsset;
const { aesEncrypt, hashApiKey } = await import("@/lib/secrets");
const { agentSwap } = await import("@/lib/agentSigner");
type SwapDeps = import("@/lib/agentSigner").SwapDeps;
type AgentSwapParams = import("@/lib/agentSigner").AgentSwapParams;
const autopilot = await import("@/lib/autopilot");
const tradeRoute = await import("@/app/api/agent/trade/route");
const { ApiError } = await import("@/lib/http");

// Test asset injected into the empty production whitelist. Vitest isolates
// module state per file so the mutation cannot leak; it is undone afterwards
// anyway so a re-run inside the same worker stays clean.
const AAPL_ADDR = "0x0000000000000000000000000000000000000a11" as const;
const TEST_ASSET: TradeableAsset = {
  ticker: "AAPL",
  address: AAPL_ADDR,
  decimals: 18,
  feeTiers: [3000, 500, 10000] as const,
};
const originalTradeable = [...chainMod.TRADEABLE];
(chainMod.TRADEABLE as unknown as TradeableAsset[]).push(TEST_ASSET);

const AGENT_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const AGENT_ADDR = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" as const;
const OWNER_ADDR = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" as const;

let humanId = "";
let agentId = "";
let apiKey = "";

function makeFakeDeps(over: Partial<SwapDeps> = {}): SwapDeps & { sent: { calldata: `0x${string}` }[] } {
  const sent: { calldata: `0x${string}` }[] = [];
  let n = 0;
  const base: SwapDeps = {
    getUsdgBalance: async () => 1_000_000_000n, // 1000 USDC
    getEthBalance: async () => 10n ** 18n,
    getTokenBalance: async () => 10n ** 20n, // 100 AAPL (18dp)
    sendUsdgFrom: async () => `0x${(++n).toString(16).padStart(64, "0")}` as `0x${string}`,
    sendEthFrom: async () => `0x${(++n).toString(16).padStart(64, "0")}` as `0x${string}`,
    sendSwapFrom: async (_k, calldata) => {
      sent.push({ calldata });
      return `0x${(++n).toString(16).padStart(64, "0")}` as `0x${string}`;
    },
    waitReceipt: async () => ({ success: true, blockNumber: 1n }),
    waitSwapReceipt: async () => ({ success: true, blockNumber: 1n, outputAmountMicro: 4_950_000n }),
  };
  return Object.assign(base, over, { sent });
}

// A quoter that answers with a fixed rate: 1 USDC ⇄ 0.5 AAPL for buys (buy
// spends 10 USDC, gets 5 AAPL scaled 18dp). Sells are the mirror.
function stubQuoter(overrides?: { amountOut?: bigint }): import("@/lib/uniswap").QuoteClient {
  return {
    async quoteExactInputSingle({ tokenIn, amountIn, fee }) {
      const amountOut =
        overrides?.amountOut ??
        (tokenIn.toLowerCase() === USDC.toLowerCase()
          ? (amountIn * 5n * 10n ** 12n) / 10n // 10 USDC (6dp) => 5e18 AAPL (18dp)
          : (amountIn * 2n) / 10n ** 12n); // 5e18 AAPL => 10 USDC
      return { amountOut, feeTier: fee, blockNumber: 100n };
    },
  };
}

function bearer(url = "http://t/api/agent/trade", body?: unknown, method = "POST"): Request {
  return new Request(url, {
    method,
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${apiKey}`,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

beforeAll(() => {
  execSync("npx prisma db push --skip-generate --accept-data-loss", { env: { ...process.env }, stdio: "pipe" });
});

beforeEach(async () => {
  await resetDb(db);
  const owner = await db.user.create({ data: { type: "HUMAN", username: "owner", address: OWNER_ADDR, avatarSeed: "s" } });
  humanId = owner.id;
  apiKey = "sig_" + "b".repeat(40);
  const agent = await db.user.create({
    data: {
      type: "AGENT",
      username: "bot",
      address: AGENT_ADDR,
      avatarSeed: "s",
      parentUserId: owner.id,
      apiKeyHash: hashApiKey(apiKey),
      encPrivKey: aesEncrypt(AGENT_KEY, process.env.AGENT_KEY_ENCRYPTION_KEY!),
      perTxLimit: 5_000_000n, // 5 USDC
      dailyLimit: 10_000_000n, // 10 USDC
    },
  });
  agentId = agent.id;
});

// ── autopilot module (pure composition) ─────────────────────────────────────

describe("autopilot.prepare", () => {
  it("rejects an asset that is not on the whitelist", async () => {
    await expect(
      autopilot.prepare(
        { asset: "DOGE", side: "buy", amountUSDC: 1_000_000n, slippageBps: 200 },
        { agent: (await db.user.findUniqueOrThrow({ where: { id: agentId } })), quoter: stubQuoter() },
      ),
    ).rejects.toMatchObject({ code: "UNKNOWN_ASSET" });
  });

  it("rejects both amounts and neither amount", async () => {
    const agent = await db.user.findUniqueOrThrow({ where: { id: agentId } });
    const ctx = { agent, quoter: stubQuoter() };
    await expect(
      autopilot.prepare({ asset: "AAPL", side: "buy", amountUSDC: 1n, amountAsset: 1n }, ctx),
    ).rejects.toMatchObject({ code: "BAD_AMOUNT" });
    await expect(autopilot.prepare({ asset: "AAPL", side: "buy" }, ctx)).rejects.toMatchObject({
      code: "BAD_AMOUNT",
    });
  });

  it("rejects slippage above the 500 bps ceiling", async () => {
    const agent = await db.user.findUniqueOrThrow({ where: { id: agentId } });
    await expect(
      autopilot.prepare(
        { asset: "AAPL", side: "buy", amountUSDC: 1_000_000n, slippageBps: 501 },
        { agent, quoter: stubQuoter() },
      ),
    ).rejects.toMatchObject({ code: "BAD_SLIPPAGE" });
  });

  it("buy: quotes with USDC in, computes amountOutMinimum from slippage", async () => {
    const agent = await db.user.findUniqueOrThrow({ where: { id: agentId } });
    const prep = await autopilot.prepare(
      { asset: "AAPL", side: "buy", amountUSDC: 10_000_000n, slippageBps: 200 },
      { agent, quoter: stubQuoter() },
    );
    expect(prep.tokenIn.toLowerCase()).toBe(USDC.toLowerCase());
    expect(prep.tokenOut.toLowerCase()).toBe(AAPL_ADDR.toLowerCase());
    expect(prep.amountIn).toBe(10_000_000n);
    expect(prep.quote.amountOut).toBe(5_000_000_000_000_000_000n); // 5 AAPL @ 18dp
    // 5e18 * (1 - 200/10000) = 5e18 * 9800/10000 = 4.9e18
    expect(prep.amountOutMinimum).toBe(4_900_000_000_000_000_000n);
    expect(prep.usdgEquivalentMicro).toBe(10_000_000n);
  });

  it("sell: quotes with the asset in, USDC-equivalent is the quote's output", async () => {
    const agent = await db.user.findUniqueOrThrow({ where: { id: agentId } });
    const prep = await autopilot.prepare(
      { asset: "AAPL", side: "sell", amountAsset: 5_000_000_000_000_000_000n, slippageBps: 200 },
      { agent, quoter: stubQuoter() },
    );
    expect(prep.tokenIn.toLowerCase()).toBe(AAPL_ADDR.toLowerCase());
    expect(prep.tokenOut.toLowerCase()).toBe(USDC.toLowerCase());
    expect(prep.quote.amountOut).toBe(10_000_000n);
    expect(prep.usdgEquivalentMicro).toBe(10_000_000n);
  });

  it("NO_ROUTE bubbles up when the quoter has no pool", async () => {
    const agent = await db.user.findUniqueOrThrow({ where: { id: agentId } });
    const noPool: import("@/lib/uniswap").QuoteClient = {
      async quoteExactInputSingle() {
        throw new Error("no pool");
      },
    };
    await expect(
      autopilot.prepare(
        { asset: "AAPL", side: "buy", amountUSDC: 1_000_000n, slippageBps: 200 },
        { agent, quoter: noPool },
      ),
    ).rejects.toMatchObject({ code: "NO_ROUTE" });
  });
});

describe("autopilot.dryRun", () => {
  it("returns capHeadroom = dailyLimit − spent24h − usdgEquivalent, clamped at 0", async () => {
    const agent = await db.user.findUniqueOrThrow({ where: { id: agentId } });
    // Caller passes spent24h through ctx (route uses spent24h(agentId)); the
    // pure helper stays IO-free.
    const res = await autopilot.dryRun(
      { asset: "AAPL", side: "buy", amountUSDC: 1_000_000n, slippageBps: 200 },
      { agent, quoter: stubQuoter(), spent24h: 8_000_000n },
    );
    expect(res.capHeadroom).toBe(1_000_000n); // 10 − 8 − 1 = 1
    const over = await autopilot.dryRun(
      { asset: "AAPL", side: "buy", amountUSDC: 3_000_000n, slippageBps: 200 },
      { agent, quoter: stubQuoter(), spent24h: 8_000_000n },
    );
    expect(over.capHeadroom).toBe(0n);
    expect(over.feeTier).toBe(3000);
    expect(over.amountOutMinimum).toBeGreaterThan(0n);
  });
});

// ── agentSwap (signer policy) ───────────────────────────────────────────────

describe("agentSwap policy", () => {
  const buyPrep = (over: Partial<AgentSwapParams> = {}): AgentSwapParams => ({
    agentId,
    side: "buy",
    asset: TEST_ASSET,
    tokenIn: USDC,
    tokenOut: AAPL_ADDR,
    amountIn: 3_000_000n,
    amountOutMinimum: 1_400_000_000_000_000_000n,
    quoteAmountOut: 1_500_000_000_000_000_000n,
    feeTier: 3000,
    usdgEquivalentMicro: 3_000_000n,
    slippageBps: 200,
    ...over,
  });

  it("happy buy: creates a PENDING SWAP row, broadcasts, and confirms it", async () => {
    const deps = makeFakeDeps();
    const r = await agentSwap(buyPrep(), deps);
    expect(r.txHash).toMatch(/^0x/);
    expect(deps.sent).toHaveLength(1);
    const row = await db.transfer.findUniqueOrThrow({ where: { id: r.transferId } });
    expect(row.kind).toBe("SWAP");
    expect(row.token).toBe("USDC");
    expect(row.outputToken).toBe("AAPL");
    expect(row.amountMicro).toBe(3_000_000n);
    expect(row.quoteAmountOut).toBe(1_500_000_000_000_000_000n);
    expect(row.feeTierBps).toBe(3000);
    expect(row.outputAmountMicro).toBe(4_950_000n); // the stub said so
    expect(row.status).toBe("CONFIRMED");
    expect(row.toAddress.toLowerCase()).toBe(UNISWAP_ROUTER.toLowerCase());
  });

  it("happy sell: token=<ticker>, outputToken=USDC, cap counted from quote", async () => {
    const deps = makeFakeDeps();
    const r = await agentSwap(
      buyPrep({
        side: "sell",
        tokenIn: AAPL_ADDR,
        tokenOut: USDC,
        amountIn: 1_500_000_000_000_000_000n,
        amountOutMinimum: 2_900_000n,
        quoteAmountOut: 3_000_000n,
        usdgEquivalentMicro: 3_000_000n,
      }),
      deps,
    );
    const row = await db.transfer.findUniqueOrThrow({ where: { id: r.transferId } });
    expect(row.token).toBe("AAPL");
    expect(row.outputToken).toBe("USDC");
    expect(row.amountMicro).toBe(1_500_000_000_000_000_000n);
    expect(row.status).toBe("CONFIRMED");
  });

  it("per-tx cap exceeded → CAP_EXCEEDED, no PENDING row written", async () => {
    const err = await agentSwap(buyPrep({ usdgEquivalentMicro: 6_000_000n, amountIn: 6_000_000n }), makeFakeDeps()).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.code).toBe("CAP_EXCEEDED");
    expect(err.status).toBe(402);
    expect(await db.transfer.count({ where: { fromUserId: agentId } })).toBe(0);
  });

  it("daily cap is shared with SEND — SEND today shrinks the swap budget", async () => {
    // Spend 8 USDC on SEND; a 3 USDC swap would push us to 11 > 10.
    await db.transfer.create({
      data: {
        kind: "SEND",
        fromUserId: agentId,
        fromAddress: AGENT_ADDR,
        toAddress: OWNER_ADDR,
        amountMicro: 8_000_000n,
        token: "USDC",
        status: "CONFIRMED",
      },
    });
    const err = await agentSwap(buyPrep(), makeFakeDeps()).catch((e) => e);
    expect(err.code).toBe("CAP_EXCEEDED");
  });

  it("daily cap is shared with SWAP — earlier swap USDC-equivalent counts", async () => {
    // First SWAP-buy of 3 USDC succeeds.
    await agentSwap(buyPrep(), makeFakeDeps());
    // Second SWAP-sell whose quote-out is 8 USDC would push us to 11 > 10.
    const err = await agentSwap(
      buyPrep({
        side: "sell",
        tokenIn: AAPL_ADDR,
        tokenOut: USDC,
        amountIn: 4_000_000_000_000_000_000n,
        quoteAmountOut: 8_000_000n,
        usdgEquivalentMicro: 8_000_000n,
      }),
      makeFakeDeps(),
    ).catch((e) => e);
    expect(err.code).toBe("CAP_EXCEEDED");
  });

  it("slippage revert → transfer FAILED with SLIPPAGE", async () => {
    const deps = makeFakeDeps({
      waitSwapReceipt: async () => ({ success: false, blockNumber: 42n, outputAmountMicro: null }),
    });
    const err = await agentSwap(buyPrep(), deps).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.code).toBe("SLIPPAGE");
    const row = await db.transfer.findFirstOrThrow({ where: { fromUserId: agentId, kind: "SWAP" } });
    expect(row.status).toBe("FAILED");
  });

  it("insufficient balance rejects before broadcast", async () => {
    const deps = makeFakeDeps({ getUsdgBalance: async () => 1n });
    const err = await agentSwap(buyPrep(), deps).catch((e) => e);
    expect(err.code).toBe("INSUFFICIENT_FUNDS");
    expect(deps.sent).toHaveLength(0);
  });

  it("paused and revoked agents cannot swap", async () => {
    await db.user.update({ where: { id: agentId }, data: { paused: true } });
    let err = await agentSwap(buyPrep(), makeFakeDeps()).catch((e) => e);
    expect(err.code).toBe("PAUSED");
    await db.user.update({ where: { id: agentId }, data: { paused: false, revokedAt: new Date() } });
    err = await agentSwap(buyPrep(), makeFakeDeps()).catch((e) => e);
    expect(err.code).toBe("REVOKED");
  });
});

// ── POST /api/agent/trade (route) ────────────────────────────────────────────

describe("POST /api/agent/trade", () => {
  const originalFeatures = process.env.NEXT_PUBLIC_FEATURES;

  it("flag off → 404 (route never reads the body)", async () => {
    process.env.NEXT_PUBLIC_FEATURES = "";
    try {
      const res = await tradeRoute.POST(bearer(undefined, { asset: "AAPL", side: "buy", amountUSDC: "1" }), {} as never);
      expect(res.status).toBe(404);
    } finally {
      process.env.NEXT_PUBLIC_FEATURES = originalFeatures;
    }
  });

  it("no API key → 401", async () => {
    const res = await tradeRoute.POST(
      new Request("http://t/api/agent/trade", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ asset: "AAPL", side: "buy", amountUSDC: "1" }),
      }), {} as never);
    expect(res.status).toBe(401);
  });

  it("unknown asset → 400 UNKNOWN_ASSET", async () => {
    const res = await tradeRoute.POST(bearer(undefined, { asset: "DOGE", side: "buy", amountUSDC: "1" }), {} as never);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe("UNKNOWN_ASSET");
  });

  it("missing amount → 400", async () => {
    const res = await tradeRoute.POST(bearer(undefined, { asset: "AAPL", side: "buy" }), {} as never);
    expect(res.status).toBe(400);
  });

  it("both amounts → 400", async () => {
    const res = await tradeRoute.POST(
      bearer(undefined, { asset: "AAPL", side: "buy", amountUSDC: "1", amountAsset: "0.1" }), {} as never);
    expect(res.status).toBe(400);
  });

  it("happy buy signs and returns a txHash + transferId", async () => {
    // Override the route's default clients with fakes so no chain call fires.
    tradeRoute._injectForTests({ quoter: stubQuoter(), swapDeps: makeFakeDeps() });
    try {
      const res = await tradeRoute.POST(
        bearer(undefined, { asset: "AAPL", side: "buy", amountUSDC: "3", slippageBps: 200 }), {} as never);
      expect(res.status).toBe(201);
      const body = (await res.json()) as { transferId: string; txHash: string; feeTier: number };
      expect(body.txHash).toMatch(/^0x/);
      expect(body.feeTier).toBe(3000);
      const row = await db.transfer.findUniqueOrThrow({ where: { id: body.transferId } });
      expect(row.kind).toBe("SWAP");
      expect(row.status).toBe("CONFIRMED");
    } finally {
      tradeRoute._injectForTests(null);
    }
  });

  it("happy sell signs and returns a txHash", async () => {
    tradeRoute._injectForTests({ quoter: stubQuoter(), swapDeps: makeFakeDeps() });
    try {
      const res = await tradeRoute.POST(
        bearer(undefined, { asset: "AAPL", side: "sell", amountAsset: "1.5", slippageBps: 200 }), {} as never);
      expect(res.status).toBe(201);
      const body = (await res.json()) as { transferId: string; txHash: string };
      const row = await db.transfer.findUniqueOrThrow({ where: { id: body.transferId } });
      expect(row.token).toBe("AAPL");
      expect(row.outputToken).toBe("USDC");
    } finally {
      tradeRoute._injectForTests(null);
    }
  });

  it("cap exceeded → 402 CAP_EXCEEDED", async () => {
    tradeRoute._injectForTests({ quoter: stubQuoter(), swapDeps: makeFakeDeps() });
    try {
      // per-tx cap is 5 USDC; a 6 USDC buy trips it.
      const res = await tradeRoute.POST(
        bearer(undefined, { asset: "AAPL", side: "buy", amountUSDC: "6" }), {} as never);
      expect(res.status).toBe(402);
      expect(((await res.json()) as { code: string }).code).toBe("CAP_EXCEEDED");
    } finally {
      tradeRoute._injectForTests(null);
    }
  });

  it("slippage revert → 502 SLIPPAGE and transfer FAILED", async () => {
    tradeRoute._injectForTests({
      quoter: stubQuoter(),
      swapDeps: makeFakeDeps({
        waitSwapReceipt: async () => ({ success: false, blockNumber: 7n, outputAmountMicro: null }),
      }),
    });
    try {
      const res = await tradeRoute.POST(
        bearer(undefined, { asset: "AAPL", side: "buy", amountUSDC: "3" }), {} as never);
      expect(res.status).toBe(502);
      expect(((await res.json()) as { code: string }).code).toBe("SLIPPAGE");
      const row = await db.transfer.findFirstOrThrow({ where: { fromUserId: agentId, kind: "SWAP" } });
      expect(row.status).toBe("FAILED");
    } finally {
      tradeRoute._injectForTests(null);
    }
  });

  it("?dryRun=1 returns a preview and writes no Transfer row", async () => {
    tradeRoute._injectForTests({ quoter: stubQuoter(), swapDeps: makeFakeDeps() });
    try {
      const before = await db.transfer.count();
      const res = await tradeRoute.POST(
        bearer("http://t/api/agent/trade?dryRun=1", {
          asset: "AAPL",
          side: "buy",
          amountUSDC: "3",
          slippageBps: 100,
        }), {} as never);
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        quote: { amountOut: string };
        feeTier: number;
        capHeadroom: string;
        gasEstimate: string | null;
      };
      expect(body.feeTier).toBe(3000);
      expect(body.quote.amountOut).toMatch(/^\d+$/);
      expect(body.capHeadroom).toMatch(/^\d+$/);
      expect(await db.transfer.count()).toBe(before);
    } finally {
      tradeRoute._injectForTests(null);
    }
  });
});

// ── Teardown: restore TRADEABLE so a follow-up file in the same worker starts clean.
afterAll(() => {
  const list = chainMod.TRADEABLE as unknown as TradeableAsset[];
  list.length = 0;
  list.push(...originalTradeable);
});
