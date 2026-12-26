import { DODO_URL, PRO_URL, WISE_URL } from "../src/checkout";
import { CLEARINVOICE_ICON_SVG } from "../src/ui/icon";
import samples from "../src/ui/vendor-samples.json";
import { describe, expect, it, vi } from "vitest";
import { env, exports } from "cloudflare:workers";
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { sha256Hex } from "../src/billing/ledger-do";
import worker from "../src/index";
import { extractFacturXFromPdf, validateXmlRoundTrip } from "../src/engine";
import {
  SAMPLE_BROKEN_XRECHNUNG_XML,
  SAMPLE_SHOPIFY_B2B_ORDER_JSON,
  SAMPLE_STRIPE_INVOICE_JSON,
} from "../src/ai";

const PACK_URL = "https://clearinvoice.pistacks.com/checkout/pack19";

async function paymentObject(order: string) {
  return env.BILLING_LEDGER.getByName("clearinvoice-eu:polar:" + await sha256Hex("order:" + order));
}

async function signStandardWebhook(secret: string, id: string, timestamp: string, rawBody: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${id}.${timestamp}.${rawBody}`)
  );
  const bytes = new Uint8Array(mac);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return `v1,${btoa(bin)}`;
}

describe("Cloudflare Worker HTTP Routes, Durable Object Billing Ledger, Webhooks & MCP Server", () => {
  it("30. serves /, /docs, /privacy, /terms, and /support with high-trust B2B HTML", async () => {
    for (const path of ["/", "/docs", "/privacy", "/terms", "/support"]) {
      const res = await exports.default.fetch(`https://clearinvoice.example${path}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toContain("text/html");
      const html = await res.text();
      expect(html).toContain("ClearInvoice EU");
    }
  });

  it.each(["/api/health", "/health"])("31. serves GET %s with standards metadata", async path => {
    const res = await exports.default.fetch("https://clearinvoice.example" + path);
    expect(res.status).toBe(200);
    const data = (await res.json()) as any;
    expect(data.status).toBe("ok");
    expect(data.standards).toContain("Factur-X 1.0.07");
  });

  it("32. provisions a live Sandbox API key in SQLite BillingLedgerDO and persists across DO eviction", async () => {
    const createRes = await exports.default.fetch("https://clearinvoice.example/api/v1/keys", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspaceId: "ws_persist001", label: "Vitest Persistence Key" }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as any;
    expect(created.apiKey).toMatch(/^ci_live_ws_persist001_[0-9a-f]{40}$/);
    expect(created.snapshot.quotaLimit).toBe(3);

    const stub = env.BILLING_LEDGER.getByName("ws_persist001");
    // Inspect underlying SQLite storage directly per Durable Objects testing best practices
    const keyRows = await runInDurableObject(stub, (_instance, state) => {
      return state.storage.sql
        .exec<{ key_id: string; key_hash: string }>("SELECT key_id, key_hash FROM api_keys")
        .toArray();
    });
    expect(keyRows).toHaveLength(1);
    expect(keyRows[0].key_hash).not.toBe(created.apiKey); // stored only as SHA-256 hash

    // Evict DO instance from memory and confirm SQLite state recovers cleanly
    await evictDurableObject(stub);

    const quotaRes = await exports.default.fetch("https://clearinvoice.example/api/v1/quota", {
      headers: { Authorization: `Bearer ${created.apiKey}` },
    });
    expect(quotaRes.status).toBe(200);
    const quotaJson = (await quotaRes.json()) as any;
    expect(quotaJson.quota.workspaceId).toBe("ws_persist001");
    expect(quotaJson.quota.quotaRemaining).toBe(3);
  });

  it("33. rejects malformed or wrong Bearer API keys with 401 Unauthorized", async () => {
    const badFormat = await exports.default.fetch("https://clearinvoice.example/api/v1/quota", {
      headers: { Authorization: "Bearer bad_token_123" },
    });
    expect(badFormat.status).toBe(401);

    const wrongSecret = await exports.default.fetch("https://clearinvoice.example/api/v1/map", {
      method: "POST",
      headers: {
        Authorization: "Bearer ci_live_ws_unknown999_0000000000000000000000000000000000000000",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ input: SAMPLE_STRIPE_INVOICE_JSON }),
    });
    expect(wrongSecret.status).toBe(401);
  });

  it("34. maps Stripe JSON via POST /api/v1/map and compiles binary Factur-X PDF/A-3 via POST /api/v1/compile", async () => {
    const mapRes = await exports.default.fetch("https://clearinvoice.example/api/v1/map", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.10" },
      body: JSON.stringify({ profile: "FACTUR-X", input: SAMPLE_STRIPE_INVOICE_JSON }),
    });
    expect(mapRes.status).toBe(200);
    const mapped = (await mapRes.json()) as any;
    expect(mapped.validation.valid).toBe(true);

    const pdfRes = await exports.default.fetch("https://clearinvoice.example/api/v1/compile", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.10" },
      body: JSON.stringify({ format: "facturx-pdf", invoice: mapped.invoice }),
    });
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get("X-Invoice-Valid")).toBe("true");
    expect(pdfRes.headers.get("Content-Type")).toBe("application/pdf");
    const pdfBytes = new Uint8Array(await pdfRes.arrayBuffer());
    const extracted = await extractFacturXFromPdf(pdfBytes);
    expect(extracted.fileName).toBe("factur-x.xml");
    expect(extracted.conformanceLevel).toBe("EN 16931");
    const uploaded = await exports.default.fetch("https://clearinvoice.example/api/v1/map", {
      method: "POST", headers: { "Content-Type": "application/pdf" }, body: pdfBytes,
    });
    expect(uploaded.status).toBe(200);
    expect(await uploaded.json()).toMatchObject({
      sourceKind: "xml", invoice: { invoiceNumber: mapped.invoice.invoiceNumber }, validation: { valid: true },
    });
  });

  it("35. refuses compilation with HTTP 422 when invoice violates EN 16931 rules and allowInvalidDraft is omitted", async () => {
    const mapRes = await exports.default.fetch("https://clearinvoice.example/api/v1/map", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.11" },
      body: JSON.stringify({ profile: "FACTUR-X", input: SAMPLE_STRIPE_INVOICE_JSON }),
    });
    const mapped = (await mapRes.json()) as any;
    mapped.invoice.totals.taxInclusiveAmount += 0.05; // break BR-CO-15

    const compileRes = await exports.default.fetch("https://clearinvoice.example/api/v1/compile", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.11" },
      body: JSON.stringify({ format: "ubl", invoice: mapped.invoice }),
    });
    expect(compileRes.status).toBe(422);
    const err = (await compileRes.json()) as any;
    expect(err.error).toBe("EN16931_VALIDATION_FAILED");

    const draft = await exports.default.fetch("https://clearinvoice.example/api/v1/compile", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.11" },
      body: JSON.stringify({ format: "ubl", invoice: mapped.invoice, allowInvalidDraft: true }),
    });
    expect(draft.status).toBe(200);
    expect(draft.headers.get("X-Invoice-Valid")).toBe("false");
  });

  it("36. enforces 3-export lifetime quota with HTTP 402 x402 payload, then unlocks via HMAC-verified Polar.sh webhook", async () => {
    const keyRes = await exports.default.fetch("https://clearinvoice.example/api/v1/keys", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspaceId: "ws_quota402aa", label: "Quota Test" }),
    });
    const { apiKey } = (await keyRes.json()) as any;

    const stub = env.BILLING_LEDGER.getByName("ws_quota402aa");
    const post = (route: string, body: object) => exports.default.fetch("https://clearinvoice.example/api/v1/" + route, {
      method: "POST", headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const { invoice } = await (await post("map", { input: SAMPLE_STRIPE_INVOICE_JSON })).json() as any;
    const exportBody = { invoice: { ...invoice, invoiceNumber: "REAL-35" }, format: "ubl", isSample: true };
    for (let i = 0; i < 3; i++) expect((await post("compile", exportBody)).status).toBe(200);
    await runInDurableObject(stub, (_, state) => {
      state.storage.sql.exec("UPDATE workspace_state SET period_month = '2020-01'");
    });
    await evictDurableObject(stub);
    expect((await post("validate", { invoice })).status).toBe(200);
    const preview = await post("compile", { ...exportBody, preview: true });
    expect(preview.status).toBe(200);
    expect(await preview.text()).toMatch(/…$/);
    expect((await post("compile", { invoice, format: "ubl", isSample: true })).status).toBe(200);
    const gated = await post("compile", exportBody);
    expect(gated.status).toBe(402);
    const gatedJson = (await gated.json()) as any;
    expect(gatedJson.code).toBe("FREE_QUOTA_EXHAUSTED");
    expect(gatedJson.x402).toMatchObject({
      x402Version: 1, currency: "USD", plans: [{ priceUsd: 19, includedInvoices: 25 }, { priceUsdMonthly: 19 }, { priceUsdMonthly: 49, includedInvoicesMonthly: 10000 }],
    });
    const query = "?workspace_id=ws_quota402aa";
    expect(gated.headers.get("X-Upgrade-Checkout-Polar")).toBe(PACK_URL + query);
    expect(gatedJson.repairHint).toMatchObject({ checkoutUrl: PACK_URL + query, proUrl: PRO_URL + query });
    expect(gatedJson.x402.plans[2].checkoutUrls).toEqual({
      polar: PRO_URL + query, dodo: DODO_URL + query, wise: WISE_URL,
    });
    expect(gatedJson._meta.upgrade).toMatchObject({ checkoutUrl: PACK_URL + query, wiseUrl: WISE_URL });

    // Test webhook signature rejection first
    const testEnv: Env = {
      ...env,
      POLAR_WEBHOOK_SECRET: "test_polar_secret_key_998877",
      DODO_WEBHOOK_SECRET: "test_dodo_secret_key_112233",
    };
    const ctx = {
      waitUntil: () => {},
      passThroughOnException: () => {},
    } as unknown as ExecutionContext;

    const webhookPayload = JSON.stringify({
      id: "evt_polar_001",
      type: "subscription.active",
      data: {
        id: "sub_polar_99", product_id: "6f6d9d82-5bec-4e2d-b5b3-7bb2595d72ae",
        metadata: { workspace_id: "ws_quota402aa", plan: "enterprise" },
      },
    });

    const badWebhook = await worker.fetch(
      new Request("https://clearinvoice.preps.in/api/webhooks/polar", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "webhook-id": "msg_001",
          "webhook-timestamp": String(Math.floor(Date.now() / 1000)),
          "webhook-signature": "v1,aW52YWxpZHNpZ25hdHVyZQ==",
        },
        body: webhookPayload,
      }),
      testEnv,
      ctx
    );
    expect(badWebhook.status).toBe(401);

    // Valid HMAC-SHA256 Polar webhook upgrades workspace to Pro (10,000 quota)
    const ts = String(Math.floor(Date.now() / 1000));
    const validSig = await signStandardWebhook(
      "test_polar_secret_key_998877",
      "msg_001",
      ts,
      webhookPayload
    );

    const okWebhook = await worker.fetch(
      new Request("https://clearinvoice.preps.in/api/webhooks/polar", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "webhook-id": "msg_001",
          "webhook-timestamp": ts,
          "webhook-signature": validSig,
        },
        body: webhookPayload,
      }),
      testEnv,
      ctx
    );
    expect(okWebhook.status).toBe(200);
    const okJson = (await okWebhook.json()) as any;
    expect(okJson.quota.plan).toBe("pro");
    expect(okJson.quota.quotaLimit).toBe(10000);

    // Duplicate delivery is idempotent
    const dupWebhook = await worker.fetch(
      new Request("https://clearinvoice.pistacks.com/api/webhooks/polar", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "webhook-id": "msg_001",
          "webhook-timestamp": ts,
          "webhook-signature": validSig,
        },
        body: webhookPayload,
      }),
      testEnv,
      ctx
    );
    expect(((await dupWebhook.json()) as any).alreadyProcessed).toBe(true);

    await evictDurableObject(stub);
    const unlocked = await exports.default.fetch("https://clearinvoice.example/api/v1/map", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ input: SAMPLE_SHOPIFY_B2B_ORDER_JSON }),
    });
    expect(unlocked.status).toBe(200);

    const paid = await exports.default.fetch("https://clearinvoice.example/mcp", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0", id: "paid", method: "tools/call",
        params: { name: "map_and_compile_einvoice", arguments: {
          input: SAMPLE_SHOPIFY_B2B_ORDER_JSON, outputFormat: "ubl",
        } },
      }),
    });
    const paidResult = (await paid.json() as any).result;
    expect(paidResult.structuredContent.quota).toMatchObject({
      plan: "pro", quotaUsed: 1, quotaLimit: 10000, workspaceId: "ws_quota402aa",
    });
    expect(paidResult._meta?.upgrade).toBeUndefined();

    const proCall = await exports.default.fetch("https://clearinvoice.example/mcp", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0", id: "pro", method: "tools/call",
        params: { name: "explain_schematron_error", arguments: { ruleOrError: "BR-DE-17" } },
      }),
    });
    const { result } = await proCall.json() as any;
    expect(result.structuredContent.btCode).toBe("BT-10");
    expect(result.structuredContent).not.toHaveProperty("proUpgrade");
    expect(result._meta?.upgrade).toBeUndefined();
    for (const authenticated of [false, true]) {
      const res = await exports.default.fetch("https://clearinvoice.example/api/v1/keys", {
        method: "POST", body: JSON.stringify({ workspaceId: "ws_quota402aa" }),
        headers: authenticated ? { Authorization: `Bearer ${apiKey}` } : {},
      });
      expect(res.status).toBe(authenticated ? 201 : 401);
    }
    expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent);
  });

  it("37. verifies Dodo Payments direct HMAC-SHA256 webhook activation (/api/webhooks/dodo)", async () => {
    const testEnv: Env = {
      ...env,
      DODO_WEBHOOK_SECRET: "dodo_wh_secret_test_456",
    };
    const ctx = {
      waitUntil: () => {},
      passThroughOnException: () => {},
    } as unknown as ExecutionContext;

    const rawBody = JSON.stringify({
      event_id: "evt_dodo_777",
      type: "subscription.active",
      data: {
        subscription_id: "sub_dodo_888",
        metadata: { workspace_id: "ws_dodopay001", plan: "enterprise" },
      },
    });

    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode("dodo_wh_secret_test_456"),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    );
    const deliver = async (payload: string) => {
      const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload)));
      const hexSig = Array.from(mac).map(b => b.toString(16).padStart(2, "0")).join("");
      const res = await worker.fetch(
        new Request("https://clearinvoice.pistacks.com/api/webhooks/dodo", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-dodo-signature": hexSig },
          body: payload,
        }), testEnv, ctx
      );
      expect(res.status).toBe(200);
      return await res.json() as any;
    };
    const stub = env.BILLING_LEDGER.getByName("clearinvoice-eu:dodo:" + await sha256Hex("subscription:sub_dodo_888"));
    const mock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
    try {
      expect(await deliver(rawBody.replace("subscription.active", "payment.failed")))
        .toEqual({ ok: true, ignored: "unrelated_event" });
      expect(await runDurableObjectAlarm(stub)).toBe(false);
      expect((await env.BILLING_LEDGER.getByName("ws_dodopay001").getQuotaSnapshot("ws_dodopay001")).plan).toBe("free");
      const body = await deliver(rawBody);
      expect(body.quota.plan).toBe("enterprise");
      expect(body.quota.quotaLimit).toBe(100000);
      expect(await runDurableObjectAlarm(stub)).toBe(false);
      expect(mock).not.toHaveBeenCalled();
    } finally { mock.mockRestore(); }
  });

  it("38. exposes Streamable HTTP MCP discovery (GET /mcp) and JSON-RPC initialize + tools/list (POST /mcp)", async () => {
    const disc = await exports.default.fetch("https://clearinvoice.example/mcp");
    expect(disc.status).toBe(200);
    const discJson = (await disc.json()) as any;
    expect(discJson.tools).toHaveLength(3);

    const initRes = await exports.default.fetch("https://clearinvoice.example/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    });
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as any;
    expect(initJson.result.serverInfo.name).toBe("clearinvoice-eu-mcp");

    const listRes = await exports.default.fetch("https://clearinvoice.example/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    const listJson = (await listRes.json()) as any;
    for (const rpc of [initJson, listJson]) {
      expect(rpc.result._meta.upgrade).toMatchObject({ checkoutUrl: PACK_URL, wiseUrl: "https://clearinvoice.pistacks.com/billing/wise" });
    }
    expect(listJson.result.tools.map((t: any) => t.name)).toEqual([
      "validate_en16931_invoice",
      "map_and_compile_einvoice",
      "explain_schematron_error",
    ]);

    const validator = listJson.result.tools[0];
    expect(validator.description).toMatch(/invoiceNumber.*issueDate.*XML string/);
    expect(validator.inputSchema.examples[0].invoice).toMatchObject({ invoiceNumber: "INV-1", currencyCode: "EUR" });

    // Every argument is documented and every tool carries MCP annotations (agents rank tools by these).
    for (const tool of listJson.result.tools) {
      expect(tool.annotations?.readOnlyHint).toBe(true);
      expect(tool.annotations?.destructiveHint).toBe(false);
      for (const [arg, schema] of Object.entries(tool.inputSchema.properties)) {
        expect((schema as any).description, `${tool.name}.${arg}`).toBeTruthy();
      }
    }
  });

  it("38b. serves the brand icon referenced by server.json", async () => {
    const res = await exports.default.fetch("https://clearinvoice.example/icon.svg");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/svg+xml");
    expect(await res.text()).toBe(CLEARINVOICE_ICON_SVG);
  });

  it("serves the 400×400 marketplace PNG", async () => {
    const res = await exports.default.fetch("https://clearinvoice.example/icon-400.png");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/png");
    const bytes = await res.arrayBuffer();
    expect([...new Uint8Array(bytes, 0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]);
    expect(new TextDecoder().decode(bytes.slice(12, 16))).toBe("IHDR");
    const view = new DataView(bytes);
    expect(view.getUint32(16)).toBe(400);
    expect(view.getUint32(20)).toBe(400);
  });

  it("39. executes MCP tools/call for map_and_compile_einvoice, validate_en16931_invoice, and explain_schematron_error", async () => {
    // 1) map_and_compile_einvoice
    const compileCall = await exports.default.fetch("https://clearinvoice.example/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.77" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "call-1",
        method: "tools/call",
        params: {
          name: "map_and_compile_einvoice",
          arguments: {
            input: SAMPLE_STRIPE_INVOICE_JSON,
            profile: "EN16931",
            outputFormat: "ubl",
          },
        },
      }),
    });
    expect(compileCall.status).toBe(200);
    const compileRpc = (await compileCall.json()) as any;
    expect(compileRpc.result.isError).toBe(false);
    const ublXml = compileRpc.result.structuredContent.artifacts.ublXml;
    expect(ublXml).toContain("<Invoice ");

    // 2) validate_en16931_invoice on compiled XML
    const valCall = await exports.default.fetch("https://clearinvoice.example/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.77" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "call-2",
        method: "tools/call",
        params: {
          name: "validate_en16931_invoice",
          arguments: {
            invoice: ublXml,
            profile: "EN16931",
          },
        },
      }),
    });
    const valRpc = (await valCall.json()) as any;
    expect(valRpc.result.structuredContent.report.valid).toBe(true);

    // 3) explain_schematron_error
    const expCall = await exports.default.fetch("https://clearinvoice.example/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.77" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "call-3",
        method: "tools/call",
        params: {
          name: "explain_schematron_error",
          arguments: { ruleOrError: "BR-DE-17" },
        },
      }),
    });
    const expRpc = (await expCall.json()) as any;
    expect(expRpc.result.structuredContent.btCode).toBe("BT-10");

    for (const { result } of [compileRpc, valRpc, expRpc]) {
      const { proUpgrade, quota } = result.structuredContent;
      const { upgrade } = result._meta;
      const query = new URL(upgrade.checkoutUrl).search;
      expect(query).toMatch(/^\?workspace_id=ws_/);
      expect(upgrade).toMatchObject({
        checkoutUrl: PACK_URL + query, lifetimeFreeExports: 3,
        packUrl: "https://clearinvoice.pistacks.com/checkout/pack19" + query,
        starterUrl: "https://clearinvoice.pistacks.com/checkout/starter" + query,
        pricing: expect.stringContaining("$19 One-Time 25-Invoice Compliance Pack"),
        recovery: expect.stringContaining("Polar order ID"),
        remainingFreeQuota: quota?.quotaRemaining ?? expect.any(Number),
        wiseInvoiceRequest: { method: "POST", url: "https://clearinvoice.pistacks.com/api/v1/lead" },
      });
      expect(proUpgrade).toEqual({
        plan: "ClearInvoice EU Pro ($49/mo)",
        checkoutUrl: PRO_URL + query,
        setupUrl: "https://clearinvoice.pistacks.com/setup",
        deliverables: [
          "10,000 exports per month",
          "Batch Stripe/Shopify/CSV to XRechnung 3.0 & Factur-X PDF/A-3",
          "Dedicated bearer API key for hosted Streamable HTTP MCP (https://clearinvoice.pistacks.com/mcp)",
        ],
        ...(quota ? { remainingFreeQuota: quota.quotaRemaining } : {}),
      });
      const payload = JSON.parse(result.content[0].text);
      expect(payload.proUpgrade).toContain(proUpgrade.plan);
      expect(payload.proUpgrade).toContain(PRO_URL);
      expect(payload.proUpgrade).toContain("https://clearinvoice.pistacks.com/setup");
      expect(payload.upgrade).toEqual(upgrade.pricing);
      expect({ ...payload, upgrade, proUpgrade }).toEqual(result.structuredContent);
    }
  });

  it("40. embeds ops.pistacks.com/beacon.js + 1-click data-ops-report hook and emits funnel/friction/error telemetry", async () => {
    const htmlRes = await exports.default.fetch("https://clearinvoice.example/");
    const html = await htmlRes.text();
    expect(html).toContain('src="https://ops.pistacks.com/beacon.js" data-app="clearinvoice-eu"');
    expect(html).toContain("data-ops-report");

    const captured: any[] = [];
    const sentryEnvelopes: string[] = [];
    const origFetch = globalThis.fetch;
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (urlStr === "https://ops.pistacks.com/v1/ingest") {
        captured.push(JSON.parse(String(init?.body ?? "{}")));
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (urlStr.includes("o4511750465650688.ingest.de.sentry.io/api/4512593906630736/envelope/")) {
        sentryEnvelopes.push(String(init?.body ?? ""));
        return new Response(JSON.stringify({ id: "00000000000000000000000000000000" }), { status: 200 });
      }
      if (urlStr.endsWith("/v1/evals/real-runs")) return Response.json({ ok: true });
      return origFetch(input as any, init);
    });

    try {
      const pending: Promise<unknown>[] = [];
      const ctx = {
        waitUntil: (p: Promise<unknown>) => {
          pending.push(p);
        },
        passThroughOnException: () => {},
      } as unknown as ExecutionContext;

      // 1) MCP tools/call
      await worker.fetch(
        new Request("https://clearinvoice.pistacks.com/mcp", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-ops-telemetry-test": "1",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: "ops-1",
            method: "tools/call",
            params: { name: "explain_schematron_error", arguments: { ruleOrError: "BR-CO-15" } },
          }),
        }),
        env,
        ctx
      );

      // 2) Verifier failure on /api/v1/validate
      await worker.fetch(
        new Request("https://clearinvoice.pistacks.com/api/v1/validate", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "CF-Connecting-IP": "198.51.100.88",
            "x-ops-telemetry-test": "1",
          },
          body: JSON.stringify({
            profile: "XRECHNUNG",
            xml: SAMPLE_BROKEN_XRECHNUNG_XML,
          }),
        }),
        env,
        ctx
      );

      await Promise.all(pending);

      expect(captured).toContainEqual(
        expect.objectContaining({
          app: "clearinvoice-eu",
          kind: "funnel",
          stage: "mcp_call",
          route: "/mcp",
          context: "explain_schematron_error",
        })
      );
      expect(captured).toContainEqual(
        expect.objectContaining({
          app: "clearinvoice-eu",
          kind: "funnel",
          stage: "real_run",
          route: "/api/v1/validate",
        })
      );
      expect(captured).toContainEqual(
        expect.objectContaining({
          app: "clearinvoice-eu",
          kind: "friction",
          route: "/api/v1/validate",
          category: "verifier_fail",
        })
      );
      expect(sentryEnvelopes.length).toBeGreaterThanOrEqual(1);
      const sentryEventJson = JSON.parse(sentryEnvelopes[0].split("\n")[2]);
      expect(sentryEventJson.level).toBe("warning");
      expect(sentryEventJson.tags.app).toBe("clearinvoice-eu");
      expect(sentryEventJson.tags.rule).toBeTruthy();
    } finally {
      spy.mockRestore();
    }
  });
});

describe("White-label vendor samples", () => {
  it.each([
    ["Harvest", 6960.31], ["Clockify", 4339.93], ["Lightspeed", 7622.33],
    ["Polar", 2998.80], ["Lodgify", 803.80], ["PrestaShop", 151.73],
  ] as const)("maps %s gross and reports missing legal details", async (vendor, gross) => {
    const response = await exports.default.fetch("https://clearinvoice.example/api/v1/map", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ input: samples[vendor], profile: "XRECHNUNG", allowAi: false }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      usedWorkersAi: false,
      sourceKind: vendor.toLowerCase() + (vendor === "PrestaShop" ? "-xml" : "-json"),
      invoice: { totals: { taxInclusiveAmount: gross } },
      humanInputGaps: expect.arrayContaining([expect.objectContaining({ btCode: "BG-6" })]),
    });
  });
});

describe("HEAD routing", () => {
  it.each(["/", "/white-label", "/icon.svg", "/favicon.svg", "/.well-known/mcp.json", "/llms.txt", "/sitemap.xml",
    "/stripe-to-xrechnung", "/de/e-rechnung-generator", "/docs", "/robots.txt"])("mirrors GET %s without a body", async path => {
    const url = "https://clearinvoice.example" + path;
    const get = await exports.default.fetch(url);
    const head = await exports.default.fetch(url, { method: "HEAD" });
    expect(head.status).toBe(200);
    const comparableHeaders = (response: Response) => {
      const headers = Object.fromEntries(response.headers);
      if (path === "/") {
        expect(headers["set-cookie"]).toMatch(/^ci_browser=[a-f0-9]{32}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=31536000; Secure$/);
        headers["set-cookie"] = headers["set-cookie"].replace(/[a-f0-9]{32}/, "<browser>");
      }
      return headers;
    };
    expect(comparableHeaders(head)).toEqual(comparableHeaders(get));
    expect(await head.text()).toBe("");
    expect(await get.text()).not.toBe("");
  });
});

describe("Polar license and shared organization webhooks", () => {
  const product = "6f6d9d82-5bec-4e2d-b5b3-7bb2595d72ae";
  const benefit_id = "5361d343-95ca-4fbe-adb0-b99692c26c51";
  const licenseKey = "CLEU-1234567890123456";
  const ctx = { waitUntil() {} } as unknown as ExecutionContext;
  const activate = () => worker.fetch(new Request("https://app.example/api/v1/billing/activate-license", {
    method: "POST", body: JSON.stringify({ licenseKey }),
  }), env, ctx);

  it("activates a new workspace and authenticates subsequent browser requests", async () => {
    const mock = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      Response.json({ benefit_id, status: "granted", expires_at: null }));
    try {
      const response = await activate();
      expect(response.status).toBe(200);
      const [url, init] = mock.mock.calls[0];
      expect(url).toBe("https://api.polar.sh/v1/customer-portal/license-keys/validate");
      expect(init?.method).toBe("POST");
      expect(JSON.parse(String(init?.body))).toEqual({
        key: licenseKey, benefit_id, organization_id: "2ac2e0b7-0186-4cc8-bf1c-108d1e3171ab",
      });
      const data = await response.json<any>();
      expect(data).toMatchObject({ ok: true, plan: "pro", quota: { quotaLimit: 10000, billingProvider: "polar" } });
      const cookie = response.headers.get("set-cookie")!.split(";")[0];
      expect(cookie).not.toContain(licenseKey);
      const quota = await worker.fetch(new Request("https://app.example/api/v1/quota", { headers: { cookie } }), env, ctx);
      expect(await quota.json()).toEqual({ quota: data.quota });
      const provision = await worker.fetch(new Request("https://app.example/api/v1/keys", {
        method: "POST", headers: { cookie }, body: "{}",
      }), env, ctx);
      expect(await provision.json()).toMatchObject({ workspaceId: data.workspaceId, snapshot: { plan: "pro" } });
    } finally { mock.mockRestore(); }
  });

  it.each([
    [404, {}],
    [200, { status: "revoked", benefit_id }],
    [200, { status: "granted", benefit_id: "other" }],
    [200, { status: "granted", benefit_id, expires_at: "2020-01-01T00:00:00Z" }],
  ] as const)("rejects invalid Polar responses %s %j", async (status, body) => {
    const mock = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json(body, { status }));
    try {
      const response = await activate();
      expect(response.status).toBe(402);
      expect(await response.json()).toMatchObject({ ok: false, error: "INVALID_LICENSE_KEY" });
    } finally { mock.mockRestore(); }
  });

  it.each(["/api/v1/quota", "/mcp"])("activates via the license header on %s", async path => {
    const mock = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ benefit_id, status: "granted" }));
    const workspaceId = path === "/mcp" ? "ws_polarmcp01" : "ws_polarrest1";
    try {
      const response = await worker.fetch(new Request("https://app.example" + path, {
        headers: { "X-Polar-License-Key": licenseKey, "X-Workspace-Id": workspaceId, "Content-Type": "application/json" },
        ...(path === "/mcp" ? { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) } : {}),
      }), env, ctx);
      expect(response.status).toBe(200);
      expect((await env.BILLING_LEDGER.getByName(workspaceId).getQuotaSnapshot(workspaceId)).plan).toBe("pro");
    } finally { mock.mockRestore(); }
  });

  const decoded = "test-secret";
  const secret = "whsec_" + btoa(decoded);
  it.each([
    [decoded, { product_id: product }, true],
    [secret, { product: { id: product } }, true],
    [secret, { items: [{ product_id: "other" }], metadata: { workspace_id: "ws_wrongprod1" } }, false],
    [decoded, {}, false],
  ] as const)("acknowledges signed checkout events with %s and %j", async (signingKey, data, paid) => {
    const id = crypto.randomUUID();
    const body = JSON.stringify({ type: "order.paid", data: { ...data, id, paid: true, total_amount: 1900 } });
    const ts = String(Math.floor(Date.now() / 1000));
    const signature = await signStandardWebhook(signingKey, "msg_checkout", ts, body);
    const mock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
    try {
      const response = await worker.fetch(new Request("https://app.example/api/webhooks/polar", {
        method: "POST", body, headers: {
          "webhook-id": "msg_checkout", "webhook-timestamp": ts, "webhook-signature": signature,
          "x-ops-telemetry-test": "1",
        },
      }), { ...env, POLAR_WEBHOOK_SECRET: secret }, ctx);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual("items" in data
        ? { ok: true, ignored: "other_product" } : paid ? { ok: true, mode: "license_key_activation" } : { ok: true, ignored: "missing_product" });
      expect(await runDurableObjectAlarm(await paymentObject(id))).toBe(paid);
      expect(mock.mock.calls.some(([url, init]) => String(url).includes("ops.pistacks.com") &&
        JSON.parse(String(init?.body)).stage === "checkout_paid")).toBe(paid);
    } finally { mock.mockRestore(); }
  });
});

describe("Implementation sales and funnel integrity", () => {
  const origin = "https://app.example";
  const ctx = { waitUntil() {} } as unknown as ExecutionContext;
  const post = (path: string, data: unknown, headers = {}, bindings = env) => worker.fetch(new Request(origin + path, {
    method: "POST", body: JSON.stringify(data),
    headers: { "x-ops-telemetry-test": "1", "CF-Connecting-IP": "192.0.2.42", ...headers },
  }), bindings, ctx);

  const broken = validateXmlRoundTrip(SAMPLE_BROKEN_XRECHNUNG_XML, "XRECHNUNG");
  it.each([
    ["validate", { xml: SAMPLE_BROKEN_XRECHNUNG_XML }, 200],
    ["validate", { invoice: broken.invoice }, 200],
    ["map", { input: SAMPLE_BROKEN_XRECHNUNG_XML, autoRepairXmlMath: false }, 200],
    ["map", { input: broken.invoice }, 200],
    ["compile", { invoice: broken.invoice }, 422],
    ["validate", { xml: "<unsupported/>" }, 422],
  ] as const)("keeps %s failure reports intact and limits friction to real runs (#%#)", async (endpoint, payload, status) => {
    const mock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
    const route = "/api/v1/" + endpoint;
    const run = async (flags: object, headers = {}) => {
      mock.mockClear();
      const response = await post(route, { profile: "XRECHNUNG", allowAi: false, ...payload, ...flags }, headers);
      expect(response.status).toBe(status);
      const events = mock.mock.calls
        .filter(([url]) => String(url) === "https://ops.pistacks.com/v1/ingest")
        .map(([, init]) => JSON.parse(String(init?.body)));
      const { quota, ...report } = await response.json() as any;
      if (report.validation) delete report.validation.checkedAt;
      return { events, report };
    };
    try {
      const real = await run({ isSample: false });
      if (real.report.error === "XML_PARSE_ERROR") {
        expect(real.report.message).toBeTruthy();
      } else {
        expect(real.report.validation.valid).toBe(false);
        const rules = real.report.validation.errors.map(({ ruleId }: { ruleId: string }) => ruleId);
        expect(rules).toContain("BR-IBAN-MOD97");
        if ("xml" in payload || ("input" in payload && typeof payload.input === "string")) {
          expect(rules).toContain("BR-CO-15");
        }
      }
      expect(real.events).toContainEqual(expect.objectContaining({ kind: "funnel", route, stage: "real_run" }));
      expect(real.events).toContainEqual(expect.objectContaining({
        kind: "friction", route, category: "verifier_fail",
        rule: real.report.validation?.errors[0].ruleId ?? "XML_PARSE_ERROR",
      }));
      if (endpoint === "map") {
        const preview = await run({ isSample: true, initialPreview: true });
        expect(preview.events).toEqual([]);
        expect(preview.report).toEqual(real.report);
      }
      for (const sample of [await run({ isSample: true }), await run({}, { "X-PiStack-Sample": "1" })]) {
        expect(sample.report).toEqual(real.report);
        expect(sample.events).toEqual([expect.objectContaining({ kind: "funnel", route, stage: "sample_run" })]);
      }
    } finally { mock.mockRestore(); }
  });

  it("separates sample and own data across mapping and compilation and preserves internal traffic", async () => {
    const mock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
    try {
      const evalEnv = { ...env, OPS_EVAL_INGEST_TOKEN: crypto.randomUUID() };
      const run = (path: string, data: unknown, headers = {}) => post(path, data, headers, evalEnv);
      const preview = await run("/api/v1/map", { input: SAMPLE_STRIPE_INVOICE_JSON, isSample: true, initialPreview: true });
      expect(preview.status).toBe(200);
      const res = await run("/api/v1/map", { input: SAMPLE_STRIPE_INVOICE_JSON, isSample: true }, { "X-PiStack-Internal": "1" });
      const { invoice } = await res.json() as any;
      expect((await run("/api/v1/compile", { invoice, format: "ubl", isSample: true })).status).toBe(200);
      expect((await run("/api/v1/map", {})).status).toBe(400);
      await run("/api/v1/compile", { invoice: { ...invoice, invoiceNumber: "OWN-42" }, format: "ubl" });
      const runs = mock.mock.calls.filter(([url]) => url === "https://ops.pistacks.com/v1/evals/real-runs");
      expect(runs).toHaveLength(1);
      expect(JSON.parse(String(runs[0][1]?.body))).toMatchObject({
        route: "/api/v1/compile", outputPayload: { ublXml: expect.stringContaining("OWN-42") },
      });
      const ops = mock.mock.calls.filter(([url]) => url === "https://ops.pistacks.com/v1/ingest");
      expect(ops.map(([, init]) => JSON.parse(String(init?.body)).stage)).toEqual([
        "sample_run", "sample_run", "real_run", "own_data_success",
      ]);
      expect(new Headers(ops[0][1]?.headers).get("X-PiStack-Internal")).toBe("1");
      expect(new Headers(ops[1][1]?.headers).has("X-PiStack-Internal")).toBe(false);
    } finally { mock.mockRestore(); }
  });

  it("sends only allowlisted MCP attribution to Ops for discovery and every tool", async () => {
    const mock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
    try {
      const send = (method: string, params: object) => post("/mcp", { jsonrpc: "2.0", id: 1, method, params });
      const clientInfo = { name: " Codex-MCP-Client ", version: "private@example.org" };
      const tools = [
        { name: "validate_en16931_invoice", arguments: { invoice: broken.invoice } },
        { name: "map_and_compile_einvoice", arguments: { input: SAMPLE_STRIPE_INVOICE_JSON, outputFormat: "ubl" } },
        { name: "explain_schematron_error", arguments: { ruleOrError: "BR-02" } },
      ];
      const methods = ["initialize", "tools/list", "resources/list", "prompts/list", "ping"];
      for (const method of methods) await send(method, { clientInfo });
      for (const tool of tools) await send("tools/call", { ...tool, _meta: { clientInfo } });

      const untrusted = ["cursor private@example.org", "192.0.2.1", ["codex"], null, undefined];
      for (const name of untrusted) await send("tools/call", { ...tools[2], clientInfo: { name } });

      const calls = mock.mock.calls
        .filter(([url]) => url === "https://ops.pistacks.com/v1/ingest")
        .map(([, init]) => JSON.parse(String(init?.body)))
        .filter(event => event.stage === "mcp_call");
      const expected = (toolName: string, name: string) => ({
        app: "clearinvoice-eu", kind: "funnel", stage: "mcp_call", route: "/mcp",
        context: toolName, toolName, clientInfo: { name },
      });
      expect(calls).toEqual([
        ...[...methods, ...tools.map(tool => tool.name)].map(name => expected(name, "codex-mcp-client")),
        ...untrusted.map(() => expected(tools[2].name, "unknown")),
      ]);
    } finally { mock.mockRestore(); }
  });

  it("does not count invalid or unauthorized MCP calls", async () => {
    const mock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
    try {
      const rpc = { jsonrpc: "2.0", id: 1, method: "tools/call" };
      await post("/mcp", { ...rpc, params: { name: "unknown" } });
      await post("/mcp", { ...rpc, params: { name: "validate_en16931_invoice" } });
      await post("/mcp", { ...rpc, params: { name: "explain_schematron_error", arguments: { ruleOrError: "BR-CO-15" } } },
        { Authorization: "Bearer invalid" });
      expect(mock.mock.calls.some(([, init]) => String(init?.body).includes("mcp_call"))).toBe(false);
    } finally { mock.mockRestore(); }
  });

  it("deduplicates both Polar delivery orders, setup purchases and retries", async () => {
    const mock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
    const secret = "test-webhook";
    const send = async (type: string, data: object) => {
      const body = JSON.stringify({ type, data: { ...data, paid: true, total_amount: 1900 } });
      const ts = String(Math.floor(Date.now() / 1000));
      const id = crypto.randomUUID();
      const signature = await signStandardWebhook(secret, id, ts, body);
      const res = await worker.fetch(new Request(origin + "/api/webhooks/polar", {
        method: "POST", body, headers: {
          "webhook-id": id, "webhook-timestamp": ts, "webhook-signature": signature, "x-ops-telemetry-test": "1", "User-Agent": "PolarBot",
        },
      }), { ...env, POLAR_WEBHOOK_SECRET: secret }, ctx);
      expect(res.status).toBe(200);
    };
    try {
      const product_id = "6f6d9d82-5bec-4e2d-b5b3-7bb2595d72ae";
      for (const first of [true, false]) {
        const subscription_id = crypto.randomUUID();
        const order = { product_id, id: crypto.randomUUID(), subscription_id };
        if (first) await send("order.paid", order);
        await send("subscription.active", { product_id, id: subscription_id });
        await send("order.paid", order);
        expect(await runDurableObjectAlarm(await paymentObject(order.id))).toBe(true);
        const renewal = { ...order, id: crypto.randomUUID() };
        await send("order.paid", renewal);
        expect(await runDurableObjectAlarm(await paymentObject(renewal.id))).toBe(true);
      }
      for (const id of ["ecfda4d3-c93e-4d38-918a-1044c274e287", "df83faad-e8aa-4746-b062-330d0608d396", "377bf258-ca4b-4c70-bfe3-d92dfffb1d7f"]) {
        const order = { id: crypto.randomUUID(), product_id: id, metadata: { workspace_id: "ws_setup12345" } };
        await Promise.all([send("order.paid", order), send("order.paid", order)]);
        expect(await runDurableObjectAlarm(await paymentObject(order.id))).toBe(true);
      }
      const paid = mock.mock.calls.filter(([, init]) => String(init?.body).includes("checkout_paid"));
      expect(paid).toHaveLength(7);
      expect(new Set(paid.map(([, init]) => new Headers(init?.headers).get("Idempotency-Key"))).size).toBe(7);
      for (const [, init] of paid) {
        expect(JSON.parse(String(init?.body)).isBot).toBe(false);
        expect(new Headers(init?.headers).get("User-Agent")).toBe("ClearInvoice-Payments/1.0");
      }
    } finally { mock.mockRestore(); }
  });

  it("explains the French rollout and PA boundary alongside German guidance and validation claims", async () => {
    const html = await (await exports.default.fetch(origin + "/setup")).text();
    expect(html).toContain("German domestic B2B transactions");
    expect(html).toContain('href="https://www.bundesfinanzministerium.de/Content/DE/FAQ/e-rechnung.html">Read the BMF guidance');
    expect(html).toContain("XRechnung 3.0 UBL and CII validated with KoSIT 1.6.3");
    expect(html).toContain("Factur-X PDF/A-3b validated with veraPDF");
    expect(html).toContain("French domestic B2B transactions (Factur-X / EN 16931)");
    expect(html).toContain("all VAT-registered businesses established in France must be able to receive electronic invoices from September 1, 2026");
    expect(html).toContain("(GE/ETI) must issue electronic invoices from September 1, 2026");
    expect(html).toContain("(PME/TPE) from September 1, 2027");
    expect(html).toContain("PA, formerly PDP");
    expect(html).toContain("Factur-X (EN 16931) hybrid PDF/A-3 invoices and their embedded XML payloads");
    expect(html).toMatch(/PiStack [^.]*is not a registered <em>plateforme agréée<\/em>/);
    expect(html).toContain('href="https://www.impots.gouv.fr/je-passe-la-facturation-electronique">Read the DGFiP guidance');
  });

  it("guards the single package tracker against the beacon’s delegated click handler", async () => {
    const html = await (await exports.default.fetch(origin + "/setup")).text();
    const samples = html.match(/<a [^>]*href="\/samples"[^>]*>/g) ?? [];
    expect(samples).toHaveLength(2);
    for (const link of samples) {
      expect(link).toContain('data-ops-stage="proof_click"');
      expect(link).toContain('data-ops-context="setup:sample_pack"');
      expect(link).not.toMatch(/data-ops-upgrade|lead_intent|upgrade_click/);
    }
    expect(html).not.toContain("data-plan");
    expect(html.match(/addEventListener\("click"/g)).toHaveLength(1);
    expect(html.match(/\.track\?\.\(/g)).toHaveLength(1);
    expect(html).toContain("event.stopPropagation()");
    expect(html).toContain("window.PiStackOps?.track?.(link.dataset.opsStage, link.dataset.opsContext)");
    expect(html).toContain("form.elements.packageInterest.value = link.dataset.selectPackage");
  });

  it.each([
    ["source=workbench_pass", "0 EN 16931 errors"],
    ["source=workbench&errors=BR-02", "EN 16931 errors: BR-02"],
  ])("prefills EN16931 for %s", async (query, context) => {
    const html = await (await exports.default.fetch(origin + "/setup?" + query + "&profile=EN16931#intake")).text();
    expect(html).toContain('name="targetFormats" value="EN16931"');
    expect(html).toContain(`>Workbench • ${context}</textarea>`);
  });

  it("prefills intake with only supported profiles and up to five safe rule IDs", async () => {
    const get = async (query: string) => (await exports.default.fetch(origin + "/setup?" + query)).text();
    const html = await get("source=workbench&profile=XRECHNUNG&errors=BR-06,BR-CO-15");
    expect(html).toContain('name="targetFormats" value="XRECHNUNG"');
    expect(html).toContain(">Workbench • EN 16931 errors: BR-06, BR-CO-15</textarea>");
    const attack = encodeURIComponent('</textarea><script>alert("unsafe")</script>');
    const dirty = await get("profile=" + attack + "&source=" + attack + "&errors=BR-06," + attack +
      ",abc,A,1234567890123456789012345,BR-05,BR-02,BR-06,BR-CO-15,BR-07,BR-08");
    expect(dirty).not.toContain("unsafe");
    expect(dirty).toContain('name="targetFormats" value=""');
    expect(dirty).toContain("errors: BR-06, BR-05, BR-02, BR-CO-15, BR-07</textarea>");
    expect(await get("source=workbench_pass&profile=FACTUR-X")).toContain(">Workbench • 0 EN 16931 errors</textarea>");
  });

  it.each(["localhost", "127.0.0.1", "[::1]"])("keeps preview tracking local on %s and uses the browser origin for MCP setup", async host => {
    const html = await (await exports.default.fetch(`http://${host}:8792/`)).text();
    expect(html).not.toContain('src="https://ops.pistacks.com/beacon.js"');
    expect(html).toContain("const localPreview = true;");
    expect(html).toContain("if (localPreview) return;");
    expect(html).toContain("const ORIGIN = location.origin;");
  });

  it("keeps the production beacon and workbench fallback active", async () => {
    for (const path of ["/", "/setup", "/white-label"]) {
      const html = await (await exports.default.fetch("https://clearinvoice.pistacks.com" + path)).text();
      expect(html.match(/src="https:\/\/ops\.pistacks\.com\/beacon\.js"/g)).toHaveLength(1);
      if (path === "/") {
        expect(html).toContain("const localPreview = false;");
        expect(html).toContain("navigator.sendBeacon?.(endpoint, body)");
      }
    }
  });

  it("reserves invalid drafts for XML preview and unlocks downloads only for validated invoices", async () => {
    const html = await (await exports.default.fetch(origin + "/")).text();
    expect(html.match(/<button [^>]*id="dl-[^"]+"[^>]* disabled>/g)).toHaveLength(3);
    expect(html).toContain('const readyForExport = rep.valid === true && rep.status !== "REVIEW_REQUIRED"');
    expect(html).toContain("setDownloadsEnabled(readyForExport, rep.profile)");
    expect(html).toMatch(/function invalidateResult\([^)]*\) \{[^}]*setDownloadsEnabled\(false\)/);
    for (const handler of ["markEdited", "markSourceChanged"]) {
      expect(html).toMatch(new RegExp("function " + handler + "[^}]*invalidateResult"));
    }
    expect(html).toContain("allowInvalidDraft: !download");
    expect(html).toContain('const valid = res.headers.get("X-Invoice-Valid") === "true"');
    expect(html).toMatch(/if \(download && !valid\) \{[^}]*return;/);
  });

  it("gates contextual setup and API links on own-data results", async () => {
    const html = await (await exports.default.fetch(origin + "/")).text();
    expect(html).toMatch(/<a [^>]*href="\/setup"[^>]*>Setup packages<\/a>/);
    for (const id of ["error-setup", "pass-setup"]) {
      expect(html).toContain(`<a id="${id}" href="/setup"`);
    }
    for (const context of ["error_to_setup", "pass_to_setup"]) {
      expect(html).toContain(`data-ops-stage="lead_intent" data-ops-context="workbench_own_data_${context}"`);
    }
    expect(html).toContain('href="/setup" data-ops-stage="lead_intent" data-ops-context="workbench_sample_to_setup"');
    expect(html).toContain('if (currentIsSample) {\n        document.getElementById("sample-offer").hidden = false;');
    const upgrades = html.match(/<a [^>]*data-checkout="pro"[^>]*>/g) ?? [];
    expect(upgrades).toHaveLength(2);
    expect(html.match(/data-checkout="pack19"/g)).toHaveLength(3);
    for (const link of upgrades) expect(link).toContain(`href="${PRO_URL}"`);
    expect(html).toContain(`document.querySelectorAll('[data-ops-stage="lead_intent"]')`);
    expect(html).toContain("if (count > 0)");
    expect(html).toContain("else if (rep.valid === true)");
    expect(html).toContain('"/setup?source=workbench&profile=" + profile + "&errors=" + rules.map(encodeURIComponent).join(",")');
    expect(html).toContain('"/setup?source=workbench_pass&profile=" + profile');
    const offer = html.slice(html.indexOf('id="setup-offer"'), html.indexOf('id="handoff"'));
    for (const id of ["sample-offer", "error-offer", "pass-offer"]) expect(offer).toContain('id="' + id + '"');
    for (const price of ["$329", "$649", "$1,089"]) expect(offer).toContain(price);
    expect(offer).toContain("B2B invoice");
  });

  it("stacks full-width line items without clipping and keeps all inspector tabs visible", async () => {
    const html = await (await exports.default.fetch(origin + "/")).text();
    const stacked = html.slice(html.indexOf("@container ("), html.indexOf(".totals-box {"));
    expect(stacked).toMatch(/table\.data-table caption\s*\{[^}]*display: block;[^}]*inline-size: 100%;[^}]*width: 100%;/);
    expect(stacked).toMatch(/\.table-wrapper\s*\{[^}]*overflow-y: visible;[^}]*max-block-size: none;/);
    expect(html).toMatch(/\.tablist\s*\{[^}]*flex-wrap: wrap;/);
    expect(html).toMatch(/\[role="tab"\]\s*\{[^}]*min-block-size: 48px;/);
    const tabs = [...html.matchAll(/<button [^>]*role="tab"[^>]*>(.*?)<\/button>/g)];
    expect(tabs.map(tab => tab[1])).toEqual(["Fields &amp; Lines", "Verifier &amp; Gaps", "XML Preview"]);
  });

  it("puts primary upload and three sample choices above the editable payload", async () => {
    const html = await (await exports.default.fetch(origin + "/")).text();
    const upload = html.indexOf('id="file-upload-input"');
    const grid = html.indexOf('class="sample-grid"');
    const payload = html.indexOf('id="raw-payload-input"');
    expect(upload).toBeGreaterThan(0);
    expect(html.slice(upload, grid)).toContain("Drop your invoice here");
    expect(html.slice(upload, grid)).toContain(".pdf,.json,.xml");
    expect(html.slice(grid, payload)).toContain('<details id="advanced">');
    expect(html).toContain("Try a sample invoice");
    expect(html).toContain('<details id="manual">');
    expect(html).toContain('href="/billing/wise"');
    expect(html).not.toContain('escapeClient(err.fieldPath)');
    expect(grid).toBeGreaterThan(upload);
    expect(payload).toBeGreaterThan(grid);
    for (const sample of ["stripe", "shopify", "broken-xml"]) {
      expect(html.slice(grid, payload)).toContain(`id="sample-${sample}-btn"`);
    }
  });

  it.each([
    ["freshbooks", "FreshBooks"], ["exact-online", "Exact Online"],
    ["woocommerce", "WooCommerce"], ["lightspeed", "Lightspeed"],
  ])("prefills the billing system for %s", async (slug, name) => {
    const html = await (await exports.default.fetch(origin + "/setup?vendor=" + slug)).text();
    expect(html).toContain(`name="billingSystem" value="${name}"`);
    expect(html).not.toMatch(/polar/i);
  });

  it.each(["unknown-export", "person@example.org", '"><script>alert(99)</script>', "__proto__"])(
    "ignores unrecognized billing system %s", async value => {
      const html = await (await exports.default.fetch(origin + "/setup?vendor=" + encodeURIComponent(value))).text();
      expect(html).toContain('name="billingSystem" value=""');
      expect(html).not.toContain(value);
    });

  it("serves HEAD and routes each package to invoice intake", async () => {
    const get = (path: string, method = "GET") => exports.default.fetch(origin + path, { method });
    const head = await get("/setup", "HEAD");
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
    const page = await get("/setup");
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).not.toMatch(/polar|data-ops-upgrade|upgrade_click/i);
    expect(html).toContain('PO or reference number (optional)<input name="checkoutId"');
    expect(html).toContain("fixed-price B2B invoice (ACH / SEPA / wire)");
    const links = html.match(/<a [^>]*data-select-package="[^"]+"[^>]*>/g);
    expect(links).toHaveLength(3);
    for (const plan of ["starter", "multi-format", "automated"]) {
      const link = links?.find(tag => tag.includes(`data-select-package="${plan}"`));
      expect(link).toContain('href="#intake"');
      expect(link).toContain(`data-ops-stage="lead_intent" data-ops-context="setup:${plan}"`);
      const selected = await (await get("/setup?package=" + plan)).text();
      expect(selected).toContain(`value="${plan}" selected`);
      expect(selected).not.toMatch(/polar/i);
    }
    for (const path of ["/", "/white-label", "/llms.txt", "/sitemap.xml"]) {
      expect(await (await get(path)).text()).toContain("/setup");
    }
  });

  it("offers the free white-label pilot without adding a paid card or checkout", async () => {
    const option = 'value="white-label-pilot"';
    const label = "White-Label 50-Invoice Pilot (Free)";
    const page = await (await exports.default.fetch(origin + "/setup")).text();
    expect(page).toContain(`<option ${option}>${label}</option>`);
    const pilot = await (await exports.default.fetch(origin + "/setup?package=white-label-pilot")).text();
    expect(pilot).toContain(`<option ${option} selected>${label}</option>`);
    expect(pilot.match(/data-select-package="/g)).toHaveLength(3);
    expect(pilot).not.toContain("polar.sh");
  });

  it("leaves intake attribution to the server on form submission", async () => {
    for (const path of ["/setup", "/setup?package=starter"]) {
      const html = await (await exports.default.fetch(origin + path)).text();
      const form = html.match(/<form[^>]*>[\s\S]*?<\/form>/)?.[0];
      expect(form).toContain("<button");
      expect(form).not.toContain("data-ops-");
    }
  });

  const intakePath = "/api/v1/setup-intake";
  const inquiry = { company: "Private Company", email: "private@example.org", billingSystem: "CSV",
    targetFormats: "UBL", packageInterest: "starter", sample: "id,total\n1,50" };

  it.each([{}, { checkoutId: "  " }, { packageInterest: "white-label-pilot" }])("reports one private inquiry event after saving %j", async fields => {
    const mock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
    try {
      const response = await post(intakePath, { ...inquiry, ...fields }, {
        Referer: origin + "/setup?email=" + inquiry.email,
      }, { ...env, INTAKE_EMAIL: { send: vi.fn().mockResolvedValue({}) } as unknown as SendEmail });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ ok: true, referenceId: expect.any(String) });
      expect(mock).toHaveBeenCalledTimes(1);
      const [url, init] = mock.mock.calls[0];
      expect(url).toBe("https://ops.pistacks.com/v1/ingest");
      expect(new Headers(init?.headers).has("X-PiStack-Internal")).toBe(false);
      expect(new Headers(init?.headers).has("Referer")).toBe(false);
      expect(JSON.parse(String(init?.body))).toEqual({
        app: "clearinvoice-eu", kind: "funnel", stage: "lead_intent",
        route: intakePath, context: "setup:intake_inquiry",
      });
    } finally { mock.mockRestore(); }
  });

  it("reports no lead or private storage details on a failed intake save", async () => {
    const mock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
    const ledger = {
      allowIntake: async () => true,
      saveIntake: vi.fn().mockRejectedValue(new Error(inquiry.company)),
    };
    try {
      const response = await worker.fetch(new Request(origin + intakePath, {
        method: "POST", body: JSON.stringify(inquiry), headers: { "x-ops-telemetry-test": "1" },
      }), { ...env, BILLING_LEDGER: { getByName: () => ledger } as unknown as Env["BILLING_LEDGER"] }, ctx);
      expect(response.status).toBe(500);
      expect(ledger.saveIntake).toHaveBeenCalledOnce();
      for (const [, init] of mock.mock.calls) {
        expect(String(init?.body)).not.toContain("lead_intent");
        expect(String(init?.body)).not.toContain(inquiry.company);
      }
    } finally { mock.mockRestore(); }
  });

  it("validates, persists and rate limits intake without counting rejected submissions or those with a reference", async () => {
    const submit = (data: object) => post(intakePath, data, { "CF-Connecting-IP": "192.0.2.47" });
    const data = { ...inquiry, checkoutId: "demo" };
    const mock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
    try {
      for (const invalid of [{ email: "invalid" }, { sample: "x".repeat(4001) }, { packageInterest: "other" }, { company: " " }]) {
        expect((await submit({ ...inquiry, ...invalid })).status).toBe(400);
      }
      const response = await submit(data);
      expect(response.status).toBe(200);
      const { ok, referenceId } = await response.json() as any;
      expect(ok).toBe(true);
      const stub = env.BILLING_LEDGER.getByName("setup-intake");
      await evictDurableObject(stub);
      const stored = await runInDurableObject(stub, (_, state) =>
        state.storage.sql.exec("SELECT details FROM setup_inquiries WHERE reference_id = ?", referenceId).one().details);
      expect(JSON.parse(String(stored))).toEqual(data);
      expect((await submit(inquiry)).status).toBe(429);
      expect(mock).not.toHaveBeenCalled();
    } finally { mock.mockRestore(); }
  });
});

it.each(["/api/v1/map", "/mcp"])("includes source field remediation in %s errors", async path => {
  const input = { invoiceNumber: "", currencyCode: "", seller: { name: "" } };
  const body = path === "/mcp" ? {
    jsonrpc: "2.0", id: 15, method: "tools/call",
    params: { name: "map_and_compile_einvoice", arguments: { input, outputFormat: "ubl" } },
  } : { input, allowAi: false };
  // Keep the MCP repair turn local even when the workspace allows Workers AI.
  const localEnv = { ...env, AI: { run: async () => ({ response: "" }) } as unknown as Ai };
  const response = await worker.fetch(new Request("https://clearinvoice.example" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.153" },
    body: JSON.stringify(body),
  }), localEnv, { waitUntil() {} } as unknown as ExecutionContext);
  expect(response.status).toBe(200);
  const data = await response.json() as any;
  if (path === "/mcp") {
    expect(data.error.code).toBe(-32602);
    expect(data.error.data.repairHint.recommendedAction).toContain("BT-1");
    return;
  }
  const { errors } = data.validation;
  for (const [ruleId, term] of [["BR-02", "invoiceNumber (BT-1)"], ["BR-05", "currencyCode (BT-5)"], ["BR-06", "seller.name (BT-27)"]]) {
    expect(errors).toContainEqual(expect.objectContaining({
      ruleId, remediation: expect.stringContaining(term), fixSuggestion: expect.any(String),
    }));
  }
});

it("resolves only supplied aliases on the validation API", async () => {
  const res = await exports.default.fetch("https://clearinvoice.pistacks.com/api/v1/validate", {
    method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.123" },
    body: JSON.stringify({ invoice: { invoice_id: 123, seller: { vatId: "DE123456789" },
      seller_name: "Acme", buyer: "Kunde", currency_code: "eur", line_items: [{ unit_price: 0 }] } }),
  });
  expect(res.status).toBe(200);
  const { invoice } = await res.json() as any;
  expect(invoice).toMatchObject({ invoiceNumber: "123", currencyCode: "EUR",
    seller: { name: "Acme", vatId: "DE123456789" }, buyer: { name: "Kunde" } });
  expect(invoice.issueDate).toBeUndefined();
  expect(invoice.lines).toEqual([{ unit_price: 0, unitPrice: 0 }]);
});

it("renders the client handoff in the workbench results", async () => {
  const html = await (await exports.default.fetch("https://clearinvoice.pistacks.com/")).text();
  expect(html).toMatch(/<button [^>]*id="copy-handoff"[^>]*data-ops-stage="proof_click"[^>]*>Copy client handoff summary<\/button>/);
  expect(html).toContain("Get setup help at https://clearinvoice.pistacks.com/setup");
  expect(html).toContain('id="action-error-banner"');
  expect(html).not.toMatch(/\balert\(/);
});

it("does not consume quota or return 402 for verified built-in samples, while still gating spoofed isSample payloads", async () => {
  const keyRes = await exports.default.fetch("https://clearinvoice.pistacks.com/api/v1/keys", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ workspaceId: "ws_sample001a", label: "Sample Quota Regression" }),
  });
  expect(keyRes.status).toBe(201);
  const { apiKey } = (await keyRes.json()) as any;

  // Built-in Stripe sample with isSample:true must consume 0 quota
  const sampleRes1 = await exports.default.fetch("https://clearinvoice.pistacks.com/api/v1/map", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      isSample: true,
      initialPreview: true,
      input: JSON.stringify(SAMPLE_STRIPE_INVOICE_JSON, null, 2),
      profile: "FACTUR-X",
    }),
  });
  expect(sampleRes1.status).toBe(200);
  const sampleData1 = (await sampleRes1.json()) as any;
  expect(sampleData1.quota.quotaRemaining).toBe(3);
  expect(sampleData1.usedWorkersAi).toBe(false);

  // Exhaust all 3 own-data exports on the workspace
  const stub = env.BILLING_LEDGER.getByName("ws_sample001a");
  await runInDurableObject(stub, (_instance, state) => {
    state.storage.kv.put("freeExports", 3);
  });

  // Built-in sample preview must STILL succeed (200 OK) with 0 remaining quota
  const sampleAfterExhaust = await exports.default.fetch("https://clearinvoice.pistacks.com/api/v1/map", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      isSample: true,
      initialPreview: true,
      input: JSON.stringify(SAMPLE_STRIPE_INVOICE_JSON, null, 2),
      profile: "FACTUR-X",
    }),
  });
  expect(sampleAfterExhaust.status).toBe(200);

  // Mapping remains free even after exhaustion.
  const spoofed = await exports.default.fetch("https://clearinvoice.pistacks.com/api/v1/map", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      isSample: true,
      input: JSON.stringify({ ...SAMPLE_STRIPE_INVOICE_JSON, number: "REAL-CUSTOMER-999" }),
      profile: "FACTUR-X",
    }),
  });
  expect(spoofed.status).toBe(200);
});

describe("Polar webhook boundaries", () => {
  const secret = "fixture-only";
  const ctx = { waitUntil() {} } as unknown as ExecutionContext;
  const send = (init: RequestInit) => worker.fetch(
    new Request("https://clearinvoice.example/api/webhooks/polar", init),
    { ...env, POLAR_WEBHOOK_SECRET: secret }, ctx);
  it("requires POST and bounds the signed body before verification", async () => {
    const wrong = await send({ method: "GET" });
    expect(wrong.status).toBe(405);
    expect((await send({ method: "HEAD" })).status).toBe(405);
    expect((await send({ method: "POST", body: "x".repeat(256 * 1024) })).status).toBe(401);
    expect(wrong.headers.get("Allow")).toBe("POST");
    expect((await send({ method: "POST", body: "{}" })).status).toBe(401);
    const bytes = new Uint8Array(256 * 1024 + 1);
    const stream = new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close(); } });
    expect((await send({ method: "POST", body: stream })).status).toBe(413);
  });

  const product_id = "6f6d9d82-5bec-4e2d-b5b3-7bb2595d72ae";
  const signed = async (data: object, type = "order.paid", options: {
    internal?: boolean; environment?: string; skipOverride?: boolean;
  } = {}) => {
    const body = JSON.stringify({ type, data, environment: options.environment });
    const id = crypto.randomUUID();
    const ts = String(Math.floor(Date.now() / 1000));
    const signature = await signStandardWebhook(secret, id, ts, body);
    return send({ method: "POST", body, headers: {
      "webhook-id": id, "webhook-timestamp": ts, "webhook-signature": "v1,AAAA v2,AAAA " + signature,
      "user-agent": "PolarBot",
      ...(options.skipOverride ? {} : { "x-ops-telemetry-test": "1" }),
      ...(options.internal ? { "X-PiStack-Internal": "1" } : {}),
    } });
  };

  it("authenticates the original UTF-8 BOM before parsing JSON", async () => {
    const ts = String(Math.floor(Date.now() / 1000));
    const body = "\uFEFF{}";
    for (const signedBody of ["{}", body]) {
      const response = await send({ method: "POST", body, headers: {
        "webhook-id": "bom", "webhook-timestamp": ts,
        "webhook-signature": await signStandardWebhook(secret, "bom", ts, signedBody),
      } });
      expect(response.status).toBe(signedBody === body ? 200 : 401);
    }
  });

  it("requires a signed decimal timestamp within five minutes, even with a direct MAC", async () => {
    const now = Math.floor(Date.now() / 1000);
    const body = "{}";
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const direct = btoa(String.fromCharCode(...new Uint8Array(
      await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)))));
    const clock = vi.spyOn(Date, "now").mockReturnValue(now * 1000);
    try {
      for (const ts of ["", now + ".0", now + "e0", "+" + now, String(now - 301), String(now + 301),
        String(now - 300), String(now + 300)]) {
        const headers = new Headers({
          "webhook-id": "test", "webhook-signature": await signStandardWebhook(secret, "test", ts, body),
          "x-polar-signature": direct,
        });
        if (ts) headers.set("webhook-timestamp", ts);
        expect((await send({ method: "POST", headers, body })).status)
          .toBe([String(now - 300), String(now + 300)].includes(ts) ? 200 : 401);
      }
      expect((await send({ method: "POST", body, headers: { "x-polar-signature": direct } })).status).toBe(401);
    } finally { clock.mockRestore(); }
  });

  const charge = { product_id, paid: true, total_amount: 1900 };

  it("grants a fully discounted order without reporting revenue", async () => {
    const id = crypto.randomUUID();
    const workspace_id = "ws_coupon1234";
    expect((await signed({ ...charge, id, total_amount: 0, net_amount: 0, metadata: { workspace_id } })).status).toBe(200);
    expect((await env.BILLING_LEDGER.getByName(workspace_id).getQuotaSnapshot(workspace_id)).plan).toBe("pro");
    expect(await runDurableObjectAlarm(await paymentObject(id))).toBe(false);
  });

  it.each(["subscription.created", "subscription.active", "order.created", "checkout.updated", "benefit_grant.created"])(
    "never reports payment for %s", async type => {
      const id = crypto.randomUUID();
      expect((await signed({ ...charge, id }, type)).status).toBe(200);
      expect(await runDurableObjectAlarm(await paymentObject(id))).toBe(false);
    });

  it.each([{ paid: false }, { paid: "true" }, { paid: undefined }, { total_amount: undefined },
    { total_amount: "1900" }, { total_amount: -1 }, { total_amount: 0, net_amount: 1900 },
    { total_amount: undefined, net_amount: 1900 }, { total_amount: 1.5 }, { total_amount: 2 ** 53 },
    { metadata: { is_test: true } }, { metadata: { internal: "true" } }, { metadata: { source: "qa-run" } },
    { discount: { discount_percentage: "100" } }, { discount: { basis_points: 10000 } },
    { status: "refunded" }, { status: "pending" }, { discount_percentage: 100 }, { livemode: false }, { sandbox: true }, { environment: "staging" },
    { environment: "sandbox" }, { environment: "test" }, { test_mode: true }])("skips invalid or test charges %j", async fields => {
    const id = crypto.randomUUID();
    expect((await signed({ ...charge, id, ...fields })).status).toBe(200);
    expect(await runDurableObjectAlarm(await paymentObject(id))).toBe(false);
  });

  it.each([{ environment: "test" }, { environment: "sandbox" }, { skipOverride: true }])(
    "suppresses test traffic before scheduling a payment %j", async options => {
      const id = crypto.randomUUID();
      expect((await signed({ ...charge, id }, "order.paid", options)).status).toBe(200);
      expect(await runDurableObjectAlarm(await paymentObject(id))).toBe(false);
    });

  it.each(["person@example.com", "First Last", "a".repeat(129)])("rejects unsafe order ID %s", async id => {
    expect((await signed({ ...charge, id })).status).toBe(200);
    expect(await runDurableObjectAlarm(await paymentObject(id))).toBe(false);
  });

  it.each([undefined, { order_id: "order", totalAmountCents: 0 },
    { order_id: "person@example.com", totalAmountCents: 1900 }])("drops unverified alarms without retries %j", async metadata => {
    const id = crypto.randomUUID();
    const stub = await paymentObject(id);
    await runInDurableObject(stub, async (_, state) => {
      await state.storage.put("payment", { event: { provider: "polar", key: "legacy", context: "polar:pro", metadata }, attempts: 1 });
      await state.storage.setAlarm(Date.now() + 60000);
    });
    const mock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
    try {
      expect(await runDurableObjectAlarm(stub)).toBe(true);
      expect(await runDurableObjectAlarm(stub)).toBe(false);
      expect(mock).not.toHaveBeenCalled();
      await signed({ ...charge, id });
      expect(await runDurableObjectAlarm(stub)).toBe(true);
      expect(mock).toHaveBeenCalledTimes(1);
    } finally { mock.mockRestore(); }
  });

  it("ignores internal traffic and reports a settled order once across deliveries", async () => {
    const id = crypto.randomUUID();
    const order = { id, ...charge };
    const mock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
    try {
      expect((await signed(order, "order.paid", { internal: true })).status).toBe(200);
      expect(await runDurableObjectAlarm(await paymentObject(id))).toBe(false);
      expect((await signed(order)).status).toBe(200);
      expect(await runDurableObjectAlarm(await paymentObject(id))).toBe(true);
      expect((await signed(order)).status).toBe(200);
      expect(await runDurableObjectAlarm(await paymentObject(id))).toBe(false);
      expect(mock.mock.calls.filter(([, init]) => String(init?.body).includes("checkout_paid"))).toHaveLength(1);
    } finally { mock.mockRestore(); }
  });

  it("acknowledges conflicting product IDs without granting or scheduling payment", async () => {
    const workspace_id = "ws_conflicts1";
    for (const fields of [{ product_id, product: { id: "other" } }, { product_id: "other", product: { id: product_id } },
      { product_id, items: [{ product_id }, { product_id: "other" }] }]) {
      const id = crypto.randomUUID();
      const response = await signed({ ...charge, id, ...fields, metadata: { workspace_id } });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ ignored: "conflicting_products" });
      expect(await runDurableObjectAlarm(await paymentObject(id))).toBe(false);
    }
    expect((await env.BILLING_LEDGER.getByName(workspace_id).getQuotaSnapshot(workspace_id)).plan).toBe("free");
  });

  it("preserves claims from the previous Polar ledger", async () => {
    const id = crypto.randomUUID();
    await runInDurableObject(env.BILLING_LEDGER.getByName("polar-payments"), (_, state) => {
      state.storage.sql.exec("CREATE TABLE IF NOT EXISTS payments (payment_key TEXT PRIMARY KEY)");
      state.storage.sql.exec("INSERT INTO payments VALUES (?)", "order:" + id);
    });
    expect((await signed({ ...charge, id })).status).toBe(200);
    expect(await runDurableObjectAlarm(await paymentObject(id))).toBe(false);
  });

  it("retries independently across eviction and duplicate grants with one stable key", async () => {
    const id = crypto.randomUUID();
    const workspace_id = "ws_retrypaid1";
    const data = { ...charge, id, product: { id: product_id }, metadata: { workspace_id } };
    const stub = await paymentObject(id);
    const mock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockRejectedValueOnce(new Error("offline")).mockResolvedValue(new Response());
    try {
      expect((await signed(data)).status).toBe(200);
      expect((await env.BILLING_LEDGER.getByName(workspace_id).getQuotaSnapshot(workspace_id)).plan).toBe("pro");
      await evictDurableObject(stub);
      expect(await runDurableObjectAlarm(await paymentObject(id))).toBe(true);
      expect((await signed(data)).status).toBe(200);
      expect(await runDurableObjectAlarm(await paymentObject(id))).toBe(true);
      expect(await runDurableObjectAlarm(await paymentObject(id))).toBe(true);
      expect((await signed(data)).status).toBe(200);
      expect(await runDurableObjectAlarm(await paymentObject(id))).toBe(false);
      expect(mock).toHaveBeenCalledTimes(3);
      for (const [, init] of mock.mock.calls) {
        const headers = new Headers(init?.headers);
        expect(headers.get("Idempotency-Key")).toBe("clearinvoice-eu:polar:" + await sha256Hex("order:" + id));
        expect(headers.has("X-PiStack-Internal")).toBe(false);
        expect(JSON.parse(String(init?.body))).toEqual({
          app: "clearinvoice-eu", kind: "funnel", stage: "checkout_paid", isBot: false,
          route: "/api/webhooks/polar", context: "polar:pro", metadata: { order_id: id, totalAmountCents: 1900 },
        });
      }
    } finally { mock.mockRestore(); }
  });

  it("only applies signed Pro lifecycle events to the designated ledger", async () => {
    const workspaceId = "ws_eventtest01";
    const ledger = env.BILLING_LEDGER.getByName(workspaceId);
    const product = "6f6d9d82-5bec-4e2d-b5b3-7bb2595d72ae";
    const deliver = async (type: string, product_id?: string) => {
      const body = JSON.stringify({ type, data: { id: "sub_test", product_id, paid: true, total_amount: 1900, metadata: { workspace_id: workspaceId } } });
      const id = crypto.randomUUID();
      const ts = String(Math.floor(Date.now() / 1000));
      const signature = await signStandardWebhook(secret, id, ts, body);
      const response = await send({ method: "POST", body, headers: {
        "webhook-id": id, "webhook-timestamp": ts, "webhook-signature": signature, "x-ops-telemetry-test": "1",
      } });
      expect(response.status).toBe(200);
      return (await ledger.getQuotaSnapshot(workspaceId)).plan;
    };
    expect(await deliver("subscription.active")).toBe("free");
    expect(await deliver("order.created", product)).toBe("free");
    const mock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
    try {
      expect(await deliver("order.paid", product)).toBe("pro");
      expect(await runDurableObjectAlarm(await paymentObject("sub_test"))).toBe(true);
    } finally { mock.mockRestore(); }
    expect(await deliver("subscription.revoked", product)).toBe("free");
  });
});

it("shares lifetime free exports across fresh browser cookies on the same IP", async () => {
  const origin = "https://clearinvoice.example";
  const visit = async () => (await exports.default.fetch(origin + "/")).headers.get("Set-Cookie")!.split(";")[0];
  const first = await visit();
  const second = await visit();
  expect(first).not.toBe(second);
  const balance = async (cookie: string) => (await exports.default.fetch(origin + "/api/v1/quota", {
    headers: { cookie },
  })).json();
  expect(await balance(first)).toMatchObject({ quota: { quotaRemaining: 3 } });
  for (const input of [SAMPLE_BROKEN_XRECHNUNG_XML, SAMPLE_STRIPE_INVOICE_JSON]) {
    const sample = typeof input === "string";
    const result = await exports.default.fetch(origin + "/api/v1/map", {
      method: "POST", headers: { cookie: first, "Content-Type": "application/json" },
      body: JSON.stringify({ input, isSample: sample, autoRepairXmlMath: false }),
    });
    expect(await result.json()).toMatchObject({ quota: { quotaRemaining: 3 } });
  }
  expect((await exports.default.fetch(origin + "/", { headers: { cookie: first } })).headers.has("Set-Cookie")).toBe(false);
  expect(await balance(first)).toMatchObject({ quota: { quotaRemaining: 3 } });
  const mapped = await exports.default.fetch(origin + "/api/v1/map", {
    method: "POST", headers: { cookie: first }, body: JSON.stringify({ input: SAMPLE_STRIPE_INVOICE_JSON }),
  });
  const { invoice } = await mapped.json() as any;
  expect((await exports.default.fetch(origin + "/api/v1/compile", {
    method: "POST", headers: { cookie: first }, body: JSON.stringify({ invoice, format: "ubl" }),
  })).status).toBe(200);
  expect(await balance(second)).toMatchObject({ quota: { quotaRemaining: 2 } });
});

describe("Polar export purchases", () => {
  const origin = "https://clearinvoice.pistacks.com";
  const bindings = {
    ...env, POLAR_WEBHOOK_SECRET: "fixture-only",
    POLAR_PACK_PRODUCT_ID: "pack-product", POLAR_STARTER_PRODUCT_ID: "starter-product",
    POLAR_PACK_CHECKOUT_URL: "https://buy.polar.sh/pack", POLAR_STARTER_CHECKOUT_URL: "https://buy.polar.sh/starter",
  };
  const request = (path: string, init?: RequestInit) => worker.fetch(new Request(origin + path, init),
    bindings, { waitUntil() {} } as unknown as ExecutionContext);
  async function deliver(type: string, data: object, timestamp?: string) {
    const id = crypto.randomUUID();
    const ts = String(Math.floor(Date.now() / 1000));
    const body = JSON.stringify({ type, data, timestamp });
    const res = await request("/api/webhooks/polar", { method: "POST", body, headers: {
      "webhook-id": id, "webhook-timestamp": ts,
      "webhook-signature": await signStandardWebhook(bindings.POLAR_WEBHOOK_SECRET, id, ts, body),
    } });
    expect(res.status).toBe(200);
    return await res.json() as any;
  }
  it.each(["pack19", "starter", "pro"])("binds /checkout/%s to the buying browser", async plan => {
    const res = await request("/checkout/" + plan);
    expect(res.status).toBe(307);
    const url = new URL(res.headers.get("Location")!);
    expect(url.origin).toBe("https://buy.polar.sh");
    const reference_id = url.searchParams.get("reference_id");
    expect(reference_id).toMatch(/^ws_anon_[a-f0-9]{12}_[a-f0-9]{32}$/);
    const cookie = res.headers.get("Set-Cookie")!.split(";")[0];
    const workspaceId = reference_id!.slice(0, -33);
    const retry = await request("/checkout/" + plan, { headers: { cookie } });
    const next = new URL(retry.headers.get("Location")!).searchParams.get("reference_id");
    expect(next).toMatch(new RegExp("^" + workspaceId + "_[a-f0-9]{32}$"));
    expect(next).not.toEqual(reference_id);
    const product_id = plan === "pack19" ? "pack-product" : plan === "starter" ? "starter-product" : "6f6d9d82-5bec-4e2d-b5b3-7bb2595d72ae";
    await deliver(plan === "pack19" ? "order.paid" : "subscription.active", {
      id: crypto.randomUUID(), product_id, metadata: { reference_id, plan: "enterprise" },
    });
    const result = await request("/api/v1/quota", { headers: { cookie } });
    expect((await result.json() as any).quota).toMatchObject({
      workspaceId, quotaRemaining: plan === "pack19" ? 25 : plan === "starter" ? 100 : 10000,
    });
  });
  it("spends exactly 25 credits under concurrent authenticated requests and tombstones refunds", async () => {
    const workspaceId = "ws_packrace01";
    const ledger = env.BILLING_LEDGER.getByName(workspaceId);
    const session = await ledger.provisionApiKey(workspaceId);
    const spend = () => ledger.verifyAndConsume({ workspaceId, rawApiKey: session!.apiKey, operation: "export", units: 1 });
    await Promise.all([spend(), spend(), spend()]);
    const order = { id: crypto.randomUUID(), product_id: "pack-product", metadata: { reference_id: workspaceId } };
    await deliver("order.created", order);
    expect((await spend()).allowed).toBe(false);
    await deliver("order.paid", order);
    await deliver("order.paid", order);
    expect((await request("/api/v1/keys", { method: "POST", body: JSON.stringify({ workspaceId }) })).status).toBe(401);
    await runInDurableObject(ledger, (_, state) => { state.storage.sql.exec("UPDATE workspace_state SET period_month = '2025-01'"); });
    await evictDurableObject(ledger);
    const results = await Promise.all(Array.from({ length: 32 }, spend));
    expect(results.filter(r => r.allowed)).toHaveLength(25);
    const next = { ...order, id: crypto.randomUUID() };
    await deliver("order.paid", next);
    expect((await spend()).snapshot.packRemaining).toBe(24);
    await deliver("order.refunded", next);
    await deliver("order.paid", next);
    expect((await spend()).allowed).toBe(false);
    const late = { ...order, id: crypto.randomUUID() };
    await deliver("order.refunded", late);
    await deliver("order.paid", late);
    expect((await spend()).allowed).toBe(false);
  });
  it("handles Starter cancellation, reactivation and terminal revocation while preserving pack credits", async () => {
    const metadata = { reference_id: "ws_starttest01" };
    const sub = { id: crypto.randomUUID(), product_id: "starter-product", metadata };
    await deliver("order.paid", { id: crypto.randomUUID(), product_id: "pack-product", metadata });
    const event = async (name: string, day: number) =>
      (await deliver("subscription." + name, sub, "2026-12-0" + day + "T00:00:00Z")).quota;
    expect(await event("active", 1)).toMatchObject({ plan: "starter", quotaLimit: 100 });
    expect(await event("canceled", 3)).toMatchObject({ plan: "free", packRemaining: 25 });
    expect(await event("active", 2)).toMatchObject({ plan: "free" });
    expect(await event("active", 4)).toMatchObject({ plan: "starter" });
    expect(await event("revoked", 5)).toMatchObject({ plan: "free", packRemaining: 25 });
    expect(await event("active", 6)).toMatchObject({ plan: "free" });
  });
  it("only shows the three feedback choices after cancellation", async () => {
    const page = await request("/pricing?checkout=canceled");
    expect(page.status).toBe(200);
    const html = await page.text();
    for (const label of ["Too expensive", "Need one-time pack", "Missing format"]) expect(html).toContain(label);
    expect(await (await request("/pricing")).text()).not.toContain("Too expensive");
  });
  it("keeps the published Clockify manifest byte-identical", async () => {
    const manifest = await request("/clockify/manifest.json");
    expect(await sha256Hex(await manifest.text())).toBe("28d066ec0c3438849c57b1a4f5e71c1391ce057755364154a1dff88c5d932420");
  });
});
