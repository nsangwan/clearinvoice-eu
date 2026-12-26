import { PDFDocument, PDFDict, PDFArray, PDFHexString, PDFName, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  EN16931Invoice,
  buildValidIban,
  buildValidLeitwegId,
  compileCiiXml,
  compileFacturXPdf,
  compileUblXml,
  explainSchematronError,
  extractFacturXFromPdf,
  normalizeCountryCode,
  normalizeUnitCode,
  recalculateInvoiceTotals,
  round2,
  validateIban,
  validateInvoice,
  validateLeitwegId,
  validateXmlRoundTrip,
} from "../src/engine";
import {
  SAMPLE_BROKEN_XRECHNUNG_XML,
  SAMPLE_SHOPIFY_B2B_ORDER_JSON,
  SAMPLE_STRIPE_INVOICE_JSON,
  mapMessyInputToEn16931,
  steerInvoice,
} from "../src/ai";

function makeValidFrenchInvoice(): EN16931Invoice {
  return recalculateInvoiceTotals({
    profile: "FACTUR-X",
    invoiceNumber: "FA-2026-1001",
    issueDate: "2026-10-15",
    dueDate: "2026-11-14",
    typeCode: "380",
    currencyCode: "EUR",
    buyerReference: "SRV-FINANCE-01",
    orderReference: "PO-2026-778",
    notes: ["TVA sur les encaissements"],
    seller: {
      name: "Lumiere Cloud & Data SAS",
      legalRegistrationId: "30326504500028",
      legalRegistrationScheme: "0002",
      vatId: "FR40303265045",
      endpointId: "facturation@lumiere.fr",
      endpointScheme: "EM",
      address: {
        line1: "12 Rue de Rivoli",
        city: "Paris",
        postalCode: "75001",
        countryCode: "FR",
      },
      contact: {
        name: "Service Facturation",
        phone: "+33 1 42685500",
        email: "facturation@lumiere.fr",
      },
    },
    buyer: {
      name: "Bordeaux Aerospace SARL",
      legalRegistrationId: "73282932000074",
      legalRegistrationScheme: "0002",
      vatId: "FR19732829320",
      endpointId: "ap@bordeaux-aero.fr",
      endpointScheme: "EM",
      address: {
        line1: "85 Cours Victor Hugo",
        city: "Bordeaux",
        postalCode: "33000",
        countryCode: "FR",
      },
    },
    payment: {
      meansCode: "58",
      paymentTerms: "30 jours net",
      remittanceInformation: "REF-FA-2026-1001",
      iban: "FR7630006000011234567890189",
      bic: "AGRIFRPPXXX",
    },
    lines: [
      {
        id: "1",
        name: "Factur-X Gateway Annual Subscription & Support",
        quantity: 2,
        unitCode: "C62",
        unitPrice: 450.0,
        lineNetAmount: 900.0,
        taxCategory: "S",
        taxPercent: 20,
      },
      {
        id: "2",
        name: "Integration Engineering <XML & ERP>",
        quantity: 5.5,
        unitCode: "HUR",
        unitPrice: 120.0,
        lineNetAmount: 660.0,
        taxCategory: "S",
        taxPercent: 20,
      },
    ],
    taxBreakdown: [],
    totals: {
      sumOfLineNetAmounts: 0,
      taxExclusiveAmount: 0,
      taxTotalAmount: 0,
      taxInclusiveAmount: 0,
      payableAmount: 0,
    },
  });
}

describe("EN 16931 Arithmetic & Business Rules (BR-* / BR-CO-* / BR-S-*)", () => {
  it("1. round2 resolves IEEE-754 half-up midpoint floats deterministically (1.005 -> 1.01)", () => {
    expect(round2(1.005)).toBe(1.01);
    expect(round2(35.855)).toBe(35.86);
    expect(round2(-2.345)).toBe(-2.35);
  });

  it("2. validates a well-formed French Factur-X EN 16931 invoice with 0 errors", () => {
    const inv = makeValidFrenchInvoice();
    const report = validateInvoice(inv);
    expect(report.valid).toBe(true);
    expect(report.errors).toHaveLength(0);
    expect(report.rulesChecked).toBeGreaterThanOrEqual(24);
    expect(inv.totals.taxExclusiveAmount).toBe(1560);
    expect(inv.totals.taxTotalAmount).toBe(312);
    expect(inv.totals.taxInclusiveAmount).toBe(1872);
    expect(inv.totals.payableAmount).toBe(1872);
  });

  it("3. catches PEPPOL-EN16931-R120 when a line item net amount drifts by 1 cent and BR-24 when missing", () => {
    const inv = makeValidFrenchInvoice();
    inv.lines[0].lineNetAmount = 900.01;
    const report = validateInvoice(inv);
    expect(report.valid).toBe(false);
    expect(report.errors.map((e) => e.ruleId)).toContain("PEPPOL-EN16931-R120");

    inv.lines[0].lineNetAmount = NaN;
    const missing = validateInvoice(inv);
    expect(missing.errors.map((e) => e.ruleId)).toContain("BR-24");
  });

  it("4. catches BR-27 when item net unitPrice is negative", () => {
    const inv = makeValidFrenchInvoice();
    inv.lines[0].unitPrice = -10;
    const report = validateInvoice(inv);
    expect(report.valid).toBe(false);
    expect(report.errors.some((e) => e.ruleId === "BR-27" && e.btCode === "BT-146")).toBe(true);
  });

  it("5. catches BR-CO-10 when sumOfLineNetAmounts does not equal sum of lineNetAmount", () => {
    const inv = makeValidFrenchInvoice();
    inv.totals.sumOfLineNetAmounts = 1559.99;
    const report = validateInvoice(inv);
    expect(report.valid).toBe(false);
    const err = report.errors.find((e) => e.ruleId === "BR-CO-10");
    expect(err).toBeDefined();
    expect(err?.expectedValue).toBe(1560);
  });

  it("6. catches BR-CO-11 and BR-CO-12 on document-level allowance & charge totals", () => {
    const inv = makeValidFrenchInvoice();
    inv.allowancesCharges = [
      { isCharge: false, amount: 50, reason: "Volume rebate", taxCategory: "S", taxPercent: 20 },
      { isCharge: true, amount: 25, reason: "Express handling", taxCategory: "S", taxPercent: 20 },
    ];
    const recalculated = recalculateInvoiceTotals(inv);
    expect(recalculated.totals.allowancesTotal).toBe(50);
    expect(recalculated.totals.chargesTotal).toBe(25);
    expect(recalculated.totals.taxExclusiveAmount).toBe(1535);
    expect(validateInvoice(recalculated).valid).toBe(true);

    recalculated.totals.allowancesTotal = 40;
    const broken = validateInvoice(recalculated);
    expect(broken.errors.map((e) => e.ruleId)).toContain("BR-CO-11");
  });

  it("7. catches BR-CO-13 when taxExclusiveAmount disagrees with BT-106 - BT-107 + BT-108", () => {
    const inv = makeValidFrenchInvoice();
    inv.totals.taxExclusiveAmount = 1560.5;
    const report = validateInvoice(inv);
    expect(report.errors.map((e) => e.ruleId)).toContain("BR-CO-13");
  });

  it("8. catches BR-CO-14 across multi-rate VAT breakdowns (20% + 5.5%)", () => {
    const inv = makeValidFrenchInvoice();
    inv.lines.push({
      id: "3",
      name: "Printed Regulatory Manual",
      quantity: 3,
      unitCode: "C62",
      unitPrice: 33.35,
      lineNetAmount: 100.05,
      taxCategory: "S",
      taxPercent: 5.5,
    });
    const recalc = recalculateInvoiceTotals(inv);
    // 100.05 * 5.5% = 5.50275 -> 5.50; 1560 * 20% = 312.00; total VAT = 317.50
    expect(recalc.totals.taxTotalAmount).toBe(317.5);
    expect(validateInvoice(recalc).valid).toBe(true);

    recalc.totals.taxTotalAmount = 317.51;
    const report = validateInvoice(recalc);
    expect(report.errors.map((e) => e.ruleId)).toContain("BR-CO-14");
  });

  it("9. catches BR-CO-15 when gross taxInclusiveAmount drifts by 0.01 EUR", () => {
    const inv = makeValidFrenchInvoice();
    inv.totals.taxInclusiveAmount = 1872.01;
    const report = validateInvoice(inv);
    const err = report.errors.find((e) => e.ruleId === "BR-CO-15");
    expect(err).toBeDefined();
    expect(err?.btCode).toBe("BT-112");
    expect(err?.expectedValue).toBe(1872);
  });

  it("10. catches BR-CO-16 when payableAmount fails to subtract prepaidAmount", () => {
    const inv = makeValidFrenchInvoice();
    inv.totals.prepaidAmount = 500;
    const report = validateInvoice(inv);
    const err = report.errors.find((e) => e.ruleId === "BR-CO-16");
    expect(err).toBeDefined();
    expect(err?.expectedValue).toBe(1372);
  });

  it("11. catches BR-CO-17 and BR-S-09 when BG-23 VAT taxAmount is misrounded", () => {
    const inv = makeValidFrenchInvoice();
    inv.taxBreakdown[0].taxAmount = 312.04;
    const report = validateInvoice(inv);
    expect(report.errors.map((e) => e.ruleId)).toContain("BR-CO-17");
    expect(report.errors.map((e) => e.ruleId)).toContain("BR-S-09");
  });

  it("12. catches BR-CO-25 when payableAmount > 0 and both dueDate and paymentTerms are missing", () => {
    const inv = makeValidFrenchInvoice();
    delete inv.dueDate;
    delete inv.payment.paymentTerms;
    const report = validateInvoice(inv);
    expect(report.errors.map((e) => e.ruleId)).toContain("BR-CO-25");
  });

  it("13. enforces BR-S-05 (rate > 0 for 'S'), BR-S-10 (no exemption text on 'S'), and BR-AE-10 (exemption text required on 'AE')", () => {
    const inv = makeValidFrenchInvoice();
    inv.taxBreakdown[0].exemptionReason = "Should not exist on standard rate";
    expect(validateInvoice(inv).errors.map((e) => e.ruleId)).toContain("BR-S-10");

    const aeInv = makeValidFrenchInvoice();
    aeInv.lines.forEach((l) => {
      l.taxCategory = "AE";
      l.taxPercent = 0;
    });
    const recalcAe = recalculateInvoiceTotals(aeInv);
    expect(validateInvoice(recalcAe).errors.map((e) => e.ruleId)).toContain("BR-AE-10");
    recalcAe.taxBreakdown[0].exemptionReason = "Reverse charge — Article 196 Council Directive 2006/112/EC";
    expect(validateInvoice(recalcAe).valid).toBe(true);
    delete recalcAe.taxBreakdown[0].exemptionReason;
    expect(validateInvoice(recalcAe).errors.map((e) => e.ruleId)).toContain("BR-AE-10");
  });
});

describe("ISO 13616 Mod-97 IBAN, UN/ECE Rec 20 Units & German XRechnung BR-DE Rules", () => {
  it("14. validates real French, German, Dutch, and synthesized ISO 13616 Mod-97 IBANs", () => {
    expect(validateIban("FR76 3000 6000 0112 3456 7890 189").valid).toBe(true);
    expect(validateIban("DE89370400440532013000").valid).toBe(true);
    expect(validateIban("NL91ABNA0417164300").valid).toBe(true);
    const built = buildValidIban("ES", "21000418450200051332");
    expect(validateIban(built).valid).toBe(true);
  });

  it("15. rejects IBANs with bad Mod-97 check digits or wrong country length", () => {
    const badCheck = validateIban("DE99370400440532013000");
    expect(badCheck.valid).toBe(false);
    expect(badCheck.expectedCheckDigits).toBe("89");

    const badLen = validateIban("DE893704004405320130");
    expect(badLen.valid).toBe(false);
    expect(badLen.expectedLength).toBe(22);
  });

  it("16. normalizes multilingual natural-language unit names and country names", () => {
    expect(normalizeUnitCode("hours")).toBe("HUR");
    expect(normalizeUnitCode("Stunden")).toBe("HUR");
    expect(normalizeUnitCode("pieces")).toBe("C62");
    expect(normalizeUnitCode("Stück")).toBe("C62");
    expect(normalizeUnitCode("months")).toBe("MON");
    expect(normalizeUnitCode("lump sum")).toBe("LS");

    expect(normalizeCountryCode("France")).toBe("FR");
    expect(normalizeCountryCode("Deutschland")).toBe("DE");
    expect(normalizeCountryCode("The Netherlands")).toBe("NL");
    expect(normalizeCountryCode("EL")).toBe("GR");
  });

  it("17. validates official KoSIT German Leitweg-ID Mod-97 check digits", () => {
    expect(validateLeitwegId("04011000-1234512345-06").valid).toBe(true);
    const custom = buildValidLeitwegId("991", "BUND42");
    expect(validateLeitwegId(custom).valid).toBe(true);

    const invalid = validateLeitwegId("04011000-1234512345-99");
    expect(invalid.valid).toBe(false);
    expect(invalid.expectedCheckDigits).toBe("06");
  });

  it("18. enforces German XRechnung 3.0 BR-DE-2/5/6/7 (Seller contact) and BR-DE-15/17 (Leitweg-ID)", () => {
    const inv = makeValidFrenchInvoice();
    inv.profile = "XRECHNUNG";
    inv.buyerReference = "04011000-1234512345-99";
    delete inv.seller.contact;

    const failed = validateInvoice(inv, { profile: "XRECHNUNG" });
    expect(failed.valid).toBe(false);
    expect(failed.errors.map((e) => e.ruleId)).toContain("BR-DE-2");
    expect(failed.errors.map((e) => e.ruleId)).toContain("BR-DE-17");

    inv.buyerReference = "04011000-1234512345-06";
    inv.seller.contact = {
      name: "Buchhaltung",
      phone: "+49 30 99887766",
      email: "rechnung@firma.de",
    };
    const passed = validateInvoice(inv, { profile: "XRECHNUNG" });
    expect(passed.valid).toBe(true);
  });

  it("19. detects all 4 intentional errors in SAMPLE_BROKEN_XRECHNUNG_XML via XML round-trip", () => {
    const rt = validateXmlRoundTrip(SAMPLE_BROKEN_XRECHNUNG_XML, "XRECHNUNG");
    expect(rt.format).toBe("UBL");
    expect(rt.report.valid).toBe(false);
    const rules = rt.report.errors.map((e) => e.ruleId);
    expect(rules).toContain("BR-DE-6"); // missing seller phone
    expect(rules).toContain("BR-IBAN-MOD97"); // DE99... should be DE89...
    expect(rules).toContain("BR-CO-17"); // 190.04 should be 190.00
    expect(rules).toContain("BR-CO-15"); // 1190.09 vs 1000 + 190.04
  });
});

describe("Deterministic UBL 2.1, UN/CEFACT CII & Factur-X PDF/A-3 Compilers", () => {
  it("20. compiles Peppol UBL 2.1 XML with proper entity escaping and passes round-trip validation", () => {
    const inv = makeValidFrenchInvoice();
    inv.profile = "PEPPOL-BIS-3";
    const xml = compileUblXml(inv);
    expect(xml).toContain("urn:oasis:names:specification:ubl:schema:xsd:Invoice-2");
    expect(xml).toContain("Integration Engineering &lt;XML &amp; ERP&gt;");
    // No empty tags
    expect(xml).not.toMatch(/<[a-z]+:[A-Za-z]+\s*\/>/);

    const rt = validateXmlRoundTrip(xml, "PEPPOL-BIS-3");
    expect(rt.format).toBe("UBL");
    expect(rt.report.valid).toBe(true);
    expect(rt.invoice.totals.payableAmount).toBe(1872);
  });

  it("21. compiles UBL 2.1 CreditNote (typeCode 381) and round-trips cleanly", () => {
    const inv = makeValidFrenchInvoice();
    inv.typeCode = "381";
    const xml = compileUblXml(inv);
    expect(xml).toContain("<CreditNote ");
    expect(xml).toContain("<cbc:CreditedQuantity");
    const rt = validateXmlRoundTrip(xml, "EN16931");
    expect(rt.invoice.typeCode).toBe("381");
    expect(rt.report.valid).toBe(true);
  });

  it("22. compiles Factur-X UN/CEFACT CII D16B XML and passes round-trip validation", () => {
    const inv = makeValidFrenchInvoice();
    const xml = compileCiiXml(inv);
    expect(xml).toContain("<rsm:CrossIndustryInvoice");
    expect(xml).toContain('<udt:DateTimeString format="102">20261015</udt:DateTimeString>');

    const rt = validateXmlRoundTrip(xml, "FACTUR-X");
    expect(rt.format).toBe("CII");
    expect(rt.report.valid).toBe(true);
    expect(rt.invoice.seller.legalRegistrationId).toBe("30326504500028");
    expect(rt.invoice.buyer.legalRegistrationId).toBe("73282932000074");
  });

  it("23. compiles Factur-X PDF/A-3 and extracts byte-exact embedded factur-x.xml + XMP EN 16931 metadata", async () => {
    const inv = makeValidFrenchInvoice();
    const pdfOut = await compileFacturXPdf(inv);
    expect(pdfOut.pdfBytes.byteLength).toBeGreaterThan(2500);
    const header = new TextDecoder().decode(pdfOut.pdfBytes.subarray(0, 5));
    expect(header).toBe("%PDF-");

    const extracted = await extractFacturXFromPdf(pdfOut.pdfBytes);
    expect(extracted.fileName).toBe("factur-x.xml");
    expect(extracted.conformanceLevel).toBe("EN 16931");
    expect(extracted.xmpMetadata).toContain("<fx:DocumentFileName>factur-x.xml</fx:DocumentFileName>");
    expect(extracted.xml).toBe(pdfOut.ciiXml);

    const rt = validateXmlRoundTrip(extracted.xml, "FACTUR-X");
    expect(rt.report.valid).toBe(true);
  });

  it("24. explainSchematronError returns exact BT code and remediation for known and custom rules", () => {
    const br15 = explainSchematronError("[BR-CO-15] Invoice total amount with VAT mismatch");
    expect(br15.ruleId).toBe("BR-CO-15");
    expect(br15.btCode).toBe("BT-112");

    const custom = explainSchematronError("PEPPOL-EN16931-R999");
    expect(custom.ruleId).toBe("PEPPOL-EN16931-R999");
    expect(custom.remediation.length).toBeGreaterThan(15);
  });
});

describe("Messy Input Auto-Mapper & Plain-English Steering Engine", () => {
  it("25. auto-maps messy Stripe Invoice JSON (minor cents, human units, discount) to valid Factur-X", async () => {
    const res = await mapMessyInputToEn16931(SAMPLE_STRIPE_INVOICE_JSON, {
      profile: "FACTUR-X",
      allowAi: false,
    });
    expect(res.sourceKind).toBe("stripe-json");
    expect(res.validation.valid).toBe(true);
    expect(res.invoice.lines[0].unitCode).toBe("MON");
    expect(res.invoice.lines[0].unitPrice).toBe(490);
    expect(res.invoice.lines[1].unitCode).toBe("HUR");
    // 3*490 (1470) + 12.5*145 (1812.50) = 3282.50 - 150 discount = 3132.50 net + 20% (626.50) = 3759.00
    expect(res.invoice.totals.taxExclusiveAmount).toBe(3132.5);
    expect(res.invoice.totals.taxTotalAmount).toBe(626.5);
    expect(res.invoice.totals.payableAmount).toBe(3759);
  });

  it("26. auto-maps Shopify B2B Order JSON (full country names, pieces/sets, freight surcharge) to valid Peppol", async () => {
    const res = await mapMessyInputToEn16931(SAMPLE_SHOPIFY_B2B_ORDER_JSON, {
      profile: "PEPPOL-BIS-3",
      allowAi: false,
    });
    expect(res.sourceKind).toBe("shopify-json");
    expect(res.validation.valid).toBe(true);
    expect(res.invoice.seller.address.countryCode).toBe("DE");
    expect(res.invoice.buyer.address.countryCode).toBe("NL");
    expect(res.invoice.lines[0].unitCode).toBe("C62");
    expect(res.invoice.lines[1].unitCode).toBe("SET");
    expect(res.invoice.totals.chargesTotal).toBe(95);
  });

  it("27. auto-maps CSV invoice rows into verified EN 16931 JSON", async () => {
    const csv = [
      "invoice_number,issue_date,payment_terms,seller_name,seller_vat,seller_country,buyer_name,buyer_country,item_name,quantity,unit,unit_price,vat_rate,iban",
      "CSV-2026-09,2026-10-22,Net 30 days,Nordic Steel AB,SE556012345601,Sweden,Baltic Marine OÜ,Estonia,Laser Cut Flange,10,pieces,84.50,25,DE89370400440532013000",
      "CSV-2026-09,2026-10-22,Net 30 days,Nordic Steel AB,SE556012345601,Sweden,Baltic Marine OÜ,Estonia,CAD Programming,4,hours,110.00,25,DE89370400440532013000",
    ].join("\n");

    const res = await mapMessyInputToEn16931(csv, { profile: "EN16931", allowAi: false });
    expect(res.sourceKind).toBe("csv");
    expect(res.validation.valid).toBe(true);
    expect(res.invoice.seller.address.countryCode).toBe("SE");
    expect(res.invoice.buyer.address.countryCode).toBe("EE");
    expect(res.invoice.totals.taxExclusiveAmount).toBe(1285);
  });

  it("28. executes 2nd self-repair turn on dirty ERP JSON with raw 'hours' unit and unrounded totals", async () => {
    const dirtyErp = {
      invoiceNumber: "ERP-77",
      issueDate: "2026-10-01",
      currencyCode: "eur",
      seller: { name: "Alpha SARL", vatId: "FR40303265045", address: { countryCode: "France" } },
      buyer: { name: "Beta GmbH", address: { countryCode: "Germany" } },
      payment: { meansCode: "58", paymentTerms: "Net 30 days" },
      lines: [
        { id: "1", name: "Audit", quantity: 3, unitCode: "HUR", unitPrice: 100, lineNetAmount: 299.99, taxCategory: "S", taxPercent: 20 },
      ],
      taxBreakdown: [{ taxCategory: "S", taxPercent: 20, taxableAmount: 299.99, taxAmount: 50 }],
      totals: { sumOfLineNetAmounts: 299.99, taxExclusiveAmount: 299.99, taxTotalAmount: 50, taxInclusiveAmount: 349.99, payableAmount: 349.99 },
    };

    const res = await mapMessyInputToEn16931(dirtyErp, { profile: "EN16931", allowAi: false });
    expect(res.turnsExecuted).toBe(2);
    expect(res.verificationTurns[0].valid).toBe(false);
    expect(res.verificationTurns[1].valid).toBe(false);
    expect(res.invoice.totals.taxInclusiveAmount).toBe(360);
    expect(res.invoice.payment.meansCode).toBe("58");
    expect(res.validation.errors.map(e => e.ruleId)).toEqual(["BR-61"]);
    expect(res.invoice.payment.iban).toBeUndefined();
    expect(res.humanInputGaps.some((g) => g.fieldPath === "payment.iban")).toBe(true);
  });

  it("29. steers invoice in plain English: 'Apply 20% French TVA, add Buyer Chorus Pro SIRET 73282932000074, and convert line 2 units to hours'", async () => {
    const shopifyMapped = await mapMessyInputToEn16931(SAMPLE_SHOPIFY_B2B_ORDER_JSON, {
      profile: "FACTUR-X",
      allowAi: false,
    });
    const steered = await steerInvoice(
      shopifyMapped.invoice,
      "Apply 20% French TVA, add Buyer Chorus Pro SIRET 73282932000074, and convert line 2 units to hours",
      { allowAi: false }
    );

    expect(steered.validation.valid).toBe(true);
    expect(steered.invoice.buyer.legalRegistrationId).toBe("73282932000074");
    expect(steered.invoice.buyer.legalRegistrationScheme).toBe("0002");
    expect(steered.invoice.lines[1].unitCode).toBe("HUR");
    expect(steered.invoice.lines.every((l) => l.taxPercent === 20)).toBe(true);
    expect(steered.invoice.taxBreakdown[0].taxPercent).toBe(20);
  });
});

describe("Profile-specific routing and source identifiers", () => {
  it.each(["XRECHNUNG", "PEPPOL-BIS-3"] as const)("requires BT-49 and an EAS scheme for %s", profile => {
    const invoice = makeValidFrenchInvoice();
    invoice.profile = profile;
    const address = invoice.buyer.endpointId;
    const errors = () => validateInvoice(invoice).errors;
    delete invoice.buyer.endpointId;
    expect(errors()).toContainEqual(expect.objectContaining({ ruleId: "PEPPOL-EN16931-R010", btCode: "BT-49" }));
    invoice.buyer.endpointId = address;
    for (const scheme of [undefined, "9999", "INVALID"]) {
      invoice.buyer.endpointScheme = scheme;
      expect(errors()).toContainEqual(expect.objectContaining({ btCode: "BT-49" }));
    }
    invoice.buyer.electronicAddress = address;
    invoice.buyer.electronicAddressScheme = "EM";
    expect(errors()).toEqual([]);
    const xml = compileUblXml(invoice);
    expect(validateXmlRoundTrip(xml, profile).report.valid).toBe(true);
    expect(validateXmlRoundTrip(xml.replaceAll(' schemeID="EM"', ""), profile).report.errors)
      .toContainEqual(expect.objectContaining({ btCode: "BT-49" }));
  });

  it.each(["PO-2026-4419", "COST-CENTER-12", "04011000-1234512345-06"])("accepts buyer reference %s", buyerReference => {
    const invoice = { ...makeValidFrenchInvoice(), buyerReference };
    expect(validateInvoice(invoice, { profile: "XRECHNUNG" }).errors).toEqual([]);
  });

  it("requires BT-10 even when an order reference is present", () => {
    const invoice = makeValidFrenchInvoice();
    delete invoice.buyerReference;
    expect(validateInvoice(invoice, { profile: "XRECHNUNG" }).errors)
      .toContainEqual(expect.objectContaining({ ruleId: "BR-DE-15" }));
  });

  it("retains BT-24 across XML parsing and repair, including missing and incompatible specifications", async () => {
    const invoice = makeValidFrenchInvoice();
    const ubl = compileUblXml({ ...invoice, profile: "PEPPOL-BIS-3" });
    const cii = compileCiiXml({ ...invoice, profile: "XRECHNUNG" });
    const mismatch = expect.objectContaining({ severity: "ERROR", btCode: "BT-24" });
    expect(validateXmlRoundTrip(ubl, "XRECHNUNG").report.errors).toContainEqual(mismatch);
    expect(validateXmlRoundTrip(cii, "FACTUR-X").report.errors).toContainEqual(mismatch);
    expect(validateXmlRoundTrip(cii, "PEPPOL-BIS-3").report.errors).toContainEqual(mismatch);
    expect(validateXmlRoundTrip(ubl.replace(/<cbc:CustomizationID>.*<\/cbc:CustomizationID>/, ""), "PEPPOL-BIS-3")
      .report.errors).toContainEqual(mismatch);
    const mapped = await mapMessyInputToEn16931(ubl, { profile: "XRECHNUNG" });
    expect(mapped.validation.errors).toContainEqual(mismatch);
    expect(mapped.invoice.sourceCustomizationId).toContain("peppol.eu");
  });
});

describe("PDF/A-3b resources", () => {
  it.each(["XRECHNUNG", "FACTUR-X", "EN16931"] as const)("embeds fonts, sRGB, IDs and aligned XMP for %s", async profile => {
    const invoice = makeValidFrenchInvoice();
    invoice.profile = profile;
    invoice.lines[0].name = "Abonnement été €";
    const { pdfBytes, ciiXml } = await compileFacturXPdf(invoice);
    const pdf = await PDFDocument.load(pdfBytes, { updateMetadata: false });
    const { xmpMetadata, xml, conformanceLevel } = await extractFacturXFromPdf(pdfBytes);
    expect(xml).toBe(ciiXml);
    expect(conformanceLevel).toBe(profile === "XRECHNUNG" ? "XRECHNUNG" : "EN 16931");
    expect(validateXmlRoundTrip(xml, profile).report.errors).toEqual([]);
    for (const value of [pdf.getProducer(), pdf.getCreator(), pdf.getTitle(), pdf.getAuthor(),
      pdf.getCreationDate()?.toISOString(), pdf.getModificationDate()?.toISOString()]) {
      expect(xmpMetadata).toContain(value!.replaceAll("&", "&amp;"));
    }
    const ids = pdf.context.lookup(pdf.context.trailerInfo.ID, PDFArray);
    expect(ids.size()).toBe(2);
    for (const idx of [0, 1]) expect(ids.lookup(idx, PDFHexString).asBytes()).toHaveLength(16);
    const intent = pdf.catalog.lookup(PDFName.of("OutputIntents"), PDFArray).lookup(0, PDFDict);
    expect(intent.get(PDFName.of("S"))).toBe(PDFName.of("GTS_PDFA1"));
    const stream = intent.lookup(PDFName.of("DestOutputProfile"));
    if (!(stream instanceof PDFRawStream)) throw new Error("Missing ICC stream");
    expect(stream.dict.get(PDFName.of("N"))?.toString()).toBe("3");
    const icc = decodePDFRawStream(stream).decode();
    expect(new TextDecoder().decode(icc.slice(36, 40))).toBe("acsp");
    const descriptors = pdf.context.enumerateIndirectObjects().filter(([, obj]) =>
      obj instanceof PDFDict && obj.has(PDFName.of("FontFile2")));
    expect(descriptors).toHaveLength(2);
  });
});

it("preserves BT-72 across UBL and CII and rejects impossible delivery dates", () => {
  const invoice = { ...makeValidFrenchInvoice(), actualDeliveryDate: "2026-10-12" };
  for (const compile of [compileUblXml, compileCiiXml]) {
    expect(validateXmlRoundTrip(compile(invoice)).invoice.actualDeliveryDate).toBe(invoice.actualDeliveryDate);
  }
  const invalid = validateInvoice({ ...invoice, actualDeliveryDate: "2026-02-29" });
  expect(invalid.errors).toContainEqual(expect.objectContaining({ btCode: "BT-72" }));
});

describe("Payment terms and optional payment instructions", () => {
  it("keeps terms without inventing a SEPA transfer, while XRechnung requires instructions", () => {
    const invoice = makeValidFrenchInvoice();
    invoice.payment = { paymentTerms: "Net 30" };
    expect(validateInvoice(invoice).valid).toBe(true);
    expect(compileCiiXml(invoice)).not.toContain("SpecifiedTradeSettlementPaymentMeans");
    expect(compileUblXml(invoice)).not.toContain("cac:PaymentMeans");
    expect(validateInvoice(invoice, { profile: "XRECHNUNG" }).errors.map(e => e.ruleId)).toContain("BR-49");
  });

  it.each([
    [{ meansCode: "" }, "BR-49"],
    [{ iban: "DE89370400440532013000" }, "BR-49"],
    [{ meansCode: "58" }, "BR-61"],
    [{ meansCode: "30", iban: "DE99370400440532013000" }, "BR-IBAN-MOD97"],
  ] as const)("rejects incomplete or invalid payment instructions %o", (payment, rule) => {
    const invoice = makeValidFrenchInvoice();
    invoice.payment = payment;
    expect(validateInvoice(invoice).errors.map(e => e.ruleId)).toContain(rule);
  });
});
