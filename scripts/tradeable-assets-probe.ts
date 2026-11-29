// One-shot probe for the Autopilot canonical whitelist (spec §12).
//   npx tsx scripts/tradeable-assets-probe.ts
//
// Reads the RHJ asset registry, then for each candidate calls QuoterV2 with
// a 1 USDC probe across fee tiers 500 / 3000 / 10000 and prints ONLY the
// tickers with a live pool. Copy the printed table into `TRADEABLE` in
// `src/lib/chain.ts` and commit.
//
// Signet's whole posture is canonical assets only — the whitelist is a code
// constant with an in-repo audit trail, not a runtime knob. Rerun this
// script when the RHJ registry changes and open a PR.
import { parseAbi } from "viem";
import { UNISWAP_QUOTER, USDC, USDC_DECIMALS } from "../src/lib/chain";
import { publicClient } from "../src/lib/rpc";
import { getStockAssets } from "../src/lib/rhj";

const QUOTER_ABI = parseAbi([
  "function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)",
]);

const FEE_TIERS = [500, 3000, 10000] as const;
type FeeTier = (typeof FEE_TIERS)[number];

// 1 USDC probe (6 decimals).
const PROBE_AMOUNT = 10n ** BigInt(USDC_DECIMALS);

type Hit = {
  ticker: string;
  address: `0x${string}`;
  decimals: 6 | 18;
  feeTiers: FeeTier[];
};

async function probeAsset(
  address: `0x${string}`,
): Promise<{ feeTiers: FeeTier[] }> {
  const client = publicClient();
  const hits: FeeTier[] = [];
  for (const fee of FEE_TIERS) {
    try {
      const { result } = await client.simulateContract({
        address: UNISWAP_QUOTER,
        abi: QUOTER_ABI,
        functionName: "quoteExactInputSingle",
        args: [
          {
            tokenIn: USDC,
            tokenOut: address,
            amountIn: PROBE_AMOUNT,
            fee,
            sqrtPriceLimitX96: 0n,
          },
        ],
      });
      const out = result[0];
      if (out > 0n) hits.push(fee);
    } catch {
      // pool for this fee tier is missing or reverted — try the next
    }
  }
  return { feeTiers: hits };
}

async function main() {
  console.log("✦ tradeable-assets-probe");
  const assets = await getStockAssets();
  if (assets.length === 0) {
    console.error("✕ no RHJ assets — check env.chainMode (must be mainnet) and rhjApiBase");
    process.exit(1);
  }
  console.log(`  probing ${assets.length} candidates across fee tiers ${FEE_TIERS.join(", ")}…`);

  const hits: Hit[] = [];
  for (const a of assets) {
    const { feeTiers } = await probeAsset(a.address);
    if (feeTiers.length > 0) {
      // RHJ Stock Tokens are 18-decimal on chain 99901; keep the union honest.
      hits.push({ ticker: a.symbol, address: a.address, decimals: 18, feeTiers });
      console.log(`  ✓ ${a.symbol.padEnd(6)} ${a.address}  [${feeTiers.join(", ")}]`);
    }
  }

  console.log(`\n// ${hits.length} tradeable assets — paste into TRADEABLE in src/lib/chain.ts`);
  console.log("export const TRADEABLE: readonly TradeableAsset[] = [");
  for (const h of hits) {
    console.log(
      `  { ticker: ${JSON.stringify(h.ticker)}, address: "${h.address}", decimals: 18, feeTiers: [${h.feeTiers.join(", ")}] as const },`,
    );
  }
  console.log("];");
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error("✕ probe failed:", e);
    process.exit(1);
  });
