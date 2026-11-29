import { describe, expect, it } from "vitest";
import { isAllowedRpc } from "@/lib/rpc";

const call = (method: string, id = 1) => ({ jsonrpc: "2.0", id, method, params: [] });

describe("isAllowedRpc", () => {
  it("allows read methods", () => {
    expect(isAllowedRpc(call("eth_call"))).toBe(true);
    expect(isAllowedRpc(call("eth_getBalance"))).toBe(true);
    expect(isAllowedRpc(call("eth_blockNumber"))).toBe(true);
    expect(isAllowedRpc(call("eth_getTransactionReceipt"))).toBe(true);
    expect(isAllowedRpc(call("eth_chainId"))).toBe(true);
  });

  it("rejects writes and unknowns", () => {
    expect(isAllowedRpc(call("eth_sendRawTransaction"))).toBe(false);
    expect(isAllowedRpc(call("eth_sendTransaction"))).toBe(false);
    expect(isAllowedRpc(call("anvil_setCode"))).toBe(false);
    expect(isAllowedRpc(call("debug_traceCall"))).toBe(false);
    expect(isAllowedRpc("nonsense")).toBe(false);
    expect(isAllowedRpc({ method: 42 })).toBe(false);
  });

  it("allows batches of ≤10 allowed calls, rejects bad batches", () => {
    expect(isAllowedRpc([call("eth_call", 1), call("eth_getBalance", 2)])).toBe(true);
    expect(isAllowedRpc(Array.from({ length: 11 }, (_, i) => call("eth_call", i)))).toBe(false);
    expect(isAllowedRpc([call("eth_call"), call("eth_sendRawTransaction")])).toBe(false);
    expect(isAllowedRpc([])).toBe(false);
  });
});
