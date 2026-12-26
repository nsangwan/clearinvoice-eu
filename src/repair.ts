import type { ValidationIssue } from "./engine";
import { offers, WISE_URL } from "./checkout";
import registry from "../server.json";

export const SETUP_URL = `${registry.websiteUrl}/setup`;

export const wiseInvoiceRequest = {
  method: "POST",
  url: `${registry.websiteUrl}/api/v1/lead`,
  description: "Request a Wise B2B invoice by email. Send JSON with email, company and currency (EUR, GBP, USD or CAD).",
} as const;

export function invoiceRepairHint(env: Env, errors: ValidationIssue[]) {
  return repairHint(env, "invoice", errors,
    "Apply the fixSuggestion for each validation.errors entry in the source invoice and resubmit.");
}

// Validator messages can quote untrusted line IDs, tax codes or payment details.
// Only use engine-defined rule metadata and paths in the public summary.
export function repairHint(
  env: Env,
  root: "invoice" | "input",
  errors: ValidationIssue[],
  recommendedAction: string,
  minimalValidExample?: Record<string, unknown>
) {
  const guidance = new Map<string, string>();
  for (const { ruleId, btCode } of errors) {
    if (ruleId === "BR-02") {
      guidance.set(btCode, `Enter the seller's required invoice number in ${root}.invoiceNumber (BT-1). Accepted aliases include invoice_number, invoiceNo and header.invoiceNr. Use the number on the issued invoice.`);
    }
    if (ruleId === "PEPPOL-EN16931-R120") {
      guidance.set(btCode, `Check ${root}.lines[].lineNetAmount (BT-131). unitPrice or itemPrice (BT-146) is the net price. priceBaseQuantity (BT-149) counts units covered by that price. For per-unit pricing use 1 or omit it. Verify quantity × unitPrice / priceBaseQuantity − allowanceAmount + chargeAmount against the source.`);
    }
    if (ruleId === "BR-IBAN-MOD97" || ruleId === "BR-61") {
      guidance.set(btCode, "Check " + root + ".payment.iban (BT-84) with the bank. Strip spaces and verify the ISO 13616 check digits. Use one two-letter country prefix, two check digits and the domestic account number. Verify the country-specific length and Mod-97 checksum. Never guess check digits.");
    }
    if (ruleId === "BR-CO-26") {
      guidance.set(btCode, `Supply one actual seller identifier: VAT ID (BT-31, ${root}.seller.vatId with country prefix), legal registration ID (BT-30, ${root}.seller.legalRegistrationId), or tax registration ID (BT-32, ${root}.seller.taxRegistrationId).` +
        (errors.some(e => e.ruleId === "BR-S-02") ? " Standard-rated items require BT-31 or BT-32." : ""));
    }
    if (ruleId === "BR-CO-09" && btCode === "BT-31") {
      guidance.set(btCode, `Enter the registered ${root}.seller.vatId (BT-31) with one two-letter country prefix (including EL or XI where applicable) followed by 2–13 letters or digits. Check for a missing or repeated prefix.`);
    }
  }
  for (const message of guidance.values()) recommendedAction += " " + message;
  const missingOrInvalidFields = [];
  const seen = new Set<string>();
  for (const { ruleId, btCode, fieldPath } of errors) {
    const key = `${ruleId}:${btCode}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const path = `${root}.${fieldPath}`;
    missingOrInvalidFields.push({ ruleId, btCode, fieldPath: path, message: guidance.get(btCode) ?? `Check ${path} (${btCode}).` });
    if (missingOrInvalidFields.length === 5) break;
  }
  const identity = !errors.length || errors.some(e => e.ruleId === "BR-02" || e.ruleId === "BR-06");
  if (identity) {
    recommendedAction += ` Supply the actual ${root}.invoiceNumber (BT-1) and ${root}.seller.name (BT-27). Example only: {"invoiceNumber":"INV-1","seller":{"name":"Example SAS"}}.`;
  }
  const gross = errors.find(e => e.ruleId === "BR-CO-15");
  if (gross) {
    const amount = gross.expectedValue;
    recommendedAction += ` Check VAT by category first. ${root}.totals.taxInclusiveAmount (BT-112) = totals.taxExclusiveAmount + totals.taxTotalAmount, rounded to cents` +
      (typeof amount === "number" && Number.isFinite(amount) ? ` (${amount.toFixed(2)} with current VAT).` : ".") +
      " Example: 100.00 + 19.00 = 119.00. Recheck totals.payableAmount.";
  }
  return {
    missingOrInvalidFields,
    recommendedAction,
    ...(identity && minimalValidExample ? { minimalValidExample } : {}),
    ...offers(),
    packLabel: "$19 One-Time 25-Invoice Pack",
    wiseUrl: WISE_URL,
    setupUrl: SETUP_URL,
    wiseInvoiceRequest,
  };
}
