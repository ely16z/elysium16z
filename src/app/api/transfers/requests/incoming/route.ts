import { db } from "@/lib/db";
import { requireAgent } from "@/lib/guards";
import { handler, json } from "@/lib/http";
import { publicRequest } from "@/lib/serialize";

// Payment requests waiting for THIS agent to pay.
export const GET = handler(async (req) => {
  const { agent } = await requireAgent(req);
  const requests = await db.paymentRequest.findMany({
    where: { payerId: agent.id, status: "PENDING" },
    include: { requester: true, payer: true },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  return json({ requests: requests.map(publicRequest) });
});
