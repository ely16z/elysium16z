import { ethBalance, usdgBalance } from "@/lib/erc20";
import { requireAgent } from "@/lib/guards";
import { handler, json } from "@/lib/http";
import { spent24h } from "@/lib/spend";
import { formatUsdg } from "@/lib/usdg";

// Agent self-service balance + allowance view (AgentPay's GET /wallets/me).
export const GET = handler(async (req) => {
  const { agent, owner } = await requireAgent(req);
  const [usdg, eth, spent] = await Promise.all([
    usdgBalance(agent.address).catch(() => 0n),
    ethBalance(agent.address).catch(() => 0n),
    spent24h(agent.id),
  ]);
  const daily = agent.dailyLimit ?? 0n;
  const remaining = daily > spent ? daily - spent : 0n;
  return json({
    username: agent.username,
    address: agent.address,
    owner: owner.username,
    usdgMicro: usdg.toString(),
    usdgBalance: formatUsdg(usdg),
    ethWei: eth.toString(),
    paused: agent.paused,
    limits: {
      perTxMicro: agent.perTxLimit?.toString() ?? null,
      dailyMicro: agent.dailyLimit?.toString() ?? null,
      spentTodayMicro: spent.toString(),
      remainingTodayMicro: remaining.toString(),
    },
  });
});
