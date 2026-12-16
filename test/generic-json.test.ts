import { env } from "cloudflare:workers";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import worker from "../src/index";
import { describe, expect, it } from "vitest";
import { GENERIC_JSON_EXAMPLE, mapMessyInputToEn16931, type MapInvoiceResult } from "../src/ai";
import { validateInvoice } from "../src/engine";

const snake = { invoice_id: "0007", seller_name: "Demo", buyer_name: "Client", currency: "usd" };
const camel = { invoiceNumber: "0007", sellerName: "Demo", buyerName: "Client", currency: "usd" };

async function map(channel: string, input: object): Promise<Pick<MapInvoiceResult, "invoice" | "validation" | "verificationTurns">> {
  const args = { input, profile: "EN16931" as const, allowAi: false };
  if (channel === "engine") return mapMessyInputToEn16931(input, args);
  const mcp = channel === "MCP";
  // Keep the optional MCP repair pass local when the workspace allows Workers AI.
  const localEnv = { ...env, AI: { run: async () => ({ response: "" }) } as unknown as Ai };
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request("https://clearinvoice.example" + (mcp ? "/mcp" : "/api/v1/map"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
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
