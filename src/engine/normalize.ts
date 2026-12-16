import type { EN16931Invoice } from "./model";

type Fields = Record<string, unknown>;
const isObject = (v: unknown): v is Fields => !!v && typeof v === "object" && !Array.isArray(v);
const nonblank = (v: unknown) => typeof v === "string" && v.trim() ? v.trim() : undefined;
const identifier = (v: unknown) => typeof v === "number" ? String(v) : nonblank(v);

/** Validation accepts alternative spellings, never mapper defaults or inferred totals. */
export function normalizeInvoiceAliases(raw: unknown) {
  const source = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (!isObject(source)) throw new Error("Expected an invoice object.");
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

  if (typeof invoice.invoiceNumber === "number") invoice.invoiceNumber = String(invoice.invoiceNumber);
  alias(invoice, "invoiceNumber", ["invoice_number", "invoice_id", "invoiceId", "number"], "", identifier);
  alias(invoice, "issueDate", ["issue_date", "date"], "", nonblank);
  alias(invoice, "dueDate", ["due_date"], "", nonblank);
  alias(invoice, "typeCode", ["type_code"], "", identifier);
  alias(invoice, "currencyCode", ["currency_code", "currency"], "", v => nonblank(v)?.toUpperCase());

  for (const role of ["seller", "buyer"]) {
    const party = source[role];
    if (isObject(party) && nonblank(party.name)) continue;
    const names = role === "seller"
      ? ["seller_name", "sellerName", "supplier_name", "vendor_name", "merchant_name", "account_name"]
      : ["buyer_name", "buyerName", "customer_name", "client_name"];
    const name = nonblank(party) ?? names.map(key => nonblank(source[key])).find(Boolean);
    if (name) {
      invoice[role] = { ...(isObject(party) ? party : {}), name };
      keys.add(role + ".name");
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
