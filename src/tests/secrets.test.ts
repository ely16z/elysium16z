import { describe, expect, it } from "vitest";
import { createHmac, randomBytes } from "node:crypto";
import { aesDecrypt, aesEncrypt, hashApiKey, hmacSign, newApiKey, randomToken } from "@/lib/secrets";

const KEY = randomBytes(32).toString("hex");

describe("aes vault", () => {
  it("roundtrips", () => {
    const blob = aesEncrypt("0xdeadbeef-private-key", KEY);
    expect(blob.startsWith("v1:")).toBe(true);
    expect(aesDecrypt(blob, KEY)).toBe("0xdeadbeef-private-key");
  });

  it("fresh IV per encryption", () => {
    expect(aesEncrypt("same", KEY)).not.toBe(aesEncrypt("same", KEY));
  });

  it("tamper detection", () => {
    const blob = aesEncrypt("secret", KEY);
    const parts = blob.split(":");
    const ct = Buffer.from(parts[3], "base64");
    ct[0] ^= 0xff;
    parts[3] = ct.toString("base64");
    expect(() => aesDecrypt(parts.join(":"), KEY)).toThrow();
  });

  it("wrong key rejects", () => {
    const blob = aesEncrypt("secret", KEY);
    expect(() => aesDecrypt(blob, randomBytes(32).toString("hex"))).toThrow();
  });
});

describe("api keys", () => {
  it("shape and hash agreement", () => {
    const { key, hash } = newApiKey();
    expect(key).toMatch(/^sig_[0-9a-f]{40}$/);
    expect(hashApiKey(key)).toBe(hash);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("keys are unique", () => {
    expect(newApiKey().key).not.toBe(newApiKey().key);
  });
});

describe("hmac + tokens", () => {
  it("matches a hand-computed vector", () => {
    const expected = createHmac("sha256", "whsec").update("1700000000.{\"a\":1}").digest("hex");
    expect(hmacSign("whsec", "1700000000", '{"a":1}')).toBe(expected);
  });

  it("randomToken length", () => {
    expect(randomToken()).toMatch(/^[0-9a-f]{48}$/); // default 24 bytes
    expect(randomToken(32)).toMatch(/^[0-9a-f]{64}$/);
  });
});
