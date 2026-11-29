import { afterEach, describe, expect, it, vi } from "vitest";
import { signSession, verifySession } from "@/lib/session";

afterEach(() => vi.useRealTimers());

describe("session tokens", () => {
  it("roundtrips", () => {
    const token = signSession({ userId: "u1", address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" });
    expect(verifySession(token)).toEqual({ userId: "u1", address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" });
  });

  it("rejects tampering", () => {
    const token = signSession({ userId: "u1", address: "0xabc0000000000000000000000000000000000000" });
    const [payload, sig] = token.split(".");
    const decoded = JSON.parse(Buffer.from(payload, "base64url").toString());
    decoded.userId = "u2";
    const forged = `${Buffer.from(JSON.stringify(decoded)).toString("base64url")}.${sig}`;
    expect(verifySession(forged)).toBeNull();
    expect(verifySession("garbage")).toBeNull();
  });

  it("rejects expired tokens", () => {
    const token = signSession({ userId: "u1", address: "0xabc0000000000000000000000000000000000000" });
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000); // +25h
    expect(verifySession(token)).toBeNull();
  });
});
