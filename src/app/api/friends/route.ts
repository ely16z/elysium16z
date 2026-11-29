import { db } from "@/lib/db";
import { rejectAgentBearer, requireHuman } from "@/lib/guards";
import { handler, json } from "@/lib/http";

function summary(u: { id: string; username: string; avatarSeed: string; address: string }) {
  return { id: u.id, username: u.username, avatarSeed: u.avatarSeed, address: u.address };
}

export const GET = handler(async (req) => {
  rejectAgentBearer(req);
  const { user } = await requireHuman(req);
  const rows = await db.friendship.findMany({
    where: {
      OR: [{ requesterId: user.id }, { addresseeId: user.id }],
      status: { in: ["PENDING", "ACCEPTED"] },
    },
    include: { requester: true, addressee: true },
    orderBy: { createdAt: "desc" },
  });
  const friends = rows
    .filter((r) => r.status === "ACCEPTED")
    .map((r) => ({ id: r.id, user: summary(r.requesterId === user.id ? r.addressee : r.requester) }));
  const incoming = rows
    .filter((r) => r.status === "PENDING" && r.addresseeId === user.id)
    .map((r) => ({ id: r.id, user: summary(r.requester) }));
  const outgoing = rows
    .filter((r) => r.status === "PENDING" && r.requesterId === user.id)
    .map((r) => ({ id: r.id, user: summary(r.addressee) }));
  return json({ friends, incoming, outgoing });
});
