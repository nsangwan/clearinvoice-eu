import { buyerEndpoint, specificationIds, EN16931Invoice, fmt2, fmtPrice, fmtQty } from "./model";
import { escapeXml } from "./ubl-compiler";

function toCiiDate102(isoDate: string): string {
  return isoDate.trim().replace(/-/g, "");
}

/**
 * Deterministic UN/CEFACT Cross Industry Invoice (CII D16B) Compiler
 * Compliant with Factur-X 1.0.07 (EN 16931 Comfort profile) and XRechnung 3.0 CII.
 */
export function compileCiiXml(invoice: EN16931Invoice): string {
  const profile = invoice.profile ?? "FACTUR-X";
  const guidelineId = specificationIds[profile === "XRECHNUNG" ? profile : "FACTUR-X"];
  const ccy = escapeXml(invoice.currencyCode.trim().toUpperCase());

  const out: string[] = [];
  out.push(`<?xml version="1.0" encoding="UTF-8"?>`);
  out.push(
    `<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100" xmlns:qdt="urn:un:unece:uncefact:data:standard:QualifiedDataType:100" xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100" xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100">`
  );

  // ExchangedDocumentContext
  out.push(`  <rsm:ExchangedDocumentContext>`);
  if (profile === "XRECHNUNG") {
    out.push(`    <ram:BusinessProcessSpecifiedDocumentContextParameter>`);
    out.push(`      <ram:ID>urn:fdc:peppol.eu:2017:poacc:billing:01:1.0</ram:ID>`);
    out.push(`    </ram:BusinessProcessSpecifiedDocumentContextParameter>`);
  }
  out.push(`    <ram:GuidelineSpecifiedDocumentContextParameter>`);
  out.push(`      <ram:ID>${escapeXml(guidelineId)}</ram:ID>`);
  out.push(`    </ram:GuidelineSpecifiedDocumentContextParameter>`);
  out.push(`  </rsm:ExchangedDocumentContext>`);

  // ExchangedDocument
  out.push(`  <rsm:ExchangedDocument>`);
  out.push(`    <ram:ID>${escapeXml(invoice.invoiceNumber.trim())}</ram:ID>`);
  out.push(`    <ram:TypeCode>${escapeXml(invoice.typeCode)}</ram:TypeCode>`);
  out.push(`    <ram:IssueDateTime>`);
  out.push(
    `      <udt:DateTimeString format="102">${escapeXml(
      toCiiDate102(invoice.issueDate)
    )}</udt:DateTimeString>`
  );
  out.push(`    </ram:IssueDateTime>`);
  for (const note of invoice.notes ?? []) {
    if (note.trim()) {
      out.push(`    <ram:IncludedNote>`);
      out.push(`      <ram:Content>${escapeXml(note.trim())}</ram:Content>`);
      out.push(`    </ram:IncludedNote>`);
    }
  }
  out.push(`  </rsm:ExchangedDocument>`);

  // SupplyChainTradeTransaction
  out.push(`  <rsm:SupplyChainTradeTransaction>`);

  // BG-25: Line Items
  for (const line of invoice.lines) {
    out.push(`    <ram:IncludedSupplyChainTradeLineItem>`);
    out.push(`      <ram:AssociatedDocumentLineDocument>`);
    out.push(`        <ram:LineID>${escapeXml(line.id.trim())}</ram:LineID>`);
    out.push(`      </ram:AssociatedDocumentLineDocument>`);
    out.push(`      <ram:SpecifiedTradeProduct>`);
    if (line.sellerItemId?.trim()) {
      out.push(`        <ram:SellerAssignedID>${escapeXml(line.sellerItemId.trim())}</ram:SellerAssignedID>`);
    }
    out.push(`        <ram:Name>${escapeXml(line.name.trim())}</ram:Name>`);
    if (line.description?.trim()) {
      out.push(`        <ram:Description>${escapeXml(line.description.trim())}</ram:Description>`);
    }
    out.push(`      </ram:SpecifiedTradeProduct>`);
    out.push(`      <ram:SpecifiedLineTradeAgreement>`);
    out.push(`        <ram:NetPriceProductTradePrice>`);
    out.push(
      `          <ram:ChargeAmount>${fmtQty(line.unitPrice)}</ram:ChargeAmount>`
    );
    if (line.priceBaseQuantity !== undefined && line.priceBaseQuantity !== 1) {
      const baseUnitAttr = line.priceBaseUnitCode?.trim()
        ? ` unitCode="${escapeXml(line.priceBaseUnitCode.trim().toUpperCase())}"`
        : "";
      out.push(`          <ram:BasisQuantity${baseUnitAttr}>${fmtQty(line.priceBaseQuantity)}</ram:BasisQuantity>`);
    }
    out.push(`        </ram:NetPriceProductTradePrice>`);
    out.push(`      </ram:SpecifiedLineTradeAgreement>`);
    out.push(`      <ram:SpecifiedLineTradeDelivery>`);
    out.push(
      `        <ram:BilledQuantity unitCode="${escapeXml(
        line.unitCode.trim().toUpperCase()
      )}">${fmtQty(line.quantity)}</ram:BilledQuantity>`
    );
    out.push(`      </ram:SpecifiedLineTradeDelivery>`);
    out.push(`      <ram:SpecifiedLineTradeSettlement>`);
    out.push(`        <ram:ApplicableTradeTax>`);
    out.push(`          <ram:TypeCode>VAT</ram:TypeCode>`);
    out.push(`          <ram:CategoryCode>${escapeXml(line.taxCategory)}</ram:CategoryCode>`);
    if (line.taxCategory !== "O" && line.taxPercent !== undefined) {
      out.push(
        `          <ram:RateApplicablePercent>${fmtQty(line.taxPercent)}</ram:RateApplicablePercent>`
      );
    }
    out.push(`        </ram:ApplicableTradeTax>`);
    if (line.allowanceAmount && line.allowanceAmount > 0) {
      out.push(`        <ram:SpecifiedTradeAllowanceCharge>`);
      out.push(`          <ram:ChargeIndicator><udt:Indicator>false</udt:Indicator></ram:ChargeIndicator>`);
      out.push(`          <ram:ActualAmount>${fmt2(line.allowanceAmount)}</ram:ActualAmount>`);
      out.push(`          <ram:Reason>Line discount</ram:Reason>`);
      out.push(`        </ram:SpecifiedTradeAllowanceCharge>`);
    }
    if (line.chargeAmount && line.chargeAmount > 0) {
      out.push(`        <ram:SpecifiedTradeAllowanceCharge>`);
      out.push(`          <ram:ChargeIndicator><udt:Indicator>true</udt:Indicator></ram:ChargeIndicator>`);
      out.push(`          <ram:ActualAmount>${fmt2(line.chargeAmount)}</ram:ActualAmount>`);
      out.push(`          <ram:Reason>Line surcharge</ram:Reason>`);
      out.push(`        </ram:SpecifiedTradeAllowanceCharge>`);
    }
    out.push(`        <ram:SpecifiedTradeSettlementLineMonetarySummation>`);
    out.push(`          <ram:LineTotalAmount>${fmt2(line.lineNetAmount)}</ram:LineTotalAmount>`);
    out.push(`        </ram:SpecifiedTradeSettlementLineMonetarySummation>`);
    out.push(`      </ram:SpecifiedLineTradeSettlement>`);
    out.push(`    </ram:IncludedSupplyChainTradeLineItem>`);
  }

  // ApplicableHeaderTradeAgreement (Seller & Buyer)
  const seller = invoice.seller;
  const buyer = invoice.buyer;
  out.push(`    <ram:ApplicableHeaderTradeAgreement>`);
  if (invoice.buyerReference?.trim()) {
    out.push(`      <ram:BuyerReference>${escapeXml(invoice.buyerReference.trim())}</ram:BuyerReference>`);
  }
  out.push(`      <ram:SellerTradeParty>`);
  out.push(`        <ram:Name>${escapeXml(seller.name.trim())}</ram:Name>`);
  if (
    seller.contact &&
    (seller.contact.name?.trim() || seller.contact.phone?.trim() || seller.contact.email?.trim())
  ) {
    out.push(`        <ram:DefinedTradeContact>`);
    if (seller.contact.name?.trim()) {
      out.push(`          <ram:PersonName>${escapeXml(seller.contact.name.trim())}</ram:PersonName>`);
    }
    if (seller.contact.phone?.trim()) {
      out.push(`          <ram:TelephoneUniversalCommunication>`);
      out.push(
        `            <ram:CompleteNumber>${escapeXml(seller.contact.phone.trim())}</ram:CompleteNumber>`
      );
      out.push(`          </ram:TelephoneUniversalCommunication>`);
    }
    if (seller.contact.email?.trim()) {
      out.push(`          <ram:EmailURIUniversalCommunication>`);
      out.push(`            <ram:URIID>${escapeXml(seller.contact.email.trim())}</ram:URIID>`);
      out.push(`          </ram:EmailURIUniversalCommunication>`);
    }
    out.push(`        </ram:DefinedTradeContact>`);
  }
  if (seller.legalRegistrationId?.trim() || seller.tradingName?.trim()) {
    out.push(`        <ram:SpecifiedLegalOrganization>`);
    if (seller.legalRegistrationId?.trim()) {
      const schemeAttr = seller.legalRegistrationScheme?.trim()
        ? ` schemeID="${escapeXml(seller.legalRegistrationScheme.trim())}"`
        : "";
      out.push(
        `          <ram:ID${schemeAttr}>${escapeXml(seller.legalRegistrationId.trim())}</ram:ID>`
      );
    }
    if (seller.tradingName?.trim()) {
      out.push(`          <ram:TradingBusinessName>${escapeXml(seller.tradingName.trim())}</ram:TradingBusinessName>`);
    }
    out.push(`        </ram:SpecifiedLegalOrganization>`);
  }
  out.push(`        <ram:PostalTradeAddress>`);
  if (seller.address.postalCode?.trim()) {
    out.push(`          <ram:PostcodeCode>${escapeXml(seller.address.postalCode.trim())}</ram:PostcodeCode>`);
  }
  if (seller.address.line1?.trim()) {
    out.push(`          <ram:LineOne>${escapeXml(seller.address.line1.trim())}</ram:LineOne>`);
  }
  if (seller.address.line2?.trim()) {
    out.push(`          <ram:LineTwo>${escapeXml(seller.address.line2.trim())}</ram:LineTwo>`);
  }
  if (seller.address.city?.trim()) {
    out.push(`          <ram:CityName>${escapeXml(seller.address.city.trim())}</ram:CityName>`);
  }
  out.push(
    `          <ram:CountryID>${escapeXml(
      seller.address.countryCode.trim().toUpperCase()
    )}</ram:CountryID>`
  );
  if (seller.address.subdivision?.trim()) {
    out.push(
      `          <ram:CountrySubDivisionName>${escapeXml(
        seller.address.subdivision.trim()
      )}</ram:CountrySubDivisionName>`
    );
  }
  out.push(`        </ram:PostalTradeAddress>`);
  if (seller.endpointId?.trim()) {
    const scheme = escapeXml(seller.endpointScheme?.trim() || "EM");
    out.push(`        <ram:URIUniversalCommunication>`);
    out.push(
      `          <ram:URIID schemeID="${scheme}">${escapeXml(seller.endpointId.trim())}</ram:URIID>`
    );
    out.push(`        </ram:URIUniversalCommunication>`);
  }
  if (seller.vatId?.trim()) {
    out.push(`        <ram:SpecifiedTaxRegistration>`);
    out.push(
      `          <ram:ID schemeID="VA">${escapeXml(
        seller.vatId.replace(/\s+/g, "").toUpperCase()
      )}</ram:ID>`
    );
    out.push(`        </ram:SpecifiedTaxRegistration>`);
  }
  if (seller.taxRegistrationId?.trim()) {
    out.push(`        <ram:SpecifiedTaxRegistration>`);
    out.push(
      `          <ram:ID schemeID="FC">${escapeXml(seller.taxRegistrationId.trim())}</ram:ID>`
    );
    out.push(`        </ram:SpecifiedTaxRegistration>`);
  }
  out.push(`      </ram:SellerTradeParty>`);

  out.push(`      <ram:BuyerTradeParty>`);
  out.push(`        <ram:Name>${escapeXml(buyer.name.trim())}</ram:Name>`);
  if (buyer.legalRegistrationId?.trim() || buyer.tradingName?.trim()) {
    out.push(`        <ram:SpecifiedLegalOrganization>`);
    if (buyer.legalRegistrationId?.trim()) {
      const schemeAttr = buyer.legalRegistrationScheme?.trim()
        ? ` schemeID="${escapeXml(buyer.legalRegistrationScheme.trim())}"`
        : "";
      out.push(
        `          <ram:ID${schemeAttr}>${escapeXml(buyer.legalRegistrationId.trim())}</ram:ID>`
      );
    }
    if (buyer.tradingName?.trim()) {
      out.push(`          <ram:TradingBusinessName>${escapeXml(buyer.tradingName.trim())}</ram:TradingBusinessName>`);
    }
    out.push(`        </ram:SpecifiedLegalOrganization>`);
  }
  out.push(`        <ram:PostalTradeAddress>`);
  if (buyer.address.postalCode?.trim()) {
    out.push(`          <ram:PostcodeCode>${escapeXml(buyer.address.postalCode.trim())}</ram:PostcodeCode>`);
  }
  if (buyer.address.line1?.trim()) {
    out.push(`          <ram:LineOne>${escapeXml(buyer.address.line1.trim())}</ram:LineOne>`);
  }
  if (buyer.address.line2?.trim()) {
    out.push(`          <ram:LineTwo>${escapeXml(buyer.address.line2.trim())}</ram:LineTwo>`);
  }
  if (buyer.address.city?.trim()) {
    out.push(`          <ram:CityName>${escapeXml(buyer.address.city.trim())}</ram:CityName>`);
  }
  out.push(
    `          <ram:CountryID>${escapeXml(
      buyer.address.countryCode.trim().toUpperCase()
    )}</ram:CountryID>`
  );
  out.push(`        </ram:PostalTradeAddress>`);
  const endpoint = buyerEndpoint(buyer);
  if (endpoint.id?.trim()) {
    const scheme = escapeXml(endpoint.scheme?.trim());
    out.push(`        <ram:URIUniversalCommunication>`);
    out.push(
      `          <ram:URIID schemeID="${scheme}">${escapeXml(endpoint.id.trim())}</ram:URIID>`
    );
    out.push(`        </ram:URIUniversalCommunication>`);
  }
  if (buyer.vatId?.trim()) {
    out.push(`        <ram:SpecifiedTaxRegistration>`);
    out.push(
      `          <ram:ID schemeID="VA">${escapeXml(
        buyer.vatId.replace(/\s+/g, "").toUpperCase()
      )}</ram:ID>`
    );
    out.push(`        </ram:SpecifiedTaxRegistration>`);
  }
  out.push(`      </ram:BuyerTradeParty>`);

  const taxRep = invoice.sellerTaxRepresentative;
  if (taxRep && (taxRep.name?.trim() || taxRep.vatId?.trim() || taxRep.address)) {
    out.push(`      <ram:SellerTaxRepresentativeTradeParty>`);
    if (taxRep.name?.trim()) {
      out.push(`        <ram:Name>${escapeXml(taxRep.name.trim())}</ram:Name>`);
    }
    if (taxRep.address) {
      out.push(`        <ram:PostalTradeAddress>`);
      if (taxRep.address.postalCode?.trim()) out.push(`          <ram:PostcodeCode>${escapeXml(taxRep.address.postalCode.trim())}</ram:PostcodeCode>`);
      if (taxRep.address.line1?.trim()) out.push(`          <ram:LineOne>${escapeXml(taxRep.address.line1.trim())}</ram:LineOne>`);
      if (taxRep.address.city?.trim()) out.push(`          <ram:CityName>${escapeXml(taxRep.address.city.trim())}</ram:CityName>`);
      if (taxRep.address.countryCode?.trim()) out.push(`          <ram:CountryID>${escapeXml(taxRep.address.countryCode.trim().toUpperCase())}</ram:CountryID>`);
      out.push(`        </ram:PostalTradeAddress>`);
    }
    if (taxRep.vatId?.trim()) {
      out.push(`        <ram:SpecifiedTaxRegistration>`);
      out.push(`          <ram:ID schemeID="VA">${escapeXml(taxRep.vatId.replace(/\s+/g, "").toUpperCase())}</ram:ID>`);
      out.push(`        </ram:SpecifiedTaxRegistration>`);
    }
    out.push(`      </ram:SellerTaxRepresentativeTradeParty>`);
  }

  if (invoice.orderReference?.trim()) {
    out.push(`      <ram:BuyerOrderReferencedDocument>`);
    out.push(
      `        <ram:IssuerAssignedID>${escapeXml(invoice.orderReference.trim())}</ram:IssuerAssignedID>`
    );
    out.push(`      </ram:BuyerOrderReferencedDocument>`);
  }
  out.push(`    </ram:ApplicableHeaderTradeAgreement>`);

  const deliveryDate = invoice.delivery?.actualDeliveryDate ?? invoice.actualDeliveryDate;
  const deliverToCountry = invoice.delivery?.countryCode?.trim().toUpperCase();
  if (deliveryDate || deliverToCountry) {
    out.push(`    <ram:ApplicableHeaderTradeDelivery>`);
    if (deliverToCountry) {
      out.push(`      <ram:ShipToTradeParty>`);
      out.push(`        <ram:PostalTradeAddress>`);
      out.push(`          <ram:CountryID>${escapeXml(deliverToCountry)}</ram:CountryID>`);
      out.push(`        </ram:PostalTradeAddress>`);
      out.push(`      </ram:ShipToTradeParty>`);
    }
    if (deliveryDate) {
      out.push(`      <ram:ActualDeliverySupplyChainEvent>`);
      out.push(`        <ram:OccurrenceDateTime>`);
      out.push(`          <udt:DateTimeString format="102">${escapeXml(toCiiDate102(deliveryDate))}</udt:DateTimeString>`);
      out.push(`        </ram:OccurrenceDateTime>`);
      out.push(`      </ram:ActualDeliverySupplyChainEvent>`);
    }
    out.push(`    </ram:ApplicableHeaderTradeDelivery>`);
  } else {
    out.push(`    <ram:ApplicableHeaderTradeDelivery/>`);
  }

  // ApplicableHeaderTradeSettlement
  out.push(`    <ram:ApplicableHeaderTradeSettlement>`);
  if (invoice.payment?.remittanceInformation?.trim()) {
    out.push(
      `      <ram:PaymentReference>${escapeXml(
        invoice.payment.remittanceInformation.trim()
      )}</ram:PaymentReference>`
    );
  }
  out.push(`      <ram:InvoiceCurrencyCode>${ccy}</ram:InvoiceCurrencyCode>`);

  if (invoice.payment?.meansCode?.trim()) {
    out.push(`      <ram:SpecifiedTradeSettlementPaymentMeans>`);
    out.push(`        <ram:TypeCode>${escapeXml(invoice.payment.meansCode.trim())}</ram:TypeCode>`);
    if (invoice.payment.iban?.trim()) {
      const cleanIban = invoice.payment.iban.replace(/[\s-]+/g, "").toUpperCase();
      out.push(`        <ram:PayeePartyCreditorFinancialAccount>`);
      out.push(`          <ram:IBANID>${escapeXml(cleanIban)}</ram:IBANID>`);
      if (invoice.payment.accountName?.trim()) {
        out.push(
          `          <ram:AccountName>${escapeXml(invoice.payment.accountName.trim())}</ram:AccountName>`
        );
      }
      out.push(`        </ram:PayeePartyCreditorFinancialAccount>`);
    }
    if (invoice.payment.bic?.trim()) {
      out.push(`        <ram:PayeeSpecifiedCreditorFinancialInstitution>`);
      out.push(
        `          <ram:BICID>${escapeXml(invoice.payment.bic.trim().toUpperCase())}</ram:BICID>`
      );
      out.push(`        </ram:PayeeSpecifiedCreditorFinancialInstitution>`);
    }
    out.push(`      </ram:SpecifiedTradeSettlementPaymentMeans>`);
  }

  // BG-23: ApplicableTradeTax
  for (const tb of invoice.taxBreakdown) {
    out.push(`      <ram:ApplicableTradeTax>`);
    out.push(`        <ram:CalculatedAmount>${fmt2(tb.taxAmount)}</ram:CalculatedAmount>`);
    out.push(`        <ram:TypeCode>VAT</ram:TypeCode>`);
    if (tb.exemptionReason?.trim()) {
      out.push(`        <ram:ExemptionReason>${escapeXml(tb.exemptionReason.trim())}</ram:ExemptionReason>`);
    }
    out.push(`        <ram:BasisAmount>${fmt2(tb.taxableAmount)}</ram:BasisAmount>`);
    out.push(`        <ram:CategoryCode>${escapeXml(tb.taxCategory)}</ram:CategoryCode>`);
    if (tb.exemptionReasonCode?.trim()) {
      out.push(
        `        <ram:ExemptionReasonCode>${escapeXml(
          tb.exemptionReasonCode.trim()
        )}</ram:ExemptionReasonCode>`
      );
    }
    if (tb.taxCategory !== "O" && tb.taxPercent !== undefined) {
      out.push(
        `        <ram:RateApplicablePercent>${fmtQty(tb.taxPercent)}</ram:RateApplicablePercent>`
      );
    }
    out.push(`      </ram:ApplicableTradeTax>`);
  }

  // BG-14: BillingSpecifiedPeriod
  if (invoice.delivery?.invoicingPeriod?.startDate?.trim() || invoice.delivery?.invoicingPeriod?.endDate?.trim()) {
    out.push(`      <ram:BillingSpecifiedPeriod>`);
    if (invoice.delivery.invoicingPeriod.startDate?.trim()) {
      out.push(`        <ram:StartDateTime><udt:DateTimeString format="102">${escapeXml(toCiiDate102(invoice.delivery.invoicingPeriod.startDate))}</udt:DateTimeString></ram:StartDateTime>`);
    }
    if (invoice.delivery.invoicingPeriod.endDate?.trim()) {
      out.push(`        <ram:EndDateTime><udt:DateTimeString format="102">${escapeXml(toCiiDate102(invoice.delivery.invoicingPeriod.endDate))}</udt:DateTimeString></ram:EndDateTime>`);
    }
    out.push(`      </ram:BillingSpecifiedPeriod>`);
  }

  // BG-20 / BG-21: Document AllowanceCharge
  for (const ac of invoice.allowancesCharges ?? []) {
    out.push(`      <ram:SpecifiedTradeAllowanceCharge>`);
    out.push(`        <ram:ChargeIndicator>`);
    out.push(`          <udt:Indicator>${ac.isCharge ? "true" : "false"}</udt:Indicator>`);
    out.push(`        </ram:ChargeIndicator>`);
    out.push(`        <ram:ActualAmount>${fmt2(ac.amount)}</ram:ActualAmount>`);
    if (ac.reason?.trim()) {
      out.push(`        <ram:Reason>${escapeXml(ac.reason.trim())}</ram:Reason>`);
    }
    out.push(`        <ram:CategoryTradeTax>`);
    out.push(`          <ram:TypeCode>VAT</ram:TypeCode>`);
    out.push(`          <ram:CategoryCode>${escapeXml(ac.taxCategory)}</ram:CategoryCode>`);
    if (ac.taxCategory !== "O" && ac.taxPercent !== undefined) {
      out.push(
        `          <ram:RateApplicablePercent>${fmtQty(ac.taxPercent)}</ram:RateApplicablePercent>`
      );
    }
    out.push(`        </ram:CategoryTradeTax>`);
    out.push(`      </ram:SpecifiedTradeAllowanceCharge>`);
  }

  // PaymentTerms + DueDate (preserve trailing newline for XRechnung #SKONTO# DE-R-018)
  if (invoice.payment?.paymentTerms?.trim() || invoice.dueDate?.trim()) {
    out.push(`      <ram:SpecifiedTradePaymentTerms>`);
    if (invoice.payment?.paymentTerms?.trim()) {
      const rawTerms = invoice.payment.paymentTerms;
      const serializedTerms = /#SKONTO#/i.test(rawTerms)
        ? rawTerms.replace(/\r\n/g, "\n").replace(/^\n+/, "").replace(/\n*$/, "\n")
        : rawTerms.trim();
      out.push(
        `        <ram:Description>${escapeXml(serializedTerms)}</ram:Description>`
      );
    }
    if (invoice.dueDate?.trim()) {
      out.push(`        <ram:DueDateDateTime>`);
      out.push(
        `          <udt:DateTimeString format="102">${escapeXml(
          toCiiDate102(invoice.dueDate)
        )}</udt:DateTimeString>`
      );
      out.push(`        </ram:DueDateDateTime>`);
    }
    out.push(`      </ram:SpecifiedTradePaymentTerms>`);
  }

  // BG-22: SpecifiedTradeSettlementHeaderMonetarySummation
  const t = invoice.totals;
  out.push(`      <ram:SpecifiedTradeSettlementHeaderMonetarySummation>`);
  out.push(`        <ram:LineTotalAmount>${fmt2(t.sumOfLineNetAmounts)}</ram:LineTotalAmount>`);
  if (t.chargesTotal !== undefined && t.chargesTotal !== 0) {
    out.push(`        <ram:ChargeTotalAmount>${fmt2(t.chargesTotal)}</ram:ChargeTotalAmount>`);
  }
  if (t.allowancesTotal !== undefined && t.allowancesTotal !== 0) {
    out.push(`        <ram:AllowanceTotalAmount>${fmt2(t.allowancesTotal)}</ram:AllowanceTotalAmount>`);
  }
  out.push(`        <ram:TaxBasisTotalAmount>${fmt2(t.taxExclusiveAmount)}</ram:TaxBasisTotalAmount>`);
  out.push(
    `        <ram:TaxTotalAmount currencyID="${ccy}">${fmt2(t.taxTotalAmount)}</ram:TaxTotalAmount>`
  );
  if (t.roundingAmount !== undefined && t.roundingAmount !== 0) {
    out.push(`        <ram:RoundingAmount>${fmt2(t.roundingAmount)}</ram:RoundingAmount>`);
  }
  out.push(`        <ram:GrandTotalAmount>${fmt2(t.taxInclusiveAmount)}</ram:GrandTotalAmount>`);
  if (t.prepaidAmount !== undefined && t.prepaidAmount !== 0) {
    out.push(`        <ram:TotalPrepaidAmount>${fmt2(t.prepaidAmount)}</ram:TotalPrepaidAmount>`);
  }
  out.push(`        <ram:DuePayableAmount>${fmt2(t.payableAmount)}</ram:DuePayableAmount>`);
  out.push(`      </ram:SpecifiedTradeSettlementHeaderMonetarySummation>`);

  out.push(`    </ram:ApplicableHeaderTradeSettlement>`);
  out.push(`  </rsm:SupplyChainTradeTransaction>`);
  out.push(`</rsm:CrossIndustryInvoice>`);
  return out.join("\n");
}
