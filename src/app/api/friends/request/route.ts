import { z } from "zod";
import { db } from "@/lib/db";
import { emitEvent } from "@/lib/events";
import { rejectAgentBearer, requireHuman } from "@/lib/guards";
import { ApiError, handler, json, readJson } from "@/lib/http";

const Body = z.object({ username: z.string() });

export const POST = handler(async (req) => {
  rejectAgentBearer(req);
  const { user } = await requireHuman(req);
  const { username } = Body.parse(await readJson(req));
  const target = await db.user.findUnique({ where: { username: username.replace(/^@/, "").toLowerCase() } });
  if (!target) throw new ApiError(404, "USER_NOT_FOUND", `no user @${username}`);
  if (target.type !== "HUMAN") throw new ApiError(400, "HUMANS_ONLY", "friends are between humans");
  if (target.id === user.id) throw new ApiError(400, "SELF_FRIEND", "that's you");

  const existing = await db.friendship.findFirst({
    where: {
      OR: [
        { requesterId: user.id, addresseeId: target.id },
        { requesterId: target.id, addresseeId: user.id },
      ],
      status: { in: ["PENDING", "ACCEPTED"] },
    },
  });
  if (existing) {
    // A pending request FROM the target TO us is a mutual intent — accept it.
    if (existing.status === "PENDING" && existing.requesterId === target.id) {
      const accepted = await db.friendship.update({
        where: { id: existing.id },
        data: { status: "ACCEPTED" },
      });
      emitEvent({ type: "friend.accepted", forUserIds: [user.id, target.id], data: { friendshipId: accepted.id } });
      return json({ friendship: { id: accepted.id, status: accepted.status } }, 201);
    }
    throw new ApiError(
      409,
      existing.status === "ACCEPTED" ? "ALREADY_FRIENDS" : "ALREADY_REQUESTED",
      existing.status === "ACCEPTED" ? `you and @${target.username} are already friends` : "request already pending",
    );
  }

  const friendship = await db.friendship.create({
    data: { requesterId: user.id, addresseeId: target.id, status: "PENDING" },
  });
  emitEvent({
    type: "friend.request",
    forUserIds: [target.id],
    data: { friendshipId: friendship.id, from: user.username },
  });
  return json({ friendship: { id: friendship.id, status: friendship.status } }, 201);
});
