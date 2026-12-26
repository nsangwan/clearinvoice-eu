import {
  EN16931Invoice,
  InvoiceProfile,
  TaxCategoryCode,
  ValidationReport,
  recalculateInvoiceTotals,
} from "../engine/model";
import { normalizeCountryCode, normalizeUnitCode } from "../engine/codes";
import { validateInvoice } from "../engine/validator";
import {
  AI_PER_CALL_BUDGET,
  AI_USER_MESSAGE_MAX_BYTES,
  sanitizeInvoiceProfile,
  truncateUtf8Bytes,
  utf8ByteLength,
} from "./budget";
import { WORKERS_AI_MODEL } from "./mapper";

export interface SteerInvoiceOptions {
  ai?: Ai;
  allowAi?: boolean;
  profile?: InvoiceProfile;
}

export interface SteerInvoiceResult {
  invoice: EN16931Invoice;
  validation: ValidationReport;
  appliedActions: string[];
  usedWorkersAi: boolean;
  aiAttempted?: boolean;
  aiCallFailed?: boolean;
  aiTokensUsed: number;
}

/**
 * Deterministic natural-language steering engine for structured EN 16931 invoice mutations.
 * Handles VAT/TVA/MwSt rate & category edits, Chorus Pro SIRET/SIREN, German Leitweg-ID,
 * Seller/Buyer VAT IDs, SEPA IBAN, Seller contact fields, profile switches, and line-level edits.
 */
export function applyDeterministicSteering(
  current: EN16931Invoice,
  instruction: string
): { invoice: EN16931Invoice; appliedActions: string[] } {
  const next: EN16931Invoice = structuredClone(current);
  const actions: string[] = [];
  const text = instruction.trim();

  // 1. Profile switch ("switch to XRechnung", "profile Factur-X", "Peppol BIS")
  if (/\bxrechnung\b/i.test(text) && /\b(switch|use|profile|set|target|compile)\b/i.test(text)) {
    next.profile = "XRECHNUNG";
    actions.push("Switched validation & compilation profile to XRECHNUNG (KoSIT 3.0)");
  } else if (/\bfactur-?x\b/i.test(text) && /\b(switch|use|profile|set|target|compile)\b/i.test(text)) {
    next.profile = "FACTUR-X";
    actions.push("Switched validation & compilation profile to FACTUR-X (1.0.07 EN 16931)");
  } else if (/\bpeppol\b/i.test(text) && /\b(switch|use|profile|set|target|compile)\b/i.test(text)) {
    next.profile = "PEPPOL-BIS-3";
    actions.push("Switched validation & compilation profile to PEPPOL-BIS-3");
  }

  // 2. Reverse charge / Exempt / Intra-community 0% VAT
  if (/\breverse\s+charge\b|\bautoliquidation\b/i.test(text)) {
    for (const line of next.lines) {
      line.taxCategory = "AE";
      line.taxPercent = 0;
    }
    for (const ac of next.allowancesCharges ?? []) {
      ac.taxCategory = "AE";
      ac.taxPercent = 0;
    }
    actions.push("Applied VAT Reverse Charge (BT-151 = 'AE', 0% VAT) across invoice items");
  } else if (/\bintra-?community\b|\bexon[eé]ration\s+intracom/i.test(text)) {
    for (const line of next.lines) {
      line.taxCategory = "K";
      line.taxPercent = 0;
    }
    actions.push("Applied Intra-Community Supply VAT category (BT-151 = 'K', 0% VAT)");
  } else {
    // Standard VAT / TVA / MwSt percentage e.g. "Apply 20% French TVA" or "set VAT to 19%"
    const vatMatch =
      /(?:apply|set|use|change\s+to|with)?\s*(\d{1,2}(?:\.\d+)?)\s*%\s*(?:[a-z]+\s+)?(?:vat|tva|mwst|ust|tax)\b/i.exec(
        text
      ) ?? /(?:vat|tva|mwst|ust|tax)(?:\s+rate)?\s*(?:to|of|=|:)?\s*(\d{1,2}(?:\.\d+)?)\s*%/i.exec(text);
    if (vatMatch) {
      const rate = Number(vatMatch[1]);
      const cat: TaxCategoryCode = rate === 0 ? "Z" : "S";
      for (const line of next.lines) {
        line.taxCategory = cat;
        line.taxPercent = rate;
      }
      for (const ac of next.allowancesCharges ?? []) {
        ac.taxCategory = cat;
        ac.taxPercent = rate;
      }
      if (/\bfrench\b|\bfrance\b|\btva\b/i.test(text) && !next.seller.address.countryCode) {
        next.seller.address.countryCode = "FR";
      }
      actions.push(`Applied ${rate}% ${cat === "S" ? "Standard ('S')" : "Zero ('Z')"} VAT across all lines`);
    }
  }

  // 3. Buyer / Seller SIRET or SIREN (e.g. "add Buyer Chorus Pro SIRET 73282932000074")
  const buyerSiretMatch =
    /\bbuyer\b[^,;.\n]*?\b(?:siret|siren)\s*(?:id|number|:|=)?\s*(\d{9}(?:\d{5})?)\b/i.exec(text) ??
    /\bchorus(?:\s+pro)?\s+(?:siret|siren)\s*(?:id|number|:|=)?\s*(\d{9}(?:\d{5})?)\b/i.exec(text);
  if (buyerSiretMatch) {
    next.buyer.legalRegistrationId = buyerSiretMatch[1];
    next.buyer.legalRegistrationScheme = "0002";
    actions.push(`Set Buyer legalRegistrationId (BT-47) to SIRET/SIREN ${buyerSiretMatch[1]} (scheme 0002)`);
  }

  const sellerSiretMatch =
    /\bseller\b[^,;.\n]*?\b(?:siret|siren)\s*(?:id|number|:|=)?\s*(\d{9}(?:\d{5})?)\b/i.exec(text);
  if (sellerSiretMatch) {
    next.seller.legalRegistrationId = sellerSiretMatch[1];
    next.seller.legalRegistrationScheme = "0002";
    actions.push(`Set Seller legalRegistrationId (BT-30) to SIRET/SIREN ${sellerSiretMatch[1]} (scheme 0002)`);
  }

  // 4. Buyer / Seller VAT ID
  const buyerVatMatch =
    /\bbuyer\s+(?:vat|tva)(?:\s+id|\s+number)?\s*(?:to|:|=)?\s*([A-Z]{2}[A-Z0-9]{4,13})\b/i.exec(text);
  if (buyerVatMatch) {
    next.buyer.vatId = buyerVatMatch[1].toUpperCase();
    actions.push(`Set Buyer VAT identifier (BT-48) to ${next.buyer.vatId}`);
  }

  const sellerVatMatch =
    /\bseller\s+(?:vat|tva)(?:\s+id|\s+number)?\s*(?:to|:|=)?\s*([A-Z]{2}[A-Z0-9]{4,13})\b/i.exec(text);
  if (sellerVatMatch) {
    next.seller.vatId = sellerVatMatch[1].toUpperCase();
    actions.push(`Set Seller VAT identifier (BT-31) to ${next.seller.vatId}`);
  }

  // 5. German Leitweg-ID or Buyer Reference (BT-10)
  const leitwegMatch =
    /\b(?:leitweg(?:-?id)?|buyer\s+reference|bt-?10)\s*(?:to|:|=)?\s*([0-9A-Za-z]+(?:-[0-9A-Za-z]+)+)\b/i.exec(
      text
    );
  if (leitwegMatch) {
    next.buyerReference = leitwegMatch[1].toUpperCase();
    actions.push(`Set Buyer Reference / Leitweg-ID (BT-10) to ${next.buyerReference}`);
  }

  // 6. Purchase Order Reference (BT-13)
  const poMatch = /\b(?:po|purchase\s+order|order\s+ref(?:erence)?)\s*(?:#|to|:|=)?\s*([A-Z0-9][A-Z0-9_-]{2,30})\b/i.exec(
    text
  );
  if (poMatch) {
    next.orderReference = poMatch[1];
    actions.push(`Set Purchase Order reference (BT-13) to ${next.orderReference}`);
  }

  // 7. IBAN (BT-84)
  const ibanMatch =
    /\biban\s*(?:to|:|=)?\s*([A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}(?:\s?[A-Z0-9]{1,4})?)\b/i.exec(text);
  if (ibanMatch) {
    const cleanIban = ibanMatch[1].replace(/\s+/g, "").toUpperCase();
    next.payment.iban = cleanIban;
    if (next.payment.meansCode !== "30" && next.payment.meansCode !== "58") {
      next.payment.meansCode = "58";
    }
    actions.push(`Set Payment IBAN (BT-84) to ${cleanIban} (SEPA Credit Transfer BT-81 = ${next.payment.meansCode})`);
  }

  // 8. Seller Contact phone / email / name (for XRechnung BR-DE-2/5/6/7)
  const emailMatch = /\b(?:seller\s+)?(?:contact\s+)?email\s*(?:to|:|=)?\s*([^\s,;]+@[^\s,;.]+\.[^\s,;.]+)/i.exec(
    text
  );
  if (emailMatch) {
    next.seller.contact = next.seller.contact ?? { name: next.seller.name || "Billing Desk" };
    next.seller.contact.email = emailMatch[1];
    if (!next.seller.contact.name) next.seller.contact.name = next.seller.name || "Billing Desk";
    actions.push(`Set Seller contact email (BT-43) to ${emailMatch[1]}`);
  }

  const phoneMatch = /\b(?:seller\s+)?(?:contact\s+)?(?:phone|tel|telephone)\s*(?:to|:|=)?\s*(\+?[0-9][0-9 ()-]{5,20})/i.exec(
    text
  );
  if (phoneMatch) {
    next.seller.contact = next.seller.contact ?? { name: next.seller.name || "Billing Desk" };
    next.seller.contact.phone = phoneMatch[1].trim();
    if (!next.seller.contact.name) next.seller.contact.name = next.seller.name || "Billing Desk";
    actions.push(`Set Seller contact telephone (BT-42) to ${next.seller.contact.phone}`);
  }

  // 9. Line-specific unit conversions e.g. "convert line 2 units to hours" or "set line 1 unit to days"
  const lineUnitRegex =
    /\b(?:convert|set|change|update)?\s*line\s+(\d+)\s+(?:units?|uom)\s+(?:to|as|=)\s+([A-Za-z0-9 ]+?)(?=$|[,;.]|\band\b)/gi;
  let luMatch: RegExpExecArray | null;
  while ((luMatch = lineUnitRegex.exec(text)) !== null) {
    const lineIdx = Number(luMatch[1]) - 1;
    const targetUnit = normalizeUnitCode(luMatch[2].trim());
    if (next.lines[lineIdx]) {
      next.lines[lineIdx].unitCode = targetUnit;
      actions.push(`Converted line ${lineIdx + 1} unitCode (BT-130) to '${targetUnit}'`);
    }
  }

  // All-lines unit conversion e.g. "convert all units to hours"
  const allUnitMatch = /\b(?:convert|set|change)\s+all\s+(?:line\s+)?units?\s+to\s+([A-Za-z0-9]+)/i.exec(
    text
  );
  if (allUnitMatch) {
    const targetUnit = normalizeUnitCode(allUnitMatch[1]);
    for (const line of next.lines) {
      line.unitCode = targetUnit;
    }
    actions.push(`Converted all line unit codes (BT-130) to '${targetUnit}'`);
  }

  // 10. Line quantity & unit price edits e.g. "set line 1 quantity to 15" / "line 2 price to 180"
  const lineQtyRegex = /\bline\s+(\d+)\s+(?:quantity|qty)\s+(?:to|=)\s*(\d+(?:\.\d+)?)/gi;
  let lqMatch: RegExpExecArray | null;
  while ((lqMatch = lineQtyRegex.exec(text)) !== null) {
    const lineIdx = Number(lqMatch[1]) - 1;
    const qty = Number(lqMatch[2]);
    if (next.lines[lineIdx] && Number.isFinite(qty)) {
      next.lines[lineIdx].quantity = qty;
      actions.push(`Updated line ${lineIdx + 1} quantity (BT-129) to ${qty}`);
    }
  }

  const linePriceRegex = /\bline\s+(\d+)\s+(?:unit\s+)?price\s+(?:to|=)\s*(\d+(?:\.\d+)?)/gi;
  let lpMatch: RegExpExecArray | null;
  while ((lpMatch = linePriceRegex.exec(text)) !== null) {
    const lineIdx = Number(lpMatch[1]) - 1;
    const price = Number(lpMatch[2]);
    if (next.lines[lineIdx] && Number.isFinite(price) && price >= 0) {
      next.lines[lineIdx].unitPrice = price;
      actions.push(`Updated line ${lineIdx + 1} net unitPrice (BT-146) to ${price}`);
    }
  }

  // 11. Currency switch ("change currency to EUR")
  const ccyMatch = /\bcurrency\s+(?:to|=)\s*([A-Z]{3})\b/i.exec(text);
  if (ccyMatch) {
    next.currencyCode = ccyMatch[1].toUpperCase();
    actions.push(`Updated invoice currencyCode (BT-5) to ${next.currencyCode}`);
  }

  // 12. Due date ("set due date to 2026-11-30")
  const dueMatch = /\bdue\s+date\s*(?:to|:|=)?\s*(\d{4}-\d{2}-\d{2})\b/i.exec(text);
  if (dueMatch) {
    next.dueDate = dueMatch[1];
    actions.push(`Updated payment dueDate (BT-9) to ${next.dueDate}`);
  }

  // 13. Country updates ("set buyer country to France", "seller country Germany")
  const buyerCountryMatch = /\bbuyer\s+country\s*(?:to|:|=)?\s*([A-Za-z ]+?)(?=$|[,;.]|\band\b)/i.exec(text);
  if (buyerCountryMatch) {
    next.buyer.address.countryCode = normalizeCountryCode(buyerCountryMatch[1]);
    actions.push(`Updated Buyer countryCode (BT-55) to ${next.buyer.address.countryCode}`);
  }
  const sellerCountryMatch = /\bseller\s+country\s*(?:to|:|=)?\s*([A-Za-z ]+?)(?=$|[,;.]|\band\b)/i.exec(text);
  if (sellerCountryMatch) {
    next.seller.address.countryCode = normalizeCountryCode(sellerCountryMatch[1]);
    actions.push(`Updated Seller countryCode (BT-40) to ${next.seller.address.countryCode}`);
  }

  // 14. Explicit arithmetic repair command ("fix math", "recalculate totals", "fix rounding")
  if (/\b(?:fix|repair|recalculate|recompute)\b.*\b(?:math|totals?|vat|rounding|errors?)\b/i.test(text)) {
    actions.push("Recalculated all line net amounts, BG-23 VAT breakdown buckets, and BG-22 totals");
  }

  const recalculated = recalculateInvoiceTotals(next);
  return { invoice: recalculated, appliedActions: actions };
}

/**
 * Conversational Steering Handler (`/api/v1/steer`):
 * Applies deterministic steering rules immediately, invokes Workers AI Llama-3.3-70B for open-ended
 * semantic mutations when needed, then enforces deterministic penny recalculation & EN 16931 validation.
 */
export async function steerInvoice(
  current: EN16931Invoice,
  instruction: string,
  options: SteerInvoiceOptions = {}
): Promise<SteerInvoiceResult> {
  if (!instruction || !instruction.trim()) {
    throw new Error("Steering instruction cannot be empty.");
  }

  const targetProfile = sanitizeInvoiceProfile(options.profile ?? current.profile, "EN16931");
  let working: EN16931Invoice = { ...structuredClone(current), profile: targetProfile };

  const det = applyDeterministicSteering(working, instruction);
  working = det.invoice;
  const appliedActions = [...det.appliedActions];
  let usedWorkersAi = false;
  let aiAttempted = false;
  let aiCallFailed = false;
  let aiTokensUsed = 0;

  // If deterministic rules didn't match an open-ended request and Workers AI is available, invoke Llama-3.3-70B
  if (appliedActions.length === 0 && options.ai && options.allowAi !== false) {
    aiAttempted = true;
    const sys = [
      "You update an EN16931Invoice JSON object according to the user's plain-English instruction.",
      "Return ONLY the updated full EN16931Invoice JSON object.",
      "Use UN/ECE Rec 20 unit codes (C62, HUR, DAY, MON, KGM, LS) and ISO-2 country codes.",
    ].join(" ");
    const maxOutputTokens = 1024;
    const sysBytes = utf8ByteLength(sys);
    if (sysBytes + maxOutputTokens >= AI_PER_CALL_BUDGET) {
      aiCallFailed = true;
    } else {
    const maxUserBytes = Math.min(
      AI_USER_MESSAGE_MAX_BYTES,
      AI_PER_CALL_BUDGET - sysBytes - maxOutputTokens
    );
    const inst = truncateUtf8Bytes(instruction, 300);
    const header = "CURRENT INVOICE JSON:\n";
    const mid = "\n\nUSER INSTRUCTION:\n";
    const jsonBudget = Math.max(
      0,
      maxUserBytes - utf8ByteLength(header) - utf8ByteLength(mid) - utf8ByteLength(inst)
    );
    const serialized = truncateUtf8Bytes(JSON.stringify(working), jsonBudget);
    const userMsg = truncateUtf8Bytes(`${header}${serialized}${mid}${inst}`, maxUserBytes);
    try {
      const resp = (await options.ai.run(WORKERS_AI_MODEL as any, {
        messages: [
          { role: "system", content: sys },
          { role: "user", content: userMsg },
        ],
        max_tokens: maxOutputTokens,
        temperature: 0,
      })) as any;

      const raw =
        typeof resp?.response === "string"
          ? resp.response
          : JSON.stringify(resp?.response ?? "");
      aiTokensUsed =
        Number(resp?.usage?.total_tokens) ||
        Math.ceil((utf8ByteLength(sys) + utf8ByteLength(userMsg) + utf8ByteLength(raw)) / 4);

      const start = raw.indexOf("{");
      const end = raw.lastIndexOf("}");
      if (start !== -1 && end > start) {
        const parsed = JSON.parse(raw.slice(start, end + 1)) as EN16931Invoice;
        if (parsed && parsed.seller && parsed.buyer && Array.isArray(parsed.lines)) {
          // Normalize units and countries deterministically after AI edit
          parsed.seller.address.countryCode = normalizeCountryCode(parsed.seller.address?.countryCode);
          parsed.buyer.address.countryCode = normalizeCountryCode(parsed.buyer.address?.countryCode);
          parsed.lines = parsed.lines.map((l, i) => ({
            ...l,
            id: l.id || String(i + 1),
            unitCode: normalizeUnitCode(l.unitCode),
          }));
          working = recalculateInvoiceTotals(parsed);
          usedWorkersAi = true;
          appliedActions.push(`Applied conversational edit via Workers AI (${WORKERS_AI_MODEL}) and re-verified penny totals`);
        }
      }
    } catch {
      aiCallFailed = true;
      // Fall back cleanly to recalculated current state
    }
    }
  }

  if (appliedActions.length === 0) {
    working = recalculateInvoiceTotals(working);
    appliedActions.push("Re-ran deterministic EN 16931 arithmetic recalculation");
  }

  const validation = validateInvoice(working, { profile: working.profile ?? targetProfile });
  return {
    invoice: working,
    validation,
    appliedActions,
    usedWorkersAi,
    aiAttempted,
    aiCallFailed,
    aiTokensUsed,
  };
}
