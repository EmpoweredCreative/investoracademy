/**
 * Money in Stewardship is integer minor units (cents). Plain numbers are exact for
 * integers up to 2^53, far beyond any budget; the database stores BigInt.
 * Never do arithmetic on floating dollars.
 */

export type Minor = number;

/**
 * Parse a user- or file-entered amount into cents. Accepts "$1,234.56", "(45.00)",
 * "-45", "1.5k" is rejected. Returns null when blank or not a number (missing ≠ zero).
 */
export function parseMinor(input: unknown): Minor | null {
  if (input == null) return null;
  if (typeof input === "number") {
    if (!Number.isFinite(input)) return null;
    return Math.round(input * 100);
  }
  if (typeof input === "bigint") return Number(input) * 100;
  let s = String(input).trim();
  if (!s) return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1).trim();
  }
  if (s.endsWith("-")) {
    negative = !negative;
    s = s.slice(0, -1).trim();
  }
  if (s.startsWith("-")) {
    negative = !negative;
    s = s.slice(1).trim();
  } else if (s.startsWith("+")) {
    s = s.slice(1).trim();
  }
  s = s.replace(/^[A-Z]{3}\s*/i, "").replace(/^[$€£]/, "").replace(/\s*[A-Z]{3}$/i, "").replace(/,/g, "").trim();
  if (s.startsWith("-")) {
    negative = !negative;
    s = s.slice(1);
  }
  const m = /^(\d*)(?:\.(\d*))?$/.exec(s);
  if (!m || (m[1] === "" && (m[2] ?? "") === "")) return null;
  const whole = m[1] === "" ? 0 : Number(m[1]);
  const frac = (m[2] ?? "").padEnd(3, "0");
  // Round half away from zero on the third decimal.
  let cents = whole * 100 + Number(frac.slice(0, 2));
  if (Number(frac[2]) >= 5) cents += 1;
  if (!Number.isSafeInteger(cents)) return null;
  return negative ? -cents : cents;
}

export const toMinor = (v: bigint | number | null | undefined): Minor | null => (v == null ? null : Number(v));
export const toDb = (v: Minor | null | undefined): bigint | null => (v == null ? null : BigInt(Math.round(v)));

/** Scale an amount by a ratio with banker-free, consistent rounding (half away from zero). */
export function scale(amount: Minor, numerator: number, denominator: number): Minor {
  if (denominator === 0) return 0;
  const exact = (amount * numerator) / denominator;
  return exact < 0 ? -Math.round(-exact) : Math.round(exact);
}

export const sum = (values: Iterable<Minor | null | undefined>): Minor => {
  let t = 0;
  for (const v of values) t += v ?? 0;
  return t;
};

/** "$1,234.56" or "−$45" (true minus sign). Whole dollars when `cents` is false. */
export function formatMoney(
  amount: Minor | null | undefined,
  opts: { currency?: string; cents?: boolean; sign?: boolean; missing?: string } = {}
): string {
  if (amount == null) return opts.missing ?? "—";
  const currency = opts.currency ?? "USD";
  const cents = opts.cents ?? amount % 100 !== 0;
  const abs = Math.abs(amount) / 100;
  const body = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: cents ? 2 : 0,
    maximumFractionDigits: cents ? 2 : 0,
  }).format(abs);
  if (amount < 0) return `−${body}`;
  if (opts.sign && amount > 0) return `+${body}`;
  return body;
}

/** Plain editable string for inputs: "1234.50", "" when missing. */
export const minorToInput = (amount: Minor | null | undefined) => (amount == null ? "" : (amount / 100).toFixed(2));
