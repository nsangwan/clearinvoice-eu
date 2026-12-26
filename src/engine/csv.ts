/**
 * RFC 4180 European CSV & Multi-Invoice Batch Parser.
 * - Handles UTF-8 BOM, Excel `sep=;`, CRLF, quoted multiline cells, and escaped `""`.
 * - Auto-detects `,`, `;`, or `\t` delimiter and normalizes DE/FR/NL/EN accented headers.
 * - Column-level European/US decimal locale inference (flags ambiguous `1.234` instead of guessing).
 * - Composite batch grouping `(sellerKey, invoiceNumber, typeCode)` with per-currency totals.
 * - Hard resource caps: max 2 MB, max 2,000 rows, max 50 invoices per batch.
 */

import {
  EN16931Invoice,
  InvoiceLine,
  InvoiceProfile,
  InvoiceTypeCode,
  ReviewItem,
  TaxCategoryCode,
  recalculateInvoiceTotals,
  round2,
  toCents,
  fromCents,
} from "./model";
import { computeLineNetCentsExact, parseExactDecimal } from "./decimal";
import { normalizeCountryCode, normalizeUnitCode } from "./codes";
import { validateInvoice } from "./validator";

export const MAX_CSV_BYTES = 2 * 1024 * 1024; // 2 MB
export const MAX_CSV_ROWS = 2000;
export const MAX_BATCH_INVOICES = 50;

export type ColumnLocale = "eu" | "us" | "unknown";

export interface ParsedEuNumber {
  ok: boolean;
  value?: number;
  ambiguous?: boolean;
  precisionExceeded?: boolean;
  reason?: string;
}

/**
 * Strips accents & German umlauts for canonical header matching.
 */
export function normalizeCsvHeader(label: string): string {
  return label
    .replace(/^\uFEFF/, "")
    .trim()
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

/**
 * Infers column-level decimal locale from unambiguous samples in a numeric column.
 */
export function inferColumnLocale(values: string[]): ColumnLocale {
  let euScore = 0;
  let usScore = 0;
  for (const raw of values) {
    const s = raw.replace(/[€$£\s\u00A0\u202F]/g, "").replace(/[()]/g, "").replace(/-$/, "").trim();
    if (!s) continue;
    // Unambiguous EU: 1.234,56 or 12,50 or 12,5
    if (/^\d{1,3}(?:\.\d{3})+,\d{1,4}$/.test(s) || /^\d+,\d{1,2}$/.test(s)) {
      euScore++;
    } else if (/^\d{1,3}(?:,\d{3})+\.\d{1,4}$/.test(s) || /^\d+\.\d{1,2}$/.test(s)) {
      usScore++;
    }
  }
  if (euScore > 0 && usScore === 0) return "eu";
  if (usScore > 0 && euScore === 0) return "us";
  return "unknown";
}

/**
 * Schema-aware European/US number parser.
 * Handles `1.234,56`, `1 234,56`, `1'234.56`, `(123,45)`, `123,45-`.
 * Flags ambiguous `1.234` or `1,234` when column locale is unknown instead of silently guessing.
 */
export function parseEuNumber(raw: string | undefined, locale: ColumnLocale = "unknown"): ParsedEuNumber {
  if (raw === undefined || raw === null) return { ok: false, reason: "Missing numeric value." };
  let s = raw.trim();
  if (!s) return { ok: false, reason: "Empty numeric value." };

  let negative = false;
  if (s.startsWith("(") && s.endsWith(")")) {
    negative = true;
    s = s.slice(1, -1).trim();
  }
  if (s.endsWith("-")) {
    negative = true;
    s = s.slice(0, -1).trim();
  }
  if (s.startsWith("-")) {
    negative = !negative;
    s = s.slice(1).trim();
  } else if (s.startsWith("+")) {
    s = s.slice(1).trim();
  }

  // Strip currency symbols, % sign, and thousands spaces/apostrophes
  s = s.replace(/[€$£%]/g, "").replace(/\b(?:EUR|USD|GBP|CHF|PLN|SEK|NOK|DKK)\b/gi, "").trim();
  s = s.replace(/[\s\u00A0\u202F']/g, "");
  if (!s || !/^[\d.,]+$/.test(s)) {
    return { ok: false, reason: `Invalid numeric token '${raw}'.` };
  }

  const hasDot = s.includes(".");
  const hasComma = s.includes(",");

  if (hasDot && hasComma) {
    const lastDot = s.lastIndexOf(".");
    const lastComma = s.lastIndexOf(",");
    if (lastComma > lastDot) {
      // EU: 1.234,56
      s = s.replace(/\./g, "").replace(",", ".");
    } else {
      // US: 1,234.56
      s = s.replace(/,/g, "");
    }
  } else if (hasComma) {
    // Check ambiguous 1,234 (exactly 3 digits after single comma)
    if (/^\d{1,3},\d{3}$/.test(s)) {
      if (locale === "eu") s = s.replace(",", ".");
      else if (locale === "us") s = s.replace(",", "");
      else return { ok: false, ambiguous: true, reason: `Ambiguous number '${raw}' (could be decimal or thousands separator).` };
    } else if (/^\d{1,3}(?:,\d{3})+$/.test(s)) {
      s = s.replace(/,/g, "");
    } else {
      s = s.replace(",", ".");
    }
  } else if (hasDot) {
    if (/^\d{1,3}\.\d{3}$/.test(s)) {
      if (locale === "eu") s = s.replace(".", "");
      else if (locale === "us") {
        // US decimal 1.234
      } else {
        return { ok: false, ambiguous: true, reason: `Ambiguous number '${raw}' (could be 1.234 or 1,234).` };
      }
    } else if (/^\d{1,3}(?:\.\d{3})+$/.test(s)) {
      s = s.replace(/\./g, "");
    }
  }

  const exactCheck = parseExactDecimal(negative ? `-${s}` : s);
  const n = Number(s);
  if (!Number.isFinite(n)) return { ok: false, reason: `Unparseable number '${raw}'.` };
  if (!exactCheck.ok) {
    return {
      ok: true,
      value: negative ? -n : n,
      precisionExceeded: true,
      reason: exactCheck.reason,
    };
  }
  return { ok: true, value: negative ? -n : n };
}

/**
 * Full RFC 4180 state-machine CSV parser supporting multiline quoted cells, `""` escapes,
 * UTF-8 BOM, Excel `sep=;`, and auto-detected `,`, `;`, or `\t`.
 */
export function parseRfc4180Csv(rawText: string): {
  delimiter: string;
  headers: string[];
  rawHeaders: string[];
  rows: Record<string, string>[];
  warnings: string[];
} {
  if (new TextEncoder().encode(rawText).byteLength > MAX_CSV_BYTES) {
    throw new Error("CSV payload exceeds 2 MB limit.");
  }
  let text = rawText.replace(/^\uFEFF/, "");
  let forcedDelimiter: string | null = null;
  const sepMatch = /^sep=([,;\t])\r?\n/i.exec(text);
  if (sepMatch) {
    forcedDelimiter = sepMatch[1];
    text = text.slice(sepMatch[0].length);
  }

  // Detect delimiter from first non-empty line outside quotes
  const firstLineEnd = text.search(/\r?\n/);
  const headerSample = firstLineEnd === -1 ? text : text.slice(0, firstLineEnd);
  const countOutsideQuotes = (line: string, ch: string) => {
    let count = 0;
    let inQ = false;
    for (let i = 0; i < line.length; i++) {
      if (line[i] === '"') inQ = !inQ;
      else if (!inQ && line[i] === ch) count++;
    }
    return count;
  };
  const delimiter =
    forcedDelimiter ??
    (() => {
      const counts = [
        { d: ";", c: countOutsideQuotes(headerSample, ";") },
        { d: ",", c: countOutsideQuotes(headerSample, ",") },
        { d: "\t", c: countOutsideQuotes(headerSample, "\t") },
      ].sort((a, b) => b.c - a.c);
      return counts[0].c > 0 ? counts[0].d : ",";
    })();

  // State-machine parse
  const matrix: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === delimiter) {
        row.push(field.trim());
        field = "";
      } else if (ch === "\r" || ch === "\n") {
        if (ch === "\r" && text[i + 1] === "\n") i++;
        row.push(field.trim());
        field = "";
        if (row.some((cell) => cell.length > 0)) {
          matrix.push(row);
          if (matrix.length > MAX_CSV_ROWS + 1) {
            throw new Error(`CSV exceeds maximum of ${MAX_CSV_ROWS} data rows.`);
          }
        }
        row = [];
      } else {
        field += ch;
      }
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell.length > 0)) {
      matrix.push(row);
      if (matrix.length > MAX_CSV_ROWS + 1) {
        throw new Error(`CSV exceeds maximum of ${MAX_CSV_ROWS} data rows.`);
      }
    }
  }

  if (matrix.length < 2) {
    throw new Error("CSV input requires a header row and at least one item row.");
  }

  const rawHeaders = matrix[0];
  const headers = rawHeaders.map(normalizeCsvHeader);
  const warnings: string[] = [];
  const seenHeaders = new Set<string>();
  for (const h of headers) {
    if (!h) continue;
    if (seenHeaders.has(h)) {
      warnings.push(`Duplicate normalized CSV column header '${h}'.`);
    }
    seenHeaders.add(h);
  }

  const rows: Record<string, string>[] = [];
  for (let r = 1; r < matrix.length; r++) {
    const cols = matrix[r];
    if (cols.length !== headers.length) {
      throw new Error(
        `CSV row ${r + 1} has ${cols.length} column(s), expected ${headers.length} matching the header row.`
      );
    }
    const rec: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      const key = headers[c];
      if (key && !(key in rec)) rec[key] = cols[c] ?? "";
    }
    rows.push(rec);
  }

  return { delimiter, headers, rawHeaders, rows, warnings };
}

function pickField(rec: Record<string, string>, keys: string[]): string {
  for (const k of keys) {
    const v = rec[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return "";
}

function toIsoDateStrict(raw: string): string {
  const s = raw.trim();
  if (!s) return "";
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const dmy = /^(\d{2})[./-](\d{2})[./-](\d{4})$/.exec(s);
  if (dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
  return "";
}

const INV_NUM_KEYS = ["invoice_number", "invoicenumber", "invoice_no", "rechnungsnummer", "rechnung_nr", "numero_facture", "factuurnummer", "bt_1", "number"];
const ISSUE_DATE_KEYS = ["issue_date", "issuedate", "invoice_date", "rechnungsdatum", "datum", "date_facture", "factuurdatum", "date"];
const DUE_DATE_KEYS = ["due_date", "duedate", "faelligkeitsdatum", "zahlungsziel", "date_echeance", "vervaldatum"];
const DELIVERY_DATE_KEYS = ["delivery_date", "actual_delivery_date", "leistungsdatum", "lieferdatum"];
const CURRENCY_KEYS = ["currency_code", "currency", "waehrung", "devise", "valuta"];
const TYPE_CODE_KEYS = ["type_code", "typecode", "invoice_type", "belegart"];
const BUYER_REF_KEYS = ["buyer_reference", "leitweg_id", "kundenreferenz", "reference_acheteur", "bt_10"];
const ORDER_REF_KEYS = ["order_reference", "po_number", "bestellnummer", "bon_de_commande"];
const SELLER_NAME_KEYS = [
  "seller_name", "seller", "supplier_name", "supplier", "vendor_name", "vendor",
  "merchant_name", "merchant", "issuer_name", "issuer", "from_name", "from",
  "company_name", "company", "business_name", "sender_name", "sender",
  "biller_name", "biller", "provider_name", "provider", "bt_27",
  "verkaeufer", "lieferant", "vendeur", "leverancier",
];
const SELLER_VAT_KEYS = ["seller_vat", "seller_vat_id", "ust_id", "ust_idnr", "verkaeufer_ust_id", "tva_vendeur"];
const SELLER_CC_KEYS = ["seller_country", "seller_country_code", "verkaeufer_land", "pays_vendeur"];
const SELLER_CITY_KEYS = ["seller_city", "verkaeufer_ort", "ville_vendeur"];
const SELLER_ZIP_KEYS = ["seller_zip", "seller_postal_code", "verkaeufer_plz"];
const SELLER_STREET_KEYS = ["seller_street", "seller_address", "verkaeufer_strasse"];
const BUYER_NAME_KEYS = [
  "buyer_name", "buyer", "customer_name", "customer", "client_name", "client",
  "recipient_name", "recipient", "bill_to", "to_name", "to",
  "buyer_company", "customer_company", "bt_44",
  "kunde", "kaeufer", "acheteur", "klant",
];
const BUYER_VAT_KEYS = ["buyer_vat", "buyer_vat_id", "kunde_ust_id", "tva_acheteur", "klant_btw"];
const BUYER_CC_KEYS = ["buyer_country", "buyer_country_code", "kunde_land", "pays_acheteur"];
const BUYER_CITY_KEYS = ["buyer_city", "kunde_ort", "ville_acheteur"];
const BUYER_ZIP_KEYS = ["buyer_zip", "buyer_postal_code", "kunde_plz"];
const BUYER_STREET_KEYS = ["buyer_street", "buyer_address", "kunde_strasse"];
const DELIVERY_CC_KEYS = ["delivery_country", "delivery_country_code", "lieferland", "bt_80"];
const IBAN_KEYS = ["iban", "seller_iban", "payment_iban", "kontonummer"];
const BIC_KEYS = ["bic", "swift", "seller_bic"];
const TERMS_KEYS = ["payment_terms", "zahlungsbedingungen", "conditions_paiement"];
const ITEM_NAME_KEYS = ["item_name", "description", "item", "artikel", "beschreibung", "bezeichnung", "designation", "omschrijving", "name"];
const QTY_KEYS = ["quantity", "qty", "menge", "anzahl", "quantite", "aantal"];
const UNIT_KEYS = ["unit", "unit_code", "einheit", "unite", "eenheid"];
const PRICE_KEYS = ["unit_price", "price", "einzelpreis", "netto_preis", "prix_unitaire", "prijs"];
const DISCOUNT_KEYS = ["discount", "allowance", "rabatt", "remise"];
const VAT_RATE_KEYS = ["vat_rate", "tax_percent", "tax_rate", "mwst", "steuersatz", "tva", "btw", "ust"];
const TAX_CAT_KEYS = ["tax_category", "vat_category", "steuerkategorie", "categorie_tva"];

function buildInvoiceFromCsvGroup(
  records: Record<string, string>[],
  profile: InvoiceProfile,
  locales: { qty: ColumnLocale; price: ColumnLocale; vat: ColumnLocale; discount: ColumnLocale },
  startRowIndex: number
): { invoice: EN16931Invoice; reviewItems: ReviewItem[]; conflicts: string[] } {
  const first = records[0];
  const reviewItems: ReviewItem[] = [];
  const conflicts: string[] = [];

  const invNum = pickField(first, INV_NUM_KEYS);
  const issueDate = toIsoDateStrict(pickField(first, ISSUE_DATE_KEYS));
  const dueDate = toIsoDateStrict(pickField(first, DUE_DATE_KEYS));
  const deliveryDate = toIsoDateStrict(pickField(first, DELIVERY_DATE_KEYS));
  const deliverToCC = normalizeCountryCode(pickField(first, DELIVERY_CC_KEYS));
  const currency = (pickField(first, CURRENCY_KEYS) || "EUR").toUpperCase();
  const typeCode = (pickField(first, TYPE_CODE_KEYS) || "380") as InvoiceTypeCode;
  const sellerName = pickField(first, SELLER_NAME_KEYS);
  const buyerName = pickField(first, BUYER_NAME_KEYS);
  const iban = pickField(first, IBAN_KEYS);
  const bic = pickField(first, BIC_KEYS);
  const paymentTerms = pickField(first, TERMS_KEYS);

  // Check repeated header metadata consistency across rows in the same invoice group
  for (let i = 1; i < records.length; i++) {
    const r = records[i];
    const rBuyer = pickField(r, BUYER_NAME_KEYS);
    if (rBuyer && buyerName && rBuyer !== buyerName) {
      conflicts.push(`Row ${startRowIndex + i}: buyer '${rBuyer}' conflicts with '${buyerName}'.`);
    }
    const rCcy = pickField(r, CURRENCY_KEYS).toUpperCase();
    if (rCcy && currency && rCcy !== currency) {
      conflicts.push(`Row ${startRowIndex + i}: currency '${rCcy}' conflicts with '${currency}'.`);
    }
    const rDate = toIsoDateStrict(pickField(r, ISSUE_DATE_KEYS));
    if (rDate && issueDate && rDate !== issueDate) {
      conflicts.push(`Row ${startRowIndex + i}: issueDate '${rDate}' conflicts with '${issueDate}'.`);
    }
  }
  conflicts.forEach((c, cIdx) => {
    reviewItems.push({ code: "CSV_HEADER_CONFLICT", fieldPath: `invoice.csvConflict[${cIdx}]`, message: c });
  });

  const PRICE_BASE_QTY_KEYS = ["price_base_quantity", "pricebasequantity", "base_quantity", "basequantity", "bt_149", "bt149"];
  const PRICE_BASE_UNIT_KEYS = ["price_base_unit_code", "pricebaseunitcode", "base_unit_code", "baseunitcode", "bt_150", "bt150"];

  const lines: InvoiceLine[] = records.map((rec, idx) => {
    const rawQty = pickField(rec, QTY_KEYS);
    const rawPrice = pickField(rec, PRICE_KEYS);
    const rawBaseQty = pickField(rec, PRICE_BASE_QTY_KEYS);
    const rawBaseUnit = pickField(rec, PRICE_BASE_UNIT_KEYS);
    const rawVat = pickField(rec, VAT_RATE_KEYS);
    const rawDisc = pickField(rec, DISCOUNT_KEYS);
    const rawTaxCat = pickField(rec, TAX_CAT_KEYS).toUpperCase();

    const parsedQty = rawQty ? parseEuNumber(rawQty, locales.qty) : { ok: false, reason: "Missing quantity." };
    const parsedPrice = rawPrice ? parseEuNumber(rawPrice, locales.price) : { ok: false, reason: "Missing unit price." };
    const parsedBaseQty = rawBaseQty ? parseEuNumber(rawBaseQty, locales.qty) : { ok: false };
    const parsedVat = rawVat ? parseEuNumber(rawVat, locales.vat) : { ok: false };
    const parsedDisc = rawDisc ? parseEuNumber(rawDisc, locales.discount) : { ok: false };

    if (!parsedQty.ok) {
      reviewItems.push({
        code: parsedQty.ambiguous ? "AMBIGUOUS_CSV_NUMBER" : "INVALID_CSV_NUMBER",
        fieldPath: `lines[${idx}].quantity`,
        message: `Row ${startRowIndex + idx}: ${parsedQty.reason}`,
      });
    } else if (parsedQty.precisionExceeded) {
      reviewItems.push({
        code: "PRECISION_EXCEEDED",
        fieldPath: `lines[${idx}].quantity`,
        message: `Row ${startRowIndex + idx}: ${parsedQty.reason}`,
      });
    }
    if (!parsedPrice.ok) {
      reviewItems.push({
        code: parsedPrice.ambiguous ? "AMBIGUOUS_CSV_NUMBER" : "INVALID_CSV_NUMBER",
        fieldPath: `lines[${idx}].unitPrice`,
        message: `Row ${startRowIndex + idx}: ${parsedPrice.reason}`,
      });
    } else if (parsedPrice.precisionExceeded) {
      reviewItems.push({
        code: "PRECISION_EXCEEDED",
        fieldPath: `lines[${idx}].unitPrice`,
        message: `Row ${startRowIndex + idx}: ${parsedPrice.reason}`,
      });
    }
    if (rawBaseQty) {
      if (!parsedBaseQty.ok) {
        reviewItems.push({
          code: parsedBaseQty.ambiguous ? "AMBIGUOUS_CSV_NUMBER" : "INVALID_CSV_NUMBER",
          fieldPath: `lines[${idx}].priceBaseQuantity`,
          message: `Row ${startRowIndex + idx}: ${parsedBaseQty.reason}`,
        });
      } else if (parsedBaseQty.precisionExceeded) {
        reviewItems.push({
          code: "PRECISION_EXCEEDED",
          fieldPath: `lines[${idx}].priceBaseQuantity`,
          message: `Row ${startRowIndex + idx}: ${parsedBaseQty.reason}`,
        });
      }
    }
    if (rawVat && !parsedVat.ok) {
      reviewItems.push({
        code: parsedVat.ambiguous ? "AMBIGUOUS_CSV_NUMBER" : "INVALID_CSV_NUMBER",
        fieldPath: `lines[${idx}].taxPercent`,
        message: `Row ${startRowIndex + idx}: ${parsedVat.reason}`,
      });
    } else if (rawVat && parsedVat.precisionExceeded) {
      reviewItems.push({
        code: "PRECISION_EXCEEDED",
        fieldPath: `lines[${idx}].taxPercent`,
        message: `Row ${startRowIndex + idx}: ${parsedVat.reason}`,
      });
    }
    if (rawDisc && (!parsedDisc.ok || (parsedDisc.value !== undefined && parsedDisc.value < 0))) {
      reviewItems.push({
        code: parsedDisc.ambiguous ? "AMBIGUOUS_CSV_NUMBER" : "INVALID_CSV_DISCOUNT",
        fieldPath: `lines[${idx}].allowanceAmount`,
        message: `Row ${startRowIndex + idx}: ${parsedDisc.reason ?? "Discount amount must be non-negative."}`,
      });
    }

    const qty = parsedQty.ok ? parsedQty.value! : NaN;
    const price = parsedPrice.ok ? parsedPrice.value! : NaN;
    const baseQty = rawBaseQty && parsedBaseQty.ok ? parsedBaseQty.value! : undefined;
    const baseUnit = rawBaseUnit ? normalizeUnitCode(rawBaseUnit) : undefined;
    const vatPct = parsedVat.ok ? parsedVat.value! : undefined;
    const allowance = parsedDisc.ok && parsedDisc.value! > 0 ? parsedDisc.value! : undefined;

    let taxCategory: TaxCategoryCode | "" = "";
    if (["S", "Z", "E", "AE", "K", "G", "O"].includes(rawTaxCat)) {
      taxCategory = rawTaxCat as TaxCategoryCode;
    } else if (vatPct === 0) {
      // Never auto-guess Z/E/AE/K for zero-VAT without explicit tax_category!
      taxCategory = "";
      reviewItems.push({
        code: "AMBIGUOUS_ZERO_VAT",
        fieldPath: `lines[${idx}].taxCategory`,
        message: `Line ${idx + 1} has 0% VAT without an explicit VAT category. Confirm whether this is Zero-rated (Z), Exempt/Kleinunternehmer (E), Reverse Charge (AE), Intra-EU (K), Export (G), or Outside Scope (O).`,
        options: ["Z", "E", "AE", "K", "G", "O"],
      });
    } else {
      taxCategory = "S";
    }

    let lineNet = NaN;
    if (Number.isFinite(qty) && Number.isFinite(price)) {
      const exactCents = computeLineNetCentsExact({
        quantity: qty,
        unitPrice: price,
        priceBaseQuantity: baseQty,
        allowanceAmount: allowance,
      });
      lineNet = exactCents.ok ? fromCents(exactCents.cents) : round2((qty * price) / (baseQty && baseQty > 0 ? baseQty : 1) - (allowance ?? 0));
    }

    return {
      id: String(idx + 1),
      name: pickField(rec, ITEM_NAME_KEYS) || `Item ${idx + 1}`,
      quantity: qty,
      unitCode: normalizeUnitCode(pickField(rec, UNIT_KEYS) || "C62"),
      unitPrice: price,
      ...(baseQty !== undefined ? { priceBaseQuantity: baseQty } : {}),
      ...(baseUnit ? { priceBaseUnitCode: baseUnit } : {}),
      ...(allowance ? { allowanceAmount: allowance } : {}),
      lineNetAmount: lineNet,
      taxCategory,
      ...(vatPct !== undefined ? { taxPercent: vatPct } : {}),
    };
  });

  const sellerCC = normalizeCountryCode(pickField(first, SELLER_CC_KEYS));
  const buyerCC = normalizeCountryCode(pickField(first, BUYER_CC_KEYS));
  const sellerVat = pickField(first, SELLER_VAT_KEYS);
  const buyerVat = pickField(first, BUYER_VAT_KEYS);
  const buyerRef = pickField(first, BUYER_REF_KEYS);
  const orderRef = pickField(first, ORDER_REF_KEYS);

  const invoice = recalculateInvoiceTotals({
    profile,
    invoiceNumber: invNum,
    issueDate,
    ...(dueDate ? { dueDate } : {}),
    ...(deliveryDate ? { actualDeliveryDate: deliveryDate } : {}),
    ...(deliveryDate || deliverToCC
      ? {
          delivery: {
            ...(deliveryDate ? { actualDeliveryDate: deliveryDate } : {}),
            ...(deliverToCC ? { countryCode: deliverToCC } : {}),
          },
        }
      : {}),
    typeCode,
    currencyCode: currency,
    ...(buyerRef ? { buyerReference: buyerRef } : {}),
    ...(orderRef ? { orderReference: orderRef } : {}),
    seller: {
      name: sellerName,
      ...(sellerVat ? { vatId: sellerVat.replace(/\s+/g, "").toUpperCase() } : {}),
      address: {
        ...(pickField(first, SELLER_STREET_KEYS) ? { line1: pickField(first, SELLER_STREET_KEYS) } : {}),
        ...(pickField(first, SELLER_CITY_KEYS) ? { city: pickField(first, SELLER_CITY_KEYS) } : {}),
        ...(pickField(first, SELLER_ZIP_KEYS) ? { postalCode: pickField(first, SELLER_ZIP_KEYS) } : {}),
        countryCode: sellerCC,
      },
    },
    buyer: {
      name: buyerName,
      ...(buyerVat ? { vatId: buyerVat.replace(/\s+/g, "").toUpperCase() } : {}),
      address: {
        ...(pickField(first, BUYER_STREET_KEYS) ? { line1: pickField(first, BUYER_STREET_KEYS) } : {}),
        ...(pickField(first, BUYER_CITY_KEYS) ? { city: pickField(first, BUYER_CITY_KEYS) } : {}),
        ...(pickField(first, BUYER_ZIP_KEYS) ? { postalCode: pickField(first, BUYER_ZIP_KEYS) } : {}),
        countryCode: buyerCC,
      },
    },
    payment: {
      ...(iban ? { meansCode: "58", iban: iban.replace(/[\s-]+/g, "").toUpperCase() } : {}),
      ...(bic ? { bic: bic.toUpperCase() } : {}),
      // Never fabricate "Net 30 days"!
      ...(paymentTerms ? { paymentTerms } : {}),
    },
    lines,
    ...(reviewItems.length > 0 ? { reviewItems } : {}),
    taxBreakdown: [],
    totals: {
      sumOfLineNetAmounts: 0,
      taxExclusiveAmount: 0,
      taxTotalAmount: 0,
      taxInclusiveAmount: 0,
      payableAmount: 0,
    },
  });

  return { invoice, reviewItems, conflicts };
}

export interface CsvBatchItemResult {
  batchIndex: number;
  groupKey: string;
  rowRange: [number, number];
  invoice: EN16931Invoice;
  validation: ReturnType<typeof validateInvoice>;
  conflicts: string[];
}

export interface CsvBatchResult {
  batch: true;
  delimiter: string;
  totalRows: number;
  totalInvoices: number;
  passedCount: number;
  reviewRequiredCount: number;
  failedCount: number;
  totalsByCurrency: Record<string, { count: number; net: number; vat: number; gross: number }>;
  warnings: string[];
  items: CsvBatchItemResult[];
}

/**
 * Parses a single-invoice or multi-invoice European CSV into grouped, validated invoices.
 * Groups by composite key `(normalizedSeller, invoiceNumber, typeCode)` so two suppliers
 * issuing the same invoice number are NEVER merged.
 */
export function parseCsvBatch(csvText: string, profile: InvoiceProfile = "FACTUR-X"): CsvBatchResult {
  const parsed = parseRfc4180Csv(csvText);
  const locales = {
    qty: inferColumnLocale(parsed.rows.map((r) => pickField(r, QTY_KEYS))),
    price: inferColumnLocale(parsed.rows.map((r) => pickField(r, PRICE_KEYS))),
    vat: inferColumnLocale(parsed.rows.map((r) => pickField(r, VAT_RATE_KEYS))),
    discount: inferColumnLocale(parsed.rows.map((r) => pickField(r, DISCOUNT_KEYS))),
  };

  // Group rows by composite key (sellerKey, invoiceNumber, typeCode)
  const groups = new Map<string, { rows: Record<string, string>[]; startRow: number; endRow: number }>();
  for (let i = 0; i < parsed.rows.length; i++) {
    const rec = parsed.rows[i];
    const sellerKey = (pickField(rec, SELLER_VAT_KEYS) || pickField(rec, SELLER_NAME_KEYS) || "default").toLowerCase();
    const invNum = pickField(rec, INV_NUM_KEYS) || "__single__";
    const typeCode = pickField(rec, TYPE_CODE_KEYS) || "380";
    const groupKey = `${sellerKey}::${invNum}::${typeCode}`;
    const existing = groups.get(groupKey);
    if (existing) {
      existing.rows.push(rec);
      existing.endRow = i + 2;
    } else {
      if (groups.size >= MAX_BATCH_INVOICES) {
        throw new Error(`CSV batch exceeds maximum of ${MAX_BATCH_INVOICES} distinct invoices per upload.`);
      }
      groups.set(groupKey, { rows: [rec], startRow: i + 2, endRow: i + 2 });
    }
  }

  const items: CsvBatchItemResult[] = [];
  const totalsByCurrencyCents = new Map<string, { count: number; net: number; vat: number; gross: number }>();
  let passedCount = 0;
  let reviewRequiredCount = 0;
  let failedCount = 0;

  let idx = 0;
  for (const [groupKey, group] of groups.entries()) {
    const built = buildInvoiceFromCsvGroup(group.rows, profile, locales, group.startRow);
    const validation = validateInvoice(built.invoice, { profile });
    if (validation.status === "INTERNAL_CHECKS_PASSED") passedCount++;
    else if (validation.status === "REVIEW_REQUIRED") reviewRequiredCount++;
    else failedCount++;

    const ccy = built.invoice.currencyCode || "UNKNOWN";
    const bucket = totalsByCurrencyCents.get(ccy) ?? { count: 0, net: 0, vat: 0, gross: 0 };
    bucket.count += 1;
    bucket.net += toCents(built.invoice.totals.taxExclusiveAmount);
    bucket.vat += toCents(built.invoice.totals.taxTotalAmount);
    bucket.gross += toCents(built.invoice.totals.taxInclusiveAmount);
    totalsByCurrencyCents.set(ccy, bucket);

    items.push({
      batchIndex: idx++,
      groupKey,
      rowRange: [group.startRow, group.endRow],
      invoice: built.invoice,
      validation,
      conflicts: built.conflicts,
    });
  }

  const totalsByCurrency: Record<string, { count: number; net: number; vat: number; gross: number }> = {};
  for (const [ccy, b] of totalsByCurrencyCents.entries()) {
    totalsByCurrency[ccy] = {
      count: b.count,
      net: fromCents(b.net),
      vat: fromCents(b.vat),
      gross: fromCents(b.gross),
    };
  }

  return {
    batch: true,
    delimiter: parsed.delimiter,
    totalRows: parsed.rows.length,
    totalInvoices: items.length,
    passedCount,
    reviewRequiredCount,
    failedCount,
    totalsByCurrency,
    warnings: parsed.warnings,
    items,
  };
}

/**
 * Convenience single-invoice CSV mapper used by `/api/v1/map`.
 */
export function mapSingleCsvInvoice(csvText: string, profile: InvoiceProfile): EN16931Invoice {
  const batch = parseCsvBatch(csvText, profile);
  return batch.items[0].invoice;
}
