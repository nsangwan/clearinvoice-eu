import { z } from "zod";
import { sha256Hex } from "./billing/ledger-do";
import { emitOps, OPS_APP, sanitizeOpsMessage } from "./opsTelemetry";
import { escapeHtml } from "./ui/html";

export const BILLING_CURRENCIES = ["EUR", "GBP", "USD", "CAD"] as const;
export type BillingCurrency = (typeof BILLING_CURRENCIES)[number];

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;
const MAX_INTENT_BYTES = 4 * 1024;
const MAX_LEAD_BYTES = 16 * 1024;
const INTENT_RATE_LIMIT = 30;
const INTENT_WINDOW_MS = 60_000;
const LEAD_RATE_LIMIT = 5;
const LEAD_WINDOW_MS = 600_000;

const singleLine = z
  .string()
  .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u)
  .trim();

const intentSchema = z.strictObject({
  action: z.literal("upgrade_click"),
  tier: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9_.:-]+$/i)
    .optional(),
  source: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[a-z0-9_.:-]+$/i)
    .optional(),
  currency: z.enum(BILLING_CURRENCIES).optional(),
});

const LEAD_PLANS = [
  "pro",
  "starter",
  "multi-format",
  "automated",
  "white-label-pilot",
  "b2b_invoice",
] as const;

const leadSchema = z.strictObject({
  email: singleLine.max(254).pipe(z.email()),
  company: singleLine.min(1).max(120),
  plan: z.enum(LEAD_PLANS).optional(),
  tier: z.enum(LEAD_PLANS).optional(),
  currency: z.enum(BILLING_CURRENCIES).default("EUR"),
  notes: z
    .string()
    .max(1000)
    .regex(/^[^\x00-\x08\x0b\x0c\x0e-\x1f\x7f]*$/)
    .trim()
    .optional(),
  website: z.string().max(500).optional(),
  honeypot: z.string().max(500).optional(),
});

function jsonFail(status: number, error: string, extraHeaders: Record<string, string> = {}): Response {
  return Response.json(
    { ok: false, error },
    { status, headers: { ...NO_STORE_HEADERS, ...extraHeaders } }
  );
}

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

export function buildPublicConfig(env: Env) {
  const pro = validatePolarCheckoutUrl(env.POLAR_CHECKOUT_URL);
  return {
    ok: true,
    checkout: {
      pro,
    },
    currencies: [...BILLING_CURRENCIES],
  };
}

export function handleGetConfig(env: Env): Response {
  return Response.json(buildPublicConfig(env), { headers: NO_STORE_HEADERS });
}

export async function readBoundedBody(request: Request, maxBytes: number): Promise<string | null> {
  if (Number(request.headers.get("Content-Length")) > maxBytes) return null;
  const bytes = new Uint8Array(maxBytes);
  let size = 0;
  const reader = request.body?.getReader();
  if (reader) {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (size + value.length > maxBytes) {
        await reader.cancel();
        return null;
      }
      bytes.set(value, size);
      size += value.length;
    }
  }
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes.subarray(0, size));
}

function getClientIp(request: Request): string {
  return (
    request.headers.get("CF-Connecting-IP") ||
    request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ||
    "local"
  );
}

export async function handleIntent(
  request: Request,
  env: Env,
  ctx: ExecutionContext
): Promise<Response> {
  if (request.method.toUpperCase() !== "POST") {
    return jsonFail(405, "Use POST to record conversion intent.");
  }
  const contentType = request.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase();
  if (contentType !== "application/json") {
    return jsonFail(415, "Send a JSON request.");
  }

  const clientHash = await sha256Hex("intent:" + getClientIp(request));
  const ledger = env.BILLING_LEDGER.getByName("conversion-intent");
  if (!(await ledger.allowRateLimit(clientHash, INTENT_RATE_LIMIT, INTENT_WINDOW_MS))) {
    return jsonFail(429, "Too many requests. Wait one minute and try again.", { "Retry-After": "60" });
  }

  let rawJson: unknown;
  try {
    const raw = await readBoundedBody(request, MAX_INTENT_BYTES);
    if (raw === null) return jsonFail(413, "Intent payload exceeds 4 KB.");
    rawJson = JSON.parse(raw);
  } catch {
    return jsonFail(400, "Send valid JSON.");
  }

  const parsed = intentSchema.safeParse(rawJson);
  if (!parsed.success) {
    return jsonFail(
      422,
      "Provide action: 'upgrade_click' with optional tier, source, and currency (EUR, GBP, USD, or CAD)."
    );
  }

  const { tier, source, currency } = parsed.data;
  const contextParts = [
    tier ? `tier=${tier}` : null,
    source ? `source=${source}` : null,
    currency ? `currency=${currency}` : null,
  ].filter(Boolean);

  emitOps(ctx, request, {
    app: OPS_APP,
    kind: "funnel",
    stage: "upgrade_click",
    route: "/api/v1/intent",
    ...(contextParts.length > 0 ? { context: sanitizeOpsMessage(contextParts.join("|"), 160) } : {}),
  });

  return Response.json({ ok: true }, { status: 200, headers: NO_STORE_HEADERS });
}

const PLAN_LABELS: Record<(typeof LEAD_PLANS)[number], string> = {
  pro: "ClearInvoice EU Pro ($49/mo)",
  starter: "Starter Implementation ($329)",
  "multi-format": "Multi-Format Implementation ($649)",
  automated: "Automated Integration ($1,089)",
  "white-label-pilot": "White-Label 50-Invoice Pilot (Free)",
  b2b_invoice: "Wise B2B Invoice",
};

export async function handleLead(
  request: Request,
  env: Env,
  ctx: ExecutionContext
): Promise<Response> {
  if (request.method.toUpperCase() !== "POST") {
    return jsonFail(405, "Use POST to submit a B2B invoice request.");
  }
  const contentType = request.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase();
  if (contentType !== "application/json") {
    return jsonFail(415, "Send a JSON request.");
  }

  const clientHash = await sha256Hex("lead:" + getClientIp(request));
  const ledger = env.BILLING_LEDGER.getByName("conversion-lead");
  if (!(await ledger.allowRateLimit(clientHash, LEAD_RATE_LIMIT, LEAD_WINDOW_MS))) {
    return jsonFail(
      429,
      "Too many requests. Wait ten minutes or email nitin@pistacks.com directly.",
      { "Retry-After": "600" }
    );
  }

  let rawJson: unknown;
  try {
    const raw = await readBoundedBody(request, MAX_LEAD_BYTES);
    if (raw === null) return jsonFail(413, "Shorten your request to 16 KB or less.");
    rawJson = JSON.parse(raw);
  } catch {
    return jsonFail(400, "Send valid JSON.");
  }

  // Silently swallow bots filling the hidden honeypot field without sending email or emitting lead_intent.
  if (rawJson && typeof rawJson === "object" && !Array.isArray(rawJson)) {
    const rec = rawJson as Record<string, unknown>;
    const trap =
      (typeof rec.website === "string" && rec.website.trim().length > 0) ||
      (typeof rec.honeypot === "string" && rec.honeypot.trim().length > 0);
    if (trap) {
      return Response.json(
        {
          ok: true,
          referenceId: "ref_accepted",
          delivered: true,
          nextSteps: "Request received. We’ll follow up by email.",
        },
        { status: 200, headers: NO_STORE_HEADERS }
      );
    }
  }

  const parsed = leadSchema.safeParse(rawJson);
  if (!parsed.success) {
    return jsonFail(
      422,
      "Enter a valid email, company name (up to 120 characters), optional plan/tier, currency (EUR, GBP, USD, or CAD), and notes (up to 1,000 characters)."
    );
  }

  const { email, company, plan, tier, currency, notes = "" } = parsed.data;
  const selectedPlan = plan ?? tier ?? "b2b_invoice";
  const digest = await sha256Hex(JSON.stringify([email, company, selectedPlan, currency, notes]));
  const referenceId = "ref_" + digest.slice(0, 24);
  const planLabel = PLAN_LABELS[selectedPlan];
  const headerClean = (value: string) => value.replace(/[\r\n]+/g, " ");
  const subject = `ClearInvoice EU Wise B2B invoice (${currency}) — ${headerClean(company)} (${referenceId})`;
  const text = [
    subject,
    `Company: ${company}`,
    `Reply to: ${email}`,
    `Plan / Tier: ${planLabel}`,
    `Invoice currency (Wise B2B): ${currency}`,
    `Reference ID: ${referenceId}`,
    ...(notes ? ["", notes] : []),
  ]
    .join("\r\n")
    .trimEnd();

  const mailtoParams = new URLSearchParams({ subject, body: text })
    .toString()
    .replaceAll("+", "%20");
  const mailtoHref = "mailto:nitin@pistacks.com?" + mailtoParams;

  let delivered = false;
  if (request.headers.get("X-PiStack-Internal") !== "1") {
    if (env.INTAKE_EMAIL) {
      try {
        await env.INTAKE_EMAIL.send({
          from: "intake@pistacks.com",
          to: "nitin.sngwn@gmail.com",
          replyTo: headerClean(email),
          subject,
          text,
          html: `<h2>ClearInvoice EU Wise B2B invoice request</h2><pre style="white-space:pre-wrap">${escapeHtml(text)}</pre>`,
        });
        delivered = true;
      } catch {
        // Delivery failure is handled below without leaking provider internals or customer PII.
      }
    }

    if (delivered) {
      emitOps(ctx, request, {
        app: OPS_APP,
        kind: "funnel",
        stage: "lead_intent",
        route: "/api/v1/lead",
        context: `wise_b2b:${selectedPlan}:${currency}`,
      });
    } else {
      emitOps(ctx, request, {
        app: OPS_APP,
        kind: "error",
        route: "/api/v1/lead",
        errorName: "LeadEmailDeliveryError",
        message: `Wise B2B lead email delivery failed (${referenceId})`,
      });
    }
  }

  const nextSteps = delivered
    ? `Request sent (${referenceId}). We’ll reply with your ${currency} Wise B2B invoice within 1 business day.`
    : `Delivery wasn’t confirmed (${referenceId}). Send the prepared email to nitin@pistacks.com to finish your ${currency} invoice request.`;

  return Response.json(
    { ok: true, referenceId, delivered, currency, plan: selectedPlan, mailtoHref, nextSteps },
    { status: 200, headers: NO_STORE_HEADERS }
  );
}
