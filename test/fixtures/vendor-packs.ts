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
