// Exact formatting and parsing of on-chain integers. No floating point touches
// an amount: ADA and tUSD both have 6 decimals and are kept as bigint base units.

export const DECIMALS = 6;
const SCALE = 10n ** BigInt(DECIMALS);

/** 1234567n -> "1.234567" (trailing zeros trimmed to `minFrac`), with thousands separators. */
export function fmtUnits(value: bigint, opts: { minFrac?: number; maxFrac?: number } = {}): string {
  const { minFrac = 2, maxFrac = DECIMALS } = opts;
  const neg = value < 0n;
  const abs = neg ? -value : value;
  const whole = abs / SCALE;
  let frac = (abs % SCALE).toString().padStart(DECIMALS, "0");
  if (maxFrac < DECIMALS) {
    // Truncate for display only; exact values are shown where they matter.
    frac = frac.slice(0, maxFrac);
  }
  frac = frac.replace(/0+$/, "");
  if (frac.length < minFrac) frac = frac.padEnd(minFrac, "0");
  const wholeStr = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${neg ? "-" : ""}${wholeStr}${frac ? `.${frac}` : ""}`;
}

/** "1.5" -> 1500000n. null for anything that is not a plain non-negative decimal with <= 6 places. */
export function parseUnits(text: string): bigint | null {
  const s = text.trim().replace(/,/g, "");
  if (!/^\d+(\.\d*)?$|^\.\d+$/.test(s)) return null;
  const [whole = "0", frac = ""] = s.split(".");
  if (frac.length > DECIMALS) return null;
  return BigInt(whole || "0") * SCALE + BigInt(frac.padEnd(DECIMALS, "0") || "0");
}

/**
 * A lot's price as stablecoin base units per 1 ADA (1,000,000 lovelace).
 * price is `buy` units per `priceDenom` lovelace.
 */
export function pricePerAda(price: bigint, priceDenom: bigint): bigint {
  return (price * SCALE) / priceDenom;
}

export function shortHex(s: string, head = 8, tail = 6): string {
  return s.length <= head + tail + 1 ? s : `${s.slice(0, head)}…${s.slice(-tail)}`;
}

export function fmtDuration(ms: number): string {
  if (ms <= 0) return "0s";
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m ${sec}s`;
  if (m > 0) return `${m}m ${sec}s`;
  return `${sec}s`;
}

export function fmtTime(ms: number): string {
  return new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function errorText(e: unknown): string {
  if (e instanceof Error) {
    const code = (e as { code?: unknown }).code;
    if (code === "SIGN_DECLINED") return "Signing was declined in the wallet.";
    return e.message || String(code ?? e.name);
  }
  if (typeof e === "object" && e !== null) {
    // Mesh provider errors: { data: { message }, status }
    const http = e as { status?: unknown; data?: { message?: unknown; error?: unknown } };
    if (typeof http.status === "number" && http.data && typeof http.data === "object") {
      const msg = http.data.message ?? http.data.error;
      return `HTTP ${http.status}${typeof msg === "string" ? `: ${msg}` : ""}`;
    }
    const info = (e as { info?: unknown; message?: unknown }).info ?? (e as { message?: unknown }).message;
    if (typeof info === "string") return info;
    try {
      return JSON.stringify(e);
    } catch {
      return String(e);
    }
  }
  return String(e);
}
