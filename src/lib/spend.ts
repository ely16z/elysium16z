// Rolling 24h spend for an agent, USDC-denominated. Payments (SEND kind,
// token=USDC) count directly. Swaps (SWAP kind) share the same daily budget
// per spec §6: a buy contributes its input USDC (token=USDC), a sell
// contributes the quote's output USDC (quoteAmountOut). PENDING plus
// CONFIRMED both count, so an in-flight reservation blocks a concurrent
// overshoot.
import { db } from "./db";

export async function spent24h(agentId: string): Promise<bigint> {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const rows = await db.transfer.findMany({
    where: {
      fromUserId: agentId,
      AND: [
        { OR: [{kind:"SEND",token:"USDC"},{kind:"SWAP"}] },
        { OR: [{status:"PENDING"}, {status:"CONFIRMED",createdAt:{gt:since}}] },
      ],
    },
    select: { kind: true, token: true, amountMicro: true, quoteAmountOut: true },
  });
  return rows.reduce((acc, r) => {
    if (r.kind === "SEND") return acc + r.amountMicro;
    // SWAP: buy → input USDC (token=USDC, amountMicro); sell → quoted USDC out.
    if (r.token === "USDC") return acc + r.amountMicro;
    return acc + (r.quoteAmountOut ?? 0n);
  }, 0n);
}
