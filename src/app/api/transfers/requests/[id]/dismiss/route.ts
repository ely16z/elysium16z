import { requireAgent } from "@/lib/guards";
import { handler, json } from "@/lib/http";
import { dismissRequest } from "@/lib/requests";
import { publicRequest } from "@/lib/serialize";

type Ctx = { params: Promise<{ id: string }> };

export const POST = handler<Ctx>(async (req, ctx) => {
  const { agent } = await requireAgent(req);
  const { id } = await ctx.params;
  const request = await dismissRequest({ id, payerId: agent.id });
  return json({ request: publicRequest(request) });
});
