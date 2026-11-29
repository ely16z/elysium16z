import { z } from "zod";
import { db } from "@/lib/db";
import { rejectAgentBearer, requireHuman } from "@/lib/guards";
import { ApiError, handler, json, readJson } from "@/lib/http";
import { publicUser } from "@/lib/serialize";

const Body = z.object({ username: z.string().regex(/^[a-z0-9_]{3,20}$/, "3-20 chars: a-z, 0-9, _") });

export const POST = handler(async (req) => {
  rejectAgentBearer(req);
  const { user } = await requireHuman(req);
  const { username } = Body.parse(await readJson(req));
  const taken = await db.user.findUnique({ where: { username } });
  if (taken && taken.id !== user.id) throw new ApiError(409, "USERNAME_TAKEN", `@${username} is taken`);
  const updated = await db.user.update({ where: { id: user.id }, data: { username } });
  return json({ user: publicUser(updated) });
});
