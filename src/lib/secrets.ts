// Secret-handling primitives: AES-256-GCM vault for agent hot-wallet keys at
// rest, hashed API keys, webhook HMAC signatures, random tokens.
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import { env } from "./env";

const IV_BYTES = 12;

function keyBuf(keyHex: string): Buffer {
  const buf = Buffer.from(keyHex, "hex");
  if (buf.length !== 32) throw new Error("encryption key must be 32 bytes of hex");
  return buf;
}

/** Encrypt to "v1:<ivB64>:<tagB64>:<ctB64>". */
export function aesEncrypt(plain: string, keyHex: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", keyBuf(keyHex), iv);
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("base64")}:${tag.toString("base64")}:${ct.toString("base64")}`;
}

export function aesDecrypt(blob: string, keyHex: string): string {
  const [v, ivB64, tagB64, ctB64] = blob.split(":");
  if (v !== "v1" || !ivB64 || !tagB64 || !ctB64) throw new Error("malformed ciphertext blob");
  const decipher = createDecipheriv("aes-256-gcm", keyBuf(keyHex), Buffer.from(ivB64, "base64"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(ctB64, "base64")), decipher.final()]).toString("utf8");
}

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

export function hashApiKey(key: string): string {
  return sha256Hex(key);
}

/** New agent API key. The raw key is shown once and only its hash persists. */
export function newApiKey(): { key: string; hash: string } {
  const key = `${env.apiKeyPrefix}${randomBytes(20).toString("hex")}`;
  return { key, hash: hashApiKey(key) };
}

/** Webhook signature: HMAC-SHA256 hex over `${timestamp}.${body}`. */
export function hmacSign(secret: string, timestamp: string, body: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
}

export function randomToken(bytes = 24): string {
  return randomBytes(bytes).toString("hex");
}
