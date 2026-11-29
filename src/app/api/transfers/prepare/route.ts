import { z } from "zod";
import { rejectAgentBearer, requireHuman } from "@/lib/guards";
import { ApiError, handler, json, readJson } from "@/lib/http";
import { resolveRecipient } from "@/lib/recipients";
import { parseUsdg } from "@/lib/usdg";

const Body = z.object({ to: z.string(), amount: z.string(), memo: z.string().max(280).optional() });

// Resolve + validate a human send before the wallet is asked to sign.
export const POST = handler(async (req) => {
  rejectAgentBearer(req);
  const { user } = await requireHuman(req);
  const body = Body.parse(await readJson(req));
  const amountMicro = parseUsdg(body.amount);
  if (amountMicro <= 0n) throw new ApiError(400, "INVALID_AMOUNT", "amount must be positive");
  const { toAddress, toUser } = await resolveRecipient(body.to);
  if (toAddress.toLowerCase() === user.address.toLowerCase()) {
    throw new ApiError(400, "SELF_SEND", "you cannot send to yourself");
  }
  return json({
    toAddress,
    toUser: toUser ? { id: toUser.id, username: toUser.username, avatarSeed: toUser.avatarSeed, type: toUser.type } : null,
    amountMicro: amountMicro.toString(),
  });
});
