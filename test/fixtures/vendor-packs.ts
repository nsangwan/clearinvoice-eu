import { buildValidLeitwegId } from "../../src/engine/codes";

// Fictitious companies, addresses, identifiers and transactions for the public demos.
const tito = {
  _type: "registration", id: 4201, test_mode: true, reference: "M7EX",
  event: { title: "Musterkonferenz 2026" }, completed_date: "2026-12-04",
  company_name: "Musterwerk GmbH", email: "tickets@example.org",
  currency: "EUR", paid: true, total: "297.50", total_less_tax: "250.00",
  receipt: { number: "0004201", tax: 47.5, paid: true, payment_provider: "Stripe" },
  line_items: [
    { release_title: "Konferenzpass", price: "119.00", quantity: 2, currency: "EUR" },
    { release_title: "Workshop", price: "59.50", quantity: 1, currency: "EUR" },
  ],
};

const odoo = {
  id: 42, move_type: "out_invoice", state: "posted", name: "INV/2026/0042",
  invoice_date: "2026-12-05", invoice_date_due: "2027-01-04",
  partner_id: [17, "Bureau Exemple SARL"], currency_id: [1, "EUR"],
  invoice_line_ids: [101, 102], amount_untaxed: 800, amount_tax: 160, amount_total: 960,
};
const moveLines = [
  { id: 101, name: "Atelier de conception", quantity: 2, price_unit: 300, tax_ids: [4] },
  { id: 102, name: "Documentation technique", quantity: 1, price_unit: 200, tax_ids: [4] },
];
const taxes = [{ id: 4, amount_type: "percent", amount: 20 }];

const shopify = {
  id: 800001, order_number: 1042, name: "#1042", created_at: "2026-12-06T09:00:00+01:00",
  currency: "EUR", taxes_included: false, financial_status: "pending", email: "orders@example.org",
  company: { id: 88, location_id: 89 },
  billing_address: { company: "Beispiel Handel GmbH", address1: "Musterweg 2",
    city: "Musterstadt", zip: "00002", country_code: "DE" },
  line_items: [{
    title: "Messestand Modul", quantity: 2, price: "150.00", total_discount: "30.00",
    discount_allocations: [{ amount: "30.00", discount_application_index: 0 }],
    tax_lines: [{ title: "MwSt", rate: 0.19, price: "51.30" }],
  }],
  discount_applications: [{ type: "manual", title: "B2B", value: "10.0", value_type: "percentage",
    allocation_method: "across", target_selection: "explicit", target_type: "line_item" }],
  shipping_lines: [{ title: "Versand", price: "10.00", tax_lines: [{ title: "MwSt", rate: 0.19, price: "1.90" }] }],
  tax_lines: [{ title: "MwSt", rate: 0.19, price: "53.20" }],
  subtotal_price: "270.00", total_tax: "53.20", total_price: "333.20",
};

const exact = {
  InvoiceNumber: 20260421, InvoiceDate: "2026-12-08", DueDate: "2027-01-07",
  YourRef: "PO-BE-842", InvoiceToName: "Voorbeeld Kantoor BV", Currency: "EUR",
  AmountFC: 363, VATAmountFC: 63,
  SalesInvoiceLines: [
    { LineNumber: 1, Description: "Bureaulamp", Quantity: 4, NetPrice: 50, VATPercentage: 0.21,
      DeliveryDate: "2026-12-03", Notes: "DN-842-A" },
    { LineNumber: 2, Description: "Bureaulamp", Quantity: 2, NetPrice: 50, VATPercentage: 0.21,
      DeliveryDate: "2026-12-07", Notes: "DN-842-B" },
  ],
};

const woo = {
  id: 8204, number: "8204", status: "on-hold", date_created: "2026-12-09T11:00:00",
  currency: "EUR", prices_include_tax: false,
  billing: { company: "Muster Verlag GmbH", address_1: "Beispielweg 5", city: "Musterstadt",
    postcode: "00005", country: "DE", email: "orders@example.org" },
  line_items: [
    { id: 51, name: "Leselampe", quantity: 2, subtotal: "100.00", total: "90.00",
      total_tax: "17.10", taxes: [{ id: 1, subtotal: "19.00", total: "17.10" }] },
    { id: 52, name: "Fachbuch", quantity: 2, subtotal: "40.00", total: "36.00",
      total_tax: "2.52", taxes: [{ id: 2, subtotal: "2.80", total: "2.52" }] },
  ],
  tax_lines: [{ rate_id: 1, rate_percent: 19, tax_total: "17.10" },
    { rate_id: 2, rate_percent: 7, tax_total: "2.52" }],
  coupon_lines: [{ code: "trade10", discount: "14.00", discount_tax: "2.18" }],
  discount_total: "14.00", total_tax: "19.62", total: "145.62",
};

const freshbooks = {
  invoiceid: 4206, invoice_number: "FB-DEMO-4206", po_number: "PO-2026-82",
  create_date: "2026-12-14", due_date: "2027-01-13", currency_code: "EUR",
  organization: "Fiktiv Medien GmbH", street: "Beispielweg 6", city: "Musterstadt",
  code: "00006", country: "Germany", vat_number: "DE000000006",
  amount: { amount: "842.40", code: "EUR" },
  lines: [
    { lineid: 1, name: "Designberatung", description: "Markenstrategie und Konzept pro Stunde", qty: 5,
      unit_cost: { amount: "120.00", code: "EUR" }, amount: { amount: "600.00", code: "EUR" },
      taxName1: "USt", taxAmount1: 19 },
    { lineid: 2, name: "Fachpublikation Typografie", description: "E-Book, Einzellizenz", qty: 1,
      unit_cost: { amount: "120.00", code: "EUR" }, amount: { amount: "120.00", code: "EUR" },
      taxName1: "USt", taxAmount1: 7 },
  ],
};

// Supplemental billing records supply fields outside the vendor export.
function supplement(name: string, vatId: string, routing: string) {
  const french = vatId.startsWith("FR");
  return {
    seller: {
      name, vatId, email: "billing@example.com", phone: french ? "+33 100000000" : "+49 30 000000",
      address: french
        ? { line1: "1 rue Fictive", city: "Ville Exemple", postalCode: "00001", countryCode: "FR" }
        : { line1: "Musterweg 1", city: "Musterstadt", postalCode: "00001", countryCode: "DE" },
    },
    buyerReference: buildValidLeitwegId("991", routing),
    iban: "DE89370400440532013000",
  };
}

const rate = tito.receipt.tax / Number(tito.total_less_tax);
export const packs = {
  "exact-online": {
    raw: exact, gross: exact.AmountFC, net: exact.AmountFC - exact.VATAmountFC,
    input: {
      seller: { name: "Demo Licht BV", vatId: "BE0000000196", email: "billing@example.com",
        phone: "+32 2 000 0000", address: { line1: "Demostraat 1", city: "Brussel", postalCode: "1000", countryCode: "BE" } },
      buyer: { name: exact.InvoiceToName, vatId: "BE0000000295", email: "accounts@example.org",
        address: { line1: "Voorbeeldstraat 2", city: "Gent", postalCode: "9000", countryCode: "BE" } },
      buyerReference: buildValidLeitwegId("991", "4204"), iban: "BE68539007547034",
      invoiceNumber: String(exact.InvoiceNumber), orderReference: exact.YourRef,
      actualDeliveryDate: exact.SalesInvoiceLines.map(line => line.DeliveryDate).sort().at(-1),
      issueDate: exact.InvoiceDate, dueDate: exact.DueDate, currencyCode: exact.Currency,
      lines: exact.SalesInvoiceLines.map(line => ({
        id: line.LineNumber, name: line.Description + " - " + line.Notes,
        description: "Deellevering " + line.DeliveryDate, quantity: line.Quantity,
        unitPrice: line.NetPrice, taxPercent: line.VATPercentage * 100,
      })),
    },
  },
  freshbooks: {
    raw: { response: { result: { invoice: freshbooks } } },
    gross: Number(freshbooks.amount.amount),
    net: freshbooks.lines.reduce((sum, line) => sum + Number(line.amount.amount), 0),
    input: {
      ...supplement("Fiktiv Kreativstudio GmbH", "DE000000005", "4206"),
      invoiceNumber: freshbooks.invoice_number, orderReference: freshbooks.po_number,
      actualDeliveryDate: "2026-12-11", issueDate: freshbooks.create_date,
      dueDate: freshbooks.due_date, currencyCode: freshbooks.currency_code,
      buyer: { name: freshbooks.organization, vatId: freshbooks.vat_number, email: "accounts@example.org",
        address: { line1: freshbooks.street, city: freshbooks.city, postalCode: freshbooks.code, countryCode: "DE" } },
      lines: freshbooks.lines.map(line => ({
        id: line.lineid, name: line.name, description: line.description, quantity: line.qty,
        unitCode: line.lineid === 1 ? "HUR" : "C62", unitPrice: Number(line.unit_cost.amount),
        taxPercent: line.taxAmount1,
      })),
    },
  },
  woocommerce: {
    raw: woo, gross: Number(woo.total), net: Number(woo.total) - Number(woo.total_tax),
    input: {
      ...supplement("Demo Buchhandel GmbH", "DE000000003", "4205"),
      invoiceNumber: "DEMO-" + woo.number, orderReference: woo.number,
      actualDeliveryDate: "2026-12-10", issueDate: "2026-12-10", dueDate: "2027-01-08", currencyCode: woo.currency,
      buyer: { name: woo.billing.company, vatId: "DE000000004", email: woo.billing.email,
        address: { line1: woo.billing.address_1, city: woo.billing.city,
          postalCode: woo.billing.postcode, countryCode: woo.billing.country } },
      lines: woo.line_items.map(item => ({
        id: item.id, name: item.name, description: "Coupon " + woo.coupon_lines[0].code,
        quantity: item.quantity, unitPrice: Number(item.subtotal) / item.quantity,
        allowanceAmount: Number(item.subtotal) - Number(item.total),
        taxPercent: woo.tax_lines.find(rate => rate.rate_id === item.taxes[0].id)!.rate_percent,
      })),
    },
  },
  tito: {
    raw: tito, gross: Number(tito.total), net: Number(tito.total_less_tax),
    input: {
      ...supplement("Muster Event GmbH", "DE000000001", "4201"),
      invoiceNumber: "DEMO-" + tito.receipt.number, orderReference: tito.reference,
      issueDate: tito.completed_date, currencyCode: tito.currency,
      buyer: { name: tito.company_name, email: tito.email,
        address: { line1: "Beispielweg 3", city: "Musterstadt", postalCode: "00003", countryCode: "DE" } },
      prepaidAmount: tito.paid ? Number(tito.total) : 0, paymentTerms: "Paid in full",
      lines: tito.line_items.map(item => ({
        name: tito.event.title + " - " + item.release_title, quantity: item.quantity,
        unitPrice: Number(item.price) / (1 + rate), taxPercent: rate * 100,
      })),
    },
  },
  odoo: {
    raw: odoo, gross: odoo.amount_total, net: odoo.amount_untaxed,
    input: {
      ...supplement("Atelier Exemple SAS", "FR00000000000", "4202"),
      invoiceNumber: odoo.name, issueDate: odoo.invoice_date, dueDate: odoo.invoice_date_due,
      currencyCode: odoo.currency_id[1],
      buyer: { name: odoo.partner_id[1], email: "compta@example.org",
        address: { line1: "2 rue Fictive", city: "Ville Exemple", postalCode: "00002", countryCode: "FR" } },
      lines: odoo.invoice_line_ids.map(id => {
        const line = moveLines.find(row => row.id === id)!;
        return { name: line.name, quantity: line.quantity, unitPrice: line.price_unit,
          taxPercent: taxes.find(tax => tax.id === line.tax_ids[0])!.amount };
      }),
    },
  },
  shopify: {
    raw: shopify, gross: Number(shopify.total_price), net: Number(shopify.total_price) - Number(shopify.total_tax),
    input: {
      ...shopify, shop: {
        legal_name: "Muster Messebau GmbH", vat_id: "DE000000002",
        email: "shop@example.com", phone: "+49 30 000000", address1: "Musterweg 4",
        city: "Musterstadt", zip: "00004", country_code: "DE",
        iban: "DE89370400440532013000",
      },
      po_number: buildValidLeitwegId("991", "4203"),
    },
  },
};
