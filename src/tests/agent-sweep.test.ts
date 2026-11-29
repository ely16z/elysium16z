// Task 7 (Autopilot) — sweepAgent walks the tradeable whitelist too.
// Flag off → sweep stays USDC + HYPE only (spec §9).
// Flag on  → sweep also reads every whitelist token via one Multicall3 batch
//            and sends any non-zero balance to the owner.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomBytes } from "node:crypto";

process.env.DATABASE_URL = "file:./test.db";
process.env.AGENT_KEY_ENCRYPTION_KEY = randomBytes(32).toString("hex");

const chainMod = await import("@/lib/chain");
type TradeableAsset = import("@/lib/chain").TradeableAsset;
const { db } = await import("@/lib/db");
const { resetDb } = await import("@/tests/helpers/reset");
const { sweepAgent } = await import("@/lib/agentSigner");
type SignerDeps = import("@/lib/agentSigner").SignerDeps;
const { aesEncrypt } = await import("@/lib/secrets");

// Inject test assets into the empty production whitelist. Vitest isolates
// module state per file so the mutation cannot leak; restore afterwards
// anyway so a re-run inside the same worker stays clean.
const AAPL_ADDR = "0x0000000000000000000000000000000000000a11" as const;
const TSLA_ADDR = "0x0000000000000000000000000000000000000715" as const;
const ASSETS: readonly TradeableAsset[] = [
  { ticker: "AAPL", address: AAPL_ADDR, decimals: 18, feeTiers: [3000, 500, 10000] as const },
  { ticker: "TSLA", address: TSLA_ADDR, decimals: 18, feeTiers: [3000, 500, 10000] as const },
];
const originalTradeable = [...chainMod.TRADEABLE];
(chainMod.TRADEABLE as unknown as TradeableAsset[]).push(...ASSETS);

const AGENT_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const OWNER_ADDR = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" as const;
const AGENT_ADDR = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" as const;

let humanId = "";
let agentId = "";

type SentRecord =
  | { kind: "usdg"; to: string; amount: bigint }
  | { kind: "eth"; to: string; amount: bigint }
  | { kind: "token"; token: `0x${string}`; to: string; amount: bigint };

function fakeDeps(over: Partial<SignerDeps> = {}): SignerDeps & { sent: SentRecord[]; balanceCalls: Array<readonly `0x${string}`[]> } {
  const sent: SentRecord[] = [];
  const balanceCalls: Array<readonly `0x${string}`[]> = [];
  let n = 0;
  const nextHash = () => `0x${(++n).toString(16).padStart(64, "0")}` as `0x${string}`;
  const base: SignerDeps = {
    getUsdgBalance: async () => 0n,
    getEthBalance: async () => 0n,
    sendUsdgFrom: async (_k, to, amount) => {
      sent.push({ kind: "usdg", to, amount });
      return nextHash();
    },
    sendEthFrom: async (_k, to, wei) => {
      sent.push({ kind: "eth", to, amount: wei });
      return nextHash();
    },
    waitReceipt: async () => ({ success: true, blockNumber: 1n }),
    getTokenBalances: async (tokens) => {
      balanceCalls.push(tokens);
      return tokens.map(() => 0n);
    },
    sendTokenFrom: async (_k, token, to, amount) => {
      sent.push({ kind: "token", token, to, amount });
      return nextHash();
    },
  };
  return Object.assign(base, over, { sent, balanceCalls });
}

beforeAll(() => {
  execSync("npx prisma db push --skip-generate --accept-data-loss", { env: { ...process.env }, stdio: "pipe" });
});

beforeEach(async () => {
  await resetDb(db);
  const human = await db.user.create({
    data: { type: "HUMAN", username: "owner", address: OWNER_ADDR, avatarSeed: "s" },
  });
  humanId = human.id;
  const agent = await db.user.create({
    data: {
      type: "AGENT",
      username: "bot",
      address: AGENT_ADDR,
      avatarSeed: "s",
      parentUserId: human.id,
      apiKeyHash: "h",
      encPrivKey: aesEncrypt(AGENT_KEY, process.env.AGENT_KEY_ENCRYPTION_KEY!),
      perTxLimit: 5_000_000n,
      dailyLimit: 10_000_000n,
    },
  });
  agentId = agent.id;
});

afterAll(() => {
  (chainMod.TRADEABLE as unknown as TradeableAsset[]).length = 0;
  (chainMod.TRADEABLE as unknown as TradeableAsset[]).push(...originalTradeable);
});

describe("sweepAgent whitelist walk — flag on", () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_FEATURES = "autopilot";
  });

  it("reads every whitelist balance in one Multicall3 batch", async () => {
    const deps = fakeDeps();
    await sweepAgent({ agentId }, deps);
    expect(deps.balanceCalls).toHaveLength(1);
    expect(deps.balanceCalls[0]).toEqual([AAPL_ADDR, TSLA_ADDR]);
  });

  it("sweeps a non-zero whitelist balance to the owner and records a SWEEP transfer", async () => {
    const deps = fakeDeps({
      getTokenBalances: async (tokens) => tokens.map((t) => (t === AAPL_ADDR ? 4_200_000_000_000_000_000n : 0n)),
    });
    const r = await sweepAgent({ agentId }, deps);
    expect(r.swept).toHaveLength(1);
    expect(r.swept[0]).toMatchObject({ ticker: "AAPL", amount: 4_200_000_000_000_000_000n });
    expect(r.swept[0].txHash).toMatch(/^0x/);

    const tokenSend = deps.sent.find((s) => s.kind === "token");
    expect(tokenSend).toEqual({
      kind: "token",
      token: AAPL_ADDR,
      to: OWNER_ADDR,
      amount: 4_200_000_000_000_000_000n,
    });

    const sweeps = await db.transfer.findMany({ where: { kind: "SWEEP", token: "AAPL" } });
    expect(sweeps).toHaveLength(1);
    expect(sweeps[0].amountMicro).toBe(4_200_000_000_000_000_000n);
    expect(sweeps[0].toAddress).toBe(OWNER_ADDR);
    expect(sweeps[0].toUserId).toBe(humanId);
    expect(sweeps[0].status).toBe("CONFIRMED");
  });

  it("skips whitelist tokens the agent does not hold", async () => {
    const deps = fakeDeps({
      getTokenBalances: async () => [0n, 0n],
    });
    const r = await sweepAgent({ agentId }, deps);
    expect(r.swept).toEqual([]);
    expect(deps.sent.find((s) => s.kind === "token")).toBeUndefined();
    expect(await db.transfer.count({ where: { kind: "SWEEP", token: "AAPL" } })).toBe(0);
    expect(await db.transfer.count({ where: { kind: "SWEEP", token: "TSLA" } })).toBe(0);
  });

  it("sweeps multiple whitelist tokens, one tx per token", async () => {
    const deps = fakeDeps({
      getTokenBalances: async () => [11n, 22n],
    });
    const r = await sweepAgent({ agentId }, deps);
    expect(r.swept.map((s) => s.ticker).sort()).toEqual(["AAPL", "TSLA"]);
    const tokenSends = deps.sent.filter((s) => s.kind === "token");
    expect(tokenSends).toHaveLength(2);
    expect(tokenSends.every((s) => s.kind === "token" && s.to === OWNER_ADDR)).toBe(true);
  });

  it("still sweeps USDC and HYPE alongside the whitelist walk", async () => {
    const deps = fakeDeps({
      getUsdgBalance: async () => 7_500_000n,
      getEthBalance: async () => 10n ** 18n,
      getTokenBalances: async (tokens) => tokens.map((t) => (t === TSLA_ADDR ? 5n : 0n)),
    });
    const r = await sweepAgent({ agentId }, deps);
    expect(r.usdgTxHash).toBeTruthy();
    expect(r.ethTxHash).toBeTruthy();
    expect(r.swept).toHaveLength(1);
    expect(r.swept[0].ticker).toBe("TSLA");
  });
});

describe("sweepAgent whitelist walk — flag off", () => {
  beforeEach(() => {
    delete process.env.NEXT_PUBLIC_FEATURES;
  });

  it("does not read whitelist balances and does not sweep whitelist tokens", async () => {
    const deps = fakeDeps({
      getUsdgBalance: async () => 1_000_000n,
      getTokenBalances: async (tokens) => tokens.map(() => 999_999n), // would-be swept if flag were on
    });
    const r = await sweepAgent({ agentId }, deps);
    expect(r.swept).toEqual([]);
    expect(deps.balanceCalls).toEqual([]);
    expect(deps.sent.find((s) => s.kind === "token")).toBeUndefined();
    // Existing USDC sweep behavior unchanged.
    expect(r.usdgTxHash).toBeTruthy();
  });
});
