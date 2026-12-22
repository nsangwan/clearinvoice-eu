import {
  buyerEndpoint,
  specificationIds,
  EN16931Invoice,
  InvoiceProfile,
  TaxCategoryCode,
  ValidationIssue,
  ValidationReport,
  fmt2,
  round2,
} from "./model";
import {
  ELECTRONIC_ADDRESS_SCHEMES,
  ISO_3166_COUNTRIES,
  ISO_4217_CURRENCIES,
  PAYMENT_MEANS_CODES,
  UNECE_UNIT_CODES,
  isValidVatIdFormat,
  validateIban,
  validateLeitwegId,
} from "./codes";

export interface ValidateOptions {
  profile?: InvoiceProfile;
}

const VALID_TYPE_CODES = new Set(["380", "381", "384", "389"]);
const ISO_DATE_RE = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;
const NON_STANDARD_ZERO_CATS = new Set<TaxCategoryCode>(["Z", "E", "AE", "K", "G", "O"]);
const EXEMPTION_REQUIRED_CATS = new Set<TaxCategoryCode>(["E", "AE", "K", "G", "O"]);

/**
 * Deterministic EN 16931 + XRechnung 3.0 + Factur-X 1.0.07 + Peppol BIS 3.0 Business Rule Verifier.
 * Checks invoice arithmetic and code lists in TypeScript.
 */
export function validateInvoice(
  invoice: EN16931Invoice,
  options?: ValidateOptions
): ValidationReport {
  const profile: InvoiceProfile = options?.profile ?? invoice.profile ?? "EN16931";
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const passedSet = new Set<string>();
  const failedSet = new Set<string>();

  const recordPass = (ruleId: string) => {
    if (!failedSet.has(ruleId)) {
      passedSet.add(ruleId);
    }
  };

  const recordError = (issue: Omit<ValidationIssue, "severity">) => {
    failedSet.add(issue.ruleId);
    passedSet.delete(issue.ruleId);
    errors.push({ ...issue, severity: "ERROR" });
  };

  const recordWarning = (issue: Omit<ValidationIssue, "severity">) => {
    warnings.push({ ...issue, severity: "WARNING" });
  };

  // BR-01: Specification / Profile identifier
  const sourceId = invoice.sourceCustomizationId;
  if (sourceId !== undefined && sourceId !== specificationIds[profile]) {
    recordError({
      ruleId: "BR-01",
      btCode: "BT-24",
      fieldPath: "sourceCustomizationId",
      actualValue: sourceId,
      expectedValue: specificationIds[profile],
      message: `XML specification identifier (BT-24) '${sourceId}' does not match ${profile}.`,
      fixSuggestion: `Select the matching profile or export XML with BT-24 '${specificationIds[profile]}'.`,
    });
  } else if (profile) {
    recordPass("BR-01");
  } else {
    recordError({
      ruleId: "BR-01",
      btCode: "BT-24",
      fieldPath: "profile",
      message: "An Invoice shall have a Specification identifier (BT-24).",
      fixSuggestion: "Set profile to 'EN16931', 'FACTUR-X', 'XRECHNUNG', or 'PEPPOL-BIS-3'.",
    });
  }

  // BR-02: Invoice number (BT-1)
  if (invoice.invoiceNumber && invoice.invoiceNumber.trim().length > 0) {
    recordPass("BR-02");
  } else {
    recordError({
      ruleId: "BR-02",
      remediation: "Map the unique invoice number from your export to invoiceNumber (BT-1).",
      btCode: "BT-1",
      fieldPath: "invoiceNumber",
      message: "An Invoice shall have an Invoice number (BT-1).",
      fixSuggestion: "Provide a unique non-empty invoiceNumber such as 'INV-2026-0001'.",
    });
  }

  // BR-03: Invoice issue date (BT-2)
  if (invoice.issueDate && ISO_DATE_RE.test(invoice.issueDate.trim())) {
    recordPass("BR-03");
  } else {
    recordError({
      ruleId: "BR-03",
      btCode: "BT-2",
      fieldPath: "issueDate",
      actualValue: invoice.issueDate ?? "",
      message: "An Invoice shall have a valid ISO 8601 Invoice issue date YYYY-MM-DD (BT-2).",
      fixSuggestion: "Format issueDate as YYYY-MM-DD (for example '2026-10-15').",
    });
  }

  // BR-04: Invoice type code (BT-3)
  if (invoice.typeCode && VALID_TYPE_CODES.has(invoice.typeCode)) {
    recordPass("BR-04");
  } else {
    recordError({
      ruleId: "BR-04",
      btCode: "BT-3",
      fieldPath: "typeCode",
      actualValue: invoice.typeCode ?? "",
      message: "An Invoice shall have a valid UNTDID 1001 Invoice type code (BT-3: 380, 381, 384, or 389).",
      fixSuggestion: "Set typeCode to '380' for a commercial invoice or '381' for a credit note.",
    });
  }

  const delivery = invoice.actualDeliveryDate;
  if (delivery !== undefined && (!ISO_DATE_RE.test(delivery) || !Number.isFinite(Date.parse(delivery))
    || new Date(delivery).toISOString().slice(0, 10) !== delivery)) {
    recordError({
      ruleId: "BT-72-DATE", btCode: "BT-72", fieldPath: "actualDeliveryDate", actualValue: delivery,
      message: "Actual delivery date must be a valid calendar date.",
      fixSuggestion: "Supply actualDeliveryDate as YYYY-MM-DD.",
    });
  }

  // BR-05: Invoice currency code (BT-5)
  const currency = (invoice.currencyCode ?? "").trim().toUpperCase();
  if (currency.length === 3 && ISO_4217_CURRENCIES.has(currency)) {
    recordPass("BR-05");
  } else {
    recordError({
      ruleId: "BR-05",
      remediation: "Supply the invoice currency in currencyCode (BT-5) as a three-letter ISO 4217 code such as EUR.",
      btCode: "BT-5",
      fieldPath: "currencyCode",
      actualValue: invoice.currencyCode ?? "",
      message: "An Invoice shall have a valid ISO 4217 3-letter currency code (BT-5).",
      fixSuggestion: "Set currencyCode to a 3-letter ISO 4217 code such as 'EUR'.",
    });
  }

  // BR-06: Seller name (BT-27)
  if (invoice.seller?.name && invoice.seller.name.trim().length > 0) {
    recordPass("BR-06");
  } else {
    recordError({
      ruleId: "BR-06",
      remediation: "Map the issuing company’s legal name to seller.name (BT-27) from your billing settings.",
      btCode: "BT-27",
      fieldPath: "seller.name",
      message: "An Invoice shall have a Seller name (BT-27).",
      fixSuggestion: "Provide the Seller legal company name in seller.name.",
    });
  }

  // BR-07: Buyer name (BT-44)
  if (invoice.buyer?.name && invoice.buyer.name.trim().length > 0) {
    recordPass("BR-07");
  } else {
    recordError({
      ruleId: "BR-07",
      btCode: "BT-44",
      fieldPath: "buyer.name",
      message: "An Invoice shall have a Buyer name (BT-44).",
      fixSuggestion: "Provide the Buyer legal name in buyer.name.",
    });
  }

  // BR-08 & BR-09: Seller postal address & country code (BG-5 / BT-40)
  if (invoice.seller?.address) {
    recordPass("BR-08");
    const sellerCC = (invoice.seller.address.countryCode ?? "").trim().toUpperCase();
    if (ISO_3166_COUNTRIES.has(sellerCC)) {
      recordPass("BR-09");
    } else {
      recordError({
        ruleId: "BR-09",
        btCode: "BT-40",
        fieldPath: "seller.address.countryCode",
        actualValue: invoice.seller.address.countryCode ?? "",
        message: "The Seller postal address shall have a valid ISO 3166-1 alpha-2 country code (BT-40).",
        fixSuggestion: "Set seller.address.countryCode to a 2-letter ISO code such as 'FR' or 'DE'.",
      });
    }
  } else {
    recordError({
      ruleId: "BR-08",
      btCode: "BG-5",
      fieldPath: "seller.address",
      message: "An Invoice shall have a Seller postal address (BG-5).",
      fixSuggestion: "Provide seller.address including countryCode, city, postalCode, and line1.",
    });
  }

  // BR-10 & BR-11: Buyer postal address & country code (BG-8 / BT-55)
  if (invoice.buyer?.address) {
    recordPass("BR-10");
    const buyerCC = (invoice.buyer.address.countryCode ?? "").trim().toUpperCase();
    if (ISO_3166_COUNTRIES.has(buyerCC)) {
      recordPass("BR-11");
    } else {
      recordError({
        ruleId: "BR-11",
        btCode: "BT-55",
        fieldPath: "buyer.address.countryCode",
        actualValue: invoice.buyer.address.countryCode ?? "",
        message: "The Buyer postal address shall have a valid ISO 3166-1 alpha-2 country code (BT-55).",
        fixSuggestion: "Set buyer.address.countryCode to a 2-letter ISO code such as 'FR' or 'DE'.",
      });
    }
  } else {
    recordError({
      ruleId: "BR-10",
      btCode: "BG-8",
      fieldPath: "buyer.address",
      message: "An Invoice shall have a Buyer postal address (BG-8).",
      fixSuggestion: "Provide buyer.address including countryCode, city, postalCode, and line1.",
    });
  }

  // BR-12..BR-15: Mandatory document total presence
  const totals = invoice.totals;
  if (totals && Number.isFinite(totals.sumOfLineNetAmounts)) {
    recordPass("BR-12");
  } else {
    recordError({
      ruleId: "BR-12",
      btCode: "BT-106",
      fieldPath: "totals.sumOfLineNetAmounts",
      message: "An Invoice shall have the Sum of Invoice line net amount (BT-106).",
      fixSuggestion: "Compute totals.sumOfLineNetAmounts as the rounded sum of all lineNetAmount values.",
    });
  }

  if (totals && Number.isFinite(totals.taxExclusiveAmount)) {
    recordPass("BR-13");
  } else {
    recordError({
      ruleId: "BR-13",
      btCode: "BT-109",
      fieldPath: "totals.taxExclusiveAmount",
      message: "An Invoice shall have the Invoice total amount without VAT (BT-109).",
      fixSuggestion: "Provide totals.taxExclusiveAmount.",
    });
  }

  if (totals && Number.isFinite(totals.taxInclusiveAmount)) {
    recordPass("BR-14");
  } else {
    recordError({
      ruleId: "BR-14",
      btCode: "BT-112",
      fieldPath: "totals.taxInclusiveAmount",
      message: "An Invoice shall have the Invoice total amount with VAT (BT-112).",
      fixSuggestion: "Provide totals.taxInclusiveAmount = taxExclusiveAmount + taxTotalAmount.",
    });
  }

  if (totals && Number.isFinite(totals.payableAmount)) {
    recordPass("BR-15");
  } else {
    recordError({
      ruleId: "BR-15",
      btCode: "BT-115",
      fieldPath: "totals.payableAmount",
      message: "An Invoice shall have the Amount due for payment (BT-115).",
      fixSuggestion: "Provide totals.payableAmount = taxInclusiveAmount - prepaidAmount + roundingAmount.",
    });
  }

  // BR-16: At least one invoice line (BG-25)
  const lines = Array.isArray(invoice.lines) ? invoice.lines : [];
  if (lines.length >= 1) {
    recordPass("BR-16");
  } else {
    recordError({
      ruleId: "BR-16",
      btCode: "BG-25",
      fieldPath: "lines",
      message: "An Invoice shall have at least one Invoice line (BG-25).",
      fixSuggestion: "Add at least one line item with id, name, quantity, unitCode, unitPrice, lineNetAmount, and taxCategory.",
    });
  }

  // Seller VAT / legal ID rules: BR-CO-09 & BR-CO-26
  const hasSellerId = Boolean(
    invoice.seller?.vatId?.trim() ||
      invoice.seller?.legalRegistrationId?.trim() ||
      invoice.seller?.taxRegistrationId?.trim()
  );
  if (hasSellerId) {
    recordPass("BR-CO-26");
  } else {
    recordError({
      ruleId: "BR-CO-26",
      btCode: "BT-31",
      fieldPath: "seller.vatId",
      message:
        "In order for the buyer to automatically identify a supplier, the Seller VAT identifier (BT-31), Seller legal registration identifier (BT-30), or Seller tax registration identifier (BT-32) shall be present.",
      fixSuggestion: "Provide seller.vatId (for example 'FR40303265045' or 'DE123456789') or seller.legalRegistrationId.",
    });
  }

  let vatFormatOk = true;
  if (invoice.seller?.vatId?.trim()) {
    if (!isValidVatIdFormat(invoice.seller.vatId)) {
      vatFormatOk = false;
      recordError({
        ruleId: "BR-CO-09",
        btCode: "BT-31",
        fieldPath: "seller.vatId",
        actualValue: invoice.seller.vatId,
        message: "Seller VAT identifier (BT-31) shall be prefixed with an ISO 3166-1 alpha-2 country code (or EL/XI) followed by 2–13 alphanumeric characters.",
        fixSuggestion: "Prefix seller.vatId with its 2-letter EU country code (for example 'DE123456789' or 'FR40303265045').",
      });
    }
  }
  if (invoice.buyer?.vatId?.trim()) {
    if (!isValidVatIdFormat(invoice.buyer.vatId)) {
      vatFormatOk = false;
      recordError({
        ruleId: "BR-CO-09",
        btCode: "BT-48",
        fieldPath: "buyer.vatId",
        actualValue: invoice.buyer.vatId,
        message: "Buyer VAT identifier (BT-48) shall be prefixed with an ISO 3166-1 alpha-2 country code (or EL/XI) followed by 2–13 alphanumeric characters.",
        fixSuggestion: "Prefix buyer.vatId with its 2-letter EU country code (for example 'FR19732829320').",
      });
    }
  }
  if (vatFormatOk) {
    recordPass("BR-CO-09");
  }

  // Line-level validations (BR-21..BR-27)
  const seenLineIds = new Set<string>();
  let allLineIdsOk = lines.length > 0;
  let allQuantitiesOk = lines.length > 0;
  let allUnitsOk = lines.length > 0;
  let allLineNetsOk = lines.length > 0;
  let allNamesOk = lines.length > 0;
  let allPricesOk = lines.length > 0;

  lines.forEach((line, idx) => {
    const pathPrefix = `lines[${idx}]`;
    const lineId = (line.id ?? "").trim();
    if (!lineId || seenLineIds.has(lineId)) {
      allLineIdsOk = false;
      recordError({
        ruleId: "BR-21",
        btCode: "BT-126",
        fieldPath: `${pathPrefix}.id`,
        actualValue: line.id ?? "",
        message: `Each Invoice line shall have a unique non-empty identifier (BT-126); line index ${idx} is missing or duplicated.`,
        fixSuggestion: `Set ${pathPrefix}.id to '${idx + 1}'.`,
      });
    } else {
      seenLineIds.add(lineId);
    }

    if (!Number.isFinite(line.quantity)) {
      allQuantitiesOk = false;
      recordError({
        ruleId: "BR-22",
        btCode: "BT-129",
        fieldPath: `${pathPrefix}.quantity`,
        message: `Invoice line '${lineId || idx + 1}' shall have a numeric Invoiced quantity (BT-129).`,
        fixSuggestion: `Set ${pathPrefix}.quantity to a valid number (for example 1).`,
      });
    }

    const unit = (line.unitCode ?? "").trim().toUpperCase();
    if (!unit || !UNECE_UNIT_CODES[unit]) {
      allUnitsOk = false;
      recordError({
        ruleId: "BR-23",
        btCode: "BT-130",
        fieldPath: `${pathPrefix}.unitCode`,
        actualValue: line.unitCode ?? "",
        message: `Invoice line '${lineId || idx + 1}' unitCode '${line.unitCode ?? ""}' is not a recognized UN/ECE Recommendation 20/21 code (BT-130).`,
        fixSuggestion: "Use a standard UN/ECE Rec 20 code such as 'C62' (piece), 'HUR' (hour), 'DAY' (day), 'MON' (month), or 'KGM' (kg).",
      });
    }

    if (!line.name || line.name.trim().length === 0) {
      allNamesOk = false;
      recordError({
        ruleId: "BR-25",
        btCode: "BT-153",
        fieldPath: `${pathPrefix}.name`,
        message: `Invoice line '${lineId || idx + 1}' shall have an Item name (BT-153).`,
        fixSuggestion: `Provide a descriptive item name in ${pathPrefix}.name.`,
      });
    }

    if (!Number.isFinite(line.unitPrice) || line.unitPrice < 0) {
      allPricesOk = false;
      recordError({
        ruleId: "BR-27",
        btCode: "BT-146",
        fieldPath: `${pathPrefix}.unitPrice`,
        actualValue: line.unitPrice,
        message: `The Item net price (BT-146) on line '${lineId || idx + 1}' shall NOT be negative.`,
        fixSuggestion: `Set ${pathPrefix}.unitPrice >= 0; for discounts or credits, use allowanceAmount or negative quantity / credit note (381).`,
      });
    }

    const expectedLineNet = round2(
      (Number(line.quantity) || 0) * (Number(line.unitPrice) || 0) -
        round2(Number(line.allowanceAmount) || 0) +
        round2(Number(line.chargeAmount) || 0)
    );
    const actualLineNet = round2(Number(line.lineNetAmount));
    if (!Number.isFinite(line.lineNetAmount) || Math.abs(actualLineNet - expectedLineNet) > 0.0001) {
      allLineNetsOk = false;
      recordError({
        ruleId: "BR-24",
        btCode: "BT-131",
        fieldPath: `${pathPrefix}.lineNetAmount`,
        expectedValue: expectedLineNet,
        actualValue: line.lineNetAmount,
        message: `Line '${lineId || idx + 1}' net amount (BT-131) is ${fmt2(Number(line.lineNetAmount) || 0)}, but quantity (${line.quantity}) × unitPrice (${line.unitPrice}) − allowance + charge equals ${fmt2(expectedLineNet)}.`,
        fixSuggestion: `Update ${pathPrefix}.lineNetAmount to ${fmt2(expectedLineNet)}.`,
      });
    }
  });

  if (allLineIdsOk) recordPass("BR-21");
  if (allQuantitiesOk) recordPass("BR-22");
  if (allUnitsOk) recordPass("BR-23");
  if (allLineNetsOk) recordPass("BR-24");
  if (allNamesOk) recordPass("BR-25");
  if (allPricesOk) recordPass("BR-27");

  // Document totals (BR-CO-10 .. BR-CO-17)
  if (totals) {
    const expectedSumLines = round2(
      lines.reduce((acc, l) => acc + round2(Number(l.lineNetAmount) || 0), 0)
    );
    if (Math.abs(round2(totals.sumOfLineNetAmounts) - expectedSumLines) <= 0.0001) {
      recordPass("BR-CO-10");
    } else {
      recordError({
        ruleId: "BR-CO-10",
        btCode: "BT-106",
        fieldPath: "totals.sumOfLineNetAmounts",
        expectedValue: expectedSumLines,
        actualValue: totals.sumOfLineNetAmounts,
        message: `Sum of Invoice line net amount (BT-106) is ${fmt2(totals.sumOfLineNetAmounts)}, but the sum of lineNetAmount across ${lines.length} line(s) is ${fmt2(expectedSumLines)}.`,
        fixSuggestion: `Set totals.sumOfLineNetAmounts to ${fmt2(expectedSumLines)}.`,
      });
    }

    const docAC = invoice.allowancesCharges ?? [];
    const expectedAllowances = round2(
      docAC.filter((a) => !a.isCharge).reduce((acc, a) => acc + round2(a.amount), 0)
    );
    const actualAllowances = round2(Number(totals.allowancesTotal) || 0);
    if (Math.abs(actualAllowances - expectedAllowances) <= 0.0001) {
      recordPass("BR-CO-11");
    } else {
      recordError({
        ruleId: "BR-CO-11",
        btCode: "BT-107",
        fieldPath: "totals.allowancesTotal",
        expectedValue: expectedAllowances,
        actualValue: actualAllowances,
        message: `Document allowancesTotal (BT-107) is ${fmt2(actualAllowances)}, expected ${fmt2(expectedAllowances)}.`,
        fixSuggestion: `Set totals.allowancesTotal to ${fmt2(expectedAllowances)}.`,
      });
    }

    const expectedCharges = round2(
      docAC.filter((a) => a.isCharge).reduce((acc, a) => acc + round2(a.amount), 0)
    );
    const actualCharges = round2(Number(totals.chargesTotal) || 0);
    if (Math.abs(actualCharges - expectedCharges) <= 0.0001) {
      recordPass("BR-CO-12");
    } else {
      recordError({
        ruleId: "BR-CO-12",
        btCode: "BT-108",
        fieldPath: "totals.chargesTotal",
        expectedValue: expectedCharges,
        actualValue: actualCharges,
        message: `Document chargesTotal (BT-108) is ${fmt2(actualCharges)}, expected ${fmt2(expectedCharges)}.`,
        fixSuggestion: `Set totals.chargesTotal to ${fmt2(expectedCharges)}.`,
      });
    }

    const expectedTaxExclusive = round2(
      round2(totals.sumOfLineNetAmounts) - actualAllowances + actualCharges
    );
    if (Math.abs(round2(totals.taxExclusiveAmount) - expectedTaxExclusive) <= 0.0001) {
      recordPass("BR-CO-13");
    } else {
      recordError({
        ruleId: "BR-CO-13",
        btCode: "BT-109",
        fieldPath: "totals.taxExclusiveAmount",
        expectedValue: expectedTaxExclusive,
        actualValue: totals.taxExclusiveAmount,
        message: `Invoice total amount without VAT (BT-109) is ${fmt2(totals.taxExclusiveAmount)}, expected BT-106 (${fmt2(totals.sumOfLineNetAmounts)}) − BT-107 (${fmt2(actualAllowances)}) + BT-108 (${fmt2(actualCharges)}) = ${fmt2(expectedTaxExclusive)}.`,
        fixSuggestion: `Set totals.taxExclusiveAmount to ${fmt2(expectedTaxExclusive)}.`,
      });
    }

    const breakdowns = Array.isArray(invoice.taxBreakdown) ? invoice.taxBreakdown : [];
    const expectedTaxTotal = round2(
      breakdowns.reduce((acc, tb) => acc + round2(Number(tb.taxAmount) || 0), 0)
    );
    const actualTaxTotal = round2(Number(totals.taxTotalAmount) || 0);
    if (Math.abs(actualTaxTotal - expectedTaxTotal) <= 0.0001) {
      recordPass("BR-CO-14");
    } else {
      recordError({
        ruleId: "BR-CO-14",
        btCode: "BT-110",
        fieldPath: "totals.taxTotalAmount",
        expectedValue: expectedTaxTotal,
        actualValue: totals.taxTotalAmount,
        message: `Invoice total VAT amount (BT-110) is ${fmt2(actualTaxTotal)}, but the sum of VAT category tax amounts (BT-117) is ${fmt2(expectedTaxTotal)}.`,
        fixSuggestion: `Set totals.taxTotalAmount to ${fmt2(expectedTaxTotal)}.`,
      });
    }

    const expectedTaxInclusive = round2(round2(totals.taxExclusiveAmount) + actualTaxTotal);
    if (Math.abs(round2(totals.taxInclusiveAmount) - expectedTaxInclusive) <= 0.0001) {
      recordPass("BR-CO-15");
    } else {
      recordError({
        ruleId: "BR-CO-15",
        btCode: "BT-112",
        fieldPath: "totals.taxInclusiveAmount",
        expectedValue: expectedTaxInclusive,
        actualValue: totals.taxInclusiveAmount,
        message: `Invoice total amount with VAT (BT-112) is ${fmt2(totals.taxInclusiveAmount)}, expected taxExclusiveAmount (${fmt2(totals.taxExclusiveAmount)}) + taxTotalAmount (${fmt2(actualTaxTotal)}) = ${fmt2(expectedTaxInclusive)}.`,
        fixSuggestion: `Set totals.taxInclusiveAmount to ${fmt2(expectedTaxInclusive)}.`,
      });
    }

    const prepaid = round2(Number(totals.prepaidAmount) || 0);
    const rounding = round2(Number(totals.roundingAmount) || 0);
    const expectedPayable = round2(round2(totals.taxInclusiveAmount) - prepaid + rounding);
    if (Math.abs(round2(totals.payableAmount) - expectedPayable) <= 0.0001) {
      recordPass("BR-CO-16");
    } else {
      recordError({
        ruleId: "BR-CO-16",
        btCode: "BT-115",
        fieldPath: "totals.payableAmount",
        expectedValue: expectedPayable,
        actualValue: totals.payableAmount,
        message: `Amount due for payment (BT-115) is ${fmt2(totals.payableAmount)}, expected taxInclusiveAmount (${fmt2(totals.taxInclusiveAmount)}) − prepaidAmount (${fmt2(prepaid)}) + roundingAmount (${fmt2(rounding)}) = ${fmt2(expectedPayable)}.`,
        fixSuggestion: `Set totals.payableAmount to ${fmt2(expectedPayable)}.`,
      });
    }

    // BR-CO-17: Each BG-23 VAT category tax amount == round2(taxableAmount * taxPercent / 100)
    let allVatMathOk = breakdowns.length > 0;
    if (breakdowns.length === 0) {
      recordError({
        ruleId: "BR-CO-17",
        btCode: "BG-23",
        fieldPath: "taxBreakdown",
        message: "An Invoice shall contain at least one VAT breakdown group (BG-23).",
        fixSuggestion: "Add a taxBreakdown entry matching your line VAT category and rate.",
      });
    } else {
      breakdowns.forEach((tb, idx) => {
        const expectedVat = round2((round2(tb.taxableAmount) * (Number(tb.taxPercent) || 0)) / 100);
        const actualVat = round2(tb.taxAmount);
        if (Math.abs(actualVat - expectedVat) > 0.0001) {
          allVatMathOk = false;
          recordError({
            ruleId: "BR-CO-17",
            btCode: "BT-117",
            fieldPath: `taxBreakdown[${idx}].taxAmount`,
            expectedValue: expectedVat,
            actualValue: tb.taxAmount,
            message: `VAT category tax amount (BT-117) for category '${tb.taxCategory}' @ ${tb.taxPercent}% is ${fmt2(tb.taxAmount)}, expected roundHalfUp(${fmt2(tb.taxableAmount)} × ${tb.taxPercent}%) = ${fmt2(expectedVat)}.`,
            fixSuggestion: `Set taxBreakdown[${idx}].taxAmount to ${fmt2(expectedVat)}.`,
          });
        }
      });
    }
    if (allVatMathOk) recordPass("BR-CO-17");

    // BR-CO-25: Positive payable amount requires dueDate (BT-9) or paymentTerms (BT-20)
    if (round2(totals.payableAmount) > 0) {
      const hasDueDate = Boolean(invoice.dueDate && ISO_DATE_RE.test(invoice.dueDate.trim()));
      const hasTerms = Boolean(invoice.payment?.paymentTerms && invoice.payment.paymentTerms.trim().length > 0);
      if (hasDueDate || hasTerms) {
        recordPass("BR-CO-25");
      } else {
        recordError({
          ruleId: "BR-CO-25",
          btCode: "BT-9",
          fieldPath: "dueDate",
          message: "In case the Amount due for payment (BT-115) is positive, either the Payment due date (BT-9) or the Payment terms (BT-20) shall be present.",
          fixSuggestion: "Set dueDate (YYYY-MM-DD) or payment.paymentTerms (for example 'Net 30 days').",
        });
      }
    } else {
      recordPass("BR-CO-25");
    }
  }

  // Standard-rated VAT invariants (BR-S-01 .. BR-S-09) & Zero/Exempt rules
  const breakdowns = Array.isArray(invoice.taxBreakdown) ? invoice.taxBreakdown : [];
  const docAC = invoice.allowancesCharges ?? [];
  docAC.forEach((ac, idx) => {
    if (ac.taxCategory === "S" && !(Number(ac.taxPercent) > 0)) {
      recordError({
        ruleId: ac.isCharge ? "BR-S-07" : "BR-S-06",
        btCode: ac.isCharge ? "BT-103" : "BT-96",
        fieldPath: `allowancesCharges[${idx}].taxPercent`,
        message: "A standard-rated charge or allowance requires a positive VAT rate.",
        fixSuggestion: "Provide the VAT rate for this adjustment.",
      });
    }
  });
  const standardRateBuckets = new Map<string, number>();

  let standardLineRatesValid = true;
  lines.forEach((line, idx) => {
    if (line.taxCategory === "S") {
      if (!(Number(line.taxPercent) > 0)) {
        standardLineRatesValid = false;
        recordError({
          ruleId: "BR-S-05",
          btCode: "BT-152",
          fieldPath: `lines[${idx}].taxPercent`,
          actualValue: line.taxPercent,
          message: `Invoice line '${line.id || idx + 1}' with Standard VAT category ('S') shall have a VAT rate greater than 0% (BT-152).`,
          fixSuggestion: `Set lines[${idx}].taxPercent > 0 (e.g. 20 for France, 19 for Germany) or switch taxCategory to 'Z'/'E'/'AE'.`,
        });
      }
      const key = (Number(line.taxPercent) || 0).toFixed(2);
      standardRateBuckets.set(
        key,
        round2((standardRateBuckets.get(key) ?? 0) + round2(Number(line.lineNetAmount) || 0))
      );
    } else if (NON_STANDARD_ZERO_CATS.has(line.taxCategory) && Number(line.taxPercent) !== 0) {
      recordError({
        ruleId: "BR-Z-05",
        btCode: "BT-152",
        fieldPath: `lines[${idx}].taxPercent`,
        expectedValue: 0,
        actualValue: line.taxPercent,
        message: `Invoice line '${line.id || idx + 1}' with non-standard VAT category '${line.taxCategory}' must have a 0% VAT rate.`,
        fixSuggestion: `Set lines[${idx}].taxPercent to 0.`,
      });
    }
  });
  if (standardLineRatesValid) recordPass("BR-S-05");

  for (const ac of docAC) {
    if (ac.taxCategory === "S") {
      const key = (Number(ac.taxPercent) || 0).toFixed(2);
      const delta = ac.isCharge ? round2(ac.amount) : -round2(ac.amount);
      standardRateBuckets.set(key, round2((standardRateBuckets.get(key) ?? 0) + delta));
    }
  }

  const sBreakdowns = breakdowns.filter((tb) => tb.taxCategory === "S");
  if (standardRateBuckets.size > 0) {
    if (sBreakdowns.length > 0) {
      recordPass("BR-S-01");
    } else {
      recordError({
        ruleId: "BR-S-01",
        btCode: "BG-23",
        fieldPath: "taxBreakdown",
        message: "An Invoice that contains an Invoice line or allowance/charge with VAT category 'S' shall contain at least one 'S' VAT breakdown (BG-23).",
        fixSuggestion: "Include a taxBreakdown entry with taxCategory 'S' matching the standard VAT rate.",
      });
    }

    // BR-S-02: Seller VAT ID or tax registration ID required when 'S' is present
    if (invoice.seller?.vatId?.trim() || invoice.seller?.taxRegistrationId?.trim()) {
      recordPass("BR-S-02");
    } else {
      recordError({
        ruleId: "BR-S-02",
        btCode: "BT-31",
        fieldPath: "seller.vatId",
        message: "An Invoice that contains a Standard-rated ('S') item shall contain the Seller VAT identifier (BT-31) or Seller tax registration identifier (BT-32).",
        fixSuggestion: "Provide seller.vatId (for example 'FR40303265045' or 'DE123456789').",
      });
    }

    let s08Ok = true;
    for (const [rateKey, expectedBasis] of standardRateBuckets.entries()) {
      const matching = sBreakdowns.filter(
        (tb) => (Number(tb.taxPercent) || 0).toFixed(2) === rateKey
      );
      if (matching.length !== 1) {
        s08Ok = false;
        recordError({
          ruleId: "BR-S-08",
          btCode: "BT-116",
          fieldPath: "taxBreakdown",
          expectedValue: expectedBasis,
          message: `Expected exactly one 'S' VAT breakdown (BG-23) for rate ${rateKey}%, found ${matching.length}.`,
          fixSuggestion: `Provide a single 'S' taxBreakdown for ${rateKey}% with taxableAmount ${fmt2(expectedBasis)}.`,
        });
      } else if (Math.abs(round2(matching[0].taxableAmount) - expectedBasis) > 0.0001) {
        s08Ok = false;
        recordError({
          ruleId: "BR-S-08",
          btCode: "BT-116",
          fieldPath: "taxBreakdown",
          expectedValue: expectedBasis,
          actualValue: matching[0].taxableAmount,
          message: `VAT category taxable amount (BT-116) for Standard rate ${rateKey}% is ${fmt2(matching[0].taxableAmount)}, but the sum of 'S' lines/adjustments at ${rateKey}% is ${fmt2(expectedBasis)}.`,
          fixSuggestion: `Set taxableAmount for 'S' @ ${rateKey}% to ${fmt2(expectedBasis)}.`,
        });
      }
    }
    if (s08Ok) recordPass("BR-S-08");

    let s09Ok = true;
    sBreakdowns.forEach((tb, idx) => {
      const expectedTax = round2((round2(tb.taxableAmount) * (Number(tb.taxPercent) || 0)) / 100);
      if (!(Number(tb.taxPercent) > 0) || Math.abs(round2(tb.taxAmount) - expectedTax) > 0.0001) {
        s09Ok = false;
        recordError({
          ruleId: "BR-S-09",
          btCode: "BT-117",
          fieldPath: `taxBreakdown[${idx}].taxAmount`,
          expectedValue: expectedTax,
          actualValue: tb.taxAmount,
          message: `Standard VAT breakdown ('S') requires rate > 0% and BT-117 == roundHalfUp(BT-116 × BT-119 / 100) (${fmt2(expectedTax)}).`,
          fixSuggestion: `Set taxAmount to ${fmt2(expectedTax)} and ensure taxPercent > 0.`,
        });
      }
      if (tb.exemptionReason && tb.exemptionReason.trim().length > 0) {
        recordError({
          ruleId: "BR-S-10",
          btCode: "BT-120",
          fieldPath: `taxBreakdown[${idx}].exemptionReason`,
          message: "A VAT breakdown (BG-23) with VAT category code 'S' (Standard rate) shall NOT have a VAT exemption reason (BT-120).",
          fixSuggestion: "Remove exemptionReason from Standard-rated ('S') VAT breakdown entries.",
        });
      }
    });
    if (s09Ok) recordPass("BR-S-09");
  } else {
    recordPass("BR-S-01");
    recordPass("BR-S-08");
    recordPass("BR-S-09");
  }

  // Exemption reasons for E / AE / K / G / O
  breakdowns.forEach((tb, idx) => {
    if (EXEMPTION_REQUIRED_CATS.has(tb.taxCategory)) {
      if (!tb.exemptionReason?.trim() && !tb.exemptionReasonCode?.trim()) {
        recordError({
          ruleId: `BR-${tb.taxCategory}-10`,
          btCode: "BT-120",
          fieldPath: `taxBreakdown[${idx}].exemptionReason`,
          message: `VAT breakdown with category '${tb.taxCategory}' must include a VAT exemption reason text (BT-120) or code (BT-121).`,
          fixSuggestion: `Add exemptionReason explaining the statutory exemption or reverse charge basis for '${tb.taxCategory}'.`,
        });
      }
    }
  });

  // Payment Means & ISO 13616 Mod-97 IBAN verification (BR-61 / BR-65 / IBAN-MOD97)
  const meansCode = (invoice.payment?.meansCode ?? "").trim();
  // BT-20 (terms) is independent of BG-16. XRechnung requires BG-16 even
  // when no payment instructions were supplied. An explicit empty BT-81 fails.
  const termsOnly = invoice.payment && typeof invoice.payment === "object" &&
    !Array.isArray(invoice.payment) && Object.keys(invoice.payment).every(key => key === "paymentTerms");
  if (meansCode && Object.hasOwn(PAYMENT_MEANS_CODES, meansCode)) {
    recordPass("BR-49");
  } else if (profile === "XRECHNUNG" || !termsOnly) {
    recordError({
      ruleId: "BR-49",
      btCode: "BT-81",
      fieldPath: "payment.meansCode",
      actualValue: meansCode,
      message: "Payment instructions (BG-16) shall specify a valid UNTDID 4461 Payment means type code (BT-81, e.g. '58' SEPA credit transfer or '30' Credit transfer).",
      fixSuggestion: "Set payment.meansCode to '58' (SEPA credit transfer) or '30' (Credit transfer).",
    });
  }

  const requiresIban = meansCode === "30" || meansCode === "58";
  const rawIban = invoice.payment?.iban?.trim() ?? "";
  if (requiresIban && !rawIban) {
    recordError({
      ruleId: "BR-61",
      btCode: "BT-84",
      fieldPath: "payment.iban",
      message: `When Payment means type code (BT-81) is '${meansCode}' (credit transfer), a Payment account identifier / IBAN (BT-84) shall be present.`,
      fixSuggestion: "Provide a valid ISO 13616 IBAN in payment.iban (or switch payment.meansCode to '48' for card payments).",
    });
  } else if (rawIban) {
    recordPass("BR-61");
    const ibanCheck = validateIban(rawIban);
    if (ibanCheck.valid) {
      recordPass("BR-IBAN-MOD97");
    } else {
      const suggestedIban =
        ibanCheck.expectedCheckDigits && ibanCheck.countryCode && ibanCheck.normalized.length >= 5
          ? `${ibanCheck.countryCode}${ibanCheck.expectedCheckDigits}${ibanCheck.normalized.slice(4)}`
          : undefined;
      recordError({
        ruleId: "BR-IBAN-MOD97",
        btCode: "BT-84",
        fieldPath: "payment.iban",
        actualValue: rawIban,
        ...(suggestedIban ? { expectedValue: suggestedIban } : {}),
        message: `Payment IBAN (BT-84) failed ISO 13616 validation: ${ibanCheck.reason}`,
        fixSuggestion: suggestedIban
          ? `Verify the account number with the beneficiary bank; for this BBAN, Mod-97 check digits yield '${suggestedIban}'.`
          : "Provide a valid ISO 13616 IBAN with matching country length and Mod-97 check digits.",
      });
    }
  } else {
    recordPass("BR-61");
  }

  // German XRechnung 3.0 Rules (BR-DE-*)
  if (profile === "XRECHNUNG") {
    // BR-DE-2, BR-DE-5, BR-DE-6, BR-DE-7: Seller Contact (BG-6)
    const contact = invoice.seller?.contact;
    if (!contact) {
      recordError({
        ruleId: "BR-DE-2",
        btCode: "BG-6",
        fieldPath: "seller.contact",
        message: "XRechnung 3.0 requires Seller contact group (BG-6) with contact name, phone, and email.",
        fixSuggestion: "Populate seller.contact = { name, phone, email }.",
      });
    } else {
      recordPass("BR-DE-2");
      if (contact.name?.trim()) {
        recordPass("BR-DE-5");
      } else {
        recordError({
          ruleId: "BR-DE-5",
          btCode: "BT-41",
          fieldPath: "seller.contact.name",
          message: "XRechnung BR-DE-5 requires Seller contact point name (BT-41).",
          fixSuggestion: "Set seller.contact.name (for example 'Accounts Receivable').",
        });
      }

      if (contact.phone && /[0-9]{3,}/.test(contact.phone)) {
        recordPass("BR-DE-6");
      } else {
        recordError({
          ruleId: "BR-DE-6",
          btCode: "BT-42",
          fieldPath: "seller.contact.phone",
          actualValue: contact.phone ?? "",
          message: "XRechnung BR-DE-6 requires Seller contact telephone number (BT-42) containing at least three digits.",
          fixSuggestion: "Set seller.contact.phone (for example '+49 30 1234567').",
        });
      }

      if (contact.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact.email.trim())) {
        recordPass("BR-DE-7");
      } else {
        recordError({
          ruleId: "BR-DE-7",
          btCode: "BT-43",
          fieldPath: "seller.contact.email",
          actualValue: contact.email ?? "",
          message: "XRechnung BR-DE-7 requires a valid Seller contact email address (BT-43).",
          fixSuggestion: "Set seller.contact.email (for example 'rechnung@firma.de').",
        });
      }
    }

    // BR-DE-3, BR-DE-4, BR-DE-8, BR-DE-9: City & Postal Code mandatory in XRechnung
    if (invoice.seller?.address?.city?.trim()) recordPass("BR-DE-3");
    else {
      recordError({
        ruleId: "BR-DE-3",
        btCode: "BT-37",
        fieldPath: "seller.address.city",
        message: "XRechnung BR-DE-3 requires Seller city (BT-37).",
        fixSuggestion: "Provide seller.address.city.",
      });
    }

    if (invoice.seller?.address?.postalCode?.trim()) recordPass("BR-DE-4");
    else {
      recordError({
        ruleId: "BR-DE-4",
        btCode: "BT-38",
        fieldPath: "seller.address.postalCode",
        message: "XRechnung BR-DE-4 requires Seller post code (BT-38).",
        fixSuggestion: "Provide seller.address.postalCode.",
      });
    }

    if (invoice.buyer?.address?.city?.trim()) recordPass("BR-DE-8");
    else {
      recordError({
        ruleId: "BR-DE-8",
        btCode: "BT-52",
        fieldPath: "buyer.address.city",
        message: "XRechnung BR-DE-8 requires Buyer city (BT-52).",
        fixSuggestion: "Provide buyer.address.city.",
      });
    }

    if (invoice.buyer?.address?.postalCode?.trim()) recordPass("BR-DE-9");
    else {
      recordError({
        ruleId: "BR-DE-9",
        btCode: "BT-53",
        fieldPath: "buyer.address.postalCode",
        message: "XRechnung BR-DE-9 requires Buyer post code (BT-53).",
        fixSuggestion: "Provide buyer.address.postalCode.",
      });
    }

    // BR-DE-15 & Leitweg-ID verification (BT-10)
    const buyerRef = invoice.buyerReference?.trim() ?? "";
    if (!buyerRef) {
      recordError({
        ruleId: "BR-DE-15",
        btCode: "BT-10",
        fieldPath: "buyerReference",
        message: "XRechnung BR-DE-15 requires Buyer reference / Leitweg-ID (BT-10).",
        fixSuggestion: "Supply the buyer’s internal reference or public-sector Leitweg-ID.",
      });
    } else {
      recordPass("BR-DE-15");
      if (/^\d{2,12}-/.test(buyerRef)) {
        const leitweg = validateLeitwegId(buyerRef);
        if (leitweg.valid) {
          recordPass("BR-DE-17");
        } else {
          recordError({
            ruleId: "BR-DE-17",
            btCode: "BT-10",
            fieldPath: "buyerReference",
            actualValue: buyerRef,
            ...(leitweg.expectedCheckDigits ? { expectedValue: `${buyerRef.slice(0, -2)}${leitweg.expectedCheckDigits}` } : {}),
            message: `XRechnung Leitweg-ID check failed (BR-DE-17): ${leitweg.reason}`,
            fixSuggestion: leitweg.expectedCheckDigits
              ? `Correct the 2-digit Mod-97 check number on buyerReference to '${leitweg.expectedCheckDigits}'.`
              : "Format buyerReference as a valid KoSIT Leitweg-ID: <2-12 digits>[-<1-30 alphanum>]-<2 Mod-97 check digits>.",
          });
        }
      }
    }
  }

  // Peppol BIS Billing 3.0 profile checks
  if (profile === "PEPPOL-BIS-3") {
    if (invoice.buyerReference?.trim() || invoice.orderReference?.trim()) {
      recordPass("PEPPOL-EN16931-R003");
    } else {
      recordError({
        ruleId: "PEPPOL-EN16931-R003",
        btCode: "BT-10",
        fieldPath: "buyerReference",
        message: "Peppol BIS Billing 3.0 requires either a Buyer reference (BT-10) or Purchase order reference (BT-13).",
        fixSuggestion: "Provide buyerReference (cost center / routing ID) or orderReference (PO number).",
      });
    }

    if (invoice.seller?.endpointId?.trim()) {
      recordPass("PEPPOL-EN16931-R020");
    } else {
      recordWarning({
        ruleId: "PEPPOL-EN16931-R020",
        btCode: "BT-34",
        fieldPath: "seller.endpointId",
        message: "Peppol BIS Billing 3.0 recommends Seller electronic address (BT-34) for Peppol SMP routing.",
        fixSuggestion: "Set seller.endpointId (email or Peppol participant ID) and seller.endpointScheme (e.g. 'EM' or '0009').",
      });
    }
  }

  if (profile === "PEPPOL-BIS-3" || profile === "XRECHNUNG") {
    const endpoint = buyerEndpoint(invoice.buyer);
    if (endpoint.id?.trim() && ELECTRONIC_ADDRESS_SCHEMES.has(endpoint.scheme?.trim() ?? "")) {
      recordPass("PEPPOL-EN16931-R010");
    } else {
      recordError({
        ruleId: "PEPPOL-EN16931-R010",
        btCode: "BT-49",
        fieldPath: endpoint.id?.trim() ? "buyer.endpointScheme" : "buyer.endpointId",
        message: `${profile} requires a buyer electronic address (BT-49) with a valid EAS scheme.`,
        fixSuggestion: "Provide buyer.endpointId and buyer.endpointScheme (e.g. EM for email).",
      });
    }
  }

  // French Factur-X SIREN / SIRET advisory & check
  if (profile === "FACTUR-X" && invoice.seller?.address?.countryCode?.toUpperCase() === "FR") {
    const reg = invoice.seller.legalRegistrationId?.replace(/\s+/g, "") ?? "";
    if (!reg) {
      recordWarning({
        ruleId: "BR-FR-01",
        btCode: "BT-30",
        fieldPath: "seller.legalRegistrationId",
        message: "French Factur-X Mandate (DGFiP / Chorus Pro) expects Seller SIREN (9 digits) or SIRET (14 digits) in BT-30.",
        fixSuggestion: "Add seller.legalRegistrationId with the 9-digit SIREN or 14-digit SIRET and legalRegistrationScheme '0002'.",
      });
    } else if (!/^(?:\d{9}|\d{14})$/.test(reg)) {
      recordError({
        ruleId: "BR-FR-01",
        btCode: "BT-30",
        fieldPath: "seller.legalRegistrationId",
        actualValue: invoice.seller.legalRegistrationId,
        message: "French Seller legalRegistrationId (BT-30) must be a 9-digit SIREN or 14-digit SIRET.",
        fixSuggestion: "Provide a numeric 9-digit SIREN or 14-digit SIRET (for example '73282932000074').",
      });
    } else {
      recordPass("BR-FR-01");
    }
  }

  const passedRules = Array.from(passedSet).sort();
  return {
    valid: errors.length === 0,
    profile,
    rulesChecked: passedRules.length + failedSet.size,
    passedRules,
    errors,
    warnings,
    checkedAt: new Date().toISOString(),
  };
}

/**
 * Deterministic Schematron / EN 16931 Rule Explainer Catalog (used by MCP tool `explain_schematron_error` and UI).
 */
const SCHEMATRON_RULE_KB: Readonly<
  Record<
    string,
    {
      btCode: string;
      title: string;
      standard: string;
      explanation: string;
      remediation: string;
    }
  >
> = {
  "BR-02": {
    btCode: "BT-1",
    title: "Missing Invoice Number",
    standard: "EN 16931-1",
    explanation: "Every EN 16931 invoice requires a unique sequential identifier assigned by the Seller in BT-1.",
    remediation: "Populate BT-1 (`cbc:ID` in UBL / `ram:ID` in CII ExchangedDocument) with the Seller's unique invoice identifier.",
  },
  "BR-16": {
    btCode: "BG-25",
    title: "At Least One Invoice Line Required",
    standard: "EN 16931-1",
    explanation: "Header-only invoices without line items are rejected under EN 16931.",
    remediation: "Include at least one `cac:InvoiceLine` (UBL) or `ram:IncludedSupplyChainTradeLineItem` (CII) with quantity, unit code, unit price, and net amount.",
  },
  "BR-23": {
    btCode: "BT-130",
    title: "Invalid Unit of Measure Code",
    standard: "EN 16931-1 / UN/ECE Rec 20",
    explanation: "Free-text units such as 'hours', 'pcs', or 'units' fail Schematron validation. BT-130 requires an uppercase 2–3 character UN/ECE Recommendation 20 or 21 code.",
    remediation: "Map 'pieces'/'units' -> 'C62', 'hours' -> 'HUR', 'days' -> 'DAY', 'months' -> 'MON', 'kg' -> 'KGM', 'lump sum' -> 'LS'.",
  },
  "BR-24": {
    btCode: "BT-131",
    title: "Line Net Amount Mismatch",
    standard: "EN 16931-1",
    explanation: "Line net amount (BT-131) must equal quantity (BT-129) × net unit price (BT-146) minus line allowance (BT-136) plus line charge (BT-141), rounded half-up to 2 decimals.",
    remediation: "Recompute BT-131 using half-up 2-decimal rounding and ensure unitPrice is net of VAT.",
  },
  "BR-CO-10": {
    btCode: "BT-106",
    title: "Sum of Line Net Amounts Mismatch",
    standard: "EN 16931-1 §6.1",
    explanation: "Document total BT-106 (`LineExtensionAmount` / `LineTotalAmount`) does not equal the sum of all line net amounts (BT-131).",
    remediation: "Sum each already-rounded 2-decimal BT-131 lineNetAmount and write the result to BT-106.",
  },
  "BR-CO-13": {
    btCode: "BT-109",
    title: "Tax Exclusive Total Mismatch",
    standard: "EN 16931-1 §6.1",
    explanation: "Invoice total without VAT (BT-109) must equal Sum of line net amounts (BT-106) minus document allowances (BT-107) plus document charges (BT-108).",
    remediation: "Set BT-109 = round2(BT-106 - BT-107 + BT-108).",
  },
  "BR-CO-14": {
    btCode: "BT-110",
    title: "Total VAT Amount Mismatch",
    standard: "EN 16931-1 §6.1",
    explanation: "Document VAT total (BT-110) must equal the sum of all BG-23 VAT category tax amounts (BT-117). Calculate VAT separately for each rate.",
    remediation: "Sum each rounded BG-23 `TaxAmount` (BT-117) to produce BT-110.",
  },
  "BR-CO-15": {
    btCode: "BT-112",
    title: "Invoice Gross Total (With VAT) Mismatch",
    standard: "EN 16931-1 §6.1",
    explanation: "Invoice total amount with VAT (BT-112) must equal Invoice total without VAT (BT-109) plus Invoice total VAT amount (BT-110) to the exact cent.",
    remediation: "Set BT-112 = round2(BT-109 + BT-110). Apply discounts before calculating tax to avoid a rounding difference of EUR 0.01.",
  },
  "BR-CO-16": {
    btCode: "BT-115",
    title: "Payable Amount Mismatch",
    standard: "EN 16931-1 §6.1",
    explanation: "Amount due for payment (BT-115) must equal gross total with VAT (BT-112) minus paid amount (BT-113) plus rounding amount (BT-114).",
    remediation: "Set BT-115 = round2(BT-112 - BT-113 + BT-114).",
  },
  "BR-CO-17": {
    btCode: "BT-117",
    title: "VAT Category Tax Amount Rounding Error",
    standard: "EN 16931-1 §6.1",
    explanation: "In each VAT breakdown (BG-23), VAT category tax amount (BT-117) must equal taxable amount (BT-116) × (rate BT-119 / 100) rounded half-up to 2 decimals.",
    remediation: "Calculate VAT per BG-23 bucket (not per line item!) and round half-up to 2 decimal places.",
  },
  "BR-S-08": {
    btCode: "BT-116",
    title: "Standard VAT Basis Mismatch",
    standard: "EN 16931-1",
    explanation: "For each distinct standard VAT rate, BT-116 taxableAmount in BG-23 must equal the net sum of all 'S' lines at that rate minus 'S' document allowances plus 'S' document charges.",
    remediation: "Group all 'S' lines and document-level adjustments by VAT rate percentage and sum their 2-decimal net amounts into BT-116.",
  },
  "BR-S-09": {
    btCode: "BT-117",
    title: "Standard VAT Calculation Error",
    standard: "EN 16931-1",
    explanation: "Standard-rated ('S') VAT breakdown must have a rate > 0 and taxAmount == round2(taxableAmount * rate / 100).",
    remediation: "Ensure rate > 0 for 'S' (use 'Z' or 'E' or 'AE' for 0% VAT) and recompute BT-117.",
  },
  "BR-IBAN-MOD97": {
    btCode: "BT-84",
    title: "Invalid IBAN Checksum (ISO 13616 Mod-97)",
    standard: "ISO 13616 / SEPA",
    explanation: "The Beneficiary IBAN in BT-84 has an invalid country length or fails the ISO 7064 Mod 97-10 checksum (remainder must equal 1).",
    remediation: "Strip spaces, verify country length (e.g. DE=22, FR=27, NL=18), and verify the 2 check digits following the country prefix.",
  },
  "BR-DE-2": {
    btCode: "BG-6",
    title: "Missing Seller Contact Group (XRechnung)",
    standard: "KoSIT XRechnung 3.0",
    explanation: "Germany's XRechnung 3.0 makes Seller Contact (BG-6: BT-41 Name, BT-42 Phone, BT-43 Email) strictly mandatory, whereas base EN 16931 leaves it optional.",
    remediation: "Add `cac:Contact` under `AccountingSupplierParty/Party` (UBL) or `ram:DefinedTradeContact` under `SellerTradeParty` (CII) with Name, Telephone, and ElectronicMail.",
  },
  "BR-DE-15": {
    btCode: "BT-10",
    title: "Missing Buyer Reference / Leitweg-ID (XRechnung)",
    standard: "KoSIT XRechnung 3.0",
    explanation: "German public and enterprise XRechnung gateways reject invoices missing BT-10 Buyer Reference (Leitweg-ID).",
    remediation: "Populate BT-10 (`cbc:BuyerReference` / `ram:BuyerReference`) with the buyer’s reference or Leitweg-ID.",
  },
  "BR-DE-17": {
    btCode: "BT-10",
    title: "Invalid German Leitweg-ID Format or Check Digits",
    standard: "KoSIT XRechnung 3.0",
    explanation: "A German Leitweg-ID consists of coarse routing (2–12 digits), optional fine routing (1–30 alphanumeric chars), and a 2-digit ISO 7064 Mod 97-10 check number.",
    remediation: "Verify the coarse/fine routing blocks and recalculate the 2 trailing Mod-97 check digits.",
  },
};

export function explainSchematronError(ruleOrText: string): {
  ruleId: string;
  btCode: string;
  standard: string;
  title: string;
  explanation: string;
  remediation: string;
} {
  const raw = ruleOrText.trim();
  const upper = raw.toUpperCase();
  // Match exact code or embedded code in raw Schematron error output
  const codeMatch = /\b(BR-IBAN-MOD97|BR-CO-\d{2}|BR-DE-\d{1,2}|BR-FR-\d{2}|BR-[A-Z]{1,2}-\d{2}|BR-\d{2}|PEPPOL-EN16931-R\d{3})\b/i.exec(
    raw
  );
  const extracted = codeMatch ? codeMatch[1].toUpperCase() : upper;
  // Normalize BR-1 -> BR-01
  const normalizedCode = /^BR-\d$/.test(extracted)
    ? `BR-0${extracted.slice(3)}`
    : extracted;

  const hit = SCHEMATRON_RULE_KB[normalizedCode];
  if (hit) {
    return {
      ruleId: normalizedCode,
      ...hit,
    };
  }

  return {
    ruleId: normalizedCode || "EN16931-RULE",
    btCode: "BG-22 / BG-25",
    standard: "EN 16931 / KoSIT / Peppol Schematron",
    title: `Schematron Rule Violation (${normalizedCode || "Custom"})`,
    explanation:
      `The invoice failed deterministic validation against '${raw}'. Under EN 16931, every line item net amount (BT-131), VAT bucket (BG-23), and document total (BG-22) must reconcile to 0.00 EUR difference using half-up 2-decimal rounding, and all code lists (ISO 3166-1, ISO 4217, UN/ECE Rec 20, UNCL 5305, UNTDID 4461) must use exact standard codes.`,
    remediation:
      "Run the invoice through ClearInvoice EU `validate_en16931_invoice` or `map_and_compile_einvoice` to compare each field with its expected value and recalculate totals.",
  };
}
