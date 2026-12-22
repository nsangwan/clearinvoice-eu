import { Buffer } from "node:buffer";
import { inflateSync } from "node:zlib";
import { PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { EN16931Invoice, InvoiceLine, round2 } from "./model";

// Only accept simple, positioned WinAnsi cells. Never substitute page text
// for a missing or malformed attachment in a hybrid invoice.
export function readTextInvoice(doc: PDFDocument): EN16931Invoice | undefined {
  if (doc.catalog.has(PDFName.of("AF")) || doc.getPageCount() !== 1) return;
  const stream = doc.getPage(0).node.Contents();
  if (!(stream instanceof PDFRawStream)) return;
  const filter = stream.dict.lookup(PDFName.of("Filter"));
  const limit = 512 * 1024;
  if (filter && filter.toString() !== "/FlateDecode") return;
  const bytes = filter ? inflateSync(stream.contents, { maxOutputLength: limit }) : stream.contents;
  if (bytes.length > limit) return;
  const content = Buffer.from(bytes).toString("latin1").replaceAll("\x80", "€");
  const rows = new Map<string, string[]>();
  const cell = /BT [\d.]+ ([\d.]+) Td \[\(([^()\r\n]{1,250})\)\] TJ/g;
  for (const [, y, value] of content.matchAll(cell)) {
    if (!value.trim()) continue;
    if (!rows.has(y)) rows.set(y, []);
    rows.get(y)!.push(value.trim());
    if (rows.size > 250) return;
  }
  return parseFrenchTable([...rows.values()]);
}

function amount(text: string) {
  if (!/^-?\d{1,10}(,\d{1,2})? €$/.test(text)) throw new Error("Unsupported EUR amount");
  return Number(text.slice(0, -2).replace(",", "."));
}

// Single-rate French service invoices with a named customer and account holder.
export function parseFrenchTable(rows: string[][]): EN16931Invoice | undefined {
  const labels = rows.map(row => row.join(" "));
  const find = (pattern: RegExp) => labels.find(label => pattern.test(label))?.match(pattern);
  const number = find(/^Facture n°\s+(\S+)$/i)?.[1];
  const date = find(/^Date\s*:\s*(\d\d)\/(\d\d)\/(\d{4})$/);
  const buyer = find(/^Numéro de dossier\s*:\s*\S+ - (.+)$/)?.[1];
  const seller = find(/Titulaire du compte\s*:\s*(.+)$/)?.[1];
  const registration = find(/\bSIRET\s*:?\s*(\d{14})\b/i)?.[1];
  const vatId = find(/\bTVA\s*:?\s*([A-Z][A-Z0-9]{5,14})$/)?.[1];
  const header = labels.indexOf("Désignation Nombre P.U. HT Montant HT");
  const end = labels.findIndex(label => label.startsWith("Total HT :"));
  const vat = labels[end + 1]?.match(/^TVA (\d{1,2}(?:,\d+)?)% : /);
  if (!number || !date || !seller || !buyer || !labels.includes(seller) || !labels.includes(buyer) ||
      header < 0 || end <= header + 1 || !vat || !labels[end + 2]?.startsWith("Total TTC :")) return;

  const taxPercent = Number(vat[1].replace(",", "."));
  const lines = rows.slice(header + 1, end).map((row, index): InvoiceLine => {
    if (row.length !== 2 && row.length !== 4) throw new Error("Ambiguous invoice row");
    const lineNetAmount = amount(row.at(-1)!);
    return {
      id: String(index + 1), name: row[0], lineNetAmount,
      quantity: row.length === 4 ? Number(row[1].replace(",", ".")) : 1,
      unitPrice: row.length === 4 ? amount(row[2]) : lineNetAmount,
      unitCode: "C62", taxCategory: "S", taxPercent,
    };
  });
  const net = amount(rows[end][1]);
  const tax = amount(rows[end + 1][1]);
  const gross = amount(rows[end + 2][1]);
  return {
    profile: "FACTUR-X", invoiceNumber: number, typeCode: "380", currencyCode: "EUR",
    issueDate: [date[3], date[2], date[1]].join("-"),
    seller: {
      name: seller, vatId, legalRegistrationId: registration,
      address: { countryCode: registration ? "FR" : "" },
    },
    buyer: { name: buyer, address: { countryCode: "" } },
    payment: {}, lines,
    taxBreakdown: [{ taxCategory: "S", taxPercent, taxableAmount: net, taxAmount: tax }],
    totals: {
      sumOfLineNetAmounts: round2(lines.reduce((sum, line) => sum + line.lineNetAmount, 0)),
      taxExclusiveAmount: net, taxTotalAmount: tax, taxInclusiveAmount: gross, payableAmount: gross,
    },
  };
}
