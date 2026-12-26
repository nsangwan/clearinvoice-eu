/**
 * Exact BigInt scaled decimal & rational arithmetic for EN 16931 invoice math.
 * Avoids IEEE-754 float drift across unit prices, base quantities (BT-149),
 * quantities (BT-129), allowances/charges, and commercial half-up 2-decimal rounding.
 */

export const MAX_DECIMAL_PLACES = 8;

export interface ScaledDecimal {
  /** Integer mantissa scaled by 10^scale */
  value: bigint;
  /** Number of fractional decimal places (0..MAX_DECIMAL_PLACES) */
  scale: number;
}

/**
 * Expands a scientific-notation numeric string (e.g. `1e-11`, `4.85e-3`, `1.2e+5`)
 * into an exact plain decimal string with ZERO rounding or precision loss.
 */
function expandScientificExact(raw: string): string | null {
  const m = /^([+-]?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/.exec(raw);
  if (!m) return null;
  const sign = m[1] === "-" ? "-" : "";
  const intPart = m[2];
  const fracPart = m[3] ?? "";
  const exp = Number(m[4]);
  if (!Number.isSafeInteger(exp) || Math.abs(exp) > 1000) return null;
  const digits = intPart + fracPart;
  const decimalPos = intPart.length + exp;
  if (decimalPos <= 0) {
    return `${sign}0.${"0".repeat(-decimalPos)}${digits}`;
  }
  if (decimalPos >= digits.length) {
    return `${sign}${digits}${"0".repeat(decimalPos - digits.length)}`;
  }
  return `${sign}${digits.slice(0, decimalPos)}.${digits.slice(decimalPos)}`;
}

/**
 * Parses a number or decimal string into an exact ScaledDecimal.
 * Expands scientific notation exactly and rejects > MAX_DECIMAL_PLACES fractional digits
 * so callers flag precision overflow instead of silently truncating or rounding to 0.
 */
export function parseExactDecimal(input: number | string): {
  ok: true;
  decimal: ScaledDecimal;
} | {
  ok: false;
  reason: string;
} {
  let raw: string;
  if (typeof input === "number") {
    if (!Number.isFinite(input)) return { ok: false, reason: "Non-finite numeric value." };
    if (Object.is(input, -0) || input === 0) {
      return { ok: true, decimal: { value: 0n, scale: 0 } };
    }
    raw = String(input);
  } else {
    raw = input.trim();
  }

  if (/[eE]/.test(raw)) {
    const expanded = expandScientificExact(raw);
    if (!expanded) {
      return { ok: false, reason: `Unsupported scientific notation '${raw}'.` };
    }
    raw = expanded;
  }

  const m = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(raw);
  if (!m) {
    return { ok: false, reason: `Unsupported decimal syntax '${raw}'.` };
  }
  const sign = m[1] === "-" ? -1n : 1n;
  const intPart = m[2];
  const fracPart = (m[3] ?? "").replace(/0+$/, "");
  if (fracPart.length > MAX_DECIMAL_PLACES) {
    return {
      ok: false,
      reason: `Decimal value '${raw}' exceeds maximum supported precision of ${MAX_DECIMAL_PLACES} decimal places.`,
    };
  }
  const combined = BigInt(intPart + fracPart);
  return {
    ok: true,
    decimal: {
      value: sign * combined,
      scale: fracPart.length,
    },
  };
}

function pow10(exp: number): bigint {
  return 10n ** BigInt(exp);
}

/**
 * Commercial half-up rounding of an exact rational (numerator / denominator) to integer cents (scale 2).
 * Ties (exact .5 cent) round away from zero (commercial half-up, EN 16931 §6.1).
 */
export function rationalToCentsHalfUp(numerator: bigint, denominator: bigint): number {
  if (denominator === 0n) throw new Error("Division by zero in decimal calculation.");
  let num = numerator;
  let den = denominator;
  if (den < 0n) {
    num = -num;
    den = -den;
  }
  const negative = num < 0n;
  const absNum = negative ? -num : num;
  // Scale by 100 to compute cents
  const scaled = absNum * 100n;
  const quotient = scaled / den;
  const remainder = scaled % den;
  const rounded = remainder * 2n >= den ? quotient + 1n : quotient;
  return Number(negative ? -rounded : rounded);
}

/**
 * Computes exact line net amount in integer cents:
 *   roundHalfUp2((quantity * unitPrice) / priceBaseQuantity) - allowanceCents + chargeCents
 * Uses exact BigInt rational arithmetic with zero intermediate truncation.
 */
export function computeLineNetCentsExact(params: {
  quantity: number | string;
  unitPrice: number | string;
  priceBaseQuantity?: number | string;
  allowanceAmount?: number | string;
  chargeAmount?: number | string;
}): {
  ok: true;
  cents: number;
  amount: number;
} | {
  ok: false;
  reason: string;
} {
  const q = parseExactDecimal(params.quantity);
  if (!q.ok) return q;
  const p = parseExactDecimal(params.unitPrice);
  if (!p.ok) return p;
  const b = parseExactDecimal(params.priceBaseQuantity ?? 1);
  if (!b.ok) return b;
  if (b.decimal.value <= 0n) {
    return { ok: false, reason: "Price base quantity (BT-149) must be greater than 0." };
  }
  const a = parseExactDecimal(params.allowanceAmount ?? 0);
  if (!a.ok) return a;
  const c = parseExactDecimal(params.chargeAmount ?? 0);
  if (!c.ok) return c;

  // (q.value / 10^q.scale) * (p.value / 10^p.scale) / (b.value / 10^b.scale)
  // = (q.value * p.value * 10^b.scale) / (b.value * 10^(q.scale + p.scale))
  const num = q.decimal.value * p.decimal.value * pow10(b.decimal.scale);
  const den = b.decimal.value * pow10(q.decimal.scale + p.decimal.scale);
  const grossCents = rationalToCentsHalfUp(num, den);
  const allowCents = rationalToCentsHalfUp(a.decimal.value, pow10(a.decimal.scale));
  const chargeCents = rationalToCentsHalfUp(c.decimal.value, pow10(c.decimal.scale));
  const netCents = grossCents - allowCents + chargeCents;
  return {
    ok: true,
    cents: netCents,
    amount: netCents / 100,
  };
}

/**
 * Computes exact VAT amount in integer cents using BigInt commercial half-up rounding:
 *   roundHalfUp((taxableCents * taxPercentNumerator) / (100 * 10^scale))
 * Returns a discriminated error result on unsupported VAT percentage precision instead of silently returning 0!
 */
export function computeVatCentsExact(
  taxableCents: number,
  taxPercent: number | string | undefined
): { ok: true; cents: number } | { ok: false; reason: string } {
  if (taxPercent === undefined) return { ok: true, cents: 0 };
  if (!Number.isFinite(taxableCents)) return { ok: false, reason: "Non-finite taxable amount." };
  const pct = parseExactDecimal(taxPercent);
  if (!pct.ok) return pct;
  if (pct.decimal.value === 0n) return { ok: true, cents: 0 };
  const tCents = BigInt(Math.round(taxableCents));
  const num = tCents * pct.decimal.value;
  const den = 100n * pow10(pct.decimal.scale);
  const negative = num < 0n;
  const absNum = negative ? -num : num;
  const quotient = absNum / den;
  const remainder = absNum % den;
  const rounded = remainder * 2n >= den ? quotient + 1n : quotient;
  return { ok: true, cents: Number(negative ? -rounded : rounded) };
}

/**
 * Formats a unit price losslessly up to MAX_DECIMAL_PLACES (8), keeping at least 2 decimal places
 * for visual clarity while never truncating significant digits (e.g. 0.00485 -> "0.00485", 125 -> "125.00").
 */
export function fmtPrice(value: number | string | undefined): string {
  if (value === undefined) return "";
  const parsed = parseExactDecimal(value);
  if (!parsed.ok) {
    return typeof value === "number" && Number.isFinite(value) ? String(value) : "";
  }
  const { value: v, scale } = parsed.decimal;
  const negative = v < 0n;
  const abs = negative ? -v : v;
  if (scale <= 2) {
    const scaled2 = abs * pow10(2 - scale);
    const s = scaled2.toString().padStart(3, "0");
    return `${negative ? "-" : ""}${s.slice(0, -2)}.${s.slice(-2)}`;
  }
  const s = abs.toString().padStart(scale + 1, "0");
  return `${negative ? "-" : ""}${s.slice(0, -scale)}.${s.slice(-scale)}`;
}

/**
 * Formats a quantity losslessly up to MAX_DECIMAL_PLACES (8), trimming trailing fractional zeros.
 */
export function fmtDecimal(value: number | string | undefined): string {
  if (value === undefined) return "";
  const parsed = parseExactDecimal(value);
  if (!parsed.ok) {
    return typeof value === "number" && Number.isFinite(value) ? String(value) : "0";
  }
  const { value: v, scale } = parsed.decimal;
  const negative = v < 0n;
  const abs = negative ? -v : v;
  if (scale === 0) return `${negative ? "-" : ""}${abs.toString()}`;
  const s = abs.toString().padStart(scale + 1, "0");
  return `${negative ? "-" : ""}${s.slice(0, -scale)}.${s.slice(-scale)}`;
}
