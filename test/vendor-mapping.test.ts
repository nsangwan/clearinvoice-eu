import { describe, expect, it } from "vitest";
import { mapMessyInputToEn16931 } from "../src/ai";

async function mapVendor(raw: unknown, kind: string) {
  const result = await mapMessyInputToEn16931(raw, { profile: "XRECHNUNG", allowAi: false });
  expect(result.sourceKind).toBe(kind);
  expect(result.humanInputGaps.map((gap) => gap.btCode)).toEqual(expect.arrayContaining(["BG-6", "BT-10"]));
  return result.invoice;
}

describe("Deterministic vendor adapters", () => {
  it("maps Harvest invoice tax only to taxed items and keeps a PO separate from BT-10", async () => {
    const invoice = await mapVendor(
      {
        client: { name: "Acme" },
        tax: 19,
        purchase_order: "PO42",
        issue_date: "2026-12-01",
        line_items: [
          { description: "Work", kind: "Service", quantity: 2, unit_price: 100, taxed: true },
          { description: "Other", quantity: 1, unit_price: 5, taxed: false },
        ],
      },
      "harvest-json",
    );
    expect(invoice.orderReference).toBe("PO42");
    expect(invoice.buyerReference).toBeUndefined();
    expect(invoice.buyer.name).toBe("Acme");
    expect(invoice.lines[0].unitCode).toBe("HUR");
    expect(invoice.totals.taxInclusiveAmount).toBe(243);
  });

  it("converts Clockify cents and reads the client and issue date", async () => {
    const invoice = await mapVendor(
      {
        issuedDate: "2026-12-02T10:00:00Z",
        clientName: "Acme",
        tax: 19,
        items: [{ description: "Design", quantity: 2, unitPrice: 8500, applyTaxes: "TAX1" }],
      },
      "clockify-json",
    );
    expect(invoice.issueDate).toBe("2026-12-02");
    expect(invoice.buyer.name).toBe("Acme");
    expect(invoice.lines[0].unitPrice).toBe(85);
    expect(invoice.totals.taxInclusiveAmount).toBe(202.3);
  });

  it("maps Lightspeed billing, discounts, shipment and fractional tax rates", async () => {
    const invoice = await mapVendor(
      {
        order: {
          number: "42",
          companyName: "Acme",
          addressBillingStreet: "Ring",
          addressBillingNumber: "5",
          addressBillingCountry: { code: "de" },
          shipmentPriceExcl: 10,
          shipmentTaxRate: 0.19,
        },
        orderProducts: [
          {
            productTitle: "Chair",
            articleCode: "A1",
            quantityOrdered: 2,
            basePriceExcl: 50,
            discountExcl: 10,
            taxRate: 0.19,
          },
        ],
      },
      "lightspeed-json",
    );
    expect(invoice.buyer).toMatchObject({ name: "Acme", address: { line1: "Ring 5", countryCode: "DE" } });
    expect(invoice.lines[0]).toMatchObject({ sellerItemId: "A1", lineNetAmount: 90, taxPercent: 19 });
    expect(invoice.totals.taxInclusiveAmount).toBe(119);
  });

  it("reads Polar line amounts, VAT tuple and prepayment", async () => {
    const invoice = await mapVendor(
      {
        invoice_number: "P1",
        created_at: "2026-12-04",
        customer: { tax_id: ["DE123456789", "eu_vat"] },
        items: [{ label: "Pro", amount: 240000, tax_amount: 45600 }],
        total_amount: 285600,
        due_amount: 0,
      },
      "polar-json",
    );
    expect(invoice.lines[0]).toMatchObject({ name: "Pro", unitPrice: 2400, taxPercent: 19 });
    expect(invoice.buyer.vatId).toBe("DE123456789");
    expect(invoice.totals).toMatchObject({ prepaidAmount: 2856, payableAmount: 0 });
  });

  it("splits Lodgify gross amounts by VAT rate without inferring the billing party", async () => {
    const invoice = await mapVendor(
      {
        id: 123,
        departure: "2026-11-27",
        amount_due: 739.6,
        guest: { name: "Guest" },
        quote: {
          lines: [
            { type: "RoomRate", description: "Room", quantity: 4, amount: 620.6, vat_rate: 7 },
            { description: "Breakfast", quantity: 8, amount: 119, vat_rate: 19 },
          ],
        },
      },
      "lodgify-json",
    );
    expect(invoice.lines[0]).toMatchObject({ unitCode: "DAY", unitPrice: 145 });
    expect(invoice.totals.taxInclusiveAmount).toBe(739.6);
    expect(invoice.buyer.name).toBe("");
    expect(invoice.invoiceNumber).toBe("");
  });

  it("keeps a wrapped Lodgify booking ID separate from the supplied invoice number", async () => {
    const invoice = await mapVendor({
      payload: { id: 123, invoiceNo: "INV-9", departure: "2026-11-27", quote: { lines: [] } },
    }, "lodgify-json");
    expect(invoice).toMatchObject({ invoiceNumber: "INV-9", orderReference: "LODGIFY-123" });
  });

  it("reads PrestaShop CDATA, a singleton row and shipping without guessing currency IDs", async () => {
    const invoice = await mapVendor(
      `<prestashop><order>
      <invoice_number><![CDATA[904]]></invoice_number><invoice_date>2026-12-05 14:20:31</invoice_date>
      <id_currency>1</id_currency><total_shipping_tax_excl>10</total_shipping_tax_excl><carrier_tax_rate>19</carrier_tax_rate>
      <associations><order_rows><order_row><product_name><![CDATA[Tea & coffee]]></product_name>
      <product_quantity>2</product_quantity><unit_price_tax_incl>10.70</unit_price_tax_incl>
      <unit_price_tax_excl>10</unit_price_tax_excl></order_row></order_rows></associations>
      </order></prestashop>`,
      "prestashop-xml",
    );
    expect(invoice.lines[0]).toMatchObject({ name: "Tea & coffee", taxPercent: 7 });
    expect(invoice.issueDate).toBe("2026-12-05");
    expect(invoice.currencyCode).toBe("");
    expect(invoice.totals.taxInclusiveAmount).toBe(33.3);
  });
});

describe("Missing source data", () => {
  it.each([
    { raw: { amount_due: 5, lines: [{ unitPrice: 5 }] }, kind: "erp-json" },
    { raw: { id: "in_1", lines: { data: [{ amount: 500 }] } }, kind: "stripe-json" },
    { raw: { order_number: 2, line_items: [{ price: 5 }] }, kind: "shopify-json" },
    { raw: "invoice_number,item_name,unit_price\n1,Tea,5", kind: "csv" },
    { raw: "Invoice ABC\nSubtotal: 5", kind: "plain-text" },
  ])("preserves missing BTs through self-repair for $kind", async ({ raw, kind }) => {
    const result = await mapMessyInputToEn16931(raw);
    expect(result.sourceKind).toBe(kind);
    expect(result.invoice.issueDate).toBe("");
    expect(result.invoice.seller.address.countryCode).toBe("");
    expect(result.invoice.lines[0].taxPercent).toBeUndefined();
    expect(result.humanInputGaps.map((gap) => gap.btCode)).toEqual(
      expect.arrayContaining(["BT-2", "BT-40", "BT-152"]),
    );
  });

  it("returns a structured gap for unsupported XML", async () => {
    const result = await mapMessyInputToEn16931("<unknown/>");
    expect(result.validation.valid).toBe(false);
    expect(result.humanInputGaps).toContainEqual(expect.objectContaining({ ruleId: "UNSUPPORTED-XML" }));
  });
});

it("retains Clockify cents when issue date is missing", async () => {
  const mapped = await mapMessyInputToEn16931({
    clientName: "Acme",
    tax: 19,
    items: [{ description: "Hours", unitPrice: 1250, applyTaxes: "TAX1" }],
  });
  expect(mapped.invoice.lines[0].unitPrice).toBe(12.5);
  expect(mapped.humanInputGaps.map((g) => g.btCode)).toContain("BT-2");
});

it("reports missing rates on document charges separately from known line VAT", async () => {
  const mapped = await mapMessyInputToEn16931({
    order: { shipmentPriceExcl: 5 },
    orderProducts: [{ productTitle: "Chair", basePriceExcl: 100, taxRate: 0.19 }],
  });
  expect(mapped.invoice.allowancesCharges?.[0].taxPercent).toBeUndefined();
  expect(mapped.humanInputGaps.map((g) => g.btCode)).toContain("BT-103");
});
