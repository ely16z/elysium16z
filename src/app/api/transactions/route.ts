import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { requireAgentOrOwner } from "@/lib/guards";
import { ApiError, handler, json } from "@/lib/http";
import { publicTransfer } from "@/lib/serialize";

// Cursor-paginated transfer history for one agent. The agent reaches it with
// its Bearer key (existing skill contract); the flag-gated Autopilot tab
// reaches it with the owner's session cookie plus `?agentId=<id>` (see spec
// §5). The optional `kind` filter is what the tab uses to render the
// SWAP-only trade log — kept as a whitelisted set so an unknown value 400s
// instead of returning every row.
const ALLOWED_KINDS = new Set(["SEND", "FUND", "SWEEP", "GAS_FUND", "TOPUP", "SWAP"]);

export const GET = handler(async (req) => {
  const url = new URL(req.url);
  const { agent } = await requireAgentOrOwner(req, url.searchParams.get("agentId"));
  const limit = Math.min(Number(url.searchParams.get("limit") ?? 25) || 25, 50);
  const cursor = url.searchParams.get("cursor");
  const rawKinds = url.searchParams.getAll("kind");
  const kinds = rawKinds.flatMap((k) => k.split(",")).map((k) => k.trim()).filter(Boolean);
  for (const k of kinds) {
    if (!ALLOWED_KINDS.has(k)) throw new ApiError(400, "BAD_KIND", `unknown transfer kind: ${k}`);
  }
  const where: Prisma.TransferWhereInput = {
    OR: [{ fromUserId: agent.id }, { toUserId: agent.id }],
    ...(kinds.length > 0 ? { kind: kinds.length === 1 ? kinds[0] : { in: kinds } } : {}),
  };
  const rows = await db.transfer.findMany({
    where,
    include: { fromUser: true, toUser: true },
    orderBy: { createdAt: "desc" },
    take: limit + 1,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
  });
  let next: string | null = null;
  if (rows.length > limit) {
    rows.pop();
    next = rows[rows.length - 1].id; // cursor is the last returned row, not the lookahead
  }
  return json({ transactions: rows.map(publicTransfer), nextCursor: next });
});
