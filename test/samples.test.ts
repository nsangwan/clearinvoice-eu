import { env, exports } from "cloudflare:workers";
import { expect, it } from "vitest";
import { CLEARINVOICE_CANONICAL_ORIGIN as origin } from "../src/distribution";

const vendors = [
  "chargebee", "clockify", "harvest", "hostaway", "lightspeed", "lodgify", "maxio", "mindbody",
  "paddle", "polar", "prestashop", "recurly", "scoro", "sumup", "teamwork", "toggl",
];
const files = {
  "invoice-ubl.xml": "application/xml",
  "invoice-xrechnung-cii.xml": "application/xml",
  "invoice-facturx.pdf": "application/pdf",
  "validation-report.json": "application/json",
};

it.each(["/samples", "/samples/harvest", "/samples/chargebee"])("serves GET and HEAD %s", async path => {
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
      'data-ops-upgrade="samples_pro_cta"', 'https://ops.pistacks.com/beacon.js" data-app="clearinvoice-eu"']) {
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
  for (const [file, mime] of Object.entries(files)) {
    const asset = await env.ASSETS.fetch(url + "/" + file);
    expect(asset.status).toBe(200);
    expect(asset.headers.get("content-type")).toContain(mime);
    const bytes = await asset.bytes();
    expect(bytes.length).toBeGreaterThan(0);
    expect(html).toContain(`href="/samples/${vendor}/${file}" download`);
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
