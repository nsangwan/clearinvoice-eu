import { Buffer } from "node:buffer";
import { inflateSync } from "node:zlib";
import { PDFArray, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { EN16931Invoice, InvoiceLine, ReviewItem, TaxCategoryCode, round2 } from "./model";
import { normalizeUnitCode } from "./codes";
import { parseEuNumber } from "./csv";

export const MAX_PDF_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_PDF_AGGREGATE_DECODED_BYTES = 4 * 1024 * 1024; // 4 MB across all streams
export const MAX_PDF_PAGE_CONTENT_BYTES = 512 * 1024; // 512 KiB across page content streams
export const MAX_PDF_TEXT_PAGES = 10;
export const MAX_PDF_TEXT_CHARS = 20_000;
export const MAX_PDF_TEXT_ROWS = 250;

export interface PdfAdmissionResult {
  ok: true;
  streamCount: number;
  totalDecodedBytes: number;
}

export interface PdfAdmissionFailure {
  ok: false;
  code: "PDF_TOO_LARGE" | "PDF_ENCRYPTED" | "PDF_UNSUPPORTED_FILTER" | "PDF_DECODE_BUDGET_EXCEEDED" | "PDF_MALFORMED";
  message: string;
}

/**
 * Structural byte-level PDF stream boundary scanner executed BEFORE `PDFDocument.load`.
 * Enforces an aggregate 4 MB decoded-byte budget across ALL streams (including `/ObjStm`,
 * `/XRef`, metadata, attachments, and page content), rejects `/Encrypt`, and rejects
 * unsupported or chained compression filters so decompression bombs cannot OOM the Worker.
 */
export function scanPdfAdmission(rawBytes: Uint8Array): PdfAdmissionResult | PdfAdmissionFailure {
  if (rawBytes.byteLength === 0 || rawBytes.byteLength > MAX_PDF_UPLOAD_BYTES) {
    return { ok: false, code: "PDF_TOO_LARGE", message: "Choose a PDF up to 5 MB." };
  }
  const buf = Buffer.from(rawBytes);
  const header = buf.subarray(0, 16).toString("latin1");
  if (!header.includes("%PDF-")) {
    return { ok: false, code: "PDF_MALFORMED", message: "File does not appear to be a valid PDF document." };
  }

  const latin = buf.toString("latin1");
  if (/\/Encrypt\b/.test(latin)) {
    return { ok: false, code: "PDF_ENCRYPTED", message: "Encrypted or password-protected PDFs are not supported." };
  }

  // Structural byte-level scan for `stream` ... `endstream` markers
  let pos = 0;
  let streamCount = 0;
  let totalDecodedBytes = 0;
  const STREAM_TOKEN = Buffer.from("stream");
  const ENDSTREAM_TOKEN = Buffer.from("endstream");

  while (pos < buf.length) {
    const idx = buf.indexOf(STREAM_TOKEN, pos);
    if (idx === -1) break;

    // Verify `stream` is preceded by whitespace or `>>` and NOT `end` (i.e. not `endstream`)
    const prevByte = idx > 0 ? buf[idx - 1] : 0;
    const isEndstream = idx >= 3 && buf.subarray(idx - 3, idx).toString("latin1") === "end";
    if (isEndstream || !(prevByte === 0x0a || prevByte === 0x0d || prevByte === 0x20 || prevByte === 0x3e)) {
      pos = idx + 6;
      continue;
    }

    // PDF spec: `stream` must be followed by \r\n or \n
    let dataStart = idx + 6;
    if (buf[dataStart] === 0x0d && buf[dataStart + 1] === 0x0a) dataStart += 2;
    else if (buf[dataStart] === 0x0a) dataStart += 1;
    else {
      pos = idx + 6;
      continue;
    }

    // Locate matching `endstream`
    const endIdx = buf.indexOf(ENDSTREAM_TOKEN, dataStart);
    if (endIdx === -1) {
      return { ok: false, code: "PDF_MALFORMED", message: "Malformed PDF stream framing (missing endstream)." };
    }

    // Locate the matching outer dictionary immediately preceding `stream` using depth-balanced `<< ... >>` scanning
    const dictSearchStart = Math.max(0, idx - 4096);
    const dictSlice = buf.subarray(dictSearchStart, idx).toString("latin1");
    const lastDictClose = dictSlice.lastIndexOf(">>");
    if (lastDictClose === -1) {
      return {
        ok: false,
        code: "PDF_MALFORMED",
        message: "PDF stream is missing a closing dictionary boundary before stream.",
      };
    }
    // Only whitespace may appear between closing `>>` and `stream`
    if (dictSlice.slice(lastDictClose + 2).trim().length > 0) {
      return {
        ok: false,
        code: "PDF_MALFORMED",
        message: "Unexpected tokens between PDF stream dictionary and stream keyword.",
      };
    }
    let depth = 0;
    let balancedOpen = -1;
    for (let p = lastDictClose + 1; p >= 0; p--) {
      if (p >= 1 && dictSlice[p] === ">" && dictSlice[p - 1] === ">") {
        depth++;
        p--;
      } else if (p >= 1 && dictSlice[p] === "<" && dictSlice[p - 1] === "<") {
        depth--;
        if (depth === 0) {
          balancedOpen = p - 1;
          break;
        }
        p--;
      }
    }
    if (balancedOpen === -1 || depth !== 0) {
      return {
        ok: false,
        code: "PDF_MALFORMED",
        message: "Unbalanced PDF stream dictionary boundary.",
      };
    }
    const dictText = dictSlice.slice(balancedOpen, lastDictClose + 2);

    streamCount++;
    if (streamCount > 2000) {
      return { ok: false, code: "PDF_DECODE_BUDGET_EXCEEDED", message: "PDF contains too many internal streams to process safely." };
    }

    // Reject indirect /Length N 0 R references that prevent pre-load boundary verification
    if (/\/Length\s+\d+\s+\d+\s+R\b/.test(dictText)) {
      return {
        ok: false,
        code: "PDF_MALFORMED",
        message: "PDF uses indirect stream length references that cannot be safely bounded before loading.",
      };
    }
    // Enforce explicit numeric /Length strictly in BOTH directions — fail closed if missing!
    const lenMatch = /\/Length\s+(\d+)\b/.exec(dictText);
    if (!lenMatch) {
      return {
        ok: false,
        code: "PDF_MALFORMED",
        message: "PDF stream is missing an explicit numeric /Length entry.",
      };
    }
    const explicitLen = Number(lenMatch[1]);
    if (!Number.isFinite(explicitLen) || explicitLen < 0 || dataStart + explicitLen > endIdx) {
      return {
        ok: false,
        code: "PDF_MALFORMED",
        message: "PDF stream declared /Length exceeds the stream boundary.",
      };
    }
    // Verify only permissible trailing EOL (\r\n, \n, or \r) separates declared length from endstream
    const trailingGap = endIdx - (dataStart + explicitLen);
    if (trailingGap > 2) {
      return {
        ok: false,
        code: "PDF_MALFORMED",
        message: "PDF stream declared /Length is shorter than the actual stream content.",
      };
    }
    for (let t = dataStart + explicitLen; t < endIdx; t++) {
      if (buf[t] !== 0x0a && buf[t] !== 0x0d) {
        return {
          ok: false,
          code: "PDF_MALFORMED",
          message: "PDF stream contains unexpected content beyond declared /Length.",
        };
      }
    }
    const dataEnd = dataStart + explicitLen;
    const streamPayload = buf.subarray(dataStart, dataEnd);

    // Safe filter allowlist: /FlateDecode (inflated under strict 4 MB aggregate budget),
    // uncompressed, or standard single non-flate image/encoding filters (counted as raw bytes, never inflated).
    const BENIGN_PASS_FILTERS = new Set([
      "DCTDecode",
      "JPXDecode",
      "CCITTFaxDecode",
      "JBIG2Decode",
      "ASCII85Decode",
      "ASCIIHexDecode",
    ]);
    const hasFilterKey = /\/Filter\b/.test(dictText);
    const filterArrayMatch = /\/Filter\s*\[([^\]]*)\]/.exec(dictText);
    const filterSingleMatch = /\/Filter\s*\/([A-Za-z0-9]+)/.exec(dictText);
    let isFlate = false;

    if (hasFilterKey && !filterArrayMatch && !filterSingleMatch) {
      return {
        ok: false,
        code: "PDF_UNSUPPORTED_FILTER",
        message: "PDF uses an indirect or unresolved /Filter reference that cannot be safely admitted.",
      };
    }

    if (filterArrayMatch) {
      const filters = filterArrayMatch[1].match(/\/([A-Za-z0-9]+)/g) ?? [];
      const f0 = filters[0]?.slice(1) ?? "";
      if (filters.length === 1 && f0 === "FlateDecode") {
        isFlate = true;
      } else if (filters.length === 1 && BENIGN_PASS_FILTERS.has(f0)) {
        isFlate = false;
      } else if (filters.length > 1) {
        return {
          ok: false,
          code: "PDF_UNSUPPORTED_FILTER",
          message: "PDF uses chained compression filters that cannot be safely bounded.",
        };
      } else if (filters.length === 1) {
        return {
          ok: false,
          code: "PDF_UNSUPPORTED_FILTER",
          message: `PDF uses unsupported stream filter '${filters[0]}'.`,
        };
      }
    } else if (filterSingleMatch) {
      const fname = filterSingleMatch[1];
      if (fname === "FlateDecode") {
        isFlate = true;
      } else if (BENIGN_PASS_FILTERS.has(fname)) {
        isFlate = false;
      } else {
        return {
          ok: false,
          code: "PDF_UNSUPPORTED_FILTER",
          message: `PDF uses unsupported stream filter '/${fname}'.`,
        };
      }
    }

    const remainingBudget = MAX_PDF_AGGREGATE_DECODED_BYTES - totalDecodedBytes;
    if (remainingBudget <= 0) {
      return {
        ok: false,
        code: "PDF_DECODE_BUDGET_EXCEEDED",
        message: "PDF exceeds maximum 4 MB decoded memory budget.",
      };
    }

    if (isFlate) {
      try {
        const inflated = inflateSync(streamPayload, { maxOutputLength: remainingBudget });
        totalDecodedBytes += inflated.byteLength;
      } catch {
        return {
          ok: false,
          code: "PDF_DECODE_BUDGET_EXCEEDED",
          message: "PDF compressed stream exceeds decoded memory budget or is corrupt.",
        };
      }
    } else {
      totalDecodedBytes += streamPayload.byteLength;
      if (totalDecodedBytes > MAX_PDF_AGGREGATE_DECODED_BYTES) {
        return {
          ok: false,
          code: "PDF_DECODE_BUDGET_EXCEEDED",
          message: "PDF exceeds maximum 4 MB decoded memory budget.",
        };
      }
    }

    pos = endIdx + 9;
  }

  return { ok: true, streamCount, totalDecodedBytes };
}

/**
 * Decodes a PDF literal string `(...)` with standard escapes and WinAnsi Euro (`\x80`).
 */
function decodePdfLiteralString(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "\\" && i + 1 < raw.length) {
      const next = raw[i + 1];
      if (next === "n") { out += "\n"; i++; }
      else if (next === "r") { out += "\r"; i++; }
      else if (next === "t") { out += "\t"; i++; }
      else if (next === "(" || next === ")" || next === "\\") { out += next; i++; }
      else if (/[0-7]/.test(next)) {
        const oct = raw.slice(i + 1, i + 4).match(/^[0-7]{1,3}/)?.[0] ?? next;
        const code = parseInt(oct, 8);
        out += code === 0x80 ? "€" : String.fromCharCode(code);
        i += oct.length;
      } else {
        out += next;
        i++;
      }
    } else {
      out += ch === "\x80" ? "€" : ch;
    }
  }
  return out;
}

/**
 * Decodes a PDF hex string `<...>` as Latin-1 / UTF-16BE when BOM is present.
 */
function decodePdfHexString(hex: string): string {
  const clean = hex.replace(/\s+/g, "");
  if (!clean || clean.length % 2 !== 0) return "";
  const bytes: number[] = [];
  for (let i = 0; i < clean.length; i += 2) {
    bytes.push(parseInt(clean.slice(i, i + 2), 16));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let out = "";
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
    }
    return out;
  }
  return bytes.map((b) => (b === 0x80 ? "€" : String.fromCharCode(b))).join("");
}

/**
 * Extracts positioned text rows from a decoded PDF content stream.
 */
function extractRowsFromContentStream(
  content: string,
  pageOffset: number,
  rows: Map<string, string[]>,
  charBudget: { count: number }
): void {
  let curY = pageOffset;
  let inText = false;
  let i = 0;
  const len = content.length;

  const pushText = (str: string) => {
    const trimmed = str.trim();
    if (!trimmed) return;
    charBudget.count += trimmed.length;
    if (charBudget.count > MAX_PDF_TEXT_CHARS) return;
    const key = `${pageOffset}:${Math.round(curY / 2) * 2}`;
    if (!rows.has(key)) {
      if (rows.size >= MAX_PDF_TEXT_ROWS) return;
      rows.set(key, []);
    }
    rows.get(key)!.push(trimmed);
  };

  // Fast-path for positioned `BT x y Td [(...)] TJ` cells (exact French table compatibility)
  const simpleCell = /BT\s+[\d.-]+\s+([\d.-]+)\s+Td\s+\[\(([^()\r\n]{1,250})\)\]\s+TJ/g;
  let simpleHits = 0;
  for (const m of content.matchAll(simpleCell)) {
    simpleHits++;
    const yKey = `${pageOffset}:${m[1]}`;
    const val = decodePdfLiteralString(m[2]).trim();
    if (!val) continue;
    charBudget.count += val.length;
    if (charBudget.count > MAX_PDF_TEXT_CHARS) return;
    if (!rows.has(yKey)) {
      if (rows.size >= MAX_PDF_TEXT_ROWS) return;
      rows.set(yKey, []);
    }
    rows.get(yKey)!.push(val);
  }
  if (simpleHits > 0) return;

  // General PDF text operator parser: BT/ET, Tm, Td, TD, T*, (...) Tj, <...> Tj, [...] TJ
  const blockRe = /BT([\s\S]*?)ET/g;
  let bm: RegExpExecArray | null;
  while ((bm = blockRe.exec(content)) !== null) {
    inText = true;
    const block = bm[1];
    const tokenRe =
      /([\d.-]+)\s+([\d.-]+)\s+([\d.-]+)\s+([\d.-]+)\s+([\d.-]+)\s+([\d.-]+)\s+Tm|([\d.-]+)\s+([\d.-]+)\s+T[dD]|\bT\*|\(((?:\\.|[^\\()])*)\)\s*Tj|<([0-9A-Fa-f\s]+)>\s*Tj|\[((?:[^\]])*)\]\s*TJ/g;
    let tm: RegExpExecArray | null;
    while ((tm = tokenRe.exec(block)) !== null) {
      if (!inText || charBudget.count > MAX_PDF_TEXT_CHARS) break;
      if (tm[6] !== undefined) {
        curY = Number(tm[6]);
      } else if (tm[8] !== undefined) {
        curY += Number(tm[8]);
      } else if (tm[0] === "T*") {
        curY -= 12;
      } else if (tm[9] !== undefined) {
        pushText(decodePdfLiteralString(tm[9]));
      } else if (tm[10] !== undefined) {
        pushText(decodePdfHexString(tm[10]));
      } else if (tm[11] !== undefined) {
        const parts: string[] = [];
        const innerRe = /\(((?:\\.|[^\\()])*)\)|<([0-9A-Fa-f\s]+)>/g;
        let im: RegExpExecArray | null;
        while ((im = innerRe.exec(tm[11])) !== null) {
          if (im[1] !== undefined) parts.push(decodePdfLiteralString(im[1]));
          else if (im[2] !== undefined) parts.push(decodePdfHexString(im[2]));
        }
        if (parts.length) pushText(parts.join(""));
      }
    }
    inText = false;
  }
  void i;
  void len;
}

/**
 * Extracts a structured EN 16931 invoice draft from a text-layer PDF (up to 10 pages).
 * Never substitutes page text when `/AF` hybrid attachment metadata is present.
 */
export function readTextInvoice(doc: PDFDocument): EN16931Invoice | undefined {
  if (doc.catalog.has(PDFName.of("AF"))) return;
  const pageCount = doc.getPageCount();
  if (pageCount < 1 || pageCount > MAX_PDF_TEXT_PAGES) return;

  const rows = new Map<string, string[]>();
  let totalDecoded = 0;
  const charBudget = { count: 0 };

  for (let p = 0; p < pageCount; p++) {
    const contents = doc.getPage(p).node.Contents();
    const streams: PDFRawStream[] = [];
    if (contents instanceof PDFRawStream) {
      streams.push(contents);
    } else if (contents instanceof PDFArray) {
      for (let i = 0; i < contents.size(); i++) {
        const s = doc.context.lookup(contents.get(i));
        if (s instanceof PDFRawStream) streams.push(s);
      }
    }
    if (streams.length === 0) continue;

    for (const stream of streams) {
      const filter = stream.dict.lookup(PDFName.of("Filter"));
      const remaining = MAX_PDF_PAGE_CONTENT_BYTES - totalDecoded;
      if (remaining <= 0) return;
      if (filter && filter.toString() !== "/FlateDecode") return;
      const bytes = filter
        ? inflateSync(stream.contents, { maxOutputLength: remaining })
        : stream.contents;
      totalDecoded += bytes.length;
      if (totalDecoded > MAX_PDF_PAGE_CONTENT_BYTES) return;
      const content = Buffer.from(bytes).toString("latin1");
      extractRowsFromContentStream(content, p * 10000, rows, charBudget);
    }
  }

  const rowValues = [...rows.values()];
  if (rowValues.length === 0) return;

  // 1. Preserve exact French table compatibility
  const french = parseFrenchTable(rowValues);
  if (french) return french;

  // 2. Multilingual European invoice extractor (DE / FR / EN / NL)
  return parseMultilingualPdfRows(rowValues);
}

function amount(text: string) {
  if (!/^-?\d{1,10}(,\d{1,2})? €$/.test(text)) throw new Error("Unsupported EUR amount");
  return Number(text.slice(0, -2).replace(",", "."));
}

// Single-rate French service invoices with a named customer and account holder.
export function parseFrenchTable(rows: string[][]): EN16931Invoice | undefined {
  const labels = rows.map((row) => row.join(" "));
  const find = (pattern: RegExp) => labels.find((label) => pattern.test(label))?.match(pattern);
  const number = find(/^Facture n°\s+(\S+)$/i)?.[1];
  const date = find(/^Date\s*:\s*(\d\d)\/(\d\d)\/(\d{4})$/);
  const buyer = find(/^Numéro de dossier\s*:\s*\S+ - (.+)$/)?.[1];
  const seller = find(/Titulaire du compte\s*:\s*(.+)$/)?.[1];
  const registration = find(/\bSIRET\s*:?\s*(\d{14})\b/i)?.[1];
  const vatId = find(/\bTVA\s*:?\s*([A-Z][A-Z0-9]{5,14})$/)?.[1];
  const header = labels.indexOf("Désignation Nombre P.U. HT Montant HT");
  const end = labels.findIndex((label) => label.startsWith("Total HT :"));
  const vat = labels[end + 1]?.match(/^TVA (\d{1,2}(?:,\d+)?)% : /);
  if (
    !number || !date || !seller || !buyer || !labels.includes(seller) || !labels.includes(buyer) ||
    header < 0 || end <= header + 1 || !vat || !labels[end + 2]?.startsWith("Total TTC :")
  ) return;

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

function parseIsoOrEuDate(raw: string | undefined): string {
  if (!raw) return "";
  const s = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = /(\d{2})[./-](\d{2})[./-](\d{4})/.exec(s);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  return "";
}

/**
 * Formats XRechnung 3.0.2 / DE-R-018 structured Skonto payment terms with required trailing newline.
 */
export function formatXRechnungSkonto(entries: Array<{ days: number; percent: number; basisAmount?: number }>): string {
  return (
    entries
      .map((e) => {
        const base = e.basisAmount !== undefined ? `BASISBETRAG=${e.basisAmount.toFixed(2)}#` : "";
        return `#SKONTO#TAGE=${Math.round(e.days)}#PROZENT=${e.percent.toFixed(2)}#${base}`;
      })
      .join("\n") + "\n"
  );
}

/**
 * Multilingual European text-layer PDF invoice parser (DE / FR / EN / NL).
 * Preserves printed totals, detects multi-VAT, explicit § 19 UStG Kleinunternehmer,
 * explicit Reverse Charge (§ 13b UStG / Autoliquidation), Skonto terms, Leitweg-ID, IBAN/BIC,
 * and flags ambiguous zero-VAT wording as REVIEW_REQUIRED without guessing.
 */
export function parseMultilingualPdfRows(rows: string[][]): EN16931Invoice | undefined {
  const labels = rows.map((r) => r.join(" ").replace(/\s+/g, " ").trim()).filter(Boolean);
  const fullText = labels.join("\n");
  if (fullText.length < 30) return undefined;

  const findMatch = (re: RegExp) => {
    for (const l of labels) {
      const m = re.exec(l);
      if (m) return m;
    }
    return null;
  };

  const invMatch = findMatch(
    /(?:Rechnungsnummer|Rechnung\s*Nr\.?|Facture\s*n°|Factuurnummer|Invoice\s*(?:No\.?|Number|#))\s*[:#]?\s*([A-Z0-9][A-Z0-9/_-]{1,30})/i
  );
  const dateMatch = findMatch(
    /(?:Rechnungsdatum|Date\s+de\s+facturation|Factuurdatum|Invoice\s+Date|Datum|Date)\s*[:.]?\s*(\d{4}-\d{2}-\d{2}|\d{2}[./-]\d{2}[./-]\d{4})/i
  );
  const dueMatch = findMatch(
    /(?:Fälligkeitsdatum|Zahlbar\s+bis|Date\s+d'échéance|Vervaldatum|Due\s+Date)\s*[:.]?\s*(\d{4}-\d{2}-\d{2}|\d{2}[./-]\d{2}[./-]\d{4})/i
  );
  const deliveryMatch = findMatch(
    /(?:Leistungsdatum|Lieferdatum|Delivery\s+Date)\s*[:.]?\s*(\d{4}-\d{2}-\d{2}|\d{2}[./-]\d{2}[./-]\d{4})/i
  );
  const leitwegMatch = findMatch(
    /(?:Leitweg-?ID|Kundenreferenz|Buyer\s+Reference)\s*[:#]?\s*([0-9A-Za-z]+(?:-[0-9A-Za-z]+)+)/i
  );
  const ibanMatch = findMatch(/\bIBAN\s*[:]?\s*([A-Z]{2}\d{2}(?:[\s-]?[A-Z0-9]{4}){3,7}(?:[\s-]?[A-Z0-9]{1,4})?)/i);
  const bicMatch = findMatch(/\b(?:BIC|SWIFT)\s*[:]?\s*([A-Z]{6}[A-Z0-9]{2}(?:[A-Z0-9]{3})?)\b/i);

  const sellerMatch = findMatch(/^(?:Verkäufer|Lieferant|Absender|Vendeur|Seller|From)\s*:\s*(.+)$/i);
  const buyerMatch = findMatch(/^(?:Kunde|Käufer|Rechnungsempfänger|Empfänger|Acheteur|Client|Klant|Buyer|Bill\s+To)\s*:\s*(.+)$/i);

  const sellerVatMatch = findMatch(/(?:USt-?IdNr\.?|Verkäufer\s+USt-?Id|Seller\s+VAT|TVA\s+vendeur|BTW-?nummer)\s*[:]?\s*([A-Z]{2}[A-Z0-9]{4,13})/i);
  const buyerVatMatch = findMatch(/(?:Kunde\s+USt-?Id|Käufer\s+USt-?Id|Buyer\s+VAT|Customer\s+VAT|TVA\s+acheteur)\s*[:]?\s*([A-Z]{2}[A-Z0-9]{4,13})/i);

  // Need at least an invoice number AND either a date or monetary total to recognize as an invoice
  if (!invMatch) return undefined;

  const reviewItems: ReviewItem[] = [];
  const isKleinunternehmer = /(?:§\s*19\s*UStG|Kleinunternehmerregelung|Art\.\s*293\s*B\s*CGI)/i.test(fullText);
  const isReverseCharge = /(?:Steuerschuldnerschaft\s+des\s+Leistungsempfängers|§\s*13b\s*UStG|Autoliquidation|VAT\s+Reverse\s+Charge|Reverse\s+Charge)/i.test(fullText);
  const hasAmbiguousZeroVat = !isKleinunternehmer && !isReverseCharge && /(?:ohne\s+Ausweis\s+von\s+Umsatzsteuer|0\s*%\s*(?:MwSt|VAT|TVA|BTW))/i.test(fullText);

  // Detect Skonto terms (DE-R-018)
  const skontoEntries: Array<{ days: number; percent: number }> = [];
  const skontoRe = /(\d+(?:[.,]\d+)?)\s*%\s*Skonto[^.\n]{0,60}?(\d{1,3})\s*(?:Tage|Tagen)/gi;
  let sm: RegExpExecArray | null;
  while ((sm = skontoRe.exec(fullText)) !== null) {
    const pct = Number(sm[1].replace(",", "."));
    const days = Number(sm[2]);
    if (Number.isFinite(pct) && Number.isFinite(days) && days > 0) {
      skontoEntries.push({ days, percent: pct });
    }
  }
  const paymentTerms = skontoEntries.length > 0 ? formatXRechnungSkonto(skontoEntries) : undefined;

  // Detect currency
  const ccyMatch = /\b(EUR|CHF|GBP|PLN|SEK|NOK|DKK|USD)\b/.exec(fullText);
  const currencyCode = ccyMatch ? ccyMatch[1].toUpperCase() : fullText.includes("€") ? "EUR" : "";

  // Extract VAT rate lines (supporting multi-VAT e.g. 19% + 7%)
  const vatBuckets: Array<{ rate: number; amount: number }> = [];
  const vatLineRe = /(?:MwSt\.?|USt\.?|VAT|TVA|BTW)\s+(\d{1,2}(?:[.,]\d+)?)\s*%\s*[:=]?\s*(?:€|EUR)?\s*([\d.,\s]+)\s*(?:€|EUR)?/gi;
  for (const label of labels) {
    let vm: RegExpExecArray | null;
    while ((vm = vatLineRe.exec(label)) !== null) {
      const rate = Number(vm[1].replace(",", "."));
      const amt = parseEuNumber(vm[2], "eu");
      if (Number.isFinite(rate) && amt.ok && amt.value !== undefined) {
        if (!vatBuckets.some((b) => b.rate === rate && b.amount === amt.value)) {
          vatBuckets.push({ rate, amount: amt.value });
        }
      }
    }
  }

  // Extract Net / Gross totals (taking the last occurrence to avoid carry-forward subtotals)
  let printedNet: number | undefined;
  let printedGross: number | undefined;
  for (const label of labels) {
    const netM = /(?:Zwischensumme|Summe\s+Netto|Nettobetrag|Total\s+HT|Subtotaal|Subtotal)\s*[:=]?\s*(?:€|EUR)?\s*([\d.,\s]+)\s*(?:€|EUR)?$/i.exec(label);
    if (netM) {
      const p = parseEuNumber(netM[1], "eu");
      if (p.ok && p.value !== undefined) printedNet = p.value;
    }
    const grossM = /(?:Gesamtbetrag|Rechnungsbetrag|Total\s+TTC|Totaal|Total\s+Due|Grand\s+Total)\s*[:=]?\s*(?:€|EUR)?\s*([\d.,\s]+)\s*(?:€|EUR)?$/i.exec(label);
    if (grossM) {
      const p = parseEuNumber(grossM[1], "eu");
      if (p.ok && p.value !== undefined) printedGross = p.value;
    }
  }

  // Extract line items (pattern: "<name> <qty> <unit?> <unitPrice> <lineNet> [rate%]")
  const lines: InvoiceLine[] = [];
  const seenLineSignatures = new Set<string>();
  for (const row of rows) {
    const joined = row.join(" ");
    if (/^(?:Zwischensumme|Summe|Netto|Gesamt|Rechnungsbetrag|MwSt|USt|VAT|TVA|BTW|Total|Subtotal|Pos\.?\s+Bezeichnung)/i.test(joined)) {
      continue;
    }
    const m = /^(.{3,80}?)\s+(\d+(?:[.,]\d+)?)\s+(Std\.?|Stunden|Stk\.?|Stück|Tage|Monat|hours?|hrs?|days?|pcs|pieces?|units?)?\s*(?:€|EUR)?\s*([\d.,]+)\s*(?:€|EUR)?\s+(?:€|EUR)?\s*([\d.,]+)\s*(?:€|EUR)?(?:\s+(\d{1,2}(?:[.,]\d+)?)\s*%)?$/i.exec(joined);
    if (!m) continue;
    const qtyP = parseEuNumber(m[2], "eu");
    const priceP = parseEuNumber(m[4], "eu");
    const netP = parseEuNumber(m[5], "eu");
    if (!qtyP.ok || !priceP.ok || !netP.ok) continue;
    const sig = `${m[1].trim()}|${qtyP.value}|${priceP.value}|${netP.value}`;
    if (seenLineSignatures.has(sig)) continue; // Avoid repeated multi-page headers/carry-forwards
    seenLineSignatures.add(sig);

    const lineRate = m[6] ? Number(m[6].replace(",", ".")) : vatBuckets[0]?.rate;
    let taxCategory: TaxCategoryCode | "" = "";
    if (isKleinunternehmer) taxCategory = "E";
    else if (isReverseCharge) taxCategory = "AE";
    else if (lineRate !== undefined && lineRate > 0) taxCategory = "S";
    else if (hasAmbiguousZeroVat) {
      reviewItems.push({
        code: "AMBIGUOUS_ZERO_VAT",
        fieldPath: `lines[${lines.length}].taxCategory`,
        message: "PDF indicates no VAT without an explicit statutory basis (§ 19 UStG, § 13b UStG, etc.). Confirm the VAT category before export.",
        options: ["E", "AE", "K", "G", "O", "Z"],
      });
    }

    lines.push({
      id: String(lines.length + 1),
      name: m[1].trim(),
      quantity: qtyP.value!,
      unitCode: normalizeUnitCode(m[3] || "C62"),
      unitPrice: priceP.value!,
      lineNetAmount: netP.value!,
      taxCategory,
      ...(taxCategory === "S" && lineRate !== undefined ? { taxPercent: lineRate } : taxCategory ? { taxPercent: 0 } : {}),
    });
  }

  if (lines.length === 0 && printedNet === undefined && printedGross === undefined) {
    return undefined;
  }

  const totalTax = round2(vatBuckets.reduce((s, b) => s + b.amount, 0));
  const netVal = printedNet ?? round2(lines.reduce((s, l) => s + l.lineNetAmount, 0));
  const grossVal = printedGross ?? round2(netVal + totalTax);
  const sellerVatId = sellerVatMatch?.[1]?.toUpperCase();
  const buyerVatId = buyerVatMatch?.[1]?.toUpperCase();
  const sellerCC = sellerVatId ? sellerVatId.slice(0, 2) : /Deutschland|Berlin|München|Hamburg|GmbH/i.test(fullText) ? "DE" : "";
  const buyerCC = buyerVatId ? buyerVatId.slice(0, 2) : "";
  const iban = ibanMatch?.[1]?.replace(/[\s-]+/g, "").toUpperCase();

  return {
    profile: leitwegMatch ? "XRECHNUNG" : "FACTUR-X",
    invoiceNumber: invMatch[1].trim(),
    issueDate: parseIsoOrEuDate(dateMatch?.[1]),
    ...(dueMatch ? { dueDate: parseIsoOrEuDate(dueMatch[1]) } : {}),
    ...(deliveryMatch ? { actualDeliveryDate: parseIsoOrEuDate(deliveryMatch[1]) } : {}),
    typeCode: "380",
    currencyCode: currencyCode || "EUR",
    ...(leitwegMatch ? { buyerReference: leitwegMatch[1].trim().toUpperCase() } : {}),
    seller: {
      name: sellerMatch?.[1]?.trim() ?? "",
      ...(sellerVatId ? { vatId: sellerVatId } : {}),
      address: { countryCode: sellerCC },
    },
    buyer: {
      name: buyerMatch?.[1]?.trim() ?? "",
      ...(buyerVatId ? { vatId: buyerVatId } : {}),
      address: { countryCode: buyerCC },
    },
    payment: {
      ...(iban ? { meansCode: "58", iban } : {}),
      ...(bicMatch ? { bic: bicMatch[1].toUpperCase() } : {}),
      ...(paymentTerms ? { paymentTerms } : {}),
    },
    lines,
    ...(reviewItems.length > 0 ? { reviewItems } : {}),
    taxBreakdown:
      vatBuckets.length > 0
        ? vatBuckets.map((b) => ({
            taxCategory: "S" as TaxCategoryCode,
            taxPercent: b.rate,
            taxableAmount: vatBuckets.length === 1 ? netVal : round2((b.amount * 100) / b.rate),
            taxAmount: b.amount,
          }))
        : isKleinunternehmer
        ? [
            {
              taxCategory: "E" as TaxCategoryCode,
              taxPercent: 0,
              taxableAmount: netVal,
              taxAmount: 0,
              exemptionReason: "Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.",
            },
          ]
        : isReverseCharge
        ? [
            {
              taxCategory: "AE" as TaxCategoryCode,
              taxPercent: 0,
              taxableAmount: netVal,
              taxAmount: 0,
              exemptionReason: "Steuerschuldnerschaft des Leistungsempfängers (§ 13b UStG / Art. 196 Directive 2006/112/EC).",
            },
          ]
        : [],
    totals: {
      sumOfLineNetAmounts: round2(lines.reduce((s, l) => s + l.lineNetAmount, 0)),
      taxExclusiveAmount: netVal,
      taxTotalAmount: totalTax,
      taxInclusiveAmount: grossVal,
      payableAmount: grossVal,
    },
  };
}
