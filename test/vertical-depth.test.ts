import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { env, exports } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import {
  EN16931Invoice,
  compileCiiXml,
  compileFacturXPdf,
  compileUblXml,
  recalculateInvoiceTotals,
  validateInvoice,
  validateXmlRoundTrip,
} from "../src/engine";
import { parseCsvBatch, parseEuNumber } from "../src/engine/csv";
import { formatXRechnungSkonto, parseMultilingualPdfRows, scanPdfAdmission } from "../src/engine/text-pdf";
import { applySafeAutoRepair, mapMessyInputToEn16931 } from "../src/ai/mapper";
import { steerInvoice } from "../src/ai/steerer";
import { utf8ByteLength } from "../src/ai/budget";
import {
  clampStepMessages,
  classifyStructuralChanges,
  deduplicateWorkersAiSseStream,
  isHarmlessAutoDiff,
  signIntakeToken,
  verifyIntakeToken,
} from "../src/agent/invoice-agent";
import { buildValidationReportData, renderValidationReportHtml } from "../src/engine/report";
import { SAMPLE_BROKEN_XRECHNUNG_XML } from "../src/ai/samples";

function baseInvoice(): EN16931Invoice {
  return recalculateInvoiceTotals({
    profile: "EN16931",
    invoiceNumber: "INV-VD-001",
    issueDate: "2026-10-15",
    dueDate: "2026-11-14",
    typeCode: "380",
    currencyCode: "EUR",
    buyerReference: "04011000-1234512345-06",
    seller: {
      name: "Werkstatt Berlin GmbH",
      vatId: "DE136695976",
      address: { line1: "Torstr. 1", city: "Berlin", postalCode: "10119", countryCode: "DE" },
      contact: { name: "Buchhaltung", phone: "+49 30 123456", email: "billing@werkstatt.de" },
    },
    buyer: {
      name: "Atelier Lyon SAS",
      vatId: "FR40303265045",
      endpointId: "ap@atelier-lyon.fr",
      endpointScheme: "EM",
      address: { line1: "10 Rue Victor Hugo", city: "Lyon", postalCode: "69002", countryCode: "FR" },
    },
    payment: {
      meansCode: "58",
      iban: "DE89370400440532013000",
      paymentTerms: "Net 30 days",
    },
    lines: [
      {
        id: "1",
        name: "Consulting",
        quantity: 10,
        unitCode: "HUR",
        unitPrice: 100,
        lineNetAmount: 1000,
        taxCategory: "S",
        taxPercent: 19,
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

describe("Pillar 1: Exact Decimal Arithmetic, EN 16931 VAT/BG-11/BT-80, Skonto, XML, CSV & PDF Hardening", () => {
  it("R3-04 & R3-05: preserves BaseQuantity (€1 per 3 × 3,000 = €1,000) and €0.00485 × 100,000 = €485 across UBL, CII, PDF & recalculation", async () => {
    const inv = baseInvoice();
    inv.lines = [
      {
        id: "1",
        name: "Precision Fasteners",
        quantity: 3000,
        unitCode: "C62",
        unitPrice: 1,
        priceBaseQuantity: 3,
        priceBaseUnitCode: "C62",
        lineNetAmount: 1000,
        taxCategory: "S",
        taxPercent: 19,
      },
      {
        id: "2",
        name: "Metered API Events",
        quantity: 100000,
        unitCode: "C62",
        unitPrice: 0.00485,
        lineNetAmount: 485,
        taxCategory: "S",
        taxPercent: 19,
      },
    ];
    const recalc = recalculateInvoiceTotals(inv);
    expect(recalc.lines[0].lineNetAmount).toBe(1000);
    expect(recalc.lines[1].lineNetAmount).toBe(485);
    expect(validateInvoice(recalc).valid).toBe(true);

    // UBL & CII round-trip
    for (const xml of [compileUblXml(recalc), compileCiiXml(recalc)]) {
      expect(xml).toContain("0.00485");
      const rt = validateXmlRoundTrip(xml, "EN16931");
      expect(rt.report.valid).toBe(true);
      expect(rt.invoice.lines[0].priceBaseQuantity).toBe(3);
      expect(rt.invoice.lines[0].lineNetAmount).toBe(1000);
      expect(rt.invoice.lines[1].unitPrice).toBe(0.00485);
      // Unrelated edit + recalculate preserves €1,000
      rt.invoice.buyer.address.line1 = "99 Rue de la Paix";
      const afterEdit = recalculateInvoiceTotals(rt.invoice);
      expect(afterEdit.lines[0].lineNetAmount).toBe(1000);
      expect(afterEdit.lines[1].lineNetAmount).toBe(485);
    }

    // PDF compiles cleanly without truncating price
    const pdf = await compileFacturXPdf(recalc);
    expect(pdf.pdfBytes.byteLength).toBeGreaterThan(1000);

    // R121 & R130 negative cases
    const badBase = structuredClone(recalc);
    badBase.lines[0].priceBaseQuantity = 0;
    expect(validateInvoice(badBase).errors.map((e) => e.ruleId)).toContain("PEPPOL-EN16931-R121");

    const badUnit = structuredClone(recalc);
    badUnit.lines[0].priceBaseUnitCode = "HUR";
    expect(validateInvoice(badUnit).errors.map((e) => e.ruleId)).toContain("PEPPOL-EN16931-R130");
  });

  it("R3-01, R3-02, R3-03, R4-02, R5-04: enforces BG-11 (BR-18/19/20/56), BT-80 vs BT-55, BG-14, AE, K, and O rules", () => {
    // BG-11 incomplete in both directions
    const repVatOnly = baseInvoice();
    repVatOnly.sellerTaxRepresentative = { vatId: "FR40303265045" };
    const r1 = validateInvoice(repVatOnly);
    expect(r1.errors.map((e) => e.ruleId)).toEqual(expect.arrayContaining(["BR-18", "BR-19"]));

    const repNoVat = baseInvoice();
    repNoVat.sellerTaxRepresentative = {
      name: "Fiscal Rep SAS",
      address: { city: "Paris", countryCode: "FR" },
    };
    expect(validateInvoice(repNoVat).errors.map((e) => e.ruleId)).toContain("BR-56");

    // Complete BG-11 + Intra-EU K with BG-14 invoicing period & BT-80 Belgium (distinct from FR buyer BT-55)
    const ic = baseInvoice();
    delete ic.seller.vatId;
    ic.seller.taxRegistrationId = "12/345/67890";
    ic.sellerTaxRepresentative = {
      name: "Fiscal Rep GmbH",
      vatId: "DE136695976",
      address: { city: "Berlin", countryCode: "DE" },
    };
    ic.delivery = {
      countryCode: "BE",
      invoicingPeriod: { startDate: "2026-10-01", endDate: "2026-10-31" },
    };
    ic.lines[0].taxCategory = "K";
    ic.lines[0].taxPercent = 0;
    const icRecalc = recalculateInvoiceTotals(ic);
    icRecalc.taxBreakdown[0].exemptionReason = "Intra-community supply — Article 138 Council Directive 2006/112/EC";
    expect(validateInvoice(icRecalc).errors).toEqual([]);

    // Round-trip BT-80 (BE) distinct from BT-55 (FR)
    const ublRt = validateXmlRoundTrip(compileUblXml(icRecalc), "EN16931");
    expect(ublRt.invoice.delivery?.countryCode).toBe("BE");
    expect(ublRt.invoice.buyer.address.countryCode).toBe("FR");
    expect(ublRt.invoice.sellerTaxRepresentative?.vatId).toBe("DE136695976");

    // Missing BT-80 fails BR-IC-12
    const icNoCountry = structuredClone(icRecalc);
    delete icNoCountry.delivery!.countryCode;
    expect(validateInvoice(icNoCountry).errors.map((e) => e.ruleId)).toContain("BR-IC-12");

    // Category O prohibits VAT IDs (BR-O-02), omits Percent (BR-O-05), prohibits mixing (BR-O-11)
    const catO = baseInvoice();
    catO.lines[0].taxCategory = "O";
    delete catO.lines[0].taxPercent;
    const catORecalc = recalculateInvoiceTotals(catO);
    catORecalc.taxBreakdown[0].exemptionReason = "Outside scope of VAT";
    expect(validateInvoice(catORecalc).errors.map((e) => e.ruleId)).toContain("BR-O-02");
    delete catORecalc.seller.vatId;
    delete catORecalc.buyer.vatId;
    catORecalc.seller.legalRegistrationId = "HRB12345";
    expect(validateInvoice(catORecalc).errors).toEqual([]);
    expect(compileUblXml(catORecalc)).not.toContain("<cbc:Percent>");
    expect(compileCiiXml(catORecalc)).not.toContain("<ram:RateApplicablePercent>");
  });

  it("preserves XRechnung multi-tier #SKONTO# trailing newline without reducing payableAmount", () => {
    const inv = baseInvoice();
    inv.profile = "XRECHNUNG";
    inv.payment.paymentTerms = formatXRechnungSkonto([
      { days: 10, percent: 2, basisAmount: 1190 },
      { days: 20, percent: 1 },
    ]);
    const ubl = compileUblXml(inv);
    expect(ubl).toContain("#SKONTO#TAGE=10#PROZENT=2.00#BASISBETRAG=1190.00#\n#SKONTO#TAGE=20#PROZENT=1.00#\n</cbc:Note>");
    const rt = validateXmlRoundTrip(ubl, "XRECHNUNG");
    expect(rt.invoice.payment.paymentTerms?.endsWith("\n")).toBe(true);
    expect(rt.invoice.totals.payableAmount).toBe(1190);
  });

  it("R4-01: Stripe & safe auto-repair preserve negative prices, fractional prices, and zero-VAT ambiguity", async () => {
    const messyStripe = {
      object: "invoice",
      number: "STR-ZERO-1",
      created: 1791936000,
      currency: "eur",
      account_name: "SaaS GmbH",
      account_country: "DE",
      account_tax_ids: [{ value: "DE136695976" }],
      customer_name: "Buyer AG",
      customer_address: { country: "DE" },
      lines: {
        object: "list",
        data: [
          { description: "Credit adjustment", quantity: 1, unit_amount: -10000, tax_rates: [{ percentage: 0 }] },
          { description: "Metered usage", quantity: 1000, unit_amount_decimal: "0.485", tax_rates: [{ percentage: 19 }] },
        ],
      },
    };
    const mapped = await mapMessyInputToEn16931(messyStripe, { profile: "EN16931", allowAi: false });
    expect(mapped.invoice.lines[0].unitPrice).toBe(-100); // NOT clamped to 0!
    expect(mapped.invoice.lines[0].taxCategory).toBe(""); // NOT guessed as AE!
    expect(mapped.invoice.lines[1].unitPrice).toBe(0.00485);
    expect(mapped.invoice.payment.paymentTerms).toBeUndefined(); // NOT fabricated Net 30 days!
    expect(mapped.validation.errors.map((e) => e.ruleId)).toContain("BR-27");

    // applySafeAutoRepair must NOT flip negative price sign
    const repaired = applySafeAutoRepair(mapped.invoice, "EN16931");
    expect(repaired.lines[0].unitPrice).toBe(-100);
  });

  it("XML hardening rejects DOCTYPE, flags empty/whitespace elements (R008), and selects document-currency TaxTotal", () => {
    expect(() => validateXmlRoundTrip(`<!DOCTYPE foo [<!ENTITY xxe "bad">]><Invoice/>`)).toThrow(/DOCTYPE/);

    const withEmpty = compileUblXml(baseInvoice()).replace(
      "<cbc:DocumentCurrencyCode>EUR</cbc:DocumentCurrencyCode>",
      "<cbc:Note>   </cbc:Note>\n  <cbc:DocumentCurrencyCode>EUR</cbc:DocumentCurrencyCode>"
    );
    const rt = validateXmlRoundTrip(withEmpty, "PEPPOL-BIS-3");
    expect(rt.report.errors.map((e) => e.ruleId)).toContain("PEPPOL-EN16931-R008");

    // Dual TaxTotal where accounting currency (USD) appears BEFORE document currency (EUR)
    const dualTax = compileUblXml(baseInvoice()).replace(
      "  <cac:TaxTotal>",
      `  <cac:TaxTotal>\n    <cbc:TaxAmount currencyID="USD">210.00</cbc:TaxAmount>\n  </cac:TaxTotal>\n  <cac:TaxTotal>`
    );
    const dualRt = validateXmlRoundTrip(dualTax, "EN16931");
    expect(dualRt.invoice.totals.taxTotalAmount).toBe(190);
    expect(dualRt.report.valid).toBe(true);
  });

  it("European CSV batch: flags ambiguous 1.234, separates two suppliers with same invoice number, and separates currency totals", () => {
    expect(parseEuNumber("1.234", "unknown").ambiguous).toBe(true);
    expect(parseEuNumber("1.234,56", "unknown")).toMatchObject({ ok: true, value: 1234.56 });

    const csv = [
      "\uFEFFsep=;",
      "Rechnungsnummer;Rechnungsdatum;Fälligkeitsdatum;Währung;Verkäufer;USt-IdNr;Verkäufer Land;Kunde;Kunde Land;Bezeichnung;Menge;Einheit;Einzelpreis;MwSt",
      "2026-001;15.10.2026;14.11.2026;EUR;Alpha GmbH;DE136695976;Deutschland;Kunde A;DE;Beratung;2;Stunden;150,50;19",
      "2026-001;15.10.2026;14.11.2026;CHF;Beta AG;CH123456789;Schweiz;Kunde B;CH;Lizenz;1;Stück;1.000,00;8,1",
    ].join("\r\n");

    const batch = parseCsvBatch(csv, "EN16931");
    expect(batch.totalInvoices).toBe(2); // Two different suppliers NOT merged!
    expect(Object.keys(batch.totalsByCurrency).sort()).toEqual(["CHF", "EUR"]);
    expect(batch.totalsByCurrency.EUR.net).toBe(301);
    expect(batch.totalsByCurrency.CHF.net).toBe(1000);
  });

  it("R5-01: PDF admission rejects encrypted PDFs and FlateDecode decompression bombs BEFORE PDFDocument.load, and parses DE multilingual rows", () => {
    const encrypted = new TextEncoder().encode("%PDF-1.7\n1 0 obj << /Encrypt 2 0 R >> endobj\n");
    expect(scanPdfAdmission(encrypted)).toMatchObject({ ok: false, code: "PDF_ENCRYPTED" });

    // 5 MB of zeroes compresses to ~5 KB, exceeding 4 MB aggregate decoded ceiling
    const bombPayload = deflateSync(Buffer.alloc(5 * 1024 * 1024, 0x41));
    const bombPdf = Buffer.concat([
      Buffer.from("%PDF-1.7\n1 0 obj << /Filter /FlateDecode /Length " + bombPayload.length + " >>\nstream\n"),
      bombPayload,
      Buffer.from("\nendstream\nendobj\n"),
    ]);
    expect(scanPdfAdmission(bombPdf)).toMatchObject({ ok: false, code: "PDF_DECODE_BUDGET_EXCEEDED" });

    // German § 19 UStG Kleinunternehmer + Skonto text rows
    const deRows = [
      ["Rechnungsnummer: RE-2026-42"],
      ["Rechnungsdatum: 20.10.2026"],
      ["Verkäufer: Studio Nord"],
      ["Kunde: Agentur Süd"],
      ["Webdesign 5 Stunden 100,00 € 500,00 €"],
      ["Gemäß § 19 UStG wird keine Umsatzsteuer berechnet."],
      ["2% Skonto bei Zahlung innerhalb von 10 Tagen."],
      ["Gesamtbetrag: 500,00 €"],
    ];
    const parsed = parseMultilingualPdfRows(deRows);
    expect(parsed).toBeDefined();
    expect(parsed!.invoiceNumber).toBe("RE-2026-42");
    expect(parsed!.lines[0].taxCategory).toBe("E");
    expect(parsed!.payment.paymentTerms).toBe("#SKONTO#TAGE=10#PROZENT=2.00#\n");
  });
});

describe("Pillar 2 & 3: Agentic Chat Auth/Isolation, PendingPatch Approvals, AI Hard-Cap, Compile Controls & XSS-Safe Report", () => {
  it("R3-09, R3-10, R5-02: isolates conversations behind same IP, rejects bad Origins, blocks client state writes, and enforces PendingPatch approval", async () => {
    // 1. Bootstrap User A session
    const sessA = await exports.default.fetch("https://clearinvoice.pistacks.com/api/v1/chat/session", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.50" },
      body: JSON.stringify({}),
    });
    expect(sessA.status).toBe(200);
    const cookieA = sessA.headers.get("Set-Cookie")!.split(";")[0];
    expect(sessA.headers.get("Set-Cookie")).toContain("HttpOnly");
    const { conversationId } = (await sessA.json()) as { conversationId: string };
    expect(cookieA).not.toContain(conversationId); // Decoupled credential vs routing ID!

    // 2. Bootstrap User B behind the EXACT SAME IP
    const sessB = await exports.default.fetch("https://clearinvoice.pistacks.com/api/v1/chat/session", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.50" },
      body: JSON.stringify({}),
    });
    const cookieB = sessB.headers.get("Set-Cookie")!.split(";")[0];

    // 3. Unauthorized Origin on WS upgrade rejected
    const badOrigin = await exports.default.fetch(
      `https://clearinvoice.pistacks.com/agents/invoice-agent/${conversationId}`,
      { headers: { Cookie: cookieA, Upgrade: "websocket", Origin: "https://evil.example" } }
    );
    expect(badOrigin.status).toBe(403);

    // 4. BILLING_LEDGER unreachable via /agents/*
    const billingProbe = await exports.default.fetch(
      "https://clearinvoice.pistacks.com/agents/billing-ledger/ws_test",
      { headers: { Cookie: cookieA } }
    );
    expect(billingProbe.status).toBe(404);

    // 5. User A binds conversation, then User B is rejected with 403
    const initA = await exports.default.fetch(
      `https://clearinvoice.pistacks.com/agents/invoice-agent/${conversationId}/get-messages`,
      { headers: { Cookie: cookieA } }
    );
    expect(initA.status).toBe(200);

    const probeB = await exports.default.fetch(
      `https://clearinvoice.pistacks.com/agents/invoice-agent/${conversationId}/get-messages`,
      { headers: { Cookie: cookieB } }
    );
    expect(probeB.status).toBe(403);

    // 6. Verify routing/financial diffs require approval (R5-02)
    expect(isHarmlessAutoDiff({ fieldPath: "lines[id=1].unitCode", before: "hours", after: "HUR", actor: "assistant" })).toBe(true);
    expect(isHarmlessAutoDiff({ fieldPath: "buyer.endpointId", before: "a@b.de", after: "c@d.de", actor: "assistant" })).toBe(false);
    expect(isHarmlessAutoDiff({ fieldPath: "buyerReference", before: "A", after: "B", actor: "assistant" })).toBe(false);
    expect(isHarmlessAutoDiff({ fieldPath: "seller.contact.phone", before: "111", after: "222", actor: "assistant" })).toBe(false);
    expect(isHarmlessAutoDiff({ fieldPath: "payment.iban", before: "DE99...", after: "DE89...", actor: "assistant" })).toBe(false);

    // 7. Verify InvoiceAgent server-authoritative state + batch A -> B -> A persistence + reset wipe
    const stub = env.INVOICE_AGENT.getByName(conversationId);
    const invA = baseInvoice();
    const invB = { ...baseInvoice(), invoiceNumber: "INV-BATCH-B" };
    const loadedA = await stub.loadInvoice({ invoiceId: "batch_A", rawInvoice: invA });
    expect(loadedA.revision).toBe(1);
    const editedA = await stub.applyManualEdit({
      invoiceId: "batch_A",
      expectedRevision: 1,
      invoice: { ...invA, orderReference: "PO-A-99" },
    });
    expect(editedA.revision).toBe(2);

    // Switch to B, then back to A -> A's revision 2 survives!
    await stub.loadInvoice({ invoiceId: "batch_B", rawInvoice: invB });
    const restoredA = await stub.loadInvoice({ invoiceId: "batch_A", rawInvoice: invA });
    expect(restoredA.revision).toBe(2);
    expect(restoredA.invoice.orderReference).toBe("PO-A-99");

    // Client-originated setState rejected by validateStateChange
    await expect(
      runInDurableObject(stub, (inst) => {
        inst.validateStateChange(inst.initialState, {} as any);
      })
    ).rejects.toThrow(/forbidden/i);

    // Reset wipes all invoices and increments sessionGeneration
    const reset = await stub.resetInvoiceSession();
    expect(reset.sessionGeneration).toBeGreaterThan(1);
    expect(await stub.getAuthoritativeInvoice("batch_A", "wrong-owner")).toEqual({ authorized: false });
  });

  it("P0-01, P0-02, P0-03, P0-04, P0-05, P0-19, P1-12, P1-16, P1-21, P1-22: adversarial security & correctness regressions", async () => {
    // P0-04: classifyStructuralChanges catches unmasked nested fields & non-alias unit changes
    const inv1 = baseInvoice();
    const invContact = structuredClone(inv1);
    invContact.seller.contact!.name = "Other Person";
    expect(classifyStructuralChanges(inv1, invContact).requiresApproval).toBe(true);

    const invUnitSwap = structuredClone(inv1);
    invUnitSwap.lines[0].unitCode = "KGM"; // HUR -> KGM is NOT an alias!
    expect(classifyStructuralChanges(inv1, invUnitSwap).requiresApproval).toBe(true);

    const invAlias = structuredClone(inv1);
    invAlias.lines[0].unitCode = "hours";
    const invNorm = structuredClone(inv1);
    invNorm.lines[0].unitCode = "HUR";
    expect(classifyStructuralChanges(invAlias, invNorm).requiresApproval).toBe(false);

    // P0-05: Indirect /Length reference rejected in PDF admission
    const indirectPdf = new TextEncoder().encode(
      "%PDF-1.7\n1 0 obj << /Filter /FlateDecode /Length 2 0 R >>\nstream\nabc\nendstream\nendobj\n"
    );
    expect(scanPdfAdmission(indirectPdf)).toMatchObject({ ok: false, code: "PDF_MALFORMED" });

    // P1-12: AE/K require explicit taxPercent === 0
    const aeMissingPct = baseInvoice();
    aeMissingPct.lines[0].taxCategory = "AE";
    delete aeMissingPct.lines[0].taxPercent;
    expect(validateInvoice(aeMissingPct).errors.map((e) => e.ruleId)).toContain("BR-AE-05");

    // P1-16: Empty sellerTaxRepresentative {} still triggers BG-11 rules
    const emptyRep = baseInvoice();
    emptyRep.sellerTaxRepresentative = {};
    expect(validateInvoice(emptyRep).errors.map((e) => e.ruleId)).toEqual(
      expect.arrayContaining(["BR-18", "BR-19", "BR-56"])
    );

    // P1-22: Lowercase IBAN masked in report across invoiceNumber & party names
    const lcIban = baseInvoice();
    lcIban.seller.name = "Pay de89370400440532013000 GmbH";
    const lcRep = buildValidationReportData({
      invoice: lcIban,
      validation: validateInvoice(lcIban),
      provenance: "stateless-client-submitted",
    });
    expect(lcRep.sellerName).not.toContain("de89370400440532013000");

    // P0-01 & P0-19: Cross-owner /api/v1/report & managed /api/v1/compile return 403 (never fall back!)
    const sessA = await exports.default.fetch("https://clearinvoice.pistacks.com/api/v1/chat/session", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.77" },
      body: JSON.stringify({}),
    });
    const cookieA = sessA.headers.get("Set-Cookie")!.split(";")[0];
    const { conversationId } = (await sessA.json()) as { conversationId: string };
    await exports.default.fetch(
      `https://clearinvoice.pistacks.com/agents/invoice-agent/${conversationId}/get-messages`,
      { headers: { Cookie: cookieA } }
    );
    const stubA = env.INVOICE_AGENT.getByName(conversationId);
    await stubA.loadInvoice({ invoiceId: "inv_owned", rawInvoice: baseInvoice() });

    const sessB = await exports.default.fetch("https://clearinvoice.pistacks.com/api/v1/chat/session", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.77" },
      body: JSON.stringify({}),
    });
    const cookieB = sessB.headers.get("Set-Cookie")!.split(";")[0];

    const crossRep = await exports.default.fetch("https://clearinvoice.pistacks.com/api/v1/report", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieB },
      body: JSON.stringify({ conversationId, invoiceId: "inv_owned", invoice: baseInvoice(), format: "json" }),
    });
    expect(crossRep.status).toBe(403);

    const crossCompile = await exports.default.fetch("https://clearinvoice.pistacks.com/api/v1/compile", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieB },
      body: JSON.stringify({ conversationId, invoiceId: "inv_owned", format: "ubl" }),
    });
    expect(crossCompile.status).toBe(403);

    // P0-02 & P1-21: Idempotency-Key conflict on different invoice returns 409, and unrelated receipt not attached to report
    const invX = baseInvoice();
    const invY = { ...baseInvoice(), invoiceNumber: "INV-DIFFERENT-999" };
    const idemKey = `idem_${crypto.randomUUID()}`;
    const comp1 = await exports.default.fetch("https://clearinvoice.pistacks.com/api/v1/compile", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "CF-Connecting-IP": "198.51.100.201",
        "Idempotency-Key": idemKey,
      },
      body: JSON.stringify({ invoice: invX, profile: "EN16931", format: "ubl" }),
    });
    expect(comp1.status).toBe(200);
    const receiptId = comp1.headers.get("X-Export-Receipt-Id");
    expect(receiptId).toBeTruthy();

    const compConflict = await exports.default.fetch("https://clearinvoice.pistacks.com/api/v1/compile", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "CF-Connecting-IP": "198.51.100.201",
        "Idempotency-Key": idemKey,
      },
      body: JSON.stringify({ invoice: invY, profile: "EN16931", format: "ubl" }),
    });
    expect(compConflict.status).toBe(409);

    // P1-21: Attaching invX's receiptId to invY's report must NOT attach invX's artifacts
    const repY = await exports.default.fetch("https://clearinvoice.pistacks.com/api/v1/report", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.201" },
      body: JSON.stringify({ invoice: invY, format: "json", receiptId }),
    });
    expect(repY.status).toBe(200);
    const repYJson = (await repY.json()) as { receiptId: string | null; exportedArtifacts: unknown[] };
    expect(repYJson.receiptId).toBeNull();
    expect(repYJson.exportedArtifacts).toEqual([]);

    // P0-03: commitExportReceipt without live reservation throws
    const ledger = env.BILLING_LEDGER.getByName("ws_forged_rcpt");
    await ledger.getQuotaSnapshot("ws_forged_rcpt");
    let commitErr: unknown = null;
    try {
      await ledger.commitExportReceipt({
        workspaceId: "ws_forged_rcpt",
        reservationId: "resv_does_not_exist",
        requestFingerprint: "fp_fake",
        operation: "rest:/api/v1/compile",
        profile: "EN16931",
        artifacts: [],
      });
    } catch (err) {
      commitErr = err;
    }
    expect(String(commitErr)).toMatch(/reservation/i);
  });

  it("R2-01..R2-13: Round 2 adversarial regressions (duplicate line IDs, durable reviewItems, SDK wipe, settled AI reuse, PDF framing, scientific notation, receipt content binding, expired commit, exemption reasons, IBAN lineId, MCP compat)", async () => {
    // R2-01: Duplicate line IDs with material mutation MUST require approval
    const dupA = baseInvoice();
    dupA.lines = [
      { id: "1", name: "Item A", quantity: 10, unitCode: "C62", unitPrice: 100, lineNetAmount: 1000, taxCategory: "S", taxPercent: 19 },
      { id: "1", name: "Item B", quantity: 1, unitCode: "C62", unitPrice: 50, lineNetAmount: 50, taxCategory: "S", taxPercent: 19 },
    ];
    const dupB = structuredClone(dupA);
    dupB.lines[0].quantity = 20;
    dupB.lines[0].unitPrice = 50;
    const dupRecalc = recalculateInvoiceTotals(dupB);
    expect(classifyStructuralChanges(dupA, dupRecalc).requiresApproval).toBe(true);

    // R2-02: Omitting reviewItems in applyManualEdit MUST NOT erase REVIEW_REQUIRED; managed compile requires numeric revision
    const sess = await exports.default.fetch("https://clearinvoice.pistacks.com/api/v1/chat/session", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.88" },
      body: JSON.stringify({}),
    });
    const cookie = sess.headers.get("Set-Cookie")!.split(";")[0];
    const { conversationId } = (await sess.json()) as { conversationId: string };
    await exports.default.fetch(
      `https://clearinvoice.pistacks.com/agents/invoice-agent/${conversationId}/get-messages`,
      { headers: { Cookie: cookie } }
    );
    const agentStub = env.INVOICE_AGENT.getByName(conversationId);
    const revInv = {
      ...baseInvoice(),
      reviewItems: [{ code: "CSV_HEADER_CONFLICT", fieldPath: "csv", message: "Duplicate header column" }],
    };
    await agentStub.loadInvoice({ invoiceId: "inv_rev", rawInvoice: revInv });
    const stripped = structuredClone(baseInvoice());
    delete (stripped as any).reviewItems;
    const afterManual = await agentStub.applyManualEdit({
      invoiceId: "inv_rev",
      expectedRevision: 1,
      invoice: stripped,
    });
    expect(afterManual.validation.status).toBe("REVIEW_REQUIRED");

    const missingRevCompile = await exports.default.fetch("https://clearinvoice.pistacks.com/api/v1/compile", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ conversationId, invoiceId: "inv_rev", format: "ubl" }),
    });
    expect(missingRevCompile.status).toBe(400);

    // R2-03: resetInvoiceSession wipes actual cf_agents_session_messages table
    await (runInDurableObject as any)(agentStub, async (inst: any) => {
      await inst.persistMessages([
        { id: "m1", role: "user", parts: [{ type: "text", text: "secret invoice text" }] },
      ]);
    });
    const beforeMsgs = await (runInDurableObject as any)(agentStub, (inst: any) =>
      inst.ctx.storage.sql.exec("SELECT COUNT(*) AS cnt FROM cf_agents_session_messages").one().cnt
    );
    expect(beforeMsgs).toBeGreaterThanOrEqual(1);
    await agentStub.resetInvoiceSession();
    const remainingMsgs = await (runInDurableObject as any)(agentStub, (inst: any) =>
      inst.ctx.storage.sql.exec("SELECT COUNT(*) AS cnt FROM cf_agents_session_messages").one().cnt
    );
    expect(remainingMsgs).toBe(0);

    // R2-05: Settled AI reservation cannot be reused with same idempotencyKey
    const aiWs = "ws_ai_reuse_test";
    const aiLedger = env.BILLING_LEDGER.getByName(aiWs);
    await aiLedger.getQuotaSnapshot(aiWs);
    const r1 = await aiLedger.reserveAiTokens({
      workspaceId: aiWs,
      reservationId: "air_1",
      idempotencyKey: "k_settled_1",
      maxTokens: 1000,
    });
    expect(r1.ok).toBe(true);
    await aiLedger.reconcileAiTokens({ workspaceId: aiWs, reservationId: "air_1", actualTokens: 500 });
    const rReuse = await aiLedger.reserveAiTokens({
      workspaceId: aiWs,
      reservationId: "air_2",
      idempotencyKey: "k_settled_1",
      maxTokens: 1000,
    });
    expect(rReuse.ok).toBe(false);

    // R2-06: Contradictory PDF /Length rejected with PDF_MALFORMED
    const badLenPdf = new TextEncoder().encode(
      "%PDF-1.7\n1 0 obj << /Length 100 >>\nstream\nabc\nendstream\nendobj\n"
    );
    expect(scanPdfAdmission(badLenPdf)).toMatchObject({ ok: false, code: "PDF_MALFORMED" });

    // R2-07: Scientific notation 0.00000000001 × 1e9 MUST trigger PRECISION_EXCEEDED / REVIEW_REQUIRED (not silently 0.00!)
    const sciInv = baseInvoice();
    sciInv.lines[0].quantity = 1_000_000_000;
    sciInv.lines[0].unitPrice = 0.00000000001;
    sciInv.lines[0].lineNetAmount = 0.01;
    sciInv.lines[0].taxCategory = "Z";
    sciInv.lines[0].taxPercent = 0;
    sciInv.taxBreakdown = [{ taxCategory: "Z", taxPercent: 0, taxableAmount: 0.01, taxAmount: 0 }];
    sciInv.totals = {
      sumOfLineNetAmounts: 0.01,
      taxExclusiveAmount: 0.01,
      taxTotalAmount: 0,
      taxInclusiveAmount: 0.01,
      payableAmount: 0.01,
    };
    const sciVal = validateInvoice(sciInv);
    expect(sciVal.status).toBe("REVIEW_REQUIRED");
    expect((sciVal.reviewItems ?? []).some((r) => r.code === "PRECISION_EXCEEDED")).toBe(true);

    // R2-10: Same invoice number across different suppliers MUST NOT attach supplier A's receipt to supplier B's report
    const supA = baseInvoice();
    const supB = structuredClone(baseInvoice());
    supB.seller.name = "Completely Different Supplier GmbH";
    const compA = await exports.default.fetch("https://clearinvoice.pistacks.com/api/v1/compile", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.215" },
      body: JSON.stringify({ invoice: supA, profile: "EN16931", format: "ubl" }),
    });
    expect(compA.status).toBe(200);
    const rcptA = compA.headers.get("X-Export-Receipt-Id");
    const repB = await exports.default.fetch("https://clearinvoice.pistacks.com/api/v1/report", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.215" },
      body: JSON.stringify({ invoice: supB, profile: "EN16931", format: "json", receiptId: rcptA }),
    });
    const repBJson = (await repB.json()) as { receiptId: string | null; exportedArtifacts: unknown[] };
    expect(repBJson.receiptId).toBeNull();
    expect(repBJson.exportedArtifacts).toEqual([]);

    // R2-11: Expired export reservation MUST NOT commit
    const expWs = "ws_exp_commit_test";
    const expLedger = env.BILLING_LEDGER.getByName(expWs);
    await expLedger.getQuotaSnapshot(expWs);
    await expLedger.reserveExportCredit({
      workspaceId: expWs,
      reservationId: "exp_old",
      requestFingerprint: "fp_old",
      units: 1,
    });
    await (runInDurableObject as any)(expLedger, (inst: any) => {
      inst.ctx.storage.sql.exec("UPDATE export_reservations SET expires_at = 1 WHERE reservation_id = 'exp_old'");
    });
    let expErr: unknown = null;
    try {
      await expLedger.commitExportReceipt({
        workspaceId: expWs,
        reservationId: "exp_old",
        requestFingerprint: "fp_old",
        operation: "rest:/api/v1/compile",
        profile: "EN16931",
        artifacts: [],
      });
    } catch (e) {
      expErr = e;
    }
    expect(String(expErr)).toMatch(/expired/i);

    // R2-12: recalculateInvoiceTotals MUST NOT invent statutory exemptionReason for AE
    const aeInv = baseInvoice();
    aeInv.lines[0].taxCategory = "AE";
    aeInv.lines[0].taxPercent = 0;
    const aeRecalc = recalculateInvoiceTotals(aeInv);
    expect(aeRecalc.taxBreakdown[0].exemptionReason).toBeUndefined();

    // R2-13: IBAN used as line.id is masked in JSON and HTML report diffs
    const ibanLineOrig = baseInvoice();
    ibanLineOrig.lines[0].id = "DE89370400440532013000";
    const ibanLineMod = structuredClone(ibanLineOrig);
    ibanLineMod.lines[0].name = "Updated Consulting";
    const ibanRep = buildValidationReportData({
      invoice: ibanLineMod,
      originalInvoice: ibanLineOrig,
      validation: validateInvoice(ibanLineMod),
      provenance: "stateless-client-submitted",
    });
    expect(JSON.stringify(ibanRep)).not.toContain("DE89370400440532013000");
    expect(renderValidationReportHtml(ibanRep)).not.toContain("DE89370400440532013000");

    // R2-09: MCP map_and_compile_einvoice rejects incompatible FACTUR-X + ubl
    const mcpBad = await exports.default.fetch("https://clearinvoice.pistacks.com/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.215" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 77,
        method: "tools/call",
        params: {
          name: "map_and_compile_einvoice",
          arguments: { input: baseInvoice(), profile: "FACTUR-X", outputFormat: "ubl" },
        },
      }),
    });
    const mcpJson = (await mcpBad.json()) as { error?: { message: string } };
    expect(mcpJson.error?.message).toMatch(/not valid for profile 'FACTUR-X'/i);
  });

  it("R3-01..R3-11: Round 3 regressions (Shopify exact rational net, MCP failed-invoice 0-debit, managed receipt reset isolation, PDF short-length & DCT/JPX reject, REVIEW_REQUIRED draft block, final review resolution)", async () => {
    // R3-01: Shopify taxes_included 30000 × €1.00 @ 20% VAT MUST preserve exact €30,000.00 gross (NOT €29,999.99!)
    const shopifyExact = await mapMessyInputToEn16931(
      {
        name: "#1001",
        created_at: "2026-10-15T10:00:00Z",
        currency: "EUR",
        taxes_included: true,
        shop: { legal_name: "Shop GmbH", vat_id: "DE136695976", country_code: "DE", iban: "DE89370400440532013000" },
        billing_address: { company: "Buyer AG", country_code: "DE" },
        payment_terms: { payment_terms_name: "Net 30 days" },
        shipping_lines: [],
        line_items: [{ title: "Item", quantity: 30000, price: "1.00", tax_lines: [{ rate: 0.2 }] }],
      },
      { profile: "EN16931", allowAi: false }
    );
    expect(shopifyExact.invoice.totals.taxExclusiveAmount).toBe(25000);
    expect(shopifyExact.invoice.totals.taxTotalAmount).toBe(5000);
    expect(shopifyExact.invoice.totals.taxInclusiveAmount).toBe(30000);
    expect(shopifyExact.validation.status).toBe("INTERNAL_CHECKS_PASSED");

    // R3-02: MCP map_and_compile_einvoice on FAILED invoice returns diagnostics, ZERO artifacts, ZERO quota consumed
    const failedInv = baseInvoice();
    delete failedInv.dueDate;
    delete failedInv.payment.paymentTerms;
    const mcpFail = await exports.default.fetch("https://clearinvoice.pistacks.com/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.222" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 88,
        method: "tools/call",
        params: {
          name: "map_and_compile_einvoice",
          arguments: { input: failedInv, profile: "EN16931", outputFormat: "ubl" },
        },
      }),
    });
    const mcpFailJson = (await mcpFail.json()) as any;
    expect(mcpFailJson.result.structuredContent.validation.status).toBe("FAILED");
    expect(mcpFailJson.result.structuredContent.artifacts).toEqual({});
    expect(mcpFailJson.result.structuredContent.receiptId).toBeUndefined();
    expect(mcpFailJson.result.structuredContent.quota.quotaUsed).toBe(0);

    // R3-03 & R3-08: Managed receipt MUST require content hash equality after reset; resolving final review item clears REVIEW_REQUIRED
    const sessR3 = await exports.default.fetch("https://clearinvoice.pistacks.com/api/v1/chat/session", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.91" },
      body: JSON.stringify({}),
    });
    const cookieR3 = sessR3.headers.get("Set-Cookie")!.split(";")[0];
    const { conversationId: convR3 } = (await sessR3.json()) as { conversationId: string };
    await exports.default.fetch(
      `https://clearinvoice.pistacks.com/agents/invoice-agent/${convR3}/get-messages`,
      { headers: { Cookie: cookieR3 } }
    );
    const stubR3 = env.INVOICE_AGENT.getByName(convR3);
    // R3-08: Resolving final review item clears REVIEW_REQUIRED -> INTERNAL_CHECKS_PASSED
    const invRev = {
      ...baseInvoice(),
      reviewItems: [{ code: "CSV_HEADER_CONFLICT", fieldPath: "csv", message: "Duplicate header" }],
    };
    await stubR3.loadInvoice({ invoiceId: "same", rawInvoice: invRev });
    const resolved = await stubR3.applyManualEdit({
      invoiceId: "same",
      expectedRevision: 1,
      invoice: invRev,
      resolvedReviewCodes: ["CSV_HEADER_CONFLICT"],
    });
    expect(resolved.validation.status).toBe("INTERNAL_CHECKS_PASSED");
    expect(resolved.invoice.reviewItems).toBeUndefined();

    // Compile invoice A (id="same", rev=2), reset session, load DIFFERENT invoice B (id="same", rev=1)
    const compManaged = await exports.default.fetch("https://clearinvoice.pistacks.com/api/v1/compile", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieR3, "CF-Connecting-IP": "203.0.113.91" },
      body: JSON.stringify({ conversationId: convR3, invoiceId: "same", revision: 2, profile: "EN16931", format: "ubl" }),
    });
    expect(compManaged.status).toBe(200);
    const rcptManaged = compManaged.headers.get("X-Export-Receipt-Id");
    expect(rcptManaged).toBeTruthy();

    await stubR3.resetInvoiceSession();
    const otherInv = { ...baseInvoice(), invoiceNumber: "OTHER-INV-999" };
    await stubR3.loadInvoice({ invoiceId: "same", rawInvoice: otherInv });
    const repOther = await exports.default.fetch("https://clearinvoice.pistacks.com/api/v1/report", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieR3, "CF-Connecting-IP": "203.0.113.91" },
      body: JSON.stringify({ conversationId: convR3, invoiceId: "same", profile: "EN16931", format: "json", receiptId: rcptManaged }),
    });
    const repOtherJson = (await repOther.json()) as { receiptId: string | null; exportedArtifacts: unknown[] };
    expect(repOtherJson.receiptId).toBeNull();
    expect(repOtherJson.exportedArtifacts).toEqual([]);

    // R3-06: Short declared /Length and unsafe/chained filters rejected; standard JPEG/JPX image filters admitted for real ZUGFeRD PDFs
    const shortLenPdf = new TextEncoder().encode("%PDF-1.7\n1 0 obj << /Length 1 >>\nstream\nabc\nendstream\nendobj\n");
    expect(scanPdfAdmission(shortLenPdf)).toMatchObject({ ok: false, code: "PDF_MALFORMED" });
    const dctPdf = new TextEncoder().encode("%PDF-1.7\n1 0 obj << /Filter /DCTDecode /Length 3 >>\nstream\nabc\nendstream\nendobj\n");
    expect(scanPdfAdmission(dctPdf)).toMatchObject({ ok: true });
    const jpxPdf = new TextEncoder().encode("%PDF-1.7\n1 0 obj << /Filter /JPXDecode /Length 3 >>\nstream\nabc\nendstream\nendobj\n");
    expect(scanPdfAdmission(jpxPdf)).toMatchObject({ ok: true });
    const lzwPdf = new TextEncoder().encode("%PDF-1.7\n1 0 obj << /Filter /LZWDecode /Length 3 >>\nstream\nabc\nendstream\nendobj\n");
    expect(scanPdfAdmission(lzwPdf)).toMatchObject({ ok: false, code: "PDF_UNSUPPORTED_FILTER" });
    const chainedPdf = new TextEncoder().encode("%PDF-1.7\n1 0 obj << /Filter [/FlateDecode /ASCIIHexDecode] /Length 3 >>\nstream\nabc\nendstream\nendobj\n");
    expect(scanPdfAdmission(chainedPdf)).toMatchObject({ ok: false, code: "PDF_UNSUPPORTED_FILTER" });

    // R3-07: REVIEW_REQUIRED invoice MUST be rejected (422) even when allowInvalidDraft: true
    const revCompile = await exports.default.fetch("https://clearinvoice.pistacks.com/api/v1/compile", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.223" },
      body: JSON.stringify({ invoice: invRev, profile: "EN16931", format: "ubl", allowInvalidDraft: true }),
    });
    expect(revCompile.status).toBe(422);
    expect((await revCompile.json() as any).error).toBe("INVOICE_REVIEW_REQUIRED");
  });

  it("R4-01..R4-10: Round 4 regressions (Shopify tax-inclusive shipping, genuine sample 0-debit on managed REST & MCP, positive managed receipt round-trip, invalid AI response token accounting, unresolved PDF metadata, combined FAILED+REVIEW_REQUIRED block)", async () => {
    // R4-01: Shopify taxes_included €120 merchandise + €12 shipping @ 20% VAT -> exact €132.00 gross (NOT €134.40!)
    const shopifyShip = await mapMessyInputToEn16931(
      {
        name: "#2001",
        created_at: "2026-10-15T10:00:00Z",
        currency: "EUR",
        taxes_included: true,
        total_price: "132.00",
        tax_lines: [{ rate: 0.2 }],
        shop: { legal_name: "Shop GmbH", vat_id: "DE136695976", country_code: "DE", iban: "DE89370400440532013000" },
        billing_address: { company: "Buyer AG", country_code: "DE" },
        payment_terms: { payment_terms_name: "Net 30 days" },
        shipping_lines: [{ title: "Express", price: "12.00", tax_lines: [{ rate: 0.2 }] }],
        line_items: [{ title: "Item", quantity: 1, price: "120.00", tax_lines: [{ rate: 0.2 }] }],
      },
      { profile: "EN16931", allowAi: false }
    );
    expect(shopifyShip.invoice.totals.taxExclusiveAmount).toBe(110);
    expect(shopifyShip.invoice.totals.taxTotalAmount).toBe(22);
    expect(shopifyShip.invoice.totals.taxInclusiveAmount).toBe(132);
    expect(shopifyShip.validation.status).toBe("INTERNAL_CHECKS_PASSED");

    // R4-02 (MCP) & R4-03 (positive managed receipt round-trip):
    const { SAMPLE_STRIPE_INVOICE_JSON } = await import("../src/ai/samples");
    const mcpSample = await exports.default.fetch("https://clearinvoice.pistacks.com/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.240" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 99,
        method: "tools/call",
        params: {
          name: "map_and_compile_einvoice",
          arguments: { input: SAMPLE_STRIPE_INVOICE_JSON, isSample: true, profile: "FACTUR-X", outputFormat: "cii" },
        },
      }),
    });
    const mcpSampleJson = (await mcpSample.json()) as any;
    expect(mcpSampleJson.result.structuredContent.validation.status).toBe("INTERNAL_CHECKS_PASSED");
    expect(mcpSampleJson.result.structuredContent.quota.quotaUsed).toBe(0);
    expect(mcpSampleJson.result.structuredContent.receiptId).toBeUndefined();

    // Positive managed receipt round-trip: compile managed invoice -> immediately request report -> artifacts attached!
    const sessR4 = await exports.default.fetch("https://clearinvoice.pistacks.com/api/v1/chat/session", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.95" },
      body: JSON.stringify({}),
    });
    const cookieR4 = sessR4.headers.get("Set-Cookie")!.split(";")[0];
    const { conversationId: convR4 } = (await sessR4.json()) as { conversationId: string };
    await exports.default.fetch(
      `https://clearinvoice.pistacks.com/agents/invoice-agent/${convR4}/get-messages`,
      { headers: { Cookie: cookieR4 } }
    );
    const stubR4 = env.INVOICE_AGENT.getByName(convR4);
    await stubR4.loadInvoice({ invoiceId: "pos_rcpt", rawInvoice: baseInvoice() });
    const compPos = await exports.default.fetch("https://clearinvoice.pistacks.com/api/v1/compile", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieR4, "CF-Connecting-IP": "203.0.113.95" },
      body: JSON.stringify({ conversationId: convR4, invoiceId: "pos_rcpt", revision: 1, profile: "EN16931", format: "ubl" }),
    });
    expect(compPos.status).toBe(200);
    const posRcptId = compPos.headers.get("X-Export-Receipt-Id");
    expect(posRcptId).toBeTruthy();

    const repPos = await exports.default.fetch("https://clearinvoice.pistacks.com/api/v1/report", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieR4, "CF-Connecting-IP": "203.0.113.95" },
      body: JSON.stringify({ conversationId: convR4, invoiceId: "pos_rcpt", profile: "EN16931", format: "json", receiptId: posRcptId }),
    });
    const repPosJson = (await repPos.json()) as { receiptId: string | null; exportedArtifacts: unknown[] };
    expect(repPosJson.receiptId).toBe(posRcptId);
    expect(repPosJson.exportedArtifacts.length).toBe(1);

    // R4-04: Synthetic AI returning unparseable output still sets aiAttempted=true & records reported tokens!
    const fakeAi = {
      run: async () => ({ response: "not valid json at all", usage: { total_tokens: 2300 } }),
    } as unknown as Ai;
    const aiRes = await mapMessyInputToEn16931("Invoice: TEST-AI-1\nSeller: Acme", { ai: fakeAi, allowAi: true });
    expect(aiRes.aiAttempted).toBe(true);
    expect(aiRes.usedWorkersAi).toBe(false);
    expect(aiRes.aiTokensUsed).toBeGreaterThanOrEqual(2300);

    // R4-06: Missing /Length and indirect /Filter rejected fail-closed
    const noLenPdf = new TextEncoder().encode("%PDF-1.7\n1 0 obj << >>\nstream\nabc\nendstream\nendobj\n");
    expect(scanPdfAdmission(noLenPdf)).toMatchObject({ ok: false, code: "PDF_MALFORMED" });
    const indirectFilterPdf = new TextEncoder().encode("%PDF-1.7\n1 0 obj << /Length 3 /Filter 5 0 R >>\nstream\nabc\nendstream\nendobj\n");
    expect(scanPdfAdmission(indirectFilterPdf)).toMatchObject({ ok: false, code: "PDF_UNSUPPORTED_FILTER" });

    // R4-07: Combined FAILED + REVIEW_REQUIRED rejected with 422 INVOICE_REVIEW_REQUIRED even with allowInvalidDraft: true
    const combinedBad = {
      ...baseInvoice(),
      reviewItems: [{ code: "CSV_HEADER_CONFLICT", fieldPath: "invoice.csvConflict[0]", message: "Conflict" }],
    };
    delete combinedBad.dueDate;
    delete combinedBad.payment.paymentTerms;
    const combRes = await exports.default.fetch("https://clearinvoice.pistacks.com/api/v1/compile", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.241" },
      body: JSON.stringify({ invoice: combinedBad, profile: "EN16931", format: "ubl", allowInvalidDraft: true }),
    });
    expect(combRes.status).toBe(422);
    expect((await combRes.json() as any).error).toBe("INVOICE_REVIEW_REQUIRED");
  });

  it("R5-01..R5-06: Round 5 regressions (ERP priceBaseQuantity preservation, Shopify zero-qty & zero-gross, raw string decimal precision >8dp, mixed AI success+fail conservative settle, workspace cookie rebinding)", async () => {
    // R5-01: Generic ERP mapper MUST preserve priceBaseQuantity & priceBaseUnitCode (3000 × €1 / 3 = €1,000, NOT €3,000!)
    const erpBase = baseInvoice();
    erpBase.lines = [
      {
        id: "1",
        name: "Consulting",
        quantity: 3000,
        unitCode: "C62",
        unitPrice: 1,
        priceBaseQuantity: 3,
        priceBaseUnitCode: "C62",
        lineNetAmount: 1000,
        taxCategory: "S",
        taxPercent: 19,
      },
    ];
    const erpMapped = await mapMessyInputToEn16931(erpBase, { profile: "EN16931", allowAi: false });
    expect(erpMapped.invoice.lines[0].priceBaseQuantity).toBe(3);
    expect(erpMapped.invoice.lines[0].priceBaseUnitCode).toBe("C62");
    expect(erpMapped.invoice.lines[0].lineNetAmount).toBe(1000);
    expect(erpMapped.invoice.totals.taxInclusiveAmount).toBe(1190);
    expect(erpMapped.validation.status).toBe("INTERNAL_CHECKS_PASSED");

    // R5-02: Shopify quantity=0 & total_price="0.00" MUST NOT fabricate quantity=1 or €144 gross!
    const shopifyZero = await mapMessyInputToEn16931(
      {
        name: "#ZERO-1",
        created_at: "2026-10-15T10:00:00Z",
        currency: "EUR",
        taxes_included: false,
        total_price: "0.00",
        tax_lines: [{ rate: 0.2 }],
        shop: { legal_name: "Shop GmbH", vat_id: "DE136695976", country_code: "DE", iban: "DE89370400440532013000" },
        billing_address: { company: "Buyer AG", country_code: "DE" },
        payment_terms: { payment_terms_name: "Net 30 days" },
        shipping_lines: [],
        line_items: [{ title: "Item", quantity: 0, price: "120.00", tax_lines: [{ rate: 0.2 }] }],
      },
      { profile: "EN16931", allowAi: false }
    );
    expect(shopifyZero.invoice.lines[0].quantity).toBe(0);
    expect(shopifyZero.invoice.totals.taxInclusiveAmount).toBe(0);
    expect(shopifyZero.validation.status).toBe("REVIEW_REQUIRED");

    // R5-03: Raw string "1.00000000000000001" MUST trigger PRECISION_EXCEEDED before Number() coercion
    const precErp = structuredClone(baseInvoice()) as any;
    precErp.lines[0].quantity = 1;
    precErp.lines[0].unitPrice = "1.00000000000000001";
    precErp.lines[0].lineNetAmount = 1;
    const precMapped = await mapMessyInputToEn16931(precErp, { profile: "EN16931", allowAi: false });
    expect(precMapped.validation.status).toBe("REVIEW_REQUIRED");
    expect((precMapped.invoice.reviewItems ?? []).some((r) => r.code === "PRECISION_EXCEEDED")).toBe(true);

    // R5-04: Mixed AI success (150 tokens) + second-call throw MUST set aiCallFailed=true so caller settles conservatively
    let callCount = 0;
    const mixedAi = {
      run: async () => {
        callCount++;
        if (callCount === 1) return { response: "not json", usage: { total_tokens: 150 } };
        throw new Error("provider timeout");
      },
    } as unknown as Ai;
    const mixedRes = await mapMessyInputToEn16931("Invoice: MIX-1\nSeller: Acme", { ai: mixedAi, allowAi: true });
    expect(mixedRes.aiAttempted).toBe(true);
    expect(mixedRes.aiCallFailed).toBe(true);
    expect(mixedRes.aiTokensUsed).toBe(150);

    // R5-06: /api/v1/chat/session MUST replace existing ci_workspace cookie when switching to a different verified Bearer key
    const k1 = await (await exports.default.fetch("https://clearinvoice.pistacks.com/api/v1/keys", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label: "WS A" }),
    })).json() as { apiKey: string };
    const k2 = await (await exports.default.fetch("https://clearinvoice.pistacks.com/api/v1/keys", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label: "WS B" }),
    })).json() as { apiKey: string };
    const rebindRes = await exports.default.fetch("https://clearinvoice.pistacks.com/api/v1/chat/session", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${k2.apiKey}`,
        Cookie: `ci_workspace=${k1.apiKey}`,
      },
      body: JSON.stringify({}),
    });
    expect(rebindRes.status).toBe(200);
    const setCookies = rebindRes.headers.get("Set-Cookie") ?? "";
    expect(setCookies).toContain(`ci_workspace=${k2.apiKey}`);
  });

  it("R6-01..R6-05: Round 6 regressions (VAT permutation invariance, Stripe multi-discount, contradictory VAT category/rate preserved, CSV price_base_quantity, Stripe/CSV raw decimal precision)", async () => {
    // R6-01: Permutation-invariant VAT calculation for 19% and 19.004% (order MUST NOT change VAT payable!)
    const line19 = { id: "1", name: "A", quantity: 1, unitCode: "C62", unitPrice: 10000, lineNetAmount: 10000, taxCategory: "S" as const, taxPercent: 19 };
    const line19004 = { id: "2", name: "B", quantity: 1, unitCode: "C62", unitPrice: 10000, lineNetAmount: 10000, taxCategory: "S" as const, taxPercent: 19.004 };
    const invOrd1 = { ...baseInvoice(), lines: [line19, line19004] };
    const invOrd2 = { ...baseInvoice(), lines: [line19004, line19] };
    const m1 = await mapMessyInputToEn16931(invOrd1, { profile: "EN16931", allowAi: false });
    const m2 = await mapMessyInputToEn16931(invOrd2, { profile: "EN16931", allowAi: false });
    expect(m1.invoice.taxBreakdown.length).toBe(2);
    expect(m1.invoice.totals.taxTotalAmount).toBe(3800.4);
    expect(m2.invoice.totals.taxTotalAmount).toBe(3800.4);
    expect(m1.invoice.totals.taxInclusiveAmount).toBe(m2.invoice.totals.taxInclusiveAmount);

    // R6-02: Stripe multiple discounts in total_discount_amounts summed completely (€15 discount -> €102 gross)
    const { SAMPLE_STRIPE_INVOICE_JSON } = await import("../src/ai/samples");
    const stripeMultiDisc = {
      ...SAMPLE_STRIPE_INVOICE_JSON,
      lines: { data: [{ description: "Consulting", quantity: 1, unit_amount: 10000 }] },
      total_discount_amounts: [{ amount: 1000 }, { amount: 500 }],
      amount_paid: 0,
      total: 10200,
    };
    const mStripeDisc = await mapMessyInputToEn16931(stripeMultiDisc, { profile: "EN16931", allowAi: false });
    expect(mStripeDisc.invoice.totals.allowancesTotal).toBe(15);
    expect(mStripeDisc.invoice.totals.taxExclusiveAmount).toBe(85);
    expect(mStripeDisc.invoice.totals.taxTotalAmount).toBe(17);
    expect(mStripeDisc.invoice.totals.taxInclusiveAmount).toBe(102);

    // R6-03: Contradictory VAT category Z + 19% MUST NOT be silently rewritten to 0% -> fails BR-Z-05
    const contra = baseInvoice();
    contra.lines[0].taxCategory = "Z";
    contra.lines[0].taxPercent = 19;
    const mContra = await mapMessyInputToEn16931(contra, { profile: "EN16931", allowAi: false });
    expect(mContra.invoice.lines[0].taxPercent).toBe(19);
    expect(mContra.validation.errors.map((e) => e.ruleId)).toContain("BR-Z-05");

    // R6-04: CSV price_base_quantity=3 produces €1,000 net (NOT €3,000!)
    const csvBase = [
      "invoice_no,invoice_date,due_date,currency_code,seller_name,seller_vat_id,seller_country_code,buyer_name,buyer_country_code,item_name,qty,unit_price,tax_rate,price_base_quantity,price_base_unit_code",
      "FA-99,2026-04-01,2026-05-01,EUR,Example SAS,FR40303265045,FR,Demo SAS,FR,Audit,3000,1,20,3,C62",
    ].join("\n");
    const batchBase = parseCsvBatch(csvBase, "EN16931");
    expect(batchBase.items[0].invoice.lines[0].priceBaseQuantity).toBe(3);
    expect(batchBase.items[0].invoice.lines[0].lineNetAmount).toBe(1000);
    expect(batchBase.items[0].invoice.totals.taxInclusiveAmount).toBe(1200);

    // R6-05: Stripe unit_amount_decimal & CSV >8dp precision caught BEFORE Number() coercion
    const stripePrec = {
      ...SAMPLE_STRIPE_INVOICE_JSON,
      total_discount_amounts: [],
      lines: { data: [{ description: "Micro", quantity: 1, unit_amount_decimal: "100.000000000000001" }] },
    };
    const mStripePrec = await mapMessyInputToEn16931(stripePrec, { profile: "EN16931", allowAi: false });
    expect((mStripePrec.invoice.reviewItems ?? []).some((r) => r.code === "PRECISION_EXCEEDED")).toBe(true);

    const csvPrec = [
      "invoice_no,invoice_date,due_date,currency_code,seller_name,seller_vat_id,seller_country_code,buyer_name,buyer_country_code,item_name,qty,unit_price,tax_rate",
      "FA-99,2026-04-01,2026-05-01,EUR,Example SAS,FR40303265045,FR,Demo SAS,FR,Audit,1,1.00000000000000001,20",
    ].join("\n");
    const batchPrec = parseCsvBatch(csvPrec, "EN16931");
    expect(batchPrec.items[0].validation.status).toBe("REVIEW_REQUIRED");
    expect((batchPrec.items[0].invoice.reviewItems ?? []).some((r) => r.code === "PRECISION_EXCEEDED")).toBe(true);
  });

  it("R7-01..R7-04: Round 7 regressions (exact BigInt VAT half-cent rounding, zero-rated doc charge with positive VAT rejected, Stripe single-rate discount override, valid Stripe fractional prices without false PRECISION_EXCEEDED)", async () => {
    // R7-01: 86238.50 × 19% = 16385.315 -> MUST round half-up to 16385.32 in UBL, CII & validator!
    const halfCentInv = baseInvoice();
    halfCentInv.lines = [
      { id: "1", name: "Consulting", quantity: 1, unitCode: "HUR", unitPrice: 86238.5, lineNetAmount: 86238.5, taxCategory: "S", taxPercent: 19 },
    ];
    const hcRecalc = recalculateInvoiceTotals(halfCentInv);
    expect(hcRecalc.totals.taxTotalAmount).toBe(16385.32);
    expect(hcRecalc.totals.taxInclusiveAmount).toBe(102623.82);
    expect(validateInvoice(hcRecalc).status).toBe("INTERNAL_CHECKS_PASSED");
    expect(compileUblXml(hcRecalc)).toContain("16385.32");
    expect(compileCiiXml(hcRecalc)).toContain("16385.32");

    // R7-02: Zero-rated document charge carrying 19% VAT MUST fail validation (BR-Z-05)!
    const badCharge = recalculateInvoiceTotals({
      ...baseInvoice(),
      allowancesCharges: [{ isCharge: true, amount: 100, reason: "Shipping", taxCategory: "Z", taxPercent: 19 }],
    });
    expect(validateInvoice(badCharge).errors.map((e) => e.ruleId)).toContain("BR-Z-05");

    // R7-03: Stripe discount allocated to actual line rate (7%) instead of overridden invoice default (20%)
    const { SAMPLE_STRIPE_INVOICE_JSON } = await import("../src/ai/samples");
    const stripeOverride = {
      ...SAMPLE_STRIPE_INVOICE_JSON,
      default_tax_rates: [{ percentage: 20 }],
      lines: { data: [{ description: "Consulting", quantity: 1, unit_amount: 10000, tax_rates: [{ percentage: 7 }] }] },
      total_discount_amounts: [{ amount: 1000 }],
      amount_paid: 0,
      total: undefined,
    };
    const mOverride = await mapMessyInputToEn16931(stripeOverride, { profile: "EN16931", allowAi: false });
    expect(mOverride.invoice.taxBreakdown.length).toBe(1);
    expect(mOverride.invoice.taxBreakdown[0].taxPercent).toBe(7);
    expect(mOverride.invoice.totals.taxTotalAmount).toBe(6.3);
    expect(mOverride.invoice.totals.taxInclusiveAmount).toBe(96.3);
    expect(mOverride.validation.status).toBe("INTERNAL_CHECKS_PASSED");

    // R7-04: Valid Stripe fractional prices "0.07" (€0.0007) and "0.000003" (€0.00000003) MUST NOT trigger false PRECISION_EXCEEDED!
    for (const [decStr, qty, expectedNet] of [
      ["0.07", 10000, 7],
      ["0.000003", 100000000, 3],
    ] as const) {
      const sFrac = {
        ...SAMPLE_STRIPE_INVOICE_JSON,
        total_discount_amounts: [],
        total: undefined,
        lines: { data: [{ description: "Metered", quantity: qty, unit_amount_decimal: decStr }] },
      };
      const mFrac = await mapMessyInputToEn16931(sFrac, { profile: "EN16931", allowAi: false });
      expect(mFrac.invoice.lines[0].lineNetAmount).toBe(expectedNet);
      expect(mFrac.validation.status).toBe("INTERNAL_CHECKS_PASSED");
      expect((mFrac.invoice.reviewItems ?? []).some((r) => r.code === "PRECISION_EXCEEDED")).toBe(false);
    }
  });

  it("R8-01..R8-05: Round 8 regressions (unsupported 9dp VAT rate never zeroes VAT, phantom 7% VAT breakdown rejected, zero-rated taxableAmount mismatch rejected, workspace-wide rate limit across sessions)", async () => {
    // R8-01: 19.000000001% VAT MUST NOT zero out VAT and MUST trigger PRECISION_EXCEEDED / 422 on compile!
    const badVatInv = baseInvoice();
    badVatInv.lines = [
      { id: "1", name: "Consulting", quantity: 1, unitCode: "HUR", unitPrice: 1000, lineNetAmount: 1000, taxCategory: "S", taxPercent: 19.000000001 },
    ];
    const badVatRecalc = recalculateInvoiceTotals(badVatInv);
    expect(badVatRecalc.totals.taxTotalAmount).toBe(190); // NOT 0!
    const badVatVal = validateInvoice(badVatRecalc);
    expect(badVatVal.status).toBe("REVIEW_REQUIRED");
    expect((badVatVal.reviewItems ?? []).some((r) => r.code === "PRECISION_EXCEEDED")).toBe(true);
    const badVatCompile = await exports.default.fetch("https://clearinvoice.pistacks.com/api/v1/compile", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.245" },
      body: JSON.stringify({ invoice: badVatRecalc, profile: "EN16931", format: "ubl" }),
    });
    expect(badVatCompile.status).toBe(422);

    // R8-02: Phantom 7% VAT breakdown with no 7% lines MUST fail validation & return 422 on compile!
    const phantomInv = baseInvoice();
    phantomInv.taxBreakdown.push({ taxCategory: "S", taxPercent: 7, taxableAmount: 1000, taxAmount: 70 });
    Object.assign(phantomInv.totals, { taxTotalAmount: 260, taxInclusiveAmount: 1260, payableAmount: 1260 });
    expect(validateInvoice(phantomInv).errors.map((e) => e.ruleId)).toContain("BR-S-08");
    const phantomCompile = await exports.default.fetch("https://clearinvoice.pistacks.com/api/v1/compile", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.245" },
      body: JSON.stringify({ invoice: phantomInv, profile: "EN16931", format: "ubl" }),
    });
    expect(phantomCompile.status).toBe(422);

    // R8-03: Zero-rated line (€1,000) with understated taxBreakdown taxableAmount (€1) MUST fail BR-Z-08!
    const zBad = recalculateInvoiceTotals({
      ...baseInvoice(),
      lines: [{ id: "1", name: "Consulting", quantity: 1, unitCode: "HUR", unitPrice: 1000, lineNetAmount: 1000, taxCategory: "Z", taxPercent: 0 }],
    });
    zBad.taxBreakdown[0].taxableAmount = 1;
    expect(validateInvoice(zBad).errors.map((e) => e.ruleId)).toContain("BR-Z-08");

    // R8-05: Workspace-wide rate limit caps combined turns across two sessions A + B in the same workspace!
    const rlStub = env.BILLING_LEDGER.getByName("ws_ratelimit_combo");
    for (let i = 0; i < 12; i++) {
      expect(await rlStub.allowRateLimitAll(["chat:ws:ws_ratelimit_combo", "chat:owner:sessA"], 20, 3600_000)).toBe(true);
    }
    for (let i = 0; i < 8; i++) {
      expect(await rlStub.allowRateLimitAll(["chat:ws:ws_ratelimit_combo", "chat:owner:sessB"], 20, 3600_000)).toBe(true);
    }
    // 21st combined turn from sessB MUST be rejected even though sessB only used 8!
    expect(await rlStub.allowRateLimitAll(["chat:ws:ws_ratelimit_combo", "chat:owner:sessB"], 20, 3600_000)).toBe(false);
  });

  it("R9-01..R9-04: Round 9 regressions (noncanonical lowercase VAT category rejected, missing/unsupported doc charge VAT category rejected, deduplicated precision reviewItems)", async () => {
    // R9-01: Lowercase 's' line category with missing 'S' breakdown MUST be rejected (422) instead of dropping €190 VAT!
    const lowerS = {
      ...baseInvoice(),
      lines: [
        { id: "1", name: "Consulting", quantity: 1, unitCode: "HUR", unitPrice: 1000, lineNetAmount: 1000, taxCategory: "s" as any, taxPercent: 19 },
        { id: "2", name: "Other", quantity: 1, unitCode: "HUR", unitPrice: 100, lineNetAmount: 100, taxCategory: "Z" as const, taxPercent: 0 },
      ],
      taxBreakdown: [{ taxCategory: "Z" as const, taxPercent: 0, taxableAmount: 100, taxAmount: 0 }],
      totals: { sumOfLineNetAmounts: 1100, taxExclusiveAmount: 1100, taxTotalAmount: 0, taxInclusiveAmount: 1100, payableAmount: 1100 },
    };
    const rLower = await exports.default.fetch("https://clearinvoice.pistacks.com/api/v1/compile", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.246" },
      body: JSON.stringify({ invoice: lowerS, profile: "EN16931", format: "ubl" }),
    });
    expect(rLower.status).toBe(422);

    // R9-02A & R9-02B: Missing ("") and unsupported ("XXX") document charge VAT category MUST be rejected (422)!
    for (const badCat of ["", "XXX"]) {
      const badCharge = recalculateInvoiceTotals({
        ...baseInvoice(),
        allowancesCharges: [{ isCharge: true, amount: 100, reason: "Shipping", taxCategory: badCat as any, taxPercent: 19 }],
      });
      const rBad = await exports.default.fetch("https://clearinvoice.pistacks.com/api/v1/compile", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.246" },
        body: JSON.stringify({ invoice: badCharge, profile: "EN16931", format: "ubl" }),
      });
      expect(rBad.status).toBe(422);
    }

    // R9-04: Deduplicated precision reviewItems (no duplicate PRECISION_EXCEEDED for same fieldPath)
    const dupPrec = recalculateInvoiceTotals({
      ...baseInvoice(),
      lines: [{ id: "1", name: "Consulting", quantity: 1, unitCode: "HUR", unitPrice: 1000, lineNetAmount: 1000, taxCategory: "S", taxPercent: 19.000000001 }],
    });
    const dupVal = validateInvoice(dupPrec);
    const tbPrecCount = (dupVal.reviewItems ?? []).filter((r) => r.fieldPath === "taxBreakdown[0].taxPercent").length;
    expect(tbPrecCount).toBe(1);
  });

  it("R10-01..R10-04: Round 10 regressions (negative line adjustments rejected, non-boolean isCharge rejected, mapper never fabricates doc adjustment VAT category, clampStepMessages guaranteed postcondition)", async () => {
    // R10-01: Negative line allowance & charge rejected (422) instead of disappearing in UBL/CII XML!
    const negAllow = baseInvoice();
    negAllow.lines[0].allowanceAmount = -100;
    expect(validateInvoice(recalculateInvoiceTotals(negAllow)).errors.map((e) => e.ruleId)).toContain("BR-41");

    const negCharge = baseInvoice();
    negCharge.lines[0].chargeAmount = -100;
    expect(validateInvoice(recalculateInvoiceTotals(negCharge)).errors.map((e) => e.ruleId)).toContain("BR-42");

    // R10-02: Non-boolean isCharge ("false", "true", 0, 1, null, undefined) rejected with BR-31!
    for (const badFlag of ["false", "true", 0, 1, null, undefined] as any[]) {
      const badDisc = {
        ...baseInvoice(),
        allowancesCharges: [{ isCharge: badFlag, amount: 100, reason: "Shipping", taxCategory: "S" as const, taxPercent: 19 }],
      };
      expect(validateInvoice(badDisc).errors.map((e) => e.ruleId)).toContain("BR-31");
    }

    // R10-03: Automatic mapper repair MUST NOT fabricate 'S' when document charge taxCategory is missing!
    const missingAcCat = {
      ...baseInvoice(),
      allowancesCharges: [{ isCharge: true, amount: 100, reason: "Shipping", taxPercent: 19 } as any],
    };
    const mappedMissing = await mapMessyInputToEn16931(missingAcCat, { profile: "EN16931", allowAi: false });
    expect(mappedMissing.validation.valid).toBe(false);
    expect(mappedMissing.validation.errors.map((e) => e.ruleId)).toContain("BR-37");

    // R10-04: clampStepMessages MUST guarantee serialized length <= 4800 even for 200 tiny keys!
    const manyKeys: Record<string, string> = {};
    for (let i = 0; i < 300; i++) manyKeys[`field_${i}`] = `value_${i}_short`;
    const hugeStep = [
      { role: "assistant", content: manyKeys },
      { role: "tool", content: manyKeys },
    ];
    expect(JSON.stringify(hugeStep).length).toBeGreaterThan(4800);
    const clamped = clampStepMessages(hugeStep, 4800);
    expect(JSON.stringify(clamped).length).toBeLessThanOrEqual(4800);
  });

  it("R11-01..R11-03: Round 11 regressions (ERP negative adjustments preserved & rejected, UBL/CII ChargeIndicator='1' preserved as charge, UTF-8 byte clamp <= 2000 bytes)", async () => {
    // R11-01: ERP mapper preserves negative allowanceAmount & chargeAmount so validator rejects them (BR-41/BR-42)!
    const erpNegAllow = baseInvoice();
    erpNegAllow.lines[0].allowanceAmount = -100;
    erpNegAllow.lines[0].lineNetAmount = 1100;
    const mNegAllow = await mapMessyInputToEn16931(erpNegAllow, { profile: "EN16931", allowAi: false });
    expect(mNegAllow.validation.valid).toBe(false);
    expect(mNegAllow.validation.errors.map((e) => e.ruleId)).toContain("BR-41");

    const erpNegCharge = baseInvoice();
    erpNegCharge.lines[0].chargeAmount = -100;
    erpNegCharge.lines[0].lineNetAmount = 900;
    const mNegCharge = await mapMessyInputToEn16931(erpNegCharge, { profile: "EN16931", allowAi: false });
    expect(mNegCharge.validation.valid).toBe(false);
    expect(mNegCharge.validation.errors.map((e) => e.ruleId)).toContain("BR-42");

    // R11-02: UBL & CII ChargeIndicator="1" MUST parse as isCharge=true (keeping €1,309 payable, NOT flipping to €1,071!)
    const withShip = recalculateInvoiceTotals({
      ...baseInvoice(),
      allowancesCharges: [{ isCharge: true, amount: 100, reason: "Shipping", taxCategory: "S", taxPercent: 19 }],
    });
    const ubl1 = compileUblXml(withShip).replace(">true<", ">1<");
    const cii1 = compileCiiXml(withShip).replace(">true<", ">1<");
    for (const xml of [ubl1, cii1]) {
      const mXml = await mapMessyInputToEn16931(xml, { profile: "EN16931", allowAi: false, autoRepairXmlMath: true });
      expect(mXml.invoice.allowancesCharges?.[0].isCharge).toBe(true);
      expect(mXml.invoice.totals.payableAmount).toBe(1309);
      expect(mXml.validation.status).toBe("INTERNAL_CHECKS_PASSED");
    }

    // R11-03: clampStepMessages enforces strict <= 2000 UTF-8 bytes even for dense multilingual Unicode!
    const denseUnicode = [{ role: "user", content: "€§ÄÖÜß日本語".repeat(400) }];
    const clampedUtf8 = clampStepMessages(denseUnicode, 2000);
    expect(new TextEncoder().encode(JSON.stringify(clampedUtf8)).byteLength).toBeLessThanOrEqual(2000);
  });

  it("R4-05: atomic AI token reservation enforces hard cap across concurrent calls", async () => {
    const ws = "ws_aicap_test1";
    const stub = env.BILLING_LEDGER.getByName(ws);
    await stub.getQuotaSnapshot(ws);
    // Exhaust most of 150,000 cap
    await stub.recordAiTokens(ws, 145_000);
    const r1 = await stub.reserveAiTokens({ workspaceId: ws, reservationId: "r1", maxTokens: 4096 });
    expect(r1.ok).toBe(true);
    // Concurrent 2nd call MUST fail because 4096 + 4096 > 5000 remaining
    const r2 = await stub.reserveAiTokens({ workspaceId: ws, reservationId: "r2", maxTokens: 4096 });
    expect(r2.ok).toBe(false);
    // Reconcile r1 with actual 1000 tokens -> frees 3096 tokens -> r3 succeeds!
    await stub.reconcileAiTokens({ workspaceId: ws, reservationId: "r1", actualTokens: 1000 });
    const r3 = await stub.reserveAiTokens({ workspaceId: ws, reservationId: "r3", maxTokens: 3500 });
    expect(r3.ok).toBe(true);
  });

  it("R3-13, R4-08, XSS-safe Report & Profile/Format Compatibility Matrix", async () => {
    // HMAC intake token verification rejects wrong owner & wrong conversation
    const tok = await signIntakeToken("secret-1", {
      ownerHash: "owner-A",
      conversationId: "conv_aaaaaaaaaaaaaaaaaaaaaaaa",
      sourceDigest: "abc123",
      baselineHash: "base123",
      sessionGeneration: 1,
      profile: "EN16931",
      expiresAt: Date.now() + 60_000,
    });
    expect((await verifyIntakeToken("secret-1", tok, "owner-B", "conv_aaaaaaaaaaaaaaaaaaaaaaaa")).ok).toBe(false);
    expect((await verifyIntakeToken("secret-1", tok, "owner-A", "conv_bbbbbbbbbbbbbbbbbbbbbbbb")).ok).toBe(false);
    expect((await verifyIntakeToken("secret-1", tok, "owner-A", "conv_aaaaaaaaaaaaaaaaaaaaaaaa")).ok).toBe(true);

    // Profile/format compatibility: PEPPOL-BIS-3 + cii -> 422 INCOMPATIBLE_PROFILE_FORMAT
    const inv = baseInvoice();
    const badCompat = await exports.default.fetch("https://clearinvoice.pistacks.com/api/v1/compile", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.88" },
      body: JSON.stringify({ invoice: inv, profile: "PEPPOL-BIS-3", format: "cii" }),
    });
    expect(badCompat.status).toBe(422);
    expect((await badCompat.json() as any).error).toBe("INCOMPATIBLE_PROFILE_FORMAT");

    // Hostile XSS invoice rendered as inert text + IBAN masked in HTML report
    const hostile = baseInvoice();
    hostile.seller.name = `<script>alert("xss")</script> GmbH`;
    const repData = buildValidationReportData({
      invoice: hostile,
      originalInvoice: baseInvoice(),
      validation: validateInvoice(hostile),
      provenance: "stateless-client-submitted",
    });
    expect(repData.status).toBe("INTERNAL_CHECKS_PASSED");
    const html = renderValidationReportHtml(repData);
    expect(html).not.toContain("<script>alert");
    expect(html).toContain("&lt;script&gt;alert");
    expect(html).not.toContain("DE89370400440532013000");

    // POST /api/v1/report returns CSP + nosniff + rejects invalid API key with 401
    const unauthRep = await exports.default.fetch("https://clearinvoice.pistacks.com/api/v1/report", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer invalid_key" },
      body: JSON.stringify({ invoice: hostile, format: "html" }),
    });
    expect(unauthRep.status).toBe(401);

    const htmlRep = await exports.default.fetch("https://clearinvoice.pistacks.com/api/v1/report", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.88" },
      body: JSON.stringify({ invoice: hostile, format: "html" }),
    });
    expect(htmlRep.status).toBe(200);
    expect(htmlRep.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
    expect(htmlRep.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(await htmlRep.text()).toContain("&lt;script&gt;alert");
  });

  it("Final Sign-Off Fixes: AI request UTF-8 byte budget (mapper & steerer), individual negative XML line adjustments (BR-41/BR-42), and strict W3C XSD boolean lexical forms", async () => {
    // 1. Mapper AI retry message with 500 failing lines MUST stay <= 2000 UTF-8 bytes
    const bigInv = baseInvoice();
    bigInv.lines = Array.from({ length: 500 }, (_, i) => ({
      id: `L-${i + 1}`,
      name: `Service item ${i + 1} üöäß`,
      quantity: 1,
      unitCode: "C62",
      unitPrice: 10,
      allowanceAmount: -1,
      lineNetAmount: 11,
      taxCategory: "S" as const,
      taxPercent: 19,
    }));
    const capturedMapperReqs: Array<{ messages: Array<{ role: string; content: string }>; max_tokens?: number }> = [];
    const recordingAi = {
      async run(_model: string, req: any) {
        capturedMapperReqs.push(req);
        return { response: "{}" };
      },
    } as unknown as Ai;

    const mapRes = await mapMessyInputToEn16931(bigInv, {
      profile: "EN16931",
      ai: recordingAi,
      allowAi: true,
    });
    expect(capturedMapperReqs.length).toBeGreaterThanOrEqual(1);
    for (const req of capturedMapperReqs) {
      const sysBytes = utf8ByteLength(req.messages[0].content);
      const userBytes = utf8ByteLength(req.messages[1].content);
      expect(userBytes).toBeLessThanOrEqual(2000);
      expect(sysBytes + userBytes + (req.max_tokens ?? 0)).toBeLessThanOrEqual(4096);
    }
    expect(mapRes.aiTokensUsed).toBeGreaterThan(0);

    // Steerer AI request with huge invoice + multi-byte UTF-8 instruction MUST stay <= 2000 UTF-8 bytes
    const capturedSteerReqs: Array<{ messages: Array<{ role: string; content: string }>; max_tokens?: number }> = [];
    const steerAi = {
      async run(_model: string, req: any) {
        capturedSteerReqs.push(req);
        return { response: "{}" };
      },
    } as unknown as Ai;
    await steerInvoice(bigInv, `Rewrite the invoice descriptions in formal French business tone ${"éàüö".repeat(200)}`, {
      ai: steerAi,
      allowAi: true,
    });
    expect(capturedSteerReqs.length).toBe(1);
    expect(utf8ByteLength(capturedSteerReqs[0].messages[1].content)).toBeLessThanOrEqual(2000);

    // Oversized unsupported profile MUST be sanitized before prompt construction so reservation is never exceeded
    const capturedOversizedProfileReqs: Array<{ messages: Array<{ role: string; content: string }>; max_tokens?: number }> = [];
    const oversizedProfileAi = {
      async run(_model: string, req: any) {
        capturedOversizedProfileReqs.push(req);
        return { response: "{}" };
      },
    } as unknown as Ai;
    await mapMessyInputToEn16931("Invoice 123 Consulting EUR 100", {
      profile: "1234567890".repeat(3000) as any,
      allowAi: true,
      ai: oversizedProfileAi,
    });
    expect(capturedOversizedProfileReqs.length).toBeGreaterThanOrEqual(1);
    for (const req of capturedOversizedProfileReqs) {
      const sysBytes = utf8ByteLength(req.messages[0].content);
      const userBytes = utf8ByteLength(req.messages[1].content);
      expect(userBytes).toBeLessThanOrEqual(2000);
      expect(sysBytes + userBytes + (req.max_tokens ?? 0)).toBeLessThanOrEqual(4096);
    }

    // 2. Individual negative XML line adjustments MUST NOT be concealed by aggregation (UBL & CII, BR-41 & BR-42)
    const chargeInv = baseInvoice();
    chargeInv.lines[0].chargeAmount = 100;
    const compiledCharge = recalculateInvoiceTotals(chargeInv);

    const ublSplitCharge = compileUblXml(compiledCharge).replace(
      /<cac:AllowanceCharge>[\s\S]*?<\/cac:AllowanceCharge>/,
      `<cac:AllowanceCharge>
        <cbc:ChargeIndicator>true</cbc:ChargeIndicator>
        <cbc:Amount currencyID="EUR">150.00</cbc:Amount>
      </cac:AllowanceCharge>
      <cac:AllowanceCharge>
        <cbc:ChargeIndicator>true</cbc:ChargeIndicator>
        <cbc:Amount currencyID="EUR">-50.00</cbc:Amount>
      </cac:AllowanceCharge>`
    );
    const ublChargeMap = await mapMessyInputToEn16931(ublSplitCharge, {
      profile: "EN16931",
      allowAi: false,
      autoRepairXmlMath: false,
    });
    expect(ublChargeMap.validation.valid).toBe(false);
    expect(ublChargeMap.validation.errors.some((e) => e.ruleId === "BR-42")).toBe(true);

    const ublSplitAllowance = compileUblXml(compiledCharge).replace(
      /<cac:AllowanceCharge>[\s\S]*?<\/cac:AllowanceCharge>/,
      `<cac:AllowanceCharge>
        <cbc:ChargeIndicator>false</cbc:ChargeIndicator>
        <cbc:Amount currencyID="EUR">150.00</cbc:Amount>
      </cac:AllowanceCharge>
      <cac:AllowanceCharge>
        <cbc:ChargeIndicator>false</cbc:ChargeIndicator>
        <cbc:Amount currencyID="EUR">-50.00</cbc:Amount>
      </cac:AllowanceCharge>`
    );
    const ublAllowMap = await mapMessyInputToEn16931(ublSplitAllowance, {
      profile: "EN16931",
      allowAi: false,
      autoRepairXmlMath: false,
    });
    expect(ublAllowMap.validation.valid).toBe(false);
    expect(ublAllowMap.validation.errors.some((e) => e.ruleId === "BR-41")).toBe(true);

    const ciiSplitCharge = compileCiiXml(compiledCharge).replace(
      /<ram:SpecifiedTradeAllowanceCharge>[\s\S]*?<\/ram:SpecifiedTradeAllowanceCharge>/,
      `<ram:SpecifiedTradeAllowanceCharge>
        <ram:ChargeIndicator><udt:Indicator>true</udt:Indicator></ram:ChargeIndicator>
        <ram:ActualAmount>150.00</ram:ActualAmount>
      </ram:SpecifiedTradeAllowanceCharge>
      <ram:SpecifiedTradeAllowanceCharge>
        <ram:ChargeIndicator><udt:Indicator>true</udt:Indicator></ram:ChargeIndicator>
        <ram:ActualAmount>-50.00</ram:ActualAmount>
      </ram:SpecifiedTradeAllowanceCharge>`
    );
    const ciiChargeMap = await mapMessyInputToEn16931(ciiSplitCharge, {
      profile: "EN16931",
      allowAi: false,
      autoRepairXmlMath: false,
    });
    expect(ciiChargeMap.validation.valid).toBe(false);
    expect(ciiChargeMap.validation.errors.some((e) => e.ruleId === "BR-42")).toBe(true);

    const ciiSplitAllowance = compileCiiXml(compiledCharge).replace(
      /<ram:SpecifiedTradeAllowanceCharge>[\s\S]*?<\/ram:SpecifiedTradeAllowanceCharge>/,
      `<ram:SpecifiedTradeAllowanceCharge>
        <ram:ChargeIndicator><udt:Indicator>false</udt:Indicator></ram:ChargeIndicator>
        <ram:ActualAmount>150.00</ram:ActualAmount>
      </ram:SpecifiedTradeAllowanceCharge>
      <ram:SpecifiedTradeAllowanceCharge>
        <ram:ChargeIndicator><udt:Indicator>false</udt:Indicator></ram:ChargeIndicator>
        <ram:ActualAmount>-50.00</ram:ActualAmount>
      </ram:SpecifiedTradeAllowanceCharge>`
    );
    const ciiAllowMap = await mapMessyInputToEn16931(ciiSplitAllowance, {
      profile: "EN16931",
      allowAi: false,
      autoRepairXmlMath: false,
    });
    expect(ciiAllowMap.validation.valid).toBe(false);
    expect(ciiAllowMap.validation.errors.some((e) => e.ruleId === "BR-41")).toBe(true);

    // 3. Strict W3C XSD boolean lexical forms: "TRUE" / "False" MUST be rejected in both UBL & CII (line & doc)
    const docAndLineInv = baseInvoice();
    docAndLineInv.lines[0].chargeAmount = 10;
    docAndLineInv.allowancesCharges = [
      { isCharge: true, amount: 20, taxCategory: "S", taxPercent: 19, reason: "Handling" },
    ];
    const compiledBoth = recalculateInvoiceTotals(docAndLineInv);

    const ublUpperLine = compileUblXml(compiledBoth).replace(
      /(<cac:InvoiceLine[\s\S]*?<cbc:ChargeIndicator>)true(<\/cbc:ChargeIndicator>)/,
      "$1TRUE$2"
    );
    const ublUpperLineRes = await mapMessyInputToEn16931(ublUpperLine, { profile: "EN16931", allowAi: false });
    expect(ublUpperLineRes.validation.reviewItems?.some((r) => r.code === "INVALID_CHARGE_INDICATOR")).toBe(true);

    const ublMixedDoc = compileUblXml(compiledBoth).replace(
      /<cbc:ChargeIndicator>true<\/cbc:ChargeIndicator>/,
      "<cbc:ChargeIndicator>False</cbc:ChargeIndicator>"
    );
    const ublMixedDocRes = await mapMessyInputToEn16931(ublMixedDoc, { profile: "EN16931", allowAi: false });
    expect(ublMixedDocRes.validation.valid).toBe(false);

    const ciiUpperLine = compileCiiXml(compiledBoth).replace(
      /(<ram:IncludedSupplyChainTradeLineItem[\s\S]*?<udt:Indicator>)true(<\/udt:Indicator>)/,
      "$1TRUE$2"
    );
    const ciiUpperLineRes = await mapMessyInputToEn16931(ciiUpperLine, { profile: "EN16931", allowAi: false });
    expect(ciiUpperLineRes.validation.reviewItems?.some((r) => r.code === "INVALID_CHARGE_INDICATOR")).toBe(true);

    const ciiMixedDoc = compileCiiXml(compiledBoth).replace(
      /(<ram:ApplicableHeaderTradeSettlement[\s\S]*?<udt:Indicator>)true(<\/udt:Indicator>)/,
      "$1False$2"
    );
    const ciiMixedDocRes = await mapMessyInputToEn16931(ciiMixedDoc, { profile: "EN16931", allowAi: false });
    expect(ciiMixedDocRes.validation.valid).toBe(false);

    // 4. Workers AI dual-format SSE deduplication strips native response/tool_calls when OpenAI choices are present
    const enc = new TextEncoder();
    const rawSse = [
      `data: ${JSON.stringify({ response: "Hi", tool_calls: [{ function: { name: "explain_rule", arguments: "{\"ruleId\":\"BR-CO-15\"}" } }], choices: [{ delta: { content: "Hi", tool_calls: [{ index: 0, function: { name: "explain_rule", arguments: "{\"ruleId\":\"BR-CO-15\"}" } }] } }] })}\n\n`,
      `data: ${JSON.stringify({ response: " native-only" })}\n\n`,
      `data: [DONE]\n\n`,
    ].join("");
    const srcStream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(enc.encode(rawSse.slice(0, 40)));
        c.enqueue(enc.encode(rawSse.slice(40)));
        c.close();
      },
    });
    const dedupedText = await new Response(deduplicateWorkersAiSseStream(srcStream)).text();
    const dataLines = dedupedText
      .split("\n")
      .filter((l) => l.startsWith("data:") && !l.includes("[DONE]"))
      .map((l) => JSON.parse(l.slice(5).trim()));
    expect(dataLines.length).toBe(2);
    expect(dataLines[0].choices).toBeDefined();
    expect(dataLines[0].response).toBeUndefined();
    expect(dataLines[0].tool_calls).toBeUndefined();
    expect(dataLines[1].response).toBe(" native-only");
  });
});
