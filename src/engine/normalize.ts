import type { EN16931Invoice } from "./model";

type Fields = Record<string, unknown>;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const WRAPPER_KEYS = ["invoice", "input", "payload", "data", "json", "document", "body"] as const;
const TOP_LEVEL_INVOICE_KEYS = [
  "seller", "buyer", "lines", "line_items", "lineItems", "items",
] as const;
const MAX_JSON_DEPTH = 64;
const MAX_JSON_CHARS = 512_000;
const MAX_SANITIZE_NODES = 10_000;

const isObject = (v: unknown): v is Fields => !!v && typeof v === "object" && !Array.isArray(v);
const nonblank = (v: unknown) => typeof v === "string" && v.trim() ? v.trim() : undefined;
const identifier = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? String(v) : nonblank(v);

/** Recursively strips prototype-pollution keys from plain objects and arrays with depth, node-count & cycle guards. */
export function sanitizePlainValue<T>(
  value: T,
  depth = 0,
  seen = new WeakSet<object>(),
  budget = { nodes: 0 }
): T {
  if (depth > MAX_JSON_DEPTH) {
    throw new Error("Payload exceeds maximum nesting depth.");
  }
  budget.nodes += 1;
  if (budget.nodes > MAX_SANITIZE_NODES) {
    throw new Error("Payload exceeds maximum allowed size.");
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) throw new Error("Circular reference in payload.");
    seen.add(value);
    const out = value.map((item) => sanitizePlainValue(item, depth + 1, seen, budget));
    seen.delete(value);
    return out as unknown as T;
  }
  if (!isObject(value)) return value;
  if (seen.has(value)) throw new Error("Circular reference in payload.");
  seen.add(value);
  const clean: Fields = {};
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    clean[key] = sanitizePlainValue(value[key], depth + 1, seen, budget);
  }
  seen.delete(value);
  return clean as T;
}

function stripJsonFence(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith("```") || !trimmed.endsWith("```") || trimmed.length < 6) {
    return trimmed;
  }
  return trimmed.slice(3, -3).replace(/^json(?=\s|$)/i, "").trim();
}

/**
 * Safely parses JSON (including markdown-fenced or double-stringified JSON)
 * while stripping `__proto__`, `constructor`, and `prototype` keys and enforcing depth limits.
 */
export function safeJsonParse(raw: string): unknown {
  if (raw.length > MAX_JSON_CHARS) {
    throw new Error("Payload exceeds maximum allowed size.");
  }
  const cleaned = stripJsonFence(raw);
  const first = sanitizePlainValue(JSON.parse(cleaned));
  if (typeof first === "string") {
    if (first.length > MAX_JSON_CHARS) {
      throw new Error("Payload exceeds maximum allowed size.");
    }
    const inner = stripJsonFence(first);
    if (inner.startsWith("{") || inner.startsWith("[")) {
      let second: unknown;
      try {
        second = JSON.parse(inner);
      } catch {
        return first;
      }
      return sanitizePlainValue(second);
    }
  }
  return first;
}

/** Parses a JSON string (optionally fenced or double-stringified) into a sanitized plain object. */
export function parseJsonObjectString(value: unknown): Fields | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = stripJsonFence(value);
  if (!cleaned.startsWith("{") && !cleaned.startsWith('"')) return undefined;
  try {
    const parsed = safeJsonParse(cleaned);
    return isObject(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export function unwrapInvoice(source: Fields): Fields {
  let current = sanitizePlainValue(source);
  // Bound repeated decoding independently of JSON depth (each layer may be a string).
  for (let depth = 0; depth < 4; depth++) {
    // Even blank fields mark a record. Never replace it with a nested document.
    if (invoiceNumberKeys.some(key => Object.hasOwn(current, key)) ||
        sellerAliases.some(key => Object.hasOwn(current, key)) ||
        buyerAliases.some(key => Object.hasOwn(current, key)) ||
        (isObject(current.header) && invoiceNumberOf(current)) ||
        TOP_LEVEL_INVOICE_KEYS.some(key => current[key] !== undefined)) break;
    let next: Fields | undefined;
    for (const key of WRAPPER_KEYS) {
      const value = current[key];
      next = isObject(value) ? value : parseJsonObjectString(value);
      if (next) break;
    }
    if (!next) break;
    current = next;
  }
  return current;
}

const invoiceNumberCodes = ["BT-1", "bt1", "BT1", "bt_1", "bt-1", "BT_1"] as const;
const invoiceNumberKeys = [
  "invoiceNumber", "invoice_number", "invoiceNo", "invoice_no", ...invoiceNumberCodes,
  "invNumber", "inv_number", "invNo", "inv_no",
  "invoiceNum", "invoice_num", "invNum", "inv_num",
  "invoiceCode", "invoice_code", "invoiceNr", "invoice_nr", "invoice no", "Invoice Number",
  "documentNumber", "document_number", "docNumber", "doc_number",
  "documentId", "document_id", "docId", "doc_id",
  "billNumber", "bill_number", "billId", "bill_id",
  "receiptNumber", "receipt_number",
  "facture_number", "factureNumber", "factureNo", "facture_no", "numero_facture", "numeroFacture",
  "rechnungsnummer", "Rechnungsnummer", "rechnung_nr", "rechnungs_nr", "rechnungNr", "rechnungsNr",
  "invoiceRef", "invoice_ref",
  "invoice_id", "invoiceId", "number", "invoice.number", "invoice.invoiceNumber",
] as const;

export function invoiceNumberOf(source: Fields) {
  for (const key of invoiceNumberKeys) {
    const value = identifier(source[key]);
    if (value !== undefined) return value;
  }
  const header = source.header;
  if (isObject(header)) {
    for (const key of ["invoiceNumber", "invoice_number", ...invoiceNumberCodes, "number",
      "invoiceNo", "invoice_no", "invoiceNr", "invoice_nr", "invoiceNum", "invoice_num"]) {
      const value = identifier(header[key]);
      if (value !== undefined) return value;
    }
  }
  // A Stripe resource ID or an outer envelope ID is not a seller invoice number.
  if ((TOP_LEVEL_INVOICE_KEYS.some(key => source[key] !== undefined) ||
       sellerAliases.some(key => source[key] !== undefined) || buyerAliases.some(key => source[key] !== undefined) ||
       issueDateOf(source)) &&
      source.object !== "invoice" && !(isObject(source.lines) && source.lines.object === "list") &&
      !/^in_/.test(nonblank(source.id) ?? "") &&
      !WRAPPER_KEYS.some(key => source[key] !== undefined)) {
    const id = identifier(source.id);
    if (id) return id;
  }
  return identifier(source.reference) ?? "";
}

export function unixDate(value: number) {
  const ms = Math.abs(value) < 1e11 ? value * 1000 : value;
  return Math.abs(ms) <= 8.64e15 ? new Date(ms).toISOString().slice(0, 10) : "";
}

export function issueDateOf(source: Fields) {
  for (const key of ["issueDate", "issue_date", "invoiceDate", "invoice_date", "date", "issuedAt", "issued_at", "created"]) {
    const value = source[key];
    if (typeof value === "number" && Number.isFinite(value)) return unixDate(value);
    const text = nonblank(value);
    if (text) return text;
  }
}

const sellerAliases = [
  "seller.name", "supplier.name", "vendor.name",
  "seller_name", "sellerName", "seller_legal_name", "sellerLegalName",
  "supplier_name", "supplierName", "supplier_legal_name", "supplierLegalName",
  "vendor_name", "vendorName",
  "merchant_name", "merchantName", "account_name", "accountName", "issuer_name", "issuerName",
  "from_name", "fromName", "company_name", "companyName", "business_name", "businessName",
  "sender_name", "senderName", "biller_name", "billerName", "provider_name", "providerName",
  "BT-27", "bt27", "BT27", "bt_27", "bt-27", "BT_27",
  "from", "issuer", "company", "vendor", "supplier", "merchant", "sender", "biller", "provider",
  "vendeur", "verkaeufer", "verkäufer",
];
const buyerAliases = [
  "buyer_name", "buyerName", "buyer_legal_name", "buyerLegalName",
  "customer_name", "customerName", "customer_legal_name", "customerLegalName",
  "client_name", "clientName",
  "recipient_name", "recipientName", "to_name", "toName",
  "buyer_company", "buyerCompany", "customer_company", "customerCompany",
  "BT-44", "bt44", "BT44", "bt_44", "bt-44", "BT_44",
  "bill_to", "billTo", "to", "recipient", "customer", "client",
  "acheteur", "kaeufer", "käufer",
];

const partyNameFields = [
  "name", "legalName", "legal_name", "companyName", "company_name",
  "registrationName", "registration_name", "tradingName", "trading_name",
  "businessName", "business_name", "organization", "org_name",
  "displayName", "display_name", "fullName", "full_name",
] as const;

export function extractPartyName(candidate: unknown, role: "seller" | "buyer"): string | undefined {
  if (typeof candidate === "string") return nonblank(candidate);
  if (!isObject(candidate)) return undefined;
  const codes = role === "seller" ? ["BT-27", "bt27"] : ["BT-44", "bt44"];
  for (const party of [candidate, candidate.party, candidate.legalEntity, candidate.legal_entity]) {
    if (!isObject(party)) continue;
    for (const field of [...partyNameFields, ...codes]) {
      const value = nonblank(party[field]);
      if (value) return value;
    }
  }
  return undefined;
}

function currencyText(value: unknown): string | undefined {
  if (isObject(value)) return nonblank(value.code)?.toUpperCase();
  return nonblank(value)?.toUpperCase();
}

function toFiniteNumber(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  const text = nonblank(value);
  return text && Number.isFinite(Number(text)) ? Number(text) : undefined;
}

// Only read explicit seller fields and bounded ID wrappers. An invalid value
// blocks lower-priority aliases, and a generic tax ID is never a VAT ID.
export function sellerIdentifiers(source: Fields, party: unknown) {
  const seller = isObject(party) ? party : {};
  function read(fields: Fields, key: string): unknown {
    return Object.hasOwn(fields, key) ? fields[key] : undefined;
  }
  function first(...values: unknown[]) {
    for (let value of values) {
      if (value == null || (typeof value === "string" && !value.trim())) continue;
      for (let depth = 0; depth < 3 && isObject(value); depth++) {
        value = read(value, "value") ?? read(value, "id") ?? read(value, "number");
      }
      return nonblank(value);
    }
  }
  const local = (...names: string[]) => names.map(name => read(seller, name));
  const flat = (...names: string[]) => names.map(name => read(source, name));
  const tax = read(seller, "tax");
  const vatId = first(
    ...local("vatId", "vat_id", "vatNumber", "vat_number", "BT-31", "vat"),
    ...(isObject(tax) ? [read(tax, "vatId"), read(tax, "vat_id")] : []),
    ...flat("sellerVatId", "seller_vat_id", "seller_vat", "sellerVatNumber", "seller_vat_number", "seller.vatId", "seller.vat_id", "BT-31", "bt_31"));
  const legalRegistrationId = first(
    ...local("legalRegistrationId", "legal_registration_id", "registrationId", "registration_id", "BT-30", "siret", "siren"),
    ...flat("sellerLegalRegistrationId", "seller_legal_registration_id", "seller_registration_id", "seller.legalRegistrationId", "BT-30", "bt_30"));
  const taxRegistrationId = first(
    ...local("taxRegistrationId", "tax_registration_id", "BT-32", "taxId", "tax_id"),
    ...flat("sellerTaxRegistrationId", "seller_tax_registration_id", "sellerTaxId", "seller_tax_id", "seller.taxRegistrationId", "BT-32", "bt_32"));
  return {
    ...(vatId && { vatId }),
    ...(legalRegistrationId && { legalRegistrationId }),
    ...(taxRegistrationId && { taxRegistrationId }),
  };
}

/** Read beneficiary accounts only. An invalid explicit value blocks fallback. */
export function paymentIban(source: Fields, party: unknown): string {
  const payment = isObject(source.payment) ? source.payment : {};
  const seller = isObject(party) ? party : {};
  function account(value: unknown) {
    if (!isObject(value)) return undefined;
    const lower = Object.hasOwn(value, "iban") ? value.iban : undefined;
    if (lower != null && (typeof lower !== "string" || lower.trim())) return lower;
    return Object.hasOwn(value, "IBAN") ? value.IBAN : undefined;
  }
  for (const value of [
    account(payment), account(payment.bankAccount), account(payment.bank_account),
    account(payment.bank), account(payment.account), payment.accountIban, payment.account_iban,
    payment["BT-84"], account(source), source.paymentIban, source.payment_iban, source["BT-84"],
    account(source.bankAccount), account(source.bank_account), account(seller),
    account(seller.bankAccount), account(seller.bank_account), account(seller.bank),
    source.seller_iban, source.sellerIban,
  ]) {
    if (value == null || (typeof value === "string" && !value.trim())) continue;
    const raw = isObject(value) && Object.hasOwn(value, "value") ? value.value : value;
    return nonblank(raw) ?? "";
  }
  return "";
}

/** Validation accepts alternative spellings, never mapper defaults or inferred totals. */
export function normalizeInvoiceAliases(raw: unknown) {
  const parsed = typeof raw === "string" ? safeJsonParse(raw) : sanitizePlainValue(raw);
  if (!isObject(parsed)) throw new Error("Expected an invoice object.");
  const source = unwrapInvoice(parsed);
  const invoice: Fields = { ...source };
  const keys = new Set<string>();

  function alias(
    fields: Fields,
    target: string,
    names: string[],
    prefix = "",
    convert: (value: unknown) => unknown = (value) => value
  ) {
    const current = fields[target];
    if (current != null && (typeof current !== "string" || current.trim())) return;
    for (const name of names) {
      const value = convert(fields[name]);
      if (value == null || (typeof value === "string" && !value.trim())) continue;
      fields[target] = value;
      keys.add(prefix + target);
      return;
    }
  }

  // Stripe resource identifiers are not display numbers or customer names.
  const stripe = source.object === "invoice" || /^in_/.test(nonblank(source.id) ?? "");
  const number = invoiceNumberOf(source);
  if (number && !identifier(source.invoiceNumber)) keys.add("invoiceNumber");
  if (number || source.invoiceNumber != null) invoice.invoiceNumber = number;
  if (!nonblank(source.issueDate)) {
    const date = issueDateOf(source);
    if (date) keys.add("issueDate");
    invoice.issueDate = date?.replace(/^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}.*$/, "$1");
  }
  alias(invoice, "dueDate", ["due_date"], "", nonblank);
  alias(invoice, "typeCode", ["type_code"], "", identifier);
  alias(invoice, "currencyCode", ["currency_code", "currency"], "", currencyText);
  alias(invoice, "buyerReference", ["buyer_reference", "leitweg_id", "leitwegId"], "", nonblank);
  alias(invoice, "orderReference", ["order_reference", "po_number", "poNumber"], "", nonblank);

  for (const role of ["seller", "buyer"] as const) {
    const party = source[role];
    const hasCanonicalName = isObject(party) && !!nonblank(party.name);
    if (!hasCanonicalName) {
      const names = role === "seller" ? sellerAliases : buyerAliases;
      for (const key of [role, ...names]) {
        const candidate = source[key];
        if (stripe && key === "customer" && typeof candidate === "string" && candidate.startsWith("cus_")) continue;
        const name = extractPartyName(candidate, role);
        if (!name) continue;
        invoice[role] = { ...(isObject(candidate) ? candidate : {}), ...(isObject(party) ? party : {}), name };
        keys.add(role + ".name");
        break;
      }
    }

    const ids = role === "seller" ? sellerIdentifiers(source, invoice[role]) : {};
    const flatVat = role === "buyer" && nonblank(source.buyerVatId ?? source.buyer_vat_id ?? source.buyer_vat);
    const flatCountry =
      role === "seller"
        ? nonblank(source.sellerCountry ?? source.seller_country ?? source.seller_country_code ?? source.sellerCountryCode)
        : nonblank(source.buyerCountry ?? source.buyer_country ?? source.buyer_country_code ?? source.buyerCountryCode);

    if (isObject(invoice[role]) || flatVat || flatCountry || Object.keys(ids).length) {
      const roleObj: Fields = isObject(invoice[role]) ? { ...(invoice[role] as Fields) } : {};
      if (role === "seller") {
        for (const key of ["vatId", "legalRegistrationId", "taxRegistrationId"] as const) {
          const value = ids[key];
          if (!value) {
            delete roleObj[key];
          } else if (roleObj[key] !== value) {
            roleObj[key] = key === "vatId" ? value.replace(/\s+/g, "").toUpperCase() : value;
            keys.add("seller." + key);
          }
        }
      } else {
        alias(roleObj, "vatId", ["vat_id", "vat"], `${role}.`, (v) => nonblank(v)?.replace(/\s+/g, "").toUpperCase());
        if (!nonblank(roleObj.vatId) && flatVat) {
          roleObj.vatId = flatVat.replace(/\s+/g, "").toUpperCase();
          keys.add(`${role}.vatId`);
        }
        alias(roleObj, "legalRegistrationId", ["legal_registration_id", "siret", "siren"], `${role}.`, nonblank);
      }
      alias(roleObj, "endpointId", ["endpoint_id"], `${role}.`, nonblank);
      alias(roleObj, "endpointScheme", ["endpoint_scheme"], `${role}.`, nonblank);

      const nestedCountry = nonblank(roleObj.countryCode ?? roleObj.country_code ?? roleObj.country);
      if (isObject(roleObj.address) || nestedCountry || flatCountry) {
        const addr: Fields = isObject(roleObj.address) ? { ...(roleObj.address as Fields) } : {};
        alias(addr, "line1", ["street", "street_name", "address1"], `${role}.address.`, nonblank);
        alias(addr, "postalCode", ["postal_code", "zip", "zip_code"], `${role}.address.`, nonblank);
        alias(addr, "countryCode", ["country_code", "country"], `${role}.address.`, nonblank);
        if (!nonblank(addr.countryCode) && (nestedCountry || flatCountry)) {
          addr.countryCode = nestedCountry || flatCountry;
          keys.add(`${role}.address.countryCode`);
        }
        roleObj.address = addr;
      }
      invoice[role] = roleObj;
    }
  }

  const iban = paymentIban(source, invoice.seller);
  if (isObject(invoice.payment) || iban) {
    const payment: Fields = isObject(invoice.payment) ? { ...invoice.payment } : {};
    if (iban && payment.iban !== iban) {
      payment.iban = iban;
      keys.add("payment.iban");
    }
    alias(payment, "meansCode", ["means_code", "payment_means_code"], "payment.", identifier);
    alias(payment, "paymentTerms", ["payment_terms"], "payment.", nonblank);
    alias(payment, "remittanceInformation", ["remittance_information"], "payment.", nonblank);
    alias(payment, "accountName", ["account_name"], "payment.", nonblank);
    invoice.payment = payment;
  }

  alias(invoice, "taxBreakdown", ["tax_breakdown"], "", (v) => (Array.isArray(v) ? v : undefined));
  if (Array.isArray(invoice.taxBreakdown)) {
    invoice.taxBreakdown = invoice.taxBreakdown.map((item) => {
      if (!isObject(item)) return item;
      const bucket: Fields = { ...item };
      alias(bucket, "taxCategory", ["tax_category", "vat_category"], "taxBreakdown[].", nonblank);
      alias(bucket, "taxPercent", ["tax_percent", "tax_rate", "vat_rate", "vat_percent"], "taxBreakdown[].", toFiniteNumber);
      alias(bucket, "taxableAmount", ["taxable_amount"], "taxBreakdown[].", toFiniteNumber);
      alias(bucket, "taxAmount", ["tax_amount"], "taxBreakdown[].", toFiniteNumber);
      return bucket;
    });
  }

  if (isObject(invoice.totals)) {
    const totals: Fields = { ...(invoice.totals as Fields) };
    alias(totals, "sumOfLineNetAmounts", ["sum_of_line_net_amounts"], "totals.", toFiniteNumber);
    alias(totals, "taxExclusiveAmount", ["tax_exclusive_amount"], "totals.", toFiniteNumber);
    alias(totals, "taxTotalAmount", ["tax_total_amount"], "totals.", toFiniteNumber);
    alias(totals, "taxInclusiveAmount", ["tax_inclusive_amount"], "totals.", toFiniteNumber);
    alias(totals, "payableAmount", ["payable_amount"], "totals.", toFiniteNumber);
    alias(totals, "prepaidAmount", ["prepaid_amount"], "totals.", toFiniteNumber);
    invoice.totals = totals;
  }

  alias(invoice, "lines", ["line_items", "lineItems", "items"], "", (v) => (Array.isArray(v) ? v : undefined));
  if (isObject(invoice.lines) && Array.isArray(invoice.lines.data)) {
    invoice.lines = invoice.lines.data;
    keys.add("lines");
  }
  if (Array.isArray(invoice.lines)) {
    invoice.lines = invoice.lines.map((item) => {
      if (!isObject(item)) throw new Error("Expected an invoice line object.");
      const line: Fields = { ...item };
      if (typeof line.id === "number") line.id = String(line.id);
      alias(line, "id", ["line_id"], "lines[].", identifier);
      alias(line, "name", ["item_name", "description", "title"], "lines[].", nonblank);
      function amount(target: string, names: string[]) {
        alias(line, target, names, "lines[].", toFiniteNumber);
      }
      amount("quantity", ["qty"]);
      alias(line, "unitCode", ["unit_code", "unit", "uom"], "lines[].", nonblank);
      amount("unitPrice", ["unit_price", "itemPrice", "item_price", "BT-146", "price", "rate"]);
      alias(line, "priceBaseQuantity", ["price_base_quantity", "baseQuantity", "base_quantity", "BT-149"],
        "lines[].", value => toFiniteNumber(value) ?? value);
      alias(line, "priceBaseUnitCode", ["price_base_unit_code", "baseUnitCode", "base_unit_code"], "lines[].", nonblank);
      amount("lineNetAmount", ["line_net_amount", "net_amount", "BT-131"]);
      alias(line, "taxCategory", ["tax_category", "vat_category"], "lines[].", nonblank);
      amount("taxPercent", ["tax_percent", "tax_rate", "vat_rate", "vat_percent"]);
      amount("allowanceAmount", ["allowance_amount"]);
      amount("chargeAmount", ["charge_amount"]);
      return line;
    });
  }
  return { invoice: invoice as unknown as EN16931Invoice, normalizedKeys: [...keys] };
}
