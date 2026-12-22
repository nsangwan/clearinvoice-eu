import { mapMessyInputToEn16931 } from "../ai";
import {
  EN16931Invoice,
  InvoiceProfile,
  compileCiiXml,
  compileFacturXPdf,
  compileUblXml,
  validateInvoice,
} from "../engine";

export const FRESHBOOKS_AUTHORIZE_URL = "https://auth.freshbooks.com/oauth/authorize";
export const FRESHBOOKS_TOKEN_URL = "https://api.freshbooks.com/auth/oauth/token";
export const FRESHBOOKS_IDENTITY_URL = "https://api.freshbooks.com/auth/api/v1/users/me";
export const FRESHBOOKS_API_BASE = "https://api.freshbooks.com/accounting/account";
export const FRESHBOOKS_SCOPES = ["user:profile:read", "user:invoices:read"] as const;
const FRESHBOOKS_USER_AGENT = "ClearInvoice-EU/1.0 (+https://clearinvoice.pistacks.com)";

export const FRESHBOOKS_STATE_COOKIE = "fb_oauth_state";
export const FRESHBOOKS_SESSION_COOKIE = "fb_session";

const STATE_TTL_SECONDS = 600; // 10 minutes
const SESSION_TTL_SECONDS = 43200; // 12 hours
const TOKEN_REFRESH_BUFFER_MS = 60_000;

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface FreshBooksConfig {
  configured: boolean;
  missing: string[];
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export interface FreshBooksBusinessAddress {
  line1?: string;
  city?: string;
  postalCode?: string;
  country?: string;
}

export interface FreshBooksSession {
  accessToken: string;
  refreshToken: string;
  expiresAt: number; // epoch ms
  accountId: string;
  businessId?: number;
  businessName: string;
  userEmail: string;
  userName?: string;
  businessAddress?: FreshBooksBusinessAddress;
  connectedAt: string;
}

export interface FreshBooksInvoiceSummary {
  invoiceid: number;
  invoiceNumber: string;
  organization: string;
  createDate: string;
  dueDate: string;
  currencyCode: string;
  amount: string;
  status: string;
  poNumber: string;
  lineCount: number;
}

export interface FreshBooksSupplementalOverrides {
  seller?: {
    name?: string;
    vatId?: string;
    email?: string;
    phone?: string;
    iban?: string;
    address?: {
      line1?: string;
      city?: string;
      postalCode?: string;
      countryCode?: string;
    };
  };
  buyerReference?: string;
  actualDeliveryDate?: string;
  iban?: string;
}

export class FreshBooksApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "FreshBooksApiError";
    this.status = status;
    this.code = code;
  }
}

export function getFreshBooksConfig(env: Env, origin: string): FreshBooksConfig {
  const clientId = env.FRESHBOOKS_CLIENT_ID?.trim() || "";
  const clientSecret = env.FRESHBOOKS_CLIENT_SECRET?.trim() || "";
  const redirectUri =
    env.FRESHBOOKS_REDIRECT_URI?.trim() || `${origin}/api/integrations/freshbooks/callback`;
  const missing: string[] = [];
  if (!clientId) missing.push("FRESHBOOKS_CLIENT_ID");
  if (!clientSecret) missing.push("FRESHBOOKS_CLIENT_SECRET");
  return {
    configured: missing.length === 0,
    missing,
    clientId,
    clientSecret,
    redirectUri,
  };
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(input: string): Uint8Array | null {
  try {
    const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((input.length + 3) % 4);
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function parseCookies(cookieHeader: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = val;
  }
  return out;
}

function formatCookie(
  name: string,
  value: string,
  options: { maxAge: number; isHttps: boolean }
): string {
  const attrs = [
    `${name}=${value}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${options.maxAge}`,
  ];
  if (options.isHttps) attrs.push("Secure");
  return attrs.join("; ");
}

export function clearFreshBooksCookie(name: string, isHttps: boolean): string {
  return formatCookie(name, "", { maxAge: 0, isHttps });
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(`clearinvoice-fb-state-v1:${secret}`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
}

async function signStatePayload(payload: string, secret: string): Promise<string> {
  const key = await importHmacKey(secret);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return bytesToBase64Url(new Uint8Array(sig));
}

async function constantTimeStringEqual(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [da, db] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  return crypto.subtle.timingSafeEqual(da, db);
}

export async function createOAuthState(
  secret: string,
  isHttps: boolean,
  nowMs = Date.now()
): Promise<{ state: string; cookie: string }> {
  const rand = new Uint8Array(16);
  crypto.getRandomValues(rand);
  const state = bytesToHex(rand);
  const payload = `${state}.${nowMs}`;
  const sig = await signStatePayload(payload, secret);
  const cookie = formatCookie(FRESHBOOKS_STATE_COOKIE, `${payload}.${sig}`, {
    maxAge: STATE_TTL_SECONDS,
    isHttps,
  });
  return { state, cookie };
}

export async function verifyOAuthState(
  stateParam: string | null,
  cookieHeader: string | null,
  secret: string,
  nowMs = Date.now()
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!stateParam || !/^[a-f0-9]{32}$/.test(stateParam)) {
    return { ok: false, reason: "Missing or malformed OAuth state parameter." };
  }
  const rawCookie = parseCookies(cookieHeader)[FRESHBOOKS_STATE_COOKIE];
  if (!rawCookie) {
    return { ok: false, reason: "Missing OAuth state cookie. Start the connection from /integrations/freshbooks." };
  }
  const parts = rawCookie.split(".");
  if (parts.length !== 3) {
    return { ok: false, reason: "Malformed OAuth state cookie." };
  }
  const [cookieState, issuedAtStr, sig] = parts;
  const issuedAt = Number(issuedAtStr);
  if (!Number.isFinite(issuedAt) || nowMs - issuedAt > STATE_TTL_SECONDS * 1000 || issuedAt > nowMs + 60_000) {
    return { ok: false, reason: "OAuth state expired. Please reconnect your FreshBooks account." };
  }
  const expectedSig = await signStatePayload(`${cookieState}.${issuedAtStr}`, secret);
  const sigMatches = await constantTimeStringEqual(sig, expectedSig);
  if (!sigMatches) {
    return { ok: false, reason: "OAuth state signature verification failed." };
  }
  const stateMatches = await constantTimeStringEqual(stateParam, cookieState);
  if (!stateMatches) {
    return { ok: false, reason: "OAuth state parameter does not match the browser session." };
  }
  return { ok: true };
}

async function deriveSessionAesKey(secret: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`clearinvoice-fb-session-v1:${secret}`)
  );
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function createSessionCookie(
  session: FreshBooksSession,
  secret: string,
  isHttps: boolean
): Promise<string> {
  const key = await deriveSessionAesKey(secret);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const plaintext = new TextEncoder().encode(JSON.stringify(session));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plaintext)
  );
  const value = `${bytesToBase64Url(iv)}.${bytesToBase64Url(ciphertext)}`;
  return formatCookie(FRESHBOOKS_SESSION_COOKIE, value, {
    maxAge: SESSION_TTL_SECONDS,
    isHttps,
  });
}

const ACCOUNT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function isValidAccountId(value: unknown): value is string {
  return typeof value === "string" && ACCOUNT_ID_RE.test(value);
}

function assertValidAccountId(accountId: unknown): string {
  if (!isValidAccountId(accountId)) {
    throw new FreshBooksApiError(
      400,
      "INVALID_ACCOUNT_ID",
      "FreshBooks accountId is missing or contains invalid characters."
    );
  }
  return accountId;
}

export async function readSessionCookie(
  cookieHeader: string | null,
  secret: string
): Promise<FreshBooksSession | null> {
  if (!secret) return null;
  const raw = parseCookies(cookieHeader)[FRESHBOOKS_SESSION_COOKIE];
  if (!raw) return null;
  const parts = raw.split(".");
  if (parts.length !== 2) return null;
  const [ivB64, ctB64] = parts;
  if (!ivB64 || !ctB64) return null;
  const iv = base64UrlToBytes(ivB64);
  const ct = base64UrlToBytes(ctB64);
  if (!iv || !ct || iv.length !== 12) return null;
  try {
    const key = await deriveSessionAesKey(secret);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ct);
    const parsed = JSON.parse(new TextDecoder().decode(plain)) as FreshBooksSession;
    if (!parsed?.accessToken || !isValidAccountId(parsed?.accountId)) return null;
    const age = Date.now() - Date.parse(parsed.connectedAt);
    if (!Number.isFinite(age) || age < 0 || age >= SESSION_TTL_SECONDS * 1000) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function buildFreshBooksAuthorizeUrl(config: FreshBooksConfig, state: string): string {
  const params = new URLSearchParams({
    response_type: "code",
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    state,
    scope: FRESHBOOKS_SCOPES.join(" "),
  });
  return `${FRESHBOOKS_AUTHORIZE_URL}?${params.toString()}`;
}

interface FreshBooksTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  token_type?: string;
  error?: string;
  error_description?: string;
}

export async function exchangeFreshBooksCode(
  code: string,
  config: FreshBooksConfig,
  fetcher: FetchLike = fetch
): Promise<{ accessToken: string; refreshToken: string; expiresAt: number }> {
  const res = await fetcher(FRESHBOOKS_TOKEN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": FRESHBOOKS_USER_AGENT,
    },
    body: JSON.stringify({
      grant_type: "authorization_code",
      client_id: config.clientId,
      client_secret: config.clientSecret,
      code,
      redirect_uri: config.redirectUri,
    }),
  });
  const data = (await res.json().catch(() => null)) as FreshBooksTokenResponse | null;
  if (!res.ok || !data?.access_token) {
    const detail = data?.error_description || data?.error || `HTTP ${res.status}`;
    throw new FreshBooksApiError(
      res.status >= 400 && res.status < 500 ? 401 : 502,
      "FRESHBOOKS_TOKEN_EXCHANGE_FAILED",
      `FreshBooks token exchange failed: ${detail}`
    );
  }
  const expiresIn = Number(data.expires_in) || 43200;
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || "",
    expiresAt: Date.now() + expiresIn * 1000,
  };
}

export async function refreshFreshBooksToken(
  refreshToken: string,
  config: FreshBooksConfig,
  fetcher: FetchLike = fetch
): Promise<{ accessToken: string; refreshToken: string; expiresAt: number }> {
  if (!refreshToken) {
    throw new FreshBooksApiError(
      401,
      "FRESHBOOKS_SESSION_EXPIRED",
      "FreshBooks session expired and no refresh token is available. Reconnect your account."
    );
  }
  const res = await fetcher(FRESHBOOKS_TOKEN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": FRESHBOOKS_USER_AGENT,
    },
    body: JSON.stringify({
      grant_type: "refresh_token",
      client_id: config.clientId,
      client_secret: config.clientSecret,
      refresh_token: refreshToken,
      redirect_uri: config.redirectUri,
    }),
  });
  const data = (await res.json().catch(() => null)) as FreshBooksTokenResponse | null;
  if (!res.ok || !data?.access_token) {
    const detail = data?.error_description || data?.error || `HTTP ${res.status}`;
    throw new FreshBooksApiError(
      401,
      "FRESHBOOKS_TOKEN_REFRESH_FAILED",
      `FreshBooks session refresh failed: ${detail}. Reconnect your account.`
    );
  }
  const expiresIn = Number(data.expires_in) || 43200;
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || refreshToken,
    expiresAt: Date.now() + expiresIn * 1000,
  };
}

export async function fetchFreshBooksIdentity(
  accessToken: string,
  fetcher: FetchLike = fetch
): Promise<{
  accountId: string;
  businessId?: number;
  businessName: string;
  userEmail: string;
  userName?: string;
  businessAddress?: FreshBooksBusinessAddress;
}> {
  const res = await fetcher(FRESHBOOKS_IDENTITY_URL, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json",
      "Api-Version": "alpha",
      "User-Agent": FRESHBOOKS_USER_AGENT,
    },
  });
  const data = (await res.json().catch(() => null)) as Record<string, any> | null;
  if (!res.ok || !data?.response) {
    throw new FreshBooksApiError(
      res.status === 401 || res.status === 403 ? res.status : 502,
      "FRESHBOOKS_IDENTITY_FAILED",
      `Could not load FreshBooks account profile (HTTP ${res.status}).`
    );
  }
  const profile = data.response;
  const memberships: any[] = Array.isArray(profile.business_memberships)
    ? profile.business_memberships
    : [];
  const primary =
    memberships.find((m) => m?.business?.active !== false && m?.business?.account_id) ||
    memberships.find((m) => m?.business?.account_id);
  const business = primary?.business;
  if (!business?.account_id) {
    throw new FreshBooksApiError(
      422,
      "FRESHBOOKS_ACCOUNT_NOT_FOUND",
      "No active FreshBooks accounting business membership was returned for this user."
    );
  }
  const addr = business.address;
  const businessAddress: FreshBooksBusinessAddress | undefined =
    addr && typeof addr === "object"
      ? {
          ...(addr.street ? { line1: String(addr.street).trim() } : {}),
          ...(addr.city ? { city: String(addr.city).trim() } : {}),
          ...(addr.postal_code ? { postalCode: String(addr.postal_code).trim() } : {}),
          ...(addr.country ? { country: String(addr.country).trim() } : {}),
        }
      : undefined;
  const userName = [profile.first_name, profile.last_name]
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    .join(" ")
    .trim();

  const accountId = String(business.account_id).trim();
  if (!isValidAccountId(accountId)) {
    throw new FreshBooksApiError(
      502,
      "FRESHBOOKS_INVALID_ACCOUNT_ID",
      "FreshBooks returned an invalid accounting business account_id."
    );
  }
  return {
    accountId,
    ...(typeof business.id === "number" ? { businessId: business.id } : {}),
    businessName: String(business.name || "FreshBooks Business").trim(),
    userEmail: String(profile.email || "").trim(),
    ...(userName ? { userName } : {}),
    ...(businessAddress && Object.keys(businessAddress).length > 0 ? { businessAddress } : {}),
  };
}

async function ensureFreshSession(
  request: Request,
  config: FreshBooksConfig,
  fetcher: FetchLike
): Promise<{ session: FreshBooksSession; refreshedCookie?: string }> {
  const session = await readSessionCookie(request.headers.get("Cookie"), config.clientSecret);
  if (!session) {
    throw new FreshBooksApiError(
      401,
      "FRESHBOOKS_NOT_CONNECTED",
      "No active FreshBooks connection. Connect your FreshBooks account at /integrations/freshbooks."
    );
  }
  if (session.expiresAt > Date.now() + TOKEN_REFRESH_BUFFER_MS) {
    return { session };
  }
  const refreshed = await refreshFreshBooksToken(session.refreshToken, config, fetcher);
  const nextSession: FreshBooksSession = {
    ...session,
    accessToken: refreshed.accessToken,
    refreshToken: refreshed.refreshToken,
    expiresAt: refreshed.expiresAt,
  };
  const isHttps = new URL(request.url).protocol === "https:";
  const refreshedCookie = await createSessionCookie(nextSession, config.clientSecret, isHttps);
  return { session: nextSession, refreshedCookie };
}

function summarizeFreshBooksInvoice(inv: Record<string, any>): FreshBooksInvoiceSummary {
  const statusMap: Record<number, string> = {
    1: "draft",
    2: "sent",
    3: "viewed",
    4: "paid",
    5: "auto-paid",
    6: "retry",
    7: "failed",
    8: "partial",
  };
  const v3Status = typeof inv.v3_status === "string" && inv.v3_status.trim()
    ? inv.v3_status.trim()
    : typeof inv.display_status === "string" && inv.display_status.trim()
      ? inv.display_status.trim()
      : statusMap[Number(inv.status)] ?? String(inv.status ?? "unknown");

  return {
    invoiceid: Number(inv.invoiceid ?? inv.id ?? 0),
    invoiceNumber: String(inv.invoice_number ?? inv.invoiceid ?? "").trim(),
    organization: String(
      inv.organization || [inv.fname, inv.lname].filter(Boolean).join(" ") || ""
    ).trim(),
    createDate: String(inv.create_date ?? "").trim(),
    dueDate: String(inv.due_date ?? "").trim(),
    currencyCode: String(inv.currency_code ?? inv.amount?.code ?? "EUR").trim().toUpperCase(),
    amount: String(inv.amount?.amount ?? "0.00").trim(),
    status: v3Status,
    poNumber: String(inv.po_number ?? "").trim(),
    lineCount: Array.isArray(inv.lines) ? inv.lines.length : 0,
  };
}

export async function listFreshBooksInvoices(
  session: FreshBooksSession,
  options: { page?: number; perPage?: number } = {},
  fetcher: FetchLike = fetch
): Promise<{
  invoices: FreshBooksInvoiceSummary[];
  page: number;
  pages: number;
  perPage: number;
  total: number;
}> {
  const accountId = assertValidAccountId(session.accountId);
  const page = Math.max(1, Math.min(100, Math.floor(options.page || 1)));
  const perPage = Math.max(1, Math.min(50, Math.floor(options.perPage || 20)));
  const url = `${FRESHBOOKS_API_BASE}/${encodeURIComponent(accountId)}/invoices/invoices?include[]=lines&page=${page}&per_page=${perPage}`;
  const res = await fetcher(url, {
    headers: {
      Authorization: `Bearer ${session.accessToken}`,
      Accept: "application/json",
      "User-Agent": FRESHBOOKS_USER_AGENT,
    },
  });
  const data = (await res.json().catch(() => null)) as Record<string, any> | null;
  if (!res.ok) {
    const apiErr = data?.response?.errors?.[0]?.message || data?.error_description || `HTTP ${res.status}`;
    throw new FreshBooksApiError(
      res.status === 401 || res.status === 403 || res.status === 404 ? res.status : 502,
      "FRESHBOOKS_INVOICES_FETCH_FAILED",
      `FreshBooks API error while listing invoices: ${apiErr}`
    );
  }
  const result = data?.response?.result;
  const rawInvoices: any[] = Array.isArray(result?.invoices) ? result.invoices : [];
  return {
    invoices: rawInvoices.map(summarizeFreshBooksInvoice),
    page: Number(result?.page ?? page),
    pages: Number(result?.pages ?? 1),
    perPage: Number(result?.per_page ?? perPage),
    total: Number(result?.total ?? rawInvoices.length),
  };
}

export async function fetchFreshBooksInvoice(
  session: FreshBooksSession,
  invoiceId: string,
  fetcher: FetchLike = fetch
): Promise<Record<string, any>> {
  const accountId = assertValidAccountId(session.accountId);
  const cleanId = invoiceId.trim();
  if (!/^\d{1,16}$/.test(cleanId)) {
    throw new FreshBooksApiError(400, "INVALID_INVOICE_ID", "FreshBooks invoiceId must be numeric.");
  }
  const url = `${FRESHBOOKS_API_BASE}/${encodeURIComponent(accountId)}/invoices/invoices/${encodeURIComponent(cleanId)}?include[]=lines`;
  const res = await fetcher(url, {
    headers: {
      Authorization: `Bearer ${session.accessToken}`,
      Accept: "application/json",
      "User-Agent": FRESHBOOKS_USER_AGENT,
    },
  });
  const data = (await res.json().catch(() => null)) as Record<string, any> | null;
  if (!res.ok) {
    const apiErr = data?.response?.errors?.[0]?.message || data?.error_description || `HTTP ${res.status}`;
    throw new FreshBooksApiError(
      res.status === 401 || res.status === 403 || res.status === 404 ? res.status : 502,
      "FRESHBOOKS_INVOICE_FETCH_FAILED",
      `FreshBooks API error while fetching invoice ${cleanId}: ${apiErr}`
    );
  }
  const invoice = data?.response?.result?.invoice;
  if (!invoice || typeof invoice !== "object") {
    throw new FreshBooksApiError(
      404,
      "FRESHBOOKS_INVOICE_NOT_FOUND",
      `FreshBooks invoice ${cleanId} was not found.`
    );
  }
  return invoice;
}

export function buildFreshBooksMappingPayload(
  rawInvoice: Record<string, any>,
  session?: Pick<FreshBooksSession, "businessName" | "userEmail" | "userName" | "businessAddress">,
  overrides?: FreshBooksSupplementalOverrides
): Record<string, any> {
  const sellerOverride = overrides?.seller ?? {};
  const sessionAddr = session?.businessAddress ?? {};
  const overrideAddr = sellerOverride.address ?? {};
  const mergedAddress = {
    ...(sessionAddr.line1 ? { line1: sessionAddr.line1 } : {}),
    ...(sessionAddr.city ? { city: sessionAddr.city } : {}),
    ...(sessionAddr.postalCode ? { postalCode: sessionAddr.postalCode } : {}),
    ...(sessionAddr.country ? { country: sessionAddr.country } : {}),
    ...(overrideAddr.line1 ? { line1: overrideAddr.line1 } : {}),
    ...(overrideAddr.city ? { city: overrideAddr.city } : {}),
    ...(overrideAddr.postalCode ? { postalCode: overrideAddr.postalCode } : {}),
    ...(overrideAddr.countryCode ? { countryCode: overrideAddr.countryCode } : {}),
  };

  const sellerName = sellerOverride.name?.trim() || session?.businessName?.trim() || "";
  const sellerEmail = sellerOverride.email?.trim() || session?.userEmail?.trim() || "";
  const sellerPhone = sellerOverride.phone?.trim() || "";
  const sellerVatId = sellerOverride.vatId?.trim() || "";
  const iban = (overrides?.iban || sellerOverride.iban || "").trim();

  const seller: Record<string, any> = {};
  if (sellerName) seller.name = sellerName;
  if (sellerVatId) seller.vatId = sellerVatId;
  if (sellerEmail) seller.email = sellerEmail;
  if (sellerPhone) seller.phone = sellerPhone;
  if (session?.userName) seller.contactName = session.userName;
  if (Object.keys(mergedAddress).length > 0) seller.address = mergedAddress;

  return {
    response: { result: { invoice: rawInvoice } },
    ...(Object.keys(seller).length > 0 ? { seller } : {}),
    ...(iban ? { iban } : {}),
    ...(overrides?.buyerReference?.trim() ? { buyerReference: overrides.buyerReference.trim() } : {}),
    ...(overrides?.actualDeliveryDate?.trim()
      ? { actualDeliveryDate: overrides.actualDeliveryDate.trim() }
      : {}),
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

function jsonWithCookie(body: unknown, status: number, setCookie?: string): Response {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  if (setCookie) headers.append("Set-Cookie", setCookie);
  return new Response(JSON.stringify(body), { status, headers });
}

const BACKOFF_COOKIE = "fb_retry_after";

class FreshBooksRateLimit extends Error {
  constructor(readonly until: number) {
    super("FreshBooks is rate limiting requests.");
  }
}

function currentBackoff(request: Request): FreshBooksRateLimit | null {
  const until = Number(parseCookies(request.headers.get("Cookie"))[BACKOFF_COOKIE]);
  return Number.isSafeInteger(until) && until > Date.now() ? new FreshBooksRateLimit(until) : null;
}

// Keep the cooldown with this browser across Worker isolates, including during token refresh.
function withBackoff(request: Request, fetcher: FetchLike): FetchLike {
  return async (input, init) => {
    const cooldown = currentBackoff(request);
    if (cooldown) throw cooldown;
    const response = await fetcher(input, init);
    if (response.status !== 429) return response;
    const retry = response.headers.get("Retry-After")?.trim() ?? "";
    const now = Date.now();
    const deadline = /^\d+$/.test(retry) ? now + Number(retry) * 1000 : Date.parse(retry);
    throw new FreshBooksRateLimit(Number.isSafeInteger(deadline) && deadline > now ? deadline : now + 60_000);
  };
}

function rateLimitResponse(err: FreshBooksRateLimit, isHttps: boolean, refreshedCookie?: string, restart = false) {
  const seconds = Math.max(1, Math.ceil((err.until - Date.now()) / 1000));
  const action = restart ? "Return to /integrations/freshbooks and connect again" : "Try again";
  const message = `${err.message} ${action} after ${seconds} seconds.`;
  const response = jsonWithCookie({ ok: false, error: "FRESHBOOKS_RATE_LIMITED", message }, 429, refreshedCookie);
  response.headers.set("Retry-After", String(seconds));
  response.headers.append("Set-Cookie", formatCookie(BACKOFF_COOKIE, String(err.until), {
    maxAge: seconds, isHttps,
  }));
  return response;
}

function errorResponse(err: unknown, isHttps?: boolean, refreshedCookie?: string): Response {
  if (err instanceof FreshBooksRateLimit) return rateLimitResponse(err, isHttps ?? true, refreshedCookie);
  if (err instanceof FreshBooksApiError) {
    const clearSession =
      isHttps !== undefined && err.status === 401 && err.code !== "FRESHBOOKS_NOT_CONNECTED"
        ? clearFreshBooksCookie(FRESHBOOKS_SESSION_COOKIE, isHttps)
        : refreshedCookie;
    return jsonWithCookie({ ok: false, error: err.code, message: err.message }, err.status, clearSession);
  }
  const msg = err instanceof Error ? err.message : String(err);
  return jsonWithCookie(
    { ok: false, error: "FRESHBOOKS_INTEGRATION_ERROR", message: msg || "Unexpected FreshBooks error." },
    500,
    refreshedCookie
  );
}

const PENDING_REVIEW_MESSAGE =
  "One-click FreshBooks sign-in is pending FreshBooks App Store review. Upload a FreshBooks export in the EN 16931 workbench or email nitin@pistacks.com for early access.";

export async function handleFreshBooksStatus(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const config = getFreshBooksConfig(env, url.origin);
  if (!config.configured) {
    return jsonWithCookie(
      {
        configured: false,
        connected: false,
        status: "pending_review",
      },
      200
    );
  }
  const session = await readSessionCookie(request.headers.get("Cookie"), config.clientSecret);
  return jsonWithCookie(
    {
      configured: true,
      connected: Boolean(session),
      status: "ready",
      ...(session
        ? {
            account: {
              accountId: session.accountId,
              businessName: session.businessName,
              userEmail: session.userEmail,
              connectedAt: session.connectedAt,
              expiresAt: new Date(session.expiresAt).toISOString(),
            },
          }
        : {}),
    },
    200
  );
}

export async function handleFreshBooksAuthorize(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const config = getFreshBooksConfig(env, url.origin);
  const wantsJson = request.headers.get("Accept")?.includes("application/json");
  if (!config.configured) {
    if (wantsJson) {
      return jsonWithCookie(
        {
          ok: false,
          error: "FRESHBOOKS_NOT_CONFIGURED",
          status: "pending_review",
          message: PENDING_REVIEW_MESSAGE,
        },
        503
      );
    }
    return Response.redirect(`${url.origin}/integrations/freshbooks?error=not_configured`, 302);
  }

  const isHttps = url.protocol === "https:";
  const cooldown = currentBackoff(request);
  if (cooldown) return rateLimitResponse(cooldown, isHttps);
  const { state, cookie } = await createOAuthState(config.clientSecret, isHttps);
  const target = buildFreshBooksAuthorizeUrl(config, state);
  const headers = new Headers({
    Location: target,
    "Cache-Control": "no-store",
  });
  headers.append("Set-Cookie", cookie);
  return new Response(null, { status: 302, headers });
}

export async function handleFreshBooksCallback(
  request: Request,
  env: Env,
  fetcher: FetchLike = fetch
): Promise<Response> {
  const url = new URL(request.url);
  const isHttps = url.protocol === "https:";
  const config = getFreshBooksConfig(env, url.origin);
  const clearState = clearFreshBooksCookie(FRESHBOOKS_STATE_COOKIE, isHttps);

  if (!config.configured) {
    return jsonWithCookie(
      {
        ok: false,
        error: "FRESHBOOKS_NOT_CONFIGURED",
        status: "pending_review",
        message: PENDING_REVIEW_MESSAGE,
      },
      503,
      clearState
    );
  }

  const stateCheck = await verifyOAuthState(
    url.searchParams.get("state"),
    request.headers.get("Cookie"),
    config.clientSecret
  );
  if (!stateCheck.ok) {
    return jsonWithCookie(
      {
        ok: false,
        error: "OAUTH_STATE_MISMATCH",
        message: stateCheck.reason,
      },
      400,
      clearState
    );
  }

  const oauthError = url.searchParams.get("error");
  if (oauthError) {
    const desc = oauthError === "access_denied" ? "Connection cancelled." : "FreshBooks authorization failed.";
    const headers = new Headers({
      Location: `${url.origin}/integrations/freshbooks?error=${encodeURIComponent(desc)}`,
      "Cache-Control": "no-store",
    });
    headers.append("Set-Cookie", clearState);
    return new Response(null, { status: 302, headers });
  }

  const code = url.searchParams.get("code")?.trim();
  if (!code) {
    return jsonWithCookie(
      {
        ok: false,
        error: "MISSING_AUTHORIZATION_CODE",
        message: "FreshBooks callback did not include an authorization code.",
      },
      400,
      clearState
    );
  }

  try {
    fetcher = withBackoff(request, fetcher);
    const tokens = await exchangeFreshBooksCode(code, config, fetcher);
    const identity = await fetchFreshBooksIdentity(tokens.accessToken, fetcher);
    const session: FreshBooksSession = {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresAt: tokens.expiresAt,
      accountId: identity.accountId,
      ...(identity.businessId !== undefined ? { businessId: identity.businessId } : {}),
      businessName: identity.businessName,
      userEmail: identity.userEmail,
      ...(identity.userName ? { userName: identity.userName } : {}),
      ...(identity.businessAddress ? { businessAddress: identity.businessAddress } : {}),
      connectedAt: new Date().toISOString(),
    };
    const sessionCookie = await createSessionCookie(session, config.clientSecret, isHttps);
    const headers = new Headers({
      Location: `${url.origin}/integrations/freshbooks?connected=1`,
      "Cache-Control": "no-store",
    });
    headers.append("Set-Cookie", clearState);
    headers.append("Set-Cookie", sessionCookie);
    return new Response(null, { status: 302, headers });
  } catch (err) {
    if (err instanceof FreshBooksRateLimit) return rateLimitResponse(err, isHttps, clearState, true);
    const resp = errorResponse(err);
    resp.headers.append("Set-Cookie", clearState);
    return resp;
  }
}

export function handleFreshBooksDisconnect(request: Request): Response {
  const isHttps = new URL(request.url).protocol === "https:";
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  headers.append("Set-Cookie", clearFreshBooksCookie(FRESHBOOKS_SESSION_COOKIE, isHttps));
  headers.append("Set-Cookie", clearFreshBooksCookie(FRESHBOOKS_STATE_COOKIE, isHttps));
  return new Response(JSON.stringify({ ok: true, connected: false }), { status: 200, headers });
}

export async function handleFreshBooksInvoicesList(
  request: Request,
  env: Env,
  fetcher: FetchLike = fetch
): Promise<Response> {
  const url = new URL(request.url);
  const config = getFreshBooksConfig(env, url.origin);
  if (!config.configured) {
    return jsonWithCookie(
      {
        ok: false,
        error: "FRESHBOOKS_NOT_CONFIGURED",
        status: "pending_review",
        message: PENDING_REVIEW_MESSAGE,
      },
      503
    );
  }
  let refreshedCookie: string | undefined;
  try {
    fetcher = withBackoff(request, fetcher);
    const fresh = await ensureFreshSession(request, config, fetcher);
    const session = fresh.session;
    refreshedCookie = fresh.refreshedCookie;
    const page = Number(url.searchParams.get("page") || "1");
    const perPage = Number(url.searchParams.get("per_page") || "20");
    const list = await listFreshBooksInvoices(session, { page, perPage }, fetcher);
    return jsonWithCookie(
      {
        ok: true,
        account: { accountId: session.accountId, businessName: session.businessName },
        ...list,
      },
      200,
      refreshedCookie
    );
  } catch (err) {
    return errorResponse(err, url.protocol === "https:", refreshedCookie);
  }
}

export async function handleFreshBooksInvoiceGet(
  request: Request,
  env: Env,
  invoiceId: string,
  fetcher: FetchLike = fetch
): Promise<Response> {
  const url = new URL(request.url);
  const config = getFreshBooksConfig(env, url.origin);
  if (!config.configured) {
    return jsonWithCookie(
      {
        ok: false,
        error: "FRESHBOOKS_NOT_CONFIGURED",
        status: "pending_review",
        message: PENDING_REVIEW_MESSAGE,
      },
      503
    );
  }
  let refreshedCookie: string | undefined;
  try {
    fetcher = withBackoff(request, fetcher);
    const fresh = await ensureFreshSession(request, config, fetcher);
    const session = fresh.session;
    refreshedCookie = fresh.refreshedCookie;
    const profileParam = (url.searchParams.get("profile") || "XRECHNUNG").toUpperCase();
    const profile: InvoiceProfile =
      profileParam === "FACTUR-X" || profileParam === "PEPPOL-BIS-3" || profileParam === "EN16931"
        ? profileParam
        : "XRECHNUNG";
    const rawInvoice = await fetchFreshBooksInvoice(session, invoiceId, fetcher);
    const payload = buildFreshBooksMappingPayload(rawInvoice, session);
    const mapped = await mapMessyInputToEn16931(payload, { profile, allowAi: false });
    return jsonWithCookie(
      {
        ok: true,
        sourceKind: mapped.sourceKind,
        rawInvoice,
        invoice: mapped.invoice,
        validation: mapped.validation,
        humanInputGaps: mapped.humanInputGaps,
      },
      200,
      refreshedCookie
    );
  } catch (err) {
    return errorResponse(err, url.protocol === "https:", refreshedCookie);
  }
}

export async function handleFreshBooksConvert(
  request: Request,
  env: Env,
  fetcher: FetchLike = fetch
): Promise<Response> {
  const url = new URL(request.url);
  const config = getFreshBooksConfig(env, url.origin);
  if (!config.configured) {
    return jsonWithCookie(
      {
        ok: false,
        error: "FRESHBOOKS_NOT_CONFIGURED",
        status: "pending_review",
        message: PENDING_REVIEW_MESSAGE,
      },
      503
    );
  }

  const body = (await request.json().catch(() => null)) as {
    invoiceId?: string | number;
    profile?: InvoiceProfile;
    format?: "json" | "ubl" | "cii" | "facturx-pdf" | "all";
    allowInvalidDraft?: boolean;
    seller?: FreshBooksSupplementalOverrides["seller"];
    buyerReference?: string;
    actualDeliveryDate?: string;
    iban?: string;
  } | null;

  if (!body || body.invoiceId == null || !String(body.invoiceId).trim()) {
    return jsonWithCookie(
      { ok: false, error: "BAD_REQUEST", message: "Provide a numeric FreshBooks 'invoiceId'." },
      400
    );
  }

  const format = body.format ?? "json";
  if (!["json", "ubl", "cii", "facturx-pdf", "all"].includes(format)) {
    return jsonWithCookie(
      {
        ok: false,
        error: "BAD_REQUEST",
        message: "Unsupported 'format'. Expected 'json', 'ubl', 'cii', 'facturx-pdf', or 'all'.",
      },
      400
    );
  }

  let refreshedCookie: string | undefined;
  try {
    fetcher = withBackoff(request, fetcher);
    const fresh = await ensureFreshSession(request, config, fetcher);
    const session = fresh.session;
    refreshedCookie = fresh.refreshedCookie;
    const rawInvoice = await fetchFreshBooksInvoice(session, String(body.invoiceId), fetcher);
    const targetProfile: InvoiceProfile =
      body.profile ?? (format === "ubl" ? "PEPPOL-BIS-3" : format === "facturx-pdf" ? "FACTUR-X" : "XRECHNUNG");

    const payload = buildFreshBooksMappingPayload(rawInvoice, session, {
      seller: body.seller,
      buyerReference: body.buyerReference,
      actualDeliveryDate: body.actualDeliveryDate,
      iban: body.iban,
    });
    const mapped = await mapMessyInputToEn16931(payload, { profile: targetProfile, allowAi: false });
    const inv: EN16931Invoice = { ...mapped.invoice, profile: targetProfile };
    const validation = validateInvoice(inv, { profile: targetProfile });

    if (format === "json") {
      return jsonWithCookie(
        {
          ok: true,
          sourceKind: mapped.sourceKind,
          invoice: inv,
          validation,
          humanInputGaps: mapped.humanInputGaps,
        },
        200,
        refreshedCookie
      );
    }

    if (!validation.valid && !body.allowInvalidDraft) {
      return jsonWithCookie(
        {
          ok: false,
          error: "EN16931_VALIDATION_FAILED",
          message: `Cannot compile ${targetProfile} file yet: ${validation.errors.length} EN 16931 rule(s) need attention.`,
          invoice: inv,
          validation,
          humanInputGaps: mapped.humanInputGaps,
        },
        422,
        refreshedCookie
      );
    }

    const safeId = (inv.invoiceNumber || String(body.invoiceId)).replace(/[^A-Za-z0-9_-]+/g, "_");
    const extraHeaders = new Headers({
      "Cache-Control": "no-store",
      "X-Invoice-Valid": String(validation.valid),
    });
    if (refreshedCookie) extraHeaders.append("Set-Cookie", refreshedCookie);

    if (format === "ubl") {
      const ublXml = compileUblXml(inv);
      extraHeaders.set("Content-Type", "application/xml; charset=utf-8");
      extraHeaders.set("Content-Disposition", `attachment; filename="freshbooks-ubl-${safeId}.xml"`);
      return new Response(ublXml, { status: 200, headers: extraHeaders });
    }

    if (format === "cii") {
      const ciiXml = compileCiiXml(inv);
      extraHeaders.set("Content-Type", "application/xml; charset=utf-8");
      extraHeaders.set("Content-Disposition", `attachment; filename="freshbooks-cii-${safeId}.xml"`);
      return new Response(ciiXml, { status: 200, headers: extraHeaders });
    }

    if (format === "facturx-pdf") {
      const pdfOut = await compileFacturXPdf(inv);
      extraHeaders.set("Content-Type", "application/pdf");
      extraHeaders.set("Content-Disposition", `attachment; filename="freshbooks-${pdfOut.fileName}"`);
      return new Response(pdfOut.pdfBytes, { status: 200, headers: extraHeaders });
    }

    const ublXml = compileUblXml(inv);
    const pdfOut = await compileFacturXPdf(inv);
    return jsonWithCookie(
      {
        ok: true,
        sourceKind: mapped.sourceKind,
        invoice: inv,
        validation,
        humanInputGaps: mapped.humanInputGaps,
        ublXml,
        ciiXml: pdfOut.ciiXml,
        facturXPdfFileName: `freshbooks-${pdfOut.fileName}`,
        facturXPdfBase64: uint8ToBase64(pdfOut.pdfBytes),
      },
      200,
      refreshedCookie
    );
  } catch (err) {
    return errorResponse(err, url.protocol === "https:", refreshedCookie);
  }
}
