import { beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";

process.env.DATABASE_URL = "file:./test.db";

const { db } = await import("@/lib/db");
const { resetDb } = await import("@/tests/helpers/reset");
const { signSession } = await import("@/lib/session");

const requestRoute = await import("@/app/api/friends/request/route");
const listRoute = await import("@/app/api/friends/route");
const acceptRoute = await import("@/app/api/friends/[id]/accept/route");
const declineRoute = await import("@/app/api/friends/[id]/decline/route");

let aliceCookie = "";
let bobCookie = "";

function post(url: string, body: unknown, cookie: string): Request {
  return new Request(`http://t${url}`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify(body),
  });
}

beforeAll(async () => {
  execSync("npx prisma db push --skip-generate --accept-data-loss", { env: { ...process.env }, stdio: "pipe" });
  await resetDb(db);
  const alice = await db.user.create({
    data: { type: "HUMAN", username: "alice", address: "0x1000000000000000000000000000000000000001", avatarSeed: "a" },
  });
  const bob = await db.user.create({
    data: { type: "HUMAN", username: "bob", address: "0x1000000000000000000000000000000000000002", avatarSeed: "b" },
  });
  await db.user.create({
    data: {
      type: "AGENT",
      username: "abot",
      address: "0x1000000000000000000000000000000000000003",
      avatarSeed: "c",
      parentUserId: alice.id,
      apiKeyHash: "hash_abot",
    },
  });
  aliceCookie = `sig_session=${signSession({ userId: alice.id, address: alice.address })}`;
  bobCookie = `sig_session=${signSession({ userId: bob.id, address: bob.address })}`;
});

describe("friends", () => {
  let friendshipId = "";

  it("request → incoming for addressee → accept → both see friend", async () => {
    const res = await requestRoute.POST(post("/api/friends/request", { username: "bob" }, aliceCookie), {} as never);
    expect(res.status).toBe(201);

    const bobList = await listRoute.GET(new Request("http://t/api/friends", { headers: { cookie: bobCookie } }), {} as never);
    const bobBody = (await bobList.json()) as { incoming: { id: string; user: { username: string } }[] };
    expect(bobBody.incoming).toHaveLength(1);
    expect(bobBody.incoming[0].user.username).toBe("alice");
    friendshipId = bobBody.incoming[0].id;

    const acc = await acceptRoute.POST(
      new Request(`http://t/api/friends/${friendshipId}/accept`, { method: "POST", headers: { cookie: bobCookie } }),
      { params: Promise.resolve({ id: friendshipId }) },
    );
    expect(acc.status).toBe(200);

    for (const cookie of [aliceCookie, bobCookie]) {
      const list = await listRoute.GET(new Request("http://t/api/friends", { headers: { cookie } }), {} as never);
      const body = (await list.json()) as { friends: { user: { username: string } }[] };
      expect(body.friends).toHaveLength(1);
    }
  });

  it("duplicate request is 409", async () => {
    const res = await requestRoute.POST(post("/api/friends/request", { username: "bob" }, aliceCookie), {} as never);
    expect(res.status).toBe(409);
  });

  it("only the addressee can accept/decline", async () => {
    await db.friendship.deleteMany();
    const res = await requestRoute.POST(post("/api/friends/request", { username: "bob" }, aliceCookie), {} as never);
    const { friendship } = (await res.json()) as { friendship: { id: string } };
    const wrong = await declineRoute.POST(
      new Request(`http://t/api/friends/${friendship.id}/decline`, { method: "POST", headers: { cookie: aliceCookie } }),
      { params: Promise.resolve({ id: friendship.id }) },
    );
    expect(wrong.status).toBe(404);
    const right = await declineRoute.POST(
      new Request(`http://t/api/friends/${friendship.id}/decline`, { method: "POST", headers: { cookie: bobCookie } }),
      { params: Promise.resolve({ id: friendship.id }) },
    );
    expect(right.status).toBe(200);
  });

  it("a reverse request auto-accepts the pending one", async () => {
    await db.friendship.deleteMany();
    await requestRoute.POST(post("/api/friends/request", { username: "bob" }, aliceCookie), {} as never);
    const res = await requestRoute.POST(post("/api/friends/request", { username: "alice" }, bobCookie), {} as never);
    expect(res.status).toBe(201);
    const { friendship } = (await res.json()) as { friendship: { status: string } };
    expect(friendship.status).toBe("ACCEPTED");
  });

  it("agents are blocked from friend routes", async () => {
    const res = await requestRoute.POST(
      new Request("http://t/api/friends/request", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer sig_deadbeef" },
        body: JSON.stringify({ username: "bob" }),
      }),
      {} as never,
    );
    expect(res.status).toBe(403);
    expect(((await res.json()) as { code: string }).code).toBe("HUMAN_ONLY");
  });

  it("cannot befriend an agent", async () => {
    const res = await requestRoute.POST(post("/api/friends/request", { username: "abot" }, bobCookie), {} as never);
    expect(res.status).toBe(400);
  });
});
