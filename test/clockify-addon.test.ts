import { describe, expect, it } from "vitest";
import { exports } from "cloudflare:workers";
import {
  CLOCKIFY_ADDON_KEY,
  SAMPLE_CLOCKIFY_GERMAN_AGENCY_INVOICE,
  handleClockifyInvoices,
  parseClockifyAddress,
  validateClockifyBackendUrl,
} from "../src/integrations/clockify";

const ORIGIN = "https://clearinvoice.pistacks.com";

function makeFakeJwt(payload: Record<string, unknown>): string {
  const b64url = (obj: Record<string, unknown>) =>
    btoa(JSON.stringify(obj)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${b64url({ alg: "RS256", typ: "JWT" })}.${b64url(payload)}.fake_signature`;
}

function makeLifecycleSignature(overrides: Record<string, unknown> = {}): string {
  return makeFakeJwt({
    iss: "clockify",
    sub: CLOCKIFY_ADDON_KEY,
    type: "addon",
    exp: Math.floor(Date.now() / 1000) + 3600,
    ...overrides,
  });
}

describe("Clockify Marketplace Add-on manifest & icon", () => {
  it("serves a schema-valid manifest at /clockify/manifest.json with CORS and caching", async () => {
    const res = await exports.default.fetch(new Request(`${ORIGIN}/clockify/manifest.json`));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("cache-control")).toBe("public, max-age=300");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");

    const manifest = (await res.json()) as Record<string, any>;
    expect(manifest.schemaVersion).toBe("1.6");
    expect(manifest.key).toBe("pistack-clearinvoice-eu");
    expect(manifest.key.length).toBeGreaterThanOrEqual(2);
    expect(manifest.key.length).toBeLessThanOrEqual(50);
    expect(manifest.name).toBe("ClearInvoice EU — XRechnung & ZUGFeRD");
    expect(manifest.name.length).toBeGreaterThanOrEqual(1);
    expect(manifest.name.length).toBeLessThanOrEqual(50);
    expect(manifest.description).toContain("EN 16931 XRechnung 3.0.2 XML");
    expect(manifest.baseUrl).toBe("https://clearinvoice.pistacks.com");
    expect(manifest.minimalSubscriptionPlan).toBe("FREE");
    expect(manifest.iconPath).toBe("/clockify/icon.svg");
    expect(manifest.scopes).toEqual(["INVOICE_READ", "CLIENT_READ", "WORKSPACE_READ"]);
    expect(new Set(manifest.scopes).size).toBe(manifest.scopes.length);

    expect(manifest.components).toEqual([
      {
        type: "sidebar",
        label: "XRechnung / ZUGFeRD",
        accessLevel: "ADMINS",
        path: "/clockify/sidebar",
        iconPath: "/clockify/icon.svg",
      },
    ]);

    expect(manifest.lifecycle).toEqual([
      { type: "INSTALLED", path: "/clockify/lifecycle/installed" },
      { type: "DELETED", path: "/clockify/lifecycle/deleted" },
    ]);
  });

  it("aliases /clockify/manifest to the identical manifest payload", async () => {
    const [resJson, resAlias] = await Promise.all([
      exports.default.fetch(new Request(`${ORIGIN}/clockify/manifest.json`)),
      exports.default.fetch(new Request(`${ORIGIN}/clockify/manifest`)),
    ]);
    expect(resAlias.status).toBe(200);
    expect(resAlias.headers.get("cache-control")).toBe("public, max-age=300");
    expect(resAlias.headers.get("access-control-allow-origin")).toBe("*");
    expect(await resAlias.json()).toEqual(await resJson.json());
  });

  it("serves a crisp SVG icon at /clockify/icon.svg with CORS and caching", async () => {
    const res = await exports.default.fetch(new Request(`${ORIGIN}/clockify/icon.svg`));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("image/svg+xml");
    expect(res.headers.get("cache-control")).toBe("public, max-age=300");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    const svg = await res.text();
    expect(svg).toContain("<svg");
    expect(svg).toContain("</svg>");
  });
});

describe("Clockify lifecycle endpoints", () => {
  it("rejects missing, malformed, wrong-claim, or expired Clockify-Signature headers with 401", async () => {
    const badHeaders: Array<Record<string, string>> = [
      {},
      { "Clockify-Signature": "not-a-jwt" },
      { "Clockify-Signature": makeLifecycleSignature({ iss: "attacker" }) },
      { "Clockify-Signature": makeLifecycleSignature({ sub: "other-addon" }) },
      { "Clockify-Signature": makeLifecycleSignature({ type: "user" }) },
      { "Clockify-Signature": makeLifecycleSignature({ exp: Math.floor(Date.now() / 1000) - 10 }) },
    ];
    for (const extraHeaders of badHeaders) {
      const res = await exports.default.fetch(
        new Request(`${ORIGIN}/clockify/lifecycle/installed`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...extraHeaders },
          body: JSON.stringify({
            addonId: "addon_123",
            workspaceId: "65f1a2b3c4d5e6f7a8b9c0d1",
          }),
        })
      );
      expect(res.status).toBe(401);
      const json = (await res.json()) as { ok: boolean; error: string };
      expect(json.ok).toBe(false);
      expect(json.error).toBe("UNAUTHORIZED");
    }
  });

  it("accepts valid INSTALLED payload with Clockify-Signature and never echoes authToken", async () => {
    const secretToken = "eyJhbGciOiJSUzI1NiJ9.super_secret_clockify_token.sig";
    const res = await exports.default.fetch(
      new Request(`${ORIGIN}/clockify/lifecycle/installed`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Clockify-Signature": makeLifecycleSignature(),
        },
        body: JSON.stringify({
          addonId: "addon_123",
          authToken: secretToken,
          workspaceId: "65f1a2b3c4d5e6f7a8b9c0d1",
          apiUrl: "https://api.clockify.me/api",
        }),
      })
    );
    expect(res.status).toBe(200);
    const raw = await res.text();
    expect(raw).not.toContain(secretToken);
    expect(JSON.parse(raw)).toEqual({
      ok: true,
      event: "INSTALLED",
      addonKey: CLOCKIFY_ADDON_KEY,
    });
  });

  it("accepts valid DELETED payload with Clockify-Signature and never echoes authToken", async () => {
    const secretToken = "clk_delete_secret_token_999";
    const res = await exports.default.fetch(
      new Request(`${ORIGIN}/clockify/lifecycle/deleted`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Clockify-Signature": makeLifecycleSignature(),
        },
        body: JSON.stringify({
          addonId: "addon_123",
          authToken: secretToken,
          workspaceId: "65f1a2b3c4d5e6f7a8b9c0d1",
        }),
      })
    );
    expect(res.status).toBe(200);
    const raw = await res.text();
    expect(raw).not.toContain(secretToken);
    expect(JSON.parse(raw)).toEqual({
      ok: true,
      event: "DELETED",
      addonKey: CLOCKIFY_ADDON_KEY,
    });
  });

  it("returns 400 on empty, malformed, non-object, or missing addonId/workspaceId lifecycle payloads", async () => {
    const sig = makeLifecycleSignature();
    const cases = [
      { path: "/clockify/lifecycle/installed", body: "" },
      { path: "/clockify/lifecycle/installed", body: "{not-json" },
      { path: "/clockify/lifecycle/deleted", body: "[]" },
      { path: "/clockify/lifecycle/deleted", body: "null" },
      { path: "/clockify/lifecycle/installed", body: JSON.stringify({ workspaceId: "65f1a2b3c4d5e6f7a8b9c0d1" }) },
      { path: "/clockify/lifecycle/deleted", body: JSON.stringify({ addonId: "addon_123" }) },
    ];
    for (const c of cases) {
      const res = await exports.default.fetch(
        new Request(`${ORIGIN}${c.path}`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "Clockify-Signature": sig },
          body: c.body,
        })
      );
      expect(res.status).toBe(400);
      const json = (await res.json()) as { ok: boolean; error: string };
      expect(json.ok).toBe(false);
      expect(json.error).toBe("BAD_REQUEST");
    }
  });
});

describe("Clockify invoice proxy SSRF guard, cent math & happy path", () => {
  it("validates Clockify backendUrl strictly and blocks SSRF vectors and arbitrary paths", () => {
    expect(validateClockifyBackendUrl(undefined)).toBe("https://api.clockify.me/api");
    expect(validateClockifyBackendUrl("https://api.clockify.me/api/")).toBe("https://api.clockify.me/api");
    expect(validateClockifyBackendUrl("https://euc1.clockify.me/api")).toBe("https://euc1.clockify.me/api");
    expect(validateClockifyBackendUrl("https://clockify.me")).toBe("https://clockify.me");
    expect(validateClockifyBackendUrl("https://clockify.me/api")).toBe("https://clockify.me/api");

    const blocked = [
      "http://api.clockify.me/api",
      "https://169.254.169.254/latest/meta-data/",
      "https://evil.com/api",
      "https://clockify.me.evil.com/api",
      "https://user:pass@api.clockify.me/api",
      "https://api.clockify.me:8443/api",
      "https://api.clockify.me/api?foo=bar",
      "https://api.clockify.me/other",
      "https://api.clockify.me/api/v2",
      "file:///etc/passwd",
      "ftp://api.clockify.me/api",
    ];
    for (const bad of blocked) {
      expect(validateClockifyBackendUrl(bad), `should reject ${bad}`).toBeNull();
    }
  });

  it("rejects SSRF backendUrl via Worker endpoint without echoing authToken", async () => {
    const token = makeFakeJwt({ workspaceId: "65f1a2b3c4d5e6f7a8b9c0d1" });
    const ssrfUrls = [
      "http://api.clockify.me/api",
      "https://169.254.169.254/latest/meta-data/",
      "https://evil.com",
      "https://clockify.me.evil.com",
      "https://admin:secret@api.clockify.me/api",
      "https://api.clockify.me/other",
    ];

    for (const backendUrl of ssrfUrls) {
      const res = await exports.default.fetch(
        new Request(`${ORIGIN}/api/v1/clockify/invoices`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ authToken: token, backendUrl }),
        })
      );
      expect(res.status, `expected 400 for ${backendUrl}`).toBe(400);
      const raw = await res.text();
      expect(raw).not.toContain(token);
      expect(JSON.parse(raw).error).toBe("INVALID_BACKEND_URL");
    }
  });

  it("rejects SSRF backendUrl embedded inside JWT claims", async () => {
    const maliciousJwt = makeFakeJwt({
      workspaceId: "65f1a2b3c4d5e6f7a8b9c0d1",
      backendUrl: "https://169.254.169.254/api",
    });
    const res = await handleClockifyInvoices(
      new Request(`${ORIGIN}/api/v1/clockify/invoices`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ authToken: maliciousJwt }),
      })
    );
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: string };
    expect(json.error).toBe("INVALID_BACKEND_URL");
  });

  it("rejects 3xx upstream redirects with 502 CLOCKIFY_UPSTREAM_ERROR using redirect: manual", async () => {
    const token = makeFakeJwt({ workspaceId: "65f1a2b3c4d5e6f7a8b9c0d1" });
    let capturedRedirect: string | undefined;
    const mockFetch: typeof fetch = async (_input, init) => {
      capturedRedirect = init?.redirect;
      return new Response(null, {
        status: 302,
        headers: { Location: "https://evil.com/steal" },
      });
    };

    const res = await handleClockifyInvoices(
      new Request(`${ORIGIN}/api/v1/clockify/invoices`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ authToken: token }),
      }),
      mockFetch
    );
    expect(capturedRedirect).toBe("manual");
    expect(res.status).toBe(502);
    const raw = await res.text();
    expect(raw).not.toContain(token);
    expect(JSON.parse(raw).error).toBe("CLOCKIFY_UPSTREAM_ERROR");
  });

  it("converts Clockify minor-unit cent amounts accurately and respects applyTaxes & German addresses", async () => {
    const token = makeFakeJwt({
      workspaceId: "65f1a2b3c4d5e6f7a8b9c0d1",
      backendUrl: "https://euc1.clockify.me/api",
    });

    let capturedUrl = "";
    let capturedAddonToken = "";
    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const headers = new Headers(init?.headers);
      capturedAddonToken = headers.get("X-Addon-Token") ?? "";
      return Response.json([
        {
          id: "inv_001",
          invoiceNumber: "INV-2026-042",
          status: "SENT",
          clientName: "AlpenTech GmbH",
          clientAddress: "Maximilianstrasse 42\n80539 Muenchen\nGermany",
          companyName: "Spree Studio GmbH",
          companyAddress: "Torstrasse 114, D-10119 Berlin",
          issuedDate: "2026-05-10T00:00:00Z",
          dueDate: "2026-06-09T00:00:00Z",
          currency: "EUR",
          tax: 19,
          amount: 114240,
          items: [
            {
              description: "Backend Engineering",
              itemType: "Service",
              quantity: 8,
              unitPrice: 12000,
              amount: 96000,
              applyTaxes: ["TAX1"],
            },
            {
              description: "Pass-through Filing Fee",
              itemType: "Expense",
              quantity: 1,
              unitPrice: 5000,
              amount: 5000,
              applyTaxes: [],
            },
          ],
        },
      ]);
    };

    const res = await handleClockifyInvoices(
      new Request(`${ORIGIN}/api/v1/clockify/invoices`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ authToken: token }),
      }),
      mockFetch
    );

    expect(res.status).toBe(200);
    expect(capturedUrl).toBe(
      "https://euc1.clockify.me/api/v1/workspaces/65f1a2b3c4d5e6f7a8b9c0d1/invoices?page-size=25"
    );
    expect(capturedAddonToken).toBe(token);

    const raw = await res.text();
    expect(raw).not.toContain(token);

    const data = JSON.parse(raw) as {
      ok: boolean;
      workspaceId: string;
      count: number;
      invoices: Array<Record<string, any>>;
    };
    expect(data.ok).toBe(true);
    expect(data.workspaceId).toBe("65f1a2b3c4d5e6f7a8b9c0d1");
    expect(data.count).toBe(1);
    const inv = data.invoices[0];
    expect(inv.invoiceNumber).toBe("INV-2026-042");
    expect(inv.clientName).toBe("AlpenTech GmbH");
    expect(inv.issueDate).toBe("2026-05-10");
    // Exact minor-unit cent conversion (NOT 100x inflated!)
    expect(inv.totalAmount).toBe(1142.4);
    expect(inv.mapperPayload.lines[0]).toMatchObject({
      unitCode: "HUR",
      quantity: 8,
      unitPrice: 120,
      taxCategory: "S",
      taxPercent: 19,
    });
    expect(inv.mapperPayload.lines[1]).toMatchObject({
      unitCode: "C62",
      quantity: 1,
      unitPrice: 50,
      taxCategory: "Z",
      taxPercent: 0,
    });
    expect(inv.mapperPayload.seller.address).toEqual({
      line1: "Torstrasse 114",
      postalCode: "10119",
      city: "Berlin",
      countryCode: "DE",
    });
    expect(inv.mapperPayload.buyer.address).toEqual({
      line1: "Maximilianstrasse 42",
      postalCode: "80539",
      city: "Muenchen",
      countryCode: "DE",
    });
  });

  it("parses German and EU postal addresses cleanly", () => {
    expect(parseClockifyAddress("Torstrasse 114, D-10119 Berlin")).toEqual({
      line1: "Torstrasse 114",
      postalCode: "10119",
      city: "Berlin",
      countryCode: "DE",
    });
    expect(parseClockifyAddress("10115 Berlin")).toEqual({
      postalCode: "10115",
      city: "Berlin",
      countryCode: "DE",
    });
  });

  it("handles upstream 401 cleanly without leaking authToken", async () => {
    const token = makeFakeJwt({ workspaceId: "65f1a2b3c4d5e6f7a8b9c0d1" });
    const mockFetch: typeof fetch = async () => new Response("Unauthorized", { status: 401 });
    const res = await handleClockifyInvoices(
      new Request(`${ORIGIN}/api/v1/clockify/invoices`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ authToken: token }),
      }),
      mockFetch
    );
    expect(res.status).toBe(401);
    const raw = await res.text();
    expect(raw).not.toContain(token);
    expect(JSON.parse(raw).error).toBe("CLOCKIFY_AUTH_FAILED");
  });
});

describe("Clockify embedded sidebar UI & sample pipeline", () => {
  it("serves /clockify/sidebar with frame-ancestors CSP, Referrer-Policy: no-referrer, and without X-Frame-Options", async () => {
    const res = await exports.default.fetch(new Request(`${ORIGIN}/clockify/sidebar`));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(res.headers.get("content-security-policy")).toBe(
      "frame-ancestors https://*.clockify.me https://app.clockify.me https://*.cake.com 'self'"
    );
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("x-frame-options")).toBeNull();
    expect(res.headers.get("cache-control")).toBe("no-store");

    const html = await res.text();
    expect(html).toContain("Load Clockify Workspace Invoices");
    expect(html).toContain("Try German Agency Sample Invoice");
    expect(html).toContain("Generate XRechnung XML");
    expect(html).toContain("Generate ZUGFeRD PDF/A-3");
    expect(html).toContain("opt-seller-contact-name");
    expect(html).toContain("opt-seller-city");
    expect(html).toContain("opt-seller-postal");
    expect(html).toContain("opt-buyer-city");
    expect(html).toContain("opt-buyer-postal");
    expect(html).toContain("opt-buyer-email");
    expect(html).toContain("/api/v1/clockify/invoices");
    expect(html).toContain("/api/v1/config");
    expect(html).toContain("/setup");
  });

  it("maps and compiles the built-in German Agency sample to valid XRechnung XML and ZUGFeRD PDF/A-3", async () => {
    const mapXr = await exports.default.fetch(
      new Request(`${ORIGIN}/api/v1/map`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          input: SAMPLE_CLOCKIFY_GERMAN_AGENCY_INVOICE,
          profile: "XRECHNUNG",
          isSample: true,
        }),
      })
    );
    expect(mapXr.status).toBe(200);
    const xrMapped = (await mapXr.json()) as {
      invoice: Record<string, unknown>;
      validation: { valid: boolean; errors: unknown[] };
    };
    expect(xrMapped.validation.valid, JSON.stringify(xrMapped.validation.errors)).toBe(true);

    const compileXr = await exports.default.fetch(
      new Request(`${ORIGIN}/api/v1/compile`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          invoice: xrMapped.invoice,
          profile: "XRECHNUNG",
          format: "ubl",
          isSample: true,
        }),
      })
    );
    expect(compileXr.status).toBe(200);
    expect(compileXr.headers.get("content-type")).toContain("application/xml");
    const xmlText = await compileXr.text();
    expect(xmlText).toContain("CLK-2026-0148");
    expect(xmlText).toContain("xrechnung_3.0");

    const compilePdf = await exports.default.fetch(
      new Request(`${ORIGIN}/api/v1/compile`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          invoice: xrMapped.invoice,
          profile: "FACTUR-X",
          format: "facturx-pdf",
          isSample: true,
        }),
      })
    );
    expect(compilePdf.status).toBe(200);
    expect(compilePdf.headers.get("content-type")).toContain("application/pdf");
    const pdfBytes = new Uint8Array(await compilePdf.arrayBuffer());
    expect(pdfBytes.length).toBeGreaterThan(1000);
  });
});
