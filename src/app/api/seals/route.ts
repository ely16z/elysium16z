import { after } from "next/server";
import { isEnabled } from "@/lib/features";
import { readSession } from "@/lib/guards";
import { ApiError, handler, json } from "@/lib/http";
import { listSeals } from "@/lib/seals/query";

export const GET = handler(async (req) => {
  if (!isEnabled("seals")) throw new ApiError(404, "NOT_FOUND", "not found");
  const url = new URL(req.url);
  const tabParam = url.searchParams.get("tab") ?? "latest";
  const tab = tabParam === "rarest" || tabParam === "mine" ? tabParam : "latest";
  const session = readSession(req);
  // Catch seals up once this listing is sent. after() keeps a serverless
  // function alive until the catch-up finishes; a bare promise may be frozen.
  // Wrapped: after() throws outside a request scope (unit tests), and a
  // failed listing is worse than a delayed refresh.
  try {
    after(() =>
      import("@/lib/seals/refresh")
        .then((m) => m.refreshSeals())
        .catch((e) => console.error("[seals] refresh failed", e)),
    );
  } catch {
    /* no request scope — refresh runs the next listing */
  }
  const result = await listSeals({
    tab,
    cursor: url.searchParams.get("cursor"),
    limit: Number(url.searchParams.get("limit") ?? 24) || 24,
    viewerAddress: session?.address ?? null,
  });
  return json(result);
});
