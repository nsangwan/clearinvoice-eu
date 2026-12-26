/**
 * Invoice Validation & Repair Report Generator (JSON & Printable XSS-Safe HTML).
 * - Honest verification scope (`FAILED` | `REVIEW_REQUIRED` | `INTERNAL_CHECKS_PASSED`) — never overclaims external certification.
 * - Computes line-ID-keyed before/after Repair Diff from pre-repair baseline.
 * - Masks sensitive IBAN strings everywhere (metadata, diff before/after, validation messages).
 * - Never embeds full XML/PDF payloads (cannot bypass paid export metering).
 */

import {
  EN16931Invoice,
  InvoiceVerificationStatus,
  ValidationReport,
  computeInvoiceStatus,
  specificationIds,
} from "./model";
import { escapeHtml } from "../ui/html";
import type { ExportArtifactRecord } from "./compile-service";

export const REPORT_ENGINE_VERSION = "clearinvoice-eu-engine/2.0.0";

export interface RepairDiffEntry {
  fieldPath: string;
  btCode?: string;
  lineId?: string;
  before: string;
  after: string;
  actor: "auto-normalize" | "assistant" | "user" | "unknown";
  ruleFixed?: string;
  timestamp?: string;
}

export interface InvoiceValidationReportData {
  reportType: "INVOICE_VALIDATION_AND_REPAIR_REPORT";
  engineVersion: string;
  scopeNotice: string;
  generatedAt: string;
  status: InvoiceVerificationStatus;
  provenance: "server-verified-intake" | "stateless-client-submitted";
  profile: string;
  specificationId: string;
  invoiceNumber: string;
  issueDate: string;
  currencyCode: string;
  sellerName: string;
  buyerName: string;
  originalSourceDigest: string | null;
  receiptId: string | null;
  exportedArtifacts: ExportArtifactRecord[];
  rulesChecked: number;
  passedRuleCount: number;
  errorCount: number;
  warningCount: number;
  reviewItemCount: number;
  passedRules: string[];
  errors: Array<{ ruleId: string; btCode: string; fieldPath: string; message: string }>;
  warnings: Array<{ ruleId: string; btCode: string; fieldPath: string; message: string }>;
  reviewItems: Array<{ code: string; fieldPath: string; message: string }>;
  repairDiff: RepairDiffEntry[];
}

/**
 * Masks IBAN patterns anywhere inside a string so printable/archived reports never leak raw bank accounts.
 */
export function maskSensitiveText(input: string): string {
  return String(input ?? "").replace(
    /\b([A-Z]{2}\d{2})[\s-]?([A-Z0-9]{4}[\s-]?){2,6}([A-Z0-9]{2,4})\b/gi,
    (_m, prefix: string, _mid: string, tail: string) => `${prefix.toUpperCase()} **** **** ${tail.toUpperCase()}`
  );
}

function fmtVal(val: unknown): string {
  if (val === undefined || val === null || val === "") return "(empty)";
  return maskSensitiveText(typeof val === "object" ? JSON.stringify(val) : String(val));
}

/**
 * Computes a deterministic before/after field diff between original and current invoice,
 * keying invoice lines strictly by stable `line.id` (never array index!).
 */
export function computeRepairDiff(
  original: EN16931Invoice | null | undefined,
  current: EN16931Invoice,
  existingLog?: RepairDiffEntry[]
): RepairDiffEntry[] {
  if (existingLog && existingLog.length > 0) {
    return existingLog.map((e) => ({
      ...e,
      before: maskSensitiveText(e.before),
      after: maskSensitiveText(e.after),
    }));
  }
  if (!original) return [];

  const diffs: RepairDiffEntry[] = [];
  const compare = (fieldPath: string, btCode: string, a: unknown, b: unknown) => {
    const sa = fmtVal(a);
    const sb = fmtVal(b);
    if (sa !== sb) {
      diffs.push({ fieldPath, btCode, before: sa, after: sb, actor: "auto-normalize" });
    }
  };

  compare("profile", "BT-24", original.profile, current.profile);
  compare("invoiceNumber", "BT-1", original.invoiceNumber, current.invoiceNumber);
  compare("issueDate", "BT-2", original.issueDate, current.issueDate);
  compare("dueDate", "BT-9", original.dueDate, current.dueDate);
  compare("currencyCode", "BT-5", original.currencyCode, current.currencyCode);
  compare("buyerReference", "BT-10", original.buyerReference, current.buyerReference);
  compare("orderReference", "BT-13", original.orderReference, current.orderReference);
  compare("seller.name", "BT-27", original.seller?.name, current.seller?.name);
  compare("seller.vatId", "BT-31", original.seller?.vatId, current.seller?.vatId);
  compare("seller.address.countryCode", "BT-40", original.seller?.address?.countryCode, current.seller?.address?.countryCode);
  compare("seller.contact.phone", "BT-42", original.seller?.contact?.phone, current.seller?.contact?.phone);
  compare("seller.contact.email", "BT-43", original.seller?.contact?.email, current.seller?.contact?.email);
  compare("buyer.name", "BT-44", original.buyer?.name, current.buyer?.name);
  compare("buyer.vatId", "BT-48", original.buyer?.vatId, current.buyer?.vatId);
  compare("buyer.endpointId", "BT-49", original.buyer?.endpointId, current.buyer?.endpointId);
  compare("buyer.address.countryCode", "BT-55", original.buyer?.address?.countryCode, current.buyer?.address?.countryCode);
  compare("delivery.countryCode", "BT-80", original.delivery?.countryCode, current.delivery?.countryCode);
  compare("payment.meansCode", "BT-81", original.payment?.meansCode, current.payment?.meansCode);
  compare("payment.iban", "BT-84", original.payment?.iban, current.payment?.iban);
  compare("payment.paymentTerms", "BT-20", original.payment?.paymentTerms, current.payment?.paymentTerms);
  compare("totals.taxExclusiveAmount", "BT-109", original.totals?.taxExclusiveAmount, current.totals?.taxExclusiveAmount);
  compare("totals.taxTotalAmount", "BT-110", original.totals?.taxTotalAmount, current.totals?.taxTotalAmount);
  compare("totals.taxInclusiveAmount", "BT-112", original.totals?.taxInclusiveAmount, current.totals?.taxInclusiveAmount);
  compare("totals.payableAmount", "BT-115", original.totals?.payableAmount, current.totals?.payableAmount);

  // Key line diffs strictly by stable line.id
  const origLines = new Map((original.lines ?? []).map((l) => [l.id, l]));
  const currLines = new Map((current.lines ?? []).map((l) => [l.id, l]));
  for (const [id, cur] of currLines.entries()) {
    const safeLineId = maskSensitiveText(id);
    const prev = origLines.get(id);
    if (!prev) {
      diffs.push({
        fieldPath: `lines[id=${safeLineId}]`,
        btCode: "BG-25",
        lineId: safeLineId,
        before: "(added)",
        after: fmtVal(`${cur.name} (${cur.quantity} ${cur.unitCode} @ ${cur.unitPrice})`),
        actor: "user",
      });
      continue;
    }
    const cmpLine = (prop: string, bt: string, a: unknown, b: unknown) => {
      const sa = fmtVal(a);
      const sb = fmtVal(b);
      if (sa !== sb) {
        diffs.push({ fieldPath: `lines[id=${safeLineId}].${prop}`, btCode: bt, lineId: safeLineId, before: sa, after: sb, actor: "auto-normalize" });
      }
    };
    cmpLine("name", "BT-153", prev.name, cur.name);
    cmpLine("quantity", "BT-129", prev.quantity, cur.quantity);
    cmpLine("unitCode", "BT-130", prev.unitCode, cur.unitCode);
    cmpLine("unitPrice", "BT-146", prev.unitPrice, cur.unitPrice);
    cmpLine("priceBaseQuantity", "BT-149", prev.priceBaseQuantity, cur.priceBaseQuantity);
    cmpLine("taxCategory", "BT-151", prev.taxCategory, cur.taxCategory);
    cmpLine("taxPercent", "BT-152", prev.taxPercent, cur.taxPercent);
    cmpLine("lineNetAmount", "BT-131", prev.lineNetAmount, cur.lineNetAmount);
  }
  for (const [id, prev] of origLines.entries()) {
    if (!currLines.has(id)) {
      const safeLineId = maskSensitiveText(id);
      diffs.push({
        fieldPath: `lines[id=${safeLineId}]`,
        btCode: "BG-25",
        lineId: safeLineId,
        before: fmtVal(prev.name),
        after: "(removed)",
        actor: "user",
      });
    }
  }

  return diffs;
}

export function buildValidationReportData(params: {
  invoice: EN16931Invoice;
  originalInvoice?: EN16931Invoice | null;
  validation: ValidationReport;
  provenance: "server-verified-intake" | "stateless-client-submitted";
  originalSourceDigest?: string | null;
  receiptId?: string | null;
  exportedArtifacts?: ExportArtifactRecord[];
  repairLog?: RepairDiffEntry[];
}): InvoiceValidationReportData {
  const { invoice, validation } = params;
  const reviewItems = validation.reviewItems ?? invoice.reviewItems ?? [];
  const status = validation.status ?? computeInvoiceStatus(validation, reviewItems);
  const repairDiff = computeRepairDiff(params.originalInvoice, invoice, params.repairLog).map((d) => ({
    ...d,
    fieldPath: maskSensitiveText(d.fieldPath),
    ...(d.lineId ? { lineId: maskSensitiveText(d.lineId) } : {}),
    before: maskSensitiveText(d.before),
    after: maskSensitiveText(d.after),
    ...(d.ruleFixed ? { ruleFixed: maskSensitiveText(d.ruleFixed) } : {}),
  }));

  return {
    reportType: "INVOICE_VALIDATION_AND_REPAIR_REPORT",
    engineVersion: REPORT_ENGINE_VERSION,
    scopeNotice:
      "Reflects ClearInvoice EU's implemented EN 16931, XRechnung 3.0, Peppol BIS 3.0, and Factur-X business-rule checks. Does not replace official KoSIT XSLT, Peppol SMP, or veraPDF PDF/A-3 certification.",
    generatedAt: new Date().toISOString(),
    status,
    provenance: params.provenance,
    profile: validation.profile,
    specificationId: specificationIds[validation.profile] ?? "",
    invoiceNumber: maskSensitiveText(invoice.invoiceNumber || "(missing)"),
    issueDate: invoice.issueDate || "(missing)",
    currencyCode: invoice.currencyCode || "(missing)",
    sellerName: maskSensitiveText(invoice.seller?.name || "(missing)"),
    buyerName: maskSensitiveText(invoice.buyer?.name || "(missing)"),
    originalSourceDigest: params.originalSourceDigest ?? null,
    receiptId: params.receiptId ?? null,
    exportedArtifacts: params.exportedArtifacts ?? [],
    rulesChecked: validation.rulesChecked,
    passedRuleCount: validation.passedRules.length,
    errorCount: validation.errors.length,
    warningCount: validation.warnings.length,
    reviewItemCount: reviewItems.length,
    passedRules: validation.passedRules,
    errors: validation.errors.map((e) => ({
      ruleId: e.ruleId,
      btCode: e.btCode,
      fieldPath: maskSensitiveText(e.fieldPath),
      message: maskSensitiveText(e.message),
    })),
    warnings: validation.warnings.map((w) => ({
      ruleId: w.ruleId,
      btCode: w.btCode,
      fieldPath: maskSensitiveText(w.fieldPath),
      message: maskSensitiveText(w.message),
    })),
    reviewItems: reviewItems.map((r) => ({
      code: r.code,
      fieldPath: maskSensitiveText(r.fieldPath),
      message: maskSensitiveText(r.message),
    })),
    repairDiff,
  };
}

/**
 * Renders a self-contained, printable, XSS-safe HTML Invoice Validation & Repair Report.
 * Zero scripts, zero external resources, strict escapeHtml on every dynamic value, IBANs masked.
 */
export function renderValidationReportHtml(data: InvoiceValidationReportData): string {
  const statusColor =
    data.status === "INTERNAL_CHECKS_PASSED"
      ? "#165b33"
      : data.status === "REVIEW_REQUIRED"
      ? "#8a6518"
      : "#b42318";

  const diffRows =
    data.repairDiff.length === 0
      ? `<tr><td colspan="5">No field modifications recorded against the baseline invoice.</td></tr>`
      : data.repairDiff
          .map(
            (d) => `<tr>
        <td><code>${escapeHtml(d.fieldPath)}</code>${d.btCode ? ` <small>(${escapeHtml(d.btCode)})</small>` : ""}</td>
        <td>${escapeHtml(d.before)}</td>
        <td>${escapeHtml(d.after)}</td>
        <td>${escapeHtml(d.actor)}</td>
        <td>${escapeHtml(d.ruleFixed ?? "")}</td>
      </tr>`
          )
          .join("\n");

  const errorRows =
    data.errors.length === 0
      ? `<p>0 fatal rule violations across ${data.rulesChecked} checked rules.</p>`
      : `<ul>${data.errors
          .map(
            (e) =>
              `<li><strong>${escapeHtml(e.ruleId)}</strong> (${escapeHtml(e.btCode)} · <code>${escapeHtml(e.fieldPath)}</code>): ${escapeHtml(e.message)}</li>`
          )
          .join("")}</ul>`;

  const reviewRows =
    data.reviewItems.length === 0
      ? ""
      : `<h2>Items Requiring Human Confirmation (${data.reviewItemCount})</h2><ul>${data.reviewItems
          .map(
            (r) =>
              `<li><strong>${escapeHtml(r.code)}</strong> (<code>${escapeHtml(r.fieldPath)}</code>): ${escapeHtml(r.message)}</li>`
          )
          .join("")}</ul>`;

  const artifactRows =
    data.exportedArtifacts.length === 0
      ? `<p>No final export receipt linked yet.</p>`
      : `<table><thead><tr><th>Format</th><th>Profile</th><th>SHA-256 Digest</th><th>Generated At</th></tr></thead><tbody>${data.exportedArtifacts
          .map(
            (a) =>
              `<tr><td>${escapeHtml(a.format)}</td><td>${escapeHtml(a.profile)}</td><td><code>${escapeHtml(a.artifactDigest)}</code></td><td>${escapeHtml(a.generatedAt)}</td></tr>`
          )
          .join("")}</tbody></table>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Invoice Validation &amp; Repair Report — ${escapeHtml(data.invoiceNumber)}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #131a24; max-width: 56rem; margin: 2rem auto; padding: 0 1.25rem; line-height: 1.5; }
    header { border-bottom: 3px solid #0f2942; padding-bottom: 1rem; margin-bottom: 1.5rem; display: flex; justify-content: space-between; align-items: baseline; flex-wrap: wrap; gap: 0.75rem; }
    h1 { margin: 0; font-size: 1.5rem; color: #0f2942; }
    h2 { font-size: 1.05rem; color: #0f2942; margin-top: 1.5rem; border-bottom: 1px solid #d8d1c2; padding-bottom: 0.25rem; }
    .badge { display: inline-block; padding: 0.25rem 0.6rem; border-radius: 4px; font-weight: 700; font-size: 0.82rem; color: #fff; background: ${statusColor}; }
    .meta { display: grid; grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr)); gap: 0.6rem; background: #fbfaf6; border: 1px solid #d8d1c2; padding: 0.85rem; border-radius: 6px; font-size: 0.86rem; }
    table { width: 100%; border-collapse: collapse; margin-top: 0.5rem; font-size: 0.84rem; }
    th, td { border: 1px solid #d8d1c2; padding: 0.45rem 0.6rem; text-align: left; vertical-align: top; overflow-wrap: anywhere; }
    th { background: #efeae0; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.88em; }
    .notice { margin-top: 1.5rem; font-size: 0.78rem; color: #4b5563; border-top: 1px solid #d8d1c2; padding-top: 0.75rem; }
  </style>
</head>
<body>
  <header>
    <div>
      <h1>Invoice Validation &amp; Repair Report</h1>
      <div style="font-size:0.82rem;color:#4b5563;">Generated ${escapeHtml(data.generatedAt)} · ${escapeHtml(data.engineVersion)}</div>
    </div>
    <span class="badge">${escapeHtml(data.status)}</span>
  </header>

  <section class="meta">
    <div><strong>Invoice #:</strong> ${escapeHtml(data.invoiceNumber)}</div>
    <div><strong>Issue Date:</strong> ${escapeHtml(data.issueDate)}</div>
    <div><strong>Profile:</strong> ${escapeHtml(data.profile)}</div>
    <div><strong>Currency:</strong> ${escapeHtml(data.currencyCode)}</div>
    <div><strong>Seller:</strong> ${escapeHtml(data.sellerName)}</div>
    <div><strong>Buyer:</strong> ${escapeHtml(data.buyerName)}</div>
    <div><strong>Provenance:</strong> ${escapeHtml(data.provenance)}</div>
    <div><strong>Source SHA-256:</strong> <code>${escapeHtml(data.originalSourceDigest ?? "N/A")}</code></div>
  </section>

  <h2>Validation Outcome (${data.passedRuleCount} passed · ${data.errorCount} errors · ${data.warningCount} warnings)</h2>
  ${errorRows}
  ${reviewRows}

  <h2>Before / After Repair Diff (${data.repairDiff.length} change(s))</h2>
  <table>
    <thead>
      <tr><th>Field</th><th>Before</th><th>After</th><th>Actor</th><th>Rule</th></tr>
    </thead>
    <tbody>
      ${diffRows}
    </tbody>
  </table>

  <h2>Linked Export Receipt${data.receiptId ? ` (${escapeHtml(data.receiptId)})` : ""}</h2>
  ${artifactRows}

  <p class="notice">${escapeHtml(data.scopeNotice)}</p>
</body>
</html>`;
}
