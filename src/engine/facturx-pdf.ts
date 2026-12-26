import { inflateSync } from "node:zlib";
import fontkit from "@pdf-lib/fontkit";
import { regular, bold, srgb } from "./fonts/assets";
import { scanPdfAdmission } from "./text-pdf";
import {
  AFRelationship,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRawStream,
  PDFString,
  decodeFromBase64,
  decodePDFRawStream,
  rgb,
} from "pdf-lib";
import { EN16931Invoice, fmt2, fmtPrice, fmtQty } from "./model";
import { compileCiiXml } from "./cii-compiler";
import { escapeXml } from "./ubl-compiler";

// Keep the visual layer within the bundled glyph set. XML retains full Unicode.
function latinSafe(text: string | undefined | null): string {
  if (!text) return "";
  return text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\u00A0/g, " ")
    // Replace any remaining codepoint outside Latin-1 + Euro sign (U+20AC) with ASCII transliteration/fallback
    .replace(/[^\x20-\x7E\xA1-\xFF\u20AC]/g, "?");
}

const creator = "ClearInvoice EU Deterministic Compiler 1.0";
const producer = "ClearInvoice EU / pdf-lib";

function buildFacturXXmpMetadata(doc: PDFDocument, level: string): string {
  const nowIso = doc.getCreationDate()!.toISOString();
  const title = escapeXml(doc.getTitle());
  const author = escapeXml(doc.getAuthor());

  return [
    `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>`,
    `<x:xmpmeta xmlns:x="adobe:ns:meta/">`,
    `  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">`,
    `    <rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/">`,
    `      <pdfaid:part>3</pdfaid:part>`,
    `      <pdfaid:conformance>B</pdfaid:conformance>`,
    `    </rdf:Description>`,
    `    <rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/">`,
    `      <dc:title><rdf:Alt><rdf:li xml:lang="x-default">${title}</rdf:li></rdf:Alt></dc:title>`,
    `      <dc:creator><rdf:Seq><rdf:li>${author}</rdf:li></rdf:Seq></dc:creator>`,
    `    </rdf:Description>`,
    `    <rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/">`,
    `      <pdf:Producer xmlns:pdf="http://ns.adobe.com/pdf/1.3/">${producer}</pdf:Producer>`,
    `      <xmp:CreatorTool>${creator}</xmp:CreatorTool>`,
    `      <xmp:CreateDate>${nowIso}</xmp:CreateDate>`,
    `      <xmp:ModifyDate>${nowIso}</xmp:ModifyDate>`,
    `    </rdf:Description>`,
    `    <rdf:Description rdf:about="" xmlns:pdfaExtension="http://www.aiim.org/pdfa/ns/extension/" xmlns:pdfaSchema="http://www.aiim.org/pdfa/ns/schema#" xmlns:pdfaProperty="http://www.aiim.org/pdfa/ns/property#">`,
    `      <pdfaExtension:schemas>`,
    `        <rdf:Bag>`,
    `          <rdf:li rdf:parseType="Resource">`,
    `            <pdfaSchema:schema>Factur-X PDFA Extension Schema</pdfaSchema:schema>`,
    `            <pdfaSchema:namespaceURI>urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#</pdfaSchema:namespaceURI>`,
    `            <pdfaSchema:prefix>fx</pdfaSchema:prefix>`,
    `            <pdfaSchema:property>`,
    `              <rdf:Seq>`,
    `                <rdf:li rdf:parseType="Resource"><pdfaProperty:name>DocumentFileName</pdfaProperty:name><pdfaProperty:valueType>Text</pdfaProperty:valueType><pdfaProperty:category>external</pdfaProperty:category><pdfaProperty:description>The name of the embedded XML document</pdfaProperty:description></rdf:li>`,
    `                <rdf:li rdf:parseType="Resource"><pdfaProperty:name>DocumentType</pdfaProperty:name><pdfaProperty:valueType>Text</pdfaProperty:valueType><pdfaProperty:category>external</pdfaProperty:category><pdfaProperty:description>The type of the hybrid document in capital letters, e.g. INVOICE</pdfaProperty:description></rdf:li>`,
    `                <rdf:li rdf:parseType="Resource"><pdfaProperty:name>Version</pdfaProperty:name><pdfaProperty:valueType>Text</pdfaProperty:valueType><pdfaProperty:category>external</pdfaProperty:category><pdfaProperty:description>The actual version of the Factur-X XML schema</pdfaProperty:description></rdf:li>`,
    `                <rdf:li rdf:parseType="Resource"><pdfaProperty:name>ConformanceLevel</pdfaProperty:name><pdfaProperty:valueType>Text</pdfaProperty:valueType><pdfaProperty:category>external</pdfaProperty:category><pdfaProperty:description>The conformance level of the embedded Factur-X data</pdfaProperty:description></rdf:li>`,
    `              </rdf:Seq>`,
    `            </pdfaSchema:property>`,
    `          </rdf:li>`,
    `        </rdf:Bag>`,
    `      </pdfaExtension:schemas>`,
    `    </rdf:Description>`,
    `    <rdf:Description rdf:about="" xmlns:fx="urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#">`,
    `      <fx:DocumentType>INVOICE</fx:DocumentType>`,
    `      <fx:DocumentFileName>factur-x.xml</fx:DocumentFileName>`,
    `      <fx:Version>1.0</fx:Version>`,
    `      <fx:ConformanceLevel>${level}</fx:ConformanceLevel>`,
    `    </rdf:Description>`,
    `  </rdf:RDF>`,
    `</x:xmpmeta>`,
    `<?xpacket end="w"?>`,
  ].join("\n");
}

export interface FacturXPdfOutput {
  pdfBytes: Uint8Array;
  ciiXml: string;
  fileName: string;
}

export async function compileFacturXPdf(invoice: EN16931Invoice): Promise<FacturXPdfOutput> {
  const ciiXml = compileCiiXml({ ...invoice, profile: invoice.profile ?? "FACTUR-X" });
  const xmlBytes = new TextEncoder().encode(ciiXml);

  const pdfDoc = await PDFDocument.create();
  const now = new Date();
  pdfDoc.setTitle(`Invoice ${invoice.invoiceNumber}`);
  pdfDoc.setAuthor(invoice.seller.name);
  const level = invoice.profile === "XRECHNUNG" ? "XRECHNUNG" : "EN 16931";
  pdfDoc.setCreator(creator);
  pdfDoc.setProducer(producer);
  pdfDoc.setCreationDate(now);
  pdfDoc.setModificationDate(now);

  const { context, catalog } = pdfDoc;
  const id = PDFHexString.of(crypto.randomUUID().replace(/-/g, ""));
  context.trailerInfo.ID = context.obj([id, id]);
  const icc = context.register(context.flateStream(decodeFromBase64(srgb), { N: 3 }));
  const identifier = PDFString.of("sRGB IEC61966-2.1");
  catalog.set(PDFName.of("OutputIntents"), context.obj([{
    Type: "OutputIntent", S: "GTS_PDFA1", OutputConditionIdentifier: identifier,
    Info: identifier, DestOutputProfile: icc,
  }]));

  // 1. Attach factur-x.xml via pdfDoc.attach with AFRelationship.Data
  await pdfDoc.attach(xmlBytes, "factur-x.xml", {
    mimeType: "text/xml",
    description: "Factur-X 1.0.07 EN 16931 UN/CEFACT CII XML invoice",
    creationDate: now,
    modificationDate: now,
    afRelationship: AFRelationship.Data,
  });

  await pdfDoc.flush();
  // 2. Link /AF (Associated Files) array directly on Catalog & add UF stream entry on Filespec for strict PDF/A-3
  const namesDict = pdfDoc.catalog.lookupMaybe(PDFName.of("Names"), PDFDict);
  const embeddedFilesDict = namesDict?.lookupMaybe(PDFName.of("EmbeddedFiles"), PDFDict);
  const namesArray = embeddedFilesDict?.lookupMaybe(PDFName.of("Names"), PDFArray);
  if (namesArray && namesArray.size() >= 2) {
    const fileSpecRef = namesArray.get(1);
    const fileSpecDict = pdfDoc.context.lookupMaybe(fileSpecRef, PDFDict);
    const efDict = fileSpecDict?.lookupMaybe(PDFName.of("EF"), PDFDict);
    if (efDict) {
      const fStreamRef = efDict.get(PDFName.of("F"));
      if (fStreamRef && !efDict.get(PDFName.of("UF"))) {
        efDict.set(PDFName.of("UF"), fStreamRef);
      }
    }
    pdfDoc.catalog.set(PDFName.of("AF"), pdfDoc.context.obj([fileSpecRef]));
  }

  // 3. Attach uncompressed XMP Metadata stream
  const xmpXml = buildFacturXXmpMetadata(pdfDoc, level);
  const xmpBytes = new TextEncoder().encode(xmpXml);
  const metadataStream = pdfDoc.context.stream(xmpBytes, {
    Type: "Metadata",
    Subtype: "XML",
    Length: xmpBytes.length,
  });
  const metadataRef = pdfDoc.context.register(metadataStream);
  pdfDoc.catalog.set(PDFName.of("Metadata"), metadataRef);

  // 4. Render clean, high-trust visual B2B A4 Invoice Page
  pdfDoc.registerFontkit(fontkit);
  const fontRegular = await pdfDoc.embedFont(regular);
  const fontBold = await pdfDoc.embedFont(bold);

  const pageWidth = 595.28; // A4 width pt
  const pageHeight = 841.89; // A4 height pt
  let page = pdfDoc.addPage([pageWidth, pageHeight]);

  const navy = rgb(0.06, 0.13, 0.26);
  const slate = rgb(0.28, 0.34, 0.43);
  const lightBg = rgb(0.96, 0.97, 0.99);
  const borderGray = rgb(0.84, 0.87, 0.91);
  const accentBlue = rgb(0.08, 0.37, 0.75);

  // Header bar
  page.drawRectangle({
    x: 0,
    y: pageHeight - 86,
    width: pageWidth,
    height: 86,
    color: navy,
  });

  const docLabel = invoice.typeCode === "381" ? "CREDIT NOTE" : "COMMERCIAL INVOICE";
  page.drawText(docLabel, {
    x: 42,
    y: pageHeight - 40,
    size: 18,
    font: fontBold,
    color: rgb(1, 1, 1),
  });
  page.drawText("FACTUR-X 1.0.07  |  EN 16931 COMPLIANT HYBRID PDF/A-3", {
    x: 42,
    y: pageHeight - 58,
    size: 8.5,
    font: fontRegular,
    color: rgb(0.75, 0.84, 0.98),
  });

  const invBadge = `# ${latinSafe(invoice.invoiceNumber)}`;
  const invWidth = fontBold.widthOfTextAtSize(invBadge, 13);
  page.drawText(invBadge, {
    x: pageWidth - 42 - invWidth,
    y: pageHeight - 42,
    size: 13,
    font: fontBold,
    color: rgb(1, 1, 1),
  });
  const dateText = `Issued: ${latinSafe(invoice.issueDate)}${
    invoice.dueDate ? `  |  Due: ${latinSafe(invoice.dueDate)}` : ""
  }`;
  const dateWidth = fontRegular.widthOfTextAtSize(dateText, 9);
  page.drawText(dateText, {
    x: pageWidth - 42 - dateWidth,
    y: pageHeight - 58,
    size: 9,
    font: fontRegular,
    color: rgb(0.82, 0.88, 0.96),
  });

  // Seller & Buyer cards
  let y = pageHeight - 114;
  page.drawText("SELLER (BG-4)", { x: 42, y, size: 8, font: fontBold, color: accentBlue });
  page.drawText("BUYER (BG-7)", { x: 315, y, size: 8, font: fontBold, color: accentBlue });

  y -= 15;
  page.drawText(latinSafe(invoice.seller.name).slice(0, 44), {
    x: 42,
    y,
    size: 11,
    font: fontBold,
    color: navy,
  });
  page.drawText(latinSafe(invoice.buyer.name).slice(0, 44), {
    x: 315,
    y,
    size: 11,
    font: fontBold,
    color: navy,
  });

  const sellerLines = [
    invoice.seller.address.line1,
    `${invoice.seller.address.postalCode ?? ""} ${invoice.seller.address.city ?? ""} (${invoice.seller.address.countryCode})`.trim(),
    invoice.seller.vatId ? `VAT ID (BT-31): ${invoice.seller.vatId}` : undefined,
    invoice.seller.legalRegistrationId ? `Reg ID (BT-30): ${invoice.seller.legalRegistrationId}` : undefined,
    invoice.seller.contact?.email ? `Contact: ${invoice.seller.contact.email}` : undefined,
  ].filter(Boolean) as string[];

  const buyerLines = [
    invoice.buyer.address.line1,
    `${invoice.buyer.address.postalCode ?? ""} ${invoice.buyer.address.city ?? ""} (${invoice.buyer.address.countryCode})`.trim(),
    invoice.buyer.vatId ? `VAT ID (BT-48): ${invoice.buyer.vatId}` : undefined,
    invoice.buyer.legalRegistrationId ? `Reg ID (BT-47): ${invoice.buyer.legalRegistrationId}` : undefined,
    invoice.buyerReference ? `Buyer Ref (BT-10): ${invoice.buyerReference}` : undefined,
  ].filter(Boolean) as string[];

  const partyRows = Math.max(sellerLines.length, buyerLines.length);
  for (let i = 0; i < partyRows; i++) {
    y -= 13;
    if (sellerLines[i]) {
      page.drawText(latinSafe(sellerLines[i]).slice(0, 50), {
        x: 42,
        y,
        size: 9,
        font: fontRegular,
        color: slate,
      });
    }
    if (buyerLines[i]) {
      page.drawText(latinSafe(buyerLines[i]).slice(0, 50), {
        x: 315,
        y,
        size: 9,
        font: fontRegular,
        color: slate,
      });
    }
  }

  // Table header
  y -= 28;
  page.drawRectangle({
    x: 42,
    y: y - 6,
    width: pageWidth - 84,
    height: 22,
    color: lightBg,
    borderColor: borderGray,
    borderWidth: 0.75,
  });

  const ccy = latinSafe(invoice.currencyCode.toUpperCase());
  page.drawText("#", { x: 48, y: y + 2, size: 8.5, font: fontBold, color: navy });
  page.drawText("ITEM DESCRIPTION (BT-153)", { x: 68, y: y + 2, size: 8.5, font: fontBold, color: navy });
  page.drawText("QTY / UNIT", { x: 300, y: y + 2, size: 8.5, font: fontBold, color: navy });
  page.drawText(`NET PRICE (${ccy})`, { x: 372, y: y + 2, size: 8.5, font: fontBold, color: navy });
  page.drawText("VAT", { x: 455, y: y + 2, size: 8.5, font: fontBold, color: navy });
  page.drawText(`LINE NET (${ccy})`, { x: 492, y: y + 2, size: 8.5, font: fontBold, color: navy });

  y -= 22;
  for (const line of invoice.lines) {
    if (y < 150) {
      page = pdfDoc.addPage([pageWidth, pageHeight]);
      y = pageHeight - 60;
    }
    page.drawText(latinSafe(line.id).slice(0, 4), {
      x: 48,
      y,
      size: 9,
      font: fontRegular,
      color: slate,
    });
    page.drawText(latinSafe(line.name).slice(0, 42), {
      x: 68,
      y,
      size: 9,
      font: fontBold,
      color: navy,
    });
    page.drawText(`${fmtQty(line.quantity)} ${latinSafe(line.unitCode)}`, {
      x: 300,
      y,
      size: 9,
      font: fontRegular,
      color: slate,
    });
    const priceLabel =
      line.priceBaseQuantity !== undefined && line.priceBaseQuantity !== 1
        ? `${fmtPrice(line.unitPrice)} / ${fmtQty(line.priceBaseQuantity)} ${line.priceBaseUnitCode || line.unitCode}`
        : fmtPrice(line.unitPrice);
    const priceFontSize = priceLabel.length > 14 ? 7 : 8.5;
    page.drawText(latinSafe(priceLabel), {
      x: 370,
      y,
      size: priceFontSize,
      font: fontRegular,
      color: slate,
    });
    const vatLabel =
      line.taxCategory === "O"
        ? "O (N/A)"
        : `${latinSafe(line.taxCategory)} ${fmtQty(line.taxPercent)}%`;
    page.drawText(vatLabel, {
      x: 455,
      y,
      size: 8.5,
      font: fontRegular,
      color: slate,
    });
    page.drawText(fmt2(line.lineNetAmount), {
      x: 495,
      y,
      size: 9,
      font: fontBold,
      color: navy,
    });

    page.drawLine({
      start: { x: 42, y: y - 7 },
      end: { x: pageWidth - 42, y: y - 7 },
      thickness: 0.5,
      color: borderGray,
    });
    y -= 20;
  }

  // Totals & Payment summary
  y -= 10;
  if (y < 160) {
    page = pdfDoc.addPage([pageWidth, pageHeight]);
    y = pageHeight - 60;
  }

  // Left: Payment Instructions (BG-16)
  const payStartY = y;
  page.drawText("PAYMENT INSTRUCTIONS (BG-16)", {
    x: 42,
    y: payStartY,
    size: 8.5,
    font: fontBold,
    color: accentBlue,
  });
  let payY = payStartY - 14;
  const payLines = [
    invoice.payment.meansCode ? `Means Code (BT-81): ${invoice.payment.meansCode}` : undefined,
    invoice.payment.iban ? `IBAN (BT-84): ${invoice.payment.iban}` : undefined,
    invoice.payment.bic ? `BIC (BT-86): ${invoice.payment.bic}` : undefined,
    invoice.payment.paymentTerms ? `Terms (BT-20): ${invoice.payment.paymentTerms}` : undefined,
  ].filter(Boolean) as string[];
  for (const pl of payLines) {
    page.drawText(latinSafe(pl).slice(0, 52), {
      x: 42,
      y: payY,
      size: 8.5,
      font: fontRegular,
      color: slate,
    });
    payY -= 12;
  }

  // Right: Monetary Summation (BG-22 & BG-23)
  let totY = payStartY;
  const drawTotalRow = (label: string, amount: string, bold = false) => {
    page.drawText(label, {
      x: 340,
      y: totY,
      size: bold ? 10 : 8.5,
      font: bold ? fontBold : fontRegular,
      color: bold ? navy : slate,
    });
    const w = (bold ? fontBold : fontRegular).widthOfTextAtSize(amount, bold ? 10.5 : 9);
    page.drawText(amount, {
      x: pageWidth - 42 - w,
      y: totY,
      size: bold ? 10.5 : 9,
      font: bold ? fontBold : fontRegular,
      color: navy,
    });
    totY -= bold ? 16 : 13;
  };

  drawTotalRow("Sum of Line Net (BT-106):", `${fmt2(invoice.totals.sumOfLineNetAmounts)} ${ccy}`);
  if (invoice.totals.allowancesTotal) {
    drawTotalRow("Allowances (BT-107):", `-${fmt2(invoice.totals.allowancesTotal)} ${ccy}`);
  }
  if (invoice.totals.chargesTotal) {
    drawTotalRow("Charges (BT-108):", `+${fmt2(invoice.totals.chargesTotal)} ${ccy}`);
  }
  drawTotalRow("Total excl. VAT (BT-109):", `${fmt2(invoice.totals.taxExclusiveAmount)} ${ccy}`);
  for (const tb of invoice.taxBreakdown) {
    const tbLabel =
      tb.taxCategory === "O"
        ? `VAT O (Outside scope) on ${fmt2(tb.taxableAmount)}:`
        : `VAT ${tb.taxCategory} @ ${fmtQty(tb.taxPercent)}% on ${fmt2(tb.taxableAmount)}:`;
    drawTotalRow(tbLabel, `${fmt2(tb.taxAmount)} ${ccy}`);
  }
  drawTotalRow("Total incl. VAT (BT-112):", `${fmt2(invoice.totals.taxInclusiveAmount)} ${ccy}`);
  if (invoice.totals.prepaidAmount) {
    drawTotalRow("Prepaid (BT-113):", `-${fmt2(invoice.totals.prepaidAmount)} ${ccy}`);
  }
  page.drawLine({
    start: { x: 340, y: totY + 6 },
    end: { x: pageWidth - 42, y: totY + 6 },
    thickness: 1,
    color: navy,
  });
  totY -= 5;
  drawTotalRow("AMOUNT DUE (BT-115):", `${fmt2(invoice.totals.payableAmount)} ${ccy}`, true);

  // Footer
  page.drawText(
    `Machine-readable invoice attached as 'factur-x.xml' (profile: ${level}).`,
    {
      x: 42,
      y: 28,
      size: 7.5,
      font: fontRegular,
      color: slate,
    }
  );

  // Save without object streams so PDF/A-3 catalog & uncompressed XMP metadata remain inspectable by all validators
  const pdfBytes = await pdfDoc.save({ useObjectStreams: false });
  const safeInv = invoice.invoiceNumber.replace(/[^A-Za-z0-9_-]+/g, "_");
  return {
    pdfBytes,
    ciiXml,
    fileName: `factur-x-${safeInv || "invoice"}.pdf`,
  };
}

/**
 * Extracts embedded `factur-x.xml` bytes (decoded UTF-8) AND XMP `fx:ConformanceLevel` metadata
 * from a Factur-X PDF/A-3 document for deterministic round-trip verification.
 */
function decodePdfStreamBounded(streamObj: PDFRawStream, maxBytes: number): Uint8Array {
  const filter = streamObj.dict.lookup(PDFName.of("Filter"));
  if (!filter) {
    if (streamObj.contents.length > maxBytes) {
      throw new Error("PDF stream exceeds maximum allowed size.");
    }
    return streamObj.contents;
  }
  if (filter.toString() === "/FlateDecode") {
    return new Uint8Array(inflateSync(streamObj.contents, { maxOutputLength: maxBytes }));
  }
  const decoded = decodePDFRawStream(streamObj).decode();
  if (decoded.length > maxBytes) {
    throw new Error("Decoded PDF stream exceeds maximum allowed size.");
  }
  return decoded;
}

export async function extractFacturXFromPdf(pdfBytes: Uint8Array): Promise<{
  fileName: string;
  xml: string;
  xmpMetadata: string;
  conformanceLevel: string | null;
}> {
  const admission = scanPdfAdmission(pdfBytes);
  if (!admission.ok) {
    throw new Error(admission.message);
  }
  return readEmbeddedInvoice(await PDFDocument.load(pdfBytes, { updateMetadata: false }));
}

const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024; // 2 MB
const MAX_METADATA_BYTES = 512 * 1024; // 512 KiB

function collectEmbeddedFileSpecs(
  pdfDoc: PDFDocument,
  node: PDFDict,
  out: PDFDict[],
  visited: Set<unknown>,
  depth = 0
): void {
  if (depth > 16 || visited.has(node) || out.length >= 32) return;
  visited.add(node);
  const namesArr = node.lookupMaybe(PDFName.of("Names"), PDFArray);
  if (namesArr) {
    for (let i = 0; i + 1 < namesArr.size(); i += 2) {
      const fileSpec = pdfDoc.context.lookupMaybe(namesArr.get(i + 1), PDFDict);
      if (fileSpec) out.push(fileSpec);
    }
  }
  const kidsArr = node.lookupMaybe(PDFName.of("Kids"), PDFArray);
  if (kidsArr) {
    for (let i = 0; i < kidsArr.size(); i++) {
      const kid = pdfDoc.context.lookupMaybe(kidsArr.get(i), PDFDict);
      if (kid) collectEmbeddedFileSpecs(pdfDoc, kid, out, visited, depth + 1);
    }
  }
}

export function readEmbeddedInvoice(pdfDoc: PDFDocument) {
  // 1. Read uncompressed XMP Metadata stream from Catalog (bounded)
  let xmpMetadata = "";
  const metaObj = pdfDoc.catalog.lookup(PDFName.of("Metadata"));
  if (metaObj instanceof PDFRawStream) {
    if (metaObj.contents.length > MAX_METADATA_BYTES) {
      throw new Error("PDF XMP metadata exceeds maximum allowed size.");
    }
    const raw = decodePdfStreamBounded(metaObj, MAX_METADATA_BYTES);
    xmpMetadata = new TextDecoder("utf-8").decode(raw);
  }
  const confMatch = /<fx:ConformanceLevel>([^<]+)<\/fx:ConformanceLevel>/.exec(xmpMetadata);
  const conformanceLevel = confMatch ? confMatch[1].trim() : null;

  // 2. Locate Filespecs via Catalog /AF AND EmbeddedFiles name tree (including /Kids with cycle guard)
  const fileSpecs: PDFDict[] = [];
  const visited = new Set<unknown>();
  const afArr = pdfDoc.catalog.lookupMaybe(PDFName.of("AF"), PDFArray);
  if (afArr) {
    for (let i = 0; i < afArr.size(); i++) {
      const fs = pdfDoc.context.lookupMaybe(afArr.get(i), PDFDict);
      if (fs) fileSpecs.push(fs);
    }
  }
  const namesDict = pdfDoc.catalog.lookupMaybe(PDFName.of("Names"), PDFDict);
  const efTree = namesDict?.lookupMaybe(PDFName.of("EmbeddedFiles"), PDFDict);
  if (efTree) {
    collectEmbeddedFileSpecs(pdfDoc, efTree, fileSpecs, visited);
  }
  if (fileSpecs.length === 0) {
    throw new Error("No EmbeddedFiles dictionary found in PDF catalog.");
  }

  let matchedFileName = "";
  let xml = "";
  const PREFERRED_NAMES = new Set(["factur-x.xml", "zugferd-invoice.xml", "xrechnung.xml"]);

  for (const fileSpec of fileSpecs) {
    const ufObj = fileSpec.get(PDFName.of("UF")) ?? fileSpec.get(PDFName.of("F"));
    let nameStr = "";
    if (ufObj instanceof PDFHexString || ufObj instanceof PDFString) {
      nameStr = ufObj.decodeText();
    }
    const efDict = fileSpec.lookupMaybe(PDFName.of("EF"), PDFDict);
    const streamObj = efDict?.lookup(PDFName.of("F"));
    if (!(streamObj instanceof PDFRawStream)) continue;
    if (streamObj.contents.length > MAX_ATTACHMENT_BYTES) {
      throw new Error("Embedded PDF attachment exceeds 2 MB limit.");
    }
    const decodedBytes = decodePdfStreamBounded(streamObj, MAX_ATTACHMENT_BYTES);
    const content = new TextDecoder("utf-8").decode(decodedBytes);
    const lowerName = nameStr.trim().toLowerCase();
    if (PREFERRED_NAMES.has(lowerName)) {
      matchedFileName = nameStr;
      xml = content;
      break;
    }
    if (!xml && /\.xml$/i.test(lowerName)) {
      matchedFileName = nameStr;
      xml = content;
    }
  }

  if (!xml) {
    throw new Error("Embedded factur-x.xml stream could not be decoded from PDF.");
  }

  return {
    fileName: matchedFileName,
    xml,
    xmpMetadata,
    conformanceLevel,
  };
}
