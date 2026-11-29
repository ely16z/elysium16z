import { z } from "zod";
import { db } from "@/lib/db";
import { rejectAgentBearer, requireHuman } from "@/lib/guards";
import { handler, json, readJson } from "@/lib/http";
import { randomToken, sha256Hex } from "@/lib/secrets";
import { parseUsdg } from "@/lib/usdg";

const Body = z.object({
  agentName: z
    .string()
    .regex(/^[a-z0-9_]{3,20}$/, "3-20 chars: a-z, 0-9, _")
    .optional(),
  perTxLimit: z.string(),
  dailyLimit: z.string(),
});

const TOKEN_TTL_MS = 15 * 60 * 1000;

export const POST = handler(async (req) => {
  rejectAgentBearer(req);
  const { user } = await requireHuman(req);
  const body = Body.parse(await readJson(req));
  const perTx = parseUsdg(body.perTxLimit);
  const daily = parseUsdg(body.dailyLimit);

  const token = randomToken(24);
  const expiresAt = new Date(Date.now() + TOKEN_TTL_MS);
  await db.pairingToken.create({
    data: {
      tokenHash: sha256Hex(token),
      humanId: user.id,
      agentName: body.agentName ?? null,
      perTxLimit: perTx,
      dailyLimit: daily,
      expiresAt,
    },
  });
  return json(
    {
      pairingToken: token,
      expiresAt: expiresAt.toISOString(),
      message: "Give this token to your AI agent. It expires in 15 minutes and works once.",
    },
    201,
  );
});
