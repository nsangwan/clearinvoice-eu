import { XMLParser } from "fast-xml-parser";
import {
  specificationIds,
  DeliveryInformation,
  DocumentAllowanceCharge,
  EN16931Invoice,
  InvoiceLine,
  InvoiceProfile,
  InvoiceTypeCode,
  ReviewItem,
  SellerTaxRepresentative,
  SourceXmlDiagnostics,
  TaxCategoryCode,
  VatBreakdown,
} from "./model";
import { parseExactDecimal } from "./decimal";
import { validateInvoice } from "./validator";

const MAX_XML_BYTES = 2 * 1024 * 1024; // 2 MB

const SUPPORTED_UBL_NS = new Set([
  "urn:oasis:names:specification:ubl:schema:xsd:Invoice-2",
  "urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2",
]);
const SUPPORTED_CII_NS = new Set([
  "urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100",
]);

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
});

/**
 * Scans raw XML for empty or whitespace-only leaf elements (PEPPOL-EN16931-R008),
 * ignoring legitimate CII empty structural wrappers like <ram:ApplicableHeaderTradeDelivery/>.
 */
function findEmptyXmlElements(xml: string): string[] {
  const found: string[] = [];
  const ignoredWrappers = new Set(["ApplicableHeaderTradeDelivery"]);
  // Self-closing leaf tags: <ns:Tag/> or <ns:Tag attr="..."/>
  const selfCloseRe = /<([A-Za-z0-9_:-]+)(?:\s+[^>]*)?\s*\/>/g;
  let m: RegExpExecArray | null;
  while ((m = selfCloseRe.exec(xml)) !== null) {
    const local = m[1].includes(":") ? m[1].split(":")[1] : m[1];
    if (!ignoredWrappers.has(local)) found.push(m[1]);
    if (found.length >= 20) return found;
  }
  // Open+close with only whitespace between them: <ns:Tag>   </ns:Tag>
  const wsOnlyRe = /<([A-Za-z0-9_:-]+)(?:\s+[^>]*)?>([\s]*)<\/\1>/g;
  while ((m = wsOnlyRe.exec(xml)) !== null) {
    const local = m[1].includes(":") ? m[1].split(":")[1] : m[1];
    if (!ignoredWrappers.has(local)) found.push(m[1]);
    if (found.length >= 20) return found;
  }
  return found;
}

function rawTextOf(node: unknown): string {
  if (node === undefined || node === null) return "";
  if (typeof node === "string" || typeof node === "number" || typeof node === "boolean") {
    return String(node);
  }
  if (typeof node === "object" && "#text" in (node as Record<string, unknown>)) {
    return String((node as Record<string, unknown>)["#text"] ?? "");
  }
  return "";
}

function preserveSkontoTerms(raw: string): string {
  if (!raw) return "";
  if (/#SKONTO#/i.test(raw)) {
    // Preserve intentional trailing newline required by XRechnung DE-R-018
    const normalized = raw.replace(/\r\n/g, "\n").replace(/^\n+/, "");
    return normalized.endsWith("\n") ? normalized : normalized + "\n";
  }
  return raw.trim();
}

function optionalNumOf(node: unknown): number | undefined {
  const txt = textOf(node);
  if (!txt) return undefined;
  const parsed = Number(txt);
  return Number.isFinite(parsed) ? parsed : undefined;
}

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

function checkXmlPrecision(node: unknown, fieldPath: string, reviewItems: ReviewItem[]): void {
  const txt = textOf(node);
  if (!txt) return;
  const prec = parseExactDecimal(txt);
  if (!prec.ok) {
    reviewItems.push({ code: "PRECISION_EXCEEDED", fieldPath, message: prec.reason });
  }
}

/**
 * Strict W3C XML Schema Part 2 §3.2.2 lexical boolean parser:
 * accepts "true" | "1" -> true, "false" | "0" -> false; rejects all other values (returns undefined).
 */
function parseXmlBoolean(node: unknown): boolean | undefined {
  const txt = textOf(node);
  if (txt === "true" || txt === "1") return true;
  if (txt === "false" || txt === "0") return false;
  return undefined;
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
  if (new TextEncoder().encode(xml).byteLength > MAX_XML_BYTES) {
    throw new Error("XML document exceeds maximum allowed size of 2 MB.");
  }
  const trimmed = xml.trim();
  if (!trimmed.startsWith("<")) {
    throw new Error("Invalid XML input: document does not start with '<'.");
  }
  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(trimmed)) {
    throw new Error("XML documents containing DOCTYPE or ENTITY declarations are rejected for security.");
  }

  const emptyElements = findEmptyXmlElements(trimmed);
  const parsed = xmlParser.parse(trimmed) as Record<string, unknown>;

  if (parsed.Invoice || parsed.CreditNote) {
    const isCredit = Boolean(parsed.CreditNote);
    const root = (parsed.Invoice ?? parsed.CreditNote) as Record<string, any>;
    const rootNs = attrOf(root, "xmlns");
    const sourceDiagnostics: SourceXmlDiagnostics = { emptyElements };
    if (rootNs && !SUPPORTED_UBL_NS.has(rootNs)) {
      sourceDiagnostics.namespaceError = `Unsupported UBL root namespace '${rootNs}'.`;
    }
    const customizationId = textOf(root.CustomizationID);
    const profile = detectProfileFromCustomization(customizationId, "PEPPOL-BIS-3");
    const docCurrency = textOf(root.DocumentCurrencyCode).toUpperCase();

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

    // BG-11: TaxRepresentativeParty
    let sellerTaxRepresentative: SellerTaxRepresentative | undefined;
    if (root.TaxRepresentativeParty) {
      const rep = root.TaxRepresentativeParty;
      const repAddr = rep.PostalAddress;
      sellerTaxRepresentative = {
        ...(textOf(rep.PartyName?.Name) ? { name: textOf(rep.PartyName?.Name) } : {}),
        ...(textOf(rep.PartyTaxScheme?.CompanyID) ? { vatId: textOf(rep.PartyTaxScheme?.CompanyID) } : {}),
        ...(repAddr
          ? {
              address: {
                ...(textOf(repAddr.StreetName) ? { line1: textOf(repAddr.StreetName) } : {}),
                ...(textOf(repAddr.CityName) ? { city: textOf(repAddr.CityName) } : {}),
                ...(textOf(repAddr.PostalZone) ? { postalCode: textOf(repAddr.PostalZone) } : {}),
                countryCode: textOf(repAddr.Country?.IdentificationCode),
              },
            }
          : {}),
      };
    }

    // BG-13 / BG-14 / BT-80: Delivery & InvoicePeriod
    const deliveryDate = textOf(root.Delivery?.ActualDeliveryDate);
    const deliverToCountry = textOf(
      root.Delivery?.DeliveryLocation?.Address?.Country?.IdentificationCode
    );
    const periodStart = textOf(root.InvoicePeriod?.StartDate);
    const periodEnd = textOf(root.InvoicePeriod?.EndDate);
    const delivery: DeliveryInformation | undefined =
      deliveryDate || deliverToCountry || periodStart || periodEnd
        ? {
            ...(deliveryDate ? { actualDeliveryDate: deliveryDate } : {}),
            ...(deliverToCountry ? { countryCode: deliverToCountry } : {}),
            ...(periodStart || periodEnd
              ? {
                  invoicingPeriod: {
                    ...(periodStart ? { startDate: periodStart } : {}),
                    ...(periodEnd ? { endDate: periodEnd } : {}),
                  },
                }
              : {}),
          }
        : undefined;

    const paymentMeans = asArray(root.PaymentMeans)[0] ?? {};
    const paymentTerms = asArray(root.PaymentTerms)[0] ?? {};

    const docAllowancesCharges: DocumentAllowanceCharge[] = asArray(root.AllowanceCharge).map(
      (ac: any) => {
        const pct = optionalNumOf(ac?.TaxCategory?.Percent);
        const parsedCharge = parseXmlBoolean(ac?.ChargeIndicator);
        return {
          isCharge: parsedCharge as boolean,
          amount: numOf(ac?.Amount, 0),
          reason: textOf(ac?.AllowanceChargeReason) || "Adjustment",
          taxCategory: (textOf(ac?.TaxCategory?.ID) || "") as TaxCategoryCode,
          ...(pct !== undefined ? { taxPercent: pct } : {}),
        };
      }
    );

    // Select TaxTotal matching DocumentCurrencyCode (never blindly pick accounting currency!)
    const allTaxTotals = asArray(root.TaxTotal);
    let taxTotalNode: Record<string, any> = {};
    if (allTaxTotals.length > 0) {
      const matched = allTaxTotals.find(
        (tt: any) => !docCurrency || attrOf(tt?.TaxAmount, "currencyID").toUpperCase() === docCurrency
      );
      if (matched) {
        taxTotalNode = matched;
      } else {
        const foundCcy = attrOf(allTaxTotals[0]?.TaxAmount, "currencyID") || "unknown";
        sourceDiagnostics.currencyMismatch = `No TaxTotal matched document currency '${docCurrency}' (found '${foundCcy}').`;
        taxTotalNode = allTaxTotals[0];
      }
    }

    const taxBreakdown: VatBreakdown[] = asArray(taxTotalNode.TaxSubtotal).map((sub: any) => {
      const cat = (textOf(sub?.TaxCategory?.ID) || "S") as TaxCategoryCode;
      const pct = optionalNumOf(sub?.TaxCategory?.Percent);
      return {
        taxCategory: cat,
        ...(pct !== undefined ? { taxPercent: pct } : {}),
        taxableAmount: numOf(sub?.TaxableAmount, 0),
        taxAmount: numOf(sub?.TaxAmount, 0),
        ...(textOf(sub?.TaxCategory?.TaxExemptionReason)
          ? { exemptionReason: textOf(sub?.TaxCategory?.TaxExemptionReason) }
          : {}),
        ...(textOf(sub?.TaxCategory?.TaxExemptionReasonCode)
          ? { exemptionReasonCode: textOf(sub?.TaxCategory?.TaxExemptionReasonCode) }
          : {}),
      };
    });

    const lmt = root.LegalMonetaryTotal ?? {};
    const xmlReviewItems: ReviewItem[] = [];
    const rawLines = asArray(isCredit ? root.CreditNoteLine : root.InvoiceLine);
    const lines: InvoiceLine[] = rawLines.map((ln: any, index: number) => {
      const qtyNode = isCredit ? ln?.CreditedQuantity : ln?.InvoicedQuantity;
      const baseQtyNode = ln?.Price?.BaseQuantity;
      checkXmlPrecision(qtyNode, `lines[${index}].quantity`, xmlReviewItems);
      checkXmlPrecision(ln?.Price?.PriceAmount, `lines[${index}].unitPrice`, xmlReviewItems);
      checkXmlPrecision(baseQtyNode, `lines[${index}].priceBaseQuantity`, xmlReviewItems);
      const baseQty = optionalNumOf(baseQtyNode);
      const baseQtyUnit = attrOf(baseQtyNode, "unitCode") || undefined;
      const linePct = optionalNumOf(ln?.Item?.ClassifiedTaxCategory?.Percent);
      let allowanceAmount: number | undefined;
      let chargeAmount: number | undefined;
      for (const lac of asArray(ln?.AllowanceCharge)) {
        const isCharge = parseXmlBoolean(lac?.ChargeIndicator);
        const amt = numOf(lac?.Amount, 0);
        if (isCharge === true) {
          if (!Number.isFinite(amt) || amt < 0) {
            (sourceDiagnostics.negativeLineAdjustments ??= []).push({
              ruleId: "BR-42",
              btCode: "BT-141",
              fieldPath: `lines[${index}].chargeAmount`,
              amount: amt,
              message: `Individual XML line charge amount (BT-141: ${amt}) on line ${index + 1} shall NOT be negative.`,
            });
          }
          chargeAmount = (chargeAmount ?? 0) + amt;
        } else if (isCharge === false) {
          if (!Number.isFinite(amt) || amt < 0) {
            (sourceDiagnostics.negativeLineAdjustments ??= []).push({
              ruleId: "BR-41",
              btCode: "BT-136",
              fieldPath: `lines[${index}].allowanceAmount`,
              amount: amt,
              message: `Individual XML line allowance amount (BT-136: ${amt}) on line ${index + 1} shall NOT be negative.`,
            });
          }
          allowanceAmount = (allowanceAmount ?? 0) + amt;
        } else {
          xmlReviewItems.push({
            code: "INVALID_CHARGE_INDICATOR",
            fieldPath: `lines[${index}].AllowanceCharge`,
            message: `Invalid XML ChargeIndicator '${textOf(lac?.ChargeIndicator)}' on line ${index + 1}.`,
          });
        }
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
        ...(baseQty !== undefined ? { priceBaseQuantity: baseQty } : {}),
        ...(baseQtyUnit ? { priceBaseUnitCode: baseQtyUnit } : {}),
        ...(allowanceAmount ? { allowanceAmount } : {}),
        ...(chargeAmount ? { chargeAmount } : {}),
        lineNetAmount: numOf(ln?.LineExtensionAmount, NaN),
        taxCategory: (textOf(ln?.Item?.ClassifiedTaxCategory?.ID) || "") as TaxCategoryCode | "",
        ...(linePct !== undefined ? { taxPercent: linePct } : {}),
      };
    });

    const notes = asArray(root.Note)
      .map((n) => textOf(n))
      .filter(Boolean);

    const sellerContactNode = supplierParty.Contact;
    const buyerContactNode = customerParty.Contact;
    const rawPayTermsNote = rawTextOf(paymentTerms.Note);
    const payTermsText = preserveSkontoTerms(rawPayTermsNote);
    const hasDiag =
      sourceDiagnostics.emptyElements.length > 0 ||
      Boolean(sourceDiagnostics.currencyMismatch) ||
      Boolean(sourceDiagnostics.namespaceError) ||
      Boolean(sourceDiagnostics.negativeLineAdjustments?.length);

    const invoice: EN16931Invoice = {
      profile,
      sourceCustomizationId: customizationId,
      invoiceNumber: textOf(root.ID),
      issueDate: textOf(root.IssueDate),
      ...(deliveryDate ? { actualDeliveryDate: deliveryDate } : {}),
      ...(delivery ? { delivery } : {}),
      ...(sellerTaxRepresentative ? { sellerTaxRepresentative } : {}),
      ...(hasDiag ? { sourceDiagnostics } : {}),
      ...(xmlReviewItems.length > 0 ? { reviewItems: xmlReviewItems } : {}),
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
        ...(payTermsText ? { paymentTerms: payTermsText } : {}),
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
    const rootNs = attrOf(root, "xmlns:rsm");
    const sourceDiagnostics: SourceXmlDiagnostics = { emptyElements };
    if (rootNs && !SUPPORTED_CII_NS.has(rootNs)) {
      sourceDiagnostics.namespaceError = `Unsupported CII root namespace '${rootNs}'.`;
    }
    const guidelineId = textOf(
      root.ExchangedDocumentContext?.GuidelineSpecifiedDocumentContextParameter?.ID
    );
    const profile = detectProfileFromCustomization(guidelineId, "FACTUR-X");
    const exDoc = root.ExchangedDocument ?? {};
    const tx = root.SupplyChainTradeTransaction ?? {};
    const agreement = tx.ApplicableHeaderTradeAgreement ?? {};
    const settlement = tx.ApplicableHeaderTradeSettlement ?? {};
    const docCurrency = textOf(settlement.InvoiceCurrencyCode).toUpperCase();

    const sellerNode = agreement.SellerTradeParty ?? {};
    const buyerNode = agreement.BuyerTradeParty ?? {};

    // BG-11: SellerTaxRepresentativeTradeParty
    let sellerTaxRepresentative: SellerTaxRepresentative | undefined;
    if (agreement.SellerTaxRepresentativeTradeParty) {
      const rep = agreement.SellerTaxRepresentativeTradeParty;
      const repAddr = rep.PostalTradeAddress;
      const repVat = asArray(rep.SpecifiedTaxRegistration)
        .map((tr: any) => textOf(tr?.ID))
        .find(Boolean);
      sellerTaxRepresentative = {
        ...(textOf(rep.Name) ? { name: textOf(rep.Name) } : {}),
        ...(repVat ? { vatId: repVat } : {}),
        ...(repAddr
          ? {
              address: {
                ...(textOf(repAddr.LineOne) ? { line1: textOf(repAddr.LineOne) } : {}),
                ...(textOf(repAddr.CityName) ? { city: textOf(repAddr.CityName) } : {}),
                ...(textOf(repAddr.PostcodeCode) ? { postalCode: textOf(repAddr.PostcodeCode) } : {}),
                countryCode: textOf(repAddr.CountryID),
              },
            }
          : {}),
      };
    }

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
    const deliverToCountry = textOf(tx.ApplicableHeaderTradeDelivery?.ShipToTradeParty?.PostalTradeAddress?.CountryID);
    const periodStart = textOf(settlement.BillingSpecifiedPeriod?.StartDateTime?.DateTimeString);
    const periodEnd = textOf(settlement.BillingSpecifiedPeriod?.EndDateTime?.DateTimeString);
    const delivery: DeliveryInformation | undefined =
      deliveryDate || deliverToCountry || periodStart || periodEnd
        ? {
            ...(deliveryDate ? { actualDeliveryDate: parseCiiDate(deliveryDate) } : {}),
            ...(deliverToCountry ? { countryCode: deliverToCountry } : {}),
            ...(periodStart || periodEnd
              ? {
                  invoicingPeriod: {
                    ...(periodStart ? { startDate: parseCiiDate(periodStart) } : {}),
                    ...(periodEnd ? { endDate: parseCiiDate(periodEnd) } : {}),
                  },
                }
              : {}),
          }
        : undefined;
    const dueDateRaw = textOf(payTerms?.DueDateDateTime?.DateTimeString);

    const docAllowancesCharges: DocumentAllowanceCharge[] = asArray(
      settlement.SpecifiedTradeAllowanceCharge
    ).map((ac: any) => {
      const pct = optionalNumOf(ac?.CategoryTradeTax?.RateApplicablePercent);
      const parsedCharge = parseXmlBoolean(ac?.ChargeIndicator?.Indicator);
      return {
        isCharge: parsedCharge as boolean,
        amount: numOf(ac?.ActualAmount, 0),
        reason: textOf(ac?.Reason) || "Adjustment",
        taxCategory: (textOf(ac?.CategoryTradeTax?.CategoryCode) || "") as TaxCategoryCode,
        ...(pct !== undefined ? { taxPercent: pct } : {}),
      };
    });

    const taxBreakdown: VatBreakdown[] = asArray(settlement.ApplicableTradeTax).map((tb: any) => {
      const pct = optionalNumOf(tb?.RateApplicablePercent);
      return {
        taxCategory: (textOf(tb?.CategoryCode) || "S") as TaxCategoryCode,
        ...(pct !== undefined ? { taxPercent: pct } : {}),
        taxableAmount: numOf(tb?.BasisAmount, 0),
        taxAmount: numOf(tb?.CalculatedAmount, 0),
        ...(textOf(tb?.ExemptionReason) ? { exemptionReason: textOf(tb?.ExemptionReason) } : {}),
        ...(textOf(tb?.ExemptionReasonCode)
          ? { exemptionReasonCode: textOf(tb?.ExemptionReasonCode) }
          : {}),
      };
    });

    const xmlReviewItems: ReviewItem[] = [];
    const lines: InvoiceLine[] = asArray(tx.IncludedSupplyChainTradeLineItem).map(
      (ln: any, index: number) => {
        const qtyNode = ln?.SpecifiedLineTradeDelivery?.BilledQuantity;
        const priceNode = ln?.SpecifiedLineTradeAgreement?.NetPriceProductTradePrice?.ChargeAmount;
        const baseQtyNode = ln?.SpecifiedLineTradeAgreement?.NetPriceProductTradePrice?.BasisQuantity;
        checkXmlPrecision(qtyNode, `lines[${index}].quantity`, xmlReviewItems);
        checkXmlPrecision(priceNode, `lines[${index}].unitPrice`, xmlReviewItems);
        checkXmlPrecision(baseQtyNode, `lines[${index}].priceBaseQuantity`, xmlReviewItems);
        const baseQty = optionalNumOf(baseQtyNode);
        const baseQtyUnit = attrOf(baseQtyNode, "unitCode") || undefined;
        const lineSettle = ln?.SpecifiedLineTradeSettlement ?? {};
        const linePct = optionalNumOf(lineSettle.ApplicableTradeTax?.RateApplicablePercent);
        let allowanceAmount: number | undefined;
        let chargeAmount: number | undefined;
        for (const lac of asArray(lineSettle.SpecifiedTradeAllowanceCharge)) {
          const isCharge = parseXmlBoolean(lac?.ChargeIndicator?.Indicator);
          const amt = numOf(lac?.ActualAmount, 0);
          if (isCharge === true) {
            if (!Number.isFinite(amt) || amt < 0) {
              (sourceDiagnostics.negativeLineAdjustments ??= []).push({
                ruleId: "BR-42",
                btCode: "BT-141",
                fieldPath: `lines[${index}].chargeAmount`,
                amount: amt,
                message: `Individual XML line charge amount (BT-141: ${amt}) on line ${index + 1} shall NOT be negative.`,
              });
            }
            chargeAmount = (chargeAmount ?? 0) + amt;
          } else if (isCharge === false) {
            if (!Number.isFinite(amt) || amt < 0) {
              (sourceDiagnostics.negativeLineAdjustments ??= []).push({
                ruleId: "BR-41",
                btCode: "BT-136",
                fieldPath: `lines[${index}].allowanceAmount`,
                amount: amt,
                message: `Individual XML line allowance amount (BT-136: ${amt}) on line ${index + 1} shall NOT be negative.`,
              });
            }
            allowanceAmount = (allowanceAmount ?? 0) + amt;
          } else {
            xmlReviewItems.push({
              code: "INVALID_CHARGE_INDICATOR",
              fieldPath: `lines[${index}].SpecifiedTradeAllowanceCharge`,
              message: `Invalid XML ChargeIndicator '${textOf(lac?.ChargeIndicator?.Indicator)}' on line ${index + 1}.`,
            });
          }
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
          ...(baseQty !== undefined ? { priceBaseQuantity: baseQty } : {}),
          ...(baseQtyUnit ? { priceBaseUnitCode: baseQtyUnit } : {}),
          ...(allowanceAmount ? { allowanceAmount } : {}),
          ...(chargeAmount ? { chargeAmount } : {}),
          lineNetAmount: numOf(
            lineSettle.SpecifiedTradeSettlementLineMonetarySummation?.LineTotalAmount,
            NaN
          ),
          taxCategory: (textOf(lineSettle.ApplicableTradeTax?.CategoryCode) ||
            "") as TaxCategoryCode | "",
          ...(linePct !== undefined ? { taxPercent: linePct } : {}),
        };
      }
    );

    const summation = settlement.SpecifiedTradeSettlementHeaderMonetarySummation ?? {};
    const allCiiTaxTotals = asArray(summation.TaxTotalAmount);
    let ciiTaxTotalNode: unknown = allCiiTaxTotals[0];
    if (allCiiTaxTotals.length > 0 && docCurrency) {
      const matched = allCiiTaxTotals.find((t: any) => {
        const c = attrOf(t, "currencyID").toUpperCase();
        return !c || c === docCurrency;
      });
      if (matched) {
        ciiTaxTotalNode = matched;
      } else {
        sourceDiagnostics.currencyMismatch = `No TaxTotalAmount matched document currency '${docCurrency}'.`;
      }
    }

    const notes = asArray(exDoc.IncludedNote)
      .map((n: any) => textOf(n?.Content))
      .filter(Boolean);

    const sellerContact = sellerNode.DefinedTradeContact;
    const payTermsText = preserveSkontoTerms(rawTextOf(payTerms.Description));
    const hasDiag =
      sourceDiagnostics.emptyElements.length > 0 ||
      Boolean(sourceDiagnostics.currencyMismatch) ||
      Boolean(sourceDiagnostics.namespaceError) ||
      Boolean(sourceDiagnostics.negativeLineAdjustments?.length);

    const invoice: EN16931Invoice = {
      profile,
      sourceCustomizationId: guidelineId,
      invoiceNumber: textOf(exDoc.ID),
      issueDate: parseCiiDate(textOf(exDoc.IssueDateTime?.DateTimeString)),
      ...(deliveryDate ? { actualDeliveryDate: parseCiiDate(deliveryDate) } : {}),
      ...(delivery ? { delivery } : {}),
      ...(sellerTaxRepresentative ? { sellerTaxRepresentative } : {}),
      ...(hasDiag ? { sourceDiagnostics } : {}),
      ...(xmlReviewItems.length > 0 ? { reviewItems: xmlReviewItems } : {}),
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
        ...(payTermsText ? { paymentTerms: payTermsText } : {}),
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
        taxTotalAmount: numOf(ciiTaxTotalNode, 0),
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

  if (parsed.CrossIndustryDocument) {
    throw new Error(
      "Legacy ZUGFeRD 1.0 (<rsm:CrossIndustryDocument>) is not EN 16931 / Factur-X 2.x compliant. Request a ZUGFeRD 2.x / Factur-X (<rsm:CrossIndustryInvoice>) or XRechnung 3.0 invoice from the issuer."
    );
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
