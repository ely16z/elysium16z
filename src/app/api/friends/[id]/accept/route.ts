import { db } from "@/lib/db";
import { emitEvent } from "@/lib/events";
import { rejectAgentBearer, requireHuman } from "@/lib/guards";
import { ApiError, handler, json } from "@/lib/http";

type Ctx = { params: Promise<{ id: string }> };

export const POST = handler<Ctx>(async (req, ctx) => {
  rejectAgentBearer(req);
  const { user } = await requireHuman(req);
  const { id } = await ctx.params;
  const row = await db.friendship.findUnique({ where: { id } });
  if (!row || row.addresseeId !== user.id || row.status !== "PENDING") {
    throw new ApiError(404, "REQUEST_NOT_FOUND", "no pending friend request to accept");
  }
  const updated = await db.friendship.update({ where: { id }, data: { status: "ACCEPTED" } });
  emitEvent({
    type: "friend.accepted",
    forUserIds: [row.requesterId, row.addresseeId],
    data: { friendshipId: id },
  });
  return json({ friendship: { id: updated.id, status: updated.status } });
});
