// Task 8 (Autopilot) — /api/agent/assets + /api/agent/holdings.
// Assets joins the canonical whitelist to the RHJ price feed (spec §5).
// Holdings chain-reads the agent's balances via Multicall3 (spec §5, §3).
// Both routes are flag-gated 404 and Bearer-auth like /api/agent/trade.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomBytes } from "node:crypto";

process.env.DATABASE_URL = "file:./test.db";
process.env.AGENT_KEY_ENCRYPTION_KEY = randomBytes(32).toString("hex");
process.env.NEXT_PUBLIC_FEATURES = "autopilot";

const { db } = await import("@/lib/db");
const { resetDb } = await import("@/tests/helpers/reset");
const chainMod = await import("@/lib/chain");
const { USDC } = chainMod;
type TradeableAsset = import("@/lib/chain").TradeableAsset;
const { aesEncrypt, hashApiKey } = await import("@/lib/secrets");
const assetsRoute = await import("@/app/api/agent/assets/route");
const holdingsRoute = await import("@/app/api/agent/holdings/route");
type StockAsset = import("@/lib/rhj").StockAsset;

// Two test tickers so the route's join isn't accidentally an equality shortcut.
const AAPL_ADDR = "0x0000000000000000000000000000000000000a11" as const;
const TSLA_ADDR = "0x0000000000000000000000000000000000000b22" as const;
const AAPL: TradeableAsset = {
  ticker: "AAPL",
  address: AAPL_ADDR,
  decimals: 18,
  feeTiers: [3000, 500, 10000] as const,
};
const TSLA: TradeableAsset = {
  ticker: "TSLA",
  address: TSLA_ADDR,
  decimals: 18,
  feeTiers: [3000, 500, 10000] as const,
};
const originalTradeable = [...chainMod.TRADEABLE];
(chainMod.TRADEABLE as unknown as TradeableAsset[]).push(AAPL, TSLA);

const AGENT_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const AGENT_ADDR = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" as const;
const OWNER_ADDR = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" as const;

let agentId = "";
let apiKey = "";

function fakeStockAssets(): StockAsset[] {
  return [
    { symbol: "AAPL", name: "Apple", address: AAPL_ADDR, usdMid: 200 },
    { symbol: "TSLA", name: "Tesla", address: TSLA_ADDR, usdMid: null }, // price gap
    { symbol: "OTHER", name: "Not whitelisted", address: "0x0000000000000000000000000000000000000c33", usdMid: 42 },
  ];
}

function bearer(url: string): Request {
  return new Request(url, {
    method: "GET",
    headers: { authorization: `Bearer ${apiKey}` },
  });
}

beforeAll(() => {
  execSync("npx prisma db push --skip-generate --accept-data-loss", { env: { ...process.env }, stdio: "pipe" });
});

beforeEach(async () => {
  await resetDb(db);
  const owner = await db.user.create({
    data: { type: "HUMAN", username: "owner", address: OWNER_ADDR, avatarSeed: "s" },
  });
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
      perTxLimit: 5_000_000n,
      dailyLimit: 10_000_000n,
    },
  });
  agentId = agent.id;
});

// ── /api/agent/assets ───────────────────────────────────────────────────────

describe("GET /api/agent/assets", () => {
  const originalFeatures = process.env.NEXT_PUBLIC_FEATURES;

  it("flag off → 404 (does not touch RHJ or DB)", async () => {
    process.env.NEXT_PUBLIC_FEATURES = "";
    try {
      const res = await assetsRoute.GET(bearer("http://t/api/agent/assets"), {} as never);
      expect(res.status).toBe(404);
    } finally {
      process.env.NEXT_PUBLIC_FEATURES = originalFeatures;
    }
  });

  it("no API key → 401", async () => {
    const res = await assetsRoute.GET(
      new Request("http://t/api/agent/assets", { method: "GET" }),
      {} as never,
    );
    expect(res.status).toBe(401);
  });

  it("returns the whitelist joined with RHJ prices", async () => {
    assetsRoute._injectForTests({ getStockAssets: async () => fakeStockAssets() });
    try {
      const res = await assetsRoute.GET(bearer("http://t/api/agent/assets"), {} as never);
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        assets: { ticker: string; address: string; decimals: number; priceUSDC: number | null }[];
      };
      expect(body.assets).toHaveLength(2);
      const aapl = body.assets.find((a) => a.ticker === "AAPL");
      const tsla = body.assets.find((a) => a.ticker === "TSLA");
      expect(aapl).toEqual({ ticker: "AAPL", address: AAPL_ADDR, decimals: 18, priceUSDC: 200 });
      // TSLA is in the whitelist but RHJ has no mid → priceUSDC is null.
      expect(tsla).toEqual({ ticker: "TSLA", address: TSLA_ADDR, decimals: 18, priceUSDC: null });
    } finally {
      assetsRoute._injectForTests(null);
    }
  });

  it("RHJ missing a whitelisted ticker → priceUSDC null, not an error", async () => {
    assetsRoute._injectForTests({ getStockAssets: async () => [] });
    try {
      const res = await assetsRoute.GET(bearer("http://t/api/agent/assets"), {} as never);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { assets: { priceUSDC: number | null }[] };
      expect(body.assets.every((a) => a.priceUSDC === null)).toBe(true);
    } finally {
      assetsRoute._injectForTests(null);
    }
  });

  it("RHJ throws → priceUSDC null for every asset (feed is not the trade path)", async () => {
    assetsRoute._injectForTests({
      getStockAssets: async () => {
        throw new Error("rhj timed out");
      },
    });
    try {
      const res = await assetsRoute.GET(bearer("http://t/api/agent/assets"), {} as never);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { assets: { ticker: string; priceUSDC: number | null }[] };
      expect(body.assets).toHaveLength(2);
      expect(body.assets.every((a) => a.priceUSDC === null)).toBe(true);
    } finally {
      assetsRoute._injectForTests(null);
    }
  });
});

// ── /api/agent/holdings ─────────────────────────────────────────────────────

describe("GET /api/agent/holdings", () => {
  const originalFeatures = process.env.NEXT_PUBLIC_FEATURES;

  it("flag off → 404 (does not touch the chain)", async () => {
    process.env.NEXT_PUBLIC_FEATURES = "";
    try {
      const res = await holdingsRoute.GET(bearer("http://t/api/agent/holdings"), {} as never);
      expect(res.status).toBe(404);
    } finally {
      process.env.NEXT_PUBLIC_FEATURES = originalFeatures;
    }
  });

  it("no API key → 401", async () => {
    const res = await holdingsRoute.GET(
      new Request("http://t/api/agent/holdings", { method: "GET" }),
      {} as never,
    );
    expect(res.status).toBe(401);
  });

  it("returns { address, holdings } with USDC always and non-zero whitelist entries", async () => {
    holdingsRoute._injectForTests({
      getStockAssets: async () => fakeStockAssets(),
      // Multicall order: [USDC, AAPL, TSLA] — same order the route builds.
      getTokenBalances: async (_addr, tokens) => {
        const byAddr = new Map<string, bigint>([
          [USDC.toLowerCase(), 12_345_000n], // 12.345 USDC
          [AAPL_ADDR, 3_000_000_000_000_000_000n], // 3 AAPL (18dp)
          [TSLA_ADDR, 0n], // filtered
        ]);
        return tokens.map((t) => byAddr.get(t.toLowerCase()) ?? 0n);
      },
    });
    try {
      const res = await holdingsRoute.GET(bearer("http://t/api/agent/holdings"), {} as never);
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        address: string;
        holdings: { ticker: string; address: string; amount: string; valueUSDC: number | null }[];
      };
      expect(body.address.toLowerCase()).toBe(AGENT_ADDR.toLowerCase());
      // USDC + AAPL only — TSLA balance is 0.
      expect(body.holdings).toHaveLength(2);

      const usdg = body.holdings.find((h) => h.ticker === "USDC");
      expect(usdg?.address.toLowerCase()).toBe(USDC.toLowerCase());
      expect(usdg?.amount).toBe("12345000");
      expect(usdg?.valueUSDC).toBeCloseTo(12.345, 6);

      const aapl = body.holdings.find((h) => h.ticker === "AAPL");
      expect(aapl?.address).toBe(AAPL_ADDR);
      expect(aapl?.amount).toBe("3000000000000000000");
      // 3 AAPL × $200 = $600.
      expect(aapl?.valueUSDC).toBeCloseTo(600, 6);
    } finally {
      holdingsRoute._injectForTests(null);
    }
  });

  it("stock with no RHJ price → valueUSDC null but the row still appears", async () => {
    holdingsRoute._injectForTests({
      getStockAssets: async () => fakeStockAssets(),
      getTokenBalances: async (_addr, tokens) => {
        // Non-zero TSLA balance; RHJ has no mid for it.
        const byAddr = new Map<string, bigint>([
          [USDC.toLowerCase(), 0n],
          [AAPL_ADDR, 0n],
          [TSLA_ADDR, 1_000_000_000_000_000_000n],
        ]);
        return tokens.map((t) => byAddr.get(t.toLowerCase()) ?? 0n);
      },
    });
    try {
      const res = await holdingsRoute.GET(bearer("http://t/api/agent/holdings"), {} as never);
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        holdings: { ticker: string; valueUSDC: number | null; amount: string }[];
      };
      // USDC present at 0 (pair token always shown), TSLA present with null value.
      const tsla = body.holdings.find((h) => h.ticker === "TSLA");
      expect(tsla).toBeDefined();
      expect(tsla?.valueUSDC).toBeNull();
      expect(tsla?.amount).toBe("1000000000000000000");
    } finally {
      holdingsRoute._injectForTests(null);
    }
  });

  it("RHJ fails, chain reads succeed → holdings still returned with null valueUSDC on stocks", async () => {
    holdingsRoute._injectForTests({
      getStockAssets: async () => {
        throw new Error("rhj down");
      },
      getTokenBalances: async (_addr, tokens) => {
        const byAddr = new Map<string, bigint>([
          [USDC.toLowerCase(), 5_000_000n],
          [AAPL_ADDR, 2_000_000_000_000_000_000n],
          [TSLA_ADDR, 0n],
        ]);
        return tokens.map((t) => byAddr.get(t.toLowerCase()) ?? 0n);
      },
    });
    try {
      const res = await holdingsRoute.GET(bearer("http://t/api/agent/holdings"), {} as never);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { holdings: { ticker: string; valueUSDC: number | null }[] };
      const aapl = body.holdings.find((h) => h.ticker === "AAPL");
      expect(aapl?.valueUSDC).toBeNull();
      const usdg = body.holdings.find((h) => h.ticker === "USDC");
      expect(usdg?.valueUSDC).toBeCloseTo(5, 6); // USDC ≈ $1
    } finally {
      holdingsRoute._injectForTests(null);
    }
  });

  it("chain read failure surfaces as 502", async () => {
    holdingsRoute._injectForTests({
      getStockAssets: async () => fakeStockAssets(),
      getTokenBalances: async () => {
        throw new Error("rpc down");
      },
    });
    try {
      const res = await holdingsRoute.GET(bearer("http://t/api/agent/holdings"), {} as never);
      expect(res.status).toBe(502);
      const body = (await res.json()) as { code: string };
      expect(body.code).toBe("CHAIN_UNAVAILABLE");
    } finally {
      holdingsRoute._injectForTests(null);
    }
  });
});

afterAll(() => {
  const list = chainMod.TRADEABLE as unknown as TradeableAsset[];
  list.length = 0;
  list.push(...originalTradeable);
  // Restore agentId var used above — no-op, silences unused warning.
  void agentId;
});
