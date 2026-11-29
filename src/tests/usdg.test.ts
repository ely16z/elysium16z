import { describe, expect, it } from "vitest";
import { formatUsdg, formatUsdgFull, parseUsdg } from "@/lib/usdg";

describe("parseUsdg", () => {
  it("parses integers and decimals to micro", () => {
    expect(parseUsdg("5")).toBe(5_000_000n);
    expect(parseUsdg("5.5")).toBe(5_500_000n);
    expect(parseUsdg("0.000001")).toBe(1n);
    expect(parseUsdg("1000")).toBe(1_000_000_000n);
    expect(parseUsdg(" 2.25 ")).toBe(2_250_000n);
  });

  it("rejects bad input", () => {
    expect(() => parseUsdg("-1")).toThrow(RangeError);
    expect(() => parseUsdg("1.2345678")).toThrow(RangeError); // >6 dp
    expect(() => parseUsdg("abc")).toThrow(RangeError);
    expect(() => parseUsdg("")).toThrow(RangeError);
    expect(() => parseUsdg("1e5")).toThrow(RangeError);
    expect(() => parseUsdg("0")).not.toThrow(); // zero parses; spend checks reject it
    expect(() => parseUsdg("1000000000001")).toThrow(RangeError); // > 1e12 USDC
  });
});

describe("formatUsdg", () => {
  it("round-trips and trims", () => {
    expect(formatUsdg(5_000_000n)).toBe("5");
    expect(formatUsdg(5_500_000n)).toBe("5.5");
    expect(formatUsdg(1n)).toBe("0.000001");
    expect(formatUsdg(0n)).toBe("0");
    expect(parseUsdg(formatUsdg(123_456_789n))).toBe(123_456_789n);
  });

  it("full format groups thousands with 2..6 dp", () => {
    expect(formatUsdgFull(1_234_567_890n)).toBe("1,234.56789");
    expect(formatUsdgFull(1_000_000n)).toBe("1.00");
    expect(formatUsdgFull(1_234_000_000_000n)).toBe("1,234,000.00");
  });
});
