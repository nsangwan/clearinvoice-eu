import { XMLParser } from "fast-xml-parser";
import { round2 } from "../engine/model";

type Json = Record<string, any>;
export type VendorKind =
  "harvest-json" | "clockify-json" | "lightspeed-json" | "polar-json" | "lodgify-json" | "prestashop-xml";
interface VendorInput {
  kind: VendorKind;
  fields: Json;
}

export function numeric(value: unknown): number | undefined {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function fractionRate(value: unknown) {
  const rate = numeric(value);
  return rate === undefined ? undefined : round2(rate * 100);
}

function charge(amount: number, reason: string, taxPercent?: number) {
  return {
    isCharge: true,
    amount: Number(amount),
    reason,
    taxPercent,
    taxCategory: taxPercent === 0 ? "Z" : "S",
  };
}

// Normalize vendor units and names here. The ERP mapper handles parties and totals once.
export function vendorInput(o: Json): VendorInput | undefined {
  if (
    Array.isArray(o.line_items) &&
    ((o.client && ("issue_date" in o || "tax" in o)) ||
      o.line_items.some((it: Json) => it?.taxed != null && it?.unit_price != null))
  ) {
    return {
      kind: "harvest-json",
      fields: {
        orderReference: o.purchase_order,
        paymentTerms: o.payment_term,
        lines: o.line_items.map((item: Json) => ({
          name: item.description,
          quantity: item.quantity,
          unitPrice: item.unit_price,
          unitCode: item.kind === "Service" ? "HUR" : "C62",
          taxPercent: item.taxed === false ? 0 : numeric(o.tax),
        })),
      },
    };
  }

  if (
    Array.isArray(o.items) &&
    ("issuedDate" in o || "clientName" in o) &&
    (("issuedDate" in o && "clientName" in o) ||
      o.items.some((it: Json) => it?.applyTaxes != null || it?.itemType))
  ) {
    return {
      kind: "clockify-json",
      fields: {
        issueDate: o.issuedDate,
        buyerName: o.clientName,
        paymentTerms: o.note,
        lines: o.items.map((item: Json) => ({
          id: item.order,
          name: item.description,
          quantity: item.quantity,
          unitCode: item.itemType === "Service" ? "HUR" : "C62",
          unitPrice: item.unitPrice != null ? item.unitPrice / 100 : item.amount / (100 * item.quantity),
          taxPercent:
            item.applyTaxes != null && !String(item.applyTaxes).includes("TAX1") ? 0 : numeric(o.tax),
        })),
      },
    };
  }

  if (Array.isArray(o.orderProducts)) {
    const order = o.order ?? o;
    const country = order.addressBillingCountry;
    return {
      kind: "lightspeed-json",
      fields: {
        // A flat Lightspeed order uses companyName for the billing customer.
        ...(order === o ? { companyName: undefined } : {}),
        invoiceNumber: order.number,
        issueDate: order.createdAt,
        currency: order.currency?.code ?? order.currency ?? o.currency ?? "",
        buyer: {
          name: order.companyName || [order.firstname, order.lastname].filter(Boolean).join(" "),
          vatId: order.companyVatNumber,
          email: order.email,
          address: {
            line1: [order.addressBillingStreet, order.addressBillingNumber, order.addressBillingExtension]
              .filter(Boolean)
              .join(" "),
            city: order.addressBillingCity,
            postalCode: order.addressBillingZipcode,
            country: country?.code ?? (typeof country === "string" ? country : undefined),
          },
        },
        lines: o.orderProducts.map((p: Json) => ({
          name: [p.productTitle, p.variantTitle].filter(Boolean).join(" - "),
          sellerItemId: p.articleCode || p.sku,
          quantity: p.quantityOrdered,
          unitPrice: p.basePriceExcl,
          allowanceAmount: p.discountExcl,
          taxPercent: fractionRate(p.taxRate),
        })),
        allowancesCharges: ["shipment", "payment"].flatMap((key) => {
          const amount = order[key + "PriceExcl"];
          return amount > 0
            ? [charge(amount, order[key + "Title"] || key, fractionRate(order[key + "TaxRate"]))]
            : [];
        }),
      },
    };
  }

  if (
    Array.isArray(o.items) &&
    o.items.some((it: Json) => it?.label && it.amount != null) &&
    (o.invoice_number || o.customer?.tax_id || o.total_amount != null)
  ) {
    const customer = o.customer;
    return {
      kind: "polar-json",
      fields: {
        issueDate: o.created_at,
        buyer: {
          name: o.billing_name ?? customer?.name,
          email: customer?.email,
          vatId: Array.isArray(customer?.tax_id) ? customer.tax_id[0] : customer?.tax_id,
          address: o.billing_address ?? customer?.billing_address,
        },
        lines: o.items.map((it: Json) => ({
          name: it.label,
          quantity: 1,
          unitPrice: it.amount / 100,
          taxPercent:
            it.amount && numeric(it.tax_amount) !== undefined
              ? fractionRate(it.tax_amount / it.amount)
              : undefined,
        })),
        prepaidAmount:
          o.total_amount != null && o.due_amount != null ? (o.total_amount - o.due_amount) / 100 : undefined,
      },
    };
  }

  if (Array.isArray(o.quote?.lines) && (o.departure || o.currency_code || o.rooms)) {
    return {
      kind: "lodgify-json",
      fields: {
        id: undefined, // The booking ID belongs only in the order reference.
        orderReference: o.id != null ? `LODGIFY-${o.id}` : undefined,
        issueDate: o.issue_date ?? o.departure,
        currency: o.currency_code,
        prepaidAmount: o.amount_paid,
        // A guest is not necessarily the billing party.
        lines: o.quote.lines.map((line: Json) => {
          const rate = numeric(line.vat_rate);
          const quantity = line.quantity ?? 1;
          const net =
            o.quote.vat_included === false
              ? line.amount
              : rate === undefined
                ? undefined
                : round2(line.amount / (1 + rate / 100));
          return {
            name: line.description,
            quantity,
            unitCode: line.type === "RoomRate" ? "DAY" : "C62",
            unitPrice: net === undefined ? undefined : net / quantity,
            taxPercent: rate,
          };
        }),
      },
    };
  }
}

export function prestashopInput(xml: string): VendorInput | undefined {
  const order = new XMLParser({ parseTagValue: false, removeNSPrefix: true }).parse(xml)?.prestashop?.order;
  if (!order) return;
  const rows = order.associations?.order_rows?.order_row ?? [];
  return {
    kind: "prestashop-xml",
    fields: {
      invoiceNumber:
        Number(order.invoice_number) > 0 ? `FA${String(order.invoice_number).padStart(6, "0")}` : "",
      issueDate: order.invoice_date,
      orderReference: order.reference,
      // Numeric shop-local currency and party IDs require separate lookup resources.
      currency: order.currency_iso_code ?? "",
      lines: (Array.isArray(rows) ? rows : [rows]).map((row: Json) => {
        const net = numeric(row.unit_price_tax_excl);
        const gross = numeric(row.unit_price_tax_incl);
        return {
          name: row.product_name,
          sellerItemId: row.product_reference,
          quantity: row.product_quantity,
          unitPrice: net,
          taxPercent: net && gross !== undefined ? Math.round((gross / net - 1) * 1000) / 10 : undefined,
        };
      }),
      allowancesCharges:
        order.total_shipping_tax_excl > 0
          ? [charge(order.total_shipping_tax_excl, "Shipping", numeric(order.carrier_tax_rate))]
          : [],
    },
  };
}
