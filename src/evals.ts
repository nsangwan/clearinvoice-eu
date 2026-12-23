import { z } from "zod";
import { OPS_APP, shouldSkipOpsFetch } from "./opsTelemetry";

const base = "https://ops.pistacks.com/v1/evals/";
const feedback = z.object({
  email: z.string().trim().max(254).email(),
  targetPrice: z.string().trim().max(120).default(""),
  note: z.string().trim().max(1000).default(""),
  plan: z.enum(["pack19", "starter", "pro"]).default("pro"),
}).or(z.object({
  reason: z.enum(["Too expensive", "Need one-time pack", "Missing format"]),
}).transform(({ reason }) => ({
  email: "anonymous@checkout.invalid", note: reason, plan: "checkout-canceled", targetPrice: "",
})));

export async function priceFeedback(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
  if (!/^application\/json(?:;|$)/i.test(request.headers.get("content-type") ?? "")) {
    return Response.json({ ok: false }, { status: 415 });
  }
  if (Number(request.headers.get("content-length")) > 8192) return Response.json({ ok: false }, { status: 413 });
  const parsed = feedback.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ ok: false }, { status: 400 });
  if (!env.OPS_EVAL_INGEST_TOKEN) return Response.json({ ok: false }, { status: 503 });
  try {
    const response = await fetch(base + "price-feedback", {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.OPS_EVAL_INGEST_TOKEN}` },
      body: JSON.stringify({ app: OPS_APP, ...parsed.data, timestamp: new Date().toISOString() }),
      signal: AbortSignal.timeout(5000), redirect: "error",
    });
    if (response.ok) return Response.json({ ok: true });
  } catch { /* Keep upstream details private. */ }
  return Response.json({ ok: false }, { status: 502 });
}

const secretKey = /secret|token|password|passwd|authorization|bearer|^auth$|cookie|apikey|licensekey|privatekey|iban|cardnumber|cardpan|creditcard|accountnumber|bankaccount|routingnumber|paymentaccount|cvv|cvc|^pan$|base64|^quota$/i;
const redacted = "[redacted]";
function scrub(value: unknown, depth = 0): unknown {
  if (depth > 16) return "[omitted]";
  if (Array.isArray(value)) return value.slice(0, 200).map(v => scrub(v, depth + 1));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).slice(0, 200).map(([key, v]) => {
      const sensitive = secretKey.test(key.replace(/[^a-z0-9]/gi, ""));
      return [scrub(key, depth + 1), sensitive ? redacted : scrub(v, depth + 1)];
    }));
  }
  if (typeof value === "number" && Math.abs(value) >= 1e12) return redacted;
  if (typeof value !== "string") return value;
  if (value.length > 60000) return "[oversize text omitted]";
  // Workbench uploads often contain a second JSON document inside input.
  if (/^\s*[\[{]/.test(value)) {
    try { return JSON.stringify(scrub(JSON.parse(value), depth + 1)); } catch { /* plain text */ }
  }
  // Omit delimited tables containing credential columns rather than guessing CSV quoting.
  if (/[,;\t]/.test(value.split("\n", 1)[0]) && /(?:^|[,;\t])\s*["']?(?:api[_-]?key|token|secret|password|cvv|cvc|iban|pan)["']?\s*[,;\t\r\n]/i.test(value)) {
    return redacted;
  }
  return value
    .replace(/[\w.%+-]{1,64}@[\w.-]+/g, redacted)
    .replace(/(<(?!\/)[^<>\s]*(?:Token|Secret|Password|ApiKey|IBANID|IBAN|CardNumber|PrimaryAccountNumberID)\b[^<>]*>)[^<]*/gi, "$1" + redacted)
    .replace(/\b(?:Bearer\s+|Basic\s+|ci_(?:live|test)_|CLEU-|sk[-_]|pk_|whsec_|ghp_|polar_)[^\s"'<>;,]+/gi, redacted)
    .replace(/(?:[\w-]{0,40}(?:token|secret|password|api[_-]?key|authorization|cookie|iban|cvv|cvc|pan))["']?\s*[:=]\s*["']?[^\n"',;<]+/gi, redacted)
    .replace(/\b[A-Z]{2}\d{2}(?:[ -]?[A-Z0-9]){11,30}/gi, redacted)
    .replace(/(?:\d[ -]?){12,18}\d/g, redacted);
}

function bounded(value: unknown, limit: number) {
  const clean = scrub(value);
  const bytes = new TextEncoder().encode(JSON.stringify(clean));
  if (bytes.length < limit) return clean;
  const summary = { truncated: true, preview: new TextDecoder().decode(bytes.slice(0, limit / 2 - 64)) };
  return Array.isArray(clean) ? [summary] : summary;
}

export function captureRun(env: Env, ctx: ExecutionContext, request: Request, start: number,
  input: Record<string, unknown> | null, output: object, sample = false) {
  if (!env.OPS_EVAL_INGEST_TOKEN?.trim()) return;
  if (!input || sample || input.isSample || input.sample_run || input.isInternal || input.isQA ||
      input.isReplay || input.isProbe || input.initialPreview || input.isPreview || input.preview || input.isQa || input.internal ||
      [input.stage, input.event, input.mode, input.source].some(v =>
        typeof v === "string" && /^(sample_run|sample|preview|internal|qa|probe|replay)$/i.test(v)) ||
      /^(1|true)$/i.test(request.headers.get("X-PiStack-Sample") ?? "") || shouldSkipOpsFetch(request) ||
      /^(1|true)$/i.test(request.headers.get("X-PiStack-Internal") ?? "") ||
      ["Probe", "QA", "Replay"].some(name => request.headers.has("X-PiStack-" + name)) ||
      /pistack.*(?:probe|qa|replay|internal)|healthcheck|uptimerobot/i.test(request.headers.get("user-agent") ?? "") ||
      [request.url, request.headers.get("Referer")].some(url => url && /[?&](?:internal|qa|replay|probe|preview)=1(?:&|$)/i.test(url))) return;

  const durationMs = Date.now() - start;
  const result = output as Record<string, unknown>;
  const report = (result.validation ?? result.report) as { warnings?: unknown; errors?: unknown } | undefined;
  try {
    ctx.waitUntil(Promise.resolve().then(async () => {
      // Budget the entire JSON envelope below 64 KiB, including diagnostics.
      await fetch(base + "real-runs", {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.OPS_EVAL_INGEST_TOKEN}` },
        body: JSON.stringify({
          app: OPS_APP, route: new URL(request.url).pathname, runId: crypto.randomUUID(),
          isSample: false, isInternal: false, inputPayload: bounded(input, 28000), outputPayload: bounded(output, 28000),
          warnings: bounded(report?.warnings ?? [], 4000),
          errors: bounded(report?.errors ?? (result.error ? [result.error] : []), 4000),
          durationMs, ts: new Date().toISOString(),
        }),
        signal: AbortSignal.timeout(5000), redirect: "error",
      });
    }).catch(() => {}));
  } catch { /* A closed execution context must not affect the invoice response. */ }
}
