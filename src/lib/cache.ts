// In-process SWR cache: fresh-TTL, stale-window, single-flight,
// last-known-good. Ported from WARDIAL.
type Entry<T> = { value: T; at: number; stale: boolean };

const store = new Map<string, Entry<unknown>>();
const inflight = new Map<string, Promise<unknown>>();

export async function swr<T>(
  key: string,
  freshMs: number,
  staleMs: number,
  fetcher: () => Promise<T>,
): Promise<{ value: T; stale: boolean; at: number } | null> {
  const now = Date.now();
  const hit = store.get(key) as Entry<T> | undefined;
  if (hit && now - hit.at < freshMs) return { value: hit.value, stale: false, at: hit.at };

  const refresh = async (): Promise<T> => {
    const v = await fetcher();
    store.set(key, { value: v, at: Date.now(), stale: false });
    return v;
  };

  if (!inflight.has(key)) {
    inflight.set(
      key,
      refresh().finally(() => inflight.delete(key)),
    );
  }

  try {
    const v = (await inflight.get(key)) as T;
    return { value: v, stale: false, at: Date.now() };
  } catch {
    if (hit && now - hit.at < staleMs) return { value: hit.value, stale: true, at: hit.at };
    return null;
  }
}

export async function fetchJson(
  url: string,
  timeoutMs = 6000,
  headers: Record<string, string> = {},
): Promise<unknown> {
  const res = await fetch(url, {
    headers: { accept: "application/json", ...headers },
    signal: AbortSignal.timeout(timeoutMs),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`upstream ${res.status}`);
  return res.json();
}
