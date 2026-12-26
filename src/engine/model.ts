import { computeLineNetCentsExact, computeVatCentsExact, fmtDecimal, fmtPrice, parseExactDecimal } from "./decimal";

/**
 * Canonical EN 16931 Semantic Data Model (CEN/TC 434)
 * Covers Factur-X 1.0.07 (EN 16931 profile), XRechnung 3.0, and Peppol BIS Billing 3.0.
 */

export type InvoiceProfile = "EN16931" | "FACTUR-X" | "XRECHNUNG" | "PEPPOL-BIS-3";

export const specificationIds: Record<InvoiceProfile, string> = {
  EN16931: "urn:cen.eu:en16931:2017",
  "FACTUR-X": "urn:cen.eu:en16931:2017",
  XRECHNUNG: "urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0",
  "PEPPOL-BIS-3": "urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0",
};

/** BT-3: UNTDID 1001 Invoice type codes */
export type InvoiceTypeCode = "380" | "381" | "384" | "389";

/** BT-151 / BT-118: UNCL 5305 Duty or tax or fee category code */
export type TaxCategoryCode =
  | "S"  // Standard rate
  | "Z"  // Zero rated goods
  | "E"  // Exempt from tax
  | "AE" // VAT Reverse Charge
  | "K"  // VAT exempt for EEA intra-community supply
  | "G"  // Free export item, tax not charged
  | "O"; // Services outside scope of tax

export interface PostalAddress {
  /** BT-35 / BT-50: Address line 1 */
  line1?: string;
  /** BT-36 / BT-51: Address line 2 */
  line2?: string;
  /** BT-37 / BT-52: City */
  city?: string;
  /** BT-38 / BT-53: Post code */
  postalCode?: string;
  /** BT-39 / BT-54: Country subdivision */
  subdivision?: string;
  /** BT-40 / BT-55: Country code (ISO 3166-1 alpha-2) */
  countryCode: string;
}

export interface PartyContact {
  /** BT-41 / BT-56: Contact point name */
  name?: string;
  /** BT-42 / BT-57: Contact telephone number */
  phone?: string;
  /** BT-43 / BT-58: Contact email address */
  email?: string;
}

export interface SellerParty {
  /** BT-27: Seller name */
  name: string;
  /** BT-28: Seller trading name */
  tradingName?: string;
  /** BT-30: Seller legal registration identifier (e.g. SIRET, HRB) */
  legalRegistrationId?: string;
  /** BT-30-1: Scheme identifier (e.g. "0002" for French SIREN/SIRET) */
  legalRegistrationScheme?: string;
  /** BT-31: Seller VAT identifier (ISO-2 prefix + VAT number) */
  vatId?: string;
  /** BT-32: Seller tax registration identifier (local tax number / Steuernummer) */
  taxRegistrationId?: string;
  /** BT-34: Seller electronic address (Peppol endpoint) */
  endpointId?: string;
  /** BT-34-1: Electronic address scheme (EAS, e.g. "EM", "0009", "9930") */
  endpointScheme?: string;
  /** BG-5: Seller postal address */
  address: PostalAddress;
  /** BG-6: Seller contact (mandatory for XRechnung BR-DE-2) */
  contact?: PartyContact;
}

export interface BuyerParty {
  /** BT-44: Buyer name */
  name: string;
  /** BT-45: Buyer trading name */
  tradingName?: string;
  /** BT-47: Buyer legal registration identifier (e.g. Chorus Pro SIRET) */
  legalRegistrationId?: string;
  /** BT-47-1: Scheme identifier (e.g. "0002") */
  legalRegistrationScheme?: string;
  /** BT-48: Buyer VAT identifier */
  vatId?: string;
  /** BT-49: Buyer electronic address (Peppol endpoint) */
  endpointId?: string;
  /** BT-49-1: Electronic address scheme (EAS) */
  endpointScheme?: string;
  electronicAddress?: string;
  electronicAddressScheme?: string;
  /** BG-8: Buyer postal address */
  address: PostalAddress;
  /** BG-9: Buyer contact */
  contact?: PartyContact;
}

export function buyerEndpoint(buyer?: BuyerParty) {
  return buyer?.electronicAddress !== undefined
    ? { id: buyer.electronicAddress, scheme: buyer.electronicAddressScheme }
    : { id: buyer?.endpointId, scheme: buyer?.endpointScheme };
}

export interface PaymentInstructions {
  /** BT-81: Payment means type code (UNTDID 4461, e.g. "30" Credit transfer, "58" SEPA credit transfer) */
  meansCode?: string;
  /** BT-20: Payment terms text */
  paymentTerms?: string;
  /** BT-83: Remittance information / structured payment reference */
  remittanceInformation?: string;
  /** BT-84: Payment account identifier (IBAN) */
  iban?: string;
  /** BT-85: Payment account name */
  accountName?: string;
  /** BT-86: Payment service provider identifier (BIC / SWIFT) */
  bic?: string;
}

export interface DocumentAllowanceCharge {
  /** false = BG-20 Allowance (discount), true = BG-21 Charge (surcharge) */
  isCharge: boolean;
  /** BT-92 / BT-99: Amount (net, 2 decimals) */
  amount: number;
  /** BT-97 / BT-104: Reason text */
  reason: string;
  /** BT-95 / BT-102: Tax category code */
  taxCategory: TaxCategoryCode;
  /** BT-96 / BT-103: Tax rate percentage */
  taxPercent?: number;
}

export interface SellerTaxRepresentative {
  /** BT-62: Seller tax representative name (BR-18) */
  name?: string;
  /** BT-63: Seller tax representative VAT identifier (BR-56) */
  vatId?: string;
  /** BG-12: Seller tax representative postal address (BR-19 / BR-20) */
  address?: PostalAddress;
}

export interface InvoicingPeriod {
  /** BT-73: Invoicing period start date (YYYY-MM-DD) */
  startDate?: string;
  /** BT-74: Invoicing period end date (YYYY-MM-DD) */
  endDate?: string;
}

export interface DeliveryInformation {
  /** BT-72: Actual delivery date (YYYY-MM-DD) */
  actualDeliveryDate?: string;
  /** BT-80: Deliver-to country code (ISO 3166-1 alpha-2, distinct from buyer BT-55) */
  countryCode?: string;
  /** BG-14: Invoicing period */
  invoicingPeriod?: InvoicingPeriod;
}

export interface ReviewItem {
  code: string;
  fieldPath: string;
  message: string;
  options?: string[];
}

export interface SourceXmlNegativeAdjustment {
  ruleId: "BR-41" | "BR-42";
  btCode: "BT-136" | "BT-141";
  fieldPath: string;
  amount: number;
  message: string;
}

export interface SourceXmlDiagnostics {
  emptyElements: string[];
  currencyMismatch?: string;
  namespaceError?: string;
  duplicateTotals?: string[];
  negativeLineAdjustments?: SourceXmlNegativeAdjustment[];
}

export type InvoiceVerificationStatus = "FAILED" | "REVIEW_REQUIRED" | "INTERNAL_CHECKS_PASSED";

export interface InvoiceLine {
  /** BT-126: Invoice line identifier */
  id: string;
  /** BT-153: Item name */
  name: string;
  /** BT-154: Item description */
  description?: string;
  /** BT-155: Seller's item identifier */
  sellerItemId?: string;
  /** BT-129: Invoiced quantity */
  quantity: number;
  /** BT-130: Invoiced quantity unit of measure code (UN/ECE Rec 20 / Rec 21) */
  unitCode: string;
  /** BT-146: Item net price (must be >= 0 per BR-27) */
  unitPrice: number;
  /** BT-149: Item price base quantity (defaults to 1 when omitted) */
  priceBaseQuantity?: number;
  /** BT-150: Item price base quantity unit of measure code */
  priceBaseUnitCode?: string;
  /** BT-136: Line allowance amount (optional discount) */
  allowanceAmount?: number;
  /** BT-141: Line charge amount (optional surcharge) */
  chargeAmount?: number;
  /** BT-131: Invoice line net amount (2 decimals) */
  lineNetAmount: number;
  /** BT-151: Invoiced item VAT category code (may be empty/undefined when source is ambiguous) */
  taxCategory: TaxCategoryCode | "";
  /** BT-152: Invoiced item VAT rate percentage (undefined when absent, e.g. category O) */
  taxPercent?: number;
}

export interface VatBreakdown {
  /** BT-118: VAT category code */
  taxCategory: TaxCategoryCode;
  /** BT-119: VAT category rate percentage (omitted for category O) */
  taxPercent?: number;
  /** BT-116: VAT category taxable amount (2 decimals) */
  taxableAmount: number;
  /** BT-117: VAT category tax amount (2 decimals) */
  taxAmount: number;
  /** BT-120: VAT exemption reason text */
  exemptionReason?: string;
  /** BT-121: VAT exemption reason code */
  exemptionReasonCode?: string;
}

export interface DocumentTotals {
  /** BT-106: Sum of Invoice line net amount */
  sumOfLineNetAmounts: number;
  /** BT-107: Sum of allowances on document level */
  allowancesTotal?: number;
  /** BT-108: Sum of charges on document level */
  chargesTotal?: number;
  /** BT-109: Invoice total amount without VAT */
  taxExclusiveAmount: number;
  /** BT-110: Invoice total VAT amount */
  taxTotalAmount: number;
  /** BT-112: Invoice total amount with VAT */
  taxInclusiveAmount: number;
  /** BT-113: Paid amount (prepaid) */
  prepaidAmount?: number;
  /** BT-114: Rounding amount */
  roundingAmount?: number;
  /** BT-115: Amount due for payment */
  payableAmount: number;
}

export interface EN16931Invoice {
  /** Target validation & compilation profile */
  profile?: InvoiceProfile;
  /** Original XML BT-24, including an empty string when the identifier was absent. */
  sourceCustomizationId?: string;
  /** BT-1: Invoice number */
  invoiceNumber: string;
  /** BT-2: Invoice issue date (YYYY-MM-DD) */
  issueDate: string;
  /** BT-9: Payment due date (YYYY-MM-DD) */
  dueDate?: string;
  /** BT-72: Actual delivery date (YYYY-MM-DD) */
  actualDeliveryDate?: string;
  /** BG-13 / BG-14 / BT-80: Delivery information & invoicing period */
  delivery?: DeliveryInformation;
  /** BG-11: Seller tax representative party (BT-62, BT-63, BG-12) */
  sellerTaxRepresentative?: SellerTaxRepresentative;
  /** Unresolved material commercial review items (forces REVIEW_REQUIRED status) */
  reviewItems?: ReviewItem[];
  /** Source-level XML diagnostics preserved before normalization */
  sourceDiagnostics?: SourceXmlDiagnostics;
  /** BT-3: Invoice type code ("380" Commercial invoice, "381" Credit note) */
  typeCode: InvoiceTypeCode;
  /** BT-5: Invoice currency code (ISO 4217) */
  currencyCode: string;
  /** BT-10: Buyer reference / German Leitweg-ID / Chorus Pro service code */
  buyerReference?: string;
  /** BT-13: Purchase order reference */
  orderReference?: string;
  /** BT-22: Document level notes */
  notes?: string[];
  /** BG-4: Seller */
  seller: SellerParty;
  /** BG-7: Buyer */
  buyer: BuyerParty;
  /** BG-16: Payment instructions */
  payment: PaymentInstructions;
  /** BG-25: Invoice lines */
  lines: InvoiceLine[];
  /** BG-20 / BG-21: Document level allowances & charges */
  allowancesCharges?: DocumentAllowanceCharge[];
  /** BG-23: VAT breakdown */
  taxBreakdown: VatBreakdown[];
  /** BG-22: Document totals */
  totals: DocumentTotals;
}

export type ValidationSeverity = "ERROR" | "WARNING";

export interface ValidationIssue {
  /** Exact EN 16931 / XRechnung / Peppol rule identifier, e.g. "BR-CO-15", "BR-DE-15" */
  ruleId: string;
  /** Business Term or Business Group identifier, e.g. "BT-112", "BT-84" */
  btCode: string;
  /** JSON path to offending field */
  fieldPath: string;
  /** Severity level */
  severity: ValidationSeverity;
  /** Plain-English explanation of what failed and why */
  message: string;
  /** Deterministic, copy-ready fix suggestion */
  fixSuggestion: string;
  /** Source mapping guidance when the business term needs user input. */
  remediation?: string;
  /** Expected value when deterministic arithmetic or normalization knows the exact target */
  expectedValue?: string | number;
  /** Actual observed value */
  actualValue?: string | number;
}

export interface ValidationReport {
  valid: boolean;
  status?: InvoiceVerificationStatus;
  profile: InvoiceProfile;
  rulesChecked: number;
  passedRules: string[];
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  reviewItems?: ReviewItem[];
  checkedAt: string;
}

export function computeInvoiceStatus(
  validation: Pick<ValidationReport, "errors">,
  reviewItems?: ReviewItem[]
): InvoiceVerificationStatus {
  if (validation.errors.length > 0) return "FAILED";
  if (reviewItems && reviewItems.length > 0) return "REVIEW_REQUIRED";
  return "INTERNAL_CHECKS_PASSED";
}

/**
 * Commercial half-up rounding to 2 decimal places (EN 16931 §6.1 penny arithmetic).
 * Uses integer-scaled epsilon compensation to eliminate IEEE-754 float drift (e.g. 1.005 -> 1.01).
 */
export function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const sign = value < 0 ? -1 : 1;
  const abs = Math.abs(value);
  return (sign * Math.round((abs + 1e-12) * 100)) / 100;
}

/** Exact integer minor-unit (cent) conversion using commercial half-up rounding. */
export function toCents(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const sign = value < 0 ? -1 : 1;
  const abs = Math.abs(value);
  return sign * Math.round((abs + 1e-12) * 100);
}

/** Convert integer cents back to a 2-decimal major-unit number. */
export function fromCents(cents: number): number {
  if (!Number.isFinite(cents)) return 0;
  return Math.round(cents) / 100;
}

/** Format a number deterministically with 2 decimal places for XML output */
export function fmt2(value: number): string {
  return round2(value).toFixed(2);
}

/** Format quantity/price losslessly up to 8 decimal places trimming trailing zeros */
export function fmtQty(value: number | undefined): string {
  if (value === undefined) return "";
  if (!Number.isFinite(value)) return "0";
  return fmtDecimal(value);
}

export { fmtPrice, computeLineNetCentsExact, parseExactDecimal };

/**
 * Deterministically recomputes line net amounts, VAT breakdown (BG-23), and document totals (BG-22)
 * from line quantities, unit prices, priceBaseQuantity (BT-149), allowances/charges, and prepaid amounts.
 * Uses exact BigInt rational arithmetic so BR-CO-10..BR-CO-17 and BR-S-08..BR-S-09 hold without float drift.
 * Never fabricates a missing taxCategory (preserves empty taxCategory for REVIEW_REQUIRED).
 */
export function recalculateInvoiceTotals(invoice: EN16931Invoice): EN16931Invoice {
  const clone: EN16931Invoice = structuredClone(invoice);

  const lines = clone.lines.map((line, idx) => {
    const qty = Number(line.quantity) || 0;
    const price = Number(line.unitPrice) || 0;
    const baseQty = line.priceBaseQuantity !== undefined ? Number(line.priceBaseQuantity) : undefined;
    const allowanceCents = toCents(Number(line.allowanceAmount) || 0);
    const chargeCents = toCents(Number(line.chargeAmount) || 0);
    const allowance = fromCents(allowanceCents);
    const charge = fromCents(chargeCents);
    const exact = computeLineNetCentsExact({
      quantity: qty,
      unitPrice: price,
      priceBaseQuantity: baseQty && baseQty > 0 ? baseQty : 1,
      allowanceAmount: allowance,
      chargeAmount: charge,
    });
    const lineNetCents = exact.ok
      ? exact.cents
      : toCents((qty * price) / (baseQty && baseQty > 0 ? baseQty : 1)) - allowanceCents + chargeCents;
    const lineNetAmount = fromCents(lineNetCents);
    return {
      ...line,
      id: line.id?.trim() || String(idx + 1),
      quantity: qty,
      unitPrice: price,
      ...(baseQty !== undefined ? { priceBaseQuantity: baseQty } : {}),
      ...(allowance ? { allowanceAmount: allowance } : {}),
      ...(charge ? { chargeAmount: charge } : {}),
      lineNetAmount,
    };
  });
  clone.lines = lines;

  const sumLineCents = lines.reduce((acc, line) => acc + toCents(line.lineNetAmount), 0);
  const sumOfLineNetAmounts = fromCents(sumLineCents);

  const docItems = clone.allowancesCharges ?? [];
  const allowancesCents = docItems
    .filter((item) => !item.isCharge)
    .reduce((acc, item) => acc + toCents(Number(item.amount) || 0), 0);
  const chargesCents = docItems
    .filter((item) => item.isCharge)
    .reduce((acc, item) => acc + toCents(Number(item.amount) || 0), 0);
  const allowancesTotal = fromCents(allowancesCents);
  const chargesTotal = fromCents(chargesCents);

  const taxMap = new Map<
    string,
    { category: TaxCategoryCode; percent?: number; taxableCents: number; exemptionReason?: string; exemptionReasonCode?: string }
  >();

  const canonicalRateKey = (pct: number | undefined): string => {
    if (pct === undefined || !Number.isFinite(pct)) return "NONE";
    return String(pct);
  };

  for (const line of lines) {
    const rawCat = String(line.taxCategory ?? "").trim().toUpperCase();
    if (!rawCat) continue; // Do NOT fabricate "S" when taxCategory is missing/ambiguous!
    const cat = rawCat as TaxCategoryCode;
    line.taxCategory = cat;
    // Preserve supplied taxPercent faithfully so validator catches contradictory category/rate pairs (R6-03)!
    const pct = line.taxPercent !== undefined && Number.isFinite(Number(line.taxPercent))
      ? Number(line.taxPercent)
      : undefined;
    const key = `${cat}:${canonicalRateKey(pct)}`;
    const existing = taxMap.get(key) ?? { category: cat, percent: pct, taxableCents: 0 };
    existing.taxableCents += toCents(line.lineNetAmount);
    taxMap.set(key, existing);
  }

  for (const ac of docItems) {
    const rawCat = String(ac.taxCategory ?? "").trim().toUpperCase();
    if (!rawCat) continue;
    const cat = rawCat as TaxCategoryCode;
    ac.taxCategory = cat;
    const pct = ac.taxPercent !== undefined && Number.isFinite(Number(ac.taxPercent))
      ? Number(ac.taxPercent)
      : undefined;
    const key = `${cat}:${canonicalRateKey(pct)}`;
    const existing = taxMap.get(key) ?? { category: cat, percent: pct, taxableCents: 0 };
    const deltaCents = ac.isCharge ? toCents(Number(ac.amount) || 0) : -toCents(Number(ac.amount) || 0);
    existing.taxableCents += deltaCents;
    taxMap.set(key, existing);
  }

  // Preserve any existing exemptionReason on matching categories
  const oldReasons = new Map<string, { reason?: string; code?: string }>();
  for (const tb of clone.taxBreakdown ?? []) {
    const pctKey = canonicalRateKey(tb.taxPercent);
    oldReasons.set(`${tb.taxCategory}:${pctKey}`, {
      reason: tb.exemptionReason,
      code: tb.exemptionReasonCode,
    });
  }

  // Deterministic permutation-invariant sort by (category, numeric percent descending)
  const sortedEntries = Array.from(taxMap.entries()).sort((a, b) => {
    const cCmp = a[1].category.localeCompare(b[1].category);
    if (cCmp !== 0) return cCmp;
    return (b[1].percent ?? -1) - (a[1].percent ?? -1);
  });

  const precisionReviews: ReviewItem[] = [];
  const taxBreakdown: VatBreakdown[] = sortedEntries.map(([key, bucket], bIdx) => {
    const taxableAmount = fromCents(bucket.taxableCents);
    let taxAmount = 0;
    if (bucket.percent) {
      const vatRes = computeVatCentsExact(bucket.taxableCents, bucket.percent);
      if (vatRes.ok) {
        taxAmount = fromCents(vatRes.cents);
      } else {
        taxAmount = round2((taxableAmount * bucket.percent) / 100);
        precisionReviews.push({
          code: "PRECISION_EXCEEDED",
          fieldPath: `taxBreakdown[${bIdx}].taxPercent`,
          message: vatRes.reason,
        });
      }
    }
    const prev = oldReasons.get(key);
    // Never invent statutory VAT exemption reasons during recalculation; preserve only supplied legal text.
    return {
      taxCategory: bucket.category,
      ...(bucket.percent !== undefined ? { taxPercent: bucket.percent } : {}),
      taxableAmount,
      taxAmount,
      ...(prev?.reason ? { exemptionReason: prev.reason } : {}),
      ...(prev?.code ? { exemptionReasonCode: prev.code } : {}),
    };
  });
  clone.taxBreakdown = taxBreakdown;
  if (precisionReviews.length > 0) {
    const existingKeys = new Set((clone.reviewItems ?? []).map((r) => `${r.code}:${r.fieldPath}`));
    const merged = [...(clone.reviewItems ?? [])];
    for (const pr of precisionReviews) {
      if (!existingKeys.has(`${pr.code}:${pr.fieldPath}`)) merged.push(pr);
    }
    clone.reviewItems = merged;
  }

  const taxExclusiveCents = sumLineCents - allowancesCents + chargesCents;
  const taxTotalCents = taxBreakdown.reduce((acc, tb) => acc + toCents(tb.taxAmount), 0);
  const taxInclusiveCents = taxExclusiveCents + taxTotalCents;
  const prepaidCents = toCents(Number(clone.totals?.prepaidAmount) || 0);
  const roundingCents = toCents(Number(clone.totals?.roundingAmount) || 0);
  const payableCents = taxInclusiveCents - prepaidCents + roundingCents;

  const taxExclusiveAmount = fromCents(taxExclusiveCents);
  const taxTotalAmount = fromCents(taxTotalCents);
  const taxInclusiveAmount = fromCents(taxInclusiveCents);
  const prepaidAmount = fromCents(prepaidCents);
  const roundingAmount = fromCents(roundingCents);
  const payableAmount = fromCents(payableCents);

  clone.totals = {
    sumOfLineNetAmounts,
    ...(allowancesTotal ? { allowancesTotal } : {}),
    ...(chargesTotal ? { chargesTotal } : {}),
    taxExclusiveAmount,
    taxTotalAmount,
    taxInclusiveAmount,
    ...(prepaidAmount ? { prepaidAmount } : {}),
    ...(roundingAmount ? { roundingAmount } : {}),
    payableAmount,
  };

  return clone;
}
