import registry from "../server.json";
import { emitOps, OPS_APP } from "./opsTelemetry";

export function offers(query = "") {
  const packUrl = registry.websiteUrl + "/checkout/pack19" + query;
  return {
    checkoutUrl: packUrl,
    packUrl,
    starterUrl: registry.websiteUrl + "/checkout/starter" + query,
    proUrl: PRO_URL + query,
  };
}

export const PRO_URL = registry.websiteUrl + "/checkout/pro";
export const DODO_URL = registry.websiteUrl + "/api/checkout/dodo";
export const WISE_URL = registry.websiteUrl + "/billing/wise";

/**
 * Strictly validates Polar checkout URLs to https://buy.polar.sh/<path> only.
 * Rejects non-HTTPS, credentials, custom ports, bare origin, or other hosts.
 */
export function validatePolarCheckoutUrl(value?: string): string | null {
  if (!value || typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol !== "https:" ||
      parsed.hostname !== "buy.polar.sh" ||
      parsed.username ||
      parsed.password ||
      parsed.port ||
      parsed.pathname.length <= 1
    ) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

const fallback = `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<title>Wise B2B invoice · ClearInvoice EU</title>
<style>
body{margin:0;background:#f6f7f9;color:#192c39;font:1rem/1.6 system-ui}
main{max-width:32rem;margin:8vh auto;padding:clamp(1.25rem,5vw,3rem);background:white;border:1px solid #dde4e7;border-radius:12px}
h1{line-height:1.15;font-size:clamp(1.7rem,5vw,2.2rem)}
a{color:#145953;overflow-wrap:anywhere}
.action{display:inline-block;background:#145953;color:white;padding:.75rem 1rem;border-radius:6px;text-decoration:none}
</style><main><a href="/">ClearInvoice EU</a>
<h1>Pay by Wise B2B invoice</h1>
<p>Pro includes 10,000 invoices per month for $49. Email your company name and preferred currency (EUR, GBP, USD or CAD) to request an invoice.</p>
<a class="action" href="mailto:nitin@pistacks.com?subject=ClearInvoice%20EU%20Pro%20Wise%20B2B%20invoice">Request an invoice by email</a>
<p>nitin@pistacks.com</p></main></html>`;

const checkoutCookie = "__Host-clearinvoice_checkout";

function trackNavigation(request: Request, ctx: ExecutionContext, route: string): Record<string, string> {
  const h = request.headers;
  if (h.get("X-PiStack-Internal") === "1" || request.method !== "GET" || h.get("Sec-Fetch-Mode") !== "navigate" ||
      h.get("Sec-Fetch-Dest") !== "document" || h.get("Sec-Fetch-User") !== "?1" ||
      !["same-origin", "same-site", "cross-site", "none"].includes(h.get("Sec-Fetch-Site") ?? "")) return {};

  const ua = h.get("User-Agent") ?? "";
  if (!/^Mozilla\/5\.0\b/i.test(ua) || /bot|crawl|spider|headless|preview|lighthouse|curl|wget|python|facebookexternalhit/i.test(ua) ||
      (request.cf?.botManagement as { verifiedBot?: boolean } | undefined)?.verifiedBot ||
      ["Sec-Purpose", "Purpose", "X-Purpose", "X-Moz"].some(name => /prefetch|prerender|preview/i.test(h.get(name) ?? "")) ||
      h.get("Cookie")?.split(";").some(pair => pair.trim() === checkoutCookie + "=1")) return {};

  emitOps(ctx, request, { app: OPS_APP, kind: "funnel", stage: "upgrade_click", route });
  return { "Set-Cookie": checkoutCookie + "=1; Path=/; Max-Age=30; HttpOnly; Secure; SameSite=Lax" };
}

export function checkout(request: Request, env: Env, ctx: ExecutionContext, defaultWorkspace?: string): Response {
  const url = new URL(request.url);
  const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex" };
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  const head = request.method === "HEAD";
  if (url.pathname !== "/billing/wise") {
    const dodo = url.pathname === "/api/checkout/dodo";
    const base = dodo
      ? (/^https:\/\/checkout\.dodopayments\.com\/buy\/[\w-]+$/.test(env.DODO_CHECKOUT_URL) ? env.DODO_CHECKOUT_URL : null)
      : validatePolarCheckoutUrl(url.pathname === "/checkout/pack19" ? env.POLAR_PACK_CHECKOUT_URL
        : url.pathname === "/checkout/starter" ? env.POLAR_STARTER_CHECKOUT_URL : env.POLAR_CHECKOUT_URL);
    if (base) {
      const target = new URL(base);
      const requested = url.searchParams.get("workspace_id");
      const workspace = requested && (dodo || /^ws_[a-z0-9]{8,24}$/.test(requested)) ? requested : defaultWorkspace;
      if (workspace && /^ws_(?:anon_)?[a-z0-9]{8,24}$/.test(workspace)) {
        // Keep the browser ledger stable across separate checkout attempts.
        const reference = !dodo && workspace.startsWith("ws_anon_")
          ? workspace + "_" + crypto.randomUUID().replaceAll("-", "")
          : workspace;
        target.searchParams.set(dodo ? "metadata_workspace_id" : "reference_id", reference);
      }
      return new Response(null, { status: 307, headers: { ...headers, ...trackNavigation(request, ctx, url.pathname), Location: target.href } });
    }
    if (url.pathname === "/checkout/pack19" || url.pathname === "/checkout/starter") {
      return new Response(head ? null : "Checkout unavailable. Please try again later.", { status: 503, headers });
    }
    if (/\bapplication\/json\b/i.test(request.headers.get("Accept") || "")) {
      return new Response(head ? null : JSON.stringify({ error: "CHECKOUT_UNAVAILABLE", wiseUrl: WISE_URL }), {
        status: 503, headers: { ...headers, "Content-Type": "application/json" },
      });
    }
  }
  const tracking = url.pathname === "/billing/wise" ? trackNavigation(request, ctx, url.pathname) : {};
  return new Response(head ? null : fallback, { headers: { ...headers, ...tracking, "Content-Type": "text/html; charset=utf-8" } });
}
