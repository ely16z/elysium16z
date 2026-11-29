import { db } from "@/lib/db";
import { ethBalance, usdgBalance } from "@/lib/erc20";
import { rejectAgentBearer, requireHuman } from "@/lib/guards";
import { handler, json } from "@/lib/http";
import { publicUser } from "@/lib/serialize";
import { spent24h } from "@/lib/spend";

// List the caller's agents with live balances and today's spend.
export const GET = handler(async (req) => {
  rejectAgentBearer(req);
  const { user } = await requireHuman(req);
  const agents = await db.user.findMany({
    where: { parentUserId: user.id, type: "AGENT" },
    orderBy: { createdAt: "asc" },
  });

  const rows = await Promise.all(
    agents.map(async (a) => {
      const [usdg, eth, spent] = a.revokedAt
        ? [0n, 0n, 0n]
        : await Promise.all([
            usdgBalance(a.address).catch(() => 0n),
            ethBalance(a.address).catch(() => 0n),
            spent24h(a.id),
          ]);
      const daily = a.dailyLimit ?? 0n;
      const remaining = daily > spent ? daily - spent : 0n;
      return {
        ...publicUser(a),
        usdgMicro: usdg.toString(),
        ethWei: eth.toString(),
        spentTodayMicro: spent.toString(),
        remainingTodayMicro: remaining.toString(),
      };
    }),
  );
  return json({ agents: rows });
});
