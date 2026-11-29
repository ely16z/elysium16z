// Record the live Autopilot pages — the tab on the agent detail page with
// its holdings table, the dry-run panel previewing a quote, and the public
// SWAP seal page a completed trade unfurls into — plus the OG cards a shared
// SWAP-seal link renders, and stitch them into a looping GIF and/or an MP4
// with ffmpeg. Spec §11: the artefact is a recording of the real page, so
// the two can never drift apart. Run against a server with the flag on:
//   npm run autopilot:demo -- http://localhost:3141 <agentId> out/autopilot-demo.gif out/autopilot-demo.mp4
// Page frames need Chrome (CHROME_BIN, or a usual install path); without it
// the demo is the OG SWAP cards alone.
//
// Auth is scripted, not popup-driven: the recorder mints a session cookie
// with `signSession(...)` for the agent's owner and installs it via CDP.
// That means the same `SESSION_SECRET` env the running server sees has to be
// visible to this script — trivially true for `npm run dev` (both share the
// dev default), and for any deployment the operator invokes with the real
// secret in-process. Nothing about this bypass ever runs on Vercel: this is
// a scripts/-only helper for capturing the demo.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { db } from "../src/lib/db";
import { signSession } from "../src/lib/session";

const [, , base = "http://localhost:3141", agentIdArg, ...outs] = process.argv;
if (outs.length === 0) outs.push("out/autopilot-demo.gif");
if (!agentIdArg) {
  console.error("✕ usage: autopilot-demo <baseUrl> <agentId> <out.gif> [out.mp4]");
  process.exit(1);
}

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

type Scene = {
  url: string;
  ready: string;
  /** Optional interaction to run once the page reports ready. */
  interact?: string;
  seconds: number;
};

async function record(page: Cdp, scene: Scene, reel: Reel): Promise<void> {
  const loaded = page.once("Page.loadEventFired");
  await page.send("Page.navigate", { url: scene.url });
  await loaded;
  const until = Date.now() + 30_000;
  while (!(await page.evaluate<boolean>(scene.ready))) {
    if (Date.now() > until) throw new Error(`${scene.url} never became ready (${scene.ready})`);
    await sleep(100);
  }
  if (scene.interact) {
    // Run the interaction script once; a return value of `true` means the
    // page has moved into its post-interaction state and the recorder can
    // start capturing. Failures fall through to the plain hold so a broken
    // interaction still produces a frame, not an empty reel.
    try {
      await page.evaluate<boolean>(scene.interact);
    } catch (e) {
      console.warn(`  interaction failed (${(e as Error).message}); recording the initial state instead`);
    }
    await sleep(400); // let React commit the response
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

/**
 * Install a session cookie for `ownerAddress` on the browser side, so the
 * next navigation to /agents/<id> renders as the signed-in owner. Uses the
 * same HMAC path the server uses to verify — Signet has no other session
 * shape (see src/lib/session.ts).
 */
async function preAuth(page: Cdp, baseUrl: string, ownerId: string, ownerAddress: string): Promise<void> {
  const token = signSession({ userId: ownerId, address: ownerAddress });
  const url = new URL(baseUrl);
  await page.send("Network.enable");
  await page.send("Network.setCookie", {
    name: "sig_session",
    value: token,
    domain: url.hostname, // no leading dot — localhost + prod both work
    path: "/",
    httpOnly: true,
    secure: url.protocol === "https:",
    sameSite: "Lax",
  });
}

type SwapSeal = { txHash: string };

/** The most recent SWAP seal on the public gallery, if any. */
async function findSwapSeal(baseUrl: string): Promise<SwapSeal | null> {
  const res = await fetch(`${baseUrl}/api/seals?tab=latest&limit=50`);
  if (!res.ok) return null;
  const { seals } = (await res.json()) as { seals: { kind: string; txHash: string }[] };
  const swap = seals.find((s) => s.kind === "SWAP");
  return swap ? { txHash: swap.txHash } : null;
}

async function recordSite(
  chrome: string,
  baseUrl: string,
  agentId: string,
  ownerId: string,
  ownerAddress: string,
  swap: SwapSeal | null,
  reel: Reel,
): Promise<void> {
  const profile = mkdtempSync(path.join(os.tmpdir(), "signet-autopilot-demo-"));
  const { proc, page } = await launchChrome(chrome, profile);
  try {
    await page.send("Page.enable");
    await page.send("Emulation.setDeviceMetricsOverride", { ...VIEW, deviceScaleFactor: 1, mobile: false });
    await preAuth(page, baseUrl, ownerId, ownerAddress);

    // 1) Autopilot tab — plain landing on the agent page, tab pre-selected.
    // 2) Dry-run — same URL, then the interaction script types a small buy
    //    into the first ticker on the whitelist and clicks Preview. Kept
    //    forgiving: if the whitelist is empty (spec §12 default) or the
    //    button label changes, the recorder still catches the empty-state
    //    holdings table.
    // 3) SWAP seal — the public seal page for the most recent SWAP seal, if
    //    one has been minted. When none exist (fresh deploys), the recorder
    //    skips this scene and falls through to the OG-card frames alone.
    const dryRunScript = `
      (function(){
        const q = (sel) => document.querySelector(sel);
        const form = q('form[data-autopilot-dryrun], [data-testid="autopilot-dryrun"]') ||
                     document.querySelector('form');
        if (!form) return false;
        // Fill the first ticker + a modest amount. The tab renders labels
        // per ticker, so the "amount" input is whatever number-shaped input
        // sits inside the dry-run panel.
        const amount = form.querySelector('input[inputmode="decimal"], input[type="number"], input[name*="amount" i]');
        if (amount) {
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
          setter.call(amount, "1");
          amount.dispatchEvent(new Event("input", { bubbles: true }));
          amount.dispatchEvent(new Event("change", { bubbles: true }));
        }
        const btn = Array.from(form.querySelectorAll("button")).find(
          (b) => /preview|dry\\s*run|quote/i.test(b.textContent || ""),
        );
        if (btn) btn.click();
        return true;
      })()
    `.trim();

    const scenes: Scene[] = [
      {
        url: `${baseUrl}/agents/${agentId}`,
        ready: `document.body.innerText.includes("Autopilot") || document.body.innerText.includes("Holdings")`,
        seconds: 3,
      },
      {
        url: `${baseUrl}/agents/${agentId}`,
        ready: `document.body.innerText.includes("Autopilot") || document.body.innerText.includes("Holdings")`,
        interact: dryRunScript,
        seconds: 3,
      },
    ];
    if (swap) {
      scenes.push({
        url: `${baseUrl}/seal/${swap.txHash}`,
        ready: `document.body.innerText.includes("Check it yourself") || document.body.innerText.includes("SWAP")`,
        seconds: 3,
      });
    }
    for (const scene of scenes) {
      console.log(`  recording ${scene.url} (${scene.seconds}s)${scene.interact ? " + interact" : ""}`);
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
  console.log("✦ signet autopilot demo");

  // Confirm the flag is on before spending a Chrome — /api/agent/holdings
  // 404s when NEXT_PUBLIC_FEATURES doesn't list "autopilot", and there is
  // no useful shape to record if that's the case.
  const flagCheck = await fetch(`${base}/api/agent/holdings?agentId=${agentIdArg}`);
  if (flagCheck.status === 404) {
    throw new Error(`${base} is not flagged for autopilot (NEXT_PUBLIC_FEATURES=autopilot?)`);
  }

  const agent = await db.user.findUnique({ where: { id: agentIdArg }, include: { parent: true } });
  if (!agent || agent.type !== "AGENT" || !agent.parent) {
    throw new Error(`agent ${agentIdArg} not found (or has no owner) in the database`);
  }
  const owner = agent.parent;

  const swap = await findSwapSeal(base);
  if (!swap) console.warn("  no SWAP seal on the public gallery yet — the seal scene is skipped");

  const reel = new Reel(path.join(path.dirname(outs[0]), "frames"));
  const chrome = CHROME_CANDIDATES.find((c) => existsSync(c));
  if (chrome) await recordSite(chrome, base, agent.id, owner.id, owner.address, swap, reel);
  else console.warn("  no Chrome found (set CHROME_BIN) — recording the SWAP OG cards only");

  // What a shared SWAP seal unfurls into. Held longer without Chrome, so the
  // artefact still has a shape.
  if (swap) {
    const png = await fetch(`${base}/api/seal/${swap.txHash}/image`);
    if (png.ok) reel.hold(Buffer.from(await png.arrayBuffer()), chrome ? 1.5 : 3);
  }

  if (reel.count === 0) {
    throw new Error("nothing to record — no Chrome, no SWAP seal, no scenes captured");
  }
  for (const out of outs) {
    stitch(reel, out);
    console.log(`✓ wrote ${out} (${reel.count} frames, ${(reel.count / FPS).toFixed(1)}s)`);
  }
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error("✕", (e as Error).message);
    process.exit(1);
  });
