import type { ValidationIssue } from "./engine";
import { validatePolarCheckoutUrl } from "./conversion";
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
  const missingOrInvalidFields = [];
  const seen = new Set<string>();
  for (const { ruleId, btCode, fieldPath } of errors) {
    const key = `${ruleId}:${btCode}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const path = `${root}.${fieldPath}`;
    missingOrInvalidFields.push({ ruleId, btCode, fieldPath: path, message: `Check ${path} (${btCode}).` });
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
  const checkoutUrl = validatePolarCheckoutUrl(env.POLAR_CHECKOUT_URL);
  return {
    missingOrInvalidFields,
    recommendedAction,
    ...(identity && minimalValidExample ? { minimalValidExample } : {}),
    ...(checkoutUrl ? { checkoutUrl } : {}),
    setupUrl: SETUP_URL,
    wiseInvoiceRequest,
  };
}
