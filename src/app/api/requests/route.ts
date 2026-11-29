import { z } from "zod";
import { db } from "@/lib/db";
import { rejectAgentBearer, requireHuman } from "@/lib/guards";
import { handler, json, readJson } from "@/lib/http";
import { createRequest } from "@/lib/requests";
import { publicRequest } from "@/lib/serialize";

const Body = z.object({ from: z.string(), amount: z.string(), memo: z.string().max(280).optional() });

export const POST = handler(async (req) => {
  rejectAgentBearer(req);
  const { user } = await requireHuman(req);
  const body = Body.parse(await readJson(req));
  const request = await createRequest({ requester: user, from: body.from, amount: body.amount, memo: body.memo });
  return json({ request: publicRequest(request) }, 201);
});

export const GET = handler(async (req) => {
  rejectAgentBearer(req);
  const { user } = await requireHuman(req);
  const box = new URL(req.url).searchParams.get("box") ?? "incoming";
  const where =
    box === "outgoing"
      ? { requesterId: user.id }
      : { payerId: user.id, ...(box === "incoming" ? { status: "PENDING" } : {}) };
  const requests = await db.paymentRequest.findMany({
    where,
    include: { requester: true, payer: true },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  return json({ requests: requests.map(publicRequest) });
});
