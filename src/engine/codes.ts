/**
 * Deterministic ISO / UN/ECE / KoSIT Code Tables & Checksum Algorithms
 * - ISO 13616 IBAN Mod-97-10 validator & check-digit calculator
 * - German KoSIT XRechnung 3.0 Leitweg-ID validator
 * - UN/ECE Recommendation 20 & 21 unit code catalog + natural-language normalizer
 * - ISO 3166-1 alpha-2 country codes + natural-language normalizer
 * - ISO 4217 currency codes & UNTDID 4461 payment means codes
 */

export const IBAN_COUNTRY_LENGTHS: Readonly<Record<string, number>> = {
  AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22,
  BH: 22, BR: 29, BY: 28, CH: 21, CR: 22, CY: 28, CZ: 24, DE: 22,
  DK: 18, DO: 28, EE: 20, EG: 29, ES: 24, FI: 18, FO: 18, FR: 27,
  GB: 22, GE: 22, GI: 23, GL: 18, GR: 27, GT: 28, HR: 21, HU: 28,
  IE: 22, IL: 23, IQ: 23, IS: 26, IT: 27, JO: 30, KW: 30, KZ: 20,
  LB: 28, LC: 32, LI: 21, LT: 20, LU: 20, LV: 21, MC: 27, MD: 24,
  ME: 22, MK: 19, MR: 27, MT: 31, MU: 30, NL: 18, NO: 15, PK: 24,
  PL: 28, PS: 29, PT: 25, QA: 29, RO: 24, RS: 22, SA: 24, SC: 31,
  SE: 24, SI: 19, SK: 24, SM: 27, ST: 25, SV: 28, TL: 23, TN: 24,
  TR: 26, UA: 29, VA: 22, VG: 24, XK: 20,
};

export interface IbanValidationResult {
  valid: boolean;
  normalized: string;
  countryCode?: string;
  expectedLength?: number;
  expectedCheckDigits?: string;
  reason?: string;
}

/**
 * Computes ISO 7064 Mod 97-10 remainder on an alphanumeric string (A=10..Z=35).
 * Processes in 9-digit chunks to avoid integer overflow on 30+ char IBANs.
 */
export function computeMod97(rearrangedAlphaNum: string): number {
  let numeric = "";
  for (let i = 0; i < rearrangedAlphaNum.length; i++) {
    const code = rearrangedAlphaNum.charCodeAt(i);
    if (code >= 48 && code <= 57) {
      numeric += rearrangedAlphaNum[i];
    } else if (code >= 65 && code <= 90) {
      numeric += String(code - 55); // A=10 .. Z=35
    } else {
      return -1;
    }
  }

  let remainder = 0;
  for (let i = 0; i < numeric.length; i += 7) {
    const chunk = String(remainder) + numeric.slice(i, i + 7);
    remainder = Number(chunk) % 97;
  }
  return remainder;
}

/**
 * Real ISO 13616 IBAN validator with country-specific length check & Mod-97 checksum.
 */
export function validateIban(rawIban: string): IbanValidationResult {
  const normalized = rawIban.replace(/[\s-]+/g, "").toUpperCase();
  if (normalized.length < 5) {
    return {
      valid: false,
      normalized,
      reason: "IBAN is too short; expected a 2-letter country code, 2 check digits, and BBAN.",
    };
  }

  if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]+$/.test(normalized)) {
    return {
      valid: false,
      normalized,
      reason: "IBAN must start with a 2-letter ISO country code followed by 2 check digits and alphanumeric BBAN.",
    };
  }

  const countryCode = normalized.slice(0, 2);
  const expectedLength = IBAN_COUNTRY_LENGTHS[countryCode];
  if (expectedLength && normalized.length !== expectedLength) {
    return {
      valid: false,
      normalized,
      countryCode,
      expectedLength,
      reason: `IBAN for country ${countryCode} must be exactly ${expectedLength} characters (received ${normalized.length}).`,
    };
  }
  if (!expectedLength && (!ISO_3166_COUNTRIES.has(countryCode) || normalized.length < 15 || normalized.length > 34)) {
    return {
      valid: false,
      normalized,
      countryCode,
      reason: `Country prefix ${countryCode} is not a recognized ISO 13616 IBAN country or length (${normalized.length}) is out of range 15..34.`,
    };
  }

  const bban = normalized.slice(4);
  const checkBaseRemainder = computeMod97(`${bban}${countryCode}00`);
  const expectedCheckDigits = String(98 - checkBaseRemainder).padStart(2, "0");

  const remainder = computeMod97(`${bban}${normalized.slice(0, 4)}`);
  if (remainder !== 1 || normalized.slice(2, 4) !== expectedCheckDigits) {
    return {
      valid: false,
      normalized,
      countryCode,
      expectedLength,
      expectedCheckDigits,
      reason: `ISO 13616 Mod-97 checksum failed. Verify the entire IBAN with the beneficiary bank.`,
    };
  }

  return {
    valid: true,
    normalized,
    countryCode,
    expectedLength,
    expectedCheckDigits,
  };
}

/**
 * Helper to build a valid IBAN from countryCode + BBAN (useful for deterministic suggestions & tests).
 */
export function buildValidIban(countryCode: string, bban: string): string {
  const cc = countryCode.trim().toUpperCase();
  const cleanBban = bban.replace(/[\s-]+/g, "").toUpperCase();
  const rem = computeMod97(`${cleanBban}${cc}00`);
  const check = String(98 - rem).padStart(2, "0");
  return `${cc}${check}${cleanBban}`;
}

export interface LeitwegValidationResult {
  valid: boolean;
  normalized: string;
  expectedCheckDigits?: string;
  reason?: string;
}

/**
 * Validates German XRechnung Leitweg-ID (BT-10) according to KoSIT XRechnung 3.0:
 * Structure: <Grobadressierung (2-12 digits)>[-<Feinadressierung (1-30 alphanum)>]-<Prüfziffer (2 digits)>
 * Check digits follow ISO 7064 Mod 97-10 over digits/letters of coarse + fine routing + "00".
 */
export function validateLeitwegId(raw: string): LeitwegValidationResult {
  const normalized = raw.trim().toUpperCase();
  const match = /^([0-9]{2,12})(?:-([A-Z0-9]{1,30}))?-([0-9]{2})$/.exec(normalized);
  if (!match) {
    return {
      valid: false,
      normalized,
      reason:
        "German XRechnung Leitweg-ID (BT-10) must follow <2-12 digits>[-<1-30 alphanumeric fine routing>]-<2 check digits>, e.g. '04011000-1234512345-06' or '991-12345-62'.",
    };
  }
  const coarse = match[1];
  const fine = match[2] ?? "";
  const check = match[3];
  const payload = `${coarse}${fine}`;
  const remForExpected = computeMod97(`${payload}00`);
  const expectedCheckDigits = String(98 - remForExpected).padStart(2, "0");
  const actualRem = computeMod97(`${payload}${check}`);
  if (actualRem !== 1) {
    return {
      valid: false,
      normalized,
      expectedCheckDigits,
      reason: `Leitweg-ID Mod-97 check digits '${check}' are invalid for routing '${coarse}${fine ? `-${fine}` : ""}'; expected '${expectedCheckDigits}'.`,
    };
  }
  return {
    valid: true,
    normalized,
    expectedCheckDigits,
  };
}

export function buildValidLeitwegId(coarse: string, fine?: string): string {
  const c = coarse.trim();
  const f = fine?.trim().toUpperCase() ?? "";
  const rem = computeMod97(`${c}${f}00`);
  const check = String(98 - rem).padStart(2, "0");
  return f ? `${c}-${f}-${check}` : `${c}-${check}`;
}

/** Common ISO 4217 Currency Codes */
export const ISO_4217_CURRENCIES = new Set([
  "EUR", "GBP", "CHF", "SEK", "NOK", "DKK", "PLN", "CZK", "HUF", "RON",
  "BGN", "ISK", "USD", "CAD", "AUD", "JPY", "SGD", "INR", "AED", "TRY",
]);

/** ISO 3166-1 alpha-2 Country Codes */
export const ISO_3166_COUNTRIES = new Set([
  "AT", "BE", "BG", "CY", "CZ", "DE", "DK", "EE", "ES", "FI", "FR", "GR",
  "HR", "HU", "IE", "IT", "LT", "LU", "LV", "MT", "NL", "PL", "PT", "RO",
  "SE", "SI", "SK", "GB", "XI", "CH", "NO", "IS", "LI", "MC", "SM", "AD",
  "VA", "US", "CA", "AU", "NZ", "JP", "SG", "IN", "AE", "TR", "UA", "RS",
  "BA", "ME", "MK", "AL", "MD", "GE", "BR", "MX", "ZA",
]);

const COUNTRY_NAME_TO_ISO2: Readonly<Record<string, string>> = {
  france: "FR",
  french: "FR",
  allemagne: "DE",
  germany: "DE",
  deutschland: "DE",
  spain: "ES",
  espana: "ES",
  españa: "ES",
  italy: "IT",
  italia: "IT",
  netherlands: "NL",
  "the netherlands": "NL",
  holland: "NL",
  nederland: "NL",
  belgium: "BE",
  belgique: "BE",
  belgie: "BE",
  austria: "AT",
  österreich: "AT",
  osterreich: "AT",
  poland: "PL",
  polska: "PL",
  portugal: "PT",
  ireland: "IE",
  sweden: "SE",
  sverige: "SE",
  denmark: "DK",
  danmark: "DK",
  finland: "FI",
  suomi: "FI",
  norway: "NO",
  norge: "NO",
  switzerland: "CH",
  schweiz: "CH",
  suisse: "CH",
  luxembourg: "LU",
  greece: "GR",
  hellas: "GR",
  czechia: "CZ",
  "czech republic": "CZ",
  hungary: "HU",
  romania: "RO",
  bulgaria: "BG",
  croatia: "HR",
  slovenia: "SI",
  slovakia: "SK",
  estonia: "EE",
  latvia: "LV",
  lithuania: "LT",
  cyprus: "CY",
  malta: "MT",
  iceland: "IS",
  "united kingdom": "GB",
  uk: "GB",
  "great britain": "GB",
  england: "GB",
  "northern ireland": "XI",
  "united states": "US",
  "united states of america": "US",
  usa: "US",
  canada: "CA",
  india: "IN",
  singapore: "SG",
  australia: "AU",
  japan: "JP",
};

export function normalizeCountryCode(raw: string | undefined | null): string {
  if (!raw) return "";
  const cleaned = raw.trim();
  const upper = cleaned.toUpperCase();
  if (upper === "EL") return "GR"; // EU VAT prefix EL -> ISO 3166 GR
  if (upper === "UK") return "GB";
  if (ISO_3166_COUNTRIES.has(upper)) return upper;
  const mapped = COUNTRY_NAME_TO_ISO2[cleaned.toLowerCase()];
  return mapped ?? upper;
}

/**
 * UN/ECE Recommendation 20 & 21 Unit of Measure Codes supported in EN 16931
 */
export const UNECE_UNIT_CODES: Readonly<Record<string, string>> = {
  C62: "One / Piece (default unit)",
  H87: "Piece",
  EA: "Each",
  HUR: "Hour",
  DAY: "Day",
  WEE: "Week",
  MON: "Month",
  ANN: "Year",
  MIN: "Minute",
  SEC: "Second",
  KGM: "Kilogram",
  GRM: "Gram",
  TNE: "Metric ton",
  MTR: "Metre",
  CMT: "Centimetre",
  MMT: "Millimetre",
  KMT: "Kilometre",
  MTK: "Square metre",
  MTQ: "Cubic metre",
  LTR: "Litre",
  MLT: "Millilitre",
  KWH: "Kilowatt hour",
  LS: "Lump sum",
  SET: "Set",
  PR: "Pair",
  XPP: "Piece",
  XPK: "Package",
  XBX: "Box",
  XCT: "Carton",
  XPA: "Packet",
  ACT: "Activity",
  NAR: "Number of articles",
  IE: "Person",
};

const NATURAL_UNIT_TO_UNECE: Readonly<Record<string, string>> = {
  piece: "C62",
  pieces: "C62",
  pc: "C62",
  pcs: "C62",
  unit: "C62",
  units: "C62",
  item: "C62",
  items: "C62",
  one: "C62",
  each: "C62",
  ea: "EA",
  "stück": "C62",
  stueck: "C62",
  stk: "C62",
  "unité": "C62",
  unites: "C62",
  "unités": "C62",
  hour: "HUR",
  hours: "HUR",
  hr: "HUR",
  hrs: "HUR",
  h: "HUR",
  std: "HUR",
  stunde: "HUR",
  stunden: "HUR",
  heure: "HUR",
  heures: "HUR",
  day: "DAY",
  days: "DAY",
  d: "DAY",
  tag: "DAY",
  tage: "DAY",
  jour: "DAY",
  jours: "DAY",
  week: "WEE",
  weeks: "WEE",
  wk: "WEE",
  woche: "WEE",
  semaine: "WEE",
  month: "MON",
  months: "MON",
  mo: "MON",
  monat: "MON",
  monate: "MON",
  mois: "MON",
  year: "ANN",
  years: "ANN",
  yr: "ANN",
  annual: "ANN",
  jahr: "ANN",
  an: "ANN",
  kg: "KGM",
  kilogram: "KGM",
  kilograms: "KGM",
  g: "GRM",
  gram: "GRM",
  grams: "GRM",
  ton: "TNE",
  tonne: "TNE",
  m: "MTR",
  meter: "MTR",
  meters: "MTR",
  metre: "MTR",
  metres: "MTR",
  cm: "CMT",
  mm: "MMT",
  km: "KMT",
  sqm: "MTK",
  m2: "MTK",
  l: "LTR",
  liter: "LTR",
  liters: "LTR",
  litre: "LTR",
  litres: "LTR",
  ml: "MLT",
  kwh: "KWH",
  "lump sum": "LS",
  lumpsum: "LS",
  flat: "LS",
  "flat fee": "LS",
  forfait: "LS",
  pauschal: "LS",
  pauschale: "LS",
  set: "SET",
  sets: "SET",
  box: "XBX",
  boxes: "XBX",
  pack: "XPK",
  package: "XPK",
  packages: "XPK",
  license: "C62",
  licenses: "C62",
  seat: "C62",
  seats: "C62",
  subscription: "MON",
};

export function normalizeUnitCode(raw: string | undefined | null): string {
  if (!raw) return "C62";
  const trimmed = raw.trim();
  const upper = trimmed.toUpperCase();
  if (UNECE_UNIT_CODES[upper]) return upper;
  const lower = trimmed.toLowerCase();
  return NATURAL_UNIT_TO_UNECE[lower] ?? upper;
}

/** UNTDID 4461 Payment Means Type Codes */
export const PAYMENT_MEANS_CODES: Readonly<Record<string, string>> = {
  "1": "Instrument not defined",
  "10": "In cash",
  "20": "Cheque",
  "30": "Credit transfer",
  "31": "Debit transfer",
  "42": "Payment to bank account",
  "48": "Bank card",
  "49": "Direct debit",
  "57": "Standing agreement",
  "58": "SEPA credit transfer",
  "59": "SEPA direct debit",
  "ZZZ": "Mutually defined",
};

/** Validates EU VAT Identifier prefix & basic alphanumeric structure (BR-CO-09) */
export function isValidVatIdFormat(vatId: string): boolean {
  const clean = vatId.replace(/[\s.-]+/g, "").toUpperCase();
  // ISO 3166-1 alpha-2 prefix (or EL for Greece / XI for Northern Ireland) + 2..13 alphanumeric chars
  if (!/^(?:[A-Z]{2})[A-Z0-9]{2,13}$/.test(clean)) return false;
  const prefix = clean.slice(0, 2);
  if (clean.startsWith(prefix, 2)) return false;
  return prefix === "EL" || prefix === "XI" || ISO_3166_COUNTRIES.has(prefix);
}

// EAS list from KoSIT XRechnung 3.0.2 EN16931-UBL-validation.xsl (BR-CL-25).
export const ELECTRONIC_ADDRESS_SCHEMES = new Set(
  "0002 0007 0009 0037 0060 0088 0096 0097 0106 0130 0135 0142 0147 0151 0154 0158 0170 0177 0183 0184 0188 0190 0191 0192 0193 0194 0195 0196 0198 0199 0200 0201 0202 0203 0204 0205 0208 0209 0210 0211 0212 0213 0215 0216 0217 0218 0219 0220 0221 0225 0230 0235 0240 0244 0242 0245 0246 0248 9910 9913 9914 9915 9918 9919 9920 9922 9923 9924 9925 9926 9927 9928 9929 9930 9931 9932 9933 9934 9935 9936 9937 9938 9939 9940 9941 9942 9943 9944 9945 9946 9947 9948 9949 9950 9951 9952 9953 9957 9959 AN AQ AS AU EM".split(" ")
);
