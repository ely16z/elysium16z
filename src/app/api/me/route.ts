import { requireHuman, rejectAgentBearer } from "@/lib/guards";
import { handler, json } from "@/lib/http";
import { publicUser } from "@/lib/serialize";

export const GET = handler(async (req) => {
  rejectAgentBearer(req);
  const { user } = await requireHuman(req);
  return json({ user: publicUser(user) });
});
