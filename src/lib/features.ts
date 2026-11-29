// Feature flags: NEXT_PUBLIC_FEATURES is a comma-separated list, readable on
// the server and inlined into the client at build time — so flipping a flag
// is a redeploy, not a runtime switch (spec §7).
export type Feature = "seals" | "autopilot";

export function enabledFeatures(raw: string | undefined = process.env.NEXT_PUBLIC_FEATURES): Set<string> {
  return new Set(
    (raw ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
}

export function isEnabled(feature: Feature, raw?: string): boolean {
  if (feature === "autopilot" && raw === undefined && process.env.CHAIN_MODE === "mainnet") return false;
  return enabledFeatures(raw === undefined ? process.env.NEXT_PUBLIC_FEATURES : raw).has(feature);
}
