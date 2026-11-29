// Micro-USDC money math. USDC has 6 decimals; every amount in Signet is an
// integer bigint of micro-USDC. Floats never touch money — parsing is pure
// string math.
import { USDC_DECIMALS } from "./chain";

const SCALE = 10n ** BigInt(USDC_DECIMALS);
const MAX_USDC = 1_000_000_000_000n; // 1e12 whole USDC sanity cap

export function parseUsdg(input: string): bigint {
  const s = input.trim();
  if (!/^\d+(\.\d+)?$/.test(s)) {
    throw new RangeError(`invalid USDC amount: "${input}"`);
  }
  const [whole, frac = ""] = s.split(".");
  if (frac.length > USDC_DECIMALS) {
    throw new RangeError(`USDC supports at most ${USDC_DECIMALS} decimal places`);
  }
  const micro = BigInt(whole) * SCALE + BigInt(frac.padEnd(USDC_DECIMALS, "0") || "0");
  if (micro > MAX_USDC * SCALE) {
    throw new RangeError("USDC amount out of range");
  }
  return micro;
}

/** Compact display: trims trailing zeros ("5", "5.5", "0.000001"). */
export function formatUsdg(micro: bigint): string {
  const neg = micro < 0n;
  const abs = neg ? -micro : micro;
  const whole = abs / SCALE;
  const frac = (abs % SCALE).toString().padStart(USDC_DECIMALS, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole}${frac ? `.${frac}` : ""}`;
}

/** Full display: grouped thousands, 2..6 decimal places ("1,234.56789"). */
export function formatUsdgFull(micro: bigint): string {
  const neg = micro < 0n;
  const abs = neg ? -micro : micro;
  const whole = abs / SCALE;
  const grouped = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  let frac = (abs % SCALE).toString().padStart(USDC_DECIMALS, "0").replace(/0+$/, "");
  if (frac.length < 2) frac = frac.padEnd(2, "0");
  return `${neg ? "-" : ""}${grouped}.${frac}`;
}
