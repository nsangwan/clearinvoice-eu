export const OPS_INGEST_URL = "https://ops.pistacks.com/v1/ingest";
export const OPS_APP = "clearinvoice-eu";
export const SENTRY_DSN =
  "https://b62c2911539af85f1e73cb82f5d325e6@o4511750465650688.ingest.de.sentry.io/4512593906630736";

export type OpsEventPayload =
  | {
      app: string;
      kind: "error";
      route: string;
      errorName: string;
      message: string;
      stack?: string;
    }
  | ({
      app: string;
      kind: "funnel";
      route: string;
      context?: string;
    } & (
      | { stage: "mcp_call" | "sample_run" | "own_data_success"; toolName: string; clientInfo: { name: string } }
      | { stage: "pageview" | "sample_run" | "own_data_success" | "real_run" | "lead_intent" | "upgrade_click" }
    ))
  | {
      app: string;
      kind: "friction";
      route: string;
      category: "verifier_fail" | "user_report" | "client_friction";
      rule: string;
      message: string;
      context?: string;
    };

export interface SentryStackFrame {
  filename: string;
  function?: string;
  lineno?: number;
  colno?: number;
  in_app?: boolean;
}

export function sanitizeOpsMessage(raw: string, maxLen = 240): string {
  return String(raw || "")
    .replace(/\b(?:ci_live_|Bearer\s+)[A-Za-z0-9._-]+/gi, "[redacted_key]")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]")
    .replace(/\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/g, "[iban]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

export function parseSentryDsn(dsn: string): { dsn: string; endpoint: string } | null {
  if (!dsn) return null;
  try {
    const u = new URL(dsn);
    const publicKey = u.username;
    const projectId = u.pathname.replace(/^\/+/, "").trim();
    if (!publicKey || !u.host || !projectId) return null;
    return {
      dsn,
      endpoint: `${u.protocol}//${u.host}/api/${projectId}/envelope/?sentry_key=${encodeURIComponent(publicKey)}&sentry_version=7`,
    };
  } catch {
    return null;
  }
}

export function parseStackFrames(stack?: string): SentryStackFrame[] {
  if (!stack) return [];
  const frames: SentryStackFrame[] = [];
  for (const rawLine of stack.split("\n")) {
    const line = rawLine.trim();
    const m1 = /^at\s+(.+?)\s+\((.+):(\d+):(\d+)\)$/.exec(line);
    if (m1) {
      frames.push({
        function: m1[1],
        filename: m1[2],
        lineno: Number(m1[3]),
        colno: Number(m1[4]),
        in_app: !m1[2].includes("node_modules"),
      });
      continue;
    }
    const m2 = /^at\s+(.+):(\d+):(\d+)$/.exec(line);
    if (m2) {
      frames.push({
        function: "<anonymous>",
        filename: m2[1],
        lineno: Number(m2[2]),
        colno: Number(m2[3]),
        in_app: !m2[1].includes("node_modules"),
      });
    }
  }
  return frames.reverse();
}

function sanitizeRequestUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    return `${u.origin}${u.pathname}`;
  } catch {
    return rawUrl.slice(0, 200);
  }
}

async function reportSentryEvent(
  event: OpsEventPayload,
  request?: Request,
  dsnOverride?: string
): Promise<void> {
  if (event.kind !== "error" && event.kind !== "friction") return;
  const parsed = parseSentryDsn(dsnOverride ?? SENTRY_DSN);
  if (!parsed) return;

  const eventId = crypto.randomUUID().replace(/-/g, "");
  const nowIso = new Date().toISOString();
  const ua = request?.headers.get("user-agent");

  const basePayload: Record<string, unknown> = {
    event_id: eventId,
    timestamp: nowIso,
    platform: "javascript",
    environment: "production",
    server_name: "clearinvoice.pistacks.com",
    transaction: event.route,
    sdk: { name: "pistack.workers.envelope", version: "1.0.0" },
    ...(request
      ? {
          request: {
            url: sanitizeRequestUrl(request.url),
            method: request.method,
            ...(ua ? { headers: { "User-Agent": ua } } : {}),
          },
        }
      : {}),
  };

  let sentryEvent: Record<string, unknown>;
  if (event.kind === "error") {
    const frames = parseStackFrames(event.stack);
    sentryEvent = {
      ...basePayload,
      level: "error",
      tags: {
        app: event.app,
        route: event.route,
        kind: "error",
      },
      exception: {
        values: [
          {
            type: event.errorName || "Error",
            value: event.message,
            ...(frames.length > 0 ? { stacktrace: { frames } } : {}),
          },
        ],
      },
    };
  } else {
    sentryEvent = {
      ...basePayload,
      level: "warning",
      message: {
        formatted: `[${event.app}] ${event.rule}: ${event.message}`,
      },
      fingerprint: [event.app, event.category, event.rule],
      tags: {
        app: event.app,
        rule: event.rule,
        category: event.category,
        route: event.route,
      },
      ...(event.context ? { extra: { context: event.context } } : {}),
    };
  }

  const envelopeHeader = JSON.stringify({
    event_id: eventId,
    sent_at: nowIso,
    dsn: parsed.dsn,
    sdk: { name: "pistack.workers.envelope", version: "1.0.0" },
  });
  const itemHeader = JSON.stringify({ type: "event" });
  const envelopeBody = `${envelopeHeader}\n${itemHeader}\n${JSON.stringify(sentryEvent)}`;

  await fetch(parsed.endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-sentry-envelope" },
    body: envelopeBody,
  }).catch(() => {});
}

export function shouldSkipOpsFetch(request?: Request): boolean {
  if (request?.headers.get("x-ops-telemetry-test") === "1") {
    return false;
  }
  if (request?.headers.get("x-vitest")) {
    return true;
  }
  const metaEnv = (import.meta as unknown as { env?: { VITEST?: unknown; MODE?: string } }).env;
  if (metaEnv?.VITEST || metaEnv?.MODE === "test") {
    return true;
  }
  const g = globalThis as Record<string, unknown>;
  if (g.__vitest_worker__ || g.__vitest_environment__) {
    return true;
  }
  if (typeof process !== "undefined" && (process.env?.VITEST || process.env?.NODE_ENV === "test")) {
    return true;
  }
  if (request) {
    try {
      const host = new URL(request.url).hostname.toLowerCase();
      if (
        host === "localhost" ||
        host === "127.0.0.1" ||
        host === "[::1]" ||
        host === "example.com" ||
        host.endsWith(".example") ||
        host.endsWith(".example.com") ||
        host.endsWith(".test") ||
        host.endsWith(".local")
      ) {
        return true;
      }
    } catch {
      // Ignore malformed URLs
    }
  }
  return false;
}

export interface PaidEvent {
  provider: "polar";
  metadata: { order_id: string; totalAmountCents: number };
  context: string;
  key: string;
}

export function validPaymentEvidence(metadata: PaidEvent["metadata"] | undefined): boolean {
  return typeof metadata?.order_id === "string" && /^[\w-]{1,128}$/.test(metadata.order_id) &&
    Number.isSafeInteger(metadata.totalAmountCents) && metadata.totalAmountCents > 0;
}

export async function sendPaidEvent({ provider, context, key, metadata }: PaidEvent): Promise<boolean> {
  const { order_id, totalAmountCents } = metadata;
  const response = await fetch(OPS_INGEST_URL, {
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.timeout(10000),
    headers: {
      "Content-Type": "application/json",
      "User-Agent": "ClearInvoice-Payments/1.0",
      "Idempotency-Key": key,
    },
    body: JSON.stringify({
      app: OPS_APP, kind: "funnel", stage: "checkout_paid", isBot: false,
      route: "/api/webhooks/" + provider, context, metadata: { order_id, totalAmountCents },
    }),
  });
  return response.ok;
}

export async function reportOps(event: OpsEventPayload, request?: Request): Promise<void> {
  if (shouldSkipOpsFetch(request)) return;
  try {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    const ua = request?.headers.get("user-agent");
    const internal = request?.headers.get("X-PiStack-Internal");
    if (internal !== null && internal !== undefined) headers["X-PiStack-Internal"] = internal;
    if (ua) headers["User-Agent"] = ua;
    // Intake referrers may contain private project or checkout details.
    const ref =
      (event.kind === "funnel" && event.stage === "upgrade_click") || event.route === "/billing/wise" ||
      event.route.startsWith("/checkout/") || event.route.startsWith("/api/checkout/") ||
      event.route === "/api/v1/setup-intake" || event.route === "/api/v1/lead"
        ? null
        : request?.headers.get("referer");
    if (ref) headers["Referer"] = ref;

    const opsTask = fetch(OPS_INGEST_URL, {
      method: "POST",
      headers,
      body: JSON.stringify(ref ? { ...event, referrer: ref } : event),
    }).catch(() => {});

    const sentryTask = reportSentryEvent(event, request).catch(() => {});
    await Promise.allSettled([opsTask, sentryTask]);
  } catch {
    // Telemetry must never disrupt request handling
  }
}

export function emitOps(
  ctx: Pick<ExecutionContext, "waitUntil"> | undefined,
  request: Request | undefined,
  event: OpsEventPayload
): void {
  const promise = reportOps(event, request).catch(() => {});
  if (ctx && typeof ctx.waitUntil === "function") {
    try {
      ctx.waitUntil(promise);
    } catch {
      // Ignore synthetic test execution contexts
    }
  }
}
