// In-memory sliding-window rate limiter. Per-process (fine for one server;
// swap for Redis if Signet ever scales horizontally).
const windows = new Map<string, number[]>();

export function rateLimit(bucket: string, key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  const id = `${bucket}:${key}`;
  const hits = (windows.get(id) ?? []).filter((t) => now - t < windowMs);
  if (hits.length >= limit) {
    windows.set(id, hits);
    return false;
  }
  hits.push(now);
  windows.set(id, hits);
  return true;
}

export function clientIp(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for");
  return fwd ? fwd.split(",")[0].trim() : "local";
}
