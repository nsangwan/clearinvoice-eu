import { describe, expect, it } from "vitest";
import { exports } from "cloudflare:workers";
import { mapMessyInputToEn16931 } from "../src/ai";
import { buildValidLeitwegId } from "../src/engine";
import {
  FRESHBOOKS_AUTHORIZE_URL,
  FRESHBOOKS_SESSION_COOKIE,
  FRESHBOOKS_STATE_COOKIE,
  FetchLike,
  FreshBooksSession,
  buildFreshBooksMappingPayload,
  createOAuthState,
  createSessionCookie,
  handleFreshBooksAuthorize,
  handleFreshBooksCallback,
  handleFreshBooksConvert,
  handleFreshBooksDisconnect,
  handleFreshBooksInvoiceGet,
  handleFreshBooksInvoicesList,
  handleFreshBooksStatus,
  listFreshBooksInvoices,
  readSessionCookie,
  verifyOAuthState,
} from "../src/integrations/freshbooks";
import { renderFreshBooksIntegrationPage } from "../src/ui/freshbooks";

const ORIGIN = "https://clearinvoice.pistacks.com";

const TEST_ENV = {
  FRESHBOOKS_CLIENT_ID: "fb_client_test_123",
  FRESHBOOKS_CLIENT_SECRET: "fb_secret_test_super_secret_456",
  FRESHBOOKS_REDIRECT_URI: `${ORIGIN}/api/integrations/freshbooks/callback`,
} as unknown as Env;

const SAMPLE_FB_INVOICE = {
  invoiceid: 4206,
  invoice_number: "FB-2026-4206",
  po_number: "PO-2026-82",
  create_date: "2026-12-14",
  due_date: "2027-01-13",
  currency_code: "EUR",
  organization: "Fiktiv Medien GmbH",
  street: "Beispielweg 6",
  city: "Musterstadt",
  code: "10115",
  country: "Germany",
  vat_number: "DE123456789",
  email: "accounts@fiktiv-medien.example",
  terms: "Net 30 days",
  v3_status: "sent",
  amount: { amount: "842.40", code: "EUR" },
  paid: { amount: "0.00", code: "EUR" },
  lines: [
    {
      lineid: 1,
      type: 0,
      name: "Designberatung",
      description: "Markenstrategie und Konzept pro Stunde",
      qty: "5",
      unit_cost: { amount: "120.00", code: "EUR" },
      amount: { amount: "600.00", code: "EUR" },
      taxName1: "USt",
      taxAmount1: "19",
    },
    {
      lineid: 2,
      type: 0,
      name: "Fachpublikation Typografie",
      description: "E-Book, Einzellizenz",
      qty: "1",
      unit_cost: { amount: "120.00", code: "EUR" },
      amount: { amount: "120.00", code: "EUR" },
      taxName1: "USt",
      taxAmount1: "7",
    },
  ],
};

function extractCookiePair(headers: Headers, cookieName: string): string {
  const setCookies =
    typeof (headers as any).getSetCookie === "function"
      ? (headers as any).getSetCookie()
      : [headers.get("Set-Cookie") || ""];
  for (const raw of setCookies) {
    const pair = String(raw).split(";")[0]?.trim() || "";
    if (pair.startsWith(`${cookieName}=`)) return pair;
  }
  return "";
}

function createMockFreshBooksFetcher(overrides?: {
  tokenStatus?: number;
  invoicesStatus?: number;
  invoiceStatus?: number;
  refreshedAccessToken?: string;
}): { fetcher: FetchLike; calls: Array<{ url: string; method: string; auth?: string; userAgent?: string; body?: any }> } {
  const calls: Array<{ url: string; method: string; auth?: string; userAgent?: string; body?: any }> = [];
  const fetcher: FetchLike = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method || "GET";
    const hdrs = new Headers(init?.headers);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({
      url,
      method,
      auth: hdrs.get("Authorization") || undefined,
      userAgent: hdrs.get("User-Agent") || undefined,
      body,
    });

    if (url === "https://api.freshbooks.com/auth/oauth/token") {
      if (overrides?.tokenStatus && overrides.tokenStatus >= 400) {
        return Response.json(
          { error: "invalid_grant", error_description: "Authorization code expired" },
          { status: overrides.tokenStatus }
        );
      }
      if (body?.grant_type === "refresh_token") {
        return Response.json({
          access_token: overrides?.refreshedAccessToken || "fb_access_refreshed_999",
          refresh_token: "fb_refresh_rotated_999",
          expires_in: 43200,
          token_type: "Bearer",
        });
      }
      return Response.json({
        access_token: "fb_access_initial_123",
        refresh_token: "fb_refresh_initial_456",
        expires_in: 43200,
        token_type: "Bearer",
      });
    }

    if (url === "https://api.freshbooks.com/auth/api/v1/users/me") {
      return Response.json({
        response: {
          id: 9001,
          email: "billing@kreativstudio.example",
          first_name: "Hannah",
          last_name: "Weber",
          business_memberships: [
            {
              id: 77,
              role: "owner",
              business: {
                id: 5501,
                name: "Kreativstudio Weber GmbH",
                account_id: "E1234X",
                active: true,
                address: {
                  street: "Musterweg 1",
                  city: "Berlin",
                  postal_code: "10115",
                  country: "Germany",
                },
              },
            },
          ],
        },
      });
    }

    if (url.startsWith("https://api.freshbooks.com/accounting/account/E1234X/invoices/invoices?")) {
      if (overrides?.invoicesStatus && overrides.invoicesStatus >= 400) {
        return Response.json(
          { response: { errors: [{ message: "Insufficient scope: user:invoices:read" }] } },
          { status: overrides.invoicesStatus }
        );
      }
      return Response.json({
        response: {
          result: {
            page: 1,
            pages: 1,
            per_page: 20,
            total: 1,
            invoices: [SAMPLE_FB_INVOICE],
          },
        },
      });
    }

    if (url.startsWith("https://api.freshbooks.com/accounting/account/E1234X/invoices/invoices/4206")) {
      if (overrides?.invoiceStatus && overrides.invoiceStatus >= 400) {
        return Response.json(
          { response: { errors: [{ message: "Invoice not found" }] } },
          { status: overrides.invoiceStatus }
        );
      }
      return Response.json({
        response: {
          result: {
            invoice: SAMPLE_FB_INVOICE,
          },
        },
      });
    }

    return Response.json({ error: "not_found" }, { status: 404 });
  };

  return { fetcher, calls };
}

describe("FreshBooks JSON -> EN 16931 mapping", () => {
  it("maps raw FreshBooks API invoice envelope with mixed VAT rates, hourly units, and PO separation", async () => {
    const res = await mapMessyInputToEn16931(
      { response: { result: { invoice: SAMPLE_FB_INVOICE } } },
      { profile: "XRECHNUNG", allowAi: false }
    );
    expect(res.sourceKind).toBe("freshbooks-json");
    expect(res.invoice.invoiceNumber).toBe("FB-2026-4206");
    expect(res.invoice.issueDate).toBe("2026-12-14");
    expect(res.invoice.dueDate).toBe("2027-01-13");
    expect(res.invoice.orderReference).toBe("PO-2026-82");
    expect(res.invoice.buyerReference).toBeUndefined();
    expect(res.invoice.currencyCode).toBe("EUR");
    expect(res.invoice.buyer.name).toBe("Fiktiv Medien GmbH");
    expect(res.invoice.buyer.vatId).toBe("DE123456789");
    expect(res.invoice.buyer.address.countryCode).toBe("DE");
    expect(res.invoice.lines[0]).toMatchObject({ unitCode: "HUR", quantity: 5, unitPrice: 120, taxPercent: 19 });
    expect(res.invoice.lines[1]).toMatchObject({ unitCode: "C62", quantity: 1, unitPrice: 120, taxPercent: 7 });
    expect(res.invoice.taxBreakdown).toMatchObject([
      { taxPercent: 19, taxableAmount: 600, taxAmount: 114 },
      { taxPercent: 7, taxableAmount: 120, taxAmount: 8.4 },
    ]);
    expect(res.invoice.totals.taxInclusiveAmount).toBe(842.4);
    // Must never fabricate missing seller VAT or IBAN
    expect(res.invoice.seller.vatId).toBeUndefined();
    expect(res.invoice.payment.iban).toBeUndefined();
  });

  it("produces 0 EN 16931 XRechnung errors when enriched with FreshBooks business profile and EU seller fields", async () => {
    const payload = buildFreshBooksMappingPayload(
      SAMPLE_FB_INVOICE,
      {
        businessName: "Kreativstudio Weber GmbH",
        userEmail: "billing@kreativstudio.example",
        userName: "Hannah Weber",
        businessAddress: { line1: "Musterweg 1", city: "Berlin", postalCode: "10115", country: "Germany" },
      },
      {
        seller: { vatId: "DE987654321", phone: "+49 30 5550199" },
        iban: "DE89370400440532013000",
        buyerReference: buildValidLeitwegId("991", "4206"),
        actualDeliveryDate: "2026-12-11",
      }
    );
    const res = await mapMessyInputToEn16931(payload, { profile: "XRECHNUNG", allowAi: false });
    expect(res.sourceKind).toBe("freshbooks-json");
    expect(res.validation.valid).toBe(true);
    expect(res.validation.errors).toEqual([]);
    expect(res.invoice.totals.payableAmount).toBe(842.4);
  });
});

describe("FreshBooks OAuth2 CSRF state validation & unconfigured graceful degradation", () => {
  it("reports unconfigured state cleanly without leaking env vars, Cloudflare instructions, or raw OAuth details", async () => {
    const statusRes = await exports.default.fetch(`${ORIGIN}/api/integrations/freshbooks/status`);
    expect(statusRes.status).toBe(200);
    const statusBody = (await statusRes.json()) as any;
    expect(statusBody).toEqual({
      configured: false,
      connected: false,
      status: "pending_review",
    });
    const statusText = JSON.stringify(statusBody);
    expect(statusText).not.toContain("FRESHBOOKS_CLIENT_ID");
    expect(statusText).not.toContain("FRESHBOOKS_CLIENT_SECRET");
    expect(statusText).not.toContain("missing");
    expect(statusText).not.toContain("redirectUri");
    expect(statusText).not.toContain("user:profile:read");
    expect(statusText).not.toContain("user:invoices:read");

    const authJson = await exports.default.fetch(`${ORIGIN}/api/integrations/freshbooks/authorize`, {
      headers: { Accept: "application/json" },
    });
    expect(authJson.status).toBe(503);
    const authJsonBody = (await authJson.json()) as any;
    expect(authJsonBody).toMatchObject({
      ok: false,
      error: "FRESHBOOKS_NOT_CONFIGURED",
      status: "pending_review",
    });
    expect(JSON.stringify(authJsonBody)).not.toContain("FRESHBOOKS_CLIENT_ID");
    expect(JSON.stringify(authJsonBody)).not.toContain("FRESHBOOKS_CLIENT_SECRET");
    expect(JSON.stringify(authJsonBody)).not.toContain("redirectUri");

    const authHtml = await exports.default.fetch(`${ORIGIN}/api/integrations/freshbooks/authorize`, {
      redirect: "manual",
    });
    expect(authHtml.status).toBe(302);
    expect(authHtml.headers.get("Location")).toBe(`${ORIGIN}/integrations/freshbooks?error=not_configured`);

    const pageRes = await exports.default.fetch(`${ORIGIN}/integrations/freshbooks`);
    expect(pageRes.status).toBe(200);
    const html = await pageRes.text();
    expect(html).toContain("Check FreshBooks invoices for EU buyers");
    expect(html).toContain("https://www.freshbooks.com");
    expect(html).toContain("Direct sign-in is unavailable");
    expect(html).toContain("/samples/freshbooks");
    expect(html).toContain('href="/"');
    expect(html).toContain("mailto:nitin@pistacks.com");

    expect(html).toContain("read-only access to your business profile and invoices");
    expect(html).not.toContain("FRESHBOOKS_CLIENT_ID");
    expect(html).not.toContain("FRESHBOOKS_CLIENT_SECRET");
    expect(html).not.toContain("Cloudflare Workers");
    expect(html).not.toContain("Missing environment variables");
    expect(html).not.toContain("OAuth setup required");
    expect(html).not.toContain("/api/integrations/freshbooks/callback");
    expect(html).not.toContain("/api/integrations/freshbooks/authorize");
    expect(html).not.toContain("user:profile:read");
    expect(html).not.toContain("user:invoices:read");
    expect(html).not.toMatch(/\b(alert|confirm|prompt)\s*\(/);

    const noticePageRes = await exports.default.fetch(
      `${ORIGIN}/integrations/freshbooks?error=not_configured`
    );
    expect(noticePageRes.status).toBe(200);
    const noticeHtml = await noticePageRes.text();
    expect(noticeHtml).toContain("FreshBooks sign-in is unavailable");
    expect(noticeHtml).not.toContain("Cloudflare");
    expect(noticeHtml).not.toContain("secrets");

    // Configured-but-disconnected state keeps the live OAuth sign-in link without leaking raw scopes
    const readyHtml = renderFreshBooksIntegrationPage({
      origin: ORIGIN,
      config: {
        configured: true,
        missing: [],
        clientId: TEST_ENV.FRESHBOOKS_CLIENT_ID!,
        clientSecret: TEST_ENV.FRESHBOOKS_CLIENT_SECRET!,
        redirectUri: TEST_ENV.FRESHBOOKS_REDIRECT_URI!,
      },
      session: null,
    });
    expect(readyHtml).toContain('href="/api/integrations/freshbooks/authorize"');
    expect(readyHtml).toContain("Connect FreshBooks account");
    for (const page of [html, noticeHtml, readyHtml]) {
      expect(page).toContain('href="/checkout/pack19">25-invoice pack · $19 one-time');
      expect(page).toContain('href="/billing/wise"');
      expect(page).not.toMatch(/workbench|deterministic|co-pilot|non-summing|evidence graph|discrepancy sheet|App Store review|\$49/i);
    }
    expect(readyHtml).not.toContain("user:profile:read");
    expect(readyHtml).not.toContain("user:invoices:read");
  });

  it("issues signed HttpOnly state cookie and rejects missing, mismatched, forged, and expired OAuth states", async () => {
    const secret = TEST_ENV.FRESHBOOKS_CLIENT_SECRET!;
    const now = Date.now();
    const { state, cookie } = await createOAuthState(secret, true, now);
    expect(cookie).toContain(`${FRESHBOOKS_STATE_COOKIE}=`);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("SameSite=Lax");

    const cookiePair = cookie.split(";")[0];
    expect(await verifyOAuthState(state, cookiePair, secret, now + 5_000)).toEqual({ ok: true });

    // Missing state param
    expect((await verifyOAuthState(null, cookiePair, secret, now + 5_000)).ok).toBe(false);
    // Missing cookie
    expect((await verifyOAuthState(state, null, secret, now + 5_000)).ok).toBe(false);
    // Mismatched state param
    const otherState = "0".repeat(32);
    expect((await verifyOAuthState(otherState, cookiePair, secret, now + 5_000)).ok).toBe(false);
    // Tampered signature
    const tamperedCookie = cookiePair.slice(0, -4) + "AAAA";
    expect((await verifyOAuthState(state, tamperedCookie, secret, now + 5_000)).ok).toBe(false);
    // Expired (> 10 minutes)
    expect((await verifyOAuthState(state, cookiePair, secret, now + 601_000)).ok).toBe(false);

    // Callback rejects CSRF mismatch with 400 and clears cookie
    const badCb = await handleFreshBooksCallback(
      new Request(`${ORIGIN}/api/integrations/freshbooks/callback?code=abc&state=${otherState}`, {
        headers: { Cookie: cookiePair },
      }),
      TEST_ENV
    );
    expect(badCb.status).toBe(400);
    expect((await badCb.json()) as any).toMatchObject({ error: "OAUTH_STATE_MISMATCH" });
    expect(badCb.headers.get("Set-Cookie")).toContain("Max-Age=0");
  });

  it("checks state on OAuth denial and keeps provider error text out of redirects", async () => {
    const url = TEST_ENV.FRESHBOOKS_REDIRECT_URI + "?error=access_denied&error_description=private";
    const invalid = await handleFreshBooksCallback(new Request(url), TEST_ENV);
    expect(invalid.status).toBe(400);
    expect(invalid.headers.has("Location")).toBe(false);
    const { state, cookie } = await createOAuthState(TEST_ENV.FRESHBOOKS_CLIENT_SECRET!, true);
    const cb = await handleFreshBooksCallback(
      new Request(url + "&state=" + state, { headers: { Cookie: cookie.split(";")[0] } }),
      TEST_ENV
    );
    expect(cb.status).toBe(302);
    expect(cb.headers.get("Location")).toBe(`${ORIGIN}/integrations/freshbooks?error=Connection%20cancelled.`);
    expect(cb.headers.get("Set-Cookie")).toContain("Max-Age=0");
  });

  it("requires a new OAuth flow after throttling and holds authorization until the cooldown ends", async () => {
    const { state, cookie } = await createOAuthState(TEST_ENV.FRESHBOOKS_CLIENT_SECRET!, true);
    const cb = await handleFreshBooksCallback(
      new Request(TEST_ENV.FRESHBOOKS_REDIRECT_URI + "?code=test&state=" + state, {
        headers: { Cookie: cookie.split(";")[0] },
      }),
      TEST_ENV,
      async () => new Response(null, { status: 429 })
    );
    expect(cb.status).toBe(429);
    expect(await cb.text()).toContain("connect again after 60 seconds");
    expect(cb.headers.get("Set-Cookie")).toContain("Max-Age=0");
    const auth = await handleFreshBooksAuthorize(
      new Request(ORIGIN + "/api/integrations/freshbooks/authorize", {
        headers: { Cookie: extractCookiePair(cb.headers, "fb_retry_after") },
      }),
      TEST_ENV
    );
    expect(auth.status).toBe(429);
    expect(auth.headers.has("Location")).toBe(false);
  });

  it("rejects expired sessions and pauses refresh on 429 without logging out", async () => {
    const secret = TEST_ENV.FRESHBOOKS_CLIENT_SECRET!;
    const session = {
      accessToken: "expired", refreshToken: "refresh", expiresAt: Date.now() - 1,
      accountId: "A123", businessName: "Example", userEmail: "test@example.org",
      connectedAt: new Date(Date.now() - 43_201_000).toISOString(),
    };
    expect(await readSessionCookie(await createSessionCookie(session, secret, true), secret)).toBeNull();
    session.connectedAt = new Date().toISOString();
    const cookie = (await createSessionCookie(session, secret, true)).split(";")[0];
    let calls = 0;
    const list = (Cookie: string) => handleFreshBooksInvoicesList(
      new Request(ORIGIN + "/api/integrations/freshbooks/invoices", { headers: { Cookie } }),
      TEST_ENV,
      async () => {
        calls++;
        return new Response(null, { status: 429, headers: { "Retry-After": "30" } });
      }
    );
    const response = await list(cookie);
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("30");
    expect(response.headers.get("Set-Cookie")).not.toContain(FRESHBOOKS_SESSION_COOKIE);
    const cooldown = extractCookiePair(response.headers, "fb_retry_after");
    expect((await list(cookie + "; " + cooldown)).status).toBe(429);
    expect(calls).toBe(1);
  });
});

describe("FreshBooks end-to-end OAuth flow, live invoice fetch, compilation & error handling", () => {
  it("completes authorize -> callback -> status -> list -> get -> convert (JSON/UBL/CII/PDF) -> disconnect", async () => {
    const { fetcher, calls } = createMockFreshBooksFetcher();

    // 1. Authorize
    const authRes = await handleFreshBooksAuthorize(
      new Request(`${ORIGIN}/api/integrations/freshbooks/authorize`),
      TEST_ENV
    );
    expect(authRes.status).toBe(302);
    const loc = new URL(authRes.headers.get("Location")!);
    expect(`${loc.origin}${loc.pathname}`).toBe(FRESHBOOKS_AUTHORIZE_URL);
    expect(loc.searchParams.get("client_id")).toBe(TEST_ENV.FRESHBOOKS_CLIENT_ID);
    expect(loc.searchParams.get("redirect_uri")).toBe(TEST_ENV.FRESHBOOKS_REDIRECT_URI);
    expect(loc.searchParams.get("response_type")).toBe("code");
    expect(loc.searchParams.get("scope")).toBe("user:profile:read user:invoices:read");
    const state = loc.searchParams.get("state")!;
    const stateCookie = extractCookiePair(authRes.headers, FRESHBOOKS_STATE_COOKIE);
    expect(stateCookie).toBeTruthy();

    // 2. Callback exchanges code + fetches /users/me + encrypts session cookie
    const cbRes = await handleFreshBooksCallback(
      new Request(`${ORIGIN}/api/integrations/freshbooks/callback?code=auth_code_789&state=${state}`, {
        headers: { Cookie: stateCookie },
      }),
      TEST_ENV,
      fetcher
    );
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.get("Location")).toBe(`${ORIGIN}/integrations/freshbooks?connected=1`);
    const sessionCookie = extractCookiePair(cbRes.headers, FRESHBOOKS_SESSION_COOKIE);
    expect(sessionCookie).toBeTruthy();
    // Ensure raw access token is NOT stored in plaintext inside the cookie
    expect(sessionCookie).not.toContain("fb_access_initial_123");

    // 3. Status endpoint returns account metadata without leaking tokens
    const statusRes = await handleFreshBooksStatus(
      new Request(`${ORIGIN}/api/integrations/freshbooks/status`, {
        headers: { Cookie: sessionCookie },
      }),
      TEST_ENV
    );
    const statusJson = (await statusRes.json()) as any;
    expect(statusJson).toMatchObject({
      configured: true,
      connected: true,
      status: "ready",
      account: {
        accountId: "E1234X",
        businessName: "Kreativstudio Weber GmbH",
        userEmail: "billing@kreativstudio.example",
      },
    });
    expect(JSON.stringify(statusJson)).not.toContain("fb_access_initial_123");
    expect(JSON.stringify(statusJson)).not.toContain("redirectUri");
    expect(JSON.stringify(statusJson)).not.toContain("user:profile:read");

    // 4. Connected HTML page renders workspace without native popups
    const session = await readSessionCookie(sessionCookie, TEST_ENV.FRESHBOOKS_CLIENT_SECRET!);
    const html = renderFreshBooksIntegrationPage({
      origin: ORIGIN,
      config: {
        configured: true,
        missing: [],
        clientId: TEST_ENV.FRESHBOOKS_CLIENT_ID!,
        clientSecret: TEST_ENV.FRESHBOOKS_CLIENT_SECRET!,
        redirectUri: TEST_ENV.FRESHBOOKS_REDIRECT_URI!,
      },
      session,
      connectedNotice: true,
    });
    expect(html).toContain("Kreativstudio Weber GmbH");
    expect(html).toContain("FreshBooks invoices");
    expect(html).not.toMatch(/\b(alert|confirm|prompt)\s*\(/);

    // 5. List live invoices
    const listRes = await handleFreshBooksInvoicesList(
      new Request(`${ORIGIN}/api/integrations/freshbooks/invoices?page=1&per_page=10`, {
        headers: { Cookie: sessionCookie },
      }),
      TEST_ENV,
      fetcher
    );
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as any;
    expect(listJson.invoices).toHaveLength(1);
    expect(listJson.invoices[0]).toMatchObject({
      invoiceid: 4206,
      invoiceNumber: "FB-2026-4206",
      organization: "Fiktiv Medien GmbH",
      amount: "842.40",
      currencyCode: "EUR",
      lineCount: 2,
    });

    // 6. Fetch single invoice mapped to EN 16931
    const singleRes = await handleFreshBooksInvoiceGet(
      new Request(`${ORIGIN}/api/integrations/freshbooks/invoices/4206?profile=XRECHNUNG`, {
        headers: { Cookie: sessionCookie },
      }),
      TEST_ENV,
      "4206",
      fetcher
    );
    expect(singleRes.status).toBe(200);
    const singleJson = (await singleRes.json()) as any;
    expect(singleJson.sourceKind).toBe("freshbooks-json");
    expect(singleJson.invoice.seller.name).toBe("Kreativstudio Weber GmbH");

    // 7. Convert without required XRechnung seller VAT / Leitweg-ID returns 422 with gaps
    const invalidCompile = await handleFreshBooksConvert(
      new Request(`${ORIGIN}/api/integrations/freshbooks/convert`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: sessionCookie },
        body: JSON.stringify({ invoiceId: 4206, profile: "XRECHNUNG", format: "ubl" }),
      }),
      TEST_ENV,
      fetcher
    );
    expect(invalidCompile.status).toBe(422);
    expect((await invalidCompile.json()) as any).toMatchObject({
      ok: false,
      error: "EN16931_VALIDATION_FAILED",
    });

    // 8. Convert with supplemental EU seller fields compiles UBL XML, CII XML, and Factur-X PDF/A-3
    const validOverrides = {
      invoiceId: 4206,
      seller: { vatId: "DE987654321", phone: "+49 30 5550199" },
      iban: "DE89370400440532013000",
      buyerReference: buildValidLeitwegId("991", "4206"),
      actualDeliveryDate: "2026-12-11",
    };

    const ublRes = await handleFreshBooksConvert(
      new Request(`${ORIGIN}/api/integrations/freshbooks/convert`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: sessionCookie },
        body: JSON.stringify({ ...validOverrides, profile: "XRECHNUNG", format: "ubl" }),
      }),
      TEST_ENV,
      fetcher
    );
    expect(ublRes.status).toBe(200);
    expect(ublRes.headers.get("Content-Type")).toContain("application/xml");
    const ublXml = await ublRes.text();
    expect(ublXml).toContain("FB-2026-4206");
    expect(ublXml).toContain("DE987654321");

    const ciiRes = await handleFreshBooksConvert(
      new Request(`${ORIGIN}/api/integrations/freshbooks/convert`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: sessionCookie },
        body: JSON.stringify({ ...validOverrides, profile: "XRECHNUNG", format: "cii" }),
      }),
      TEST_ENV,
      fetcher
    );
    expect(ciiRes.status).toBe(200);
    expect(await ciiRes.text()).toContain("CrossIndustryInvoice");

    const pdfRes = await handleFreshBooksConvert(
      new Request(`${ORIGIN}/api/integrations/freshbooks/convert`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: sessionCookie },
        body: JSON.stringify({ ...validOverrides, profile: "FACTUR-X", format: "facturx-pdf" }),
      }),
      TEST_ENV,
      fetcher
    );
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get("Content-Type")).toBe("application/pdf");
    const pdfBytes = new Uint8Array(await pdfRes.arrayBuffer());
    expect(new TextDecoder().decode(pdfBytes.subarray(0, 5))).toBe("%PDF-");

    // 9. Disconnect clears session cookies
    const discRes = handleFreshBooksDisconnect(
      new Request(`${ORIGIN}/api/integrations/freshbooks/disconnect`, { method: "POST" })
    );
    expect(discRes.status).toBe(200);
    expect(await discRes.json()).toEqual({ ok: true, connected: false });
    expect(calls.length).toBeGreaterThanOrEqual(6);
  });

  it("rotates expired access tokens automatically via refresh_token and surfaces upstream API errors cleanly", async () => {
    const expiredSession: FreshBooksSession = {
      accessToken: "fb_expired_token",
      refreshToken: "fb_refresh_valid_1",
      expiresAt: Date.now() - 10_000,
      accountId: "E1234X",
      businessName: "Kreativstudio Weber GmbH",
      userEmail: "billing@kreativstudio.example",
      connectedAt: new Date().toISOString(),
    };
    const expiredCookie = (
      await createSessionCookie(expiredSession, TEST_ENV.FRESHBOOKS_CLIENT_SECRET!, true)
    ).split(";")[0];

    const { fetcher, calls } = createMockFreshBooksFetcher({
      refreshedAccessToken: "fb_access_rotated_777",
    });

    const listRes = await handleFreshBooksInvoicesList(
      new Request(`${ORIGIN}/api/integrations/freshbooks/invoices`, {
        headers: { Cookie: expiredCookie },
      }),
      TEST_ENV,
      fetcher
    );
    expect(listRes.status).toBe(200);
    expect(calls[0].url).toBe("https://api.freshbooks.com/auth/oauth/token");
    expect(calls[0].body.grant_type).toBe("refresh_token");
    expect(calls[1].auth).toBe("Bearer fb_access_rotated_777");
    const rotatedCookie = extractCookiePair(listRes.headers, FRESHBOOKS_SESSION_COOKIE);
    expect(rotatedCookie).toBeTruthy();

    // Upstream 403 error is returned cleanly
    const { fetcher: forbiddenFetcher } = createMockFreshBooksFetcher({ invoicesStatus: 403 });
    const errRes = await handleFreshBooksInvoicesList(
      new Request(`${ORIGIN}/api/integrations/freshbooks/invoices`, {
        headers: { Cookie: rotatedCookie },
      }),
      TEST_ENV,
      forbiddenFetcher
    );
    expect(errRes.status).toBe(403);
    expect((await errRes.json()) as any).toMatchObject({
      ok: false,
      error: "FRESHBOOKS_INVOICES_FETCH_FAILED",
    });

    // Rejects non-numeric invoice IDs and unauthenticated requests
    const badId = await handleFreshBooksInvoiceGet(
      new Request(`${ORIGIN}/api/integrations/freshbooks/invoices/not-a-number`, {
        headers: { Cookie: rotatedCookie },
      }),
      TEST_ENV,
      "not-a-number",
      fetcher
    );
    expect(badId.status).toBe(400);
    expect((await badId.json()) as any).toMatchObject({ error: "INVALID_INVOICE_ID" });

    const unauth = await handleFreshBooksInvoicesList(
      new Request(`${ORIGIN}/api/integrations/freshbooks/invoices`),
      TEST_ENV,
      fetcher
    );
    expect(unauth.status).toBe(401);
    expect((await unauth.json()) as any).toMatchObject({ error: "FRESHBOOKS_NOT_CONNECTED" });

    // Rejects path-traversal accountId in session cookies and API URL construction
    const traversalSession: FreshBooksSession = {
      ...expiredSession,
      expiresAt: Date.now() + 600_000,
      accountId: "..",
    };
    const traversalCookie = (
      await createSessionCookie(traversalSession, TEST_ENV.FRESHBOOKS_CLIENT_SECRET!, true)
    ).split(";")[0];
    expect(await readSessionCookie(traversalCookie, TEST_ENV.FRESHBOOKS_CLIENT_SECRET!)).toBeNull();
    await expect(listFreshBooksInvoices(traversalSession, {}, fetcher)).rejects.toMatchObject({
      status: 400,
      code: "INVALID_ACCOUNT_ID",
    });

    // Upstream 401 (revoked token in FreshBooks settings) clears fb_session cookie cleanly
    expect(FRESHBOOKS_AUTHORIZE_URL).toBe("https://auth.freshbooks.com/oauth/authorize");
    expect(calls.every((c) => c.userAgent?.startsWith("ClearInvoice-EU/"))).toBe(true);
    const { fetcher: revokedFetcher } = createMockFreshBooksFetcher({ invoicesStatus: 401 });
    const revokedRes = await handleFreshBooksInvoicesList(
      new Request(`${ORIGIN}/api/integrations/freshbooks/invoices`, {
        headers: { Cookie: rotatedCookie },
      }),
      TEST_ENV,
      revokedFetcher
    );
    expect(revokedRes.status).toBe(401);
    expect((await revokedRes.json()) as any).toMatchObject({
      ok: false,
      error: "FRESHBOOKS_INVOICES_FETCH_FAILED",
    });
    expect(revokedRes.headers.get("Set-Cookie")).toContain(`${FRESHBOOKS_SESSION_COOKIE}=;`);
    expect(revokedRes.headers.get("Set-Cookie")).toContain("Max-Age=0");
    // Refresh failure (401 from token endpoint) also clears fb_session
    const { fetcher: failedRefreshFetcher } = createMockFreshBooksFetcher({ tokenStatus: 400 });
    const failedRefreshRes = await handleFreshBooksInvoiceGet(
      new Request(`${ORIGIN}/api/integrations/freshbooks/invoices/4206`, {
        headers: { Cookie: expiredCookie },
      }),
      TEST_ENV,
      "4206",
      failedRefreshFetcher
    );
    expect(failedRefreshRes.status).toBe(401);
    expect(failedRefreshRes.headers.get("Set-Cookie")).toContain("Max-Age=0");
    // Unauthenticated 401 (no cookie) does not emit a clear cookie
    expect(unauth.headers.get("Set-Cookie")).toBeNull();
  });
});
