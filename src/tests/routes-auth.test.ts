import { beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { privateKeyToAccount } from "viem/accounts";

process.env.DATABASE_URL = "file:./test.db";

const { db } = await import("@/lib/db");
const { resetDb } = await import("@/tests/helpers/reset");
const nonceRoute = await import("@/app/api/auth/nonce/route");
const verifyRoute = await import("@/app/api/auth/verify/route");
const meRoute = await import("@/app/api/me/route");
const statusRoute = await import("@/app/api/auth/status/route");

const account = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
const other = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");

function post(url: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`http://test.local${url}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

async function login(acct: typeof account, username: string) {
  const nres = await nonceRoute.POST(post("/api/auth/nonce", { address: acct.address }), {} as never);
  const { message } = (await nres.json()) as { message: string };
  const signature = await acct.signMessage({ message });
  return verifyRoute.POST(
    post("/api/auth/verify", { address: acct.address, message, signature, username }),
    {} as never,
  );
}

beforeAll(async () => {
  execSync("npx prisma db push --skip-generate --accept-data-loss", { env: { ...process.env }, stdio: "pipe" });
  await resetDb(db);
});

describe("auth flow", () => {
  it("nonce → sign → verify sets a session cookie usable on /api/me", async () => {
    const res = await login(account, "nova");
    expect(res.status).toBe(200);
    const setCookie = res.headers.get("set-cookie");
    expect(setCookie).toContain("sig_session=");
    const { user } = (await res.json()) as { user: { username: string; address: string } };
    expect(user.username).toBe("nova");
    expect(user.address).toBe(account.address);

    const cookie = setCookie!.split(";")[0];
    const meRes = await meRoute.GET(
      new Request("http://test.local/api/me", { headers: { cookie } }),
      {} as never,
    );
    expect(meRes.status).toBe(200);
    const me = (await meRes.json()) as { user: { username: string } };
    expect(me.user.username).toBe("nova");
  });

  it("existing user logs back in without a username", async () => {
    const nres = await nonceRoute.POST(post("/api/auth/nonce", { address: account.address }), {} as never);
    const { message } = (await nres.json()) as { message: string };
    const signature = await account.signMessage({ message });
    const res = await verifyRoute.POST(
      post("/api/auth/verify", { address: account.address, message, signature }),
      {} as never,
    );
    expect(res.status).toBe(200);
    expect(((await res.json()) as { user: { username: string } }).user.username).toBe("nova");
  });

  it("duplicate username is 409 USERNAME_TAKEN", async () => {
    const res = await login(other, "nova");
    expect(res.status).toBe(409);
    expect(((await res.json()) as { code: string }).code).toBe("USERNAME_TAKEN");
  });

  it("a bad signature is 401", async () => {
    const nres = await nonceRoute.POST(post("/api/auth/nonce", { address: other.address }), {} as never);
    const { message } = (await nres.json()) as { message: string };
    const signature = await account.signMessage({ message }); // signed by the WRONG key
    const res = await verifyRoute.POST(
      post("/api/auth/verify", { address: other.address, message, signature, username: "mallory" }),
      {} as never,
    );
    expect(res.status).toBe(401);
  });

  it("unauthenticated /api/me is 401", async () => {
    const res = await meRoute.GET(new Request("http://test.local/api/me"), {} as never);
    expect(res.status).toBe(401);
  });
});

// ── Regressions for "claiming a username costs a signature per attempt" ──────
// A first-time user must be able to learn (a) that they need a username and
// (b) whether a name is free, WITHOUT spending a wallet signature; and losing
// a race for a name must not burn the signature they already gave.

function get(url: string): Request {
  return new Request(`http://test.local${url}`);
}

describe("auth status pre-check (no signature required)", () => {
  it("reports an unregistered address as unknown", async () => {
    const res = await statusRoute.GET(get(`/api/auth/status?address=${other.address}`), {} as never);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ known: false });
  });

  it("reports a registered address with its username", async () => {
    const res = await statusRoute.GET(get(`/api/auth/status?address=${account.address}`), {} as never);
    expect(await res.json()).toMatchObject({ known: true, username: "nova" });
  });

  it("answers username availability", async () => {
    const taken = await statusRoute.GET(get("/api/auth/status?username=nova"), {} as never);
    expect(await taken.json()).toMatchObject({ usernameAvailable: false });
    const free = await statusRoute.GET(get("/api/auth/status?username=nebula_9"), {} as never);
    expect(await free.json()).toMatchObject({ usernameAvailable: true });
  });

  it("rejects a malformed address without touching the database", async () => {
    const res = await statusRoute.GET(get("/api/auth/status?address=not-an-address"), {} as never);
    expect(res.status).toBe(400);
  });
});

describe("a lost username race does not burn the signature", () => {
  it("lets the same signed message retry with a different username", async () => {
    const nres = await nonceRoute.POST(post("/api/auth/nonce", { address: other.address }), {} as never);
    const { message } = (await nres.json()) as { message: string };
    const signature = await other.signMessage({ message });

    // First attempt loses the race for @nova.
    const taken = await verifyRoute.POST(
      post("/api/auth/verify", { address: other.address, message, signature, username: "nova" }),
      {} as never,
    );
    expect(taken.status).toBe(409);

    // Same message, same signature, new name — no second wallet prompt needed.
    const retry = await verifyRoute.POST(
      post("/api/auth/verify", { address: other.address, message, signature, username: "second_try" }),
      {} as never,
    );
    expect(retry.status).toBe(200);
    expect(retry.headers.get("set-cookie")).toContain("sig_session=");
    expect(((await retry.json()) as { user: { username: string } }).user.username).toBe("second_try");

    // ...and the nonce is spent once the claim actually succeeds.
    const replay = await verifyRoute.POST(
      post("/api/auth/verify", { address: other.address, message, signature, username: "third_try" }),
      {} as never,
    );
    expect(replay.status).toBe(401);
  });
});
