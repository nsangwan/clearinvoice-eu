import {
  extractPartyName,
  invoiceNumberOf,
  issueDateOf,
  safeJsonParse,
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
  TaxCategoryCode,
  ValidationIssue,
  ValidationReport,
  recalculateInvoiceTotals,
  round2,
} from "../engine/model";
import {
  normalizeCountryCode,
  normalizeUnitCode,
} from "../engine/codes";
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
  validation: ValidationReport;
  sourceKind: VendorKind | "stripe-json" | "shopify-json" | "erp-json" | "xml" | "csv" | "plain-text" | "pdf-text";
  usedWorkersAi: boolean;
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

function sellerVat(obj: Record<string, any>, seller: Record<string, any>): string {
  return identifier(seller.vatId, seller.vat_id, seller.vatNumber, seller.vat_number,
    seller.vat?.id, seller.vat?.number, seller.vat, seller.tax?.vatId, seller.tax?.vat_id,
    obj.sellerVatId, obj.seller_vat_id, obj.seller_vat, obj.sellerVatNumber, obj.seller_vat_number);
}

function paymentIban(obj: Record<string, any>, seller: Record<string, any>): string {
  const payment = obj.payment;
  return identifier(payment?.iban, payment?.IBAN, payment?.bankAccount?.iban, payment?.bank_account?.iban,
    payment?.bank?.iban, payment?.account?.iban, payment?.accountIban, payment?.account_iban,
    obj.iban, obj.IBAN, obj.paymentIban, obj.payment_iban, obj.bankAccount?.iban, obj.bank_account?.iban,
    seller.iban, seller.bankAccount?.iban, seller.bank_account?.iban, seller.bank?.iban, obj.seller_iban);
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

  sellerVatId = identifier(sellerVatId, sellerVat(obj, obj.seller ?? obj.merchant ?? {}));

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

  const lines: InvoiceLine[] = rawLines.map((item: any, idx: number) => {
    const qty = Number(item.quantity ?? 1) || 1;
    // Stripe stores amounts in minor currency units (cents for EUR/USD/GBP)
    const rawUnitCents =
      item.price?.unit_amount ??
      item.unit_amount ??
      (item.amount !== undefined ? Number(item.amount) / qty : 0);
    const unitPrice = round2(Number(rawUnitCents) / 100);
    const rawUnitName =
      item.price?.transform_quantity?.divide_by_label ??
      item.price?.metadata?.unit ??
      item.metadata?.unit ??
      item.unit ??
      (/\bhours?\b/i.test(String(item.description ?? "")) ? "hours" : "C62");
    const unitCode = normalizeUnitCode(rawUnitName);
    const linePct = numeric(item.tax_rates?.[0]?.percentage) ?? defaultTaxRate;
    const taxCategory: TaxCategoryCode = linePct === 0 ? "AE" : "S";

    return {
      id: String(idx + 1),
      name: String(item.description ?? item.price?.nickname ?? `Item ${idx + 1}`).trim(),
      quantity: qty,
      unitCode,
      unitPrice: Math.max(0, unitPrice),
      lineNetAmount: round2(qty * Math.max(0, unitPrice)),
      taxCategory,
      taxPercent: taxCategory === "S" ? linePct : 0,
    };
  });

  const allowancesCharges: DocumentAllowanceCharge[] = [];
  const discountCents =
    Number(obj.total_discount_amounts?.[0]?.amount ?? obj.discount_amount ?? 0) || 0;
  if (discountCents > 0) {
    allowancesCharges.push({
      isCharge: false,
      amount: round2(discountCents / 100),
      reason: String(obj.discount?.coupon?.name ?? "Promotional discount"),
      taxCategory: defaultTaxRate === 0 ? "Z" : "S",
      taxPercent: defaultTaxRate,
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
      ...(sellerVatId ? { vatId: sellerVatId } : {}),
      ...(obj.metadata?.seller_siret
        ? { legalRegistrationId: String(obj.metadata.seller_siret), legalRegistrationScheme: "0002" }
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
      paymentTerms: obj.due_date ? `Due by ${toIsoDate(obj.due_date)}` : "Net 30 days",
      ...(iban ? { iban } : {}),
      ...(obj.metadata?.bic ? { bic: String(obj.metadata.bic).toUpperCase() } : {}),
    },
    lines,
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

  return recalculateInvoiceTotals(base);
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

  const lines: InvoiceLine[] = (Array.isArray(obj.line_items) ? obj.line_items : []).map(
    (item: any, idx: number) => {
      const qty = Number(item.quantity ?? 1) || 1;
      const lineTaxRate = shopifyRate(item.tax_lines?.[0]?.rate) ?? orderTaxRate;
      const rawPrice = Number(item.price ?? 0) || 0;
      const netUnitPrice =
        taxesIncluded && lineTaxRate !== undefined && lineTaxRate > 0
          ? round2(rawPrice / (1 + lineTaxRate / 100))
          : round2(rawPrice);
      const discount = round2(Number(item.total_discount ?? 0));
      const unitCode = normalizeUnitCode(item.unit ?? item.fulfillment_unit ?? "pieces");
      const taxCategory: TaxCategoryCode = lineTaxRate === 0 ? "K" : "S";

      return {
        id: String(idx + 1),
        name: String(item.title ?? item.name ?? `SKU-${idx + 1}`).trim(),
        ...(item.sku ? { sellerItemId: String(item.sku) } : {}),
        quantity: qty,
        unitCode,
        unitPrice: netUnitPrice,
        ...(discount > 0 ? { allowanceAmount: discount } : {}),
        lineNetAmount: round2(qty * netUnitPrice - discount),
        taxCategory,
        taxPercent: taxCategory === "S" ? lineTaxRate : 0,
      };
    }
  );

  const allowancesCharges: DocumentAllowanceCharge[] = [];
  for (const ship of Array.isArray(obj.shipping_lines) ? obj.shipping_lines : []) {
    const amt = round2(Number(ship.price ?? 0));
    if (amt > 0) {
      allowancesCharges.push({
        isCharge: true,
        amount: amt,
        reason: String(ship.title ?? "Freight & Shipping"),
        taxCategory: orderTaxRate === 0 ? "K" : "S",
        taxPercent: orderTaxRate,
      });
    }
  }

  const iban = identifier(sellerObj.iban, obj.payment_details?.iban, paymentIban(obj, sellerObj));
  const vatId = sellerVat(obj, sellerObj);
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
      ...(vatId ? { vatId } : {}),
      ...(sellerObj.registration_id
        ? { legalRegistrationId: String(sellerObj.registration_id) }
        : {}),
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
      paymentTerms: String(obj.payment_terms?.payment_terms_name ?? "Net 30 days"),
      ...(iban ? { iban } : {}),
    },
    lines,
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

  return recalculateInvoiceTotals(base);
}

/**
 * Deterministic mapper for generic/custom ERP JSON or partial canonical EN16931Invoice JSON.
 */
function mapGenericErpJson(obj: Record<string, any>, profile: InvoiceProfile): EN16931Invoice {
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

  const lines: InvoiceLine[] = (Array.isArray(rawLines) ? rawLines : []).map((ln: any, idx: number) => {
    const qty = Number(ln.quantity ?? ln.qty ?? 1);
    const unitPrice = Number(ln.unitPrice ?? ln.unit_price ?? ln.price ?? ln.rate ?? 0);
    const allowanceAmount = Number(ln.allowanceAmount ?? ln.allowance_amount ?? ln.discount ?? 0) || 0;
    const chargeAmount = Number(ln.chargeAmount ?? ln.charge_amount ?? ln.surcharge ?? 0) || 0;
    const pct = numeric(ln.taxPercent ?? ln.tax_percent ?? ln.vatRate ?? ln.vat_rate ?? ln.vat_percent ?? ln.tax_rate) ?? defaultVat;
    const rawCat = String(ln.taxCategory ?? ln.tax_category ?? ln.vat_category ?? (pct === 0 ? "Z" : "S"))
      .trim()
      .toUpperCase() as TaxCategoryCode;
    const rawNet = ln.lineNetAmount ?? ln.line_net_amount ?? ln.net_amount;

    return {
      id: String(ln.id ?? ln.line_id ?? idx + 1),
      ...(ln.sellerItemId ? { sellerItemId: String(ln.sellerItemId) } : {}),
      name: String(ln.name ?? ln.item_name ?? ln.description ?? ln.title ?? `Item ${idx + 1}`).trim(),
      ...(ln.description && ln.name ? { description: String(ln.description) } : {}),
      quantity: Number.isFinite(qty) ? qty : 1,
      unitCode: normalizeUnitCode(ln.unitCode ?? ln.unit_code ?? ln.unit ?? ln.uom ?? "C62"),
      unitPrice: Number.isFinite(unitPrice) ? unitPrice : 0,
      ...(allowanceAmount > 0 ? { allowanceAmount } : {}),
      ...(chargeAmount > 0 ? { chargeAmount } : {}),
      lineNetAmount:
        rawNet !== undefined && Number.isFinite(Number(rawNet))
          ? Number(rawNet)
          : round2(qty * unitPrice - allowanceAmount + chargeAmount),
      taxCategory: rawCat,
      taxPercent: rawCat === "S" ? pct : 0,
    };
  });

  const iban = paymentIban(obj, sellerSrc);
  const vatId = sellerVat(obj, sellerSrc);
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
      ...(sellerSrc.legalRegistrationId ?? sellerSrc.siret ?? sellerSrc.siren
        ? {
            legalRegistrationId: String(
              sellerSrc.legalRegistrationId ?? sellerSrc.siret ?? sellerSrc.siren
            ).trim(),
            ...(sellerSrc.legalRegistrationScheme || sellerSrc.siret || sellerSrc.siren
              ? {
                  legalRegistrationScheme: String(
                    sellerSrc.legalRegistrationScheme ?? "0002"
                  ),
                }
              : {}),
          }
        : {}),
      ...(vatId ? { vatId } : {}),
      ...(sellerSrc.taxRegistrationId ? { taxRegistrationId: String(sellerSrc.taxRegistrationId) } : {}),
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
      paymentTerms: String(
        obj.payment?.paymentTerms ?? obj.paymentTerms ?? "Net 30 days"
      ),
      ...(obj.payment?.remittanceInformation
        ? { remittanceInformation: String(obj.payment.remittanceInformation) }
        : {}),
      ...(iban ? { iban } : {}),
      ...(obj.payment?.accountName ? { accountName: String(obj.payment.accountName) } : {}),
      ...(obj.payment?.bic ?? obj.bic ? { bic: String(obj.payment?.bic ?? obj.bic).toUpperCase() } : {}),
    },
    lines,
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

/**
 * Deterministic CSV invoice mapper (header + line rows).
 */
function mapCsvRows(csvText: string, profile: InvoiceProfile): EN16931Invoice {
  const rows = csvText
    .trim()
    .split(/\r?\n/)
    .map((r) => r.trim())
    .filter(Boolean);
  if (rows.length < 2) {
    throw new Error("CSV input requires a header row and at least one item row.");
  }
  const splitCsv = (line: string): string[] => {
    const res: string[] = [];
    let cur = "";
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        inQuotes = !inQuotes;
      } else if ((ch === "," || ch === ";") && !inQuotes) {
        res.push(cur.trim());
        cur = "";
      } else {
        cur += ch;
      }
    }
    res.push(cur.trim());
    return res;
  };

  const headers = splitCsv(rows[0]).map(normalizeHeader);
  const records = rows.slice(1).map((line) => {
    const cols = splitCsv(line);
    const rec: Record<string, string> = {};
    headers.forEach((h, i) => {
      rec[h] = cols[i] ?? "";
    });
    return rec;
  });

  const first = records[0];
  const sellerCC = normalizeCountryCode(first.seller_country || first.seller_country_code);
  const buyerCC = normalizeCountryCode(first.buyer_country || first.buyer_country_code);

  const lines: InvoiceLine[] = records.map((rec, idx) => {
    const qty = Number(rec.quantity || rec.qty || 1) || 1;
    const price = Number(rec.unit_price || rec.price || 0) || 0;
    const pct = numeric(rec.vat_rate || rec.tax_percent || rec.tax_rate);
    return {
      id: String(idx + 1),
      name: rec.item_name || rec.description || rec.item || `Item ${idx + 1}`,
      quantity: qty,
      unitCode: normalizeUnitCode(rec.unit || rec.unit_code || "C62"),
      unitPrice: price,
      lineNetAmount: round2(qty * price),
      taxCategory: pct === 0 ? "Z" : "S",
      taxPercent: pct,
    };
  });

  const iban = first.iban || first.seller_iban;
  return recalculateInvoiceTotals({
    profile,
    invoiceNumber: invoiceNumberOf(first),
    issueDate: toIsoDate(issueDateOf(first)),
    ...(first.due_date ? { dueDate: toIsoDate(first.due_date) } : {}),
    typeCode: "380",
    currencyCode: (first.currency_code || first.currency || "EUR").toUpperCase(),
    ...(first.buyer_reference || first.leitweg_id
      ? { buyerReference: first.buyer_reference || first.leitweg_id }
      : {}),
    seller: {
      name: partyName(first, sellerHeaders, "seller"),
      ...(first.seller_vat || first.seller_vat_id
        ? { vatId: first.seller_vat || first.seller_vat_id }
        : {}),
      address: {
        ...(first.seller_street ? { line1: first.seller_street } : {}),
        ...(first.seller_city ? { city: first.seller_city } : {}),
        ...(first.seller_zip ? { postalCode: first.seller_zip } : {}),
        countryCode: sellerCC,
      },
    },
    buyer: {
      name: partyName(first, buyerHeaders, "buyer"),
      ...(first.buyer_vat || first.buyer_vat_id
        ? { vatId: (first.buyer_vat || first.buyer_vat_id).replace(/\s+/g, "").toUpperCase() }
        : {}),
      address: {
        ...(first.buyer_street ? { line1: first.buyer_street } : {}),
        ...(first.buyer_city ? { city: first.buyer_city } : {}),
        ...(first.buyer_zip ? { postalCode: first.buyer_zip } : {}),
        countryCode: buyerCC,
      },
    },
    payment: {
      meansCode: iban ? "58" : "48",
      paymentTerms: "Net 30 days",
      ...(iban ? { iban } : {}),
    },
    lines,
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
  const lines: InvoiceLine[] = [];
  const lineRegex =
    /(\d+(?:\.\d+)?)\s*(hours?|hrs?|days?|pieces?|pcs|units?|months?|licenses?)?\s*(?:of|x|\*)?\s*([A-Za-z][A-Za-z0-9 &/_-]{2,50}?)\s*(?:at|@|for|-)\s*(?:€|EUR\s*)?(\d+(?:\.\d+)?)/gi;
  let m: RegExpExecArray | null;
  while ((m = lineRegex.exec(text)) !== null) {
    const qty = Number(m[1]) || 1;
    const unitCode = normalizeUnitCode(m[2] || "C62");
    const name = m[3].trim();
    const unitPrice = Number(m[4]) || 0;
    lines.push({
      id: String(lines.length + 1),
      name,
      quantity: qty,
      unitCode,
      unitPrice,
      lineNetAmount: round2(qty * unitPrice),
      taxCategory: vatPct === 0 ? "AE" : "S",
      taxPercent: vatPct,
    });
  }

  if (lines.length === 0) {
    const amtMatch = /(?:amount|net|subtotal|total)\s*[:=]?\s*(?:€|EUR\s*)?(\d+(?:\.\d+)?)/i.exec(
      text
    );
    const price = numeric(amtMatch?.[1]);
    if (price !== undefined) lines.push({
      id: "1",
      name: "Professional Services",
      quantity: 1,
      unitCode: "C62",
      unitPrice: price,
      lineNetAmount: round2(price),
      taxCategory: vatPct === 0 ? "AE" : "S",
      taxPercent: vatPct,
    });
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
      paymentTerms: "Net 30 days",
      ...(iban ? { iban } : {}),
    },
    lines,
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
): Promise<{ parsed: Record<string, any> | null; tokensUsed: number }> {
  const truncatedInput = rawText.slice(0, 7000);
  const errorFeedback = priorIssues?.length
    ? `\nFix these EN 16931 validation issues using ONLY facts present in the source input (do NOT invent fake VAT IDs or IBANs):\n${priorIssues
        .map((e) => `- [${e.ruleId} / ${e.btCode}] ${e.fieldPath}: ${e.message}`)
        .join("\n")}`
    : "";

  const systemPrompt = [
    "You are ClearInvoice EU's deterministic EN 16931 semantic invoice extractor.",
    "Extract the input into a strict JSON object matching EN16931Invoice:",
    `{ "invoiceNumber": string, "issueDate": "YYYY-MM-DD", "dueDate"?: "YYYY-MM-DD", "typeCode": "380"|"381", "currencyCode": "EUR"|ISO4217, "buyerReference"?: string, "orderReference"?: string,`,
    `"seller": { "name": string, "vatId"?: string, "legalRegistrationId"?: string, "address": { "line1"?: string, "city"?: string, "postalCode"?: string, "countryCode": "ISO-2" }, "contact"?: { "name"?: string, "phone"?: string, "email"?: string } },`,
    `"buyer": { "name": string, "vatId"?: string, "legalRegistrationId"?: string, "address": { "line1"?: string, "city"?: string, "postalCode"?: string, "countryCode": "ISO-2" } },`,
    `"payment": { "meansCode": "58"|"30"|"48", "paymentTerms"?: string, "iban"?: string, "bic"?: string },`,
    `"lines": [{ "id": string, "name": string, "quantity": number, "unitCode": "C62"|"HUR"|"DAY"|"MON"|"KGM"|"LS", "unitPrice": number, "taxCategory": "S"|"Z"|"E"|"AE"|"K", "taxPercent": number }] }`,
    `Target profile: ${profile}. Convert Stripe cent integers to major decimal units (e.g. 15000 -> 150.00). Never invent VAT IDs or IBANs not present in the input. Respond with JSON ONLY.`,
  ].join(" ");

  try {
    const resp = (await ai.run(WORKERS_AI_MODEL as any, {
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: `SOURCE INPUT:\n${truncatedInput}${errorFeedback}` },
      ],
      max_tokens: 1400,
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
      Math.ceil((systemPrompt.length + truncatedInput.length + text.length) / 4);
    return {
      parsed: extractFirstJsonObject(text),
      tokensUsed: usageTokens,
    };
  } catch {
    return { parsed: null, tokensUsed: 0 };
  }
}

/**
 * Deterministic normalization & arithmetic repair pass used inside the 3-turn verifier loop.
 * Fixes normalizable code lists, currency casing, unit names, country names, and penny totals
 * WITHOUT fabricating missing legal/tax identifiers.
 */
export function applyDeterministicSelfRepair(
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
    const unitPrice = line.unitPrice < 0 ? Math.abs(line.unitPrice) : line.unitPrice;
    const taxCategory = (line.taxCategory ? String(line.taxCategory).trim().toUpperCase() : "S") as TaxCategoryCode;
    return {
      ...line,
      id: line.id?.trim() || String(idx + 1),
      unitCode: normalizeUnitCode(line.unitCode),
      unitPrice,
      taxCategory,
    };
  });

  if (Array.isArray(next.allowancesCharges)) {
    next.allowancesCharges = next.allowancesCharges.map((ac) => ({
      ...ac,
      taxCategory: (ac.taxCategory ? String(ac.taxCategory).trim().toUpperCase() : "S") as TaxCategoryCode,
    }));
  }

  if (!next.payment) {
    next.payment = { meansCode: "48", paymentTerms: "Net 30 days" };
  }
  if (!next.dueDate && !next.payment.paymentTerms?.trim()) {
    next.payment.paymentTerms = "Net 30 days";
  }

  return recalculateInvoiceTotals(next);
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
  const profile: InvoiceProfile = options.profile ?? "EN16931";
  const verificationTurns: VerificationTurnTrace[] = [];
  let aiTokensUsed = 0;
  let usedWorkersAi = false;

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
    } catch {
      candidate = mapGenericErpJson({}, profile);
      xmlGap = {
        fieldPath: "input", btCode: "BT-24", ruleId: "UNSUPPORTED-XML",
        reason: "Unsupported or malformed XML document.",
        howToProvide: "Provide a UBL invoice or credit note, CII invoice, or PrestaShop order.",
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
      candidate = mapGenericErpJson(parsedJson, profile);
    }
  } else if (
    rawString.includes("\n") &&
    /^[\w" -]+[,;][\w" -]+(?:[,;]|$)/.test(rawString.split(/\r?\n/)[0] ?? "")
  ) {
    sourceKind = "csv";
    candidate = mapCsvRows(rawString, profile);
  } else {
    sourceKind = "plain-text";
    if (options.ai && options.allowAi !== false) {
      const aiRes = await runWorkersAiExtraction(options.ai, rawString, profile);
      aiTokensUsed += aiRes.tokensUsed;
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
    const aiRetry = await runWorkersAiExtraction(
      options.ai,
      rawString,
      candidate.profile ?? profile,
      report.errors
    );
    aiTokensUsed += aiRetry.tokensUsed;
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
    validation: report,
    sourceKind,
    usedWorkersAi,
    aiTokensUsed,
    turnsExecuted: verificationTurns.length,
    verificationTurns,
    humanInputGaps: [...(xmlGap ? [xmlGap] : []), ...collectHumanInputGaps(report, candidate)],
  };
}
