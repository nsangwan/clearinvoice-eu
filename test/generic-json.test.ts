import { env } from "cloudflare:workers";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import worker from "../src/index";
import { describe, expect, it } from "vitest";
import { GENERIC_JSON_EXAMPLE, mapMessyInputToEn16931, type MapInvoiceResult } from "../src/ai";
import { validateInvoice } from "../src/engine";

const snake = { invoice_id: "0007", seller_name: "Demo", buyer_name: "Client", currency: "usd" };
const camel = { invoiceNumber: "0007", sellerName: "Demo", buyerName: "Client", currency: "usd" };

// Give each request its own anonymous quota in the local billing ledger.
let clientId = 0;
async function map(channel: string, input: object | string): Promise<Pick<MapInvoiceResult, "invoice" | "validation" | "verificationTurns">> {
  const args = { input, profile: "EN16931" as const, allowAi: false };
  if (channel === "engine") return mapMessyInputToEn16931(input, args);
  const mcp = channel === "MCP";
  // Keep the optional MCP repair pass local when the workspace allows Workers AI.
  const localEnv = { ...env, AI: { run: async () => ({ response: "" }) } as unknown as Ai };
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request("https://clearinvoice.example" + (mcp ? "/mcp" : "/api/v1/map"), {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": `192.0.2.${++clientId}` },
    body: JSON.stringify(mcp ? {
      jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "map_and_compile_einvoice", arguments: { input, profile: args.profile, outputFormat: "ubl" } },
    } : args),
  }), localEnv, ctx);
  await waitOnExecutionContext(ctx);
  expect(res.status).toBe(200);
  const body = await res.json() as any;
  return mcp ? body.result.structuredContent : body;
}

describe.each(["engine", "REST", "MCP"])("generic JSON via %s", channel => {
  it("preserves leading zeros and names while reporting missing lines", async () => {
    const mapped = await map(channel, snake);
    const canonical = await map(channel, camel);
    expect(mapped.invoice).toMatchObject({
      invoiceNumber: "0007", seller: { name: "Demo" }, buyer: { name: "Client" }, currencyCode: "USD",
    });
    expect(mapped.invoice).toEqual(canonical.invoice);
    expect(mapped.validation.errors).toEqual(canonical.validation.errors);
    expect(mapped.validation.valid).toBe(false);
    expect(mapped.validation.errors).toContainEqual(expect.objectContaining({ ruleId: "BR-16" }));
  });

  it("prefers invoice_number, nested names, camelCase names and specific IDs", async () => {
    const mixed = { ...snake, number: "8", id: "9", sellerName: "Seller", buyerName: "Buyer" };
    expect((await map(channel, mixed)).invoice).toMatchObject({
      invoiceNumber: "0007", seller: { name: "Seller" }, buyer: { name: "Buyer" },
    });
    expect((await map(channel, {
      ...mixed, invoice_number: "0006", seller: { name: "A" }, buyer: { name: "B" },
    })).invoice).toMatchObject({ invoiceNumber: "0006", seller: { name: "A" }, buyer: { name: "B" } });
  });

  it("rejects invalid currency", async () => {
    const { validation } = await map(channel, { ...GENERIC_JSON_EXAMPLE, currency: "EURO" });
    expect(validation.valid).toBe(false);
    expect(validation.errors).toContainEqual(expect.objectContaining({ ruleId: "BR-05", actualValue: "EURO" }));
  });

  it("detects broken gross totals before deterministic repair", async () => {
    const { invoice } = await map(channel, GENERIC_JSON_EXAMPLE);
    invoice.totals.taxInclusiveAmount += 1;
    expect(validateInvoice(invoice).errors).toContainEqual(expect.objectContaining({ ruleId: "BR-CO-15" }));
    const { verificationTurns } = await map(channel, {
      ...GENERIC_JSON_EXAMPLE, taxBreakdown: invoice.taxBreakdown, totals: invoice.totals,
    });
    expect(verificationTurns[0].valid).toBe(false);
    expect(verificationTurns[0].remainingRules).toContain("BR-CO-15");
  });
});

describe("party names via POST /api/v1/map", () => {
  const seller = "Acme GmbH";
  const buyer = "Client AG";

  async function expectParties(input: object | string) {
    const { invoice, validation } = await map("REST", input);
    expect(invoice.seller.name).toBe(seller);
    expect(invoice.buyer.name).toBe(buyer);
    expect(validation.errors.map(e => e.ruleId)).not.toContain("BR-06");
    expect(validation.errors.map(e => e.ruleId)).not.toContain("BR-07");
  }

  it.each([
    ["seller", "buyer"], ["supplier", "customer"], ["vendor", "client"], ["from", "to"],
    ["vendor_name", "customer_name"], ["supplierName", "clientName"], ["company_name", "bill_to"],
    ["merchantName", "recipient_name"], ["issuer", "billTo"], ["account_name", "toName"],
    ["from_name", "to_name"], ["issuer_name", "recipientName"],
  ])("reads %s and %s strings", async (s, b) => {
    await expectParties({ [s]: " Acme GmbH ", [b]: buyer });
  });

  it.each(["name", "legalName", "legal_name", "companyName", "company_name",
    "registrationName", "businessName", "business_name"])("reads nested %s", async key => {
    await expectParties({
      seller: {}, supplier: { [key]: seller }, seller_name: "Fallback",
      buyer: { name: " " }, customer: { [key]: buyer }, buyer_name: "Fallback",
    });
  });

  it("skips blanks and non-name values", async () => {
    await expectParties({
      seller: { name: {}, tradingName: seller }, buyer: " ", customer_name: false,
      billTo: { legalName: buyer },
    });
  });

  it.each([
    ["vendor_name", "customer_name"], ["supplier", "Buyer"], ["Vendor Name", "BILL-TO"],
    ["ISSUER", "Recipient"], ["Company Name", "Client Name"], ["from", "to"],
  ])("maps CSV columns %s and %s", async (s, b) => {
    await expectParties(`${s},${b},item_name,quantity,unit_price\n${seller},${buyer},Services,1,100`);
  });

  it("accepts two-column CSV with mixed-case headers", async () => {
    await expectParties("SuPpLiEr;CuStOmEr_NaMe\nAcme GmbH;Client AG");
  });

  it("prefers explicit CSV names over ambiguous from and to columns", async () => {
    await expectParties("from,to,seller_name,buyer_name\n2026-01-01,2026-02-01,Acme GmbH,Client AG");
  });

  it("maps labeled text with mixed separators and camel case", async () => {
    await expectParties("Invoice #123\nSupplier Name: Acme GmbH; billTo: Client AG\nTotal 100 EUR");
  });

  it("uses Stripe issuer details and expanded customer names", async () => {
    await expectParties({ object: "invoice", account_name: " ", issuer: { name: seller },
      customer: { name: buyer }, customer_email: "billing@example.com" });
  });

  it("uses Shopify merchant and buyer aliases when shop details are incomplete", async () => {
    await expectParties({ order_number: 123, line_items: [], shop: {}, merchant_name: seller, buyer });
  });

  it.each([
    { buyer },
    { seller: { name: " " }, issuer: { type: "self" }, vendor_name: 42, buyer },
    { orderProducts: [], companyName: buyer },
    "Seller:   \nBuyer: Client AG",
    "supplier,customer_name,item_name\n,Client AG,Services",
  ])("reports BR-06 when the seller is missing (%#)", async input => {
    const { invoice, validation } = await map("REST", input);
    expect(invoice.seller.name).toBe("");
    expect(invoice.buyer.name).toBe(buyer);
    expect(validation.errors).toContainEqual(expect.objectContaining({ ruleId: "BR-06" }));
  });

  it("does not substitute Stripe IDs or email addresses for a missing buyer name", async () => {
    const { invoice, validation } = await map("REST", {
      object: "invoice", account_name: seller, customer: "cus_123", customer_email: "billing@example.com",
    });
    expect(invoice.buyer.name).toBe("");
    expect(validation.errors).toContainEqual(expect.objectContaining({ ruleId: "BR-07" }));
  });
});
