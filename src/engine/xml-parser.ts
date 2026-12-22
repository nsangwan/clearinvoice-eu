import { XMLParser } from "fast-xml-parser";
import {
  specificationIds,
  DocumentAllowanceCharge,
  EN16931Invoice,
  InvoiceLine,
  InvoiceProfile,
  InvoiceTypeCode,
  TaxCategoryCode,
  VatBreakdown,
} from "./model";
import { validateInvoice } from "./validator";

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
});

function asArray<T>(val: T | T[] | undefined | null): T[] {
  if (val === undefined || val === null) return [];
  return Array.isArray(val) ? val : [val];
}

function textOf(node: unknown): string {
  if (node === undefined || node === null) return "";
  if (typeof node === "string" || typeof node === "number" || typeof node === "boolean") {
    return String(node).trim();
  }
  if (typeof node === "object" && "#text" in (node as Record<string, unknown>)) {
    return String((node as Record<string, unknown>)["#text"] ?? "").trim();
  }
  return "";
}

function attrOf(node: unknown, attrName: string): string {
  if (node && typeof node === "object") {
    const raw = (node as Record<string, unknown>)[`@_${attrName}`];
    return raw !== undefined && raw !== null ? String(raw).trim() : "";
  }
  return "";
}

function numOf(node: unknown, fallback = NaN): number {
  const txt = textOf(node);
  if (!txt) return fallback;
  const parsed = Number(txt);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseCiiDate(raw: string): string {
  const clean = raw.trim();
  if (/^\d{8}$/.test(clean)) {
    return `${clean.slice(0, 4)}-${clean.slice(4, 6)}-${clean.slice(6, 8)}`;
  }
  return clean;
}

function detectProfileFromCustomization(customizationId: string, defaultProfile: InvoiceProfile): InvoiceProfile {
  if (customizationId === specificationIds.EN16931 && defaultProfile !== "FACTUR-X") return "EN16931";
  const lower = customizationId.toLowerCase();
  if (lower.includes("xrechnung")) return "XRECHNUNG";
  if (lower.includes("peppol")) return "PEPPOL-BIS-3";
  if (lower.includes("factur-x") || lower.includes("zugferd")) return "FACTUR-X";
  return defaultProfile;
}

/**
 * Parses inbound OASIS UBL 2.1 (<Invoice> or <CreditNote>) or UN/CEFACT CII D16B (<CrossIndustryInvoice>)
 * into canonical EN16931Invoice WITHOUT altering or auto-fixing raw totals — allowing round-trip
 * verification to detect penny math tampering or broken ERP XML exports.
 */
export function parseXmlToInvoice(xml: string): {
  format: "UBL" | "CII";
  invoice: EN16931Invoice;
} {
  const trimmed = xml.trim();
  if (!trimmed.startsWith("<")) {
    throw new Error("Invalid XML input: document does not start with '<'.");
  }

  const parsed = xmlParser.parse(trimmed) as Record<string, unknown>;

  if (parsed.Invoice || parsed.CreditNote) {
    const isCredit = Boolean(parsed.CreditNote);
    const root = (parsed.Invoice ?? parsed.CreditNote) as Record<string, any>;
    const customizationId = textOf(root.CustomizationID);
    const profile = detectProfileFromCustomization(customizationId, "PEPPOL-BIS-3");

    const supplierParty = root.AccountingSupplierParty?.Party ?? {};
    const customerParty = root.AccountingCustomerParty?.Party ?? {};

    const supplierTaxSchemes = asArray(supplierParty.PartyTaxScheme);
    let sellerVatId: string | undefined;
    let sellerTaxRegId: string | undefined;
    for (const pts of supplierTaxSchemes) {
      const schemeId = textOf(pts?.TaxScheme?.ID).toUpperCase();
      const cid = textOf(pts?.CompanyID);
      if (!cid) continue;
      if (schemeId === "VAT") sellerVatId = cid;
      else sellerTaxRegId = cid;
    }

    const customerTaxSchemes = asArray(customerParty.PartyTaxScheme);
    const buyerVatId = textOf(customerTaxSchemes[0]?.CompanyID) || undefined;

    const paymentMeans = asArray(root.PaymentMeans)[0] ?? {};
    const paymentTerms = asArray(root.PaymentTerms)[0] ?? {};

    const docAllowancesCharges: DocumentAllowanceCharge[] = asArray(root.AllowanceCharge).map(
      (ac: any) => ({
        isCharge: textOf(ac?.ChargeIndicator).toLowerCase() === "true",
        amount: numOf(ac?.Amount, 0),
        reason: textOf(ac?.AllowanceChargeReason) || "Adjustment",
        taxCategory: (textOf(ac?.TaxCategory?.ID) || "S") as TaxCategoryCode,
        taxPercent: numOf(ac?.TaxCategory?.Percent, 0),
      })
    );

    const taxTotalNode = asArray(root.TaxTotal)[0] ?? {};
    const taxBreakdown: VatBreakdown[] = asArray(taxTotalNode.TaxSubtotal).map((sub: any) => ({
      taxCategory: (textOf(sub?.TaxCategory?.ID) || "S") as TaxCategoryCode,
      taxPercent: numOf(sub?.TaxCategory?.Percent, 0),
      taxableAmount: numOf(sub?.TaxableAmount, 0),
      taxAmount: numOf(sub?.TaxAmount, 0),
      ...(textOf(sub?.TaxCategory?.TaxExemptionReason)
        ? { exemptionReason: textOf(sub?.TaxCategory?.TaxExemptionReason) }
        : {}),
      ...(textOf(sub?.TaxCategory?.TaxExemptionReasonCode)
        ? { exemptionReasonCode: textOf(sub?.TaxCategory?.TaxExemptionReasonCode) }
        : {}),
    }));

    const lmt = root.LegalMonetaryTotal ?? {};
    const rawLines = asArray(isCredit ? root.CreditNoteLine : root.InvoiceLine);
    const lines: InvoiceLine[] = rawLines.map((ln: any, index: number) => {
      const qtyNode = isCredit ? ln?.CreditedQuantity : ln?.InvoicedQuantity;
      let allowanceAmount: number | undefined;
      let chargeAmount: number | undefined;
      for (const lac of asArray(ln?.AllowanceCharge)) {
        const isCharge = textOf(lac?.ChargeIndicator).toLowerCase() === "true";
        const amt = numOf(lac?.Amount, 0);
        if (isCharge) chargeAmount = (chargeAmount ?? 0) + amt;
        else allowanceAmount = (allowanceAmount ?? 0) + amt;
      }
      return {
        id: textOf(ln?.ID) || String(index + 1),
        name: textOf(ln?.Item?.Name),
        ...(textOf(ln?.Item?.Description) ? { description: textOf(ln?.Item?.Description) } : {}),
        ...(textOf(ln?.Item?.SellersItemIdentification?.ID)
          ? { sellerItemId: textOf(ln?.Item?.SellersItemIdentification?.ID) }
          : {}),
        quantity: numOf(qtyNode, NaN),
        unitCode: attrOf(qtyNode, "unitCode") || "C62",
        unitPrice: numOf(ln?.Price?.PriceAmount, NaN),
        ...(allowanceAmount ? { allowanceAmount } : {}),
        ...(chargeAmount ? { chargeAmount } : {}),
        lineNetAmount: numOf(ln?.LineExtensionAmount, NaN),
        taxCategory: (textOf(ln?.Item?.ClassifiedTaxCategory?.ID) || "S") as TaxCategoryCode,
        taxPercent: numOf(ln?.Item?.ClassifiedTaxCategory?.Percent, 0),
      };
    });

    const notes = asArray(root.Note)
      .map((n) => textOf(n))
      .filter(Boolean);

    const sellerContactNode = supplierParty.Contact;
    const buyerContactNode = customerParty.Contact;

    const invoice: EN16931Invoice = {
      profile,
      sourceCustomizationId: customizationId,
      invoiceNumber: textOf(root.ID),
      issueDate: textOf(root.IssueDate),
      ...(textOf(root.Delivery?.ActualDeliveryDate)
        ? { actualDeliveryDate: textOf(root.Delivery.ActualDeliveryDate) } : {}),
      ...(textOf(root.DueDate) ? { dueDate: textOf(root.DueDate) } : {}),
      typeCode: (textOf(isCredit ? root.CreditNoteTypeCode : root.InvoiceTypeCode) ||
        (isCredit ? "381" : "380")) as InvoiceTypeCode,
      currencyCode: textOf(root.DocumentCurrencyCode),
      ...(textOf(root.BuyerReference) ? { buyerReference: textOf(root.BuyerReference) } : {}),
      ...(textOf(root.OrderReference?.ID)
        ? { orderReference: textOf(root.OrderReference?.ID) }
        : {}),
      ...(notes.length ? { notes } : {}),
      seller: {
        name:
          textOf(supplierParty.PartyLegalEntity?.RegistrationName) ||
          textOf(supplierParty.PartyName?.Name),
        ...(textOf(supplierParty.PartyName?.Name)
          ? { tradingName: textOf(supplierParty.PartyName?.Name) }
          : {}),
        ...(textOf(supplierParty.PartyLegalEntity?.CompanyID)
          ? {
              legalRegistrationId: textOf(supplierParty.PartyLegalEntity?.CompanyID),
              ...(attrOf(supplierParty.PartyLegalEntity?.CompanyID, "schemeID")
                ? {
                    legalRegistrationScheme: attrOf(
                      supplierParty.PartyLegalEntity?.CompanyID,
                      "schemeID"
                    ),
                  }
                : {}),
            }
          : {}),
        ...(sellerVatId ? { vatId: sellerVatId } : {}),
        ...(sellerTaxRegId ? { taxRegistrationId: sellerTaxRegId } : {}),
        ...(textOf(supplierParty.EndpointID)
          ? {
              endpointId: textOf(supplierParty.EndpointID),
              endpointScheme: attrOf(supplierParty.EndpointID, "schemeID") || "EM",
            }
          : {}),
        address: {
          ...(textOf(supplierParty.PostalAddress?.StreetName)
            ? { line1: textOf(supplierParty.PostalAddress?.StreetName) }
            : {}),
          ...(textOf(supplierParty.PostalAddress?.AdditionalStreetName)
            ? { line2: textOf(supplierParty.PostalAddress?.AdditionalStreetName) }
            : {}),
          ...(textOf(supplierParty.PostalAddress?.CityName)
            ? { city: textOf(supplierParty.PostalAddress?.CityName) }
            : {}),
          ...(textOf(supplierParty.PostalAddress?.PostalZone)
            ? { postalCode: textOf(supplierParty.PostalAddress?.PostalZone) }
            : {}),
          ...(textOf(supplierParty.PostalAddress?.CountrySubentity)
            ? { subdivision: textOf(supplierParty.PostalAddress?.CountrySubentity) }
            : {}),
          countryCode: textOf(supplierParty.PostalAddress?.Country?.IdentificationCode),
        },
        ...(sellerContactNode
          ? {
              contact: {
                ...(textOf(sellerContactNode.Name) ? { name: textOf(sellerContactNode.Name) } : {}),
                ...(textOf(sellerContactNode.Telephone)
                  ? { phone: textOf(sellerContactNode.Telephone) }
                  : {}),
                ...(textOf(sellerContactNode.ElectronicMail)
                  ? { email: textOf(sellerContactNode.ElectronicMail) }
                  : {}),
              },
            }
          : {}),
      },
      buyer: {
        name:
          textOf(customerParty.PartyLegalEntity?.RegistrationName) ||
          textOf(customerParty.PartyName?.Name),
        ...(textOf(customerParty.PartyName?.Name)
          ? { tradingName: textOf(customerParty.PartyName?.Name) }
          : {}),
        ...(textOf(customerParty.PartyLegalEntity?.CompanyID)
          ? {
              legalRegistrationId: textOf(customerParty.PartyLegalEntity?.CompanyID),
              ...(attrOf(customerParty.PartyLegalEntity?.CompanyID, "schemeID")
                ? {
                    legalRegistrationScheme: attrOf(
                      customerParty.PartyLegalEntity?.CompanyID,
                      "schemeID"
                    ),
                  }
                : {}),
            }
          : {}),
        ...(buyerVatId ? { vatId: buyerVatId } : {}),
        ...(textOf(customerParty.EndpointID)
          ? {
              endpointId: textOf(customerParty.EndpointID),
              endpointScheme: attrOf(customerParty.EndpointID, "schemeID"),
            }
          : {}),
        address: {
          ...(textOf(customerParty.PostalAddress?.StreetName)
            ? { line1: textOf(customerParty.PostalAddress?.StreetName) }
            : {}),
          ...(textOf(customerParty.PostalAddress?.AdditionalStreetName)
            ? { line2: textOf(customerParty.PostalAddress?.AdditionalStreetName) }
            : {}),
          ...(textOf(customerParty.PostalAddress?.CityName)
            ? { city: textOf(customerParty.PostalAddress?.CityName) }
            : {}),
          ...(textOf(customerParty.PostalAddress?.PostalZone)
            ? { postalCode: textOf(customerParty.PostalAddress?.PostalZone) }
            : {}),
          ...(textOf(customerParty.PostalAddress?.CountrySubentity)
            ? { subdivision: textOf(customerParty.PostalAddress?.CountrySubentity) }
            : {}),
          countryCode: textOf(customerParty.PostalAddress?.Country?.IdentificationCode),
        },
        ...(buyerContactNode
          ? {
              contact: {
                ...(textOf(buyerContactNode.Name) ? { name: textOf(buyerContactNode.Name) } : {}),
                ...(textOf(buyerContactNode.Telephone)
                  ? { phone: textOf(buyerContactNode.Telephone) }
                  : {}),
                ...(textOf(buyerContactNode.ElectronicMail)
                  ? { email: textOf(buyerContactNode.ElectronicMail) }
                  : {}),
              },
            }
          : {}),
      },
      payment: {
        ...(root.PaymentMeans !== undefined ? { meansCode: textOf(paymentMeans.PaymentMeansCode) } : {}),
        ...(textOf(paymentTerms.Note) ? { paymentTerms: textOf(paymentTerms.Note) } : {}),
        ...(textOf(paymentMeans.PaymentID)
          ? { remittanceInformation: textOf(paymentMeans.PaymentID) }
          : {}),
        ...(textOf(paymentMeans.PayeeFinancialAccount?.ID)
          ? { iban: textOf(paymentMeans.PayeeFinancialAccount?.ID) }
          : {}),
        ...(textOf(paymentMeans.PayeeFinancialAccount?.Name)
          ? { accountName: textOf(paymentMeans.PayeeFinancialAccount?.Name) }
          : {}),
        ...(textOf(paymentMeans.PayeeFinancialAccount?.FinancialInstitutionBranch?.ID)
          ? { bic: textOf(paymentMeans.PayeeFinancialAccount?.FinancialInstitutionBranch?.ID) }
          : {}),
      },
      lines,
      ...(docAllowancesCharges.length ? { allowancesCharges: docAllowancesCharges } : {}),
      taxBreakdown,
      totals: {
        sumOfLineNetAmounts: numOf(lmt.LineExtensionAmount, NaN),
        ...(textOf(lmt.AllowanceTotalAmount)
          ? { allowancesTotal: numOf(lmt.AllowanceTotalAmount, 0) }
          : {}),
        ...(textOf(lmt.ChargeTotalAmount)
          ? { chargesTotal: numOf(lmt.ChargeTotalAmount, 0) }
          : {}),
        taxExclusiveAmount: numOf(lmt.TaxExclusiveAmount, NaN),
        taxTotalAmount: numOf(taxTotalNode.TaxAmount, 0),
        taxInclusiveAmount: numOf(lmt.TaxInclusiveAmount, NaN),
        ...(textOf(lmt.PrepaidAmount) ? { prepaidAmount: numOf(lmt.PrepaidAmount, 0) } : {}),
        ...(textOf(lmt.PayableRoundingAmount)
          ? { roundingAmount: numOf(lmt.PayableRoundingAmount, 0) }
          : {}),
        payableAmount: numOf(lmt.PayableAmount, NaN),
      },
    };

    return { format: "UBL", invoice };
  }

  if (parsed.CrossIndustryInvoice) {
    const root = parsed.CrossIndustryInvoice as Record<string, any>;
    const guidelineId = textOf(
      root.ExchangedDocumentContext?.GuidelineSpecifiedDocumentContextParameter?.ID
    );
    const profile = detectProfileFromCustomization(guidelineId, "FACTUR-X");
    const exDoc = root.ExchangedDocument ?? {};
    const tx = root.SupplyChainTradeTransaction ?? {};
    const agreement = tx.ApplicableHeaderTradeAgreement ?? {};
    const settlement = tx.ApplicableHeaderTradeSettlement ?? {};

    const sellerNode = agreement.SellerTradeParty ?? {};
    const buyerNode = agreement.BuyerTradeParty ?? {};

    let sellerVatId: string | undefined;
    let sellerTaxRegId: string | undefined;
    for (const tr of asArray(sellerNode.SpecifiedTaxRegistration)) {
      const scheme = attrOf(tr?.ID, "schemeID").toUpperCase();
      const val = textOf(tr?.ID);
      if (scheme === "FC") sellerTaxRegId = val;
      else if (val) sellerVatId = val;
    }

    let buyerVatId: string | undefined;
    for (const tr of asArray(buyerNode.SpecifiedTaxRegistration)) {
      const val = textOf(tr?.ID);
      if (val) buyerVatId = val;
    }

    const payMeans = asArray(settlement.SpecifiedTradeSettlementPaymentMeans)[0] ?? {};
    const payTerms = asArray(settlement.SpecifiedTradePaymentTerms)[0] ?? {};
    const deliveryDate = textOf(tx.ApplicableHeaderTradeDelivery?.ActualDeliverySupplyChainEvent?.OccurrenceDateTime?.DateTimeString);
    const dueDateRaw = textOf(payTerms?.DueDateDateTime?.DateTimeString);

    const docAllowancesCharges: DocumentAllowanceCharge[] = asArray(
      settlement.SpecifiedTradeAllowanceCharge
    ).map((ac: any) => ({
      isCharge: textOf(ac?.ChargeIndicator?.Indicator).toLowerCase() === "true",
      amount: numOf(ac?.ActualAmount, 0),
      reason: textOf(ac?.Reason) || "Adjustment",
      taxCategory: (textOf(ac?.CategoryTradeTax?.CategoryCode) || "S") as TaxCategoryCode,
      taxPercent: numOf(ac?.CategoryTradeTax?.RateApplicablePercent, 0),
    }));

    const taxBreakdown: VatBreakdown[] = asArray(settlement.ApplicableTradeTax).map((tb: any) => ({
      taxCategory: (textOf(tb?.CategoryCode) || "S") as TaxCategoryCode,
      taxPercent: numOf(tb?.RateApplicablePercent, 0),
      taxableAmount: numOf(tb?.BasisAmount, 0),
      taxAmount: numOf(tb?.CalculatedAmount, 0),
      ...(textOf(tb?.ExemptionReason) ? { exemptionReason: textOf(tb?.ExemptionReason) } : {}),
      ...(textOf(tb?.ExemptionReasonCode)
        ? { exemptionReasonCode: textOf(tb?.ExemptionReasonCode) }
        : {}),
    }));

    const lines: InvoiceLine[] = asArray(tx.IncludedSupplyChainTradeLineItem).map(
      (ln: any, index: number) => {
        const qtyNode = ln?.SpecifiedLineTradeDelivery?.BilledQuantity;
        const lineSettle = ln?.SpecifiedLineTradeSettlement ?? {};
        let allowanceAmount: number | undefined;
        let chargeAmount: number | undefined;
        for (const lac of asArray(lineSettle.SpecifiedTradeAllowanceCharge)) {
          const isCharge = textOf(lac?.ChargeIndicator?.Indicator).toLowerCase() === "true";
          const amt = numOf(lac?.ActualAmount, 0);
          if (isCharge) chargeAmount = (chargeAmount ?? 0) + amt;
          else allowanceAmount = (allowanceAmount ?? 0) + amt;
        }
        return {
          id: textOf(ln?.AssociatedDocumentLineDocument?.LineID) || String(index + 1),
          name: textOf(ln?.SpecifiedTradeProduct?.Name),
          ...(textOf(ln?.SpecifiedTradeProduct?.Description)
            ? { description: textOf(ln?.SpecifiedTradeProduct?.Description) }
            : {}),
          ...(textOf(ln?.SpecifiedTradeProduct?.SellerAssignedID)
            ? { sellerItemId: textOf(ln?.SpecifiedTradeProduct?.SellerAssignedID) }
            : {}),
          quantity: numOf(qtyNode, NaN),
          unitCode: attrOf(qtyNode, "unitCode") || "C62",
          unitPrice: numOf(
            ln?.SpecifiedLineTradeAgreement?.NetPriceProductTradePrice?.ChargeAmount,
            NaN
          ),
          ...(allowanceAmount ? { allowanceAmount } : {}),
          ...(chargeAmount ? { chargeAmount } : {}),
          lineNetAmount: numOf(
            lineSettle.SpecifiedTradeSettlementLineMonetarySummation?.LineTotalAmount,
            NaN
          ),
          taxCategory: (textOf(lineSettle.ApplicableTradeTax?.CategoryCode) ||
            "S") as TaxCategoryCode,
          taxPercent: numOf(lineSettle.ApplicableTradeTax?.RateApplicablePercent, 0),
        };
      }
    );

    const summation = settlement.SpecifiedTradeSettlementHeaderMonetarySummation ?? {};
    const notes = asArray(exDoc.IncludedNote)
      .map((n: any) => textOf(n?.Content))
      .filter(Boolean);

    const sellerContact = sellerNode.DefinedTradeContact;

    const invoice: EN16931Invoice = {
      profile,
      sourceCustomizationId: guidelineId,
      invoiceNumber: textOf(exDoc.ID),
      issueDate: parseCiiDate(textOf(exDoc.IssueDateTime?.DateTimeString)),
      ...(deliveryDate ? { actualDeliveryDate: parseCiiDate(deliveryDate) } : {}),
      ...(dueDateRaw ? { dueDate: parseCiiDate(dueDateRaw) } : {}),
      typeCode: (textOf(exDoc.TypeCode) || "380") as InvoiceTypeCode,
      currencyCode: textOf(settlement.InvoiceCurrencyCode),
      ...(textOf(agreement.BuyerReference)
        ? { buyerReference: textOf(agreement.BuyerReference) }
        : {}),
      ...(textOf(agreement.BuyerOrderReferencedDocument?.IssuerAssignedID)
        ? { orderReference: textOf(agreement.BuyerOrderReferencedDocument?.IssuerAssignedID) }
        : {}),
      ...(notes.length ? { notes } : {}),
      seller: {
        name: textOf(sellerNode.Name),
        ...(textOf(sellerNode.SpecifiedLegalOrganization?.TradingBusinessName)
          ? { tradingName: textOf(sellerNode.SpecifiedLegalOrganization?.TradingBusinessName) }
          : {}),
        ...(textOf(sellerNode.SpecifiedLegalOrganization?.ID)
          ? {
              legalRegistrationId: textOf(sellerNode.SpecifiedLegalOrganization?.ID),
              ...(attrOf(sellerNode.SpecifiedLegalOrganization?.ID, "schemeID")
                ? {
                    legalRegistrationScheme: attrOf(
                      sellerNode.SpecifiedLegalOrganization?.ID,
                      "schemeID"
                    ),
                  }
                : {}),
            }
          : {}),
        ...(sellerVatId ? { vatId: sellerVatId } : {}),
        ...(sellerTaxRegId ? { taxRegistrationId: sellerTaxRegId } : {}),
        ...(textOf(sellerNode.URIUniversalCommunication?.URIID)
          ? {
              endpointId: textOf(sellerNode.URIUniversalCommunication?.URIID),
              endpointScheme: attrOf(sellerNode.URIUniversalCommunication?.URIID, "schemeID") || "EM",
            }
          : {}),
        address: {
          ...(textOf(sellerNode.PostalTradeAddress?.LineOne)
            ? { line1: textOf(sellerNode.PostalTradeAddress?.LineOne) }
            : {}),
          ...(textOf(sellerNode.PostalTradeAddress?.LineTwo)
            ? { line2: textOf(sellerNode.PostalTradeAddress?.LineTwo) }
            : {}),
          ...(textOf(sellerNode.PostalTradeAddress?.CityName)
            ? { city: textOf(sellerNode.PostalTradeAddress?.CityName) }
            : {}),
          ...(textOf(sellerNode.PostalTradeAddress?.PostcodeCode)
            ? { postalCode: textOf(sellerNode.PostalTradeAddress?.PostcodeCode) }
            : {}),
          ...(textOf(sellerNode.PostalTradeAddress?.CountrySubDivisionName)
            ? { subdivision: textOf(sellerNode.PostalTradeAddress?.CountrySubDivisionName) }
            : {}),
          countryCode: textOf(sellerNode.PostalTradeAddress?.CountryID),
        },
        ...(sellerContact
          ? {
              contact: {
                ...(textOf(sellerContact.PersonName)
                  ? { name: textOf(sellerContact.PersonName) }
                  : {}),
                ...(textOf(sellerContact.TelephoneUniversalCommunication?.CompleteNumber)
                  ? {
                      phone: textOf(
                        sellerContact.TelephoneUniversalCommunication?.CompleteNumber
                      ),
                    }
                  : {}),
                ...(textOf(sellerContact.EmailURIUniversalCommunication?.URIID)
                  ? { email: textOf(sellerContact.EmailURIUniversalCommunication?.URIID) }
                  : {}),
              },
            }
          : {}),
      },
      buyer: {
        name: textOf(buyerNode.Name),
        ...(textOf(buyerNode.SpecifiedLegalOrganization?.TradingBusinessName)
          ? { tradingName: textOf(buyerNode.SpecifiedLegalOrganization?.TradingBusinessName) }
          : {}),
        ...(textOf(buyerNode.SpecifiedLegalOrganization?.ID)
          ? {
              legalRegistrationId: textOf(buyerNode.SpecifiedLegalOrganization?.ID),
              ...(attrOf(buyerNode.SpecifiedLegalOrganization?.ID, "schemeID")
                ? {
                    legalRegistrationScheme: attrOf(
                      buyerNode.SpecifiedLegalOrganization?.ID,
                      "schemeID"
                    ),
                  }
                : {}),
            }
          : {}),
        ...(buyerVatId ? { vatId: buyerVatId } : {}),
        ...(textOf(buyerNode.URIUniversalCommunication?.URIID)
          ? {
              endpointId: textOf(buyerNode.URIUniversalCommunication?.URIID),
              endpointScheme: attrOf(buyerNode.URIUniversalCommunication?.URIID, "schemeID"),
            }
          : {}),
        address: {
          ...(textOf(buyerNode.PostalTradeAddress?.LineOne)
            ? { line1: textOf(buyerNode.PostalTradeAddress?.LineOne) }
            : {}),
          ...(textOf(buyerNode.PostalTradeAddress?.LineTwo)
            ? { line2: textOf(buyerNode.PostalTradeAddress?.LineTwo) }
            : {}),
          ...(textOf(buyerNode.PostalTradeAddress?.CityName)
            ? { city: textOf(buyerNode.PostalTradeAddress?.CityName) }
            : {}),
          ...(textOf(buyerNode.PostalTradeAddress?.PostcodeCode)
            ? { postalCode: textOf(buyerNode.PostalTradeAddress?.PostcodeCode) }
            : {}),
          countryCode: textOf(buyerNode.PostalTradeAddress?.CountryID),
        },
      },
      payment: {
        ...(settlement.SpecifiedTradeSettlementPaymentMeans !== undefined
          ? { meansCode: textOf(payMeans.TypeCode) } : {}),
        ...(textOf(payTerms.Description) ? { paymentTerms: textOf(payTerms.Description) } : {}),
        ...(textOf(settlement.PaymentReference)
          ? { remittanceInformation: textOf(settlement.PaymentReference) }
          : {}),
        ...(textOf(payMeans.PayeePartyCreditorFinancialAccount?.IBANID)
          ? { iban: textOf(payMeans.PayeePartyCreditorFinancialAccount?.IBANID) }
          : {}),
        ...(textOf(payMeans.PayeePartyCreditorFinancialAccount?.AccountName)
          ? { accountName: textOf(payMeans.PayeePartyCreditorFinancialAccount?.AccountName) }
          : {}),
        ...(textOf(payMeans.PayeeSpecifiedCreditorFinancialInstitution?.BICID)
          ? { bic: textOf(payMeans.PayeeSpecifiedCreditorFinancialInstitution?.BICID) }
          : {}),
      },
      lines,
      ...(docAllowancesCharges.length ? { allowancesCharges: docAllowancesCharges } : {}),
      taxBreakdown,
      totals: {
        sumOfLineNetAmounts: numOf(summation.LineTotalAmount, NaN),
        ...(textOf(summation.AllowanceTotalAmount)
          ? { allowancesTotal: numOf(summation.AllowanceTotalAmount, 0) }
          : {}),
        ...(textOf(summation.ChargeTotalAmount)
          ? { chargesTotal: numOf(summation.ChargeTotalAmount, 0) }
          : {}),
        taxExclusiveAmount: numOf(summation.TaxBasisTotalAmount, NaN),
        taxTotalAmount: numOf(asArray(summation.TaxTotalAmount)[0], 0),
        taxInclusiveAmount: numOf(summation.GrandTotalAmount, NaN),
        ...(textOf(summation.TotalPrepaidAmount)
          ? { prepaidAmount: numOf(summation.TotalPrepaidAmount, 0) }
          : {}),
        ...(textOf(summation.RoundingAmount)
          ? { roundingAmount: numOf(summation.RoundingAmount, 0) }
          : {}),
        payableAmount: numOf(summation.DuePayableAmount, NaN),
      },
    };

    return { format: "CII", invoice };
  }

  throw new Error(
    "Unsupported XML document root. Expected OASIS UBL 2.1 (<Invoice> / <CreditNote>) or UN/CEFACT CII (<rsm:CrossIndustryInvoice>)."
  );
}

export function validateXmlRoundTrip(xml: string, profileOverride?: InvoiceProfile) {
  const { format, invoice } = parseXmlToInvoice(xml);
  const report = validateInvoice(invoice, {
    profile: profileOverride ?? invoice.profile,
  });
  return { format, invoice, report };
}
