// Elysium mainnet chain and payment asset configuration.
import { defineChain } from "viem";

export const CHAIN_ID = 99901;
export const PUBLIC_RPC = "https://rpc.elysium.kinetiq.xyz";
// Port 8549 keeps the local Signet chain separate from other Anvil instances.
export const LOCAL_RPC = "http://127.0.0.1:8549";
export const EXPLORER = "https://elysium.kinetiq.xyz";

export const USDC = "0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65" as const; // 6 decimals
export const USDC_DECIMALS = 6;
export const WETH = "0xbA876237B0F021A6c6D852d6c26E107997cC5E81" as const;
export const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11" as const;
// Unavailable until an Elysium DEX integration is verified.
export const SWAP_ROUTER02 = "0x0000000000000000000000000000000000000000" as const;
export const QUOTER_V2 = "0x0000000000000000000000000000000000000000" as const;

/**
 * Historical $sig17z fixture, used only by local Seals tests. Values were read from the
 * contract itself (name/symbol/decimals/totalSupply) — keep it that way, and
 * always render the explorer link next to it so anyone can check.
 */
export const SIGNET_TOKEN = {
  address: "0x92648760D68c982E673ea2350e648195b8bFafCF",
  name: "SIGNET",
  symbol: "sig17z",
  decimals: 18,
  /** 1e27 base units ÷ 1e18 */
  totalSupply: 1_000_000_000,
  /**
   * Block of the creation tx 0x30eabdb1…be5d3c, which also carries the mint —
   * read from its receipt. Public RPCs prune the historical state a getCode
   * search would need, so the backfill starts here instead.
   */
  deployBlock: 60_389_166,
} as const;

// Autopilot (spec §6). New canonical names for the same on-chain addresses
// the top-up quoter already uses; kept as aliases so both call sites stay
// backwards-compatible and there's only one address literal per role.
export const UNISWAP_QUOTER = QUOTER_V2;
export const UNISWAP_ROUTER = SWAP_ROUTER02;

export type TradeableAsset = {
  ticker: string;
  address: `0x${string}`;
  decimals: 6 | 18;
  /** Try these fee tiers in order; first non-zero quote wins. */
  feeTiers: readonly [500 | 3000 | 10000, ...(500 | 3000 | 10000)[]];
};

// Canonical Autopilot whitelist (spec §12: code-constant, not a runtime knob).
// Populated by `scripts/tradeable-assets-probe.ts` — that script reads the
// RHJ registry, calls QuoterV2 with a 1 USDC probe across the three fee
// tiers, and prints the tickers that have a live pool. Copy its output here.
// USDC is the pair token, not a tradeable — you pay USDC to buy any of these.
// Ships empty; Task 2's fallback logic returns NO_ROUTE cleanly until filled.
export const TRADEABLE: readonly TradeableAsset[] = [];

export const SOCIALS = {
  x: "https://x.com/sig17z",
  xHandle: "@sig17z",
  github: "https://github.com/stonkcoder/signet",
  githubRepo: "stonkcoder/signet",
} as const;

export const ERC20_ABI = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "owner", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "transfer",
    stateMutability: "nonpayable",
    inputs: [
      { name: "to", type: "address" },
      { name: "value", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "decimals",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint8" }],
  },
  {
    type: "event",
    name: "Transfer",
    inputs: [
      { name: "from", type: "address", indexed: true },
      { name: "to", type: "address", indexed: true },
      { name: "value", type: "uint256", indexed: false },
    ],
  },
] as const;

export function makeChain(rpcUrl: string) {
  return defineChain({
    id: CHAIN_ID,
    name: "Elysium Mainnet",
    nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
    blockExplorers: { default: { name: "Blockscout", url: EXPLORER } },
    contracts: { multicall3: { address: MULTICALL3 } },
  });
}

export const elysiumChain = makeChain(PUBLIC_RPC);

// Wallet-facing params (the user's wallet talks to the public RPC directly,
// never to our proxy).
export const WALLET_CHAIN_PARAMS = {
  chainId: "0x1863d",
  chainName: "Elysium Mainnet",
  nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
  rpcUrls: [PUBLIC_RPC],
  blockExplorerUrls: [EXPLORER],
} as const;

export const LOCAL_WALLET_CHAIN_PARAMS = {
  ...WALLET_CHAIN_PARAMS,
  chainName: "Signet Local",
  rpcUrls: [LOCAL_RPC],
} as const;
