import { z } from "zod";
import { requireAgent } from "@/lib/guards";
import { handler, json, readJson } from "@/lib/http";
import { createRequest } from "@/lib/requests";
import { publicRequest } from "@/lib/serialize";

const Body = z.object({ from: z.string(), amount: z.string(), memo: z.string().max(280).optional() });

// Agent requests payment from another user (AgentPay parity endpoint).
export const POST = handler(async (req) => {
  const { agent } = await requireAgent(req);
  const body = Body.parse(await readJson(req));
  const request = await createRequest({ requester: agent, from: body.from, amount: body.amount, memo: body.memo });
  return json({ request: publicRequest(request) }, 201);
});
