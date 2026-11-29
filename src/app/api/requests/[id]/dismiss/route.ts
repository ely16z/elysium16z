import { rejectAgentBearer, requireHuman } from "@/lib/guards";
import { handler, json } from "@/lib/http";
import { dismissRequest } from "@/lib/requests";
import { publicRequest } from "@/lib/serialize";

type Ctx = { params: Promise<{ id: string }> };

export const POST = handler<Ctx>(async (req, ctx) => {
  rejectAgentBearer(req);
  const { user } = await requireHuman(req);
  const { id } = await ctx.params;
  const request = await dismissRequest({ id, payerId: user.id });
  return json({ request: publicRequest(request) });
});
