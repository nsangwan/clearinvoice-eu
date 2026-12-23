import { CLEARINVOICE_CANONICAL_ORIGIN } from "../distribution";
import { OPS_APP, emitOps } from "../opsTelemetry";
import { CLEARINVOICE_ICON_SVG } from "../ui/icon";

export const CLOCKIFY_ADDON_KEY = "pistack-clearinvoice-eu";
export const CLOCKIFY_ADDON_NAME = "ClearInvoice EU — XRechnung & ZUGFeRD";
export const CLOCKIFY_ADDON_DESCRIPTION =
  "Convert Clockify invoices into EN 16931 XRechnung 3.0.2 XML and ZUGFeRD/Factur-X PDF/A-3 for Germany's B2B e-invoicing mandate.";
export const CLOCKIFY_DEFAULT_BACKEND_URL = "https://api.clockify.me/api";
export const CLOCKIFY_FETCH_TIMEOUT_MS = 10_000;

export const CLOCKIFY_MANIFEST_SCHEMA_VERSION = "1.6";
export const CLOCKIFY_ICON_SVG = CLEARINVOICE_ICON_SVG;

export const CLOCKIFY_PUBLIC_ASSET_HEADERS: Readonly<Record<string, string>> = {
  "Cache-Control": "public, max-age=300",
  "Access-Control-Allow-Origin": "*",
  "X-Content-Type-Options": "nosniff",
};

const CLOCKIFY_HOST_RE = /^([a-z0-9-]+\.)?clockify\.me$/i;
const WORKSPACE_ID_RE = /^[a-zA-Z0-9_-]{4,64}$/;

export interface ClockifyManifest {
  schemaVersion: string;
  key: string;
  name: string;
  description: string;
  baseUrl: string;
  minimalSubscriptionPlan: "FREE" | "BASIC" | "STANDARD" | "PRO" | "ENTERPRISE";
  iconPath: string;
  scopes: string[];
  components: Array<{
    type: string;
    label: string;
    accessLevel: "ADMINS" | "EVERYONE";
    path: string;
    iconPath?: string;
  }>;
  lifecycle: Array<{
    type: "INSTALLED" | "DELETED" | "SETTINGS_UPDATED" | "STATUS_CHANGED";
    path: string;
  }>;
}

export function buildClockifyManifest(): ClockifyManifest {
  return {
    schemaVersion: CLOCKIFY_MANIFEST_SCHEMA_VERSION,
    key: CLOCKIFY_ADDON_KEY,
    name: CLOCKIFY_ADDON_NAME,
    description: CLOCKIFY_ADDON_DESCRIPTION,
    baseUrl: CLEARINVOICE_CANONICAL_ORIGIN,
    minimalSubscriptionPlan: "STANDARD",
    iconPath: "/clockify/icon.svg",
    scopes: ["INVOICE_READ", "CLIENT_READ", "WORKSPACE_READ"],
    components: [
      {
        type: "sidebar",
        label: "XRechnung / ZUGFeRD",
        accessLevel: "ADMINS",
        path: "/clockify/sidebar",
        iconPath: "/clockify/icon.svg",
      },
    ],
    lifecycle: [
      { type: "INSTALLED", path: "/clockify/lifecycle/installed" },
      { type: "DELETED", path: "/clockify/lifecycle/deleted" },
    ],
  };
}

/**
 * Verified built-in German agency sample invoice for 1-click Clockify Marketplace review
 * and standalone sidebar verification. Produces valid EN 16931 / XRechnung 3.0.2 & ZUGFeRD output.
 */
export const SAMPLE_CLOCKIFY_GERMAN_AGENCY_INVOICE = {
  invoiceNumber: "CLK-2026-0148",
  issueDate: "2026-05-15",
  dueDate: "2026-06-14",
  currency: "EUR",
  buyerReference: "991-12345-73",
  seller: {
    name: "Nordstern Digitalberatung GmbH",
    vatId: "DE298451203",
    address: {
      line1: "Torstrasse 114",
      city: "Berlin",
      postalCode: "10119",
      countryCode: "DE",
    },
    contact: {
      name: "Lena Brandt",
      phone: "+49 30 55578910",
      email: "billing@nordstern-digital.example",
    },
    endpointId: "billing@nordstern-digital.example",
    endpointScheme: "EM",
  },
  buyer: {
    name: "IsarTech Maschinenbau GmbH",
    vatId: "DE314908712",
    address: {
      line1: "Maximilianstrasse 42",
      city: "Muenchen",
      postalCode: "80539",
      countryCode: "DE",
    },
    endpointId: "ap@isartech.example",
    endpointScheme: "EM",
  },
  payment: {
    meansCode: "58",
    iban: "DE89370400440532013000",
    accountName: "Nordstern Digitalberatung GmbH",
    paymentTerms: "Zahlbar innerhalb von 30 Tagen ohne Abzug.",
  },
  lines: [
    {
      id: "1",
      name: "Clockify Sprint 18 — Frontend & API Engineering",
      description: "Tracked billable engineering hours (May 2026)",
      quantity: 32,
      unitCode: "HUR",
      unitPrice: 135,
      taxCategory: "S",
      taxPercent: 19,
    },
    {
      id: "2",
      name: "Clockify Sprint 18 — QA & Release Verification",
      description: "Automated test suite & staging sign-off",
      quantity: 8,
      unitCode: "HUR",
      unitPrice: 115,
      taxCategory: "S",
      taxPercent: 19,
    },
  ],
} as const;

export interface ClockifyInvoiceSummary {
  id: string;
  invoiceNumber: string;
  clientName: string;
  status: string;
  issueDate: string;
  dueDate: string;
  currency: string;
  totalAmount: number;
  lineCount: number;
  mapperPayload: Record<string, unknown>;
}

/**
 * Strict SSRF guard for Clockify backend URLs.
 * Only allows HTTPS URLs whose hostname strictly matches ^([a-z0-9-]+\.)?clockify\.me$
 * with no embedded credentials, custom ports, query strings, or fragments.
 */
export function validateClockifyBackendUrl(rawUrl?: unknown): string | null {
  if (rawUrl === undefined || rawUrl === null || rawUrl === "") {
    return CLOCKIFY_DEFAULT_BACKEND_URL;
  }
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return CLOCKIFY_DEFAULT_BACKEND_URL;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.port) return null;
  if (parsed.search || parsed.hash) return null;
  if (!CLOCKIFY_HOST_RE.test(parsed.hostname)) return null;

  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  if (cleanPath !== "" && cleanPath !== "/api") return null;
  return `${parsed.origin}${cleanPath}`;
}

// Clockify's SPKI verification key, published under "Token verification".
// https://dev-docs.marketplace.cake.com/clockify/build/authentication-and-authorization.html
const CLOCKIFY_PUBLIC_KEY = `MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAubktufFNO/op+E5WBWL6
/Y9QRZGSGGCsV00FmPRl5A0mSfQu3yq2Yaq47IlN0zgFy9IUG8/JJfwiehsmbrKa
49t/xSkpG1u9w1GUyY0g4eKDUwofHKAt3IPw0St4qsWLK9mO+koUo56CGQOEpTui
5bMfmefVBBfShXTaZOtXPB349FdzSuYlU/5o3L12zVWMutNhiJCKyGfsuu2uXa9+
6uQnZBw1wO3/QEci7i4TbC+ZXqW1rCcbogSMORqHAP6qSAcTFRmrjFAEsOWiUUhZ
rLDg2QJ8VTDghFnUhYklNTJlGgfo80qEWe1NLIwvZj0h3bWRfrqZHsD/Yjh0duk6
yQIDAQAB`;

function decodeBase64Url(segment: string): Uint8Array<ArrayBuffer> {
  const binary = atob(segment.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

async function verifyLifecycleToken(token: string | null, verificationKey: string) {
  if (!token || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) return null;
  const [header, payload, signature] = token.split(".");
  try {
    const metadata = JSON.parse(new TextDecoder().decode(decodeBase64Url(header)));
    if (metadata.alg !== "RS256") return null;
    const key = await crypto.subtle.importKey(
      "spki", decodeBase64Url(verificationKey.replace(/\s/g, "")),
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]
    );
    const valid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5", key, decodeBase64Url(signature),
      new TextEncoder().encode(header + "." + payload)
    );
    if (!valid) return null;
    const claims = decodeClockifyJwtPayload(token);
    if (claims?.iss !== "clockify" || claims.sub !== CLOCKIFY_ADDON_KEY || claims.type !== "addon") return null;
    const now = Date.now() / 1000;
    if (claims.exp !== undefined && (typeof claims.exp !== "number" || claims.exp <= now)) return null;
    if (claims.nbf !== undefined && (typeof claims.nbf !== "number" || claims.nbf > now)) return null;
    return claims;
  } catch {
    return null;
  }
}

/**
 * Safely decodes the middle payload segment of a Clockify JWT to extract workspaceId / backendUrl.
 * Never trusts backendUrl without passing it through validateClockifyBackendUrl.
 */
export function decodeClockifyJwtPayload(token: string): Record<string, unknown> | null {
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const decoded = new TextDecoder().decode(decodeBase64Url(parts[1]));
    const parsed = JSON.parse(decoded);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function normalizeIsoDate(value: unknown, fallback: string): string {
  if (typeof value !== "string" || !value.trim()) return fallback;
  const trimmed = value.trim();
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(trimmed);
  return match ? match[1] : fallback;
}

function toFiniteNumber(value: unknown, fallback = 0): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function parseClockifyMoney(value: unknown): number {
  const raw =
    value && typeof value === "object" && !Array.isArray(value)
      ? toFiniteNumber((value as Record<string, unknown>).amount ?? (value as Record<string, unknown>).value, 0)
      : toFiniteNumber(value, 0);
  return Math.round(raw) / 100;
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function parseClockifyAddress(rawAddress: unknown): {
  line1?: string;
  postalCode?: string;
  city?: string;
  countryCode: string;
} {
  if (typeof rawAddress !== "string" || !rawAddress.trim()) {
    return { countryCode: "DE" };
  }
  const parts = rawAddress
    .split(/[\r\n,]+/)
    .map((p) => p.trim())
    .filter(Boolean);

  let line1: string | undefined;
  let postalCode: string | undefined;
  let city: string | undefined;
  let countryCode = "DE";

  for (const part of parts) {
    if (/^(?:DE|AT|CH|FR|NL|BE|LU|IT|ES|PL|DK|SE|NO|FI|IE|PT|CZ)$/i.test(part)) {
      countryCode = part.toUpperCase();
      continue;
    }
    if (/^(?:germany|deutschland)$/i.test(part)) {
      countryCode = "DE";
      continue;
    }
    const zipCity = /^(?:[A-Z]{1,2}-)?(\d{4,5})\s+(.+)$/i.exec(part);
    if (zipCity && !postalCode) {
      postalCode = zipCity[1];
      city = zipCity[2].trim();
      continue;
    }
    if (!line1) {
      line1 = part;
    }
  }

  return {
    ...(line1 ? { line1 } : {}),
    ...(postalCode ? { postalCode } : {}),
    ...(city ? { city } : {}),
    countryCode,
  };
}

function itemHasTax1(applyTaxes: unknown): boolean {
  if (applyTaxes === undefined || applyTaxes === null) return true;
  if (typeof applyTaxes === "boolean") return applyTaxes;
  if (Array.isArray(applyTaxes)) {
    return applyTaxes.some((t) => String(t).includes("TAX1"));
  }
  return String(applyTaxes).includes("TAX1");
}

export function mapClockifyInvoice(raw: Record<string, unknown>, index = 0): ClockifyInvoiceSummary {
  const today = new Date().toISOString().slice(0, 10);
  const id = String(raw.id ?? raw.invoiceId ?? `clk-${index + 1}`).trim();
  const invoiceNumber = String(
    raw.invoiceNumber ?? raw.number ?? (id ? `CLK-${id.slice(0, 10)}` : `CLK-${index + 1}`)
  ).trim();
  const clientName = String(
    raw.clientName ??
      (raw.client && typeof raw.client === "object" ? (raw.client as Record<string, unknown>).name : undefined) ??
      "Clockify Client"
  ).trim();
  const sellerName = String(
    raw.companyName ??
      (raw.company && typeof raw.company === "object" ? (raw.company as Record<string, unknown>).name : undefined) ??
      "Clockify Workspace"
  ).trim();
  const status = String(raw.status ?? "DRAFT").trim().toUpperCase();
  const issueDate = normalizeIsoDate(raw.issuedDate ?? raw.issueDate ?? raw.createdAt, today);
  const dueDate = normalizeIsoDate(raw.dueDate, issueDate);
  const currencyRaw = String(raw.currency ?? raw.currencyCode ?? "EUR").trim().toUpperCase();
  const currency = /^[A-Z]{3}$/.test(currencyRaw) ? currencyRaw : "EUR";

  const defaultTaxRate = toFiniteNumber(raw.tax ?? raw.taxPercent ?? raw.taxRate, 19);
  const rawItems = Array.isArray(raw.items)
    ? raw.items
    : Array.isArray(raw.lineItems)
      ? raw.lineItems
      : [];

  const mappedLines = rawItems
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
    .map((item, idx) => {
      const qty = toFiniteNumber(item.quantity, 1) || 1;
      const unitPrice =
        item.unitPrice != null
          ? parseClockifyMoney(item.unitPrice)
          : item.rate != null
            ? parseClockifyMoney(item.rate)
            : round2(parseClockifyMoney(item.amount) / qty);
      const itemTax = !itemHasTax1(item.applyTaxes)
        ? 0
        : item.tax !== undefined || item.taxPercent !== undefined || item.taxRate !== undefined
          ? toFiniteNumber(item.tax ?? item.taxPercent ?? item.taxRate, defaultTaxRate)
          : defaultTaxRate;
      const itemName = String(item.description ?? item.itemType ?? item.name ?? `Service item ${idx + 1}`).trim();
      const itemTypeStr = String(item.itemType ?? "");
      return {
        id: String(idx + 1),
        name: itemName || `Service item ${idx + 1}`,
        quantity: qty,
        unitCode: itemTypeStr === "Service" || itemTypeStr.toUpperCase().includes("TIME") ? "HUR" : "C62",
        unitPrice: round2(unitPrice),
        taxCategory: itemTax > 0 ? "S" : "Z",
        taxPercent: itemTax,
      };
    });

  const rawTotal = parseClockifyMoney(raw.amount ?? raw.total ?? raw.balance);
  const computedNet = mappedLines.reduce((sum, ln) => sum + ln.quantity * ln.unitPrice, 0);
  const totalAmount = rawTotal > 0 ? round2(rawTotal) : round2(computedNet);

  const lines =
    mappedLines.length > 0
      ? mappedLines
      : [
          {
            id: "1",
            name: String(raw.subject ?? raw.note ?? `Clockify Invoice ${invoiceNumber}`).trim(),
            quantity: 1,
            unitCode: "C62",
            unitPrice: totalAmount > 0 ? totalAmount : 0,
            taxCategory: defaultTaxRate > 0 ? "S" : "Z",
            taxPercent: defaultTaxRate,
          },
        ];

  const mapperPayload: Record<string, unknown> = {
    source: "clockify",
    invoiceNumber,
    issueDate,
    dueDate,
    currency,
    seller: {
      name: sellerName,
      address: parseClockifyAddress(raw.companyAddress),
    },
    buyer: {
      name: clientName,
      address: parseClockifyAddress(raw.clientAddress),
    },
    lines,
    ...(typeof raw.note === "string" && raw.note.trim() ? { notes: [raw.note.trim()] } : {}),
  };

  return {
    id,
    invoiceNumber,
    clientName,
    status,
    issueDate,
    dueDate,
    currency,
    totalAmount,
    lineCount: lines.length,
    mapperPayload,
  };
}

export async function handleClockifyLifecycle(
  request: Request,
  ctx: ExecutionContext,
  eventType: "INSTALLED" | "DELETED",
  verificationKey = CLOCKIFY_PUBLIC_KEY
): Promise<Response> {
  const noStore = { "Cache-Control": "no-store" };

  const claims = await verifyLifecycleToken(request.headers.get("X-Addon-Lifecycle-Token"), verificationKey);
  if (!claims) {
    return Response.json(
      { ok: false, error: "UNAUTHORIZED", message: "Missing or invalid X-Addon-Lifecycle-Token header." },
      { status: 401, headers: noStore }
    );
  }

  const rawText = await request.text().catch(() => "");
  if (!rawText.trim()) {
    return Response.json(
      { ok: false, error: "BAD_REQUEST", message: "Expected a non-empty JSON object payload." },
      { status: 400, headers: noStore }
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return Response.json(
      { ok: false, error: "BAD_REQUEST", message: "Malformed JSON payload." },
      { status: 400, headers: noStore }
    );
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return Response.json(
      { ok: false, error: "BAD_REQUEST", message: "Lifecycle payload must be a JSON object." },
      { status: 400, headers: noStore }
    );
  }

  const rec = parsed as Record<string, unknown>;
  const addonId = typeof rec.addonId === "string" ? rec.addonId.trim() : "";
  const workspaceId = typeof rec.workspaceId === "string" ? rec.workspaceId.trim() : "";
  if (!addonId || !workspaceId) {
    return Response.json(
      {
        ok: false,
        error: "BAD_REQUEST",
        message: "Lifecycle payload must include non-empty addonId and workspaceId.",
      },
      { status: 400, headers: noStore }
    );
  }

  if ((claims.addonId !== undefined && claims.addonId !== addonId) ||
      (claims.workspaceId !== undefined && claims.workspaceId !== workspaceId)) {
    return Response.json({ ok: false, error: "UNAUTHORIZED" }, { status: 401, headers: noStore });
  }

  const pathname = new URL(request.url).pathname;
  if (eventType === "INSTALLED") {
    emitOps(ctx, request, {
      app: OPS_APP,
      kind: "funnel",
      stage: "lead_intent",
      route: pathname,
      context: "clockify_lifecycle_installed",
    });
  } else {
    console.log(
      JSON.stringify({
        message: "clockify_lifecycle_deleted",
        addonKey: CLOCKIFY_ADDON_KEY,
      })
    );
  }

  return Response.json(
    {
      ok: true,
      event: eventType,
      addonKey: CLOCKIFY_ADDON_KEY,
    },
    { status: 200, headers: noStore }
  );
}

export async function handleClockifyInvoices(
  request: Request,
  fetchImpl: typeof fetch = fetch
): Promise<Response> {
  const noStore = { "Cache-Control": "no-store" };

  let body: Record<string, unknown>;
  try {
    const parsed = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return Response.json(
        { ok: false, error: "BAD_REQUEST", message: "Request body must be a JSON object." },
        { status: 400, headers: noStore }
      );
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return Response.json(
      { ok: false, error: "BAD_REQUEST", message: "Invalid JSON request body." },
      { status: 400, headers: noStore }
    );
  }

  const authToken = typeof body.authToken === "string" ? body.authToken.trim() : "";
  if (!authToken) {
    return Response.json(
      { ok: false, error: "BAD_REQUEST", message: "Provide a Clockify add-on authToken." },
      { status: 400, headers: noStore }
    );
  }

  const jwtPayload = decodeClockifyJwtPayload(authToken);
  const rawWorkspaceId =
    typeof body.workspaceId === "string" && body.workspaceId.trim()
      ? body.workspaceId.trim()
      : typeof jwtPayload?.workspaceId === "string"
        ? jwtPayload.workspaceId.trim()
        : "";

  if (!rawWorkspaceId || !WORKSPACE_ID_RE.test(rawWorkspaceId)) {
    return Response.json(
      {
        ok: false,
        error: "INVALID_WORKSPACE_ID",
        message: "Provide a valid Clockify workspaceId or a Clockify add-on token containing workspaceId.",
      },
      { status: 400, headers: noStore }
    );
  }

  const rawBackendUrl =
    body.backendUrl !== undefined && body.backendUrl !== ""
      ? body.backendUrl
      : jwtPayload?.backendUrl;
  const validatedBase = validateClockifyBackendUrl(rawBackendUrl);
  if (!validatedBase) {
    return Response.json(
      {
        ok: false,
        error: "INVALID_BACKEND_URL",
        message: "backendUrl must be an HTTPS Clockify API URL (*.clockify.me).",
      },
      { status: 400, headers: noStore }
    );
  }

  const targetUrl = `${validatedBase}/v1/workspaces/${encodeURIComponent(rawWorkspaceId)}/invoices?page-size=25`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CLOCKIFY_FETCH_TIMEOUT_MS);

  try {
    const upstream = await fetchImpl(targetUrl, {
      method: "GET",
      headers: {
        "X-Addon-Token": authToken,
        Accept: "application/json",
      },
      redirect: "manual",
      signal: controller.signal,
    });

    if (upstream.status >= 300 && upstream.status < 400) {
      return Response.json(
        {
          ok: false,
          error: "CLOCKIFY_UPSTREAM_ERROR",
          message: "Clockify API returned an unexpected redirect.",
        },
        { status: 502, headers: noStore }
      );
    }

    if (upstream.status === 401 || upstream.status === 403) {
      return Response.json(
        {
          ok: false,
          error: "CLOCKIFY_AUTH_FAILED",
          message: "Clockify rejected the workspace add-on token. Reopen the add-on inside Clockify and try again.",
        },
        { status: 401, headers: noStore }
      );
    }

    if (!upstream.ok) {
      return Response.json(
        {
          ok: false,
          error: "CLOCKIFY_UPSTREAM_ERROR",
          message: `Clockify API returned HTTP ${upstream.status}.`,
        },
        { status: 502, headers: noStore }
      );
    }

    const upstreamJson = (await upstream.json().catch(() => null)) as unknown;
    const rawList = Array.isArray(upstreamJson)
      ? upstreamJson
      : upstreamJson &&
          typeof upstreamJson === "object" &&
          Array.isArray((upstreamJson as Record<string, unknown>).invoices)
        ? ((upstreamJson as Record<string, unknown>).invoices as unknown[])
        : [];

    const invoices = rawList
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object" && !Array.isArray(item)))
      .map((item, idx) => mapClockifyInvoice(item, idx));

    return Response.json(
      {
        ok: true,
        workspaceId: rawWorkspaceId,
        count: invoices.length,
        invoices,
      },
      { status: 200, headers: noStore }
    );
  } catch (err) {
    const isAbort = err instanceof Error && err.name === "AbortError";
    return Response.json(
      {
        ok: false,
        error: isAbort ? "CLOCKIFY_TIMEOUT" : "CLOCKIFY_NETWORK_ERROR",
        message: isAbort
          ? "Clockify API request timed out after 10 seconds."
          : "Could not reach the Clockify API.",
      },
      { status: isAbort ? 504 : 502, headers: noStore }
    );
  } finally {
    clearTimeout(timer);
  }
}
