import { db } from "@/lib/db";
import { requireAgent } from "@/lib/guards";
import { handler, json } from "@/lib/http";
import { newApiKey } from "@/lib/secrets";

// Agent-initiated key rotation. The old key dies the moment this returns.
export const POST = handler(async (req) => {
  const { agent } = await requireAgent(req);
  const { key, hash } = newApiKey();
  await db.user.update({ where: { id: agent.id }, data: { apiKeyHash: hash } });
  return json({
    apiKey: key,
    warning: "Save this API key now. The previous key is already invalid.",
  });
});
