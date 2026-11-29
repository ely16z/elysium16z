import { describe, expect, it } from "vitest";
import { enabledFeatures, isEnabled } from "@/lib/features";

describe("feature flags", () => {
  it("is off when unset, empty, or only separators", () => {
    expect(isEnabled("seals", undefined)).toBe(false);
    expect(isEnabled("seals", "")).toBe(false);
    expect(isEnabled("seals", " , ")).toBe(false);
  });

  it("parses a comma-separated list, case-insensitively, ignoring whitespace", () => {
    expect(isEnabled("seals", "seals")).toBe(true);
    expect(isEnabled("seals", " Seals , other ")).toBe(true);
    expect(isEnabled("seals", "other")).toBe(false);
    expect([...enabledFeatures("a, b,,c")]).toEqual(["a", "b", "c"]);
  });

  it("autopilot toggles independently of seals", () => {
    expect(isEnabled("autopilot", "seals")).toBe(false);
    expect(isEnabled("autopilot", "autopilot")).toBe(true);
    expect(isEnabled("autopilot", "seals,autopilot")).toBe(true);
    expect(isEnabled("seals", "autopilot")).toBe(false);
  });
});
