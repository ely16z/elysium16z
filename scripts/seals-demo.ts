// Record the live seals pages — the gallery, showcase mode cycling through the
// rarest seals, one seal's public page — plus the OG cards a shared link
// unfurls into, and stitch them into a looping GIF and/or an MP4 with ffmpeg.
// Spec §11: the artefact is a recording of the real page, so the two can never
// drift apart. Run against a server with the flag on:
//   npm run seals:demo -- http://localhost:3141 out/seals-demo.gif out/seals-demo.mp4
// Page frames need Chrome (CHROME_BIN, or a usual install path); without it the
// demo is the OG cards alone.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { SHOWCASE_INTERVAL_MS } from "../src/lib/seals/display";

const [, , base = "http://localhost:3141", ...outs] = process.argv;
if (outs.length === 0) outs.push("out/seals-demo.gif");

const FPS = 4;
// Same size as the OG card, so page frames and card frames stitch as one stream.
const VIEW = { width: 1200, height: 630 };

const CHROME_CANDIDATES = [
  process.env.CHROME_BIN,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter((c): c is string => !!c);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Sequentially numbered PNG frames in one directory, ready for ffmpeg. */
class Reel {
  count = 0;
  constructor(readonly dir: string) {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
  }
  add(png: Buffer): void {
    writeFileSync(path.join(this.dir, `frame-${String(this.count++).padStart(3, "0")}.png`), png);
  }
  hold(png: Buffer, seconds: number): void {
    for (let i = 0; i < Math.round(seconds * FPS); i++) this.add(png);
  }
}

/** The handful of DevTools-protocol calls this needs, over Node's built-in WebSocket. */
class Cdp {
  private seq = 0;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private waiting = new Map<string, Array<() => void>>();

  private constructor(private ws: WebSocket) {
    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data)) as { id?: number; method?: string; result?: unknown; error?: { message: string } };
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) p?.reject(new Error(`${msg.error.message}`));
        else p?.resolve(msg.result);
      } else if (msg.method) {
        const fns = this.waiting.get(msg.method) ?? [];
        this.waiting.delete(msg.method);
        for (const fn of fns) fn();
      }
    };
  }

  static connect(url: string): Promise<Cdp> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.onopen = () => resolve(new Cdp(ws));
      ws.onerror = () => reject(new Error(`could not connect to ${url}`));
    });
  }

  send<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = ++this.seq;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise<T>((resolve, reject) => this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject }));
  }

  /** Resolves the next time Chrome emits `event`. */
  once(event: string): Promise<void> {
    return new Promise((resolve) => this.waiting.set(event, [...(this.waiting.get(event) ?? []), resolve]));
  }

  async evaluate<T>(expression: string): Promise<T> {
    const { result } = await this.send<{ result: { value: T } }>("Runtime.evaluate", { expression, returnByValue: true });
    return result.value;
  }

  close(): void {
    this.ws.close();
  }
}

async function launchChrome(bin: string, profile: string): Promise<{ proc: ChildProcess; page: Cdp }> {
  const port = 9300 + Math.floor(Math.random() * 500);
  const proc = spawn(
    bin,
    [
      "--headless=new",
      "--disable-gpu",
      "--hide-scrollbars",
      "--no-first-run",
      "--no-default-browser-check",
      `--user-data-dir=${profile}`,
      `--window-size=${VIEW.width},${VIEW.height}`,
      `--remote-debugging-port=${port}`,
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  // The debugging port opens a moment after launch; wait for the blank page target.
  for (let i = 0; i < 100; i++) {
    await sleep(200);
    try {
      const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[];
      const page = targets.find((t) => t.type === "page");
      if (page) return { proc, page: await Cdp.connect(page.webSocketDebuggerUrl) };
    } catch {
      // not listening yet
    }
  }
  proc.kill();
  throw new Error(`chrome did not open its debugging port (${bin})`);
}

/** SIGTERM, then SIGKILL if Chrome has not exited within a few seconds. */
function stop(proc: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    if (proc.exitCode !== null) return resolve();
    const hard = setTimeout(() => proc.kill("SIGKILL"), 3000);
    proc.once("exit", () => {
      clearTimeout(hard);
      resolve();
    });
    proc.kill();
  });
}

type Scene = { url: string; ready: string; seconds: number };

async function record(page: Cdp, scene: Scene, reel: Reel): Promise<void> {
  const loaded = page.once("Page.loadEventFired");
  await page.send("Page.navigate", { url: scene.url });
  await loaded;
  const until = Date.now() + 30_000;
  while (!(await page.evaluate<boolean>(scene.ready))) {
    if (Date.now() > until) throw new Error(`${scene.url} never became ready (${scene.ready})`);
    await sleep(100);
  }
  for (let i = 0; i < Math.round(scene.seconds * FPS); i++) {
    const started = Date.now();
    // The dev server's floating indicator is not part of the product.
    await page.evaluate(`document.querySelectorAll("nextjs-portal").forEach((e) => e.remove()), true`);
    const { data } = await page.send<{ data: string }>("Page.captureScreenshot", { format: "png" });
    reel.add(Buffer.from(data, "base64"));
    await sleep(Math.max(0, 1000 / FPS - (Date.now() - started)));
  }
}

async function recordSite(chrome: string, rarestHash: string, sealCount: number, reel: Reel): Promise<void> {
  const profile = mkdtempSync(path.join(os.tmpdir(), "signet-seals-demo-"));
  const { proc, page } = await launchChrome(chrome, profile);
  try {
    await page.send("Page.enable");
    await page.send("Emulation.setDeviceMetricsOverride", { ...VIEW, deviceScaleFactor: 1, mobile: false });
    const scenes: Scene[] = [
      { url: `${base}/seals`, ready: `document.querySelectorAll('a[href^="/seal/"]').length > 0`, seconds: 2.5 },
      {
        url: `${base}/seals?showcase=1`,
        ready: `(document.querySelector('[role="dialog"]')?.innerText ?? "").includes("USDC")`,
        // one full turn through the first three rarest seals, then back to #1
        seconds: (Math.min(sealCount, 3) * SHOWCASE_INTERVAL_MS) / 1000 + 0.5,
      },
      { url: `${base}/seal/${rarestHash}`, ready: `document.body.innerText.includes("Check it yourself")`, seconds: 3 },
    ];
    for (const scene of scenes) {
      console.log(`  recording ${scene.url} (${scene.seconds}s)`);
      await record(page, scene, reel);
    }
  } finally {
    page.close();
    await stop(proc);
    try {
      rmSync(profile, { recursive: true, force: true });
    } catch {
      // Chrome sometimes leaves a lock behind — a stray temp profile is harmless.
    }
  }
}

function stitch(reel: Reel, out: string): void {
  mkdirSync(path.dirname(out), { recursive: true });
  // Screenshots are RGB and the OG cards RGBA; without -reinit_filter 0 ffmpeg rebuilds
  // the filtergraph at the switch and palettegen drops every frame it had buffered.
  const input = ["-y", "-reinit_filter", "0", "-framerate", String(FPS), "-i", path.join(reel.dir, "frame-%03d.png")];
  const args = out.endsWith(".mp4")
    ? [...input, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "20", "-movflags", "+faststart", out]
    : [
        ...input,
        "-vf",
        "scale=720:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle",
        "-loop",
        "0",
        out,
      ];
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", ...args], { stdio: "inherit" });
}

async function main() {
  console.log("✦ signet seals demo");
  const res = await fetch(`${base}/api/seals?tab=rarest&limit=8`);
  if (!res.ok) throw new Error(`${base}/api/seals → ${res.status} (is NEXT_PUBLIC_FEATURES=seals set?)`);
  const { seals } = (await res.json()) as { seals: { txHash: string }[] };
  if (seals.length === 0) throw new Error("no seals to record — run the backfill or make a payment first");

  const reel = new Reel(path.join(path.dirname(outs[0]), "frames"));
  const chrome = CHROME_CANDIDATES.find((c) => existsSync(c));
  if (chrome) await recordSite(chrome, seals[0].txHash, seals.length, reel);
  else console.warn("  no Chrome found (set CHROME_BIN) — recording the OG cards only");

  // What a shared seal unfurls into.
  for (const s of seals.slice(0, 3)) {
    const png = await fetch(`${base}/api/seal/${s.txHash}/image`);
    if (png.ok) reel.hold(Buffer.from(await png.arrayBuffer()), chrome ? 1.5 : 2);
  }

  for (const out of outs) {
    stitch(reel, out);
    console.log(`✓ wrote ${out} (${reel.count} frames, ${(reel.count / FPS).toFixed(1)}s)`);
  }
}

main().catch((e) => {
  console.error("✕", (e as Error).message);
  process.exit(1);
});
