/**
 * Built-in B2B Workbench Sample Payloads:
 * 1. Messy Stripe Invoice JSON (minor-unit cents, human unit strings, French B2B SaaS)
 * 2. Shopify B2B Order JSON (full country names, human units, freight surcharge, German->Dutch B2B)
 * 3. Broken XRechnung 3.0 UBL XML (classic 1-cent VAT rounding error + bad IBAN checksum + missing seller phone)
 */

export const SAMPLE_STRIPE_INVOICE_JSON = {
  id: "in_1Q9xYzL2eZvKYlo2C7fP4kLm",
  object: "invoice",
  number: "FA-2026-0842",
  created: 1791936000,
  due_date: 1794528000,
  currency: "eur",
  account_name: "Atelier Cloud Lumiere SAS",
  account_country: "France",
  account_tax_ids: [{ type: "eu_vat", value: "FR40303265045" }],
  account_email: "facturation@lumiere-cloud.fr",
  account_address: {
    line1: "48 Rue du Faubourg Saint-Honore",
    city: "Paris",
    postal_code: "75008",
    country: "France",
  },
  customer_name: "Manufacture Lyon Nord SARL",
  customer_email: "comptabilite@lyon-nord.fr",
  customer_tax_ids: [{ type: "eu_vat", value: "FR19732829320" }],
  customer_address: {
    line1: "14 Quai Perrache",
    city: "Lyon",
    postal_code: "69002",
    country: "France",
  },
  default_tax_rates: [{ percentage: 20, display_name: "TVA France" }],
  metadata: {
    seller_siret: "30326504500028",
    buyer_reference: "CHORUS-SRV-2026-FIN",
    iban: "FR7630006000011234567890189",
    bic: "AGRIFRPPXXX",
  },
  lines: {
    object: "list",
    data: [
      {
        id: "il_1",
        description: "Enterprise Peppol & Factur-X Gateway Subscription",
        quantity: 3,
        unit_amount: 49000,
        unit: "months",
      },
      {
        id: "il_2",
        description: "Dedicated Solutions Architect Integration Workshop (hours)",
        quantity: 12.5,
        unit_amount: 14500,
        unit: "hours",
      },
    ],
  },
  total_discount_amounts: [{ amount: 15000 }],
};

export const SAMPLE_SHOPIFY_B2B_ORDER_JSON = {
  id: 894120557712,
  name: "#B2B-2026-419",
  order_number: 2026419,
  created_at: "2026-10-18T09:15:00+02:00",
  currency: "EUR",
  taxes_included: false,
  po_number: "PO-NL-88410",
  email: "ap@rotterdam-robotics.nl",
  shop: {
    legal_name: "RheinWerk Industrietechnik GmbH",
    vat_id: "DE298410557",
    address1: "Konigsallee 92",
    city: "Dusseldorf",
    zip: "40212",
    country: "Germany",
    email: "rechnungen@rheinwerk-industrie.de",
    phone: "+49 211 9842100",
    iban: "DE89370400440532013000",
  },
  billing_address: {
    company: "Rotterdam Port Robotics B.V.",
    address1: "Wilhelminakade 179",
    city: "Rotterdam",
    zip: "3072 AP",
    country: "Netherlands",
    vat_id: "NL854102938B01",
  },
  payment_terms: {
    payment_terms_name: "SEPA Net 30 Days",
    payment_schedules: [{ due_at: "2026-11-17T00:00:00Z" }],
  },
  tax_lines: [{ title: "DE MwSt 19%", rate: 0.19 }],
  line_items: [
    {
      sku: "RW-SERVO-900",
      title: "6-Axis DIN Industrial Servo Controller",
      quantity: 4,
      unit: "pieces",
      price: "685.50",
      total_discount: "42.00",
    },
    {
      sku: "RW-CALIB-KIT",
      title: "On-site Torque Calibration Bundle",
      quantity: 2,
      unit: "sets",
      price: "319.95",
      total_discount: "0.00",
    },
  ],
  shipping_lines: [
    {
      title: "Insured Pallet Freight (DE -> NL)",
      price: "95.00",
    },
  ],
};

export const SAMPLE_BROKEN_XRECHNUNG_XML = `<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"
         xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"
         xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
  <cbc:CustomizationID>urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0</cbc:CustomizationID>
  <cbc:ProfileID>urn:fdc:peppol.eu:2017:poacc:billing:01:1.0</cbc:ProfileID>
  <cbc:ID>XR-2026-BROKEN-07</cbc:ID>
  <cbc:IssueDate>2026-10-20</cbc:IssueDate>
  <cbc:DueDate>2026-11-19</cbc:DueDate>
  <cbc:InvoiceTypeCode>380</cbc:InvoiceTypeCode>
  <cbc:DocumentCurrencyCode>EUR</cbc:DocumentCurrencyCode>
  <cbc:BuyerReference>04011000-1234512345-06</cbc:BuyerReference>
  <cac:AccountingSupplierParty>
    <cac:Party>
      <cac:PostalAddress>
        <cbc:StreetName>Friedrichstrasse 118</cbc:StreetName>
        <cbc:CityName>Berlin</cbc:CityName>
        <cbc:PostalZone>10117</cbc:PostalZone>
        <cac:Country><cbc:IdentificationCode>DE</cbc:IdentificationCode></cac:Country>
      </cac:PostalAddress>
      <cac:PartyTaxScheme>
        <cbc:CompanyID>DE136695976</cbc:CompanyID>
        <cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>
      </cac:PartyTaxScheme>
      <cac:PartyLegalEntity>
        <cbc:RegistrationName>Spreebogen Digital Solutions GmbH</cbc:RegistrationName>
      </cac:PartyLegalEntity>
      <cac:Contact>
        <cbc:Name>Buchhaltung Berlin</cbc:Name>
        <cbc:ElectronicMail>rechnung@spreebogen-digital.de</cbc:ElectronicMail>
      </cac:Contact>
    </cac:Party>
  </cac:AccountingSupplierParty>
  <cac:AccountingCustomerParty>
    <cac:Party>
      <cac:PostalAddress>
        <cbc:StreetName>Rathausmarkt 1</cbc:StreetName>
        <cbc:CityName>Hamburg</cbc:CityName>
        <cbc:PostalZone>20095</cbc:PostalZone>
        <cac:Country><cbc:IdentificationCode>DE</cbc:IdentificationCode></cac:Country>
      </cac:PostalAddress>
      <cac:PartyLegalEntity>
        <cbc:RegistrationName>Freie und Hansestadt Hamburg — Finanzbehorde</cbc:RegistrationName>
      </cac:PartyLegalEntity>
    </cac:Party>
  </cac:AccountingCustomerParty>
  <cac:PaymentMeans>
    <cbc:PaymentMeansCode>58</cbc:PaymentMeansCode>
    <cac:PayeeFinancialAccount>
      <!-- Intentional Mod-97 typo: check digits 99 instead of 89 -->
      <cbc:ID>DE99370400440532013000</cbc:ID>
    </cac:PayeeFinancialAccount>
  </cac:PaymentMeans>
  <cac:TaxTotal>
    <!-- Intentional 0.04 EUR ERP VAT calculation drift -->
    <cbc:TaxAmount currencyID="EUR">190.04</cbc:TaxAmount>
    <cac:TaxSubtotal>
      <cbc:TaxableAmount currencyID="EUR">1000.00</cbc:TaxableAmount>
      <cbc:TaxAmount currencyID="EUR">190.04</cbc:TaxAmount>
      <cac:TaxCategory>
        <cbc:ID>S</cbc:ID>
        <cbc:Percent>19</cbc:Percent>
        <cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>
      </cac:TaxCategory>
    </cac:TaxSubtotal>
  </cac:TaxTotal>
  <cac:LegalMonetaryTotal>
    <cbc:LineExtensionAmount currencyID="EUR">1000.00</cbc:LineExtensionAmount>
    <cbc:TaxExclusiveAmount currencyID="EUR">1000.00</cbc:TaxExclusiveAmount>
    <cbc:TaxInclusiveAmount currencyID="EUR">1190.09</cbc:TaxInclusiveAmount>
    <cbc:PayableAmount currencyID="EUR">1190.09</cbc:PayableAmount>
  </cac:LegalMonetaryTotal>
  <cac:InvoiceLine>
    <cbc:ID>1</cbc:ID>
    <cbc:InvoicedQuantity unitCode="HUR">8</cbc:InvoicedQuantity>
    <cbc:LineExtensionAmount currencyID="EUR">1000.00</cbc:LineExtensionAmount>
    <cac:Item>
      <cbc:Name>Cloud Security Audit &amp; BSI Grundschutz Assessment</cbc:Name>
      <cac:ClassifiedTaxCategory>
        <cbc:ID>S</cbc:ID>
        <cbc:Percent>19</cbc:Percent>
        <cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>
      </cac:ClassifiedTaxCategory>
    </cac:Item>
    <cac:Price>
      <cbc:PriceAmount currencyID="EUR">125.00</cbc:PriceAmount>
    </cac:Price>
  </cac:InvoiceLine>
</Invoice>`;

export const GENERIC_JSON_EXAMPLE = {
  invoice_id: "0007", issue_date: "2026-12-01", currency: "USD",
  seller_name: "Demo", buyer_name: "Client",
  lines: [{ name: "Hosting", quantity: 1, unit_price: 50, tax_rate: 19 }],
};
