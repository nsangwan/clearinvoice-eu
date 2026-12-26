/**
 * Shared Compilation, Profile/Format Compatibility & Pre-Generation Export Reservation Service.
 * Used uniformly by REST `/api/v1/compile` and MCP `map_and_compile_einvoice`.
 */

import {
  EN16931Invoice,
  InvoiceProfile,
  ValidationReport,
  computeInvoiceStatus,
} from "./model";
import { validateInvoice } from "./validator";
import { compileUblXml } from "./ubl-compiler";
import { compileCiiXml } from "./cii-compiler";
import { compileFacturXPdf } from "./facturx-pdf";
import type { BillingLedgerDO, WorkspaceQuotaSnapshot } from "../billing/ledger-do";

export type CompileFormat = "facturx-pdf" | "ubl" | "cii" | "all";
export type SingleArtifactFormat = "facturx-pdf" | "ubl" | "cii";

export interface ExportArtifactRecord {
  format: SingleArtifactFormat;
  profile: InvoiceProfile;
  artifactDigest: string;
  generatedAt: string;
  validationStatus: string;
}

const COMPATIBLE_FORMATS: Readonly<Record<InvoiceProfile, readonly SingleArtifactFormat[]>> = {
  "PEPPOL-BIS-3": ["ubl"],
  "FACTUR-X": ["cii", "facturx-pdf"],
  XRECHNUNG: ["ubl", "cii"],
  EN16931: ["ubl", "cii", "facturx-pdf"],
};

export function isFormatCompatibleWithProfile(profile: InvoiceProfile, format: CompileFormat): boolean {
  if (format === "all") return true;
  return COMPATIBLE_FORMATS[profile].includes(format);
}

export function resolveCompatibleFormats(profile: InvoiceProfile, format: CompileFormat): SingleArtifactFormat[] {
  if (format === "all") return [...COMPATIBLE_FORMATS[profile]];
  return COMPATIBLE_FORMATS[profile].includes(format) ? [format] : [];
}

async function sha256BytesHex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const buf = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export interface CompiledExportResult {
  ok: true;
  validation: ValidationReport;
  profile: InvoiceProfile;
  formats: SingleArtifactFormat[];
  ublXml?: string;
  ciiXml?: string;
  pdfBytes?: Uint8Array;
  pdfFileName?: string;
  receiptId?: string;
  artifacts: ExportArtifactRecord[];
  snapshot: WorkspaceQuotaSnapshot;
}

export interface CompiledExportError {
  ok: false;
  status: 401 | 402 | 409 | 422 | 500;
  error: string;
  message: string;
  validation?: ValidationReport;
  snapshot?: WorkspaceQuotaSnapshot;
}

/**
 * Validates profile/format compatibility, enforces FAILED > REVIEW_REQUIRED > INTERNAL_CHECKS_PASSED,
 * reserves export credit BEFORE expensive PDF/XML generation (unless sampleExempt or allowInvalidDraft),
 * compiles requested artifacts, computes exact byte SHA-256 digests, and commits an Export Receipt
 * (releasing the reservation if generation throws).
 */
/**
 * Canonicalizes an invoice for content hashing & sample matching:
 * strips semantically empty `reviewItems: []` and sorts object keys deterministically.
 */
export function normalizeInvoiceForHash(invoice: EN16931Invoice, profile: InvoiceProfile): string {
  const cleaned: Record<string, unknown> = { ...invoice, profile };
  if (Array.isArray(cleaned.reviewItems) && cleaned.reviewItems.length === 0) {
    delete cleaned.reviewItems;
  }
  return JSON.stringify({ invoice: cleaned, profile }, (_k, item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    return Object.fromEntries(
      Object.keys(item as Record<string, unknown>)
        .sort()
        .map((key) => [key, (item as Record<string, unknown>)[key]])
    );
  });
}

export async function computeInvoiceContentHash(invoice: EN16931Invoice, profile: InvoiceProfile): Promise<string> {
  return sha256BytesHex(normalizeInvoiceForHash(invoice, profile));
}

export async function executeControlledCompile(params: {
  invoice: EN16931Invoice;
  profile: InvoiceProfile;
  format: CompileFormat;
  allowInvalidDraft?: boolean;
  sampleExempt?: boolean;
  operation: string;
  workspaceId: string;
  rawApiKey?: string;
  idempotencyKey?: string;
  invoiceId?: string;
  revision?: number;
  ledgerStub: DurableObjectStub<BillingLedgerDO>;
}): Promise<CompiledExportResult | CompiledExportError> {
  const { invoice, profile, format, allowInvalidDraft, sampleExempt, ledgerStub } = params;

  if (!isFormatCompatibleWithProfile(profile, format)) {
    const allowed = COMPATIBLE_FORMATS[profile].join(", ");
    return {
      ok: false,
      status: 422,
      error: "INCOMPATIBLE_PROFILE_FORMAT",
      message: `Format '${format}' is not valid for profile '${profile}'. Supported format(s) for ${profile}: ${allowed}.`,
    };
  }

  const inv: EN16931Invoice = { ...invoice, profile };
  const validation = validateInvoice(inv, { profile });
  const invStatus = validation.status ?? computeInvoiceStatus(validation, inv.reviewItems);

  if (invStatus === "FAILED" && !allowInvalidDraft) {
    return {
      ok: false,
      status: 422,
      error: "EN16931_VALIDATION_FAILED",
      message: `Refusing to compile invalid ${profile} invoice (${validation.errors.length} rule violation(s)). Fix the reported errors or set allowInvalidDraft: true for inspection.`,
      validation,
    };
  }

  const unresolvedReviews = (inv.reviewItems?.length ? inv.reviewItems : validation.reviewItems) ?? [];
  if (unresolvedReviews.length > 0) {
    return {
      ok: false,
      status: 422,
      error: "INVOICE_REVIEW_REQUIRED",
      message: `Invoice has ${unresolvedReviews.length} unresolved review item(s) (e.g. ambiguous VAT treatment or precision) that must be confirmed before final export.`,
      validation,
    };
  }

  const formats = resolveCompatibleFormats(profile, format);
  const invoiceFingerprint = await computeInvoiceContentHash(inv, profile);
  const requestFingerprint = await sha256BytesHex(
    JSON.stringify({ invoiceFingerprint, format, invoiceId: params.invoiceId ?? null, revision: params.revision ?? null })
  );
  const reservationId = `exp_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  let existingReceiptId: string | undefined;
  let snapshot: WorkspaceQuotaSnapshot;

  // Reserve export credit BEFORE expensive PDF/XML compilation!
  if (!sampleExempt) {
    const res = await ledgerStub.reserveExportCredit({
      workspaceId: params.workspaceId,
      rawApiKey: params.rawApiKey,
      reservationId,
      idempotencyKey: params.idempotencyKey,
      requestFingerprint,
      units: 1, // 1 credit per single export or compatible `all` bundle
    });
    snapshot = res.snapshot;
    if (!res.authenticated) {
      return {
        ok: false,
        status: 401,
        error: "UNAUTHORIZED",
        message: "Invalid or revoked API key.",
        snapshot,
      };
    }
    if (res.conflict) {
      return {
        ok: false,
        status: 409,
        error: "IDEMPOTENCY_CONFLICT",
        message: "This Idempotency-Key was already used for a different invoice export or is currently in progress.",
        snapshot,
      };
    }
    if (!res.allowed) {
      return {
        ok: false,
        status: 402,
        error: "QUOTA_EXCEEDED",
        message: "Export quota exhausted. Upgrade or buy a 25-export pack to download.",
        snapshot,
      };
    }
    existingReceiptId = res.existingReceipt?.receiptId;
  } else {
    snapshot = await ledgerStub.getQuotaSnapshot(params.workspaceId);
  }

  let ublXml: string | undefined;
  let ciiXml: string | undefined;
  let pdfBytes: Uint8Array | undefined;
  let pdfFileName: string | undefined;
  const artifacts: ExportArtifactRecord[] = [];
  const generatedAt = new Date().toISOString();

  try {
    for (const fmt of formats) {
      if (fmt === "ubl") {
        ublXml = compileUblXml(inv);
        artifacts.push({
          format: "ubl",
          profile,
          artifactDigest: await sha256BytesHex(ublXml),
          generatedAt,
          validationStatus: invStatus,
        });
      } else if (fmt === "cii") {
        ciiXml = compileCiiXml(inv);
        artifacts.push({
          format: "cii",
          profile,
          artifactDigest: await sha256BytesHex(ciiXml),
          generatedAt,
          validationStatus: invStatus,
        });
      } else if (fmt === "facturx-pdf") {
        const pdfOut = await compileFacturXPdf(inv);
        pdfBytes = pdfOut.pdfBytes;
        pdfFileName = pdfOut.fileName;
        if (!ciiXml) ciiXml = pdfOut.ciiXml;
        artifacts.push({
          format: "facturx-pdf",
          profile,
          artifactDigest: await sha256BytesHex(pdfOut.pdfBytes),
          generatedAt,
          validationStatus: invStatus,
        });
      }
    }
  } catch (err) {
    if (!sampleExempt && !existingReceiptId) {
      await ledgerStub.releaseExportReservation(params.workspaceId, reservationId);
    }
    return {
      ok: false,
      status: 500,
      error: "COMPILE_FAILED",
      message: err instanceof Error ? err.message : "Failed to generate invoice artifact.",
      snapshot,
    };
  }

  let receiptId: string | undefined = existingReceiptId;
  if (!sampleExempt) {
    const committed = await ledgerStub.commitExportReceipt({
      workspaceId: params.workspaceId,
      reservationId,
      idempotencyKey: params.idempotencyKey,
      requestFingerprint,
      invoiceFingerprint,
      invoiceId: params.invoiceId,
      invoiceNumber: inv.invoiceNumber,
      revision: params.revision,
      operation: params.operation,
      profile,
      artifacts,
      appendToReceiptId: existingReceiptId,
    });
    receiptId = committed.receiptId;
    snapshot = committed.snapshot;
  }

  return {
    ok: true,
    validation,
    profile,
    formats,
    ublXml,
    ciiXml,
    pdfBytes,
    pdfFileName,
    receiptId,
    artifacts,
    snapshot,
  };
}
