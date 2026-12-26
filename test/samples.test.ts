import { PRO_URL } from "../src/checkout";
import { env, exports } from "cloudflare:workers";
import { expect, it } from "vitest";
import { CLEARINVOICE_CANONICAL_ORIGIN as origin } from "../src/distribution";

import { packs } from "./fixtures/vendor-packs";
import { mapMessyInputToEn16931 } from "../src/ai/mapper";
import { compileUblXml, compileCiiXml, extractFacturXFromPdf } from "../src/engine";

const newVendors = Object.keys(packs);
const vendors = [
  ...newVendors,
  "chargebee", "clockify", "harvest", "hostaway", "lightspeed", "lodgify", "maxio", "mindbody",
  "paddle", "polar", "prestashop", "recurly", "scoro", "sumup", "teamwork", "toggl",
];
const files = {
  "invoice-ubl.xml": "application/xml",
  "invoice-xrechnung-cii.xml": "application/xml",
  "invoice-facturx.pdf": "application/pdf",
  "validation-report.json": "application/json",
};

it.each(["/samples", "/samples/harvest", "/samples/chargebee", ...newVendors.map(v => "/samples/" + v)])("serves GET and HEAD %s", async path => {
  for (const method of ["GET", "HEAD"]) {
    const response = await exports.default.fetch(origin + path, { method });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    const html = await response.text();
    if (method === "HEAD") {
      expect(html).toBe("");
      continue;
    }
    for (const link of path === "/samples" ? vendors : Object.keys(files)) {
      expect(html).toContain(`href="${path}/${link}"`);
    }
    for (const term of ["UBL ACCEPTED", "CII ACCEPTED", "PDF/A-3b VALID", "0 failed clauses",
      "KoSIT 1.6.3", "Mustang-CLI 2.27.0", "veraPDF", 'href="/white-label"',
      PRO_URL, 'https://ops.pistacks.com/beacon.js" data-app="clearinvoice-eu"']) {
      expect(html).toContain(term);
    }
    expect(html).not.toContain("preps.in");
  }
});

it("returns 404 for an unknown vendor", async () => {
  expect((await exports.default.fetch(origin + "/samples/nonexistent-vendor")).status).toBe(404);
});

it("links all packs from licensing and the sitemap", async () => {
  const read = async (path: string) => (await exports.default.fetch(origin + path)).text();
  const licensing = await read("/white-label");
  const sitemap = await read("/sitemap.xml");
  for (const path of ["/samples", ...vendors.map(v => "/samples/" + v)]) {
    expect(licensing).toContain(`href="${path}"`);
    expect(sitemap).toContain(`<loc>${origin}${path}</loc>`);
  }
  expect(await read("/llms.txt")).toContain(origin + "/samples");
});

it.each(vendors)("serves four nonempty verified assets for %s", async vendor => {
  const url = origin + "/samples/" + vendor;
  const html = await (await exports.default.fetch(url)).text();
  const intake = html.match(/<a [^>]+>/g)?.find(tag => tag.includes(`href="/setup?vendor=${vendor}#intake"`));
  expect(intake).toBeDefined();
  expect(intake).toContain(`data-ops-stage="lead_intent" data-ops-context="samples:${vendor}:setup_intake"`);
  expect(intake).not.toContain("upgrade");
  expect(html).toContain('href="/checkout/pack19"');
  expect(html).not.toContain(`href="${PRO_URL}"`);
  expect(html).toContain("Request a free redacted-sample setup check");
  expect(html).toContain("within one business day");
  for (const [file, mime] of Object.entries(files)) {
    const asset = await env.ASSETS.fetch(url + "/" + file);
    expect(asset.status).toBe(200);
    expect(asset.headers.get("content-type")).toContain(mime);
    const bytes = await asset.bytes();
    expect(bytes.length).toBeGreaterThan(0);
    const link = html.match(/<a [^>]+>/g)?.find(tag => tag.includes(`href="/samples/${vendor}/${file}"`));
    expect(link).toContain(`download="${vendor}-${file}"`);
    expect(link).toContain('data-ops-stage="proof_click"');
    expect(link).toContain(`data-ops-context="samples:${vendor}:${file}"`);
    if (file === "invoice-ubl.xml") {
      expect(new TextDecoder().decode(bytes)).toContain("<cbc:DocumentCurrencyCode>EUR</cbc:DocumentCurrencyCode>");
    }
    if (file === "validation-report.json") {
      const report = JSON.parse(new TextDecoder().decode(bytes));
      expect(report).toMatchObject({
        slug: vendor,
        kosit: { validator: expect.stringContaining("1.6.3 + XRechnung 3.0.2"), ubl: { accepted: true }, cii: { accepted: true } },
        mustang: { version: "2.27.0", pdfA3b: "valid", failedPdfAClauses: [] },
      });
      expect(html).toContain(report.totals.vendorGross.toFixed(2) + " EUR");
    }
  }
});

it.each(Object.entries(packs))("reproduces the verified %s invoice from its fixture", async (slug, pack) => {
  const read = (file: string) => env.ASSETS.fetch(origin + "/samples/" + slug + "/" + file);
  const report = await (await read("validation-report.json")).json<any>();
  expect(report).toMatchObject({
    mapped: { valid: true, errors: [] },
    kosit: {
      ubl: { exitCode: 0, summary: expect.stringContaining("ACCEPTED (EN16931 XRechnung (UBL Invoice))") },
      cii: { exitCode: 0, summary: expect.stringContaining("ACCEPTED (EN16931 XRechnung (CII))") },
    },
    mustang: { exitCode: 0, embeddedXml: "valid", xmlErrors: [] },
    veraPDF: { version: "1.30.4", compliant: true, failedChecks: 0, failedRules: 0 },
  });
  expect(report.veraPDF.passedChecks).toBeGreaterThan(0);
  const inputWithTerms =
    typeof pack.input === "object" && pack.input !== null && !Array.isArray(pack.input)
      ? slug === "shopify"
        ? { ...pack.input, payment_terms: (pack.input as any).payment_terms ?? { payment_terms_name: "Net 30 days" } }
        : { ...pack.input, paymentTerms: (pack.input as any).paymentTerms ?? ((pack.input as any).payment?.paymentTerms ? undefined : "Net 30 days") }
      : pack.input;
  const { invoice, validation } = await mapMessyInputToEn16931(inputWithTerms, { profile: "XRECHNUNG", allowAi: false });
  expect(validation.errors).toEqual([]);
  expect(invoice.totals).toMatchObject({ taxInclusiveAmount: pack.gross, taxExclusiveAmount: pack.net });
  expect(invoice.totals.payableAmount).toBe(slug === "tito" ? 0 : pack.gross);
  expect(report.totals.engine).toEqual(invoice.totals);
  expect(await (await read("invoice-ubl.xml")).text()).toBe(compileUblXml(invoice));
  const cii = compileCiiXml(invoice);
  expect(await (await read("invoice-xrechnung-cii.xml")).text()).toBe(cii);
  const embedded = await extractFacturXFromPdf(await (await read("invoice-facturx.pdf")).bytes());
  expect(embedded.xml).toBe(cii);
});

it("retains the purchase order and both partial shipment references in Exact Online XML", async () => {
  const { raw } = packs["exact-online"];
  for (const file of ["invoice-ubl.xml", "invoice-xrechnung-cii.xml"]) {
    const xml = await (await env.ASSETS.fetch(origin + "/samples/exact-online/" + file)).text();
    expect(xml).toContain(raw.YourRef);
    for (const line of raw.SalesInvoiceLines) {
      expect(xml).toContain(line.Notes);
      expect(xml).toContain(line.DeliveryDate);
    }
  }
});

it("allocates the WooCommerce basket coupon once across both VAT rates", async () => {
  const { input, raw } = packs.woocommerce;
  const { invoice } = await mapMessyInputToEn16931(input, { profile: "XRECHNUNG", allowAi: false });
  expect(invoice.lines.map(line => line.allowanceAmount)).toEqual([10, 4]);
  expect(invoice.lines.reduce((sum, line) => sum + (line.allowanceAmount ?? 0), 0)).toBe(Number(raw.discount_total));
  expect(invoice.taxBreakdown).toMatchObject([
    { taxPercent: 19, taxableAmount: 90, taxAmount: 17.1 },
    { taxPercent: 7, taxableAmount: 36, taxAmount: 2.52 },
  ]);
});

it("preserves FreshBooks VAT rates and supplemental delivery and payment data in both syntaxes", async () => {
  const { raw, input } = packs.freshbooks;
  const source = raw.response.result.invoice;
  const { invoice } = await mapMessyInputToEn16931(input, { profile: "XRECHNUNG", allowAi: false });
  expect(invoice.taxBreakdown).toMatchObject([
    { taxPercent: 19, taxableAmount: 600, taxAmount: 114 },
    { taxPercent: 7, taxableAmount: 120, taxAmount: 8.4 },
  ]);
  const url = origin + "/samples/freshbooks/";
  for (const [file, date] of [
    ["invoice-ubl.xml", "<cbc:ActualDeliveryDate>2026-12-11</cbc:ActualDeliveryDate>"],
    ["invoice-xrechnung-cii.xml", '<udt:DateTimeString format="102">20261211</udt:DateTimeString>'],
  ]) {
    const xml = await (await env.ASSETS.fetch(url + file)).text();
    for (const value of [source.invoice_number, source.po_number, source.organization, input.buyerReference, input.iban, date]) {
      expect(xml).toContain(value);
    }
  }
  const report = await (await env.ASSETS.fetch(url + "validation-report.json")).json();
  expect(report).toMatchObject({
    mapped: { errorCount: 0, warningCount: 0, leitwegValid: true },
    kosit: { ubl: { messages: [] }, cii: { messages: [] } },
    mustang: { notices: [], xmlRules: { failed: 0 } },
  });
});
