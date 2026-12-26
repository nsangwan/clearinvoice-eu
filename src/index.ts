import { PDFDict, PDFDocument, PDFName } from "pdf-lib";
import { readTextInvoice, scanPdfAdmission } from "./engine/text-pdf";
import { parseCsvBatch } from "./engine/csv";
import { computeInvoiceContentHash, executeControlledCompile, type CompileFormat } from "./engine/compile-service";
import { buildValidationReportData, renderValidationReportHtml } from "./engine/report";
import { InvoiceAgent, signIntakeToken } from "./agent/invoice-agent";
import { captureRun, priceFeedback } from "./evals";
import { repairHint, invoiceRepairHint } from "./repair";
import { invoiceNumberOf, normalizeInvoiceAliases } from "./engine/normalize";
import {
  EN16931Invoice,
  InvoiceProfile,
  compileCiiXml,
  compileFacturXPdf,
  readEmbeddedInvoice,
  compileUblXml,
  explainSchematronError,
  normalizeCountryCode,
  normalizeUnitCode,
  recalculateInvoiceTotals,
  validateInvoice,
  validateXmlRoundTrip,
} from "./engine";
import {
  SAMPLE_BROKEN_XRECHNUNG_XML,
  SAMPLE_SHOPIFY_B2B_ORDER_JSON,
  SAMPLE_STRIPE_INVOICE_JSON,
  mapMessyInputToEn16931,
  validatePdfDraft,
  steerInvoice,
} from "./ai";
import {
  BillingLedgerDO,
  QuotaCheckResult,
  EntitlementPayload,
  deriveAnonymousWorkspaceId,
  generateWorkspaceId,
  sha256Hex,
  parseApiKeyWorkspace,
} from "./billing/ledger-do";
import {
  buildPaymentRequiredResponse,
  parseWebhookEntitlement,
  verifyWebhookHmac,
} from "./billing/webhooks";
import { POLAR_PRODUCT_ID, validatePolarLicense } from "./billing/polar";
import { handleMcpGetDiscovery, handleMcpPostJsonRpc } from "./mcp/server";
import {
  CLEARINVOICE_CANONICAL_ORIGIN,
  CLEARINVOICE_INDEXNOW_KEY,
  buildMcpRegistryManifest,
  buildMcpServerCard,
  renderLlmsFullTxt,
  renderLlmsTxt,
  renderRobotsTxt,
  renderSitemapXml,
} from "./distribution";
import { renderWorkbenchPage } from "./ui/workbench";
import {
  renderDocsPage,
  renderPrivacyPage,
  renderSupportPage,
  renderTermsPage,
} from "./ui/pages";
import {
  renderDeERechnungGeneratorPage,
  renderFacturXValidatorPage,
  renderWhiteLabelPage,
  renderSamplesPage,
  renderPricingPage,
  renderShopifyToZugferdPage,
  renderDiagnosticPage,
  renderStripeToXrechnungPage,
} from "./ui/seo-pages";
import { handleIntake, packages } from "./setup";
import { checkout, PRO_URL } from "./checkout";
import { handleGetConfig, handleIntent, handleLead, readBoundedBody } from "./conversion";
import { renderSetup } from "./ui/setup";
import {
  getFreshBooksConfig,
  handleFreshBooksAuthorize,
  handleFreshBooksCallback,
  handleFreshBooksConvert,
  handleFreshBooksDisconnect,
  handleFreshBooksInvoiceGet,
  handleFreshBooksInvoicesList,
  handleFreshBooksStatus,
  readSessionCookie,
} from "./integrations/freshbooks";
import { renderFreshBooksIntegrationPage } from "./ui/freshbooks";
import {
  CLOCKIFY_ICON_SVG,
  CLOCKIFY_PUBLIC_ASSET_HEADERS,
  SAMPLE_CLOCKIFY_GERMAN_AGENCY_INVOICE,
  buildClockifyManifest,
  handleClockifyInvoices,
  handleClockifyLifecycle,
} from "./integrations/clockify";
import { renderClockifySidebarPage } from "./ui/clockify-sidebar";
import { OPS_APP, emitOps, sanitizeOpsMessage, shouldSkipOpsFetch, validPaymentEvidence } from "./opsTelemetry";
import { partnerSpec, renderPartners } from "./ui/partners";
import { CLEARINVOICE_ICON_PATH, CLEARINVOICE_ICON_SVG } from "./ui/icon";

export { BillingLedgerDO, InvoiceAgent };

function chatSessionCookie(request: Request): string | undefined {
  return request.headers.get("Cookie")?.match(/(?:^|;\s*)ci_chat_session=([a-f0-9]{64})(?:;|$)/)?.[1];
}

function isAllowedAppOrigin(originHeader: string | null, requestUrl: URL): boolean {
  if (!originHeader) return false;
  try {
    const parsed = new URL(originHeader);
    if (parsed.origin === requestUrl.origin) return true;
    const allowedOrigins = new Set([
      "https://clearinvoice.pistacks.com",
      "https://clearinvoice.preps.in",
    ]);
    return allowedOrigins.has(parsed.origin);
  } catch {
    return false;
  }
}

function isSameOriginMutation(request: Request, requestUrl: URL): boolean {
  const originHeader = request.headers.get("Origin");
  if (originHeader) return isAllowedAppOrigin(originHeader, requestUrl);
  const secFetchSite = request.headers.get("Sec-Fetch-Site");
  if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
    return false;
  }
  return true;
}

async function readBoundedBinary(request: Request, maxBytes: number): Promise<Uint8Array | null> {
  const contentLength = Number(request.headers.get("Content-Length") || "0");
  if (Number.isFinite(contentLength) && contentLength > maxBytes) return null;
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

async function resolveChatOwner(request: Request, env: Env): Promise<{
  ownerHash: string;
  workspaceId: string;
} | null> {
  const sess = chatSessionCookie(request);
  const rawKey = extractRawApiKey(request);
  let verifiedWorkspaceId: string | null = null;
  if (rawKey) {
    const parsed = parseApiKeyWorkspace(rawKey);
    if (!parsed) return null;
    const stub = env.BILLING_LEDGER.getByName(parsed.workspaceId);
    const check = await stub.verifyAndConsume({
      workspaceId: parsed.workspaceId,
      rawApiKey: rawKey,
      operation: "chat:auth",
      units: 0,
    });
    if (!check.authenticated) return null;
    verifiedWorkspaceId = parsed.workspaceId;
  }
  // Browser sessions ALWAYS bind ownerHash to the HttpOnly ci_chat_session cookie so REST and WebSocket
  // resolve the exact same owner identity even when an API key is active in localStorage!
  if (sess) {
    const workspaceId = verifiedWorkspaceId ?? (await resolveTenantAndStub(request, env)).workspaceId;
    return {
      ownerHash: await sha256Hex(`sess:${sess}`),
      workspaceId,
    };
  }
  if (verifiedWorkspaceId) {
    return {
      ownerHash: await sha256Hex(`ws:${verifiedWorkspaceId}`),
      workspaceId: verifiedWorkspaceId,
    };
  }
  return null;
}

const CORS_HEADERS: Readonly<Record<string, string>> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-API-Key, X-Workspace-Id, X-Polar-License-Key, X-PiStack-Sample, Mcp-Session-Id",
  "Access-Control-Expose-Headers":
    "X-Quota-Limit, X-Quota-Remaining, X-Workspace-Id, Content-Disposition",
};

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) {
    if (!headers.has(k)) headers.set(k, v);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function htmlResponse(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
    },
  });
}

// Purchases belong to a private browser or authenticated workspace. Free anonymous usage shares an IP allowance.
function browserId(request: Request) {
  return request.headers.get("Cookie")?.match(/(?:^|;\s*)ci_browser=([a-f0-9]{32})(?:;|$)/)?.[1];
}

function extractRawApiKey(request: Request): string | undefined {
  const auth = request.headers.get("Authorization")?.trim();
  if (auth && /^Bearer\s+/i.test(auth)) {
    const token = auth.replace(/^Bearer\s+/i, "").trim();
    if (token) return token;
  }
  const xKey = request.headers.get("X-API-Key")?.trim();
  if (xKey) return xKey;
  return request.headers.get("Cookie")?.match(/(?:^|;\s*)ci_workspace=([^;]+)/)?.[1];
}

async function resolveTenantAndStub(request: Request, env: Env): Promise<{
  workspaceId: string;
  rawApiKey?: string;
  keyFormatInvalid: boolean;
  stub: DurableObjectStub<BillingLedgerDO>;
}> {
  const rawApiKey = extractRawApiKey(request);
  if (rawApiKey) {
    const parsed = parseApiKeyWorkspace(rawApiKey);
    if (!parsed) {
      const fallbackWs = "ws_invalid_key";
      return {
        workspaceId: fallbackWs,
        rawApiKey,
        keyFormatInvalid: true,
        stub: env.BILLING_LEDGER.getByName(fallbackWs),
      };
    }
    return {
      workspaceId: parsed.workspaceId,
      rawApiKey,
      keyFormatInvalid: false,
      stub: env.BILLING_LEDGER.getByName(parsed.workspaceId),
    };
  }

  const licenseKey = request.headers.get("X-Polar-License-Key")?.trim();
  if (licenseKey) {
    // Stateless clients without a bearer key share a stable workspace across calls.
    const workspaceId = request.headers.get("X-Workspace-Id") ??
      "ws_" + (await sha256Hex("polar:" + licenseKey)).slice(0, 24);
    return { workspaceId, keyFormatInvalid: false, stub: env.BILLING_LEDGER.getByName(workspaceId) };
  }

  const clientIp =
    request.headers.get("CF-Connecting-IP") ??
    request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ??
    "anonymous-sandbox";
  const browser = browserId(request);
  if (browser) {
    const workspaceId = await deriveAnonymousWorkspaceId("browser:" + browser);
    const stub = env.BILLING_LEDGER.getByName(workspaceId);
    const quota = await stub.getQuotaSnapshot(workspaceId);
    if (quota.plan !== "free" || quota.packRemaining) return { workspaceId, keyFormatInvalid: false, stub };
  }
  const workspaceId = await deriveAnonymousWorkspaceId(clientIp);
  return {
    workspaceId,
    keyFormatInvalid: false,
    stub: env.BILLING_LEDGER.getByName(workspaceId),
  };
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function canonicalJsonValue(value: unknown): string {
  return JSON.stringify(value, (_k, item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    return Object.fromEntries(
      Object.keys(item as Record<string, unknown>)
        .sort()
        .map((key) => [key, (item as Record<string, unknown>)[key]])
    );
  });
}

const BUILTIN_SAMPLE_JSON_CANONICAL = new Set<string>([
  canonicalJsonValue(SAMPLE_STRIPE_INVOICE_JSON),
  canonicalJsonValue(SAMPLE_SHOPIFY_B2B_ORDER_JSON),
  canonicalJsonValue(SAMPLE_CLOCKIFY_GERMAN_AGENCY_INVOICE),
]);
const BUILTIN_SAMPLE_XML_TRIMMED = SAMPLE_BROKEN_XRECHNUNG_XML.trim();
async function isSampleExport(invoice: EN16931Invoice) {
  const cleanTarget = { ...invoice };
  if (Array.isArray(cleanTarget.reviewItems) && cleanTarget.reviewItems.length === 0) {
    delete cleanTarget.reviewItems;
  }
  const targetCanonical = canonicalJsonValue(cleanTarget);
  const sources = [SAMPLE_STRIPE_INVOICE_JSON, SAMPLE_SHOPIFY_B2B_ORDER_JSON,
    SAMPLE_CLOCKIFY_GERMAN_AGENCY_INVOICE, SAMPLE_BROKEN_XRECHNUNG_XML];
  for (const source of sources) {
    const sample = await mapMessyInputToEn16931(source, { profile: invoice.profile, allowAi: false });
    const cleanSample = { ...sample.invoice };
    if (Array.isArray(cleanSample.reviewItems) && cleanSample.reviewItems.length === 0) {
      delete cleanSample.reviewItems;
    }
    if (canonicalJsonValue(cleanSample) === targetCanonical) return true;
  }
  return false;
}

function isVerifiedBuiltinSample(
  pathname: string,
  body: Record<string, unknown> | null
): boolean {
  if (!body || body.isSample !== true) return false;

  if (pathname === "/api/v1/map") {
    const raw = body.input;
    if (typeof raw === "string") {
      const trimmed = raw.trim();
      if (trimmed === BUILTIN_SAMPLE_XML_TRIMMED) return true;
      try {
        return BUILTIN_SAMPLE_JSON_CANONICAL.has(canonicalJsonValue(JSON.parse(trimmed)));
      } catch {
        return false;
      }
    }
    if (raw && typeof raw === "object") {
      try {
        return BUILTIN_SAMPLE_JSON_CANONICAL.has(canonicalJsonValue(raw));
      } catch {
        return false;
      }
    }
    return false;
  }

  const candidate = (body.xml ?? body.invoice) as Record<string, any> | string | undefined;
  if (typeof candidate === "string") {
    return candidate.trim() === BUILTIN_SAMPLE_XML_TRIMMED;
  }
  return false;
}

function excludedPayment(source?: Record<string, unknown>): boolean {
  if (!source) return false;
  const flagged = ["internal", "isInternal", "is_internal", "sandbox", "isSandbox", "is_sandbox",
    "test", "isTest", "is_test", "test_mode", "synthetic", "isSynthetic"];
  const off: unknown[] = [undefined, false, 0, "0", "false"];
  const on: unknown[] = [undefined, true, 1, "1", "true"];
  if (flagged.some(key => !off.includes(source[key]))) return true;
  if (["live", "livemode", "isLive"].some(key => !on.includes(source[key]))) return true;
  if ([source.environment, source.source].some(value => typeof value === "string" &&
    /(?:^|[^a-z0-9])(sandbox|test|testing|qa|synthetic|internal|smoke|mock|staging|local|dev|development|preview)(?:$|[^a-z0-9])/i.test(value))) return true;
  return source.discount_percentage === 100 || source.discount_percentage === "100" ||
    source.basis_points === 10000 || source.basis_points === "10000";
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    // Checkout must distinguish link checks from actual GET navigations.
    if (request.method !== "HEAD" || /^\/(?:api\/)?checkout\//.test(new URL(request.url).pathname)) {
      return routes.fetch(request, env, ctx);
    }
    const response = await routes.fetch(new Request(request, { method: "GET" }), env, ctx);
    return new Response(null, response);
  },
} satisfies ExportedHandler<Env>;

async function activateLicense(request: Request, env: Env, explicit: boolean, workspaceIdHint?: string): Promise<Response | void> {
  const body = explicit
    ? await request.json<{ licenseKey?: unknown; workspaceId?: unknown }>().catch(() => null)
    : null;
  const key = body?.licenseKey ?? request.headers.get("X-Polar-License-Key");
  const licenseKey = typeof key === "string" ? key.trim() : "";
  const tenant = await resolveTenantAndStub(request, env);
  const requested = workspaceIdHint ?? body?.workspaceId ?? request.headers.get("X-Workspace-Id") ??
    (explicit && !tenant.rawApiKey ? request.headers.get("Cookie")?.match(/(?:^|;\s*)workspace_id=([^;]+)/)?.[1] : undefined);
  if (requested != null && (typeof requested !== "string" || !/^ws_(?:anon_)?[a-z0-9]{8,24}$/.test(requested) ||
      (tenant.rawApiKey && tenant.workspaceId !== requested))) {
    return Response.json({ ok: false, error: "BAD_REQUEST", message: "Invalid or conflicting workspace ID." }, { status: 400 });
  }
  if (tenant.rawApiKey) {
    const check = !tenant.keyFormatInvalid && await tenant.stub.verifyAndConsume({
      workspaceId: tenant.workspaceId, rawApiKey: tenant.rawApiKey, operation: "billing:activate", units: 0,
    });
    if (!check || !check.authenticated) {
      return Response.json({ ok: false, error: "UNAUTHORIZED", message: "Invalid workspace API key." }, { status: 401 });
    }
  }
  const license = await validatePolarLicense(licenseKey, env);
  if (license instanceof Response) return license;

  const workspaceId = requested ?? (explicit && !tenant.rawApiKey ? generateWorkspaceId() : tenant.workspaceId);
  const stub = env.BILLING_LEDGER.getByName(workspaceId);
  const providerEventId = "license:" + licenseKey.slice(-12);
  const { snapshot: quota } = await stub.activateEntitlement({
    workspaceId, provider: "polar", eventId: providerEventId, eventType: "license.granted",
    plan: "pro", quotaLimit: 10000, aiTokenCap: 2000000,
    license: { subscriptionStatus: "active", providerEventId, expiresAt: license.expiresAt },
  });
  if (!explicit) return;
  const headers = new Headers({ "Cache-Control": "no-store" });
  if (!tenant.rawApiKey) {
    const session = await stub.provisionApiKey(workspaceId, "Polar browser session");
    if (!session) throw new Error("Session provisioning failed");
    headers.set("Set-Cookie", "ci_workspace=" + session.apiKey + "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=31536000");
  }
  return Response.json({ ok: true, workspaceId, plan: quota.plan, quota }, { headers });
}

const routes = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const startMs = Date.now();
    const url = new URL(request.url);
    const { pathname } = url;
    const method = request.method.toUpperCase();

    if (pathname === "/api/webhooks/polar" && method !== "POST") {
      return new Response(null, { status: 405, headers: { Allow: "POST" } });
    }
    // Legacy webhooks and MCP clients must still reach their POST handlers directly.
    if (url.hostname === "clearinvoice.preps.in" && (method === "GET" || method === "HEAD")) {
      return withCors(Response.redirect(CLEARINVOICE_CANONICAL_ORIGIN + pathname + url.search, 301));
    }

    const lifecycleEvent = pathname === "/clockify/lifecycle/installed" ? "INSTALLED"
      : pathname === "/clockify/lifecycle/deleted" ? "DELETED" : null;
    if (method === "OPTIONS" && lifecycleEvent) {
      return new Response(null, { status: 204, headers: {
        ...CORS_HEADERS,
        "Access-Control-Allow-Headers": "Content-Type, X-Addon-Lifecycle-Token",
      } });
    }
    if (method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    try {
      if (pathname === "/api/price-feedback") return priceFeedback(request, env);
      if (["/checkout/pack19", "/checkout/starter", "/checkout/pro", "/api/checkout/pro"].includes(pathname)) {
        const browser = browserId(request) ?? crypto.randomUUID().replaceAll("-", "");
        const raw = extractRawApiKey(request);
        const workspace = (raw && parseApiKeyWorkspace(raw)?.workspaceId)
          || await deriveAnonymousWorkspaceId("browser:" + browser);
        const response = checkout(request, env, ctx, workspace);
        if (!browserId(request) && !raw && request.method === "GET" && response.status === 307) {
          response.headers.append("Set-Cookie", `ci_browser=${browser}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${url.protocol === "https:" ? "; Secure" : ""}`);
        }
        return response;
      }
      if (["/api/checkout/dodo", "/billing/wise"].includes(pathname)) {
        return checkout(request, env, ctx);
      }
      // 1. Public Web Workbench & Compliance/SEO Pages
      if (method === "GET" && pathname === "/") {
        const page = htmlResponse(renderWorkbenchPage(url.origin, PRO_URL));
        page.headers.set("Cache-Control", "private, no-store");
        if (!browserId(request) && !extractRawApiKey(request)) {
          const id = crypto.randomUUID().replaceAll("-", "");
          const secure = url.protocol === "https:" ? "; Secure" : "";
          page.headers.set("Set-Cookie", `ci_browser=${id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${secure}`);
        }
        return page;
      }
      if (method === "GET" && (
        pathname === "/xrechnung-leitweg-id-validator" ||
        pathname === "/peppol-bis-3-validator" ||
        pathname === "/en16931-error-codes"
      )) {
        return htmlResponse(renderDiagnosticPage(pathname, env));
      }
      if (method === "GET" && pathname === "/stripe-to-xrechnung") {
        return htmlResponse(renderStripeToXrechnungPage(env, url.origin === CLEARINVOICE_CANONICAL_ORIGIN));
      }
      if (method === "GET" && pathname === "/shopify-to-zugferd") {
        return htmlResponse(renderShopifyToZugferdPage(env, url.origin === CLEARINVOICE_CANONICAL_ORIGIN));
      }
      if (method === "GET" && pathname === "/factur-x-validator") {
        return htmlResponse(renderFacturXValidatorPage(env, url.origin === CLEARINVOICE_CANONICAL_ORIGIN));
      }
      if (method === "GET" && pathname === "/de/e-rechnung-generator") {
        return htmlResponse(renderDeERechnungGeneratorPage(env));
      }
      if (method === "GET" && (pathname === "/samples" || pathname.startsWith("/samples/"))) {
        const page = renderSamplesPage(env, url);
        return page ? htmlResponse(page) : new Response("Sample pack not found", { status: 404 });
      }
      if (method === "GET" && pathname === "/partners") return htmlResponse(renderPartners());
      if (method === "GET" && pathname === "/partners/async-spec.json") {
        return withCors(Response.json(partnerSpec));
      }
      if (method === "GET" && pathname === "/setup") return htmlResponse(renderSetup(url));
      if (method === "POST" && pathname === "/api/v1/setup-intake") return withCors(await handleIntake(request, env, ctx));
      if (method === "GET" && pathname === "/api/v1/config") return withCors(handleGetConfig(env));
      if (pathname === "/api/v1/intent") return withCors(await handleIntent(request, env));
      if (pathname === "/api/v1/lead") return withCors(await handleLead(request, env, ctx));
      if (method === "GET" && pathname === "/white-label") {
        return htmlResponse(renderWhiteLabelPage(url.origin));
      }
      if (method === "GET" && pathname === "/pricing") {
        const page = htmlResponse(renderPricingPage(env, url.origin === CLEARINVOICE_CANONICAL_ORIGIN, url.searchParams.get("checkout") === "canceled"));
        page.headers.set("Cache-Control", "private, no-store");
        return page;
      }
      if (method === "GET" && pathname === "/docs") {
        return htmlResponse(renderDocsPage(url.origin));
      }
      if (method === "GET" && pathname === "/privacy") {
        return htmlResponse(renderPrivacyPage());
      }
      if (method === "GET" && pathname === "/terms") {
        return htmlResponse(renderTermsPage());
      }
      if (method === "GET" && pathname === "/support") {
        return htmlResponse(renderSupportPage(env.SUPPORT_EMAIL || "hello@pistacks.com"));
      }
      if (method === "GET" && pathname === "/integrations/freshbooks") {
        const fbConfig = getFreshBooksConfig(env, url.origin);
        const fbSession = fbConfig.configured
          ? await readSessionCookie(request.headers.get("Cookie"), fbConfig.clientSecret)
          : null;
        const resp = htmlResponse(
          renderFreshBooksIntegrationPage({
            origin: url.origin,
            config: fbConfig,
            session: fbSession,
            connectedNotice: url.searchParams.get("connected") === "1",
            errorNotice: url.searchParams.get("error") || undefined,
          })
        );
        resp.headers.set("Cache-Control", "no-store");
        return resp;
      }

      // 1A-FB. FreshBooks OAuth2 & Live Invoice Integration Endpoints
      if (method === "GET" && pathname === "/api/integrations/freshbooks/status") {
        return handleFreshBooksStatus(request, env);
      }
      if (method === "GET" && pathname === "/api/integrations/freshbooks/authorize") {
        return handleFreshBooksAuthorize(request, env);
      }
      if (method === "GET" && pathname === "/api/integrations/freshbooks/callback") {
        return handleFreshBooksCallback(request, env);
      }
      if (method === "POST" && pathname === "/api/integrations/freshbooks/disconnect") {
        return handleFreshBooksDisconnect(request);
      }
      if (method === "GET" && pathname === "/api/integrations/freshbooks/invoices") {
        return handleFreshBooksInvoicesList(request, env);
      }
      const fbInvoiceMatch =
        method === "GET" ? /^\/api\/integrations\/freshbooks\/invoices\/([^/]+)$/.exec(pathname) : null;
      if (fbInvoiceMatch) {
        let rawId = fbInvoiceMatch[1];
        try {
          rawId = decodeURIComponent(rawId);
        } catch {
          // Leave rawId as-is so handleFreshBooksInvoiceGet rejects it cleanly with 400 INVALID_INVOICE_ID.
        }
        return handleFreshBooksInvoiceGet(request, env, rawId);
      }
      if (method === "POST" && pathname === "/api/integrations/freshbooks/convert") {
        return handleFreshBooksConvert(request, env);
      }

      // 1A-CLK. CAKE.com / Clockify Marketplace Add-on Endpoints
      if (method === "GET" && (pathname === "/clockify/manifest.json" || pathname === "/clockify/manifest")) {
        return Response.json(buildClockifyManifest(), {
          status: 200,
          headers: CLOCKIFY_PUBLIC_ASSET_HEADERS,
        });
      }
      if (method === "GET" && pathname === "/clockify/icon.svg") {
        return new Response(CLOCKIFY_ICON_SVG, {
          status: 200,
          headers: {
            "Content-Type": "image/svg+xml; charset=utf-8",
            ...CLOCKIFY_PUBLIC_ASSET_HEADERS,
          },
        });
      }
      if (lifecycleEvent && method === "GET") {
        // HEAD also reaches this branch. Probes never dispatch lifecycle events.
        return withCors(Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } }));
      }
      if (lifecycleEvent && method === "POST") {
        return withCors(await handleClockifyLifecycle(request, ctx, lifecycleEvent));
      }
      if (method === "POST" && pathname === "/api/v1/clockify/invoices") {
        return withCors(await handleClockifyInvoices(request));
      }
      if (method === "GET" && pathname === "/clockify/sidebar") {
        const resp = htmlResponse(renderClockifySidebarPage(url.origin));
        resp.headers.set(
          "Content-Security-Policy",
          "frame-ancestors https://*.clockify.me https://app.clockify.me https://*.cake.com 'self'"
        );
        resp.headers.set("Referrer-Policy", "no-referrer");
        resp.headers.set("Cache-Control", "no-store");
        resp.headers.delete("X-Frame-Options");
        return resp;
      }

      // 1A. Brand icon & bundled client assets (`/assets/*`)
      if (method === "GET" && (pathname === "/icon-400.png" || pathname.startsWith("/assets/"))) {
        return env.ASSETS.fetch(request);
      }

      // 1A-CHAT. Private HttpOnly Chat Session Bootstrap & Restricted InvoiceAgent Routing
      if (method === "POST" && pathname === "/api/v1/chat/session") {
        if (!isSameOriginMutation(request, url)) {
          return Response.json({ error: "FORBIDDEN_ORIGIN" }, { status: 403 });
        }
        let sess = chatSessionCookie(request);
        const headers = new Headers({ "Cache-Control": "no-store" });
        if (!sess) {
          const rand = new Uint8Array(32);
          crypto.getRandomValues(rand);
          sess = Array.from(rand).map((b) => b.toString(16).padStart(2, "0")).join("");
          const secure = url.protocol === "https:" ? "; Secure" : "";
          headers.append(
            "Set-Cookie",
            `ci_chat_session=${sess}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800${secure}`
          );
        }
        // Always reconcile an explicitly supplied, verified Bearer API key with the HttpOnly ci_workspace cookie
        // (including workspace switching & key rotation!) so REST and WebSocket share the exact same billing ledger.
        const bearerKey = extractRawApiKey(request);
        const existingWsCookie = request.headers.get("Cookie")?.match(/(?:^|;\s*)ci_workspace=([^;]+)/)?.[1];
        if (bearerKey && bearerKey !== existingWsCookie) {
          const parsedKey = parseApiKeyWorkspace(bearerKey);
          if (parsedKey) {
            const kStub = env.BILLING_LEDGER.getByName(parsedKey.workspaceId);
            const kCheck = await kStub.verifyAndConsume({
              workspaceId: parsedKey.workspaceId,
              rawApiKey: bearerKey,
              operation: "chat:session_bind",
              units: 0,
            });
            if (kCheck.authenticated) {
              const secure = url.protocol === "https:" ? "; Secure" : "";
              headers.append(
                "Set-Cookie",
                `ci_workspace=${bearerKey}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800${secure}`
              );
            }
          }
        }
        const body = (await request.json().catch(() => ({}))) as { conversationId?: string };
        const conversationId =
          typeof body.conversationId === "string" && /^conv_[a-f0-9]{24}$/.test(body.conversationId)
            ? body.conversationId
            : `conv_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`;
        return Response.json({ ok: true, conversationId }, { status: 200, headers });
      }

      const agentRouteMatch = /^\/agents\/invoice-agent\/(conv_[a-f0-9]{24})(?:\/.*)?$/.exec(pathname);
      if (agentRouteMatch) {
        const isWsUpgrade = request.headers.get("Upgrade")?.toLowerCase() === "websocket";
        const originHeader = request.headers.get("Origin");
        if (isWsUpgrade && !isAllowedAppOrigin(originHeader, url)) {
          return Response.json({ error: "FORBIDDEN_ORIGIN" }, { status: 403 });
        }
        if (!isWsUpgrade && method !== "GET" && method !== "HEAD" && !isSameOriginMutation(request, url)) {
          return Response.json({ error: "FORBIDDEN_ORIGIN" }, { status: 403 });
        }
        const owner = await resolveChatOwner(request, env);
        if (!owner) {
          return Response.json({ error: "UNAUTHORIZED", message: "Chat session required." }, { status: 401 });
        }
        const conversationId = agentRouteMatch[1];
        const forwardedHeaders = new Headers(request.headers);
        forwardedHeaders.delete("X-CI-Owner-Hash");
        forwardedHeaders.delete("X-CI-Workspace-Id");
        forwardedHeaders.set("X-CI-Owner-Hash", owner.ownerHash);
        forwardedHeaders.set("X-CI-Workspace-Id", owner.workspaceId);
        // PartyServer expects x-partykit-room / x-partykit-namespace headers when calling DO directly
        forwardedHeaders.set("x-partykit-namespace", "invoice-agent");
        forwardedHeaders.set("x-partykit-room", conversationId);
        const stub = env.INVOICE_AGENT.getByName(conversationId);
        return stub.fetch(new Request(request, { headers: forwardedHeaders }));
      }

      if (method === "GET" && [CLEARINVOICE_ICON_PATH, "/favicon.svg", "/favicon.ico"].includes(pathname)) {
        return withCors(
          new Response(CLEARINVOICE_ICON_SVG, {
            status: 200,
            headers: {
              "Content-Type": "image/svg+xml",
              "Cache-Control": "public, max-age=86400",
              "X-Content-Type-Options": "nosniff",
            },
          })
        );
      }

      // 1B. MCP Registry Discovery, AI-Search (llms.txt), Crawlers & IndexNow
      if (method === "GET" && pathname === "/.well-known/mcp/server-card.json") {
        return withCors(Response.json(buildMcpServerCard(env)));
      }
      if (method === "GET" && (pathname === "/.well-known/mcp.json" || pathname === "/mcp.json")) {
        return withCors(Response.json(buildMcpRegistryManifest(env)));
      }
      if (method === "GET" && pathname === "/llms.txt") {
        return withCors(
          new Response(renderLlmsTxt(env), {
            status: 200,
            headers: {
              "Content-Type": "text/plain; charset=utf-8",
              "X-Content-Type-Options": "nosniff",
            },
          })
        );
      }
      if (method === "GET" && pathname === "/llms-full.txt") {
        return withCors(
          new Response(renderLlmsFullTxt(env), {
            status: 200,
            headers: {
              "Content-Type": "text/plain; charset=utf-8",
              "X-Content-Type-Options": "nosniff",
            },
          })
        );
      }
      if (method === "GET" && pathname === "/robots.txt") {
        return new Response(renderRobotsTxt(), {
          status: 200,
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }
      if (method === "GET" && pathname === "/sitemap.xml") {
        return new Response(renderSitemapXml(), {
          status: 200,
          headers: {
            "Content-Type": "application/xml; charset=utf-8",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }
      if (method === "GET" && pathname === `/${CLEARINVOICE_INDEXNOW_KEY}.txt`) {
        return new Response(CLEARINVOICE_INDEXNOW_KEY, {
          status: 200,
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }

      // 2. Health & Built-in Samples
      if (method === "GET" && (pathname === "/api/health" || pathname === "/health")) {
        return withCors(
          Response.json({
            status: "ok",
            service: env.APP_NAME || "ClearInvoice EU",
            standards: ["EN 16931-1:2017", "Factur-X 1.0.07", "KoSIT XRechnung 3.0", "Peppol BIS Billing 3.0"],
            mcpEndpoint: `${url.origin}/mcp`,
            timestamp: new Date().toISOString(),
          })
        );
      }

      if (method === "GET" && pathname === "/api/v1/samples") {
        return withCors(
          Response.json({
            stripe: SAMPLE_STRIPE_INVOICE_JSON,
            shopify: SAMPLE_SHOPIFY_B2B_ORDER_JSON,
            brokenXrechnungXml: SAMPLE_BROKEN_XRECHNUNG_XML,
          })
        );
      }

      const activate = method === "POST" && pathname === "/api/v1/billing/activate-license";
      const licenseCall = request.headers.has("X-Polar-License-Key") && (
        (method === "GET" && pathname === "/api/v1/quota") ||
        (method === "POST" && (pathname === "/mcp" || /^\/api\/v1\/(validate|compile|map|batch-map|report|steer|explain)$/.test(pathname)))
      );
      if (activate || licenseCall) {
        const result = await activateLicense(request, env, activate);
        if (result) return withCors(result);
      }

      // 3. Self-Serve Sandbox API Key Provisioning
      if (method === "POST" && pathname === "/api/v1/keys") {
        const body = (await request.json().catch(() => ({}))) as {
          label?: string;
          workspaceId?: string;
        };
        let requestedWs = body.workspaceId && /^ws_[a-z0-9]{8,24}$/.test(body.workspaceId)
          ? body.workspaceId
          : generateWorkspaceId();
        if (request.headers.has("X-Polar-License-Key")) {
          const result = await activateLicense(request, env, false, body.workspaceId);
          if (result) return withCors(result);
          requestedWs = body.workspaceId ?? (await resolveTenantAndStub(request, env)).workspaceId;
        } else if (!body.workspaceId && request.headers.get("Cookie")?.includes("ci_workspace=")) {
          // Keep keys generated from the workbench on the activated browser workspace.
          const tenant = await resolveTenantAndStub(request, env);
          if (tenant.rawApiKey && !tenant.keyFormatInvalid && (await tenant.stub.verifyAndConsume({
            workspaceId: tenant.workspaceId, rawApiKey: tenant.rawApiKey, operation: "billing:provision", units: 0,
          })).authenticated) requestedWs = tenant.workspaceId;
        }
        if (!body.workspaceId && !extractRawApiKey(request) && !request.headers.has("X-Polar-License-Key") && browserId(request)) {
          const tenant = await resolveTenantAndStub(request, env);
          const balance = await tenant.stub.getQuotaSnapshot(tenant.workspaceId);
          if (balance.packRemaining || balance.plan !== "free") requestedWs = tenant.workspaceId;
        }
        const stub = env.BILLING_LEDGER.getByName(requestedWs);
        let newOnly = !!body.workspaceId && !request.headers.has("X-Polar-License-Key");
        if (newOnly && extractRawApiKey(request)) {
          const tenant = await resolveTenantAndStub(request, env);
          if (!tenant.keyFormatInvalid && tenant.workspaceId === requestedWs && (await stub.verifyAndConsume({
            workspaceId: requestedWs, rawApiKey: tenant.rawApiKey, operation: "billing:provision", units: 0,
          })).authenticated) newOnly = false;
        }
        const created = await stub.provisionApiKey(requestedWs, body.label?.trim() || "Sandbox API Key", newOnly);
        if (!created) return withCors(Response.json({ error: "WORKSPACE_KEY_REQUIRED" }, { status: 401 }));

        console.log(
          JSON.stringify({
            message: "api_key_provisioned",
            workspaceId: created.workspaceId,
            keyId: created.keyId,
            latencyMs: Date.now() - startMs,
          })
        );

        return withCors(Response.json(created, { status: 201 }));
      }

      // 4. Workspace Quota Snapshot
      if (method === "GET" && pathname === "/api/v1/quota") {
        const tenant = await resolveTenantAndStub(request, env);
        if (tenant.keyFormatInvalid) {
          return withCors(
            Response.json(
              { error: "UNAUTHORIZED", message: "Invalid API key format." },
              { status: 401 }
            )
          );
        }
        if (tenant.rawApiKey) {
          const check = await tenant.stub.verifyAndConsume({
            workspaceId: tenant.workspaceId,
            rawApiKey: tenant.rawApiKey,
            operation: "api:quota_inspect",
            units: 0,
          });
          if (!check.authenticated) {
            return withCors(
              Response.json(
                { error: "UNAUTHORIZED", message: "Invalid or revoked API key." },
                { status: 401 }
              )
            );
          }
          return withCors(Response.json({ quota: check.snapshot }));
        }
        const snapshot = await tenant.stub.getQuotaSnapshot(tenant.workspaceId);
        return withCors(Response.json({ quota: snapshot }));
      }

      // 5. Rule Explainer Endpoint
      if (method === "POST" && pathname === "/api/v1/explain") {
        const body = (await request.json().catch(() => ({}))) as { ruleOrError?: string };
        if (!body.ruleOrError?.trim()) {
          return withCors(
            Response.json(
              { error: "BAD_REQUEST", message: "Provide 'ruleOrError' string." },
              { status: 400 }
            )
          );
        }
        const explanation = explainSchematronError(body.ruleOrError);
        captureRun(env, ctx, request, startMs, body, explanation);
        return withCors(Response.json(explanation));
      }

      // 6. Polar.sh & Dodo Payments Webhooks (Web Crypto HMAC-SHA256 verified)
      if (method === "POST" && (pathname === "/api/webhooks/polar" || pathname === "/api/webhooks/dodo")) {
        const provider = pathname.endsWith("/polar") ? "polar" : "dodo";
        const secret =
          provider === "polar" ? env.POLAR_WEBHOOK_SECRET : env.DODO_WEBHOOK_SECRET;

        if (!secret || !secret.trim()) {
          return Response.json(
            {
              error: "WEBHOOK_SECRET_NOT_CONFIGURED",
              message: `${provider.toUpperCase()}_WEBHOOK_SECRET is not configured on this Worker.`,
            },
            { status: 503 }
          );
        }

        const rawBody = await readBoundedBody(request, 256 * 1024, { preserveBOM: true }).catch(() => undefined);
        if (rawBody === null) return Response.json({ error: "PAYLOAD_TOO_LARGE" }, { status: 413 });
        if (rawBody === undefined) return Response.json({ error: "BAD_REQUEST" }, { status: 400 });
        const sigValid = await verifyWebhookHmac({
          rawBody,
          secret,
          headers: request.headers,
          directHeaderName:
            provider === "polar" ? "x-polar-signature" : "x-dodo-signature",
        });

        if (!sigValid) {
          console.error(
            JSON.stringify({
              message: "webhook_signature_rejected",
              provider,
              path: pathname,
            })
          );
          return Response.json(
            { error: "INVALID_SIGNATURE", message: "Webhook HMAC signature verification failed." },
            { status: 401 }
          );
        }

        let parsedBody: Record<string, any>;
        try {
          parsedBody = JSON.parse(rawBody.replace(/^\uFEFF/, ""));
          if (!parsedBody || typeof parsedBody !== "object" || Array.isArray(parsedBody)) throw new Error();
        } catch {
          return Response.json(
            { error: "BAD_REQUEST", message: "Invalid JSON webhook body." },
            { status: 400 }
          );
        }

        const data = parsedBody?.data;
        const productIds = [data?.product_id, data?.product?.id,
          ...(Array.isArray(data?.items) ? data.items.map((item: any) => item?.product_id) : []),
        ].filter(id => id != null);
        if (provider === "polar" && new Set(productIds).size > 1) {
          return Response.json({ ok: true, ignored: "conflicting_products" });
        }
        const productId = productIds[0];
        const fallbackId = request.headers.get("webhook-id") || await sha256Hex(rawBody);
        const eventType = parsedBody.type ?? parsedBody.event_type;
        if (provider === "dodo" && ![
          "payment.succeeded", "subscription.active", "subscription.renewed",
          "subscription.cancelled", "subscription.canceled", "subscription.expired",
          "subscription.revoked", "payment.refunded", "refund.succeeded",
        ].includes(eventType)) {
          return Response.json({ ok: true, ignored: "unrelated_event" });
        }
        const setup = packages.find(p => p.id === productId);
        const recordPayment = async (context: string) => {
          // Only a signed Polar order carries settlement evidence. Entitlements
          // (including Dodo grants and discounted orders) are handled separately.
          if (provider !== "polar" || parsedBody.type !== "order.paid" || data?.paid !== true) return;
          if (data.status !== undefined && data.status !== "paid") return;
          if (shouldSkipOpsFetch(request) || ["X-PiStack-Internal", "X-PiStack-Sample", "X-Preview"]
            .some(name => /^(1|true)$/i.test(request.headers.get(name) ?? ""))) return;
          if ([parsedBody, parsedBody.metadata, data, data.metadata, data.discount].some(excludedPayment)) return;
          const metadata = { order_id: data.id, totalAmountCents: data.total_amount };
          if (!validPaymentEvidence(metadata)) return;
          const paymentKey = "order:" + metadata.order_id;
          const legacy = env.BILLING_LEDGER.getByName(provider + "-payments");
          if (await legacy.hasLegacyPayment(paymentKey)) return;
          const key = OPS_APP + ":" + provider + ":" + await sha256Hex(paymentKey);
          await env.BILLING_LEDGER.getByName(key).queuePayment({ provider, key, context, metadata });
        };
        if (provider === "polar" && setup) {
          if (parsedBody.type === "order.paid") await recordPayment("polar:setup:" + setup.slug);
          return Response.json({ ok: true, mode: "setup" });
        }
        const tier = productId === POLAR_PRODUCT_ID ? "pro"
          : productId && productId === env.POLAR_PACK_PRODUCT_ID ? "pack19"
          : productId && productId === env.POLAR_STARTER_PRODUCT_ID ? "starter" : null;
        if (provider === "polar" && productId != null && !tier) {
          return Response.json({ ok: true, ignored: "other_product" });
        }
        if (provider === "polar" && productId == null) {
          return Response.json({ ok: true, ignored: "missing_product" });
        }
        if (provider === "polar" && !["order.paid", "subscription.active", "subscription.revoked",
            "subscription.canceled", "order.refunded"].includes(parsedBody.type)) {
          return Response.json({ ok: true, ignored: "unrelated_event" });
        }
        if (provider === "polar" && (tier === "pack19" && !eventType.startsWith("order.") ||
            typeof data.id !== "string" || !data.id.trim())) {
          return Response.json({ ok: true, ignored: "unrelated_event" });
        }
        let entitlement: Omit<EntitlementPayload, "provider"> | null;
        try {
          entitlement = parseWebhookEntitlement(provider, parsedBody, fallbackId);
        } catch (err) {
          return Response.json(
            {
              error: "UNPROCESSABLE_WEBHOOK",
              message: err instanceof Error ? err.message : String(err),
            },
            { status: 422 }
          );
        }

        if (!entitlement) {
          await recordPayment("polar:" + tier);
          return Response.json({ ok: true, mode: "license_key_activation" });
        }
        if (provider === "polar") {
          const timestamp = Date.parse(parsedBody.timestamp ?? data.modified_at ?? data.created_at);
          const subject = eventType.startsWith("order.") ? data.subscription_id || data.id : data.id;
          if (typeof subject !== "string" || !subject.trim()) return Response.json({ ok: false }, { status: 422 });
          const binding = env.BILLING_LEDGER.getByName("polar:" + (tier === "pack19" ? "order:" : "sub:") + subject);
          entitlement.workspaceId = await binding.purchaseWorkspace(entitlement.workspaceId);
          entitlement = {
            ...entitlement,
            eventId: fallbackId,
            subscriptionId: subject,
            occurredAt: Number.isFinite(timestamp) ? timestamp : 0,
            ...(tier === "pack19" ? { packOrder: data.id } : {}),
            ...(tier === "starter" && entitlement.plan !== "free" ? { plan: "starter" as const } : {}),
          };
        }
        const stub = env.BILLING_LEDGER.getByName(entitlement.workspaceId);
        const [activated] = await Promise.all([
          stub.activateEntitlement({ ...entitlement, provider }),
          entitlement.plan !== "free" && recordPayment(`${provider}:${tier ?? entitlement.plan}`),
        ]);

        console.log(
          JSON.stringify({
            message: "webhook_entitlement_processed",
            provider,
            workspaceId: entitlement.workspaceId,
            plan: entitlement.plan,
            alreadyProcessed: activated.alreadyProcessed,
          })
        );

        return Response.json({
          received: true,
          provider,
          alreadyProcessed: activated.alreadyProcessed,
          quota: activated.snapshot,
        });
      }

      // 7. Streamable HTTP / JSON-RPC MCP Server (`/mcp`)
      if (pathname === "/mcp") {
        if (method === "GET") {
          return withCors(handleMcpGetDiscovery(url.origin, env));
        }
        if (method === "POST") {
          const tenant = await resolveTenantAndStub(request, env);
          const mcpResp = await handleMcpPostJsonRpc(request, {
            env,
            workspaceId: tenant.workspaceId,
            rawApiKey: tenant.rawApiKey,
            ledgerStub: tenant.stub,
            isSampleExport,
            meterOperation: async (operation: string, units: number): Promise<QuotaCheckResult> => {
              if (tenant.keyFormatInvalid) {
                const snap = await tenant.stub.getQuotaSnapshot(tenant.workspaceId);
                return {
                  authenticated: false,
                  allowed: false,
                  allowAi: false,
                  reason: "INVALID_API_KEY",
                  snapshot: snap,
                };
              }
              return tenant.stub.verifyAndConsume({
                workspaceId: tenant.workspaceId,
                rawApiKey: tenant.rawApiKey,
                operation,
                units,
              });
            },
            recordAiTokens: async (tokens: number) => {
              if (tokens > 0) {
                ctx.waitUntil(tenant.stub.recordAiTokens(tenant.workspaceId, tokens));
              }
            },
            onRun: (args, output) => captureRun(env, ctx, request, startMs, args, output),
            onOpsEvent: (ev) => emitOps(ctx, request, ev),
          });
          return withCors(mcpResp);
        }
      }

      // Helper for metered v1 endpoints (`/api/v1/validate`, `/api/v1/map`, `/api/v1/batch-map`, `/api/v1/report`, `/api/v1/steer`, `/api/v1/compile`)
      if (
        method === "POST" &&
        (pathname === "/api/v1/validate" ||
          pathname === "/api/v1/map" ||
          pathname === "/api/v1/batch-map" ||
          pathname === "/api/v1/report" ||
          pathname === "/api/v1/steer" ||
          pathname === "/api/v1/compile")
      ) {
        const tenant = await resolveTenantAndStub(request, env);
        if (tenant.keyFormatInvalid) {
          return withCors(
            Response.json(
              { error: "UNAUTHORIZED", message: "Invalid Bearer API key format." },
              { status: 401 }
            )
          );
        }

        const pdfUpload = pathname === "/api/v1/map" && request.headers.get("Content-Type") === "application/pdf";
        const parsedBody = pdfUpload ? null : (await request.json().catch(() => null)) as Record<string, unknown> | null;
        const builtinSample = isVerifiedBuiltinSample(pathname, parsedBody);

        let check: QuotaCheckResult;
        if (builtinSample) {
          if (tenant.rawApiKey) {
            const authCheck = await tenant.stub.verifyAndConsume({
              workspaceId: tenant.workspaceId,
              rawApiKey: tenant.rawApiKey,
              operation: `rest:sample:${pathname}`,
              units: 0,
            });
            check = { ...authCheck, allowed: authCheck.authenticated, allowAi: false };
          } else {
            const snapshot = await tenant.stub.getQuotaSnapshot(tenant.workspaceId);
            check = {
              authenticated: true,
              allowed: true,
              allowAi: false,
              snapshot,
            };
          }
        } else {
          check = await tenant.stub.verifyAndConsume({
            workspaceId: tenant.workspaceId,
            rawApiKey: tenant.rawApiKey,
            operation: `rest:${pathname}`,
            units: 0,
          });
        }

        if (!check.authenticated) {
          return withCors(
            Response.json(
              { error: "UNAUTHORIZED", message: "Invalid or revoked Bearer API key." },
              { status: 401 }
            )
          );
        }

        if (!check.allowed) {
          return withCors(buildPaymentRequiredResponse(check.snapshot, env));
        }

        const quotaHeaders = {
          "X-Workspace-Id": tenant.workspaceId,
          "X-Quota-Limit": String(check.snapshot.quotaLimit),
          "X-Quota-Remaining": String(check.snapshot.quotaRemaining),
        };

        // Telemetry recognizes sample markers independently of quota verification.
        const isSample = parsedBody?.isSample === true || request.headers.get("X-PiStack-Sample") === "1";
        const recordRun = (valid: boolean, output: object, input = parsedBody) => {
          captureRun(env, ctx, request, startMs, input, output, isSample);
          const event = { app: OPS_APP, kind: "funnel", route: pathname } as const;
          emitOps(ctx, request, { ...event, stage: isSample ? "sample_run" : "real_run" });
          if (!isSample && valid) emitOps(ctx, request, { ...event, stage: "own_data_success" });
        };

const DIRECT_INVOICE_BODY_KEYS = [
  "seller", "buyer", "lines", "line_items", "lineItems", "items",
  "seller_name", "sellerName", "buyer_name", "buyerName", "supplier", "customer",
] as const;

function extractInvoiceTarget(
  body: Record<string, unknown> | null,
  allowXml: boolean
): unknown {
  if (!body || typeof body !== "object" || Array.isArray(body)) return undefined;
  if (allowXml && body.xml !== undefined) return body.xml;
  if (body.invoice !== undefined) return body.invoice;
  if (
    invoiceNumberOf({ ...body, id: undefined }) ||
    DIRECT_INVOICE_BODY_KEYS.some((key) => body[key] !== undefined)
  ) {
    const { isSample: _s, format: _f, allowInvalidDraft: _a, recalculateTotals: _r, ...direct } = body;
    return direct;
  }
  return body.payload ?? body.data ?? body.json ?? body.document ?? body.body;
}

function applyRecalculateTotals(inv: EN16931Invoice): EN16931Invoice {
  if (typeof inv.seller?.address?.countryCode === "string") {
    inv.seller.address.countryCode = normalizeCountryCode(inv.seller.address.countryCode);
  }
  if (typeof inv.buyer?.address?.countryCode === "string") {
    inv.buyer.address.countryCode = normalizeCountryCode(inv.buyer.address.countryCode);
  }
  if (!Array.isArray(inv.lines)) return inv;
  inv.lines = inv.lines.map((ln) => ({
    ...ln,
    ...(typeof ln.unitCode === "string" ? { unitCode: normalizeUnitCode(ln.unitCode) } : {}),
  }));
  return recalculateInvoiceTotals(inv);
}

        // 8A. POST /api/v1/validate
        if (pathname === "/api/v1/validate") {
          const body = parsedBody as {
            isSample?: boolean;
            invoice?: EN16931Invoice | string;
            xml?: string;
            payload?: unknown;
            data?: unknown;
            json?: unknown;
            document?: unknown;
            body?: unknown;
            profile?: InvoiceProfile;
            recalculateTotals?: boolean;
          } | null;

          const rawTarget = extractInvoiceTarget(parsedBody, true);
          if (!rawTarget) {
            return withCors(
              Response.json(
                {
                  error: "BAD_REQUEST", message: "Provide 'invoice' (JSON or XML) or 'xml'.",
                  repairHint: repairHint(env, "invoice", [], "Pass an invoice object under invoice or a UBL or CII document under xml."),
                },
                { status: 400, headers: quotaHeaders }
              )
            );
          }

          if (typeof rawTarget === "string" && rawTarget.trim().startsWith("<")) {
            let rt;
            try {
              rt = validateXmlRoundTrip(rawTarget, body?.profile);
            } catch (parseErr) {
              const parseMsg = parseErr instanceof Error ? parseErr.message : String(parseErr);
              recordRun(false, { error: "XML_PARSE_ERROR", message: parseMsg });
              if (!isSample) {
                emitOps(ctx, request, {
                  app: OPS_APP,
                  kind: "friction",
                  route: pathname,
                  category: "verifier_fail",
                  rule: "XML_PARSE_ERROR",
                  message: sanitizeOpsMessage(parseMsg),
                });
              }
              return withCors(
                Response.json(
                  { error: "XML_PARSE_ERROR", message: parseMsg, quota: check.snapshot },
                  { status: 422, headers: quotaHeaders }
                )
              );
            }
            const finalInv = body?.recalculateTotals
              ? recalculateInvoiceTotals(rt.invoice)
              : rt.invoice;
            const finalRep = body?.recalculateTotals
              ? validateInvoice(finalInv, { profile: body?.profile ?? finalInv.profile })
              : rt.report;
            recordRun(finalRep.valid, { format: rt.format, invoice: finalInv, validation: finalRep });
            if (!isSample && !finalRep.valid && finalRep.errors.length > 0) {
              const first = finalRep.errors[0];
              emitOps(ctx, request, {
                app: OPS_APP,
                kind: "friction",
                route: pathname,
                category: "verifier_fail",
                rule: first.ruleId || "EN16931_XML_INVALID",
                message: sanitizeOpsMessage(
                  `${finalRep.profile}: ${finalRep.errors.length} error(s) — ${first.ruleId} (${first.btCode}): ${first.message}`
                ),
              });
            }
            return withCors(
              Response.json(
                {
                  format: rt.format,
                  invoice: finalInv,
                  validation: finalRep,
                  ...(!finalRep.valid && { repairHint: invoiceRepairHint(env, finalRep.errors) }),
                  quota: check.snapshot,
                },
                { headers: quotaHeaders }
              )
            );
          }

          let normalized;
          try {
            normalized = normalizeInvoiceAliases(rawTarget);
          } catch (parseErr) {
            const parseMsg = parseErr instanceof Error ? parseErr.message : String(parseErr);
            return withCors(
              Response.json(
                { error: "BAD_REQUEST", message: parseMsg, quota: check.snapshot },
                { status: 400, headers: quotaHeaders }
              )
            );
          }
          const { invoice, normalizedKeys } = normalized;
          let inv = invoice;
          if (body?.profile) inv.profile = body.profile;
          if (body?.recalculateTotals) {
            inv = applyRecalculateTotals(inv);
          }

          const validation = validateInvoice(inv, { profile: body?.profile ?? inv.profile });
          recordRun(validation.valid, { invoice: inv, validation, normalizedKeys });
          if (!isSample && !validation.valid && validation.errors.length > 0) {
            const first = validation.errors[0];
            emitOps(ctx, request, {
              app: OPS_APP,
              kind: "friction",
              route: pathname,
              category: "verifier_fail",
              rule: first.ruleId || "EN16931_INVALID",
              message: sanitizeOpsMessage(
                `${validation.profile}: ${validation.errors.length} error(s) — ${first.ruleId} (${first.btCode}): ${first.message}`
              ),
            });
          }
          return withCors(
            Response.json(
              {
                invoice: inv, validation, ...(normalizedKeys.length && { normalizedKeys }),
                ...(!validation.valid && { repairHint: invoiceRepairHint(env, validation.errors) }),
                quota: check.snapshot,
              },
              { headers: quotaHeaders }
            )
          );
        }

        // 8B. POST /api/v1/map
        if (pathname === "/api/v1/map") {
          let source = parsedBody;
          let draft: EN16931Invoice | undefined;
          let rawSourceDigest: string | null = null;
          if (pdfUpload) {
            const rawBuf = await readBoundedBinary(request, 5 * 1024 * 1024);
            if (!rawBuf) {
              return withCors(
                Response.json(
                  { error: "PDF_TOO_LARGE", message: "PDF exceeds the 5 MB upload limit.", quota: check.snapshot },
                  { status: 413, headers: quotaHeaders }
                )
              );
            }
            const admission = scanPdfAdmission(rawBuf);
            if (!admission.ok) {
              const status = admission.code === "PDF_TOO_LARGE" ? 413 : 422;
              return withCors(
                Response.json({ error: admission.code, message: admission.message, quota: check.snapshot }, { status, headers: quotaHeaders })
              );
            }
            const digestBuf = await crypto.subtle.digest("SHA-256", rawBuf);
            rawSourceDigest = Array.from(new Uint8Array(digestBuf)).map((b) => b.toString(16).padStart(2, "0")).join("");
            try {
              const doc = await PDFDocument.load(rawBuf, { updateMetadata: false });
              const names = doc.catalog.lookupMaybe(PDFName.of("Names"), PDFDict);
              const hasAf = doc.catalog.has(PDFName.of("AF"));
              if (names?.has(PDFName.of("EmbeddedFiles")) || hasAf) {
                const { xml, fileName } = readEmbeddedInvoice(doc);
                if (!/\.xml$/i.test(fileName) || !xml.trimStart().startsWith("<")) throw new Error("Missing invoice XML");
                source = { input: xml, profile: "FACTUR-X", autoRepairXmlMath: false, allowAi: false };
              } else {
                draft = readTextInvoice(doc);
                if (!draft) throw new Error("Unsupported text layout");
                source = { input: draft, profile: draft.profile ?? "FACTUR-X", allowAi: false };
              }
            } catch {
              return withCors(Response.json({
                message: "No readable invoice XML or supported text layout found. Upload a Factur-X/ZUGFeRD PDF, a text-layer EU invoice PDF, or the original XML.",
                quota: check.snapshot,
              }, { status: 422, headers: quotaHeaders }));
            }
          }
          const body = source as {
            isSample?: boolean;
            input?: unknown;
            invoice?: unknown;
            payload?: unknown;
            data?: unknown;
            json?: unknown;
            initialPreview?: boolean;
            profile?: InvoiceProfile;
            allowAi?: boolean;
            autoRepairXmlMath?: boolean;
          } | null;

          const rawInput =
            body?.input !== undefined
              ? body.input
              : body?.invoice ?? body?.payload ?? body?.data ?? body?.json ?? extractInvoiceTarget(body, true);

          if (!body || rawInput === undefined || rawInput === null || (typeof rawInput === "string" && !rawInput.trim())) {
            return withCors(
              Response.json(
                {
                  error: "BAD_REQUEST",
                  repairHint: repairHint(env, "input", [], "Pass the invoice under input."),
                  message: "Provide 'input' containing messy JSON, CSV, XML, or plain-English invoice text.",
                },
                { status: 400, headers: quotaHeaders }
              )
            );
          }

          let aiResvId: string | null = null;
          let canUseAi = check.allowAi && body.allowAi !== false && Boolean(env.AI);
          if (!draft && canUseAi) {
            const reqResvId = `air_map_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`;
            // Reserve 8192 tokens (covers both initial extraction + self-correction) for 5 minutes
            const resv = await tenant.stub.reserveAiTokens({
              workspaceId: tenant.workspaceId,
              reservationId: reqResvId,
              maxTokens: 8192,
              ttlMs: 300_000,
            });
            if (resv.ok) {
              aiResvId = resv.reservationId;
            } else {
              canUseAi = false;
            }
          }

          let mapped;
          try {
            mapped = draft ? validatePdfDraft(draft) : await mapMessyInputToEn16931(rawInput, {
              profile: body.profile ?? "FACTUR-X",
              ai: env.AI,
              allowAi: canUseAi,
              autoRepairXmlMath: body.autoRepairXmlMath,
            });
          } finally {
            if (aiResvId) {
              const attempted = Boolean(mapped?.aiAttempted);
              const tokens = mapped?.aiTokensUsed ?? 0;
              // If ANY provider call failed with unknown usage, settle conservatively at reserved ceiling!
              const hasUnknownUsage = Boolean(mapped?.aiCallFailed);
              ctx.waitUntil(
                tenant.stub.reconcileAiTokens({
                  workspaceId: tenant.workspaceId,
                  reservationId: aiResvId,
                  actualTokens: hasUnknownUsage ? undefined : tokens,
                  releaseFull: !attempted,
                })
              );
            }
          }

          if (!(body.isSample === true && body.initialPreview === true)) {
            recordRun(mapped.validation.valid, mapped, source);
          }

          if (!isSample && !mapped.validation.valid && mapped.validation.errors.length > 0) {
            const first = mapped.validation.errors[0];
            emitOps(ctx, request, {
              app: OPS_APP,
              kind: "friction",
              route: pathname,
              category: "verifier_fail",
              rule: first.ruleId || "EN16931_MAP_FAIL",
              message: `${mapped.validation.errors.length} validation error(s) — ${first.ruleId} (${first.btCode})`,
            });
          }

          console.log(
            JSON.stringify({
              message: "invoice_mapped",
              workspaceId: tenant.workspaceId,
              sourceKind: mapped.sourceKind,
              turnsExecuted: mapped.turnsExecuted,
              valid: mapped.validation.valid,
              errorCount: mapped.validation.errors.length,
              usedWorkersAi: mapped.usedWorkersAi,
              latencyMs: Date.now() - startMs,
            })
          );

          if (!rawSourceDigest) {
            const rawStr = typeof rawInput === "string" ? rawInput : JSON.stringify(rawInput);
            rawSourceDigest = await sha256Hex(rawStr);
          }
          const chatOwner = await resolveChatOwner(request, env);
          let intakeToken: string | undefined;
          const hmacSecret = env.POLAR_WEBHOOK_SECRET || env.OPS_EVAL_INGEST_TOKEN;
          const reqConvId = request.headers.get("X-CI-Conversation-Id")?.trim();
          if (chatOwner && hmacSecret && reqConvId && /^conv_[a-f0-9]{24}$/.test(reqConvId)) {
            const agentStub = env.INVOICE_AGENT.getByName(reqConvId);
            const serverGen = await agentStub.getSessionGenerationForOwner(chatOwner.ownerHash).catch(() => null);
            // Fail closed: only issue signed intake token when authoritative generation lookup succeeds
            if (serverGen !== null) {
              const baselineHash = await sha256Hex(JSON.stringify(mapped.invoice));
              intakeToken = await signIntakeToken(hmacSecret, {
                ownerHash: chatOwner.ownerHash,
                conversationId: reqConvId,
                sourceDigest: rawSourceDigest,
                baselineHash,
                sessionGeneration: serverGen,
                profile: mapped.validation.profile,
                expiresAt: Date.now() + 60 * 60 * 1000,
              });
            }
          }

          return withCors(
            Response.json(
              {
                ...mapped,
                originalSourceDigest: rawSourceDigest,
                ...(intakeToken ? { intakeToken } : {}),
                ...(!mapped.validation.valid && {
                  repairHint: repairHint(env, "input", mapped.validation.errors,
                    "Correct the source using humanInputGaps and validation.errors, then resubmit input."),
                }),
                quota: check.snapshot,
              },
              { headers: quotaHeaders }
            )
          );
        }

        // 8B-2. POST /api/v1/batch-map (Multi-invoice European CSV batch)
        if (pathname === "/api/v1/batch-map") {
          const body = parsedBody as { csv?: string; profile?: InvoiceProfile } | null;
          if (!body?.csv || typeof body.csv !== "string" || !body.csv.trim()) {
            return withCors(
              Response.json(
                { error: "BAD_REQUEST", message: "Provide 'csv' text containing one or more invoices." },
                { status: 400, headers: quotaHeaders }
              )
            );
          }
          try {
            const batch = parseCsvBatch(body.csv, body.profile ?? "FACTUR-X");
            const sourceDigest = await sha256Hex(body.csv);
            return withCors(
              Response.json(
                { ...batch, originalSourceDigest: sourceDigest, quota: check.snapshot },
                { headers: quotaHeaders }
              )
            );
          } catch (err) {
            return withCors(
              Response.json(
                { error: "CSV_PARSE_ERROR", message: err instanceof Error ? err.message : "Invalid CSV batch.", quota: check.snapshot },
                { status: 422, headers: quotaHeaders }
              )
            );
          }
        }

        // 8B-3. POST /api/v1/report (Free JSON/HTML Invoice Validation & Repair Report)
        if (pathname === "/api/v1/report") {
          const body = parsedBody as {
            invoice?: EN16931Invoice | string;
            originalInvoice?: EN16931Invoice;
            profile?: InvoiceProfile;
            format?: "json" | "html";
            conversationId?: string;
            invoiceId?: string;
            receiptId?: string;
          } | null;

          let reportInvoice: EN16931Invoice | null = null;
          let originalInvoice: EN16931Invoice | null = null;
          let repairLog: import("./engine/report").RepairDiffEntry[] | undefined;
          let originalSourceDigest: string | null = null;
          let managedInvoiceId: string | null = null;
          let managedRevision: number | null = null;
          let provenance: "server-verified-intake" | "stateless-client-submitted" = "stateless-client-submitted";

          // Authoritative server-managed invoice when conversationId + invoiceId are supplied.
          // Strict ownership verification: NEVER fall back to client-submitted data on auth failure!
          if (body?.conversationId && /^conv_[a-f0-9]{24}$/.test(body.conversationId) && body.invoiceId) {
            const owner = await resolveChatOwner(request, env);
            if (!owner) {
              return withCors(
                Response.json({ error: "FORBIDDEN", message: "Chat session authorization required." }, { status: 403, headers: quotaHeaders })
              );
            }
            const stub = env.INVOICE_AGENT.getByName(body.conversationId);
            const authInv = await stub.getAuthoritativeInvoice(body.invoiceId, owner.ownerHash);
            if (authInv && authInv.authorized === false) {
              return withCors(
                Response.json({ error: "FORBIDDEN", message: "You do not have access to this invoice conversation." }, { status: 403, headers: quotaHeaders })
              );
            }
            if (!authInv) {
              return withCors(
                Response.json({ error: "NOT_FOUND", message: "Invoice not found in this conversation." }, { status: 404, headers: quotaHeaders })
              );
            }
            reportInvoice = authInv.invoice;
            originalInvoice = authInv.originalInvoice;
            repairLog = authInv.repairLog;
            originalSourceDigest = authInv.sourceDigest;
            managedInvoiceId = authInv.invoiceId;
            managedRevision = authInv.revision;
            provenance = authInv.sourceDigest ? "server-verified-intake" : "stateless-client-submitted";
          }

          if (!reportInvoice) {
            const rawTarget = extractInvoiceTarget(parsedBody, false);
            if (!rawTarget) {
              return withCors(
                Response.json({ error: "BAD_REQUEST", message: "Provide 'invoice' to generate a validation report." }, { status: 400, headers: quotaHeaders })
              );
            }
            const normalized = normalizeInvoiceAliases(rawTarget);
            reportInvoice = normalized.invoice;
            if (body?.originalInvoice) originalInvoice = body.originalInvoice;
          }

          const targetProfile = body?.profile ?? reportInvoice.profile ?? "FACTUR-X";
          const validation = validateInvoice(reportInvoice, { profile: targetProfile });

          let exportedArtifacts: import("./engine/compile-service").ExportArtifactRecord[] = [];
          let receiptId: string | null = null;
          if (body?.receiptId) {
            const rcpt = await tenant.stub.getExportReceipt(tenant.workspaceId, body.receiptId);
            if (rcpt && rcpt.profile === targetProfile) {
              const contentHash = await computeInvoiceContentHash({ ...reportInvoice, profile: targetProfile }, targetProfile);
              const matchesContent = rcpt.invoiceFingerprint !== "" && rcpt.invoiceFingerprint === contentHash;
              const matchesManaged =
                managedInvoiceId === null ||
                (rcpt.invoiceId === managedInvoiceId && rcpt.revision === managedRevision);
              if (matchesContent && matchesManaged) {
                receiptId = rcpt.receiptId;
                exportedArtifacts = rcpt.artifacts as import("./engine/compile-service").ExportArtifactRecord[];
              }
            }
          }

          const reportData = buildValidationReportData({
            invoice: reportInvoice,
            originalInvoice,
            validation,
            provenance,
            originalSourceDigest,
            receiptId,
            exportedArtifacts,
            repairLog,
          });

          if (body?.format === "html") {
            const html = renderValidationReportHtml(reportData);
            const safeId = (reportInvoice.invoiceNumber || "invoice").replace(/[^A-Za-z0-9_-]+/g, "_");
            return new Response(html, {
              status: 200,
              headers: {
                ...quotaHeaders,
                "Content-Type": "text/html; charset=utf-8",
                "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
                "X-Content-Type-Options": "nosniff",
                "Cache-Control": "private, no-store",
                "Content-Disposition": `attachment; filename="validation-report-${safeId}.html"`,
              },
            });
          }

          return withCors(
            Response.json(reportData, {
              status: 200,
              headers: { ...quotaHeaders, "Cache-Control": "private, no-store" },
            })
          );
        }

        // 8C. POST /api/v1/steer
        if (pathname === "/api/v1/steer") {
          const body = parsedBody as {
            isSample?: boolean;
            invoice?: EN16931Invoice;
            instruction?: string;
            profile?: InvoiceProfile;
          } | null;

          if (!body?.invoice || !body?.instruction?.trim()) {
            return withCors(
              Response.json(
                {
                  error: "BAD_REQUEST",
                  message: "Provide both 'invoice' (canonical EN16931Invoice) and plain-English 'instruction'.",
                },
                { status: 400, headers: quotaHeaders }
              )
            );
          }

          let steerAiResvId: string | null = null;
          let steerAllowAi = check.allowAi && Boolean(env.AI);
          if (steerAllowAi) {
            const reqResvId = `air_str_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`;
            const resv = await tenant.stub.reserveAiTokens({
              workspaceId: tenant.workspaceId,
              reservationId: reqResvId,
              maxTokens: 4096,
              ttlMs: 300_000,
            });
            if (resv.ok) steerAiResvId = resv.reservationId;
            else steerAllowAi = false;
          }
          let steered;
          try {
            steered = await steerInvoice(body.invoice, body.instruction, {
              ai: env.AI,
              allowAi: steerAllowAi,
              profile: body.profile,
            });
          } finally {
            if (steerAiResvId) {
              const attempted = Boolean(steered?.aiAttempted);
              const tokens = steered?.aiTokensUsed ?? 0;
              const hasUnknownUsage = Boolean(steered?.aiCallFailed);
              ctx.waitUntil(
                tenant.stub.reconcileAiTokens({
                  workspaceId: tenant.workspaceId,
                  reservationId: steerAiResvId,
                  actualTokens: hasUnknownUsage ? undefined : tokens,
                  releaseFull: !attempted,
                })
              );
            }
          }

          recordRun(steered.validation.valid, steered);

          if (!isSample && !steered.validation.valid && steered.validation.errors.length > 0) {
            const first = steered.validation.errors[0];
            emitOps(ctx, request, {
              app: OPS_APP,
              kind: "friction",
              route: pathname,
              category: "verifier_fail",
              rule: first.ruleId || "EN16931_STEER_FAIL",
              message: sanitizeOpsMessage(
                `${steered.validation.profile}: ${steered.validation.errors.length} error(s) — ${first.ruleId} (${first.btCode}): ${first.message}`
              ),
            });
          }

          return withCors(
            Response.json(
              { ...steered, quota: check.snapshot },
              { headers: quotaHeaders }
            )
          );
        }

        // 8D. POST /api/v1/compile
        if (pathname === "/api/v1/compile") {
          const body = parsedBody as {
            isSample?: boolean;
            invoice?: EN16931Invoice | string;
            payload?: unknown;
            data?: unknown;
            json?: unknown;
            document?: unknown;
            body?: unknown;
            profile?: InvoiceProfile;
            format?: "facturx-pdf" | "ubl" | "cii" | "all";
            allowInvalidDraft?: boolean;
            recalculateTotals?: boolean;
            conversationId?: string;
            invoiceId?: string;
            revision?: number;
          } | null;

          let baseInvoice: EN16931Invoice | null = null;
          let managedInvoiceId: string | undefined;
          let managedRevision: number | undefined;
          if (body?.conversationId && /^conv_[a-f0-9]{24}$/.test(body.conversationId) && body.invoiceId) {
            const owner = await resolveChatOwner(request, env);
            if (!owner) {
              return withCors(
                Response.json({ error: "FORBIDDEN", message: "Chat session authorization required." }, { status: 403, headers: quotaHeaders })
              );
            }
            const stub = env.INVOICE_AGENT.getByName(body.conversationId);
            const authInv = await stub.getAuthoritativeInvoice(body.invoiceId, owner.ownerHash);
            if (authInv && authInv.authorized === false) {
              return withCors(
                Response.json({ error: "FORBIDDEN", message: "You do not have access to this invoice conversation." }, { status: 403, headers: quotaHeaders })
              );
            }
            if (!authInv) {
              return withCors(
                Response.json({ error: "NOT_FOUND", message: "Invoice not found in this conversation." }, { status: 404, headers: quotaHeaders })
              );
            }
            if (typeof body.revision !== "number") {
              return withCors(
                Response.json(
                  { error: "REVISION_REQUIRED", message: "Managed compilation requires an explicit numeric 'revision'." },
                  { status: 400, headers: quotaHeaders }
                )
              );
            }
            if (authInv.revision !== body.revision) {
              return withCors(
                Response.json(
                  { error: "REVISION_CONFLICT", message: `Invoice revision ${body.revision} is stale (current is ${authInv.revision}).` },
                  { status: 409, headers: quotaHeaders }
                )
              );
            }
            managedInvoiceId = authInv.invoiceId;
            managedRevision = authInv.revision;
            const clonedAuth = structuredClone(authInv.invoice);
            if (authInv.reviewItems.length > 0) {
              clonedAuth.reviewItems = authInv.reviewItems;
            } else {
              delete clonedAuth.reviewItems;
            }
            baseInvoice = clonedAuth;
          } else {
            const rawTarget = extractInvoiceTarget(parsedBody, false);
            if (!rawTarget) {
              return withCors(
                Response.json(
                  {
                    error: "BAD_REQUEST", message: "Provide 'invoice' to compile.",
                    repairHint: repairHint(env, "invoice", [], "Pass the invoice object under invoice."),
                  },
                  { status: 400, headers: quotaHeaders }
                )
              );
            }
            let normalized;
            try {
              normalized = normalizeInvoiceAliases(rawTarget);
            } catch (parseErr) {
              const parseMsg = parseErr instanceof Error ? parseErr.message : String(parseErr);
              return withCors(
                Response.json(
                  { error: "BAD_REQUEST", message: parseMsg, quota: check.snapshot },
                  { status: 400, headers: quotaHeaders }
                )
              );
            }
            baseInvoice = normalized.invoice;
          }

          const format = body?.format ?? "facturx-pdf";
          const targetProfile: InvoiceProfile =
            body?.profile ??
            (format === "ubl" && baseInvoice.profile === "FACTUR-X"
              ? "PEPPOL-BIS-3"
              : baseInvoice.profile) ??
            (format === "ubl" ? "PEPPOL-BIS-3" : "FACTUR-X");
          let inv: EN16931Invoice = { ...baseInvoice, profile: targetProfile };
          if (body?.recalculateTotals) {
            inv = applyRecalculateTotals(inv);
          }

          const validation = validateInvoice(inv, { profile: targetProfile });
          if (!isSample && !validation.valid && validation.errors.length > 0) {
            const first = validation.errors[0];
            emitOps(ctx, request, {
              app: OPS_APP,
              kind: "friction",
              route: pathname,
              category: "verifier_fail",
              rule: first.ruleId || "EN16931_COMPILE_FAIL",
              message: sanitizeOpsMessage(
                `${targetProfile}: ${validation.errors.length} error(s) — ${first.ruleId} (${first.btCode}): ${first.message}`
              ),
            });
          }
          if (!validation.valid && !body?.allowInvalidDraft) {
            recordRun(false, { error: "EN16931_VALIDATION_FAILED", validation });
            return withCors(
              Response.json(
                {
                  error: "EN16931_VALIDATION_FAILED",
                  message: `Refusing to compile invalid ${targetProfile} invoice (${validation.errors.length} rule violation(s)). Fix the reported errors or set allowInvalidDraft: true for inspection.`,
                  validation,
                  repairHint: invoiceRepairHint(env, validation.errors),
                  quota: check.snapshot,
                },
                { status: 422, headers: quotaHeaders }
              )
            );
          }

          const isFullyValid = validation.valid && validation.status !== "REVIEW_REQUIRED";
          if (parsedBody?.preview === true) {
            if (format !== "ubl" && format !== "cii") return withCors(Response.json({ error: "XML_ONLY" }, { status: 400 }));
            const xml = format === "ubl" ? compileUblXml(inv) : compileCiiXml(inv);
            return withCors(new Response(xml.slice(0, Math.min(1500, Math.floor(xml.length / 2))) + "\n…", {
              headers: { ...quotaHeaders, "X-Invoice-Valid": String(isFullyValid), "Content-Type": "text/plain; charset=utf-8" },
            }));
          }
          const compileHeaders: Record<string, string> = { ...quotaHeaders, "X-Invoice-Valid": String(isFullyValid) };
          const sampleExempt = body?.isSample === true && await isSampleExport(inv);
          const idempotencyKey = request.headers.get("Idempotency-Key")?.trim() || undefined;
          const controlled = await executeControlledCompile({
            invoice: inv,
            profile: targetProfile,
            format: format as CompileFormat,
            allowInvalidDraft: body?.allowInvalidDraft,
            sampleExempt,
            operation: "rest:/api/v1/compile",
            workspaceId: tenant.workspaceId,
            rawApiKey: tenant.rawApiKey,
            idempotencyKey,
            invoiceId: managedInvoiceId,
            revision: managedRevision,
            ledgerStub: tenant.stub,
          });

          if (!controlled.ok) {
            if (controlled.status === 402 && controlled.snapshot) {
              return withCors(buildPaymentRequiredResponse(controlled.snapshot, env));
            }
            return withCors(
              Response.json(
                {
                  error: controlled.error,
                  message: controlled.message,
                  ...(controlled.validation ? { validation: controlled.validation } : {}),
                  quota: controlled.snapshot ?? check.snapshot,
                },
                { status: controlled.status, headers: quotaHeaders }
              )
            );
          }

          compileHeaders["X-Quota-Remaining"] = quotaHeaders["X-Quota-Remaining"] = String(controlled.snapshot.quotaRemaining);
          if (controlled.receiptId) compileHeaders["X-Export-Receipt-Id"] = controlled.receiptId;
          const safeId = (inv.invoiceNumber || "invoice").replace(/[^A-Za-z0-9_-]+/g, "_");

          if (format === "ubl" && controlled.ublXml) {
            recordRun(validation.valid, { validation, ublXml: controlled.ublXml });
            return withCors(
              new Response(controlled.ublXml, {
                status: 200,
                headers: {
                  ...compileHeaders,
                  "Content-Type": "application/xml; charset=utf-8",
                  "Content-Disposition": `attachment; filename="peppol-ubl-${safeId}.xml"`,
                },
              })
            );
          }

          if (format === "cii" && controlled.ciiXml) {
            recordRun(validation.valid, { validation, ciiXml: controlled.ciiXml });
            return withCors(
              new Response(controlled.ciiXml, {
                status: 200,
                headers: {
                  ...compileHeaders,
                  "Content-Type": "application/xml; charset=utf-8",
                  "Content-Disposition": `attachment; filename="facturx-cii-${safeId}.xml"`,
                },
              })
            );
          }

          if (format === "facturx-pdf" && controlled.pdfBytes) {
            recordRun(validation.valid, { validation, ciiXml: controlled.ciiXml });
            return withCors(
              new Response(controlled.pdfBytes, {
                status: 200,
                headers: {
                  ...compileHeaders,
                  "Content-Type": "application/pdf",
                  "Content-Disposition": `attachment; filename="${controlled.pdfFileName}"`,
                },
              })
            );
          }

          if (format === "all") {
            recordRun(validation.valid, { validation, ublXml: controlled.ublXml, ciiXml: controlled.ciiXml });
            return withCors(
              Response.json(
                {
                  validation,
                  ...(controlled.ublXml ? { ublXml: controlled.ublXml } : {}),
                  ...(controlled.ciiXml ? { ciiXml: controlled.ciiXml } : {}),
                  ...(controlled.pdfBytes
                    ? {
                        facturXPdfFileName: controlled.pdfFileName,
                        facturXPdfBase64: uint8ToBase64(controlled.pdfBytes),
                      }
                    : {}),
                  ...(controlled.receiptId ? { receiptId: controlled.receiptId } : {}),
                  artifacts: controlled.artifacts,
                  quota: controlled.snapshot,
                },
                { headers: quotaHeaders }
              )
            );
          }

          return withCors(
            Response.json(
              {
                error: "BAD_REQUEST",
                message: "Unsupported 'format'. Expected 'facturx-pdf', 'ubl', 'cii', or 'all'.",
              },
              { status: 400, headers: quotaHeaders }
            )
          );
        }
      }

      return withCors(
        Response.json(
          {
            error: "NOT_FOUND",
            message: `No route matched ${method} ${pathname}. Visit /docs for the REST & MCP API reference.`,
          },
          { status: 404 }
        )
      );
    } catch (err) {
      const privateInput = pathname === "/mcp" || pathname === "/api/v1/map";
      const msg = privateInput ? "Invoice processing failed." : err instanceof Error ? err.message : String(err);
      emitOps(ctx, request, {
        app: OPS_APP,
        kind: "error",
        route: pathname,
        errorName: err instanceof Error ? err.name : "Error",
        message: sanitizeOpsMessage(msg || "Unexpected server error"),
        stack: !privateInput && err instanceof Error ? err.stack : undefined,
      });
      console.error(
        JSON.stringify({
          message: "unhandled_worker_error",
          method,
          path: pathname,
          error: msg,
        })
      );
      return withCors(
        Response.json(
          {
            error: "INTERNAL_SERVER_ERROR",
            message: msg || "Unexpected server error while processing request.",
          },
          { status: 500 }
        )
      );
    }
  },
} satisfies ExportedHandler<Env>;
