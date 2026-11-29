import { isEnabled } from "@/lib/features";
import { ApiError, handler, json } from "@/lib/http";
import { HASH_RE, getSealsByHash } from "@/lib/seals/query";

type Ctx = { params: Promise<{ hash: string }> };

export const GET = handler<Ctx>(async (_req, ctx) => {
  if (!isEnabled("seals")) throw new ApiError(404, "NOT_FOUND", "not found");
  const { hash } = await ctx.params;
  if (!HASH_RE.test(hash)) throw new ApiError(404, "NOT_FOUND", "not a transaction hash");
  const found = await getSealsByHash(hash);
  if (!found) throw new ApiError(404, "NOT_FOUND", "no seal for this transaction");
  return json(found);
});
