import { env } from "@/lib/env";
import { TOPUP_POOL, V4_QUOTER, V4_QUOTER_ABI } from "@/lib/elysiumSwap";
import { rejectAgentBearer, requireHuman } from "@/lib/guards";
import { ApiError, handler, json } from "@/lib/http";
import { publicClient } from "@/lib/rpc";

export const GET = handler(async (req) => {
  rejectAgentBearer(req);
  await requireHuman(req);
  if (env.chainMode !== "mainnet") throw new ApiError(409, "NO_ROUTE", "Swap top-ups require Elysium Mainnet.");
  const input = new URL(req.url).searchParams.get("ethWei") ?? "";
  if (!/^[1-9]\d{0,37}$/.test(input)) throw new ApiError(400, "BAD_REQUEST", "Enter a positive HYPE amount.");
  const amountIn = BigInt(input);
  const quote = await publicClient().simulateContract({
    address: V4_QUOTER,
    abi: V4_QUOTER_ABI,
    functionName: "quoteExactInputSingle",
    args: [{ poolKey: TOPUP_POOL, zeroForOne: true, exactAmount: amountIn, hookData: "0x" }],
  }).catch(() => null);
  const output = quote?.result[0] ?? 0n;
  if (output < 2n || output >= 1n << 128n) throw new ApiError(409, "NO_ROUTE", "No usable quote for that HYPE amount.");
  return json({
    ethWei: input,
    usdgOutMicro: output.toString(),
    minOutMicro: ((output * 995n + 999n) / 1000n).toString(),
    fee: TOPUP_POOL.fee,
    deadline: Math.floor(Date.now() / 1000) + 120,
  });
});
