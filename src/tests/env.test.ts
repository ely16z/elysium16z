import { afterEach, describe, expect, it } from "vitest";
import { getEnv } from "@/lib/env";
import { LOCAL_RPC, PUBLIC_RPC } from "@/lib/chain";

const SAVED = { ...process.env };
const HEX32 = "a".repeat(64);

/** Mainnet refuses to boot without real secrets — supply them where that is not what's under test. */
function withMainnetSecrets() {
  process.env.SESSION_SECRET = HEX32;
  process.env.AGENT_KEY_ENCRYPTION_KEY = HEX32;
}

afterEach(() => {
  process.env = { ...SAVED };
});

describe("env", () => {
  it("local mode resolves the anvil RPC", () => {
    process.env.CHAIN_MODE = "local";
    process.env.ELYSIUM_RPC_URL = "https://should-be-ignored.example";
    const env = getEnv();
    expect(env.chainMode).toBe("local");
    expect(env.rpcUrl).toBe(LOCAL_RPC);
  });

  it("mainnet mode defaults to the public RPC", () => {
    process.env.CHAIN_MODE = "mainnet";
    withMainnetSecrets();
    delete process.env.ELYSIUM_RPC_URL;
    expect(getEnv().rpcUrl).toBe(PUBLIC_RPC);
  });

  it("mainnet mode honors ELYSIUM_RPC_URL override", () => {
    process.env.CHAIN_MODE = "mainnet";
    withMainnetSecrets();
    process.env.ELYSIUM_RPC_URL = "https://dedicated.example/rpc";
    expect(getEnv().rpcUrl).toBe("https://dedicated.example/rpc");
  });

  it("defaults: local mode and sig_ prefix", () => {
    delete process.env.CHAIN_MODE;
    const env = getEnv();
    expect(env.chainMode).toBe("local");
    expect(env.apiKeyPrefix).toBe("sig_");
  });

  it("refuses to boot on mainnet without real secrets", () => {
    process.env.CHAIN_MODE = "mainnet";
    delete process.env.SESSION_SECRET;
    delete process.env.AGENT_KEY_ENCRYPTION_KEY;
    expect(() => getEnv()).toThrow(/SESSION_SECRET/);

    process.env.SESSION_SECRET = HEX32;
    expect(() => getEnv()).toThrow(/AGENT_KEY_ENCRYPTION_KEY/);

    process.env.AGENT_KEY_ENCRYPTION_KEY = "too-short";
    expect(() => getEnv()).toThrow(/AGENT_KEY_ENCRYPTION_KEY/);
  });

  it("local mode still works with no secrets at all", () => {
    process.env.CHAIN_MODE = "local";
    delete process.env.SESSION_SECRET;
    delete process.env.AGENT_KEY_ENCRYPTION_KEY;
    const env = getEnv();
    expect(env.sessionSecret).toBeTruthy();
    expect(env.agentKeyEncryptionKey).toMatch(/^[0-9a-f]{64}$/);
  });

  it("rejects an unknown CHAIN_MODE", () => {
    process.env.CHAIN_MODE = "testnet";
    expect(() => getEnv()).toThrow(/CHAIN_MODE/);
  });
});
