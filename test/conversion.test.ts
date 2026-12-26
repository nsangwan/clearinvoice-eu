import { PRO_URL } from "../src/checkout";
import { env } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { SAMPLE_BROKEN_XRECHNUNG_XML } from "../src/ai/samples";
import { validatePolarCheckoutUrl } from "../src/conversion";

const PACK_URL = "https://clearinvoice.pistacks.com/checkout/pack19";
const origin = "https://clearinvoice.pistacks.com";
const ctx = { waitUntil() {} } as unknown as ExecutionContext;

function jsonReq(path: string, body: unknown, headers: Record<string, string> = {}) {
  return new Request(origin + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-ops-telemetry-test": "1",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

describe("BR-CO-15 deterministic rounding & reconciliation on /api/v1/map", () => {
  it("reconciles multi-line VAT rounding drift where per-line VAT differs from BG-23 bucket VAT", async () => {
    // 3 lines of 33.33 EUR @ 19%:
    // Per-line VAT sum = 3 * 6.33 = 18.99; BG-23 bucket VAT = round2(99.99 * 0.19) = 19.00.
    // ERP sent drifted totals (taxTotalAmount: 18.99, taxInclusiveAmount: 119.04 -> 5c BR-CO-15 drift).
    const multiLineErp = {
      invoiceNumber: "INV-ROUND-01",
      issueDate: "2026-12-18",
      currencyCode: "EUR",
      seller: {
        name: "Nordic Cloud GmbH",
        vatId: "DE136695976",
        address: { line1: "Torstr. 10", city: "Berlin", postalCode: "10119", countryCode: "DE" },
      },
      buyer: {
        name: "Atelier Paris SAS",
        vatId: "FR40303265045",
        address: { line1: "12 Rue de Rivoli", city: "Paris", postalCode: "75001", countryCode: "FR" },
      },
      payment: { meansCode: "58", iban: "DE89370400440532013000", paymentTerms: "Net 30 days" },
      lines: [
        { id: "1", name: "Seat A", quantity: 1, unitCode: "C62", unitPrice: 33.33, lineNetAmount: 33.33, taxCategory: "S", taxPercent: 19 },
        { id: "2", name: "Seat B", quantity: 1, unitCode: "C62", unitPrice: 33.33, lineNetAmount: 33.33, taxCategory: "S", taxPercent: 19 },
        { id: "3", name: "Seat C", quantity: 1, unitCode: "C62", unitPrice: 33.33, lineNetAmount: 33.33, taxCategory: "S", taxPercent: 19 },
      ],
      taxBreakdown: [{ taxCategory: "S", taxPercent: 19, taxableAmount: 99.99, taxAmount: 18.99 }],
      totals: {
        sumOfLineNetAmounts: 99.99,
        taxExclusiveAmount: 99.99,
        taxTotalAmount: 18.99,
        taxInclusiveAmount: 119.04,
        payableAmount: 119.04,
      },
    };

    // Strict /api/v1/validate MUST still catch BR-CO-15 and BR-CO-17
    const valRes = await worker.fetch(
      jsonReq("/api/v1/validate", { invoice: multiLineErp, profile: "EN16931" }, { "CF-Connecting-IP": "198.51.100.10" }),
      env,
      ctx
    );
    expect(valRes.status).toBe(200);
    const valJson = (await valRes.json()) as any;
    expect(valJson.validation.valid).toBe(false);
    expect(valJson.repairHint.recommendedAction).toContain("118.98 with current VAT");
    expect(valJson.validation.errors.map((e: any) => e.ruleId)).toEqual(
      expect.arrayContaining(["BR-CO-15", "BR-CO-17"])
    );

    // /api/v1/map reconciles deterministically on Turn 2 to exact BG-23 bucket cents
    const mapRes = await worker.fetch(
      jsonReq("/api/v1/map", { input: multiLineErp, profile: "EN16931", allowAi: false }, { "CF-Connecting-IP": "198.51.100.10" }),
      env,
      ctx
    );
    expect(mapRes.status).toBe(200);
    const mapJson = (await mapRes.json()) as any;
    expect(mapJson.validation.valid).toBe(true);
    expect(mapJson.invoice.totals).toMatchObject({
      sumOfLineNetAmounts: 99.99,
      taxExclusiveAmount: 99.99,
      taxTotalAmount: 19,
      taxInclusiveAmount: 118.99,
      payableAmount: 118.99,
    });
  });

  it("reconciles mixed VAT rates (19%, 7%, 0% AE) with document allowance using exact integer cents", async () => {
    const mixedRates = {
      invoiceNumber: "INV-MIXED-02",
      issueDate: "2026-12-18",
      currencyCode: "EUR",
      seller: {
        name: "Nordic Cloud GmbH",
        vatId: "DE136695976",
        address: { city: "Berlin", postalCode: "10119", countryCode: "DE" },
      },
      buyer: {
        name: "Mittelstand AG",
        vatId: "DE298410557",
        address: { city: "Munich", postalCode: "80331", countryCode: "DE" },
      },
      payment: { meansCode: "58", iban: "DE89370400440532013000", paymentTerms: "Net 30 days" },
      lines: [
        { id: "1", name: "Item 1", quantity: 1, unitCode: "C62", unitPrice: 19.99, taxCategory: "s", taxPercent: 19 },
        { id: "2", name: "Item 2", quantity: 1, unitCode: "C62", unitPrice: 19.99, taxCategory: "s", taxPercent: 19 },
        { id: "3", name: "Item 3", quantity: 1, unitCode: "C62", unitPrice: 19.99, taxCategory: "S", taxPercent: 19 },
        { id: "4", name: "Book A", quantity: 1, unitCode: "C62", unitPrice: 14.33, taxCategory: "S", taxPercent: 7 },
        { id: "5", name: "Book B", quantity: 1, unitCode: "C62", unitPrice: 14.33, taxCategory: "S", taxPercent: 7 },
        { id: "6", name: "Reverse Charge Consulting", quantity: 1, unitCode: "HUR", unitPrice: 100.0, taxCategory: "AE", taxPercent: 0 },
      ],
      taxBreakdown: [
        { taxCategory: "AE", taxPercent: 0, taxableAmount: 100, taxAmount: 0, exemptionReason: "Reverse charge — Article 196 Council Directive 2006/112/EC" },
      ],
      allowancesCharges: [
        { isCharge: false, amount: 5.0, reason: "Volume discount", taxCategory: "s", taxPercent: 19 },
      ],
    };

    const mapRes = await worker.fetch(
      jsonReq("/api/v1/map", { input: mixedRates, profile: "EN16931", allowAi: false }, { "CF-Connecting-IP": "198.51.100.11" }),
      env,
      ctx
    );
    expect(mapRes.status).toBe(200);
    const mapJson = (await mapRes.json()) as any;
    expect(mapJson.validation.valid).toBe(true);
    // 19% bucket: 59.97 - 5.00 = 54.97 -> VAT = round2(10.4443) = 10.44
    // 7% bucket: 28.66 -> VAT = round2(2.0062) = 2.01
    // AE bucket: 100.00 -> VAT = 0.00
    // TaxExclusive = 188.63 - 5.00 = 183.63; TaxTotal = 12.45; TaxInclusive = 196.08
    expect(mapJson.invoice.totals).toMatchObject({
      sumOfLineNetAmounts: 188.63,
      allowancesTotal: 5,
      taxExclusiveAmount: 183.63,
      taxTotalAmount: 12.45,
      taxInclusiveAmount: 196.08,
      payableAmount: 196.08,
    });
  });

  it("repairs 5-cent BR-CO-15 drift in XML on /api/v1/map by default while keeping /api/v1/validate strict", async () => {
    const mapRes = await worker.fetch(
      jsonReq(
        "/api/v1/map",
        { input: SAMPLE_BROKEN_XRECHNUNG_XML, profile: "XRECHNUNG", allowAi: false },
        { "CF-Connecting-IP": "198.51.100.12" }
      ),
      env,
      ctx
    );
    expect(mapRes.status).toBe(200);
    const mapJson = (await mapRes.json()) as any;
    expect(mapJson.verificationTurns[0].remainingRules).toContain("BR-CO-15");
    expect(mapJson.validation.errors.map((e: any) => e.ruleId)).not.toContain("BR-CO-15");
    expect(mapJson.validation.errors.map((e: any) => e.ruleId)).not.toContain("BR-CO-17");
    expect(mapJson.invoice.totals).toMatchObject({
      taxExclusiveAmount: 1000,
      taxTotalAmount: 190,
      taxInclusiveAmount: 1190,
      payableAmount: 1190,
    });

    const valRes = await worker.fetch(
      jsonReq("/api/v1/validate", { xml: SAMPLE_BROKEN_XRECHNUNG_XML, profile: "XRECHNUNG" }, { "CF-Connecting-IP": "198.51.100.12" }),
      env,
      ctx
    );
    const valJson = (await valRes.json()) as any;
    expect(valJson.repairHint.recommendedAction).toContain("1190.04 with current VAT");
    expect(valJson.validation.errors.map((e: any) => e.ruleId)).toContain("BR-CO-15");
  });
});

describe("GET /api/v1/config", () => {
  it("returns first-party checkout URL and supported billing currencies", async () => {
    const res = await worker.fetch(new Request(origin + "/api/v1/config"), env, ctx);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const body = (await res.json()) as any;
    expect(body).toEqual({
      ok: true,
      checkout: {
        pack19: `${origin}/checkout/pack19`,
        starter: `${origin}/checkout/starter`,
        pro: PRO_URL,
      },
      currencies: ["EUR", "GBP", "USD", "CAD"],
    });
  });

  it("rejects non-buy.polar.sh or malformed checkout URLs", async () => {
    expect(validatePolarCheckoutUrl("https://evil.example/polar_cl_123")).toBeNull();
    expect(validatePolarCheckoutUrl("https://polar.sh/checkout/abc")).toBeNull();
    expect(validatePolarCheckoutUrl("http://buy.polar.sh/polar_cl_123")).toBeNull();
    expect(validatePolarCheckoutUrl("https://buy.polar.sh/")).toBeNull();
    expect(validatePolarCheckoutUrl("https://user:pass@buy.polar.sh/polar_cl_123")).toBeNull();
    expect(validatePolarCheckoutUrl("https://buy.polar.sh:8443/polar_cl_123")).toBeNull();

    const res = await worker.fetch(
      new Request(origin + "/api/v1/config"),
      { ...env, POLAR_CHECKOUT_URL: "https://evil.example/phish" },
      ctx
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      ok: true,
      checkout: { pro: PRO_URL },
      currencies: ["EUR", "GBP", "USD", "CAD"],
    });
  });
});

describe("POST /api/v1/intent", () => {
  it("acknowledges legacy intent without counting a checkout and rejects invalid payloads", async () => {
    const mock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
    try {
      const res = await worker.fetch(
        jsonReq(
          "/api/v1/intent",
          { action: "upgrade_click", tier: "pro", source: "post-run-result", currency: "EUR" },
          { "CF-Connecting-IP": "198.51.100.20" }
        ),
        env,
        ctx
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });

      expect(mock).not.toHaveBeenCalled();

      // Invalid action -> 422
      const bad = await worker.fetch(
        jsonReq("/api/v1/intent", { action: "unknown" }, { "CF-Connecting-IP": "198.51.100.20" }),
        env,
        ctx
      );
      expect(bad.status).toBe(422);

      // Wrong method -> 405
      const getRes = await worker.fetch(new Request(origin + "/api/v1/intent"), env, ctx);
      expect(getRes.status).toBe(405);
    } finally {
      mock.mockRestore();
    }
  });

  it("rate-limits excessive intent requests per IP", async () => {
    const ip = "198.51.100.29";
    let lastStatus = 200;
    for (let i = 0; i < 31; i++) {
      const res = await worker.fetch(
        jsonReq("/api/v1/intent", { action: "upgrade_click", tier: "pro" }, { "CF-Connecting-IP": ip }),
        env,
        ctx
      );
      lastStatus = res.status;
    }
    expect(lastStatus).toBe(429);
  });
});

describe("POST /api/v1/lead (Multi-Currency Wise B2B Invoice Intake)", () => {
  it("delivers email via INTAKE_EMAIL and emits lead_intent ONLY after confirmed delivery", async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const mock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
    try {
      const res = await worker.fetch(
        jsonReq(
          "/api/v1/lead",
          {
            email: "finance@nordic.eu",
            company: "Nordic Cloud GmbH",
            plan: "pro",
            currency: "GBP",
            notes: "Monthly Wise invoice for 2 teams",
          },
          { "CF-Connecting-IP": "198.51.100.30", Referer: "https://clearinvoice.pistacks.com/?secret=1" }
        ),
        { ...env, INTAKE_EMAIL: { send } as unknown as SendEmail },
        ctx
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as any;
      expect(body).toMatchObject({
        ok: true,
        delivered: true,
        currency: "GBP",
        plan: "pro",
      });
      expect(body.referenceId).toMatch(/^ref_[a-f0-9]{24}$/);
      expect(body.mailtoHref).toContain("mailto:nitin@pistacks.com?");
      expect(send).toHaveBeenCalledOnce();
      expect(send.mock.calls[0][0]).toMatchObject({
        from: "intake@pistacks.com",
        to: "nitin.sngwn@gmail.com",
        replyTo: "finance@nordic.eu",
      });

      const opsEvents = mock.mock.calls
        .filter(([u]) => String(u) === "https://ops.pistacks.com/v1/ingest")
        .map(([, init]) => JSON.parse(String(init?.body)));
      expect(opsEvents).toContainEqual(
        expect.objectContaining({
          kind: "funnel",
          stage: "lead_intent",
          route: "/api/v1/lead",
          context: "wise_b2b:pro:GBP",
        })
      );
      // Referer must be scrubbed for /api/v1/lead
      expect(opsEvents[0].referrer).toBeUndefined();
    } finally {
      mock.mockRestore();
    }
  });

  it("never emits lead_intent when email delivery fails and reports LeadEmailDeliveryError", async () => {
    const send = vi.fn().mockRejectedValue(new Error("SMTP downstream rejected"));
    const mock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
    try {
      const res = await worker.fetch(
        jsonReq(
          "/api/v1/lead",
          { email: "ap@acme.de", company: "Acme GmbH", tier: "starter", currency: "EUR" },
          { "CF-Connecting-IP": "198.51.100.31" }
        ),
        { ...env, INTAKE_EMAIL: { send } as unknown as SendEmail },
        ctx
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as any;
      expect(body.delivered).toBe(false);
      expect(body.mailtoHref).toContain("mailto:nitin@pistacks.com?");

      const opsEvents = mock.mock.calls
        .filter(([u]) => String(u) === "https://ops.pistacks.com/v1/ingest")
        .map(([, init]) => JSON.parse(String(init?.body)));
      expect(opsEvents.some((e) => e.stage === "lead_intent")).toBe(false);
      expect(opsEvents).toContainEqual(
        expect.objectContaining({
          kind: "error",
          route: "/api/v1/lead",
          errorName: "LeadEmailDeliveryError",
        })
      );
    } finally {
      mock.mockRestore();
    }
  });

  it("silently accepts honeypot submissions with 200 without sending email or emitting lead_intent", async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const mock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
    try {
      const res = await worker.fetch(
        jsonReq(
          "/api/v1/lead",
          {
            email: "bot@spam.example",
            company: "Spam Bot LLC",
            currency: "USD",
            website: "https://spam.example",
          },
          { "CF-Connecting-IP": "198.51.100.32" }
        ),
        { ...env, INTAKE_EMAIL: { send } as unknown as SendEmail },
        ctx
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ ok: true, delivered: true });
      expect(send).not.toHaveBeenCalled();
      const opsEvents = mock.mock.calls.filter(([u]) => String(u) === "https://ops.pistacks.com/v1/ingest");
      expect(opsEvents).toHaveLength(0);
    } finally {
      mock.mockRestore();
    }
  });

  it("enforces per-IP rate limiting on /api/v1/lead", async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const ip = "198.51.100.33";
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      const res = await worker.fetch(
        jsonReq(
          "/api/v1/lead",
          { email: `buyer${i}@acme.eu`, company: "Acme GmbH", currency: "CAD" },
          { "CF-Connecting-IP": ip }
        ),
        { ...env, INTAKE_EMAIL: { send } as unknown as SendEmail },
        ctx
      );
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 5)).toEqual([200, 200, 200, 200, 200]);
    expect(statuses[5]).toBe(429);
    expect(send).toHaveBeenCalledTimes(5);
  });
});

describe("Conversion UI markup on /", () => {
  it("includes ?checkout=success banner, /api/v1/config hydration, /api/v1/intent keepalive, and Wise B2B lead form", async () => {
    const html = await (await worker.fetch(new Request(origin + "/"), env, ctx)).text();
    expect(html).toContain('id="checkout-success"');
    expect(html).toContain('get("checkout") === "success"');
    expect(html).toContain('fetch("/api/v1/config")');
    expect(html).toContain('fetch("/api/v1/intent"');
    expect(html).toContain("keepalive: true");
    expect(html).toContain('id="wise-lead-form"');
    expect(html).toContain('action="/api/v1/lead"');
    expect(html).toContain('name="website"');
    for (const ccy of ["EUR", "GBP", "USD", "CAD"]) {
      expect(html).toContain(`<option value="${ccy}">${ccy}</option>`);
    }
    expect(html).toContain('showPro(true, rep.profile + " invoice")');
  });
});

describe("/api/v1/compile and /api/v1/validate alias normalization, recalculateTotals, and error handling", () => {
  const snakeCaseInvoice = {
    invoice_number: "INV-COMPILE-99",
    issue_date: "2026-12-19",
    type_code: "380",
    currency: "EUR",
    seller_name: "Nordic Cloud GmbH",
    seller_vat_id: "DE136695976",
    seller_country: "DE",
    buyer_name: "Atelier Paris SAS",
    buyer_vat_id: "FR40303265045",
    buyer_country: "FR",
    payment: { means_code: "58", iban: "DE89370400440532013000", payment_terms: "Net 30 days" },
    line_items: [
      { line_id: "1", item_name: "Seat A", qty: 1, unit_code: "C62", unit_price: 33.33, line_net_amount: 33.33, tax_category: "S", tax_rate: 19 },
      { line_id: "2", item_name: "Seat B", qty: 1, unit_code: "C62", unit_price: 33.33, line_net_amount: 33.33, tax_category: "S", tax_rate: 19 },
      { line_id: "3", item_name: "Seat C", qty: 1, unit_code: "C62", unit_price: 33.33, line_net_amount: 33.33, tax_category: "S", tax_rate: 19 },
    ],
    tax_breakdown: [{ tax_category: "S", tax_rate: 19, taxable_amount: 99.99, tax_amount: 19 }],
    totals: {
      sum_of_line_net_amounts: 99.99,
      tax_exclusive_amount: 99.99,
      tax_total_amount: 19,
      tax_inclusive_amount: 118.99,
      payable_amount: 118.99,
    },
  };

  it("compiles snake_case payloads wrapped in payload/data/json or stringified JSON on /api/v1/compile", async () => {
    const res = await worker.fetch(
      jsonReq(
        "/api/v1/compile",
        { payload: JSON.stringify(snakeCaseInvoice), profile: "EN16931", format: "ubl" },
        { "CF-Connecting-IP": "198.51.100.40" }
      ),
      env,
      ctx
    );
    expect(res.status).toBe(200);
    const xml = await res.text();
    expect(xml).toContain("<cbc:ID>INV-COMPILE-99</cbc:ID>");
  });

  it("supports recalculateTotals on /api/v1/compile to repair BR-CO-15 drift while failing closed by default", async () => {
    const drifted = {
      ...snakeCaseInvoice,
      totals: {
        ...snakeCaseInvoice.totals,
        tax_inclusive_amount: 119.04,
        payable_amount: 119.04,
      },
    };

    const strictRes = await worker.fetch(
      jsonReq(
        "/api/v1/compile",
        { invoice: drifted, profile: "EN16931", format: "ubl" },
        { "CF-Connecting-IP": "198.51.100.41" }
      ),
      env,
      ctx
    );
    expect(strictRes.status).toBe(422);
    const strictJson = (await strictRes.json()) as any;
    expect(strictJson.repairHint.recommendedAction).toContain("invoice.totals.taxInclusiveAmount");
    expect(strictJson.validation.errors.map((e: any) => e.ruleId)).toContain("BR-CO-15");

    const repairedRes = await worker.fetch(
      jsonReq(
        "/api/v1/compile",
        { invoice: drifted, profile: "EN16931", format: "ubl", recalculateTotals: true },
        { "CF-Connecting-IP": "198.51.100.41" }
      ),
      env,
      ctx
    );
    expect(repairedRes.status).toBe(200);
    expect(await repairedRes.text()).toContain("118.99");
  });

  it("accepts direct top-level invoice bodies, strips control keys, handles non-array lines safely, and returns 400 on malformed JSON", async () => {
    const directVal = await worker.fetch(
      jsonReq(
        "/api/v1/validate",
        { ...snakeCaseInvoice, profile: "EN16931", recalculateTotals: true, isSample: false, data: { note: "extra" } },
        { "CF-Connecting-IP": "198.51.100.42" }
      ),
      env,
      ctx
    );
    expect(directVal.status).toBe(200);
    const directValJson = (await directVal.json()) as any;
    expect(directValJson.validation.valid).toBe(true);
    expect(directValJson.repairHint).toBeUndefined();
    expect(directValJson.invoice.recalculateTotals).toBeUndefined();
    expect(directValJson.invoice.isSample).toBeUndefined();

    const directCompile = await worker.fetch(
      jsonReq(
        "/api/v1/compile",
        { ...snakeCaseInvoice, profile: "EN16931", format: "ubl" },
        { "CF-Connecting-IP": "198.51.100.42" }
      ),
      env,
      ctx
    );
    expect(directCompile.status).toBe(200);
    expect(await directCompile.text()).toContain("<cbc:ID>INV-COMPILE-99</cbc:ID>");

    const nonArrayLines = await worker.fetch(
      jsonReq(
        "/api/v1/validate",
        {
          invoice: {
            ...snakeCaseInvoice,
            lines: "not-an-array",
            line_items: undefined,
            seller: { name: "Nordic Cloud GmbH", address: { countryCode: 49 } },
          },
          recalculateTotals: true,
        },
        { "CF-Connecting-IP": "198.51.100.42" }
      ),
      env,
      ctx
    );
    expect(nonArrayLines.status).toBe(200);
    expect(((await nonArrayLines.json()) as any).validation.valid).toBe(false);

    const badVal = await worker.fetch(
      jsonReq("/api/v1/validate", { invoice: "{not valid json" }, { "CF-Connecting-IP": "198.51.100.42" }),
      env,
      ctx
    );
    expect(badVal.status).toBe(400);

    const badCompile = await worker.fetch(
      jsonReq("/api/v1/compile", { invoice: "{not valid json" }, { "CF-Connecting-IP": "198.51.100.42" }),
      env,
      ctx
    );
    expect(badCompile.status).toBe(400);
  });
});

it("preserves strict XML totals and explains BR-CO-15 using the declared VAT", async () => {
  const res = await worker.fetch(jsonReq("/api/v1/map", {
    input: SAMPLE_BROKEN_XRECHNUNG_XML, profile: "XRECHNUNG", autoRepairXmlMath: false, allowAi: false,
  }, { "CF-Connecting-IP": "198.51.100.202" }), env, ctx);
  const { validation, invoice, repairHint } = await res.json() as any;
  expect(validation.valid).toBe(false);
  expect(invoice.totals.taxInclusiveAmount).toBe(1190.09);
  expect(repairHint).toMatchObject({
    checkoutUrl: PACK_URL, setupUrl: origin + "/setup",
    wiseInvoiceRequest: { method: "POST", url: origin + "/api/v1/lead" },
    recommendedAction: expect.stringContaining("1190.04 with current VAT"),
  });
  expect(repairHint.recommendedAction).toContain("input.totals.taxInclusiveAmount");
});

it("maps direct ERP fields and points to a genuinely absent seller without echoing the input", async () => {
  const res = await worker.fetch(jsonReq("/api/v1/map", {
    header: { invoiceNumber: "private-ref" }, lines: [], allowAi: false,
  }, { "CF-Connecting-IP": "198.51.100.203" }), env, ctx);
  const { invoice, repairHint } = await res.json() as any;
  expect(invoice.invoiceNumber).toBe("private-ref");
  expect(invoice.seller.name).toBe("");
  expect(repairHint.recommendedAction).toContain("input.seller.name");
  expect(JSON.stringify(repairHint)).not.toContain("private-ref");
});

it.each([{}, { invoice: { lines: [] } }])("guides missing invoice identities on validate %j", async body => {
  const res = await worker.fetch(jsonReq("/api/v1/validate", body, { "CF-Connecting-IP": "198.51.100.204" }), env, ctx);
  expect(res.status).toBe("invoice" in body ? 200 : 400);
  const { repairHint } = await res.json() as any;
  expect(repairHint).toMatchObject({
    checkoutUrl: PACK_URL, setupUrl: origin + "/setup",
    wiseInvoiceRequest: { method: "POST", url: origin + "/api/v1/lead" },
    recommendedAction: expect.stringContaining("invoice.invoiceNumber (BT-1)"),
  });
  expect(repairHint.recommendedAction).toContain("invoice.seller.name (BT-27)");
});

const navigation = {
  "x-ops-telemetry-test": "1",
  "User-Agent": "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Safari/605.1.15",
  "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document",
  "Sec-Fetch-User": "?1", "Sec-Fetch-Site": "cross-site",
  Referer: "https://example.org/private?token=secret",
};

it("keeps redirects functional without counting speculative, automated or unactivated requests", async () => {
  const mock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
  try {
    for (const override of [
      ...Object.keys(navigation).filter(k => k.startsWith("Sec-")).map(k => ({ [k]: "" })),
      { "X-PiStack-Internal": "1" }, { "Sec-Fetch-Mode": "cors" }, { "Sec-Fetch-Dest": "iframe" }, { "Sec-Fetch-User": "?0" },
      { "Sec-Purpose": "other", Purpose: "prerender" }, { "X-Moz": "prefetch" },
      { "User-Agent": "curl/8" }, { "User-Agent": "Mozilla/5.0 Googlebot" }, { "User-Agent": "" },
    ]) {
      const res = await worker.fetch(new Request(PRO_URL, { headers: { ...navigation, ...override } }), env, ctx);
      expect(res.status).toBe(307);
      expect(res.headers.get("Set-Cookie") ?? "").not.toContain("__Host-clearinvoice_checkout");
    }
    expect(mock).not.toHaveBeenCalled();
  } finally { mock.mockRestore(); }
});

it("shares a fixed 30-second window across Wise and provider aliases", async () => {
  const mock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
  try {
    const wise = await worker.fetch(new Request(origin + "/billing/wise", { headers: navigation }), env, ctx);
    expect(wise.status).toBe(200);
    const cookie = wise.headers.get("Set-Cookie");
    expect(cookie).toBe("__Host-clearinvoice_checkout=1; Path=/; Max-Age=30; HttpOnly; Secure; SameSite=Lax");
    for (const path of ["/checkout/pro", "/api/checkout/pro", "/api/checkout/dodo", "/billing/wise"]) {
      const res = await worker.fetch(new Request(origin + path, {
        headers: { ...navigation, Cookie: "other=1; " + cookie!.split(";")[0] },
      }), env, ctx);
      expect(res.status).toBe(path === "/billing/wise" ? 200 : 307);
      expect(res.headers.get("Set-Cookie") ?? "").not.toContain("__Host-clearinvoice_checkout");
    }
    expect(mock).toHaveBeenCalledTimes(1);
    expect(new Headers(mock.mock.calls[0][1]?.headers).has("Referer")).toBe(false);
    expect(JSON.parse(String(mock.mock.calls[0][1]?.body))).not.toHaveProperty("referrer");
  } finally { mock.mockRestore(); }
});

it.each(["/checkout/pack19", "/checkout/starter", "/checkout/pro", "/api/checkout/pro", "/api/checkout/dodo"])("tracks one checkout GET on %s", async path => {
  const mock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
  try {
    const get = (method: string, purpose = "") => worker.fetch(new Request(
      origin + path + "?workspace_id=ws_quota402aa&redirect=https://evil.example&plan=enterprise",
      { method, headers: { ...navigation, "Sec-Purpose": purpose } }
    ), { ...env, POLAR_PACK_CHECKOUT_URL: "https://buy.polar.sh/pack", POLAR_STARTER_CHECKOUT_URL: "https://buy.polar.sh/starter" }, ctx);
    expect((await get("POST")).status).toBe(405);
    expect((await get("HEAD")).status).toBe(307);
    expect((await get("GET", "prefetch")).status).toBe(307);
    const response = await get("GET");
    expect(response.status).toBe(307);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("Set-Cookie")).toContain("__Host-clearinvoice_checkout=1");
    expect(new Headers(mock.mock.calls[0][1]?.headers).has("Referer")).toBe(false);
    const dodo = path.endsWith("dodo");
    const target = new URL(response.headers.get("Location")!);
    expect(target.origin).toBe(dodo ? "https://checkout.dodopayments.com" : "https://buy.polar.sh");
    expect([...target.searchParams]).toEqual([[dodo ? "metadata_workspace_id" : "reference_id", "ws_quota402aa"]]);
    expect(mock).toHaveBeenCalledTimes(1);
    const [url, init] = mock.mock.calls[0];
    expect(url).toBe("https://ops.pistacks.com/v1/ingest");
    expect(JSON.parse(String(init?.body))).toEqual({ app: "clearinvoice-eu", kind: "funnel", stage: "upgrade_click", route: path });
  } finally { mock.mockRestore(); }
});

it("serves a Wise invoice page or explicit JSON on missing or unsafe Polar config", async () => {
  expect(PRO_URL).toBe(origin + "/checkout/pro");
  for (const value of ["", "https://evil.example/checkout"]) {
    const config = { ...env, POLAR_CHECKOUT_URL: value };
    const response = await worker.fetch(new Request(PRO_URL), config, ctx);
    expect(response.status).toBe(200);
    expect(await response.text()).toMatch(/<style>[\s\S]*Wise B2B invoice[\s\S]*mailto:/);
    const json = await worker.fetch(new Request(PRO_URL, { headers: { Accept: "application/json" } }), config, ctx);
    expect(json.status).toBe(503);
    expect(await json.json()).toMatchObject({ wiseUrl: origin + "/billing/wise" });
  }
});

describe("map seller VAT and payment account", () => {
  const input = {
    invoiceNumber: "INV-103", issueDate: "2026-12-01", currencyCode: "EUR",
    seller: { name: "Seller GmbH", country: "DE", vat: { number: " de-136\u00a0695 976 " } },
    buyer: { name: "Buyer SARL", country: "FR" },
    payment: { meansCode: "58", paymentTerms: "Net 30 days", bank_account: { iban: " de89-3704\u00a00044 0532 0130 00 " } },
    lines: [{ name: "Work", quantity: 1, unitPrice: 100, taxPercent: 19 }],
  };
  async function map(raw: unknown) {
    const res = await worker.fetch(jsonReq("/api/v1/map", { input: raw, allowAi: false }), env, ctx);
    return await res.json() as any;
  }

  it("normalizes nested aliases on the first pass", async () => {
    const result = await map(JSON.stringify(input));
    expect(result.invoice.payment.iban).toBe("DE89370400440532013000");
    expect(result.invoice.seller.vatId).toBe("DE136695976");
    expect(result.verificationTurns[0].valid).toBe(true);
  });

  it("keeps invalid canonical values ahead of valid aliases and gives private repair instructions", async () => {
    const result = await map({ ...input, seller: { ...input.seller, vatId: "de-DE136695976" },
      payment: { ...input.payment, iban: "DE99 3704 0044 0532 0130 00" } });
    expect(result.validation.valid).toBe(false);
    expect(result.invoice.payment.iban).toBe("DE99370400440532013000");
    expect(result.invoice.seller.vatId).toBe("DEDE136695976");
    expect(result.validation.errors.map((e: any) => e.ruleId)).toEqual(expect.arrayContaining(["BR-CO-09", "BR-IBAN-MOD97"]));
    expect(result.repairHint.recommendedAction).toContain("Mod-97");
    expect(result.repairHint.recommendedAction).toContain("repeated prefix");
    expect(JSON.stringify(result.repairHint)).not.toContain("37040044");
    expect(result.repairHint).toMatchObject({ checkoutUrl: PACK_URL, wiseUrl: origin + "/billing/wise" });
  });

  it("requires seller identification and never uses the buyer VAT ID", async () => {
    const result = await map({ ...input, seller: { name: "Seller", vatId: "\u00a0" },
      buyer: { ...input.buyer, vatId: "FR40303265045" } });
    expect(result.validation.valid).toBe(false);
    expect(result.repairHint.missingOrInvalidFields).toContainEqual(expect.objectContaining({
      ruleId: "BR-CO-26", message: expect.stringContaining("country prefix"),
    }));
    expect(result.repairHint.wiseUrl).toBe(origin + "/billing/wise");
  });

  it.each([
    ["tax_registration_id", "taxRegistrationId"], ["taxId", "taxRegistrationId"],
    ["tax_id", "taxRegistrationId"], ["BT-32", "taxRegistrationId"],
    ["legal_registration_id", "legalRegistrationId"], ["registrationId", "legalRegistrationId"],
    ["BT-30", "legalRegistrationId"],
  ])("preserves seller.%s through map and validate without inventing VAT", async (alias, key) => {
    const seller = { name: "Seller", country: "DE", [alias]: { value: { id: "REG-42" } } };
    const result = await map({ data: { invoice: { ...input, seller } } });
    const response = await worker.fetch(jsonReq("/api/v1/validate", {
      invoice: { ...result.invoice, seller },
    }), env, ctx);
    for (const data of [result, await response.json() as any]) {
      expect(data.invoice.seller[key]).toBe("REG-42");
      expect(data.invoice.seller.vatId).toBeUndefined();
      const rules = data.validation.errors.map((e: any) => e.ruleId);
      expect(rules).not.toContain("BR-CO-26");
      expect(rules.includes("BR-S-02")).toBe(key === "legalRegistrationId");
    }
  });

  it("keeps untrusted wrappers and unrelated IDs out of seller fields on both routes", async () => {
    const seller = { name: "Seller", country: "DE", legalRegistrationId: true,
      taxRegistrationId: { value: { value: { value: { value: "too-deep" } } } },
      ["__proto__"]: { taxId: "inherited" }, vat_id: ["invalid"] };
    const result = await map({ ...input, seller, taxId: "unscoped" });
    const response = await worker.fetch(jsonReq("/api/v1/validate", {
      invoice: { ...result.invoice, seller },
    }), env, ctx);
    for (const [root, data] of Object.entries({ input: result, invoice: await response.json() as any })) {
      expect(data.validation.errors.some((e: any) => e.ruleId === "BR-CO-26")).toBe(true);
      expect(data.repairHint).toMatchObject({ packUrl: PACK_URL, wiseUrl: origin + "/billing/wise",
        packLabel: "$19 One-Time 25-Invoice Pack" });
      for (const field of ["vatId", "legalRegistrationId", "taxRegistrationId"]) {
        expect(data.repairHint.recommendedAction).toContain(root + ".seller." + field);
      }
    }
  });

  it("accepts a seller BT-31 and flat BT-30/32", async () => {
    const result = await map({ ...input, seller: { name: "Seller", "BT-31": input.seller.vat },
      "BT-30": "REG-30", "BT-32": "REG-32" });
    expect(result.invoice.seller).toMatchObject({ vatId: "DE136695976",
      legalRegistrationId: "REG-30", taxRegistrationId: "REG-32" });
  });

  it("preserves explicit transfers without an account", async () => {
    const result = await map({ ...input, payment: { meansCode: "30", iban: "---" } });
    expect(result.invoice.payment.meansCode).toBe("30");
    expect(result.validation.errors.map((e: any) => e.ruleId)).toContain("BR-61");
    expect(result.repairHint.recommendedAction).toContain("payment.iban");
  });

  it("rejects unknown country prefixes even with a matching remainder", async () => {
    const result = await map({ ...input, payment: { iban: "ZZ22370400440532013000" } });
    expect(result.validation.errors.map((e: any) => e.ruleId)).toContain("BR-IBAN-MOD97");
  });

  it("does not convert flags into VAT IDs", async () => {
    const result = await map({ ...input, seller: { name: "Seller", vat: true } });
    expect(result.invoice.seller.vatId).toBeUndefined();
    expect(result.validation.errors.map((e: any) => e.ruleId)).toContain("BR-CO-26");
  });

  it("keeps customer VAT out of seller identification in text", async () => {
    const result = await map("Invoice #123\nSeller: Test\nCustomer VAT: FR40303265045\nAmount: 100");
    expect(result.invoice.buyer.vatId).toBe("FR40303265045");
    expect(result.validation.errors.map((e: any) => e.ruleId)).toContain("BR-CO-26");
  });

  it("retains an invalid IBAN from text for validation", async () => {
    const result = await map("Invoice #123\nSeller: Test\nIBAN: de99-3704 0044 0532 0130 00\nAmount: 100");
    expect(result.validation.errors.map((e: any) => e.ruleId)).toContain("BR-IBAN-MOD97");
  });
});

describe("invoice identity, beneficiary and price basis across REST", () => {
  const input = {
    header: { invoiceNr: "EU-1273" }, issueDate: "2026-12-01", currencyCode: "EUR",
    seller: { name: "Seller GmbH", country: "DE", vatId: "DE136695976" },
    buyer: { name: "Buyer SARL", country: "FR" },
    payment: { meansCode: "58", paymentTerms: "Net 30 days", bank_account: { iban: "DE89 3704 0044 0532 0130 00" } },
    lines: [{ name: "Work", quantity: 1, itemPrice: 1273, taxPercent: 19 }],
  };
  async function post(route: string, invoice: unknown) {
    const res = await worker.fetch(jsonReq("/api/v1/" + route, route === "map"
      ? { input: invoice, allowAi: false } : { invoice }), env, ctx);
    if (route === "compile") expect(res.status).toBe(422);
    return await res.json() as any;
  }

  it("keeps item price independent from base quantity and accepts a real per-pack price", async () => {
    const { invoice, validation } = await post("map", input);
    expect(validation.valid).toBe(true);
    expect(invoice.invoiceNumber).toBe("EU-1273");
    expect(invoice.lines[0]).toMatchObject({ unitPrice: 1273, lineNetAmount: 1273 });
    expect(invoice.lines[0].priceBaseQuantity).toBeUndefined();
    const pack = { ...invoice, invoiceNumber: undefined, header: input.header, payment: input.payment,
      lines: [{ ...invoice.lines[0], unitPrice: undefined, itemPrice: 1273, quantity: 10, price_base_quantity: 10 }] };
    for (const route of ["map", "validate"]) {
      expect((await post(route, pack)).validation.valid).toBe(true);
    }
  });

  it("keeps a material conflict with an implicit base and skips unrelated header IDs", async () => {
    const data = await post("map", { ...input, header: { documentId: "other", receiptNumber: "other" },
      lines: [{ ...input.lines[0], lineNetAmount: 1 }] });
    expect(data.invoice.invoiceNumber).toBe("");
    expect(data.invoice.lines[0].lineNetAmount).toBe(1);
    expect(data.validation.errors.map((e: any) => e.ruleId)).toEqual(expect.arrayContaining(["BR-02", "PEPPOL-EN16931-R120"]));
  });

  it.each(["map", "validate"])("keeps explicit BT-1 and rejects uppercase IBAN before seller fallback on %s", async route => {
    const { invoice } = await post("map", input);
    const data = await post(route, { ...invoice, invoiceNumber: undefined, header: { documentId: "other", "BT-1": "EU-1" },
      seller: { ...invoice.seller, iban: input.payment.bank_account.iban },
      payment: { meansCode: "58", iban: " ", IBAN: "DE99370400440532013000" } });
    expect(data.invoice.invoiceNumber).toBe("EU-1");
    expect(data.validation.errors.map((e: any) => e.ruleId)).toContain("BR-IBAN-MOD97");
  });

  it.each(["map", "validate", "compile"])("reports all three errors and safe links on %s", async route => {
    const { invoice } = await post("map", input);
    const data = await post(route, { ...invoice, invoiceNumber: "", ["__proto__"]: { invoiceNr: "fake" },
      payment: { ...input.payment, iban: "DE99 3704 0044 0532 0130 00" },
      lines: [{ ...invoice.lines[0], unitPrice: undefined, itemPrice: 1273, price_base_quantity: 1273 }] });
    expect(data.validation.errors.map((e: any) => e.ruleId)).toEqual(expect.arrayContaining([
      "BR-02", "BR-IBAN-MOD97", "PEPPOL-EN16931-R120",
    ]));
    expect(data.validation.errors.find((e: any) => e.ruleId === "PEPPOL-EN16931-R120")).toMatchObject({
      actualValue: 1273, expectedValue: 1,
    });
    expect(data.repairHint).toMatchObject({ packUrl: PACK_URL, packLabel: "$19 One-Time 25-Invoice Pack",
      wiseUrl: origin + "/billing/wise" });
    for (const term of ["invoice_number", "BT-1", "Strip spaces", "ISO 13616", "Mod-97", "itemPrice", "BT-146", "priceBaseQuantity", "BT-149"]) {
      expect(data.repairHint.recommendedAction).toContain(term);
    }
    expect(JSON.stringify(data.repairHint)).not.toContain("3704");
  });
});
