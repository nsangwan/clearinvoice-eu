import {
  extractPartyName,
  invoiceNumberOf,
  paymentIban,
  issueDateOf,
  safeJsonParse,
  sellerIdentifiers,
  sanitizePlainValue,
  unixDate,
  unwrapInvoice,
} from "../engine/normalize";
import {
  buyerEndpoint,
  DocumentAllowanceCharge,
  EN16931Invoice,
  InvoiceLine,
  InvoiceProfile,
  InvoiceTypeCode,
  ReviewItem,
  TaxCategoryCode,
  ValidationIssue,
  ValidationReport,
  recalculateInvoiceTotals,
  round2,
  toCents,
} from "../engine/model";
import { mapSingleCsvInvoice } from "../engine/csv";
import {
  normalizeCountryCode,
  normalizeUnitCode,
} from "../engine/codes";
import { parseExactDecimal } from "../engine/decimal";
import {
  AI_PER_CALL_BUDGET,
  AI_USER_MESSAGE_MAX_BYTES,
  sanitizeInvoiceProfile,
  truncateUtf8Bytes,
  utf8ByteLength,
} from "./budget";
import { validateInvoice } from "../engine/validator";
import { parseXmlToInvoice } from "../engine/xml-parser";
import { numeric, prestashopInput, vendorInput, VendorKind } from "./vendors";

export const WORKERS_AI_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";

export interface VerificationTurnTrace {
  turn: number;
  strategy: "heuristic-parse" | "workers-ai-extract" | "deterministic-self-repair" | "workers-ai-self-repair";
  valid: boolean;
  errorCount: number;
  fixedRules: string[];
  remainingRules: string[];
  notes: string;
}

export interface HumanInputGap {
  fieldPath: string;
  btCode: string;
  ruleId: string;
  reason: string;
  howToProvide: string;
}

export interface MapInvoiceResult {
  invoice: EN16931Invoice;
  originalInvoice?: EN16931Invoice;
  validation: ValidationReport;
  sourceKind: VendorKind | "stripe-json" | "shopify-json" | "erp-json" | "xml" | "csv" | "plain-text" | "pdf-text";
  usedWorkersAi: boolean;
  aiAttempted?: boolean;
  aiCallFailed?: boolean;
  aiTokensUsed: number;
  turnsExecuted: number;
  verificationTurns: VerificationTurnTrace[];
  humanInputGaps: HumanInputGap[];
}

export interface MapInvoiceOptions {
  profile?: InvoiceProfile;
  ai?: Ai;
  allowAi?: boolean;
  autoRepairXmlMath?: boolean;
}

function toIsoDate(raw: unknown): string {
  if (typeof raw === "number") return unixDate(raw);
  if (typeof raw === "string" && raw.trim()) {
    const s = raw.trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
    if (/^\d{10}$/.test(s)) return new Date(Number(s) * 1000).toISOString().slice(0, 10);
    // DD/MM/YYYY or DD.MM.YYYY
    const dmy = /^(\d{2})[./-](\d{2})[./-](\d{4})$/.exec(s);
    if (dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
    const parsed = Date.parse(s);
    if (!Number.isNaN(parsed)) return new Date(parsed).toISOString().slice(0, 10);
  }
  return "";
}

function shopifyRate(value: unknown) {
  const rate = numeric(value);
  return rate === undefined ? undefined : round2(rate <= 1 ? rate * 100 : rate);
}

const sellerKeys = [
  "seller", "supplier", "vendor", "from", "merchant", "sender", "biller", "provider",
  "vendeur", "verkaeufer", "verkäufer",
  "seller.name", "supplier.name", "vendor.name",
  "sellerName", "seller_name", "sellerLegalName", "seller_legal_name",
  "supplierName", "supplier_name", "supplierLegalName", "supplier_legal_name",
  "vendorName", "vendor_name",
  "merchantName", "merchant_name", "issuerName", "issuer_name", "issuer", "accountName", "account_name",
  "fromName", "from_name", "companyName", "company_name", "company", "businessName", "business_name",
  "senderName", "sender_name", "billerName", "biller_name", "providerName", "provider_name",
  "BT-27", "bt27", "BT27", "bt_27", "bt-27", "BT_27",
];
const buyerKeys = [
  "buyer", "customer", "client", "to", "acheteur", "kaeufer", "käufer",
  "buyerName", "buyer_name", "buyerLegalName", "buyer_legal_name",
  "customerName", "customer_name", "customerLegalName", "customer_legal_name",
  "clientName", "client_name",
  "recipientName", "recipient_name", "recipient", "billTo", "bill_to", "toName", "to_name",
  "buyerCompany", "buyer_company", "customerCompany", "customer_company",
  "BT-44", "bt44", "BT44", "bt_44", "bt-44", "BT_44",
];

function firstNonBlank(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

// Never replace an invalid explicit identifier with a more convenient alias.
function identifier(...values: unknown[]): string {
  for (const value of values) {
    if (value == null || (typeof value === "string" && !value.trim())) continue;
    if (typeof value === "string") return value;
    if (typeof value === "object" && "value" in value && typeof value.value === "string") return value.value;
    return ""; // Objects, arrays and flags are not identifiers.
  }
  return "";
}

function partyName(source: Record<string, any>, keys: string[], role: "seller" | "buyer"): string {
  for (const key of keys) {
    const name = extractPartyName(source[key], role);
    if (name) return name;
  }
  return "";
}

/**
 * Deterministic mapper for messy Stripe Invoice JSON objects (`object: "invoice"` or Stripe-shaped fields).
 */
function mapStripeJson(obj: Record<string, any>, profile: InvoiceProfile): EN16931Invoice {
  const currencyCode = String(obj.currency ?? "EUR").trim().toUpperCase();
  const sellerCountry = normalizeCountryCode(
    obj.account_country ?? obj.seller?.country ?? obj.merchant?.country
  );
  const buyerAddr = obj.customer_address ?? obj.shipping?.address ?? obj.billing_address ?? {};
  const buyerCountry = normalizeCountryCode(buyerAddr.country ?? obj.customer_country);

  // Extract VAT IDs from Stripe customer_tax_ids / account_tax_ids
  let sellerVatId: string | undefined = obj.account_vat_id ?? obj.seller_vat_id ?? obj.metadata?.seller_vat_id;
  if (!sellerVatId && Array.isArray(obj.account_tax_ids) && obj.account_tax_ids[0]) {
    const first = obj.account_tax_ids[0];
    sellerVatId = typeof first === "string" ? first : first?.value;
  }

  const { vatId, ...registrations } = sellerIdentifiers(obj, obj.seller ?? obj.merchant);
  sellerVatId = identifier(sellerVatId, vatId);
  const siret = identifier(obj.metadata?.seller_siret);

  let buyerVatId: string | undefined = obj.customer_vat_id ?? obj.metadata?.buyer_vat_id;
  if (!buyerVatId && Array.isArray(obj.customer_tax_ids) && obj.customer_tax_ids[0]) {
    const first = obj.customer_tax_ids[0];
    buyerVatId = typeof first === "string" ? first : first?.value;
  }

  const defaultTaxRate = numeric(obj.default_tax_rates?.[0]?.percentage ?? obj.tax_percent)
    ?? (numeric(obj.tax) !== undefined && Number(obj.subtotal) > 0
      ? round2((Number(obj.tax) / Number(obj.subtotal)) * 100) : undefined);

  const rawLines: any[] = Array.isArray(obj.lines?.data)
    ? obj.lines.data
    : Array.isArray(obj.lines)
    ? obj.lines
    : [];

  const reviewItems: ReviewItem[] = [];
  const lines: InvoiceLine[] = rawLines.map((item: any, idx: number) => {
    const rawQty = numeric(item.quantity);
    const qty = rawQty !== undefined ? rawQty : 1;
    // Preserve exact fractional Stripe unit_amount_decimal without premature 2-decimal rounding,
    // and never clamp negative prices to 0 (preserve for BR-27 / human review).
    const rawUnitCents =
      item.price?.unit_amount_decimal ??
      item.unit_amount_decimal ??
      item.price?.unit_amount ??
      item.unit_amount ??
      (item.amount !== undefined && qty !== 0 ? Number(item.amount) / qty : 0);
    // Exact lexical minor-unit (/ 100) shift BEFORE numeric conversion to avoid both precision loss
    // and IEEE-754 artifacts like 0.07 / 100 === 0.0007000000000000001 (R7-04)!
    let unitPrice: number;
    if (typeof rawUnitCents === "string" && rawUnitCents.trim()) {
      const cleanStr = rawUnitCents.trim();
      const dm = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(cleanStr);
      if (dm) {
        const sign = dm[1] === "-" ? "-" : "";
        const intPart = dm[2];
        const fracPart = dm[3] ?? "";
        const paddedInt = intPart.padStart(3, "0");
        const shiftedInt = paddedInt.slice(0, -2).replace(/^0+(?=\d)/, "") || "0";
        const shiftedFrac = (paddedInt.slice(-2) + fracPart).replace(/0+$/, "");
        const shiftedStr = shiftedFrac ? `${sign}${shiftedInt}.${shiftedFrac}` : `${sign}${shiftedInt}`;
        const prec = parseExactDecimal(shiftedStr);
        if (!prec.ok) {
          reviewItems.push({
            code: "PRECISION_EXCEEDED",
            fieldPath: `lines[${idx}].unitPrice`,
            message: `Stripe line ${idx + 1} unit_amount_decimal '${cleanStr}' exceeds 8 decimal places in major currency units.`,
          });
        }
        unitPrice = Number(shiftedStr);
      } else {
        if (!parseExactDecimal(cleanStr).ok) {
          reviewItems.push({
            code: "PRECISION_EXCEEDED",
            fieldPath: `lines[${idx}].unitPrice`,
            message: `Stripe line ${idx + 1} unit_amount_decimal '${cleanStr}' has unsupported decimal syntax or precision.`,
          });
        }
        unitPrice = Number(cleanStr) / 100;
      }
    } else {
      unitPrice = Number(rawUnitCents) / 100;
    }
    const rawUnitName =
      item.price?.transform_quantity?.divide_by_label ??
      item.price?.metadata?.unit ??
      item.metadata?.unit ??
      item.unit ??
      (/\bhours?\b/i.test(String(item.description ?? "")) ? "hours" : "C62");
    const unitCode = normalizeUnitCode(rawUnitName);
    const linePct = numeric(item.tax_rates?.[0]?.percentage) ?? defaultTaxRate;
    const explicitCat = String(item.metadata?.tax_category ?? "").trim().toUpperCase();
    let taxCategory: TaxCategoryCode | "" = "";
    if (["S", "Z", "E", "AE", "K", "G", "O"].includes(explicitCat)) {
      taxCategory = explicitCat as TaxCategoryCode;
    } else if (linePct === 0) {
      reviewItems.push({
        code: "AMBIGUOUS_ZERO_VAT",
        fieldPath: `lines[${idx}].taxCategory`,
        message: `Stripe line ${idx + 1} has 0% tax without an explicit VAT category. Confirm Z, E, AE, K, G, or O.`,
        options: ["Z", "E", "AE", "K", "G", "O"],
      });
    } else {
      taxCategory = "S";
    }

    return {
      id: String(idx + 1),
      name: String(item.description ?? item.price?.nickname ?? `Item ${idx + 1}`).trim(),
      quantity: qty,
      unitCode,
      unitPrice,
      lineNetAmount: round2(qty * unitPrice),
      taxCategory,
      ...(linePct !== undefined ? { taxPercent: linePct } : {}),
    };
  });

  const allowancesCharges: DocumentAllowanceCharge[] = [];
  // Sum ALL entries of total_discount_amounts (never drop discounts after index 0!)
  const discountCents = Array.isArray(obj.total_discount_amounts)
    ? obj.total_discount_amounts.reduce((sum: number, d: any) => sum + (Number(d?.amount ?? 0) || 0), 0)
    : Number(obj.discount_amount ?? 0) || 0;
  if (discountCents > 0) {
    const distinctLineRates = new Set(lines.map((l) => `${l.taxCategory}:${l.taxPercent ?? ""}`));
    const singleLine = distinctLineRates.size === 1 ? lines[0] : null;
    const singleValidStandard =
      singleLine && singleLine.taxCategory === "S" && Number(singleLine.taxPercent) > 0;
    if (!singleValidStandard) {
      reviewItems.push({
        code: "AMBIGUOUS_DISCOUNT_TAX",
        fieldPath: "allowancesCharges[0].taxCategory",
        message: "Document-level Stripe discount tax allocation across VAT categories cannot be determined automatically. Confirm discount VAT category and rate.",
      });
    }
    const discCat: TaxCategoryCode = singleValidStandard
      ? "S"
      : defaultTaxRate !== undefined && defaultTaxRate > 0
      ? "S"
      : "Z";
    const discPct = singleValidStandard
      ? singleLine!.taxPercent!
      : discCat === "S"
      ? defaultTaxRate!
      : 0;
    allowancesCharges.push({
      isCharge: false,
      amount: round2(discountCents / 100),
      reason: String(obj.discount?.coupon?.name ?? "Promotional discount"),
      taxCategory: discCat,
      taxPercent: discPct,
    });
  }

  const iban = identifier(obj.payment_settings?.iban, obj.metadata?.iban, paymentIban(obj, obj.seller ?? obj.merchant ?? {}));
  const prepaidCents = Number(obj.amount_paid ?? 0) || 0;

  const base: EN16931Invoice = {
    profile,
    invoiceNumber: invoiceNumberOf({ ...obj, id: undefined }),
    issueDate: toIsoDate(obj.created ?? issueDateOf(obj)),
    ...(obj.due_date ? { dueDate: toIsoDate(obj.due_date) } : {}),
    typeCode: "380",
    currencyCode,
    ...(obj.metadata?.buyer_reference || obj.metadata?.leitweg_id
      ? { buyerReference: String(obj.metadata.buyer_reference ?? obj.metadata.leitweg_id) }
      : {}),
    ...(obj.metadata?.po_number ? { orderReference: String(obj.metadata.po_number) } : {}),
    seller: {
      name: firstNonBlank(obj.account_name, obj.seller_name, obj.merchant_name) ||
        partyName(obj, sellerKeys, "seller"),
      ...registrations,
      ...(sellerVatId ? { vatId: sellerVatId } : {}),
      ...(siret && !registrations.legalRegistrationId
        ? { legalRegistrationId: siret, legalRegistrationScheme: "0002" }
        : {}),
      ...(obj.seller_email || obj.account_email
        ? { endpointId: String(obj.seller_email ?? obj.account_email), endpointScheme: "EM" }
        : {}),
      address: {
        ...(obj.account_address?.line1 ? { line1: String(obj.account_address.line1) } : {}),
        ...(obj.account_address?.city ? { city: String(obj.account_address.city) } : {}),
        ...(obj.account_address?.postal_code
          ? { postalCode: String(obj.account_address.postal_code) }
          : {}),
        countryCode: sellerCountry,
      },
      ...(obj.account_email || obj.account_phone || obj.metadata?.seller_contact
        ? {
            contact: {
              name: String(obj.metadata?.seller_contact ?? obj.account_name ?? "Billing Desk"),
              ...(obj.account_phone ? { phone: String(obj.account_phone) } : {}),
              ...(obj.account_email ? { email: String(obj.account_email) } : {}),
            },
          }
        : {}),
    },
    buyer: {
      name: firstNonBlank(obj.customer_name) ||
        // Expand the Stripe customer ID to obtain the party name.
        partyName({ ...obj, customer: typeof obj.customer === "string" ? undefined : obj.customer }, buyerKeys, "buyer"),
      ...(buyerVatId ? { vatId: String(buyerVatId).replace(/\s+/g, "").toUpperCase() } : {}),
      ...(obj.metadata?.buyer_siret
        ? { legalRegistrationId: String(obj.metadata.buyer_siret), legalRegistrationScheme: "0002" }
        : {}),
      ...(obj.customer_email
        ? { endpointId: String(obj.customer_email), endpointScheme: "EM" }
        : {}),
      address: {
        ...(buyerAddr.line1 ? { line1: String(buyerAddr.line1) } : {}),
        ...(buyerAddr.line2 ? { line2: String(buyerAddr.line2) } : {}),
        ...(buyerAddr.city ? { city: String(buyerAddr.city) } : {}),
        ...(buyerAddr.postal_code ? { postalCode: String(buyerAddr.postal_code) } : {}),
        countryCode: buyerCountry,
      },
    },
    payment: {
      meansCode: iban ? "58" : "48",
      ...(obj.due_date
        ? { paymentTerms: `Due by ${toIsoDate(obj.due_date)}` }
        : obj.metadata?.payment_terms
        ? { paymentTerms: String(obj.metadata.payment_terms) }
        : {}),
      ...(iban ? { iban } : {}),
      ...(obj.metadata?.bic ? { bic: String(obj.metadata.bic).toUpperCase() } : {}),
    },
    lines,
    ...(reviewItems.length ? { reviewItems } : {}),
    ...(allowancesCharges.length ? { allowancesCharges } : {}),
    taxBreakdown: [],
    totals: {
      sumOfLineNetAmounts: 0,
      taxExclusiveAmount: 0,
      taxTotalAmount: 0,
      taxInclusiveAmount: 0,
      ...(prepaidCents > 0 ? { prepaidAmount: round2(prepaidCents / 100) } : {}),
      payableAmount: 0,
    },
  };

  const stripeResult = recalculateInvoiceTotals(base);
  if (obj.total !== undefined && obj.total !== null && Number.isFinite(Number(obj.total))) {
    const expectedTotalCents = Math.round(Number(obj.total));
    const computedTotalCents = Math.round(stripeResult.totals.taxInclusiveAmount * 100);
    if (Math.abs(computedTotalCents - expectedTotalCents) >= 1) {
      stripeResult.reviewItems = [
        ...(stripeResult.reviewItems ?? []),
        {
          code: "STRIPE_TOTAL_MISMATCH",
          fieldPath: "totals.taxInclusiveAmount",
          message: `Mapped gross total (${stripeResult.totals.taxInclusiveAmount.toFixed(2)}) differs from Stripe invoice total (${(expectedTotalCents / 100).toFixed(2)}). Confirm discounts or tax lines before export.`,
        },
      ];
    }
  }
  return stripeResult;
}

/**
 * Deterministic mapper for Shopify B2B Order JSON (`line_items`, `billing_address`, `tax_lines`, `shipping_lines`).
 */
function mapShopifyJson(obj: Record<string, any>, profile: InvoiceProfile): EN16931Invoice {
  const currencyCode = String(obj.currency ?? obj.presentment_currency ?? "EUR")
    .trim()
    .toUpperCase();
  const sellerObj = obj.shop ?? obj.seller ?? obj.vendor_details ?? {};
  const sellerCountry = normalizeCountryCode(sellerObj.country_code ?? sellerObj.country);
  const billing = obj.billing_address ?? obj.shipping_address ?? obj.customer?.default_address ?? {};
  const buyerCountry = normalizeCountryCode(
    billing.country_code ?? billing.country
  );

  const orderTaxRate = shopifyRate(obj.tax_lines?.[0]?.rate);
  const taxesIncluded = Boolean(obj.taxes_included);

  const gcdInt = (a: number, b: number): number => {
    let x = Math.abs(Math.round(a));
    let y = Math.abs(Math.round(b));
    while (y !== 0) {
      const t = y;
      y = x % y;
      x = t;
    }
    return x || 1;
  };

  let expectedSourceGrossCents = 0;
  const reviewItems: ReviewItem[] = [];
  const lines: InvoiceLine[] = (Array.isArray(obj.line_items) ? obj.line_items : []).map(
    (item: any, idx: number) => {
      const rawQtyVal = item.quantity;
      const qty =
        rawQtyVal === undefined || rawQtyVal === null || rawQtyVal === ""
          ? 1
          : Number.isFinite(Number(rawQtyVal))
          ? Number(rawQtyVal)
          : 1;
      if (qty <= 0) {
        reviewItems.push({
          code: "ZERO_OR_NEGATIVE_QUANTITY",
          fieldPath: `lines[${idx}].quantity`,
          message: `Shopify line ${idx + 1} has quantity ${qty}. Confirm whether this zero/refund line should be omitted or issued as a credit note.`,
        });
      }
      if (typeof rawQtyVal === "string" && rawQtyVal.trim() && !parseExactDecimal(rawQtyVal).ok) {
        reviewItems.push({
          code: "PRECISION_EXCEEDED",
          fieldPath: `lines[${idx}].quantity`,
          message: `Shopify line ${idx + 1} quantity '${rawQtyVal}' exceeds 8 decimal places.`,
        });
      }
      const rawPriceVal = item.price;
      if (typeof rawPriceVal === "string" && rawPriceVal.trim() && !parseExactDecimal(rawPriceVal).ok) {
        reviewItems.push({
          code: "PRECISION_EXCEEDED",
          fieldPath: `lines[${idx}].unitPrice`,
          message: `Shopify line ${idx + 1} price '${rawPriceVal}' exceeds 8 decimal places.`,
        });
      }
      const lineTaxRate = shopifyRate(item.tax_lines?.[0]?.rate) ?? orderTaxRate;
      const rawPrice = Number(rawPriceVal ?? 0) || 0;
      const discount = round2(Number(item.total_discount ?? 0));
      const unitCode = normalizeUnitCode(item.unit ?? item.fulfillment_unit ?? "pieces");
      let unitPrice = rawPrice;
      let priceBaseQuantity: number | undefined;
      let priceBaseUnitCode: string | undefined;

      if (taxesIncluded) {
        expectedSourceGrossCents += Math.round((qty * rawPrice - discount) * 100);
      }
      if (taxesIncluded && lineTaxRate !== undefined && lineTaxRate > 0) {
        // Exact rational net conversion: rawPrice * 10000 / ((100 + rate) * 100)
        // Reduces to exact priceBaseQuantity (e.g. 20% VAT -> unitPrice = rawPrice * 5, priceBaseQuantity = 6)
        const numScale = 10000;
        const denScale = Math.round((100 + lineTaxRate) * 100);
        const g = gcdInt(numScale, denScale);
        const mul = numScale / g;
        const base = denScale / g;
        unitPrice = Number((rawPrice * mul).toFixed(8));
        if (base > 1) {
          priceBaseQuantity = base;
          priceBaseUnitCode = unitCode;
        }
      }
      let taxCategory: TaxCategoryCode | "" = "";
      if (lineTaxRate === 0) {
        reviewItems.push({
          code: "AMBIGUOUS_ZERO_VAT",
          fieldPath: `lines[${idx}].taxCategory`,
          message: `Shopify line ${idx + 1} has 0% tax without an explicit VAT category. Confirm K (intra-EU), G (export), E, AE, or Z.`,
          options: ["K", "G", "Z", "E", "AE"],
        });
      } else {
        taxCategory = "S";
      }

      const lineNetAmount = round2(
        (qty * unitPrice) / (priceBaseQuantity ?? 1) - discount
      );

      return {
        id: String(idx + 1),
        name: String(item.title ?? item.name ?? `SKU-${idx + 1}`).trim(),
        ...(item.sku ? { sellerItemId: String(item.sku) } : {}),
        quantity: qty,
        unitCode,
        unitPrice,
        ...(priceBaseQuantity !== undefined ? { priceBaseQuantity, priceBaseUnitCode } : {}),
        ...(discount > 0 ? { allowanceAmount: discount } : {}),
        lineNetAmount,
        taxCategory,
        ...(taxCategory === "S" ? { taxPercent: lineTaxRate } : {}),
      };
    }
  );

  const allowancesCharges: DocumentAllowanceCharge[] = [];
  for (let sIdx = 0; sIdx < (Array.isArray(obj.shipping_lines) ? obj.shipping_lines.length : 0); sIdx++) {
    const ship = obj.shipping_lines[sIdx];
    const rawShipPrice = Number(ship.price ?? 0) || 0;
    if (rawShipPrice > 0) {
      const shipTaxRate = shopifyRate(ship.tax_lines?.[0]?.rate) ?? orderTaxRate;
      if (taxesIncluded) {
        expectedSourceGrossCents += Math.round(rawShipPrice * 100);
      }
      const amt =
        taxesIncluded && shipTaxRate !== undefined && shipTaxRate > 0
          ? round2(rawShipPrice / (1 + shipTaxRate / 100))
          : round2(rawShipPrice);
      let shipCat: TaxCategoryCode = "S";
      let shipPct: number | undefined = shipTaxRate;
      if (shipTaxRate === undefined || shipTaxRate === 0) {
        shipCat = "Z";
        shipPct = 0;
        reviewItems.push({
          code: "AMBIGUOUS_ZERO_VAT",
          fieldPath: `allowancesCharges[${sIdx}].taxCategory`,
          message: `Shopify shipping line ${sIdx + 1} has missing or 0% VAT rate without an explicit tax category. Confirm tax treatment before export.`,
          options: ["S", "K", "G", "Z", "E", "AE"],
        });
      }
      allowancesCharges.push({
        isCharge: true,
        amount: amt,
        reason: String(ship.title ?? "Freight & Shipping"),
        taxCategory: shipCat,
        taxPercent: shipPct ?? 0,
      });
    }
  }

  const iban = identifier(sellerObj.iban, obj.payment_details?.iban, paymentIban(obj, sellerObj));

  const noteAttrs: Record<string, string> = {};
  for (const attr of Array.isArray(obj.note_attributes) ? obj.note_attributes : []) {
    if (attr?.name) noteAttrs[String(attr.name).toLowerCase()] = String(attr.value ?? "");
  }

  const buyerVat =
    obj.company?.tax_id ??
    billing.vat_id ??
    noteAttrs["vat_id"] ??
    noteAttrs["buyer_vat"];

  const base: EN16931Invoice = {
    profile,
    invoiceNumber: String(obj.name ?? obj.order_number ?? invoiceNumberOf(obj))
      .replace(/^#/, "SHOP-")
      .trim(),
    issueDate: toIsoDate(obj.created_at ?? obj.processed_at ?? issueDateOf(obj)),
    ...(obj.payment_terms?.payment_schedules?.[0]?.due_at
      ? { dueDate: toIsoDate(obj.payment_terms.payment_schedules[0].due_at) }
      : {}),
    typeCode: "380",
    currencyCode,
    ...(obj.po_number || noteAttrs["leitweg_id"] || noteAttrs["buyer_reference"]
      ? {
          buyerReference: String(
            noteAttrs["leitweg_id"] ?? noteAttrs["buyer_reference"] ?? obj.po_number
          ),
        }
      : {}),
    ...(obj.po_number ? { orderReference: String(obj.po_number) } : {}),
    seller: {
      name: firstNonBlank(sellerObj.legal_name) ||
        partyName(obj, ["shop", "seller", "vendor_details", ...sellerKeys], "seller"),
      ...sellerIdentifiers(obj, sellerObj),
      ...(sellerObj.email ? { endpointId: String(sellerObj.email), endpointScheme: "EM" } : {}),
      address: {
        ...(sellerObj.address1 ? { line1: String(sellerObj.address1) } : {}),
        ...(sellerObj.city ? { city: String(sellerObj.city) } : {}),
        ...(sellerObj.zip ? { postalCode: String(sellerObj.zip) } : {}),
        countryCode: sellerCountry,
      },
      ...(sellerObj.email || sellerObj.phone
        ? {
            contact: {
              name: String(sellerObj.contact_name ?? "B2B Order Desk"),
              ...(sellerObj.phone ? { phone: String(sellerObj.phone) } : {}),
              ...(sellerObj.email ? { email: String(sellerObj.email) } : {}),
            },
          }
        : {}),
    },
    buyer: {
      name: firstNonBlank(billing.company, obj.company?.name) ||
        partyName(obj, buyerKeys, "buyer") ||
        [firstNonBlank(billing.first_name), firstNonBlank(billing.last_name)].filter(Boolean).join(" "),
      ...(buyerVat ? { vatId: String(buyerVat).replace(/\s+/g, "").toUpperCase() } : {}),
      ...(obj.email ? { endpointId: String(obj.email), endpointScheme: "EM" } : {}),
      address: {
        ...(billing.address1 ? { line1: String(billing.address1) } : {}),
        ...(billing.city ? { city: String(billing.city) } : {}),
        ...(billing.zip ? { postalCode: String(billing.zip) } : {}),
        countryCode: buyerCountry,
      },
    },
    payment: {
      meansCode: iban ? "58" : "48",
      ...(obj.payment_terms?.payment_terms_name
        ? { paymentTerms: String(obj.payment_terms.payment_terms_name) }
        : {}),
      ...(iban ? { iban } : {}),
    },
    lines,
    ...(reviewItems.length ? { reviewItems } : {}),
    ...(allowancesCharges.length ? { allowancesCharges } : {}),
    taxBreakdown: [],
    totals: {
      sumOfLineNetAmounts: 0,
      taxExclusiveAmount: 0,
      taxTotalAmount: 0,
      taxInclusiveAmount: 0,
      payableAmount: 0,
    },
  };

  const result = recalculateInvoiceTotals(base);
  const rawSourceTotal = obj.total_price ?? obj.current_total_price;
  const hasSourceTotal = rawSourceTotal !== undefined && rawSourceTotal !== null && String(rawSourceTotal).trim() !== "";
  const parsedSourceTotal = hasSourceTotal ? Number(rawSourceTotal) : NaN;
  const authoritativeGrossCents =
    hasSourceTotal && Number.isFinite(parsedSourceTotal)
      ? Math.round(parsedSourceTotal * 100)
      : taxesIncluded
      ? expectedSourceGrossCents
      : null;
  if (authoritativeGrossCents !== null) {
    if (authoritativeGrossCents < 0) {
      result.reviewItems = [
        ...(result.reviewItems ?? []),
        {
          code: "NEGATIVE_SOURCE_TOTAL",
          fieldPath: "totals.taxInclusiveAmount",
          message: `Shopify source total is negative (${(authoritativeGrossCents / 100).toFixed(2)}). Confirm credit note (381) handling before export.`,
        },
      ];
    } else {
      const computedGrossCents = Math.round(result.totals.taxInclusiveAmount * 100);
      if (Math.abs(computedGrossCents - authoritativeGrossCents) >= 1) {
        result.reviewItems = [
          ...(result.reviewItems ?? []),
          {
            code: "TAX_INCLUSIVE_ROUNDING_DRIFT",
            fieldPath: "totals.taxInclusiveAmount",
            message: `Mapped gross total (${result.totals.taxInclusiveAmount.toFixed(2)}) differs from Shopify source total (${(authoritativeGrossCents / 100).toFixed(2)}). Confirm net prices or rounding adjustment before export.`,
          },
        ];
      }
    }
  }
  return result;
}

/**
 * Deterministic mapper for generic/custom ERP JSON or partial canonical EN16931Invoice JSON.
 */
function mapGenericErpJson(obj: Record<string, any>, profile: InvoiceProfile, suppliedNets?: Map<number, number>): EN16931Invoice {
  const sellerSrc =
    obj.seller ?? obj.supplier ?? obj.vendor ?? obj.from ?? obj.issuer ?? obj.company ?? obj.merchant ?? obj.sender ?? obj.biller ?? obj.provider ?? obj.vendeur ?? obj.verkaeufer ?? obj["verkäufer"] ?? {};
  const buyerSrc = obj.buyer ?? obj.customer ?? obj.client ?? obj.to ?? obj.recipient ?? obj.bill_to ?? obj.billTo ?? obj.acheteur ?? obj.kaeufer ?? obj["käufer"] ?? {};
  const sellerAddr = sellerSrc.address ?? {};
  const buyerAddr = buyerSrc.address ?? {};
  const endpoint = buyerEndpoint(buyerSrc);

  const sellerCC = normalizeCountryCode(
    sellerAddr.countryCode ??
      sellerAddr.country_code ??
      sellerAddr.country ??
      sellerSrc.countryCode ??
      sellerSrc.country_code ??
      sellerSrc.country ??
      obj.sellerCountry ??
      obj.seller_country ??
      obj.sellerCountryCode ??
      obj.seller_country_code
  );
  const buyerCC = normalizeCountryCode(
    buyerAddr.countryCode ??
      buyerAddr.country_code ??
      buyerAddr.country ??
      buyerSrc.countryCode ??
      buyerSrc.country_code ??
      buyerSrc.country ??
      obj.buyerCountry ??
      obj.buyer_country ??
      obj.buyerCountryCode ??
      obj.buyer_country_code
  );
  const defaultVat = numeric(obj.vatRate ?? obj.taxPercent ?? obj.tax_rate ?? obj.tax_percent ?? obj.vat_rate);

  const rawLines: any[] =
    obj.lines ?? obj.items ?? obj.lineItems ?? obj.line_items ?? obj.rows ?? [];

  const reviewItems: ReviewItem[] = [];
  const lines: InvoiceLine[] = (Array.isArray(rawLines) ? rawLines : []).map((ln: any, idx: number) => {
    const rawQty = ln.quantity ?? ln.qty;
    const rawPrice = ln.unitPrice ?? ln.unit_price ?? ln.itemPrice ?? ln.item_price ?? ln["BT-146"] ?? ln.price ?? ln.rate;
    const rawBaseQty = ln.priceBaseQuantity ?? ln.price_base_quantity ?? ln.baseQuantity ?? ln.base_quantity ?? ln["BT-149"];
    const rawBaseUnit = ln.priceBaseUnitCode ?? ln.price_base_unit_code ?? ln.baseUnitCode ?? ln.base_unit_code;

    // Validate raw string decimal precision BEFORE JS Number() coercion erases trailing digits!
    for (const [fName, rawV] of [
      ["quantity", rawQty],
      ["unitPrice", rawPrice],
      ["priceBaseQuantity", rawBaseQty],
    ] as const) {
      if (typeof rawV === "string" && rawV.trim()) {
        const prec = parseExactDecimal(rawV);
        if (!prec.ok) {
          reviewItems.push({
            code: "PRECISION_EXCEEDED",
            fieldPath: `lines[${idx}].${fName}`,
            message: prec.reason,
          });
        }
      }
    }

    const qty = rawQty === undefined || rawQty === null || rawQty === "" ? 1 : Number(rawQty);
    const unitPrice = Number(rawPrice ?? 0);
    const priceBaseQuantity =
      rawBaseQty !== undefined && rawBaseQty !== null && rawBaseQty !== "" && Number.isFinite(Number(rawBaseQty))
        ? Number(rawBaseQty)
        : undefined;
    const priceBaseUnitCode =
      typeof rawBaseUnit === "string" && rawBaseUnit.trim()
        ? normalizeUnitCode(rawBaseUnit)
        : undefined;
    const allowanceAmount = Number(ln.allowanceAmount ?? ln.allowance_amount ?? ln.discount ?? 0) || 0;
    const chargeAmount = Number(ln.chargeAmount ?? ln.charge_amount ?? ln.surcharge ?? 0) || 0;
    const pct = numeric(ln.taxPercent ?? ln.tax_percent ?? ln.vatRate ?? ln.vat_rate ?? ln.vat_percent ?? ln.tax_rate) ?? defaultVat;
    const explicitCat = String(ln.taxCategory ?? ln.tax_category ?? ln.vat_category ?? "").trim().toUpperCase();
    let taxCategory: TaxCategoryCode | "" = "";
    if (["S", "Z", "E", "AE", "K", "G", "O"].includes(explicitCat)) {
      taxCategory = explicitCat as TaxCategoryCode;
    } else if (pct !== undefined && pct > 0) {
      taxCategory = "S";
    } else if (pct === 0) {
      reviewItems.push({
        code: "AMBIGUOUS_ZERO_VAT",
        fieldPath: `lines[${idx}].taxCategory`,
        message: `Line ${idx + 1} has 0% VAT without an explicit VAT category. Confirm Z, E, AE, K, G, or O.`,
        options: ["Z", "E", "AE", "K", "G", "O"],
      });
    } else {
      taxCategory = "S";
    }
    const rawNet = ln.lineNetAmount ?? ln.line_net_amount ?? ln.net_amount ?? ln["BT-131"];
    if ((typeof rawNet === "number" || (typeof rawNet === "string" && rawNet.trim())) && Number.isFinite(Number(rawNet))) {
      suppliedNets?.set(idx, Number(rawNet));
    }
    const denom = priceBaseQuantity && priceBaseQuantity > 0 ? priceBaseQuantity : 1;

    return {
      id: String(ln.id ?? ln.line_id ?? idx + 1),
      ...(ln.sellerItemId ? { sellerItemId: String(ln.sellerItemId) } : {}),
      name: String(ln.name ?? ln.item_name ?? ln.description ?? ln.title ?? `Item ${idx + 1}`).trim(),
      ...(ln.description && ln.name ? { description: String(ln.description) } : {}),
      quantity: Number.isFinite(qty) ? qty : 1,
      unitCode: normalizeUnitCode(ln.unitCode ?? ln.unit_code ?? ln.unit ?? ln.uom ?? "C62"),
      unitPrice: Number.isFinite(unitPrice) ? unitPrice : 0,
      ...(priceBaseQuantity !== undefined ? { priceBaseQuantity } : {}),
      ...(priceBaseUnitCode ? { priceBaseUnitCode } : {}),
      ...(allowanceAmount !== 0 ? { allowanceAmount } : {}),
      ...(chargeAmount !== 0 ? { chargeAmount } : {}),
      lineNetAmount:
        rawNet !== undefined && Number.isFinite(Number(rawNet))
          ? Number(rawNet)
          : round2((qty * unitPrice) / denom - allowanceAmount + chargeAmount),
      taxCategory,
      ...(pct !== undefined ? { taxPercent: pct } : {}),
    };
  });

  const iban = paymentIban(obj, sellerSrc);
  const ids = sellerIdentifiers(obj, sellerSrc);
  const meansCode = String(
    obj.payment?.meansCode ?? obj.payment?.means_code ?? obj.paymentMeansCode ?? (iban ? "58" : "48")
  ).trim();
  const rawCurrency = obj.currencyCode ?? obj.currency_code ?? obj.currency;
  const resolvedCurrency =
    rawCurrency && typeof rawCurrency === "object"
      ? (rawCurrency as Record<string, unknown>).code ?? "EUR"
      : rawCurrency ?? "EUR";

  const candidate: EN16931Invoice = {
    profile: (obj.profile as InvoiceProfile) ?? profile,
    ...(typeof obj.sourceCustomizationId === "string" ? { sourceCustomizationId: obj.sourceCustomizationId } : {}),
    invoiceNumber: invoiceNumberOf(obj),
    issueDate: toIsoDate(issueDateOf(obj)),
    ...(obj.actualDeliveryDate ? { actualDeliveryDate: String(obj.actualDeliveryDate).trim() } : {}),
    ...(obj.dueDate || obj.due_date ? { dueDate: toIsoDate(obj.dueDate ?? obj.due_date) } : {}),
    typeCode: (String(obj.typeCode ?? obj.type_code ?? "380") as InvoiceTypeCode) || "380",
    currencyCode: String(resolvedCurrency).trim().toUpperCase(),
    ...(obj.buyerReference ?? obj.buyer_reference ?? obj.leitwegId ?? obj.leitweg_id
      ? {
          buyerReference: String(
            obj.buyerReference ?? obj.buyer_reference ?? obj.leitwegId ?? obj.leitweg_id
          ).trim(),
        }
      : {}),
    ...(obj.orderReference ?? obj.poNumber ?? obj.po_number
      ? { orderReference: String(obj.orderReference ?? obj.poNumber ?? obj.po_number).trim() }
      : {}),
    seller: {
      name: partyName(obj, sellerKeys, "seller"),
      ...(sellerSrc.tradingName ? { tradingName: String(sellerSrc.tradingName) } : {}),
      ...ids,
      ...(ids.legalRegistrationId && (sellerSrc.legalRegistrationScheme || sellerSrc.siret || sellerSrc.siren)
        ? { legalRegistrationScheme: String(sellerSrc.legalRegistrationScheme ?? "0002") }
        : {}),
      ...(sellerSrc.endpointId ?? sellerSrc.email
        ? {
            endpointId: String(sellerSrc.endpointId ?? sellerSrc.email),
            endpointScheme: String(sellerSrc.endpointScheme ?? "EM"),
          }
        : {}),
      address: {
        ...(sellerAddr.line1 ?? sellerAddr.street
          ? { line1: String(sellerAddr.line1 ?? sellerAddr.street) }
          : {}),
        ...(sellerAddr.line2 ? { line2: String(sellerAddr.line2) } : {}),
        ...(sellerAddr.city ? { city: String(sellerAddr.city) } : {}),
        ...(sellerAddr.postalCode ?? sellerAddr.zip ?? sellerAddr.postal_code
          ? {
              postalCode: String(
                sellerAddr.postalCode ?? sellerAddr.zip ?? sellerAddr.postal_code
              ),
            }
          : {}),
        countryCode: sellerCC,
      },
      ...(sellerSrc.contact || sellerSrc.phone || sellerSrc.email
        ? {
            contact: {
              ...(sellerSrc.contact?.name ?? sellerSrc.contactName
                ? { name: String(sellerSrc.contact?.name ?? sellerSrc.contactName) }
                : sellerSrc.name
                ? { name: String(sellerSrc.name) }
                : {}),
              ...(sellerSrc.contact?.phone ?? sellerSrc.phone
                ? { phone: String(sellerSrc.contact?.phone ?? sellerSrc.phone) }
                : {}),
              ...(sellerSrc.contact?.email ?? sellerSrc.email
                ? { email: String(sellerSrc.contact?.email ?? sellerSrc.email) }
                : {}),
            },
          }
        : {}),
    },
    buyer: {
      name: partyName(obj, buyerKeys, "buyer"),
      ...(buyerSrc.legalRegistrationId ?? buyerSrc.siret ?? buyerSrc.siren
        ? {
            legalRegistrationId: String(
              buyerSrc.legalRegistrationId ?? buyerSrc.siret ?? buyerSrc.siren
            ).trim(),
            ...(buyerSrc.legalRegistrationScheme || buyerSrc.siret || buyerSrc.siren
              ? {
                  legalRegistrationScheme: String(
                    buyerSrc.legalRegistrationScheme ?? "0002"
                  ),
                }
              : {}),
          }
        : {}),
      ...(buyerSrc.vatId ?? buyerSrc.vat_id ?? obj.buyerVatId ?? obj.buyer_vat_id ?? obj.buyer_vat
        ? {
            vatId: String(buyerSrc.vatId ?? buyerSrc.vat_id ?? obj.buyerVatId ?? obj.buyer_vat_id ?? obj.buyer_vat)
              .replace(/\s+/g, "")
              .toUpperCase(),
          }
        : {}),
      ...(endpoint.id
        ? { endpointId: String(endpoint.id), endpointScheme: endpoint.scheme }
        : buyerSrc.email
        ? { endpointId: String(buyerSrc.email), endpointScheme: "EM" }
        : {}),
      address: {
        ...(buyerAddr.line1 ?? buyerAddr.street
          ? { line1: String(buyerAddr.line1 ?? buyerAddr.street) }
          : {}),
        ...(buyerAddr.line2 ? { line2: String(buyerAddr.line2) } : {}),
        ...(buyerAddr.city ? { city: String(buyerAddr.city) } : {}),
        ...(buyerAddr.postalCode ?? buyerAddr.zip ?? buyerAddr.postal_code
          ? {
              postalCode: String(
                buyerAddr.postalCode ?? buyerAddr.zip ?? buyerAddr.postal_code
              ),
            }
          : {}),
        countryCode: buyerCC,
      },
    },
    payment: {
      meansCode,
      ...(obj.payment?.paymentTerms ?? obj.paymentTerms
        ? { paymentTerms: String(obj.payment?.paymentTerms ?? obj.paymentTerms) }
        : {}),
      ...(obj.payment?.remittanceInformation
        ? { remittanceInformation: String(obj.payment.remittanceInformation) }
        : {}),
      ...(iban ? { iban } : {}),
      ...(obj.payment?.accountName ? { accountName: String(obj.payment.accountName) } : {}),
      ...(obj.payment?.bic ?? obj.bic ? { bic: String(obj.payment?.bic ?? obj.bic).toUpperCase() } : {}),
    },
    lines,
    ...(reviewItems.length ? { reviewItems } : {}),
    ...(Array.isArray(obj.allowancesCharges) ? { allowancesCharges: obj.allowancesCharges } : {}),
    taxBreakdown: Array.isArray(obj.taxBreakdown) ? obj.taxBreakdown : [],
    totals: obj.totals ?? {
      ...(obj.prepaidAmount != null ? { prepaidAmount: round2(obj.prepaidAmount) } : {}),
      sumOfLineNetAmounts: 0,
      taxExclusiveAmount: 0,
      taxTotalAmount: 0,
      taxInclusiveAmount: 0,
      payableAmount: 0,
    },
  };

  // If taxBreakdown or totals were absent/zeroed, calculate deterministically right away
  if (!Array.isArray(obj.taxBreakdown) || obj.taxBreakdown.length === 0 || !obj.totals) {
    return recalculateInvoiceTotals(candidate);
  }
  return candidate;
}

function normalizeHeader(label: string): string {
  return label.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_");
}

// Flat inputs have no nested party objects. Prefer explicit name columns over
// short labels such as "from" and "to", which can also describe a date range.
function flatKeys(keys: string[]): string[] {
  const names = keys.filter(key => /name$/i.test(key));
  return [...new Set([...names, ...keys].map(normalizeHeader))];
}
const sellerHeaders = flatKeys(sellerKeys);
const buyerHeaders = flatKeys(buyerKeys);

function mapCsvRows(csvText: string, profile: InvoiceProfile): EN16931Invoice {
  return mapSingleCsvInvoice(csvText, profile);
}

/**
 * Deterministic heuristic plain-text extractor fallback when Workers AI is offline or token-capped.
 */
function mapPlainTextHeuristic(text: string, profile: InvoiceProfile): EN16931Invoice {
  const invMatch =
    /(?:invoice|facture|rechnung(?:snummer)?)[ \t]*(?:(?:#|id|no\.?|n°|number|nr\.?)[ \t]*[:#=-]?|[:#=-])[ \t]*([A-Z0-9][A-Z0-9/_-]{0,30})/i.exec(
      text
    );
  const invCandidate = invMatch?.[1]?.trim() ?? "";
  const invoiceNumber =
    invCandidate && !/^(?:from|to|for|date|total|amount|seller|buyer|due)$/i.test(invCandidate)
      ? invCandidate
      : "";
  const dateMatch = /(\d{4}-\d{2}-\d{2}|\d{2}[./]\d{2}[./]\d{4})/.exec(text);
  const ccyMatch = /\b(EUR|USD|GBP|CHF|SEK|PLN|NOK|DKK)\b/i.exec(text);
  // A lone VAT number may belong to the customer. Require an explicit party label.
  const sellerVatId = /\b(?:seller|supplier|vendor)[ \t]+vat(?:[ \t]+(?:id|number))?[ \t]*[:=][ \t]*([^\r\n,;]*)/i.exec(text)?.[1].trim();
  const buyerVatId = /\b(?:buyer|customer|client)[ \t]+vat(?:[ \t]+(?:id|number))?[ \t]*[:=][ \t]*([^\r\n,;]*)/i.exec(text)?.[1].trim();
  const ibanMatch = /\bIBAN\b[ \t]*[:=]?[ \t]*([^\r\n,;]+)/i.exec(text)
    ?? /\b([A-Z]{2}\d{2}(?:[ \t\u00a0-]?[A-Z0-9]{4}){3,7}(?:[ \t\u00a0-]?[A-Z0-9]{1,4})?)\b/i.exec(text);
  const iban = ibanMatch?.[1];

  // Keep empty labels from consuming the next line or another party's name.
  const parties: Record<string, string> = Object.create(null);
  for (const match of text.matchAll(/(?:^|[,;\r\n])([\w \t-]+):([^,;\r\n]*)/g)) {
    const key = normalizeHeader(match[1]);
    if (match[2].trim()) parties[key] ||= match[2].trim();
  }
  const vatPctMatch = /(\d{1,2}(?:\.\d+)?)\s*%\s*(?:vat|tva|mwst|ust|tax)/i.exec(text);
  const vatPct = numeric(vatPctMatch?.[1]);

  // Match item patterns like "12 hours of Consulting at 150 EUR" or "5x Widget @ 49.90"
  const reviewItems: ReviewItem[] = [];
  const hasExplicitReverseCharge = /\b(?:reverse\s+charge|autoliquidation|§\s*13b\s*UStG)\b/i.test(text);
  const hasExplicitKleinunternehmer = /\b(?:§\s*19\s*UStG|Kleinunternehmerregelung)\b/i.test(text);
  const inferPlainTaxCat = (lineIdx: number): TaxCategoryCode | "" => {
    if (hasExplicitReverseCharge) return "AE";
    if (hasExplicitKleinunternehmer) return "E";
    if (vatPct !== undefined && vatPct > 0) return "S";
    if (vatPct === 0) {
      reviewItems.push({
        code: "AMBIGUOUS_ZERO_VAT",
        fieldPath: `lines[${lineIdx}].taxCategory`,
        message: "Plain-text invoice specifies 0% VAT without an explicit statutory basis. Confirm Z, E, AE, K, G, or O.",
        options: ["Z", "E", "AE", "K", "G", "O"],
      });
      return "";
    }
    return "S";
  };

  const lines: InvoiceLine[] = [];
  const lineRegex =
    /(\d+(?:\.\d+)?)\s*(hours?|hrs?|days?|pieces?|pcs|units?|months?|licenses?)?\s*(?:of|x|\*)?\s*([A-Za-z][A-Za-z0-9 &/_-]{2,50}?)\s*(?:at|@|for|-)\s*(?:€|EUR\s*)?(\d+(?:\.\d+)?)/gi;
  let m: RegExpExecArray | null;
  while ((m = lineRegex.exec(text)) !== null) {
    const qty = Number(m[1]) || 1;
    const unitCode = normalizeUnitCode(m[2] || "C62");
    const name = m[3].trim();
    const unitPrice = Number(m[4]) || 0;
    const cat = inferPlainTaxCat(lines.length);
    lines.push({
      id: String(lines.length + 1),
      name,
      quantity: qty,
      unitCode,
      unitPrice,
      lineNetAmount: round2(qty * unitPrice),
      taxCategory: cat,
      ...(cat === "S" ? { taxPercent: vatPct } : cat && cat !== "O" ? { taxPercent: 0 } : {}),
    });
  }

  if (lines.length === 0) {
    const amtMatch = /(?:amount|net|subtotal|total)\s*[:=]?\s*(?:€|EUR\s*)?(\d+(?:\.\d+)?)/i.exec(
      text
    );
    const price = numeric(amtMatch?.[1]);
    if (price !== undefined) {
      const cat = inferPlainTaxCat(0);
      lines.push({
        id: "1",
        name: "Professional Services",
        quantity: 1,
        unitCode: "C62",
        unitPrice: price,
        lineNetAmount: round2(price),
        taxCategory: cat,
        ...(cat === "S" ? { taxPercent: vatPct } : cat && cat !== "O" ? { taxPercent: 0 } : {}),
      });
    }
  }

  const sellerCC = sellerVatId ? sellerVatId.slice(0, 2).toUpperCase() : "";
  const buyerCC = buyerVatId ? buyerVatId.slice(0, 2).toUpperCase() : "";

  return recalculateInvoiceTotals({
    profile,
    invoiceNumber,
    issueDate: toIsoDate(dateMatch?.[1]),
    typeCode: "380",
    currencyCode: ccyMatch ? ccyMatch[1].toUpperCase() : "EUR",
    seller: {
      name: partyName(parties, sellerHeaders, "seller"),
      ...(sellerVatId ? { vatId: sellerVatId } : {}),
      address: { countryCode: sellerCC },
    },
    buyer: {
      name: partyName(parties, buyerHeaders, "buyer"),
      ...(buyerVatId ? { vatId: buyerVatId } : {}),
      address: { countryCode: buyerCC },
    },
    payment: {
      meansCode: iban ? "58" : "48",
      ...(iban ? { iban } : {}),
    },
    lines,
    ...(reviewItems.length ? { reviewItems } : {}),
    taxBreakdown: [],
    totals: {
      sumOfLineNetAmounts: 0,
      taxExclusiveAmount: 0,
      taxTotalAmount: 0,
      taxInclusiveAmount: 0,
      payableAmount: 0,
    },
  });
}

function extractFirstJsonObject(raw: string): Record<string, any> | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  const candidate = fenced ? fenced[1].trim() : raw.trim();
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1)) as Record<string, any>;
  } catch {
    return null;
  }
}

async function runWorkersAiExtraction(
  ai: Ai,
  rawText: string,
  profile: InvoiceProfile,
  priorIssues?: ValidationIssue[]
): Promise<{ parsed: Record<string, any> | null; tokensUsed: number; failed: boolean }> {
  const safeProfile = sanitizeInvoiceProfile(profile, "EN16931");
  const systemPrompt = [
    "You are ClearInvoice EU's deterministic EN 16931 semantic invoice extractor.",
    "Extract the input into a strict JSON object matching EN16931Invoice:",
    `{ "invoiceNumber": string, "issueDate": "YYYY-MM-DD", "dueDate"?: "YYYY-MM-DD", "typeCode": "380"|"381", "currencyCode": "EUR"|ISO4217, "buyerReference"?: string, "orderReference"?: string,`,
    `"seller": { "name": string, "vatId"?: string, "legalRegistrationId"?: string, "address": { "line1"?: string, "city"?: string, "postalCode"?: string, "countryCode": "ISO-2" }, "contact"?: { "name"?: string, "phone"?: string, "email"?: string } },`,
    `"buyer": { "name": string, "vatId"?: string, "legalRegistrationId"?: string, "address": { "line1"?: string, "city"?: string, "postalCode"?: string, "countryCode": "ISO-2" } },`,
    `"payment": { "meansCode": "58"|"30"|"48", "paymentTerms"?: string, "iban"?: string, "bic"?: string },`,
    `"lines": [{ "id": string, "name": string, "quantity": number, "unitCode": "C62"|"HUR"|"DAY"|"MON"|"KGM"|"LS", "unitPrice": number, "taxCategory": "S"|"Z"|"E"|"AE"|"K", "taxPercent": number }] }`,
    `Target profile: ${safeProfile}. Convert Stripe cent integers to major decimal units (e.g. 15000 -> 150.00). Never invent VAT IDs or IBANs not present in the input. Respond with JSON ONLY.`,
  ].join(" ");

  const maxOutputTokens = 1024;
  const sysBytes = utf8ByteLength(systemPrompt);
  if (sysBytes + maxOutputTokens >= AI_PER_CALL_BUDGET) {
    return { parsed: null, tokensUsed: 0, failed: true };
  }
  // Per-call reservation share is 4096 tokens (8192 covers up to 2 extraction calls even at 1 token/byte).
  const maxUserBytes = Math.min(
    AI_USER_MESSAGE_MAX_BYTES,
    AI_PER_CALL_BUDGET - sysBytes - maxOutputTokens
  );
  const prefix = "SOURCE INPUT:\n";
  let userContent: string;
  if (priorIssues?.length) {
    const inputBudget = Math.min(1150, Math.floor(maxUserBytes * 0.6));
    const truncatedInput = truncateUtf8Bytes(rawText, inputBudget);
    const rawFeedback = `\nFix these EN 16931 validation issues using ONLY facts present in the source input (do NOT invent fake VAT IDs or IBANs):\n${priorIssues
      .slice(0, 12)
      .map((e) => `- [${e.ruleId} / ${e.btCode}] ${e.fieldPath}: ${e.message}`)
      .join("\n")}`;
    const remainingForFeedback = Math.max(
      0,
      maxUserBytes - utf8ByteLength(prefix) - utf8ByteLength(truncatedInput)
    );
    const errorFeedback = truncateUtf8Bytes(rawFeedback, remainingForFeedback);
    userContent = truncateUtf8Bytes(`${prefix}${truncatedInput}${errorFeedback}`, maxUserBytes);
  } else {
    userContent = truncateUtf8Bytes(`${prefix}${rawText}`, maxUserBytes);
  }

  try {
    const resp = (await ai.run(WORKERS_AI_MODEL as any, {
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userContent },
      ],
      max_tokens: maxOutputTokens,
      temperature: 0,
    })) as any;

    const text =
      typeof resp?.response === "string"
        ? resp.response
        : typeof resp === "string"
        ? resp
        : JSON.stringify(resp?.response ?? "");
    const usageTokens =
      Number(resp?.usage?.total_tokens) ||
      Math.ceil((utf8ByteLength(systemPrompt) + utf8ByteLength(userContent) + utf8ByteLength(text)) / 4);
    return {
      parsed: extractFirstJsonObject(text),
      tokensUsed: usageTokens,
      failed: false,
    };
  } catch {
    return { parsed: null, tokensUsed: 0, failed: true };
  }
}

/**
 * Safe automatic normalization & arithmetic repair pass.
 * Fixes unambiguous code lists (country capitalization, UN/ECE unit aliases, currency casing)
 * and recalculates undisputed penny totals WITHOUT fabricating payment terms, flipping negative
 * prices, guessing missing VAT categories, or fabricating legal/tax identifiers.
 */
export function applySafeAutoRepair(
  invoice: EN16931Invoice,
  profile: InvoiceProfile
): EN16931Invoice {
  const next: EN16931Invoice = structuredClone(invoice);
  next.profile = profile;
  next.typeCode = (["380", "381", "384", "389"].includes(next.typeCode)
    ? next.typeCode
    : "380") as InvoiceTypeCode;

  next.currencyCode = (next.currencyCode ?? "").trim().toUpperCase();
  next.issueDate = toIsoDate(next.issueDate);
  if (next.dueDate) next.dueDate = toIsoDate(next.dueDate);

  if (next.seller?.address) {
    next.seller.address.countryCode = normalizeCountryCode(next.seller.address.countryCode);
  }
  if (next.buyer?.address) {
    next.buyer.address.countryCode = normalizeCountryCode(next.buyer.address.countryCode);
  }
  if (next.buyer?.vatId) {
    next.buyer.vatId = next.buyer.vatId.replace(/[\s.-]+/g, "").toUpperCase();
  }

  next.lines = (next.lines || []).map((line, idx) => {
    // NEVER apply Math.abs() to negative unitPrice! Preserve negative prices for BR-27 / review.
    const rawCat = String(line.taxCategory ?? "").trim().toUpperCase();
    return {
      ...line,
      id: line.id?.trim() || String(idx + 1),
      unitCode: normalizeUnitCode(line.unitCode),
      taxCategory: rawCat as TaxCategoryCode | "",
    };
  });

  if (Array.isArray(next.allowancesCharges)) {
    next.allowancesCharges = next.allowancesCharges.map((ac) => ({
      ...ac,
      taxCategory: (ac.taxCategory ? String(ac.taxCategory).trim().toUpperCase() : "") as TaxCategoryCode,
    }));
  }

  // Never fabricate paymentTerms = "Net 30 days"!
  if (!next.payment) {
    next.payment = {};
  }

  return recalculateInvoiceTotals(next);
}

/** Backwards-compatible alias delegating to applySafeAutoRepair. */
export function applyDeterministicSelfRepair(
  invoice: EN16931Invoice,
  profile: InvoiceProfile
): EN16931Invoice {
  return applySafeAutoRepair(invoice, profile);
}

function collectHumanInputGaps(report: ValidationReport, invoice: EN16931Invoice): HumanInputGap[] {
  const gaps: HumanInputGap[] = [];
  for (const err of report.errors) {
    gaps.push({
      fieldPath: err.fieldPath,
      btCode: err.btCode,
      ruleId: err.ruleId,
      reason: err.message,
      howToProvide: err.fixSuggestion,
    });
  }
  for (const [fieldPath, btCode, missing, howToProvide] of [
    ["seller.contact", "BG-6", !invoice.seller.contact, "Provide the seller contact name, phone and email."],
    ["buyerReference", "BT-10", !invoice.buyerReference?.trim(), "Provide the buyer’s internal reference or Leitweg-ID."],
  ] as const) {
    if (missing && !gaps.some(gap => gap.btCode === btCode)) {
      gaps.push({ fieldPath, btCode, ruleId: "ADVISORY-" + btCode, reason: `${fieldPath} is missing for XRechnung.`, howToProvide });
    }
  }
  // Also surface high-value advisory gaps even when base EN 16931 passes
  if (!invoice.buyer.vatId && !invoice.buyer.legalRegistrationId) {
    gaps.push({
      fieldPath: "buyer.vatId",
      btCode: "BT-48 / BT-47",
      ruleId: "ADVISORY-B2B-BUYER-ID",
      reason: "Buyer VAT ID (BT-48) or legal registration SIRET (BT-47) was not present in the source payload.",
      howToProvide: "Use the Steering bar (e.g. 'Add Buyer VAT FR19732829320' or 'Add Buyer Chorus Pro SIRET 73282932000074').",
    });
  }
  if (!invoice.payment.iban) {
    gaps.push({
      fieldPath: "payment.iban",
      btCode: "BT-84",
      ruleId: "ADVISORY-SEPA-IBAN",
      reason: "No Beneficiary SEPA IBAN (BT-84) was found in the source payload.",
      howToProvide: "Provide your settlement IBAN in payment.iban to emit SEPA Credit Transfer (BT-81 = 58).",
    });
  }
  return gaps;
}

// Preserve the printed amounts even if inconsistent. Never self-repair a PDF draft.
export function validatePdfDraft(invoice: EN16931Invoice): MapInvoiceResult {
  const validation = validateInvoice(invoice, { profile: invoice.profile });
  return {
    invoice, validation, sourceKind: "pdf-text", usedWorkersAi: false, aiTokensUsed: 0,
    humanInputGaps: collectHumanInputGaps(validation, invoice),
    turnsExecuted: 1,
    verificationTurns: [{
      turn: 1, strategy: "heuristic-parse", valid: validation.valid,
      errorCount: validation.errors.length, fixedRules: [],
      remainingRules: validation.errors.map(error => error.ruleId),
      notes: "Text PDF draft. Amount-only rows assume one unit. Verify parties, quantities, VAT, payment terms and totals.",
    }],
  };
}

/**
 * Messy Input -> Verified EN 16931 Auto-Mapper with up to 3 self-correction verifier turns.
 */
export async function mapMessyInputToEn16931(
  rawInput: unknown,
  options: MapInvoiceOptions = {}
): Promise<MapInvoiceResult> {
  const profile: InvoiceProfile = sanitizeInvoiceProfile(options.profile, "EN16931");
  const verificationTurns: VerificationTurnTrace[] = [];
  let aiTokensUsed = 0;
  let usedWorkersAi = false;
  let aiAttempted = false;
  let aiCallFailed = false;

  let rawString = "";
  let parsedJson: Record<string, any> | null = null;
  if (typeof rawInput === "string") {
    rawString = rawInput.trim();
    if (
      rawString.startsWith("{") ||
      rawString.startsWith("[") ||
      rawString.startsWith("```") ||
      rawString.startsWith('"')
    ) {
      try {
        const j = safeJsonParse(rawString);
        if (Array.isArray(j)) {
          parsedJson = { lines: j };
        } else if (j && typeof j === "object") {
          parsedJson = j as Record<string, any>;
        }
      } catch {
        parsedJson = null;
      }
    }
  } else if (rawInput && typeof rawInput === "object") {
    const clean = sanitizePlainValue(rawInput);
    parsedJson = Array.isArray(clean) ? { lines: clean } : (clean as Record<string, any>);
    rawString = JSON.stringify(clean);
  }

  // Detect input archetype
  let sourceKind: MapInvoiceResult["sourceKind"] = "plain-text";
  let candidate: EN16931Invoice;
  let xmlGap: HumanInputGap | undefined;
  // Retain explicit BT-131 conflicts after totals are computed. Only allow
  // the existing penny repair for implicit per-unit pricing.
  const suppliedNets = new Map<number, number>();
  function restoreSuppliedNets() {
    for (const [idx, net] of suppliedNets) {
      const line = candidate.lines[idx];
      if (line.priceBaseQuantity !== undefined || Math.abs(toCents(line.lineNetAmount) - toCents(net)) > 1) {
        line.lineNetAmount = net;
      }
    }
  }

  if (!parsedJson && rawString.startsWith("<")) {
    sourceKind = "xml";
    try {
      const vendor = /<prestashop[\s>]/.test(rawString) ? prestashopInput(rawString) : undefined;
      if (vendor) {
        sourceKind = vendor.kind;
        candidate = mapGenericErpJson(vendor.fields, profile);
      } else {
        const { invoice } = parseXmlToInvoice(rawString);
        candidate = { ...invoice, profile: options.profile ?? invoice.profile ?? profile };
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : "Unsupported or malformed XML document.";
      candidate = mapGenericErpJson({}, profile);
      if (errMsg.includes("Legacy ZUGFeRD 1.0")) {
        candidate.sourceDiagnostics = { emptyElements: [], namespaceError: errMsg };
      }
      xmlGap = {
        fieldPath: "input", btCode: "BT-24", ruleId: "UNSUPPORTED-XML",
        reason: errMsg,
        howToProvide: errMsg.includes("Legacy ZUGFeRD 1.0")
          ? "Request a ZUGFeRD 2.x / Factur-X 1.0 (EN 16931 CII D16B) or XRechnung 3.0 invoice from the issuer."
          : "Provide a UBL invoice or credit note, CII invoice, or PrestaShop order.",
      };
    }
  } else if (parsedJson) {
    parsedJson = unwrapInvoice(parsedJson);
    const vendor = vendorInput(parsedJson);
    const isStripe =
      parsedJson.object === "invoice" ||
      parsedJson.lines?.object === "list" ||
      /^in_/.test(String(parsedJson.id));
    const isShopify =
      Array.isArray(parsedJson.line_items) &&
      (parsedJson.order_number !== undefined ||
        parsedJson.billing_address !== undefined ||
        parsedJson.taxes_included !== undefined ||
        parsedJson.financial_status !== undefined);

    if (vendor) {
      sourceKind = vendor.kind;
      candidate = mapGenericErpJson({ ...parsedJson, ...vendor.fields }, profile);
    } else if (isStripe) {
      sourceKind = "stripe-json";
      candidate = mapStripeJson(parsedJson, profile);
    } else if (isShopify) {
      sourceKind = "shopify-json";
      candidate = mapShopifyJson(parsedJson, profile);
    } else {
      sourceKind = "erp-json";
      candidate = mapGenericErpJson(parsedJson, profile, suppliedNets);
      restoreSuppliedNets();
    }
  } else if (
    rawString.includes("\n") &&
    /^(?:sep=[,;\t]\r?\n)?[^\r\n]+[,;\t][^\r\n]+/.test(rawString.replace(/^\uFEFF/, "").split(/\r?\n/)[0] ?? "") &&
    !/^(?:invoice|facture|rechnung)\s*[:#]/i.test(rawString.replace(/^\uFEFF/, "").trim())
  ) {
    sourceKind = "csv";
    candidate = mapCsvRows(rawString, profile);
  } else {
    sourceKind = "plain-text";
    if (options.ai && options.allowAi !== false) {
      aiAttempted = true;
      const aiRes = await runWorkersAiExtraction(options.ai, rawString, profile);
      aiTokensUsed += aiRes.tokensUsed;
      if (aiRes.failed) aiCallFailed = true;
      if (aiRes.parsed) {
        usedWorkersAi = true;
        candidate = mapGenericErpJson(aiRes.parsed, profile);
        const source = mapPlainTextHeuristic(rawString, profile);
        candidate.invoiceNumber = source.invoiceNumber;
        candidate.seller.vatId = source.seller.vatId;
        candidate.seller.legalRegistrationId = source.seller.legalRegistrationId;
        candidate.seller.taxRegistrationId = source.seller.taxRegistrationId;
        candidate.payment.iban = source.payment.iban;
      } else {
        candidate = mapPlainTextHeuristic(rawString, profile);
      }
    } else {
      candidate = mapPlainTextHeuristic(rawString, profile);
    }
  }

  if (options.profile) candidate.profile = options.profile;

  // Normalize before the first validation, including drafts that never need a repair turn.
  if (candidate.seller.vatId) candidate.seller.vatId = candidate.seller.vatId.replace(/[\s-]+/g, "").toUpperCase();
  if (candidate.payment.iban) candidate.payment.iban = candidate.payment.iban.replace(/[\s-]+/g, "").toUpperCase();

  // Capture immutable pre-repair baseline before any self-repair turns
  const originalInvoice = structuredClone(candidate);

  // Verifier Turn 1
  let report = validateInvoice(candidate, { profile: candidate.profile ?? profile });
  verificationTurns.push({
    turn: 1,
    strategy: usedWorkersAi ? "workers-ai-extract" : "heuristic-parse",
    valid: report.valid,
    errorCount: report.errors.length,
    fixedRules: [],
    remainingRules: report.errors.map((e) => e.ruleId),
    notes:
      report.errors.length === 0
        ? `Mapped ${sourceKind} cleanly with 0 EN 16931 errors on Turn 1.`
        : `Detected ${report.errors.length} EN 16931 rule violation(s) on initial extraction.`,
  });

  // For inbound XML: only auto-repair penny math when explicitly requested (`autoRepairXmlMath !== false` for /map,
  // while keeping Turn 1 trace showing exact XML math errors that were caught & repaired!)
  const shouldRepair =
    !xmlGap && !report.valid && (sourceKind !== "xml" || options.autoRepairXmlMath !== false);

  // Verifier Turn 2: Deterministic Self-Repair (normalizes UN/ECE units, ISO countries, penny totals)
  if (shouldRepair && !report.valid) {
    const prevRuleIds = new Set(report.errors.map((e) => e.ruleId));
    candidate = applyDeterministicSelfRepair(candidate, candidate.profile ?? profile);
    restoreSuppliedNets();
    report = validateInvoice(candidate, { profile: candidate.profile ?? profile });
    const nowRuleIds = new Set(report.errors.map((e) => e.ruleId));
    const fixedRules = Array.from(prevRuleIds).filter((id) => !nowRuleIds.has(id));

    verificationTurns.push({
      turn: 2,
      strategy: "deterministic-self-repair",
      valid: report.valid,
      errorCount: report.errors.length,
      fixedRules,
      remainingRules: Array.from(nowRuleIds),
      notes:
        fixedRules.length > 0
          ? `Deterministic repair resolved ${fixedRules.length} rule(s): ${fixedRules.join(", ")}.`
          : "Deterministic normalization completed; remaining issues require missing party/routing fields.",
    });
  }

  // Verifier Turn 3: Workers AI Self-Correction Turn (if env.AI is enabled and semantic gaps might hide in raw payload)
  if (shouldRepair && !report.valid && options.ai && options.allowAi !== false) {
    const prevRuleIds = new Set(report.errors.map((e) => e.ruleId));
    aiAttempted = true;
    const aiRetry = await runWorkersAiExtraction(
      options.ai,
      rawString,
      candidate.profile ?? profile,
      report.errors
    );
    aiTokensUsed += aiRetry.tokensUsed;
    if (aiRetry.failed) aiCallFailed = true;
    if (aiRetry.parsed) {
      usedWorkersAi = true;
      const aiCandidate = applyDeterministicSelfRepair(
        mapGenericErpJson(aiRetry.parsed, candidate.profile ?? profile),
        candidate.profile ?? profile
      );
      // Merge only non-empty extracted fields from AI into candidate so we never lose already-valid fields
      if (!candidate.buyerReference && aiCandidate.buyerReference) {
        candidate.buyerReference = aiCandidate.buyerReference;
      }
      if (!candidate.seller.contact && aiCandidate.seller.contact) {
        candidate.seller.contact = aiCandidate.seller.contact;
      }
      candidate = applyDeterministicSelfRepair(candidate, candidate.profile ?? profile);
      restoreSuppliedNets();
      report = validateInvoice(candidate, { profile: candidate.profile ?? profile });
    }
    const nowRuleIds = new Set(report.errors.map((e) => e.ruleId));
    const fixedRules = Array.from(prevRuleIds).filter((id) => !nowRuleIds.has(id));

    verificationTurns.push({
      turn: 3,
      strategy: "workers-ai-self-repair",
      valid: report.valid,
      errorCount: report.errors.length,
      fixedRules,
      remainingRules: Array.from(nowRuleIds),
      notes: report.valid
        ? "Workers AI self-correction extracted remaining fields and passed deterministic verification."
        : `Completed 3-turn verification loop; ${report.errors.length} genuine human-input gap(s) flagged for review.`,
    });
  }

  return {
    invoice: candidate,
    originalInvoice,
    validation: report,
    sourceKind,
    usedWorkersAi,
    aiAttempted,
    aiCallFailed,
    aiTokensUsed,
    turnsExecuted: verificationTurns.length,
    verificationTurns,
    humanInputGaps: [...(xmlGap ? [xmlGap] : []), ...collectHumanInputGaps(report, candidate)],
  };
}
