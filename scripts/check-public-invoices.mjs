// Run against an isolated local Wrangler dev server. No production calls or stored customer PDFs.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const origin = new URL("http://localhost");
origin.port = process.argv[2] ?? "5106";
const cases = [
  {
    url: "https://raw.githubusercontent.com/itplr-kosit/xrechnung-testsuite/1ce1dafffd035e5ce59a7ab0d3bf44ac14af16c9/src/test/business-cases/standard/01.01a-INVOICE_ubl.xml",
    sha256: "74fb09c609d5fba15a8c543060998d3b92858f56a81fb5b0ed244d6794e498d1",
    profile: "XRECHNUNG",
    expected: ["123456XX", "[Seller name]", "[Buyer name]", "EUR", 314.86, 22.04, 336.9, 2],
    errors: [],
  },
  {
    url: "https://raw.githubusercontent.com/itplr-kosit/xrechnung-testsuite/1ce1dafffd035e5ce59a7ab0d3bf44ac14af16c9/src/test/business-cases/standard/01.03a-INVOICE_ubl.xml",
    sha256: "281ed60e09df9921d5a963eb9d42d30868a1f628880335fc0fcf222812aaeaf3",
    profile: "XRECHNUNG",
    expected: ["RR123456", "[Seller name]", "[Buyer name]", "EUR", 170.28, 11.92, 182.2, 2],
    errors: [],
  },
  {
    url: "https://raw.githubusercontent.com/OpenPEPPOL/peppol-bis-invoice-3/35f81dfd97a01043af84e4c546686fd6ff824877/rules/examples/base-example.xml",
    sha256: "3a906a0ae772cd5d4273397516437622f85e6af755c1024de4994435f5edfb2d",
    profile: "PEPPOL-BIS-3",
    expected: ["Snippet1", "SupplierOfficialName Ltd", "Buyer Official Name", "EUR", 1325, 331.25, 1656.25, 2],
    errors: ["BR-IBAN-MOD97"],
  },
  {
    url: "https://raw.githubusercontent.com/ZUGFeRD/mustangproject/8257b1d7c59959b84bf90d0808f4405eb2ed79db/library/src/test/resources/EN16931_Einfach.pdf",
    sha256: "05b5a382db8fdc60d1e9ec31fef7fb09c91d68413b9187f7ca116aed116ed1d0",
    profile: "FACTUR-X",
    expected: ["471102", "Lieferant GmbH", "Kunden AG Mitte", "EUR", 473, 56.87, 529.87, 2],
    errors: [],
  },
  {
    url: "https://raw.githubusercontent.com/invoice-x/invoice2data/3b5ae4c5e25ae185cb977e183a0eea9d0acc5e14/tests/compare/NetpresseInvoice.pdf",
    sha256: "c7711ffe4f0c820d2bc3f1d15e0f5075b8cf3e9c831401beaa9cc36760ec11fc",
    profile: "FACTUR-X",
    expected: ["2022089083", "NETPRESSE", "ALEXINUX", "EUR", 46.68, 9.34, 56.02, 3],
    errors: ["BR-11", "BR-CO-09", "BR-CO-25"],
  },
];

const home = await fetch(origin, { redirect: "error" });
const cookie = home.headers.get("set-cookie")?.split(";")[0];
assert.ok(cookie);
for (const { url, sha256, profile, expected, errors } of cases) {
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(15000) });
  assert.equal(response.status, 200);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(createHash("sha256").update(bytes).digest("hex"), sha256);
  const pdf = url.endsWith(".pdf");
  const result = await fetch(new URL("/api/v1/map", origin), {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
    headers: { cookie, "Content-Type": pdf ? "application/pdf" : "application/json" },
    body: pdf ? bytes : JSON.stringify({ input: bytes.toString(), profile, allowAi: false, autoRepairXmlMath: false }),
  });
  assert.equal(result.status, 200, url);
  const { invoice: inv, validation } = await result.json();
  assert.deepEqual([
    inv.invoiceNumber, inv.seller.name, inv.buyer.name, inv.currencyCode,
    inv.totals.taxExclusiveAmount, inv.totals.taxTotalAmount, inv.totals.taxInclusiveAmount, inv.lines.length,
  ], expected);
  assert.deepEqual(validation.errors.map(e => e.ruleId).sort(), errors.sort());
  if (profile === "XRECHNUNG") assert.ok(inv.lines.every(line => line.unitCode === "XPP"));
  if (url.endsWith("01.03a-INVOICE_ubl.xml")) {
    assert.equal(inv.seller.vatId, "DE123456789");
    assert.equal(inv.seller.taxRegistrationId, "123/4567/8901");
  }
  if (url.endsWith("EN16931_Einfach.pdf")) assert.equal(inv.payment.meansCode, undefined);
  if (url.endsWith("NetpresseInvoice.pdf")) assert.equal(inv.lines[2].quantity, 0);
  console.log("PASS", url.split("/").at(-1));
}
