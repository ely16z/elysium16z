import { db } from "@/lib/db";
import { rejectAgentBearer, requireHuman } from "@/lib/guards";
import { handler, json } from "@/lib/http";
import { publicRequest, publicTransfer } from "@/lib/serialize";

// Unified activity feed: the human's own moves plus everything their agents
// did, newest first, "before"-cursor paginated.
export const GET = handler(async (req) => {
  rejectAgentBearer(req);
  const { user } = await requireHuman(req);
  const url = new URL(req.url);
  const limit = Math.min(Number(url.searchParams.get("limit") ?? 30) || 30, 100);
  const before = url.searchParams.get("before");
  const beforeDate = before ? new Date(before) : null;

  const agents = await db.user.findMany({ where: { parentUserId: user.id }, select: { id: true } });
  const ids = [user.id, ...agents.map((a) => a.id)];
  const timeFilter = beforeDate ? { createdAt: { lt: beforeDate } } : {};

  const [transfers, requests] = await Promise.all([
    db.transfer.findMany({
      where: { OR: [{ fromUserId: { in: ids } }, { toUserId: { in: ids } }], ...timeFilter },
      include: { fromUser: true, toUser: true },
      orderBy: { createdAt: "desc" },
      take: limit,
    }),
    db.paymentRequest.findMany({
      where: { OR: [{ requesterId: { in: ids } }, { payerId: { in: ids } }], ...timeFilter },
      include: { requester: true, payer: true },
      orderBy: { createdAt: "desc" },
      take: limit,
    }),
  ]);

  type Item =
    | { at: string; type: "transfer"; transfer: ReturnType<typeof publicTransfer> }
    | { at: string; type: "request"; request: ReturnType<typeof publicRequest> };

  const items: Item[] = [
    ...transfers.map((t) => ({ at: t.createdAt.toISOString(), type: "transfer" as const, transfer: publicTransfer(t) })),
    ...requests.map((r) => ({ at: r.createdAt.toISOString(), type: "request" as const, request: publicRequest(r) })),
  ]
    .sort((a, b) => (a.at < b.at ? 1 : -1))
    .slice(0, limit);

  const nextBefore = items.length === limit ? items[items.length - 1].at : null;
  return json({ items, nextBefore });
});
