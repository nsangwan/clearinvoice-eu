import { escapeHtml } from "./ui/html";
import { z } from "zod";
import { emitOps, OPS_APP } from "./opsTelemetry";
import { sha256Hex } from "./billing/ledger-do";

export const packages = [
  {
    slug: "starter", name: "Starter Implementation", usd: "329", eur: "299",
    id: "ecfda4d3-c93e-4d38-918a-1044c274e287",
    goal: "Map one billing export",
    scope: ["Stripe, Shopify, Harvest, Paddle or CSV/JSON", "XRechnung 3.0 UBL and CII validated with KoSIT 1.6.3", "Factur-X PDF/A-3b validated with veraPDF", "10 sample invoices verified", "Working schema and mapping sheet delivered by email within 48 hours of intake"],
  },
  {
    slug: "multi-format", name: "Multi-Format Implementation", usd: "649", eur: "599",
    id: "df83faad-e8aa-4746-b062-330d0608d396",
    goal: "Cover multiple buyer requirements",
    scope: ["XRechnung UBL and CII", "Factur-X/ZUGFeRD PDF/A-3b", "Peppol BIS 3.0", "Credit notes and reverse-charge cases", "50-invoice batch check with KoSIT and veraPDF reports"],
  },
  {
    slug: "automated", name: "Automated Integration", usd: "1,089", eur: "999",
    id: "377bf258-ca4b-4c70-bfe3-d92dfffb1d7f",
    goal: "Connect your billing pipeline",
    scope: ["End-to-end REST, webhook or MCP integration", "Automated error-recovery mapping", "50 live verifications", "Engineering handover documentation", "Optional managed processing"],
  },
] as const;

export const whiteLabelPilot = {
  slug: "white-label-pilot", name: "White-Label 50-Invoice Pilot (Free)",
} as const;

const field = z.string().trim().min(1).max(160);
const intake = z.object({
  company: field, email: z.string().trim().max(254).email(), billingSystem: field,
  targetFormats: field, packageInterest: z.enum(["starter", "multi-format", "automated", whiteLabelPilot.slug, "unsure"]),
  sample: z.string().trim().max(4000).optional(), checkoutId: z.string().trim().max(160).optional(),
});
export type SetupIntake = z.infer<typeof intake>;

async function notifyIntake(binding: SendEmail, lead: SetupIntake, referenceId: string) {
  const header = (value: string) => value.replace(/[\r\n]+/g, " ");
  const text = [
    `Company: ${lead.company}`, `Email: ${lead.email}`, `Package: ${lead.packageInterest}`,
    `Billing system: ${lead.billingSystem}`, `Target formats: ${lead.targetFormats}`,
    `Intake reference: ${referenceId}`,
    ...(lead.checkoutId ? [`PO or reference: ${lead.checkoutId}`] : []),
    ...(lead.sample ? ["", "Notes or sample", lead.sample] : []),
  ].join("\n");
  await binding.send({
    from: "intake@pistacks.com",
    to: "nitin.sngwn@gmail.com",
    replyTo: header(lead.email),
    subject: `ClearInvoice EU setup (${lead.packageInterest}) — ${header(lead.company)}`,
    text,
    html: `<h2>ClearInvoice EU setup inquiry</h2><pre style="white-space:pre-wrap">${escapeHtml(text)}</pre>`,
  });
}

export async function handleIntake(request: Request, env: Env, ctx: ExecutionContext) {
  const ledger = env.BILLING_LEDGER.getByName("setup-intake");
  const client = await sha256Hex(request.headers.get("CF-Connecting-IP") || "local");
  if (!await ledger.allowIntake(client)) {
    return Response.json({ error: "Too many requests. Try again in ten minutes." }, { status: 429, headers: { "Retry-After": "600" } });
  }
  const tooLarge = () => Response.json({ error: "Shorten your sample." }, { status: 413 });
  if (Number(request.headers.get("Content-Length")) > 32768) return tooLarge();
  const reader = request.body?.getReader();
  const decoder = new TextDecoder();
  let raw = "", bytes = 0;
  while (reader) {
    const { value, done } = await reader.read();
    if (done) break;
    bytes += value.length;
    if (bytes > 32768) {
      await reader.cancel();
      return tooLarge();
    }
    raw += decoder.decode(value, { stream: true });
  }
  let input;
  try { input = JSON.parse(raw + decoder.decode()); } catch { input = null; }
  const result = intake.safeParse(input);
  if (!result.success) return Response.json({ error: "Check your email and required fields. Use at most 4,000 characters for the sample." }, { status: 400 });
  const referenceId = await ledger.saveIntake(result.data).catch(() => {
    // Keep storage error details out of the worker's error telemetry.
    throw new Error("Could not save setup intake.");
  });
  const lead = result.data;
  const route = "/api/v1/setup-intake";
  let delivered = false;
  if (request.headers.get("X-PiStack-Internal") !== "1") {
    if (env.INTAKE_EMAIL) {
      try {
        await notifyIntake(env.INTAKE_EMAIL, lead, referenceId);
        delivered = true;
      } catch {
        // Provider errors can contain customer details. Report only the saved reference below.
      }
    }
    if (!delivered) {
      emitOps(ctx, request, {
        app: OPS_APP, kind: "error", route, errorName: "IntakeEmailDeliveryError",
        message: `Setup intake email delivery failed (${referenceId}) — saved in BILLING_LEDGER`,
      });
    } else if (!lead.checkoutId) {
      emitOps(ctx, request, {
        app: OPS_APP, kind: "funnel", stage: "lead_intent", route, context: "setup:intake_inquiry",
      });
    }
  }

  const params = new URLSearchParams({
    subject: `ClearInvoice EU setup (${referenceId})`,
    body: [
      `Intake reference: ${referenceId}`, `Company: ${lead.company}`, `Reply-to: ${lead.email}`,
      `Package: ${lead.packageInterest}`, `Billing system: ${lead.billingSystem}`, `Target formats: ${lead.targetFormats}`,
    ].join("\r\n"),
  });
  const mailtoHref = "mailto:nitin@pistacks.com?" + params.toString().replaceAll("+", "%20");
  const nextSteps = delivered
    ? `Details received. Save your reference ID ${referenceId}. We’ll follow up by email.`
    : `Your details were saved (reference ${referenceId}), but instant email notification wasn’t confirmed. Click below to send your prepared email to nitin@pistacks.com so we see it right away.`;
  return Response.json({ ok: true, referenceId, delivered, mailtoHref, nextSteps }, {
    headers: { "Cache-Control": "no-store" },
  });
}
