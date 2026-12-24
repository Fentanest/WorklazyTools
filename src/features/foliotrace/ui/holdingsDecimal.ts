/**
 * Exact decimal-string handling for all financial labels.
 *
 * Contract quantities/money arrive as decimal strings and may exceed 2^53
 * (e.g. "9007199254740993"), where JS Number silently rounds. Display and
 * ordering below therefore never pass through Number: grouping and
 * comparison operate on the digit strings directly.
 *
 * The single exception is `approxNumber` in holdings.ts, reserved for sizing
 * the CSS weight bars. It must never feed financial text or ordering.
 */

const DECIMAL_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

export interface ParsedDecimal {
  neg: boolean;
  int: string;
  frac: string;
}

export function parseDecimal(value: string | null): ParsedDecimal | null {
  if (value === null) return null;
  const trimmed = value.trim();
  if (!DECIMAL_RE.test(trimmed)) return null;
  let rest = trimmed;
  let neg = false;
  if (rest[0] === "+" || rest[0] === "-") {
    neg = rest[0] === "-";
    rest = rest.slice(1);
  }
  const dot = rest.indexOf(".");
  let int = dot === -1 ? rest : rest.slice(0, dot);
  const frac = dot === -1 ? "" : rest.slice(dot + 1);
  if (int === "") int = "0";
  int = int.replace(/^0+(?=\d)/, "");
  return { neg, int, frac };
}

export function groupInt(int: string): string {
  return int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

export function renderExact(parsed: ParsedDecimal): string {
  return `${parsed.neg ? "-" : ""}${groupInt(parsed.int)}${parsed.frac ? `.${parsed.frac}` : ""}`;
}

export function renderAmount(parsed: ParsedDecimal): string {
  return renderExact(parsed.frac && /^0+$/.test(parsed.frac) ? { ...parsed, frac: "" } : parsed);
}

export function formatKrw(value: string | null, _lang: "ko" | "en"): string {
  const parsed = parseDecimal(value);
  if (parsed === null) return "—";
  return `₩${renderAmount(parsed)}`;
}

/** Exact sum of percent strings (4 decimals, BigInt), rendered with 1 decimal (rounded half up). Null if any is missing. */
export function sumPercentText(values: Array<string | null>): string | null {
  let total = 0n;
  for (const value of values) {
    const parsed = parseDecimal(value);
    if (parsed === null || parsed.neg) return null;
    total += BigInt(parsed.int + parsed.frac.padEnd(4, "0").slice(0, 4));
  }
  const tenths = (total + 500n) / 1000n;
  const whole = tenths / 10n;
  return `${whole}.${tenths % 10n}%`;
}

/** Integer count with thousands separators. */
export function formatCount(value: number): string {
  return groupInt(String(Math.trunc(value)));
}

/** True when the parsed decimal is not exactly zero (any nonzero digit). */
export function isNonZeroDecimal(parsed: ParsedDecimal): boolean {
  return /[1-9]/.test(parsed.int) || /[1-9]/.test(parsed.frac);
}

/** Absolute value scaled by 100, rounded half up on the decimal string. */
export function roundAbsToTwo(parsed: ParsedDecimal): string {
  const digits = BigInt(parsed.int + parsed.frac.padEnd(2, "0").slice(0, 2));
  const roundUp = parsed.frac.length > 2 && parsed.frac.charCodeAt(2) >= 53;
  return (roundUp ? digits + 1n : digits).toString();
}

export function renderRoundedTwo(scaled: string): string {
  const padded = scaled.padStart(3, "0");
  return `${groupInt(padded.slice(0, -2))}.${padded.slice(-2)}`;
}

export function formatQty(value: string | null): string {
  const parsed = parseDecimal(value);
  if (parsed === null) return "—";
  return renderAmount(parsed);
}

/** Exact comparison of two parsed decimals: -1 | 0 | 1. */
export function compareParsed(a: ParsedDecimal, b: ParsedDecimal): number {
  if (a.neg !== b.neg) return a.neg ? -1 : 1;
  const sign = a.neg ? -1 : 1;
  if (a.int.length !== b.int.length) return (a.int.length < b.int.length ? -1 : 1) * sign;
  if (a.int !== b.int) return (a.int < b.int ? -1 : 1) * sign;
  const len = Math.max(a.frac.length, b.frac.length);
  const af = a.frac.padEnd(len, "0");
  const bf = b.frac.padEnd(len, "0");
  if (af !== bf) return (af < bf ? -1 : 1) * sign;
  return 0;
}

/** Exact decimal subtraction, including quantities above Number.MAX_SAFE_INTEGER. */
export function reportedDelta(current: string | null, previous: string | null): string | null {
  const currentValue = parseDecimal(current);
  const previousValue = parseDecimal(previous);
  if (currentValue === null || previousValue === null) return null;
  const scale = Math.max(currentValue.frac.length, previousValue.frac.length);
  const scaled = (value: ParsedDecimal) => BigInt(value.int + value.frac.padEnd(scale, "0")) * (value.neg ? -1n : 1n);
  const difference = scaled(currentValue) - scaled(previousValue);
  const digits = (difference < 0n ? -difference : difference).toString().padStart(scale + 1, "0");
  const fraction = scale ? digits.slice(-scale).replace(/0+$/, "") : "";
  return `${difference < 0n ? "-" : ""}${scale ? digits.slice(0, -scale) : digits}${fraction ? `.${fraction}` : ""}`;
}
