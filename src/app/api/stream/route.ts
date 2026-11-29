import { db } from "@/lib/db";
import { onEvent } from "@/lib/events";
import { readSession } from "@/lib/guards";
// Importing webhooks wires the event bus → webhook delivery on this runtime.
import "@/lib/webhooks";

export const dynamic = "force-dynamic";

// Server-Sent Events stream for the dashboard: the human sees their own
// events plus their agents'. Heartbeats every 25s keep proxies from closing us.
export async function GET(req: Request): Promise<Response> {
  const session = readSession(req);
  if (!session) return new Response("unauthenticated", { status: 401 });
  const agents = await db.user.findMany({ where: { parentUserId: session.userId }, select: { id: true } });
  const mine = new Set([session.userId, ...agents.map((a) => a.id)]);

  const encoder = new TextEncoder();
  let cleanup = () => {};
  const stream = new ReadableStream({
    start(controller) {
      const send = (line: string) => {
        try {
          controller.enqueue(encoder.encode(line));
        } catch {
          cleanup();
        }
      };
      send(`: connected\n\n`);
      const unsub = onEvent((e) => {
        if (!e.forUserIds.some((id) => mine.has(id))) return;
        send(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
      });
      const heartbeat = setInterval(() => send(`: ping ${Date.now()}\n\n`), 25_000);
      cleanup = () => {
        clearInterval(heartbeat);
        unsub();
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      };
      req.signal.addEventListener("abort", cleanup);
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
    },
  });
}
