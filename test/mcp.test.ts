/// <reference types="vite/client" />
import { PRO_URL, WISE_URL } from "../src/checkout";
import readme from "../README.md?raw";
import install from "../llms-install.md?raw";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { mapMessyInputToEn16931, SAMPLE_STRIPE_INVOICE_JSON } from "../src/ai";
import { handleMcpPostJsonRpc, MCP_TOOLS_CATALOG } from "../src/mcp/server";
import { compileUblXml } from "../src/engine";
import type { OpsEventPayload } from "../src/opsTelemetry";

const PACK_URL = "https://clearinvoice.pistacks.com/checkout/pack19";

async function call(name: string, args: object, headers: Record<string, string> = {}, clientInfo?: object) {
  const events: OpsEventPayload[] = [];
  let meterCalls = 0;
  let meterUnits = 0;
  const request = new Request("https://clearinvoice.example/mcp", {
    method: "POST", headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args, clientInfo } }),
  });
  const response = await handleMcpPostJsonRpc(request, {
    env,
    meterOperation: async (_operation, units) => {
      meterCalls++;
      meterUnits += units;
      return {
        authenticated: true, allowed: true, allowAi: false,
        snapshot: {
          workspaceId: "test", plan: "free", periodMonth: "2026-12",
          quotaLimit: 25, quotaUsed: 1, quotaRemaining: 24,
          aiTokenCap: 0, aiTokensUsed: 0, aiTokensRemaining: 0,
          billingProvider: null, externalSubscriptionId: null,
        },
      };
    },
    recordAiTokens: async () => {},
    onOpsEvent: event => events.push(event),
  });
  const { result, error } = await response.json() as any;
  const stages = events.flatMap(event => event.kind === "funnel" ? [event.stage] : []);
  return { result, error, meterCalls, meterUnits, data: result?.structuredContent, events, stages };
}

const validate = "validate_en16931_invoice";
const map = "map_and_compile_einvoice";

it("carries supplied seller tax registration through MCP mapping and validation", async () => {
  const input = { ...SAMPLE_STRIPE_INVOICE_JSON, account_tax_ids: [],
    seller: { tax_registration_id: { value: "REG-32" } } };
  const { data } = await call(map, { input, outputFormat: "cii" });
  expect(data.invoice.seller.taxRegistrationId).toBe("REG-32");
  expect(data.invoice.seller.vatId).toBeUndefined();
  expect(data.artifacts.ciiXml).toContain('schemeID="FC">REG-32');
  const seller = { ...data.invoice.seller, taxRegistrationId: undefined, "BT-32": "REG-32" };
  const checked = await call(validate, { invoice: { ...data.invoice, seller } });
  expect(checked.data.normalizedKeys).toContain("seller.taxRegistrationId");
  expect(checked.data.report.errors.map((e: any) => e.ruleId)).not.toContain("BR-S-02");
});

it.each(MCP_TOOLS_CATALOG)("attributes $name without forwarding private client metadata", async ({ name }) => {
  const args = name === validate ? { invoice: { invoiceNumber: "INV-1" } }
    : name === map ? { input: SAMPLE_STRIPE_INVOICE_JSON, outputFormat: "ubl" }
    : { ruleOrError: "BR-02" };
  for (const [raw, expected] of [[" Claude-Code ", "claude-code"], ["claude-code/user@example.org", "unknown"]]) {
    const { events } = await call(name, args, {}, { name: raw, version: "private" });
    expect(events.filter(event => event.kind === "funnel" && event.stage === "mcp_call")).toEqual([{
      app: "clearinvoice-eu", kind: "funnel", stage: "mcp_call", route: "/mcp",
      context: name, toolName: name, clientInfo: { name: expected },
    }]);
  }
});

describe.each([[validate, "invoice"], [map, "input"]])("%s envelope", (name, key) => {
  it.each([undefined, null, false, 42, [], "  "])("rejects %j before metering or telemetry", async value => {
    const response = await call(name, { id: "demo", isSample: true, [key]: value });
    expect(response.error).toMatchObject({ code: -32602, message: expect.stringContaining(key) });
    expect(response.meterCalls).toBe(0);
    expect(response.events).toEqual([]);
  });
});

it("validates the advertised example as JSON and UBL XML", async () => {
  const example = MCP_TOOLS_CATALOG[0].inputSchema.examples![0];
  for (const invoice of [example.invoice, compileUblXml(example.invoice)]) {
    const { data, meterCalls } = await call(validate, { ...example, invoice });
    expect(data.report.errors).toEqual([]);
    expect(data.report.valid).toBe(true);
    expect(meterCalls).toBe(1);
  }
});

it("returns a rule report for a partial invoice", async () => {
  const { data, meterCalls } = await call(validate, { invoice: { invoiceNumber: "INV-1" } });
  expect(meterCalls).toBe(1);
  expect(data.report.valid).toBe(false);
  expect(data.report.errors.map((error: { ruleId: string }) => error.ruleId)).toContain("BR-03");
});

describe.each([validate, map])("%s", name => {
  it("advertises an optional sample flag", () => {
    const schema = MCP_TOOLS_CATALOG.find(tool => tool.name === name)!.inputSchema;
    expect((schema.properties as Record<string, unknown>).isSample).toMatchObject({ type: "boolean", default: false });
    expect(schema.required).not.toContain("isSample");
  });

  it.each([undefined, false, true])("classifies a valid run with isSample=%s", async isSample => {
    const args = name === validate
      ? { invoice: (await mapMessyInputToEn16931(SAMPLE_STRIPE_INVOICE_JSON, { allowAi: false })).invoice }
      : { input: SAMPLE_STRIPE_INVOICE_JSON, outputFormat: "ubl" };
    const { data, stages } = await call(name, { ...args, isSample });
    expect((data.report ?? data.validation).valid).toBe(true);
    expect(data.repairHint).toBeUndefined();
    expect(stages.sort()).toEqual(isSample ? ["sample_run"] : ["mcp_call", "own_data_success"]);
  });

  it.each([false, true])("returns repair guidance without success for invalid data with isSample=%s", async isSample => {
    const input = { invoiceNumber: "", currencyCode: "", seller: { name: "" } };
    const args = name === validate ? { invoice: input } : { input, outputFormat: "ubl" };
    const { error, meterCalls, events } = await call(name, { ...args, isSample });
    expect(error.code).toBe(-32602);
    expect(meterCalls).toBe(0);
    expect(events).toEqual([]);
    const { missingOrInvalidFields, recommendedAction } = error.data.repairHint;
    expect(missingOrInvalidFields).toHaveLength(5);
    expect(missingOrInvalidFields).toContainEqual({ ruleId: "BR-02", btCode: "BT-1", fieldPath: name === validate ? "invoice.invoiceNumber" : "input.invoiceNumber", message: expect.any(String) });
    expect(missingOrInvalidFields).toContainEqual({ ruleId: "BR-06", btCode: "BT-27", fieldPath: name === validate ? "invoice.seller.name" : "input.seller.name", message: expect.any(String) });
    expect(recommendedAction).toContain('{"invoiceNumber":"INV-1","seller":{"name":"Example SAS"}}');
    expect(recommendedAction).toContain("BT-1");
  });
});

it.each(["test", "<broken", "null"])("explains invalid invoice syntax for %s", async invoice => {
  const { error, events, meterCalls } = await call(validate, { invoice });
  expect(events).toEqual([]);
  expect(meterCalls).toBe(0);
  expect(error.code).toBe(-32602);
  expect(error.data.repairHint.recommendedAction).toContain("BT-1");
});

it("counts marked explanations only as samples", async () => {
  const { stages } = await call("explain_schematron_error", { ruleOrError: "BR-02", isSample: true });
  expect(stages).toEqual(["sample_run"]);
});

it("summarizes a repeated rule and business term once while preserving both line errors", async () => {
  const { invoice } = await mapMessyInputToEn16931(SAMPLE_STRIPE_INVOICE_JSON, { allowAi: false });
  for (const line of invoice.lines) line.name = "";
  const { data } = await call(validate, { invoice });
  expect(data.report.errors.filter((e: { ruleId: string }) => e.ruleId === "BR-25")).toHaveLength(2);
  expect(data.repairHint.missingOrInvalidFields).toEqual([
    { ruleId: "BR-25", btCode: "BT-153", fieldPath: "invoice.lines[0].name", message: expect.stringContaining("invoice.lines[0].name") },
  ]);
});

describe("hosted MCP installation", () => {
  const endpoint = "https://clearinvoice.pistacks.com/mcp";
  const lookup = { name: "explain_schematron_error", arguments: { ruleOrError: "BR-02" } };

  async function rpc(method: string, params = {}, headers = {}) {
    return exports.default.fetch(endpoint, {
      method: "POST", headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
  }

  it.each([
    ["README.md", readme, { type: "http" }],
    ["llms-install.md", install, { type: "streamableHttp", disabled: false, autoApprove: [] }],
  ] as const)("provides a usable anonymous config in %s", (_, markdown, options) => {
    expect(markdown).not.toMatch(/workers\.dev/i);
    const configs = [...markdown.matchAll(/```json\s+([\s\S]*?)```/g)].map(match => JSON.parse(match[1]));
    expect(configs).toEqual([{ mcpServers: { "clearinvoice-eu": { ...options, url: endpoint } } }]);
  });

  async function quota(headers = {}) {
    const res = await exports.default.fetch("https://clearinvoice.pistacks.com/api/v1/quota", { headers });
    expect(res.status).toBe(200);
    return (await res.json() as any).quota;
  }

  async function verifyLookup(headers = {}) {
    const before = await quota(headers);
    const response = await rpc("tools/call", lookup, headers);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      result: { isError: false, structuredContent: { ruleId: "BR-02", btCode: "BT-1" } },
    });
    expect(await quota(headers)).toMatchObject({ workspaceId: before.workspaceId, quotaUsed: before.quotaUsed });
    return before;
  }

  it("initializes anonymously, lists three tools and explains BR-02 for zero units", async () => {
    expect(await (await rpc("initialize")).json()).toMatchObject({ result: { serverInfo: { name: "clearinvoice-eu-mcp" } } });
    const { result } = await (await rpc("tools/list")).json() as any;
    expect(result.tools.map((tool: { name: string }) => tool.name)).toEqual([validate, map, lookup.name]);
    expect(result.tools[1].description).toContain('"invoice_id":"0007"');
    expect(await verifyLookup()).toMatchObject({ quotaLimit: 3 });
  });

  it("publishes the same export offers and recovery steps on every MCP tool", async () => {
    const { result } = await (await rpc("tools/list")).json() as any;
    const { upgrade } = result._meta;
    expect(upgrade).toMatchObject({
      lifetimeFreeExports: 3,
      packUrl: "https://clearinvoice.pistacks.com/checkout/pack19",
      starterUrl: "https://clearinvoice.pistacks.com/checkout/starter",
      checkoutUrl: PACK_URL, proUrl: PRO_URL,
      wiseUrl: "https://clearinvoice.pistacks.com/billing/wise",
      activation: expect.stringContaining("X-Polar-License-Key"),
      recovery: expect.stringContaining("hello@pistacks.com with your Polar order ID and workspace ID"),
    });
    expect(await (await rpc("initialize")).json()).toMatchObject({ result: { _meta: { upgrade } } });
    expect(result.tools).toHaveLength(3);
    for (const tool of result.tools) {
      expect(tool._meta.upgrade).toEqual(upgrade);
      expect(tool.description).toContain("3 lifetime free exports");
      expect(tool.description).toContain(upgrade.pricing);
      expect(tool.description).toContain(`$19 One-Time 25-Invoice Compliance Pack (25 non-expiring exports) ${upgrade.packUrl}`);
      expect(tool.description).toContain(`Starter $19/mo (100 exports per month) ${upgrade.starterUrl}`);
      expect(tool.description).toContain(`Pro $49/mo (10,000 exports per month) ${upgrade.proUrl}`);
      expect(tool.description).toContain(`Wise B2B invoice ${upgrade.wiseUrl}`);
      expect(tool.description).toContain(upgrade.activation);
      expect(tool.description).toContain(upgrade.recovery);
    }
  });

  it("accepts a provisioned bearer and rejects a wrong secret for the same workspace", async () => {
    const workspaceId = "ws_clinetest01";
    const res = await exports.default.fetch("https://clearinvoice.pistacks.com/api/v1/keys", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspaceId, label: "Cline test" }),
    });
    const { apiKey } = await res.json() as { apiKey: string };
    expect(await verifyLookup({ Authorization: `Bearer ${apiKey}` })).toMatchObject({ workspaceId });
    const wrong = apiKey.slice(0, -1) + (apiKey.endsWith("0") ? "1" : "0");
    const rejected = await rpc("tools/call", lookup, { Authorization: `Bearer ${wrong}` });
    expect(rejected.status).toBe(401);
    expect(await rejected.json()).toMatchObject({ error: { code: -32001 } });
  });
});

describe("validation aliases", () => {
  it.each([
    { invoice_id: "A", seller_name: "Acme", buyer_name: "Kunde", currency_code: "eur", issue_date: "2026-12-01" },
    { invoice_number: "B", seller: "Acme", buyer: "Kunde", currency: "EUR", date: "2026-12-01" },
    { number: "C", account_name: "Acme", customer_name: "Kunde", currency: "eur", date: "2026-12-01" },
  ])("recognizes supplied header and party fields in %j", async invoice => {
    const { data, result } = await call(validate, { invoice });
    expect(data.normalizedKeys).toEqual(["invoiceNumber", "issueDate", "currencyCode", "seller.name", "buyer.name"]);
    expect(JSON.parse(result.content[0].text).normalizedKeys).toEqual(data.normalizedKeys);
    const failures = data.report.errors.map((issue: { ruleId: string }) => issue.ruleId);
    for (const rule of ["BR-02", "BR-03", "BR-05", "BR-06", "BR-07"]) expect(failures).not.toContain(rule);
    expect(failures).toContain("BR-04");
    expect(failures).toContain("BR-16");
  });

  it("keeps missing and blank fields invalid even with a Stripe object ID", async () => {
    const { error } = await call(validate, { invoice: { id: "in_123", seller_name: " ", customer: "cus_123" } });
    expect(error.data.repairHint.missingOrInvalidFields.map((issue: { ruleId: string }) => issue.ruleId))
      .toContain("BR-02");
  });

  it("validates JSON text with snake_case lines without overwriting canonical fields", async () => {
    const invoice = { ...MCP_TOOLS_CATALOG[0].inputSchema.examples![0].invoice, lines: undefined };
    const { data } = await call(validate, { invoice: JSON.stringify({
      ...invoice, currency_code: "bad", seller_name: "Other",
      line_items: [{ line_id: 1, description: "Consulting", qty: "1", unit_code: "HUR",
        unit_price: "100", line_net_amount: 100, tax_category: "S", tax_percent: 20 }],
    }) });
    expect(data.report.errors).toEqual([]);
    expect(data.normalizedKeys).toContain("lines[].unitPrice");
    expect(data.normalizedKeys).not.toContain("seller.name");
    expect(data.normalizedKeys).not.toContain("currencyCode");
  });
});

describe("external invoice shapes", () => {
  async function check(input: object | string) {
    const { data } = await call(validate, { invoice: input });
    const { data: mapped } = await call(map, { input, outputFormat: "ubl", profile: "EN16931" });
    for (const report of [data.report, mapped.validation]) {
      const errors = report.errors.map((e: { ruleId: string }) => e.ruleId);
      for (const rule of ["BR-02", "BR-03", "BR-06", "BR-07"]) expect(errors).not.toContain(rule);
    }
    expect(mapped.invoice).toMatchObject({
      invoiceNumber: "0009", issueDate: "2026-01-01", seller: { name: "Seller" }, buyer: { name: "Buyer" },
    });
    return data;
  }

  it.each(["id", "invoiceNo", "invoice_no", "inv_no", "inv_number", "documentNumber", "document_number",
    "doc_number", "docNumber", "billNumber", "bill_number", "reference"])("accepts %s in both tools", async key => {
    await check({ [key]: "0009", invoiceDate: "2026-01-01", seller_name: "Seller", buyer: "Buyer" });
  });

  it.each([
    ["from", "to", "invoiceDate"], ["issuer", "recipient", "invoice_date"],
    ["company", "customer", "issuedAt"], ["company_name", "client", "issued_at"],
    ["vendor", "bill_to", "created"], ["vendor_name", "buyer_name", "created"],
  ])("reads %s, %s and %s", async (seller, buyer, date) => {
    for (const nested of [true, false]) {
      await check({ invoiceNumber: " ", invoice_no: "0009", id: 42,
        [date]: date === "created" ? 1767225600 : "2026-01-01T10:00:00Z",
        [seller]: nested ? { name: "Seller" } : "Seller", [buyer]: nested ? { name: "Buyer" } : "Buyer" });
    }
  });

  it.each(["invoice", "data", "payload"])("unwraps %s in JSON strings and objects", async key => {
    const { invoiceNumber, seller, buyer, ...fields } = MCP_TOOLS_CATALOG[0].inputSchema.examples![0].invoice;
    const wrapped = { id: "envelope", [key]: { ...fields, document_number: "0009",
      from: { ...seller, name: "Seller" }, to: { ...buyer, name: "Buyer" } } };
    for (const input of [wrapped, JSON.stringify(wrapped)]) {
      expect((await check(input)).report.valid).toBe(true);
    }
    await check({ ...fields, invoiceNumber: "0009", seller: "Seller", buyer: "Buyer", [key]: { id: "other" } });
  });

  it("does not infer identifiers or names from blank fields, invalid values or a second wrapper", async () => {
    const input = { data: { invoice: { id: 23, from: "Ignored" }, invoiceNo: " ", id: {}, from: { name: " " } } };
    for (const [name, args] of [[validate, { invoice: input }], [map, { input, outputFormat: "ubl" }]] as const) {
      const { error } = await call(name, args);
      expect(error.data.repairHint.missingOrInvalidFields.map((e: { ruleId: string }) => e.ruleId))
        .toEqual(expect.arrayContaining(["BR-02", "BR-06"]));
    }
  });
});

describe("MCP friction hardening & defensive normalization", () => {
  it("maps and validates the advertised map_and_compile_einvoice example cleanly under FACTUR-X", async () => {
    const example = MCP_TOOLS_CATALOG[1].inputSchema.examples[0];
    const { data, stages } = await call(map, example);
    expect(data.validation.valid).toBe(true);
    expect(data.validation.errors).toEqual([]);
    expect(data.validation.profile).toBe("FACTUR-X");
    expect(stages).toEqual(["sample_run"]);
  });

  it("accepts json/document/body wrappers and stringified JSON inside wrappers", async () => {
    const base = MCP_TOOLS_CATALOG[0].inputSchema.examples[0].invoice;
    for (const key of ["json", "document", "body", "payload", "data", "invoice"] as const) {
      const wrappedObj = { [key]: base };
      const wrappedStr = { [key]: JSON.stringify(base) };
      for (const payload of [wrappedObj, wrappedStr]) {
        const val = await call(validate, { invoice: payload });
        expect(val.data.report.valid).toBe(true);
        const mapped = await call(map, { input: payload, profile: "EN16931", outputFormat: "ubl" });
        expect(mapped.data.validation.valid).toBe(true);
      }
    }
  });

  it("handles double-stringified JSON and markdown-fenced JSON in both MCP tools", async () => {
    const base = MCP_TOOLS_CATALOG[0].inputSchema.examples[0].invoice;
    const doubleStringified = JSON.stringify(JSON.stringify(base));
    const fenced = "```json\n" + JSON.stringify(base, null, 2) + "\n```";
    for (const payload of [doubleStringified, fenced]) {
      const val = await call(validate, { invoice: payload });
      expect(val.data.report.valid).toBe(true);
      const mapped = await call(map, { input: payload, profile: "EN16931", outputFormat: "ubl" });
      expect(mapped.data.validation.valid).toBe(true);
    }
  });

  it("normalizes nested party legalName, flat country/VAT, snake_case totals/tax_breakdown, and currency objects", async () => {
    const snakeFull = {
      invNumber: "INV-2026-099",
      issue_date: "2026-03-10",
      due_date: "2026-04-09",
      type_code: "380",
      currency: { code: "eur" },
      seller: { legalName: "Atelier Lumiere SAS", vat_id: "FR40303265045", country_code: "FR" },
      buyer: { company_name: "Demo Client SAS", address: { country_code: "FR" } },
      payment: { means_code: "48" },
      line_items: [{
        line_id: 1, item_name: "Advisory", qty: "2", unit_code: "HUR",
        unit_price: "100", line_net_amount: 200, tax_category: "S", tax_percent: 20,
      }],
      tax_breakdown: [{ tax_category: "S", tax_percent: 20, taxable_amount: 200, tax_amount: 40 }],
      totals: {
        sum_of_line_net_amounts: 200,
        tax_exclusive_amount: 200,
        tax_total_amount: 40,
        tax_inclusive_amount: 240,
        payable_amount: 240,
      },
    };
    const val = await call(validate, { invoice: snakeFull, profile: "FACTUR-X" });
    expect(val.data.report.errors).toEqual([]);
    expect(val.data.report.valid).toBe(true);

    const flatMap = {
      inv_num: "INV-2026-100",
      issue_date: "2026-03-10",
      currency_code: "eur",
      merchant_name: "Atelier Lumiere SAS",
      seller_vat_id: "FR40303265045",
      seller_country: "FR",
      customer_company: "Demo Client SAS",
      buyer_country: "FR",
      due_date: "2026-05-01",
      line_items: [{ item_name: "Advisory", qty: 2, unit_code: "HUR", unit_price: 100, tax_percent: 20 }],
    };
    const mapped = await call(map, { input: flatMap, profile: "FACTUR-X", outputFormat: "cii" });
    expect(mapped.data.validation.errors).toEqual([]);
    expect(mapped.data.validation.valid).toBe(true);
    expect(mapped.data.invoice.invoiceNumber).toBe("INV-2026-100");
    expect(mapped.data.invoice.seller.name).toBe("Atelier Lumiere SAS");
    expect(mapped.data.invoice.buyer.name).toBe("Demo Client SAS");
  });

  it("accepts top-level MCP argument aliases (xml/payload/invoice/rule) and stringified arguments", async () => {
    const base = MCP_TOOLS_CATALOG[0].inputSchema.examples[0].invoice;
    const xml = compileUblXml(base);
    expect((await call(validate, { xml })).data.report.valid).toBe(true);
    expect((await call(validate, { payload: base })).data.report.valid).toBe(true);
    expect((await call(map, { invoice: base, profile: "EN16931", outputFormat: "ubl" })).data.validation.valid).toBe(true);
    expect((await call("explain_schematron_error", { rule: "BR-02" })).data).toMatchObject({ ruleId: "BR-02", btCode: "BT-1" });

    // Stringified params.arguments envelope
    const req = new Request("https://clearinvoice.example/mcp", {
      method: "POST",
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: validate, arguments: JSON.stringify({ invoice: base }) },
      }),
    });
    const res = await handleMcpPostJsonRpc(req, {
      env,
      meterOperation: async () => ({
        authenticated: true, allowed: true, allowAi: false,
        snapshot: {
          workspaceId: "test", plan: "free", periodMonth: "2026-12",
          quotaLimit: 25, quotaUsed: 1, quotaRemaining: 24,
          aiTokenCap: 0, aiTokensUsed: 0, aiTokensRemaining: 0,
          billingProvider: null, externalSubscriptionId: null,
        },
      }),
      recordAiTokens: async () => {},
    });
    const json = await res.json() as any;
    expect(json.result.structuredContent.report.valid).toBe(true);
  });

  it("strips prototype-pollution keys safely without polluting Object.prototype", async () => {
    const malicious = JSON.stringify({
      ...MCP_TOOLS_CATALOG[0].inputSchema.examples[0].invoice,
      __proto__: { polluted: "yes" },
      constructor: { prototype: { polluted: "yes" } },
      prototype: { polluted: "yes" },
    });
    const val = await call(validate, { invoice: malicious });
    expect(val.data.report.valid).toBe(true);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    const mapped = await call(map, { input: malicious, profile: "EN16931", outputFormat: "ubl" });
    expect(mapped.data.validation.valid).toBe(true);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("maps CSV invoice_no / currency_code and plain-text slash invoice IDs while keeping missing IDs invalid", async () => {
    const csv = "invoice_no,invoice_date,due_date,currency_code,seller_name,seller_vat_id,seller_country_code,buyer_name,buyer_country_code,item_name,qty,unit_price,tax_rate\nFA-99,2026-04-01,2026-05-01,EUR,Example SAS,FR40303265045,FR,Demo SAS,FR,Audit,1,100,20";
    const csvRes = await call(map, { input: csv, profile: "FACTUR-X", outputFormat: "cii" });
    expect(csvRes.data.validation.valid).toBe(true);
    expect(csvRes.data.invoice.invoiceNumber).toBe("FA-99");

    const txtRes = await call(map, {
      input: "Invoice ID: FA/2026/001\nDate: 2026-04-01\nSeller: Example SAS\nBuyer: Demo SAS\nTotal: 100 EUR",
      profile: "EN16931",
      outputFormat: "ubl",
    });
    expect(txtRes.data.invoice.invoiceNumber).toBe("FA/2026/001");

    // Must NOT treat stopword "from" in "Invoice from Acme" as an invoice number — BR-02 must still fail
    const missingId = await call(map, {
      input: "Invoice from Acme\nSeller: Acme GmbH\nBuyer: Client AG\nTotal: 100 EUR",
      profile: "EN16931",
      outputFormat: "ubl",
    });
    expect(missingId.meterCalls).toBe(0);
    expect(missingId.error.data.repairHint.missingOrInvalidFields.map((e: { ruleId: string }) => e.ruleId)).toContain("BR-02");
  });

  it("accepts REST /api/v1/map wrapper aliases (invoice/payload/json) while keeping {} 400", async () => {
    const payload = MCP_TOOLS_CATALOG[1].inputSchema.examples[0].input;
    const res = await exports.default.fetch("https://clearinvoice.pistacks.com/api/v1/map", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.77" },
      body: JSON.stringify({ json: JSON.stringify(payload), profile: "FACTUR-X", allowAi: false }),
    });
    expect(res.status).toBe(200);
    const body = await res.json() as any;
    expect(body.validation.valid).toBe(true);
    expect(body.invoice.invoiceNumber).toBe("INV-2026-001");
  });

  it("handles large unclosed markdown fences in linear time without ReDoS", async () => {
    const start = Date.now();
    const unclosed = "```json\n" + " ".repeat(50_000) + "{";
    const { error } = await call(validate, { invoice: unclosed });
    expect(error.code).toBe(-32602);
    expect(Date.now() - start).toBeLessThan(1000);
  });

  it("returns JSON-RPC -32602 for excessively deep JSON nesting instead of throwing 500", async () => {
    let deep: Record<string, unknown> = { leaf: 1 };
    for (let i = 0; i < 70; i++) deep = { nested: deep };
    const { error, meterCalls } = await call(validate, { invoice: deep });
    expect(error).toMatchObject({ code: -32602, message: "Invalid tool arguments." });
    expect(meterCalls).toBe(0);
  });

  it("does not unwrap a snake_case invoice that also contains a document metadata sub-object", async () => {
    const invoiceWithDocMeta = {
      invoice_number: "INV-2026-555",
      issue_date: "2026-05-01",
      due_date: "2026-05-31",
      currency: "EUR",
      seller_name: "Example SAS",
      seller_vat_id: "FR40303265045",
      seller_country: "FR",
      buyer_name: "Demo SAS",
      buyer_country: "FR",
      document: { type: "pdf", version: 2 },
      lines: [{ name: "Audit", quantity: 1, unit_price: 100, tax_rate: 20 }],
    };
    const { data } = await call(map, { input: invoiceWithDocMeta, profile: "FACTUR-X", outputFormat: "cii" });
    expect(data.validation.valid).toBe(true);
    expect(data.invoice.invoiceNumber).toBe("INV-2026-555");
    expect(data.invoice.seller.name).toBe("Example SAS");
  });

  it("does not capture next-line company name when plain-text Invoice: label is blank", async () => {
    const { error } = await call(map, {
      input: "Invoice:\nAcme GmbH\nSeller: Acme GmbH\nBuyer: Client AG\nTotal: 100 EUR",
      profile: "EN16931",
      outputFormat: "ubl",
    });
    expect(error.code).toBe(-32602);
    expect(error.data.repairHint.missingOrInvalidFields.map((e: { ruleId: string }) => e.ruleId)).toContain("BR-02");
  });

  it("normalizes Rechnungsnummer, BT-1, invoiceRef and top-level document/body MCP argument wrappers", async () => {
    const base = MCP_TOOLS_CATALOG[0].inputSchema.examples![0].invoice;
    const { invoiceNumber: _ignored, ...rest } = base;
    for (const alias of ["Rechnungsnummer", "BT-1", "bt1", "invoiceRef", "invoice_ref"]) {
      const candidate = { ...rest, [alias]: "DE-2026-42" };
      const val = await call(validate, { invoice: candidate });
      expect(val.data.report.valid).toBe(true);
      expect(val.data.normalizedKeys).toContain("invoiceNumber");
    }

    for (const wrapper of ["document", "body"] as const) {
      const val = await call(validate, { [wrapper]: base });
      expect(val.data.report.valid).toBe(true);
      const mapped = await call(map, { [wrapper]: base, profile: "EN16931", outputFormat: "ubl" });
      expect(mapped.data.validation.valid).toBe(true);
    }
  });

  it("surfaces live Polar checkout URL and Wise /setup link on GET /mcp, tool results, parse errors, and 402 quota errors", async () => {
    // 1) GET /mcp discovery
    const getRes = await exports.default.fetch("https://clearinvoice.pistacks.com/mcp");
    expect(getRes.status).toBe(200);
    const disc = (await getRes.json()) as any;
    expect(disc.serverCard).toBe("https://clearinvoice.pistacks.com/.well-known/mcp/server-card.json");
    expect(disc.upgrade).toEqual({
      packUrl: "https://clearinvoice.pistacks.com/checkout/pack19",
      starterUrl: "https://clearinvoice.pistacks.com/checkout/starter",
      plan: "$19 One-Time 25-Invoice Compliance Pack",
      proUrl: PRO_URL, checkoutUrl: PACK_URL,
      setupUrl: "https://clearinvoice.pistacks.com/setup",
    });

    // 2) Parse errors carry checkout guidance in the repair hint
    const parseErr = await call(validate, { invoice: "not-json-or-xml" });
    expect(parseErr.error.code).toBe(-32602);
    expect(parseErr.error.data._meta.upgrade).toMatchObject({ checkoutUrl: PACK_URL, wiseUrl: WISE_URL });
    expect(parseErr.error.data.repairHint).toMatchObject({
      checkoutUrl: PACK_URL,
      setupUrl: "https://clearinvoice.pistacks.com/setup",
    });

    // 3) 402 quota-exhausted responses across all 3 tools include Polar checkout URL + /setup URL
    const exhaustedSnapshot = {
      workspaceId: "ws_exhausted", plan: "free" as const, periodMonth: "2026-12",
      quotaLimit: 25, quotaUsed: 25, quotaRemaining: 0,
      aiTokenCap: 0, aiTokensUsed: 0, aiTokensRemaining: 0,
      billingProvider: null, externalSubscriptionId: null,
    };
    const toolCalls: Array<[string, object]> = [
      ["explain_schematron_error", { ruleOrError: "BR-02" }],
      [validate, { invoice: MCP_TOOLS_CATALOG[0].inputSchema.examples![0].invoice }],
      [map, { input: SAMPLE_STRIPE_INVOICE_JSON, outputFormat: "ubl" }],
    ];
    for (const [toolName, toolArgs] of toolCalls) {
      const req = new Request("https://clearinvoice.pistacks.com/mcp", {
        method: "POST",
        body: JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: toolName, arguments: toolArgs } }),
      });
      const res = await handleMcpPostJsonRpc(req, {
        env,
        meterOperation: async () => ({
          authenticated: true, allowed: false, allowAi: false, snapshot: exhaustedSnapshot,
        }),
        recordAiTokens: async () => {},
      });
      expect(res.status).toBe(402);
      const body = (await res.json()) as any;
      expect(body.error.code).toBe(-32002);
      expect(body.error.message).toContain(PRO_URL);
      expect(body.error.message).toContain("https://clearinvoice.pistacks.com/setup");
      expect(body.error.data).toMatchObject({
        httpStatus: 402,
        polarCheckoutUrl: PACK_URL + "?workspace_id=ws_exhausted",
        _meta: { upgrade: { checkoutUrl: PACK_URL + "?workspace_id=ws_exhausted", wiseUrl: WISE_URL } },
        setupUrl: "https://clearinvoice.pistacks.com/setup",
      });
    }

    // 4) When POLAR_CHECKOUT_URL is unset, toolResult still links to the fallback
    const reqNoPolar = new Request("https://clearinvoice.pistacks.com/mcp", {
      method: "POST",
      body: JSON.stringify({
        jsonrpc: "2.0", id: 10, method: "tools/call",
        params: { name: "explain_schematron_error", arguments: { ruleOrError: "BR-02" } },
      }),
    });
    const resNoPolar = await handleMcpPostJsonRpc(reqNoPolar, {
      env: { ...env, POLAR_CHECKOUT_URL: "" } as Env,
      meterOperation: async () => ({
        authenticated: true, allowed: true, allowAi: false,
        snapshot: { ...exhaustedSnapshot, quotaUsed: 1, quotaRemaining: 24 },
      }),
      recordAiTokens: async () => {},
    });
    const noPolarBody = (await resNoPolar.json()) as any;
    expect(noPolarBody.result.structuredContent.proUpgrade).toHaveProperty("checkoutUrl", noPolarBody.result._meta.upgrade.proUrl);
    expect(noPolarBody.result.structuredContent.proUpgrade.setupUrl).toBe("https://clearinvoice.pistacks.com/setup");
    expect(noPolarBody.result.content[0].text).not.toContain("undefined");
    expect(noPolarBody.result.content[0].text).toContain("https://clearinvoice.pistacks.com/setup");
  });

  it("unwraps input wrapper, accepts input alias and direct top-level MCP args, and normalizes BT-1/BT-27 aliases", async () => {
    const base = MCP_TOOLS_CATALOG[0].inputSchema.examples![0].invoice;

    // Single-layer `input` wrapper (both as top-level arg alias on validate and inner wrapper key)
    const inputArgVal = await call(validate, {
      input: { invoice: JSON.stringify(base) },
    });
    expect(inputArgVal.data.report.valid).toBe(true);

    const innerInputMap = await call(map, {
      payload: { input: MCP_TOOLS_CATALOG[1].inputSchema.examples![0].input },
      profile: "FACTUR-X",
      outputFormat: "cii",
    });
    expect(innerInputMap.data.validation.valid).toBe(true);

    // Direct top-level invoice fields on MCP arguments (without outer invoice/input key)
    const directVal = await call(validate, {
      ...base,
      profile: "EN16931",
      isSample: true,
    });
    expect(directVal.data.report.valid).toBe(true);

    const directMap = await call(map, {
      ...MCP_TOOLS_CATALOG[1].inputSchema.examples![0].input,
      profile: "FACTUR-X",
      outputFormat: "cii",
      isSample: true,
    });
    expect(directMap.data.validation.valid).toBe(true);

    // BT-1 / BT-27 / French & German field aliases across validate & map
    const { invoiceNumber: _inv, seller: _sel, buyer: _buy, ...rest } = base;
    const btAliasInvoice = {
      ...rest,
      bt_1: "FR-2026-BT1",
      bt27: "Atelier Lumiere SAS",
      seller_vat_id: "FR40303265045",
      seller_country: "FR",
      bt44: "Client Nord SAS",
      buyer_country: "FR",
    };
    const btVal = await call(validate, { invoice: btAliasInvoice });
    expect(btVal.data.report.valid).toBe(true);
    expect(btVal.data.normalizedKeys).toEqual(expect.arrayContaining(["invoiceNumber", "seller.name", "buyer.name"]));

    const frMap = await call(map, {
      input: {
        numero_facture: "FAC-2026-09",
        issue_date: "2026-05-01",
        due_date: "2026-05-31",
        currency: "EUR",
        vendeur: { displayName: "Atelier Lumiere SAS", vat_id: "FR40303265045", address: { country: "FR" } },
        acheteur: { fullName: "Client Nord SAS", address: { country: "FR" } },
        lines: [{ name: "Consulting", quantity: 1, unit_price: 100, tax_rate: 20 }],
      },
      profile: "FACTUR-X",
      outputFormat: "cii",
    });
    expect(frMap.data.validation.valid).toBe(true);
    expect(frMap.data.invoice.invoiceNumber).toBe("FAC-2026-09");
    expect(frMap.data.invoice.seller.name).toBe("Atelier Lumiere SAS");
    expect(frMap.data.invoice.buyer.name).toBe("Client Nord SAS");
  });

  it("enforces bounded size/node-count guards and prototype-pollution safety across nested MCP wrappers", async () => {
    const base = MCP_TOOLS_CATALOG[0].inputSchema.examples![0].invoice;

    // Prototype pollution inside single wrapper + stringified JSON
    const pollutedStr = JSON.stringify({
      invoice: {
        ...base,
        ["__proto__"]: { polluted: true },
        constructor: { prototype: { polluted: true } },
      },
    });
    const res = await call(validate, { input: pollutedStr });
    expect(res.data.report.valid).toBe(true);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    // Oversized JSON string (> 512 KB) returns parse error safely without throwing 500
    const hugeString = `{"invoiceNumber":"${"A".repeat(520_000)}"}`;
    const hugeRes = await call(validate, { invoice: hugeString });
    expect(hugeRes.error.code).toBe(-32602);
    expect(hugeRes.error.message).toContain("maximum allowed size");

    // Oversized node count (> 10,000 keys) returns JSON-RPC -32602 without metering
    const wide: Record<string, number> = {};
    for (let i = 0; i < 10_050; i++) wide[`k${i}`] = i;
    const wideRes = await call(validate, { invoice: wide });
    expect(wideRes.error).toMatchObject({ code: -32602, message: "Invalid tool arguments." });
    expect(wideRes.meterCalls).toBe(0);
  });

  it("returns a copy-pasteable minimalValidExample and live Polar checkout URL on BR-02/BR-06 validation errors", async () => {
    // 1) validate_en16931_invoice missing BT-1 and BT-27
    const valFail = await call(validate, { invoice: { currencyCode: "EUR" }, profile: "FACTUR-X" });
    expect(valFail.error.code).toBe(-32602);
    expect(valFail.error.data.repairHint.minimalValidExample).toBeDefined();
    expect(valFail.error.data.repairHint).toMatchObject({
      checkoutUrl: PACK_URL,
      setupUrl: "https://clearinvoice.pistacks.com/setup",
    });

    // Re-submitting the returned minimalValidExample passes validation cleanly
    const valRetry = await call(validate, { invoice: valFail.error.data.repairHint.minimalValidExample });
    expect(valRetry.data.report.valid).toBe(true);

    // 2) map_and_compile_einvoice missing BT-1 and BT-27
    const mapFail = await call(map, { input: { currency: "EUR" }, profile: "FACTUR-X", outputFormat: "cii" });
    expect(mapFail.error.code).toBe(-32602);
    expect(mapFail.error.data.repairHint.minimalValidExample).toBeDefined();
    expect(mapFail.error.data.repairHint).toMatchObject({
      checkoutUrl: PACK_URL,
      setupUrl: "https://clearinvoice.pistacks.com/setup",
    });

    // Re-submitting the returned minimalValidExample passes FACTUR-X mapping cleanly
    const mapRetry = await call(map, {
      input: mapFail.error.data.repairHint.minimalValidExample,
      profile: "FACTUR-X",
      outputFormat: "cii",
    });
    expect(mapRetry.data.validation.valid).toBe(true);
  });
});

describe.each([[validate, "invoice"], [map, "input"]])("%s repair guidance", (name, key) => {
  it.each([{}, { [key]: {} }, { [key]: " {} " }])("rejects empty probes %j before metering", async args => {
    const { error, events, meterCalls } = await call(name, args);
    expect(error.code).toBe(-32602);
    expect(error.data.repairHint).toMatchObject({
      checkoutUrl: PACK_URL, setupUrl: "https://clearinvoice.pistacks.com/setup",
      recommendedAction: expect.stringContaining(key + ".seller.name"),
    });
    expect(error.data.repairHint.recommendedAction).toContain(key + ".invoiceNumber");
    expect(meterCalls).toBe(0);
    expect(events).toEqual([]);
  });

  it.each([
    { header: { "BT-1": "REAL" }, seller: { "BT-27": "Real Co" } },
    { header: { invoice_number: "REAL" }, supplier: { party: { name: "Real Co" } } },
    { "invoice.number": "REAL", "vendor.name": "Real Co" },
    { id: "REAL", vendor: { legal_entity: { registration_name: "Real Co" } } },
  ])("reads real identities through nested JSON wrappers %j", async fields => {
    const input = { body: { payload: JSON.stringify({ document: { data: fields } }) } };
    const { data } = await call(name, { [key]: input, outputFormat: "ubl" });
    const rules = (data.report ?? data.validation).errors.map((e: any) => e.ruleId);
    expect(rules).not.toContain("BR-02");
    expect(rules).not.toContain("BR-06");
    if (name === map) expect(data.invoice).toMatchObject({ invoiceNumber: "REAL", seller: { name: "Real Co" } });
  });

  it("does not use Stripe resource IDs, buyer terms or prototype properties for identity", async () => {
    const input = JSON.parse('{"id":"in_private","seller":{"BT-44":"Buyer","__proto__":{"name":"Fake"}},"constructor":{"prototype":{"invoiceNumber":"Fake"}}}');
    const { error } = await call(name, { [key]: input, outputFormat: "ubl" });
    expect(error.data.repairHint.missingOrInvalidFields.map((e: any) => e.ruleId)).toEqual(expect.arrayContaining(["BR-02", "BR-06"]));
    expect(JSON.stringify(error.data.repairHint)).not.toContain("in_private");
    expect({}).not.toHaveProperty("invoiceNumber");
  });
});

it("limits nested decoding and keeps canonical identity ahead of aliases", async () => {
  const identity = { invoiceNumber: "Original", seller: { name: "Original Co" } };
  const { data } = await call(map, { outputFormat: "ubl", input: {
    ...identity, header: { number: "Wrong" }, "seller.name": "Wrong", document: { number: "Wrong" },
  } });
  expect(data.invoice).toMatchObject(identity);
  const deep = await call(validate, { invoice: { body: { body: { body: { body: { body: identity } } } } } });
  expect(deep.error.data.repairHint.missingOrInvalidFields.map((e: any) => e.ruleId)).toContain("BR-02");
});

it("keeps caller identifiers out of hints and telemetry, including parse errors", async () => {
  const invoice = structuredClone(MCP_TOOLS_CATALOG[0].inputSchema.examples[0].invoice);
  invoice.lines[0].id = "private-line-id";
  invoice.lines[0].name = "";
  for (const payload of [invoice, '{"private-line-id":']) {
    const { data, error, events } = await call(validate, { invoice: payload });
    expect(JSON.stringify([(data ?? error.data).repairHint, events])).not.toContain("private-line-id");
  }
});

it("reports a one-cent gross mismatch without overriding supplied totals", async () => {
  const invoice = structuredClone(MCP_TOOLS_CATALOG[0].inputSchema.examples[0].invoice);
  invoice.totals.taxInclusiveAmount += 0.01;
  const { data } = await call(validate, { invoice });
  expect(data.report.valid).toBe(false);
  expect(data.repairHint.recommendedAction).toContain("invoice.totals.taxInclusiveAmount");
  expect(data.repairHint.recommendedAction).toContain("120.00 with current VAT");
});

describe.each([[validate, "invoice"], [map, "input"]])("%s probe filtering", (name, key) => {
  it.each([{ id: "probe" }, { payload: '{"data":{}}' }, { header: { "BT-1": " " } },
    '{"broken":"Invoice: FAKE"', "<broken", "[]"])("rejects %j silently", async input => {
    const { error, meterCalls, events } = await call(name, { [key]: input });
    expect(error.code).toBe(-32602);
    expect(error.data.repairHint.recommendedAction).toContain("BT-1");
    expect(meterCalls).toBe(0);
    expect(events).toEqual([]);
  });

  it("keeps non-identity violations visible and isolates sample friction", async () => {
    const args = { [key]: { invoiceNumber: "REAL" }, outputFormat: "ubl" };
    const real = await call(name, args);
    expect(real.stages).toEqual(["mcp_call"]);
    expect(real.events).toContainEqual(expect.objectContaining({ category: "verifier_fail" }));
    for (const sample of [await call(name, { ...args, isSample: true }),
      await call(name, args, { "X-PiStack-Sample": "1" })]) {
      expect(sample.events).toEqual([expect.objectContaining({ stage: "sample_run" })]);
      expect(sample.meterUnits).toBe(0);
    }
  });
});

it.each([["", {}], ["tools/list", {}], ["explain_schematron_error", {}],
  [validate, { profile: "invalid" }], [map, { outputFormat: "unsupported" }]])(
  "guides discovery and malformed calls for %s", async (name, args) => {
    const { error, meterCalls, events } = await call(name, args);
    expect(error.code).toBe(-32602);
    expect(error.data.repairHint.recommendedAction).toBeTruthy();
    expect(meterCalls).toBe(0);
    expect(events).toEqual([]);
  });

it("keeps AI extraction from replacing or inventing BT-1", async () => {
  const ai = { run: async () => ({ response: '{"invoiceNumber":"INVENTED"}' }) } as unknown as Ai;
  for (const number of ["", "ABC-123"]) {
    const mapped = await mapMessyInputToEn16931("Invoice: " + number + "\nSeller: Test", { ai });
    expect(mapped.usedWorkersAi).toBe(true);
    expect(mapped.invoice.invoiceNumber).toBe(number);
  }
});

it.each([map, validate])("explains source identifiers and unit pricing in %s", async name => {
  const invoice = { payment: { meansCode: "58", account_iban: "DE99370400440532013000" },
    lines: [{ quantity: 1, itemPrice: 1273, price_base_quantity: 1273, lineNetAmount: 1273 }] };
  const { error } = await call(name, name === map ? { input: invoice } : { invoice });
  const hint = error.data.repairHint;
  expect(hint).toMatchObject({ packUrl: PACK_URL, packLabel: "$19 One-Time 25-Invoice Pack", wiseUrl: WISE_URL });
  for (const term of ["invoice_number", "ISO 13616", "Mod-97", "BT-131", "itemPrice", "BT-149"]) {
    expect(hint.recommendedAction).toContain(term);
  }
});
