import { db } from "@/lib/db";
import { rejectAgentBearer, requireHuman } from "@/lib/guards";
import { ApiError, handler, json } from "@/lib/http";

type Ctx = { params: Promise<{ id: string }> };

// Unfriend: either side may remove an ACCEPTED friendship.
export const DELETE = handler<Ctx>(async (req, ctx) => {
  rejectAgentBearer(req);
  const { user } = await requireHuman(req);
  const { id } = await ctx.params;
  const row = await db.friendship.findUnique({ where: { id } });
  if (!row || row.status !== "ACCEPTED" || (row.requesterId !== user.id && row.addresseeId !== user.id)) {
    throw new ApiError(404, "FRIENDSHIP_NOT_FOUND", "no such friendship");
  }
  await db.friendship.delete({ where: { id } });
  return json({ ok: true });
});
