import { z } from "zod";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { db } from "@/lib/db";
import { emitEvent } from "@/lib/events";
import { env } from "@/lib/env";
import { ApiError, handler, json, readJson } from "@/lib/http";
import { clientIp, rateLimit } from "@/lib/rateLimit";
import { aesEncrypt, newApiKey, randomToken, sha256Hex } from "@/lib/secrets";
import { publicUser } from "@/lib/serialize";

const Body = z.object({
  pairingToken: z.string().min(16),
  displayName: z
    .string()
    .regex(/^[a-z0-9_]{3,20}$/, "3-20 chars: a-z, 0-9, _")
    .optional(),
});

export const POST = handler(async (req) => {
  if (!rateLimit("register-agent", clientIp(req), 10, 60_000)) {
    throw new ApiError(429, "RATE_LIMITED", "too many requests");
  }
  const body = Body.parse(await readJson(req));

  // Atomic single-use claim of the pairing token.
  const claim = await db.pairingToken.updateMany({
    where: { tokenHash: sha256Hex(body.pairingToken), usedAt: null, expiresAt: { gt: new Date() } },
    data: { usedAt: new Date() },
  });
  if (claim.count !== 1) {
    throw new ApiError(401, "BAD_PAIRING_TOKEN", "pairing token is invalid, used, or expired — ask your human for a fresh one");
  }
  const token = await db.pairingToken.findUniqueOrThrow({ where: { tokenHash: sha256Hex(body.pairingToken) } });

  const username = body.displayName ?? token.agentName;
  if (!username) {
    throw new ApiError(400, "AGENT_NAME_REQUIRED", "provide displayName (the pairing token has no preset name)");
  }
  if (await db.user.findUnique({ where: { username } })) {
    throw new ApiError(409, "USERNAME_TAKEN", `@${username} is taken — pick another displayName`);
  }

  // Fresh hot wallet, key encrypted at rest; only agentSigner.ts ever decrypts.
  const privKey = generatePrivateKey();
  const address = privateKeyToAccount(privKey).address;
  const { key: apiKey, hash: apiKeyHash } = newApiKey();

  const agent = await db.user.create({
    data: {
      type: "AGENT",
      username,
      address,
      avatarSeed: randomToken(8),
      parentUserId: token.humanId,
      apiKeyHash,
      encPrivKey: aesEncrypt(privKey, env.agentKeyEncryptionKey),
      perTxLimit: token.perTxLimit,
      dailyLimit: token.dailyLimit,
    },
  });

  emitEvent({
    type: "agent.paired",
    forUserIds: [token.humanId, agent.id],
    data: { agentId: agent.id, username: agent.username, address },
  });

  return json(
    {
      user: publicUser(agent),
      apiKey,
      warning: "Save this API key now. It cannot be retrieved later.",
    },
    201,
  );
});
