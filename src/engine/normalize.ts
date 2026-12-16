import type { EN16931Invoice } from "./model";

type Fields = Record<string, unknown>;
const isObject = (v: unknown): v is Fields => !!v && typeof v === "object" && !Array.isArray(v);
const nonblank = (v: unknown) => typeof v === "string" && v.trim() ? v.trim() : undefined;
const identifier = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? String(v) : nonblank(v);

export function unwrapInvoice(source: Fields): Fields {
  if (identifier(source.invoiceNumber)) return source;
  return [source.invoice, source.payload, source.data].find(isObject) ?? source;
}

export function invoiceNumberOf(source: Fields) {
  for (const key of [
    "invoiceNumber", "invoice_number", "invoiceNo", "invoice_no", "inv_no", "inv_number",
    "documentNumber", "document_number", "docNumber", "doc_number", "billNumber", "bill_number",
    "invoice_id", "invoiceId", "number", "id", "reference",
  ]) {
    const value = identifier(source[key]);
    if (value !== undefined) return value;
  }
  return "";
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
  "seller_name", "sellerName", "supplier_name", "vendor_name", "merchant_name", "account_name",
  "from", "issuer", "company", "company_name", "vendor", "supplier",
];
const buyerAliases = [
  "buyer_name", "buyerName", "customer_name", "client_name", "to", "recipient", "customer", "client", "bill_to",
];

/** Validation accepts alternative spellings, never mapper defaults or inferred totals. */
export function normalizeInvoiceAliases(raw: unknown) {
  const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (!isObject(parsed)) throw new Error("Expected an invoice object.");
  const source = unwrapInvoice(parsed);
  const invoice = { ...source };
  const keys = new Set<string>();

  function alias(fields: Fields, target: string, names: string[], prefix = "",
                 convert: (value: unknown) => unknown = value => value) {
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
  const number = invoiceNumberOf(stripe ? { ...source, id: undefined } : source);
  if (number && !identifier(source.invoiceNumber)) keys.add("invoiceNumber");
  if (number || source.invoiceNumber != null) invoice.invoiceNumber = number;
  if (!nonblank(source.issueDate)) {
    const date = issueDateOf(source);
    if (date) keys.add("issueDate");
    invoice.issueDate = date?.replace(/^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}.*$/, "$1");
  }
  alias(invoice, "dueDate", ["due_date"], "", nonblank);
  alias(invoice, "typeCode", ["type_code"], "", identifier);
  alias(invoice, "currencyCode", ["currency_code", "currency"], "", v => nonblank(v)?.toUpperCase());

  for (const role of ["seller", "buyer"]) {
    const party = source[role];
    if (isObject(party) && nonblank(party.name)) continue;
    const names = role === "seller" ? sellerAliases : buyerAliases;
    for (const key of [role, ...names]) {
      const candidate = source[key];
      if (stripe && key === "customer" && typeof candidate === "string" && candidate.startsWith("cus_")) continue;
      const name = nonblank(isObject(candidate) ? candidate.name : candidate);
      if (!name) continue;
      invoice[role] = { ...(isObject(candidate) ? candidate : {}), ...(isObject(party) ? party : {}), name };
      keys.add(role + ".name");
      break;
    }
  }

  alias(invoice, "lines", ["line_items", "lineItems", "items"], "", v => Array.isArray(v) ? v : undefined);
  if (isObject(invoice.lines) && Array.isArray(invoice.lines.data)) {
    invoice.lines = invoice.lines.data;
    keys.add("lines");
  }
  if (Array.isArray(invoice.lines)) {
    invoice.lines = invoice.lines.map(item => {
      if (!isObject(item)) throw new Error("Expected an invoice line object.");
      const line = { ...item };
      if (typeof line.id === "number") line.id = String(line.id);
      alias(line, "id", ["line_id"], "lines[].", identifier);
      alias(line, "name", ["item_name", "description", "title"], "lines[].", nonblank);
      function amount(target: string, names: string[]) {
        alias(line, target, names, "lines[].", value => {
          if (typeof value === "number") return value;
          const text = nonblank(value);
          return text && Number.isFinite(Number(text)) ? Number(text) : undefined;
        });
      }
      amount("quantity", ["qty"]);
      alias(line, "unitCode", ["unit_code", "unit", "uom"], "lines[].", nonblank);
      amount("unitPrice", ["unit_price", "price"]);
      amount("lineNetAmount", ["line_net_amount", "net_amount"]);
      alias(line, "taxCategory", ["tax_category", "vat_category"], "lines[].", nonblank);
      amount("taxPercent", ["tax_percent", "tax_rate", "vat_rate", "vat_percent"]);
      amount("allowanceAmount", ["allowance_amount"]);
      amount("chargeAmount", ["charge_amount"]);
      return line;
    });
  }
  return { invoice: invoice as unknown as EN16931Invoice, normalizedKeys: [...keys] };
}
