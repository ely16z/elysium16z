import { z } from "zod";
import { db } from "@/lib/db";
import { isEnabled } from "@/lib/features";
import { rejectAgentBearer, requireHuman } from "@/lib/guards";
import { ApiError, handler, json, readJson } from "@/lib/http";
import { publicUser } from "@/lib/serialize";

const Body = z.object({ enabled: z.boolean() });

// Spec §8: the preference lives on User and is evaluated at read time.
export const POST = handler(async (req) => {
  if (!isEnabled("seals")) throw new ApiError(404, "NOT_FOUND", "not found");
  rejectAgentBearer(req);
  const { user } = await requireHuman(req);
  const { enabled } = Body.parse(await readJson(req));
  const updated = await db.user.update({ where: { id: user.id }, data: { sealsPublic: enabled } });
  return json({ user: publicUser(updated) });
});
