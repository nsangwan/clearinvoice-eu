import { buyerEndpoint, specificationIds, EN16931Invoice, fmt2, fmtPrice, fmtQty } from "./model";

export function escapeXml(value: string | number | undefined | null): string {
  if (value === undefined || value === null) return "";
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * Deterministic OASIS UBL 2.1 Compiler for Peppol BIS Billing 3.0 & KoSIT XRechnung 3.0.
 * Zero empty elements (PEPPOL-EN16931-R008 compliant) and strict XML entity escaping.
 */
export function compileUblXml(invoice: EN16931Invoice): string {
  const profile = invoice.profile ?? "PEPPOL-BIS-3";
  const isCreditNote = invoice.typeCode === "381";
  const rootTag = isCreditNote ? "CreditNote" : "Invoice";
  const rootNs = isCreditNote
    ? "urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2"
    : "urn:oasis:names:specification:ubl:schema:xsd:Invoice-2";
  const typeCodeTag = isCreditNote ? "cbc:CreditNoteTypeCode" : "cbc:InvoiceTypeCode";
  const lineTag = isCreditNote ? "cac:CreditNoteLine" : "cac:InvoiceLine";
  const qtyTag = isCreditNote ? "cbc:CreditedQuantity" : "cbc:InvoicedQuantity";

  const customizationId = specificationIds[profile];
  const profileId = "urn:fdc:peppol.eu:2017:poacc:billing:01:1.0";
  const ccy = escapeXml(invoice.currencyCode.trim().toUpperCase());

  const out: string[] = [];
  out.push(`<?xml version="1.0" encoding="UTF-8"?>`);
  out.push(
    `<${rootTag} xmlns="${rootNs}" xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">`
  );
  out.push(`  <cbc:CustomizationID>${escapeXml(customizationId)}</cbc:CustomizationID>`);
  out.push(`  <cbc:ProfileID>${escapeXml(profileId)}</cbc:ProfileID>`);
  out.push(`  <cbc:ID>${escapeXml(invoice.invoiceNumber.trim())}</cbc:ID>`);
  out.push(`  <cbc:IssueDate>${escapeXml(invoice.issueDate.trim())}</cbc:IssueDate>`);
  if (!isCreditNote && invoice.dueDate?.trim()) {
    out.push(`  <cbc:DueDate>${escapeXml(invoice.dueDate.trim())}</cbc:DueDate>`);
  }
  out.push(`  <${typeCodeTag}>${escapeXml(invoice.typeCode)}</${typeCodeTag}>`);

  for (const note of invoice.notes ?? []) {
    if (note.trim()) {
      out.push(`  <cbc:Note>${escapeXml(note.trim())}</cbc:Note>`);
    }
  }

  out.push(`  <cbc:DocumentCurrencyCode>${ccy}</cbc:DocumentCurrencyCode>`);

  if (invoice.buyerReference?.trim()) {
    out.push(`  <cbc:BuyerReference>${escapeXml(invoice.buyerReference.trim())}</cbc:BuyerReference>`);
  }

  // BG-14: InvoicePeriod
  if (invoice.delivery?.invoicingPeriod?.startDate?.trim() || invoice.delivery?.invoicingPeriod?.endDate?.trim()) {
    out.push(`  <cac:InvoicePeriod>`);
    if (invoice.delivery.invoicingPeriod.startDate?.trim()) {
      out.push(`    <cbc:StartDate>${escapeXml(invoice.delivery.invoicingPeriod.startDate.trim())}</cbc:StartDate>`);
    }
    if (invoice.delivery.invoicingPeriod.endDate?.trim()) {
      out.push(`    <cbc:EndDate>${escapeXml(invoice.delivery.invoicingPeriod.endDate.trim())}</cbc:EndDate>`);
    }
    out.push(`  </cac:InvoicePeriod>`);
  }

  if (invoice.orderReference?.trim()) {
    out.push(`  <cac:OrderReference>`);
    out.push(`    <cbc:ID>${escapeXml(invoice.orderReference.trim())}</cbc:ID>`);
    out.push(`  </cac:OrderReference>`);
  }

  // BG-4: Seller (AccountingSupplierParty)
  const seller = invoice.seller;
  out.push(`  <cac:AccountingSupplierParty>`);
  out.push(`    <cac:Party>`);
  if (seller.endpointId?.trim()) {
    const scheme = escapeXml(seller.endpointScheme?.trim() || "EM");
    out.push(
      `      <cbc:EndpointID schemeID="${scheme}">${escapeXml(seller.endpointId.trim())}</cbc:EndpointID>`
    );
  }
  if (seller.tradingName?.trim()) {
    out.push(`      <cac:PartyName>`);
    out.push(`        <cbc:Name>${escapeXml(seller.tradingName.trim())}</cbc:Name>`);
    out.push(`      </cac:PartyName>`);
  }
  out.push(`      <cac:PostalAddress>`);
  if (seller.address.line1?.trim()) {
    out.push(`        <cbc:StreetName>${escapeXml(seller.address.line1.trim())}</cbc:StreetName>`);
  }
  if (seller.address.line2?.trim()) {
    out.push(
      `        <cbc:AdditionalStreetName>${escapeXml(seller.address.line2.trim())}</cbc:AdditionalStreetName>`
    );
  }
  if (seller.address.city?.trim()) {
    out.push(`        <cbc:CityName>${escapeXml(seller.address.city.trim())}</cbc:CityName>`);
  }
  if (seller.address.postalCode?.trim()) {
    out.push(`        <cbc:PostalZone>${escapeXml(seller.address.postalCode.trim())}</cbc:PostalZone>`);
  }
  if (seller.address.subdivision?.trim()) {
    out.push(
      `        <cbc:CountrySubentity>${escapeXml(seller.address.subdivision.trim())}</cbc:CountrySubentity>`
    );
  }
  out.push(`        <cac:Country>`);
  out.push(
    `          <cbc:IdentificationCode>${escapeXml(
      seller.address.countryCode.trim().toUpperCase()
    )}</cbc:IdentificationCode>`
  );
  out.push(`        </cac:Country>`);
  out.push(`      </cac:PostalAddress>`);

  if (seller.vatId?.trim()) {
    out.push(`      <cac:PartyTaxScheme>`);
    out.push(
      `        <cbc:CompanyID>${escapeXml(seller.vatId.replace(/\s+/g, "").toUpperCase())}</cbc:CompanyID>`
    );
    out.push(`        <cac:TaxScheme>`);
    out.push(`          <cbc:ID>VAT</cbc:ID>`);
    out.push(`        </cac:TaxScheme>`);
    out.push(`      </cac:PartyTaxScheme>`);
  }
  if (seller.taxRegistrationId?.trim()) {
    out.push(`      <cac:PartyTaxScheme>`);
    out.push(`        <cbc:CompanyID>${escapeXml(seller.taxRegistrationId.trim())}</cbc:CompanyID>`);
    out.push(`        <cac:TaxScheme>`);
    out.push(`          <cbc:ID>FC</cbc:ID>`);
    out.push(`        </cac:TaxScheme>`);
    out.push(`      </cac:PartyTaxScheme>`);
  }

  out.push(`      <cac:PartyLegalEntity>`);
  out.push(`        <cbc:RegistrationName>${escapeXml(seller.name.trim())}</cbc:RegistrationName>`);
  if (seller.legalRegistrationId?.trim()) {
    const schemeAttr = seller.legalRegistrationScheme?.trim()
      ? ` schemeID="${escapeXml(seller.legalRegistrationScheme.trim())}"`
      : "";
    out.push(
      `        <cbc:CompanyID${schemeAttr}>${escapeXml(seller.legalRegistrationId.trim())}</cbc:CompanyID>`
    );
  }
  out.push(`      </cac:PartyLegalEntity>`);

  if (
    seller.contact &&
    (seller.contact.name?.trim() || seller.contact.phone?.trim() || seller.contact.email?.trim())
  ) {
    out.push(`      <cac:Contact>`);
    if (seller.contact.name?.trim()) {
      out.push(`        <cbc:Name>${escapeXml(seller.contact.name.trim())}</cbc:Name>`);
    }
    if (seller.contact.phone?.trim()) {
      out.push(`        <cbc:Telephone>${escapeXml(seller.contact.phone.trim())}</cbc:Telephone>`);
    }
    if (seller.contact.email?.trim()) {
      out.push(
        `        <cbc:ElectronicMail>${escapeXml(seller.contact.email.trim())}</cbc:ElectronicMail>`
      );
    }
    out.push(`      </cac:Contact>`);
  }

  out.push(`    </cac:Party>`);
  out.push(`  </cac:AccountingSupplierParty>`);

  // BG-7: Buyer (AccountingCustomerParty)
  const buyer = invoice.buyer;
  out.push(`  <cac:AccountingCustomerParty>`);
  out.push(`    <cac:Party>`);
  const endpoint = buyerEndpoint(buyer);
  if (endpoint.id?.trim()) {
    const scheme = escapeXml(endpoint.scheme?.trim());
    out.push(
      `      <cbc:EndpointID schemeID="${scheme}">${escapeXml(endpoint.id.trim())}</cbc:EndpointID>`
    );
  }
  if (buyer.tradingName?.trim()) {
    out.push(`      <cac:PartyName>`);
    out.push(`        <cbc:Name>${escapeXml(buyer.tradingName.trim())}</cbc:Name>`);
    out.push(`      </cac:PartyName>`);
  }
  out.push(`      <cac:PostalAddress>`);
  if (buyer.address.line1?.trim()) {
    out.push(`        <cbc:StreetName>${escapeXml(buyer.address.line1.trim())}</cbc:StreetName>`);
  }
  if (buyer.address.line2?.trim()) {
    out.push(
      `        <cbc:AdditionalStreetName>${escapeXml(buyer.address.line2.trim())}</cbc:AdditionalStreetName>`
    );
  }
  if (buyer.address.city?.trim()) {
    out.push(`        <cbc:CityName>${escapeXml(buyer.address.city.trim())}</cbc:CityName>`);
  }
  if (buyer.address.postalCode?.trim()) {
    out.push(`        <cbc:PostalZone>${escapeXml(buyer.address.postalCode.trim())}</cbc:PostalZone>`);
  }
  if (buyer.address.subdivision?.trim()) {
    out.push(
      `        <cbc:CountrySubentity>${escapeXml(buyer.address.subdivision.trim())}</cbc:CountrySubentity>`
    );
  }
  out.push(`        <cac:Country>`);
  out.push(
    `          <cbc:IdentificationCode>${escapeXml(
      buyer.address.countryCode.trim().toUpperCase()
    )}</cbc:IdentificationCode>`
  );
  out.push(`        </cac:Country>`);
  out.push(`      </cac:PostalAddress>`);

  if (buyer.vatId?.trim()) {
    out.push(`      <cac:PartyTaxScheme>`);
    out.push(
      `        <cbc:CompanyID>${escapeXml(buyer.vatId.replace(/\s+/g, "").toUpperCase())}</cbc:CompanyID>`
    );
    out.push(`        <cac:TaxScheme>`);
    out.push(`          <cbc:ID>VAT</cbc:ID>`);
    out.push(`        </cac:TaxScheme>`);
    out.push(`      </cac:PartyTaxScheme>`);
  }

  out.push(`      <cac:PartyLegalEntity>`);
  out.push(`        <cbc:RegistrationName>${escapeXml(buyer.name.trim())}</cbc:RegistrationName>`);
  if (buyer.legalRegistrationId?.trim()) {
    const schemeAttr = buyer.legalRegistrationScheme?.trim()
      ? ` schemeID="${escapeXml(buyer.legalRegistrationScheme.trim())}"`
      : "";
    out.push(
      `        <cbc:CompanyID${schemeAttr}>${escapeXml(buyer.legalRegistrationId.trim())}</cbc:CompanyID>`
    );
  }
  out.push(`      </cac:PartyLegalEntity>`);

  if (
    buyer.contact &&
    (buyer.contact.name?.trim() || buyer.contact.phone?.trim() || buyer.contact.email?.trim())
  ) {
    out.push(`      <cac:Contact>`);
    if (buyer.contact.name?.trim()) {
      out.push(`        <cbc:Name>${escapeXml(buyer.contact.name.trim())}</cbc:Name>`);
    }
    if (buyer.contact.phone?.trim()) {
      out.push(`        <cbc:Telephone>${escapeXml(buyer.contact.phone.trim())}</cbc:Telephone>`);
    }
    if (buyer.contact.email?.trim()) {
      out.push(
        `        <cbc:ElectronicMail>${escapeXml(buyer.contact.email.trim())}</cbc:ElectronicMail>`
      );
    }
    out.push(`      </cac:Contact>`);
  }

  out.push(`    </cac:Party>`);
  out.push(`  </cac:AccountingCustomerParty>`);

  // BG-11: TaxRepresentativeParty
  const taxRep = invoice.sellerTaxRepresentative;
  if (taxRep && (taxRep.name?.trim() || taxRep.vatId?.trim() || taxRep.address)) {
    out.push(`  <cac:TaxRepresentativeParty>`);
    if (taxRep.name?.trim()) {
      out.push(`    <cac:PartyName>`);
      out.push(`      <cbc:Name>${escapeXml(taxRep.name.trim())}</cbc:Name>`);
      out.push(`    </cac:PartyName>`);
    }
    if (taxRep.address) {
      out.push(`    <cac:PostalAddress>`);
      if (taxRep.address.line1?.trim()) out.push(`      <cbc:StreetName>${escapeXml(taxRep.address.line1.trim())}</cbc:StreetName>`);
      if (taxRep.address.city?.trim()) out.push(`      <cbc:CityName>${escapeXml(taxRep.address.city.trim())}</cbc:CityName>`);
      if (taxRep.address.postalCode?.trim()) out.push(`      <cbc:PostalZone>${escapeXml(taxRep.address.postalCode.trim())}</cbc:PostalZone>`);
      if (taxRep.address.countryCode?.trim()) {
        out.push(`      <cac:Country><cbc:IdentificationCode>${escapeXml(taxRep.address.countryCode.trim().toUpperCase())}</cbc:IdentificationCode></cac:Country>`);
      }
      out.push(`    </cac:PostalAddress>`);
    }
    if (taxRep.vatId?.trim()) {
      out.push(`    <cac:PartyTaxScheme>`);
      out.push(`      <cbc:CompanyID>${escapeXml(taxRep.vatId.replace(/\s+/g, "").toUpperCase())}</cbc:CompanyID>`);
      out.push(`      <cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>`);
      out.push(`    </cac:PartyTaxScheme>`);
    }
    out.push(`  </cac:TaxRepresentativeParty>`);
  }

  const deliveryDate = invoice.delivery?.actualDeliveryDate ?? invoice.actualDeliveryDate;
  const deliverToCountry = invoice.delivery?.countryCode?.trim().toUpperCase();
  if (deliveryDate || deliverToCountry) {
    out.push(`  <cac:Delivery>`);
    if (deliveryDate) {
      out.push(`    <cbc:ActualDeliveryDate>${escapeXml(deliveryDate)}</cbc:ActualDeliveryDate>`);
    }
    if (deliverToCountry) {
      out.push(`    <cac:DeliveryLocation>`);
      out.push(`      <cac:Address>`);
      out.push(`        <cac:Country><cbc:IdentificationCode>${escapeXml(deliverToCountry)}</cbc:IdentificationCode></cac:Country>`);
      out.push(`      </cac:Address>`);
      out.push(`    </cac:DeliveryLocation>`);
    }
    out.push(`  </cac:Delivery>`);
  }

  // BG-16: PaymentMeans
  if (invoice.payment?.meansCode?.trim()) {
    out.push(`  <cac:PaymentMeans>`);
    out.push(
      `    <cbc:PaymentMeansCode>${escapeXml(invoice.payment.meansCode.trim())}</cbc:PaymentMeansCode>`
    );
    if (invoice.payment.remittanceInformation?.trim()) {
      out.push(
        `    <cbc:PaymentID>${escapeXml(invoice.payment.remittanceInformation.trim())}</cbc:PaymentID>`
      );
    }
    if (invoice.payment.iban?.trim()) {
      const cleanIban = invoice.payment.iban.replace(/[\s-]+/g, "").toUpperCase();
      out.push(`    <cac:PayeeFinancialAccount>`);
      out.push(`      <cbc:ID>${escapeXml(cleanIban)}</cbc:ID>`);
      if (invoice.payment.accountName?.trim()) {
        out.push(`      <cbc:Name>${escapeXml(invoice.payment.accountName.trim())}</cbc:Name>`);
      }
      if (invoice.payment.bic?.trim()) {
        out.push(`      <cac:FinancialInstitutionBranch>`);
        out.push(
          `        <cbc:ID>${escapeXml(invoice.payment.bic.trim().toUpperCase())}</cbc:ID>`
        );
        out.push(`      </cac:FinancialInstitutionBranch>`);
      }
      out.push(`    </cac:PayeeFinancialAccount>`);
    }
    out.push(`  </cac:PaymentMeans>`);
  }

  // BT-20: PaymentTerms (preserve trailing newline for XRechnung #SKONTO# DE-R-018)
  if (invoice.payment?.paymentTerms?.trim()) {
    const rawTerms = invoice.payment.paymentTerms;
    const serializedTerms = /#SKONTO#/i.test(rawTerms)
      ? rawTerms.replace(/\r\n/g, "\n").replace(/^\n+/, "").replace(/\n*$/, "\n")
      : rawTerms.trim();
    out.push(`  <cac:PaymentTerms>`);
    out.push(`    <cbc:Note>${escapeXml(serializedTerms)}</cbc:Note>`);
    out.push(`  </cac:PaymentTerms>`);
  }

  // BG-20 / BG-21: Document level AllowanceCharge
  for (const ac of invoice.allowancesCharges ?? []) {
    out.push(`  <cac:AllowanceCharge>`);
    out.push(`    <cbc:ChargeIndicator>${ac.isCharge ? "true" : "false"}</cbc:ChargeIndicator>`);
    if (ac.reason?.trim()) {
      out.push(
        `    <cbc:AllowanceChargeReason>${escapeXml(ac.reason.trim())}</cbc:AllowanceChargeReason>`
      );
    }
    out.push(`    <cbc:Amount currencyID="${ccy}">${fmt2(ac.amount)}</cbc:Amount>`);
    out.push(`    <cac:TaxCategory>`);
    out.push(`      <cbc:ID>${escapeXml(ac.taxCategory)}</cbc:ID>`);
    if (ac.taxCategory !== "O" && ac.taxPercent !== undefined) {
      out.push(`      <cbc:Percent>${fmtQty(ac.taxPercent)}</cbc:Percent>`);
    }
    out.push(`      <cac:TaxScheme>`);
    out.push(`        <cbc:ID>VAT</cbc:ID>`);
    out.push(`      </cac:TaxScheme>`);
    out.push(`    </cac:TaxCategory>`);
    out.push(`  </cac:AllowanceCharge>`);
  }

  // BG-23: TaxTotal + TaxSubtotal
  out.push(`  <cac:TaxTotal>`);
  out.push(
    `    <cbc:TaxAmount currencyID="${ccy}">${fmt2(invoice.totals.taxTotalAmount)}</cbc:TaxAmount>`
  );
  for (const tb of invoice.taxBreakdown) {
    out.push(`    <cac:TaxSubtotal>`);
    out.push(
      `      <cbc:TaxableAmount currencyID="${ccy}">${fmt2(tb.taxableAmount)}</cbc:TaxableAmount>`
    );
    out.push(`      <cbc:TaxAmount currencyID="${ccy}">${fmt2(tb.taxAmount)}</cbc:TaxAmount>`);
      out.push(`      <cac:TaxCategory>`);
      out.push(`        <cbc:ID>${escapeXml(tb.taxCategory)}</cbc:ID>`);
      if (tb.taxCategory !== "O" && tb.taxPercent !== undefined) {
        out.push(`        <cbc:Percent>${fmtQty(tb.taxPercent)}</cbc:Percent>`);
      }
    if (tb.exemptionReasonCode?.trim()) {
      out.push(
        `        <cbc:TaxExemptionReasonCode>${escapeXml(
          tb.exemptionReasonCode.trim()
        )}</cbc:TaxExemptionReasonCode>`
      );
    }
    if (tb.exemptionReason?.trim()) {
      out.push(
        `        <cbc:TaxExemptionReason>${escapeXml(
          tb.exemptionReason.trim()
        )}</cbc:TaxExemptionReason>`
      );
    }
    out.push(`        <cac:TaxScheme>`);
    out.push(`          <cbc:ID>VAT</cbc:ID>`);
    out.push(`        </cac:TaxScheme>`);
    out.push(`      </cac:TaxCategory>`);
    out.push(`    </cac:TaxSubtotal>`);
  }
  out.push(`  </cac:TaxTotal>`);

  // BG-22: LegalMonetaryTotal
  const t = invoice.totals;
  out.push(`  <cac:LegalMonetaryTotal>`);
  out.push(
    `    <cbc:LineExtensionAmount currencyID="${ccy}">${fmt2(
      t.sumOfLineNetAmounts
    )}</cbc:LineExtensionAmount>`
  );
  out.push(
    `    <cbc:TaxExclusiveAmount currencyID="${ccy}">${fmt2(
      t.taxExclusiveAmount
    )}</cbc:TaxExclusiveAmount>`
  );
  out.push(
    `    <cbc:TaxInclusiveAmount currencyID="${ccy}">${fmt2(
      t.taxInclusiveAmount
    )}</cbc:TaxInclusiveAmount>`
  );
  if (t.allowancesTotal !== undefined && t.allowancesTotal !== 0) {
    out.push(
      `    <cbc:AllowanceTotalAmount currencyID="${ccy}">${fmt2(
        t.allowancesTotal
      )}</cbc:AllowanceTotalAmount>`
    );
  }
  if (t.chargesTotal !== undefined && t.chargesTotal !== 0) {
    out.push(
      `    <cbc:ChargeTotalAmount currencyID="${ccy}">${fmt2(
        t.chargesTotal
      )}</cbc:ChargeTotalAmount>`
    );
  }
  if (t.prepaidAmount !== undefined && t.prepaidAmount !== 0) {
    out.push(
      `    <cbc:PrepaidAmount currencyID="${ccy}">${fmt2(t.prepaidAmount)}</cbc:PrepaidAmount>`
    );
  }
  if (t.roundingAmount !== undefined && t.roundingAmount !== 0) {
    out.push(
      `    <cbc:PayableRoundingAmount currencyID="${ccy}">${fmt2(
        t.roundingAmount
      )}</cbc:PayableRoundingAmount>`
    );
  }
  out.push(`    <cbc:PayableAmount currencyID="${ccy}">${fmt2(t.payableAmount)}</cbc:PayableAmount>`);
  out.push(`  </cac:LegalMonetaryTotal>`);

  // BG-25: InvoiceLine / CreditNoteLine
  for (const line of invoice.lines) {
    out.push(`  <${lineTag}>`);
    out.push(`    <cbc:ID>${escapeXml(line.id.trim())}</cbc:ID>`);
    out.push(
      `    <${qtyTag} unitCode="${escapeXml(line.unitCode.trim().toUpperCase())}">${fmtQty(
        line.quantity
      )}</${qtyTag}>`
    );
    out.push(
      `    <cbc:LineExtensionAmount currencyID="${ccy}">${fmt2(
        line.lineNetAmount
      )}</cbc:LineExtensionAmount>`
    );
    if (line.allowanceAmount && line.allowanceAmount > 0) {
      out.push(`    <cac:AllowanceCharge>`);
      out.push(`      <cbc:ChargeIndicator>false</cbc:ChargeIndicator>`);
      out.push(`      <cbc:AllowanceChargeReason>Line discount</cbc:AllowanceChargeReason>`);
      out.push(`      <cbc:Amount currencyID="${ccy}">${fmt2(line.allowanceAmount)}</cbc:Amount>`);
      out.push(`    </cac:AllowanceCharge>`);
    }
    if (line.chargeAmount && line.chargeAmount > 0) {
      out.push(`    <cac:AllowanceCharge>`);
      out.push(`      <cbc:ChargeIndicator>true</cbc:ChargeIndicator>`);
      out.push(`      <cbc:AllowanceChargeReason>Line surcharge</cbc:AllowanceChargeReason>`);
      out.push(`      <cbc:Amount currencyID="${ccy}">${fmt2(line.chargeAmount)}</cbc:Amount>`);
      out.push(`    </cac:AllowanceCharge>`);
    }
    out.push(`    <cac:Item>`);
    if (line.description?.trim()) {
      out.push(`      <cbc:Description>${escapeXml(line.description.trim())}</cbc:Description>`);
    }
    out.push(`      <cbc:Name>${escapeXml(line.name.trim())}</cbc:Name>`);
    if (line.sellerItemId?.trim()) {
      out.push(`      <cac:SellersItemIdentification>`);
      out.push(`        <cbc:ID>${escapeXml(line.sellerItemId.trim())}</cbc:ID>`);
      out.push(`      </cac:SellersItemIdentification>`);
    }
    out.push(`      <cac:ClassifiedTaxCategory>`);
    out.push(`        <cbc:ID>${escapeXml(line.taxCategory)}</cbc:ID>`);
    if (line.taxCategory !== "O" && line.taxPercent !== undefined) {
      out.push(`        <cbc:Percent>${fmtQty(line.taxPercent)}</cbc:Percent>`);
    }
    out.push(`        <cac:TaxScheme>`);
    out.push(`          <cbc:ID>VAT</cbc:ID>`);
    out.push(`        </cac:TaxScheme>`);
    out.push(`      </cac:ClassifiedTaxCategory>`);
    out.push(`    </cac:Item>`);
    out.push(`    <cac:Price>`);
    out.push(
      `      <cbc:PriceAmount currencyID="${ccy}">${fmtQty(line.unitPrice)}</cbc:PriceAmount>`
    );
    if (line.priceBaseQuantity !== undefined && line.priceBaseQuantity !== 1) {
      const baseUnitAttr = line.priceBaseUnitCode?.trim()
        ? ` unitCode="${escapeXml(line.priceBaseUnitCode.trim().toUpperCase())}"`
        : "";
      out.push(`      <cbc:BaseQuantity${baseUnitAttr}>${fmtQty(line.priceBaseQuantity)}</cbc:BaseQuantity>`);
    }
    out.push(`    </cac:Price>`);
    out.push(`  </${lineTag}>`);
  }

  out.push(`</${rootTag}>`);
  return out.join("\n");
}
