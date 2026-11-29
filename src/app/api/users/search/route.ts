import { isAddress, getAddress } from "viem";
import { db } from "@/lib/db";
import { requireHuman, rejectAgentBearer } from "@/lib/guards";
import { handler, json } from "@/lib/http";
import { publicUser } from "@/lib/serialize";

export const GET = handler(async (req) => {
  rejectAgentBearer(req);
  await requireHuman(req);
  const url = new URL(req.url);
  const q = (url.searchParams.get("q") ?? "").trim().replace(/^@/, "").toLowerCase();
  if (!q) return json({ users: [] });

  const users = isAddress(q)
    ? await db.user.findMany({ where: { address: getAddress(q) }, take: 1 })
    : await db.user.findMany({
        where: { username: { startsWith: q } },
        orderBy: { username: "asc" },
        take: 10,
      });
  return json({ users: users.filter((u) => !u.revokedAt).map(publicUser) });
});
