import { handler, json } from "@/lib/http";
import { clearSessionCookieHeader } from "@/lib/session";

export const POST = handler(async () => {
  return json({ ok: true }, { status: 200, headers: { "set-cookie": clearSessionCookieHeader() } });
});
