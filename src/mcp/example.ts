import type { EN16931Invoice } from "../engine";

export const validationExample = {
  isSample: true,
  invoice: {
    invoiceNumber: "INV-1", issueDate: "2026-01-01", dueDate: "2026-01-31",
    profile: "EN16931", payment: { meansCode: "48" },
    typeCode: "380", currencyCode: "EUR",
    seller: { name: "Example SAS", vatId: "FR40303265045", address: { countryCode: "FR" } },
    buyer: { name: "Demo SAS", address: { countryCode: "FR" } },
    lines: [{
      id: "1", name: "Consulting", quantity: 1, unitCode: "HUR", unitPrice: 100,
      lineNetAmount: 100, taxCategory: "S", taxPercent: 20,
    }],
    taxBreakdown: [{ taxCategory: "S", taxPercent: 20, taxableAmount: 100, taxAmount: 20 }],
    totals: {
      sumOfLineNetAmounts: 100, taxExclusiveAmount: 100, taxTotalAmount: 20,
      taxInclusiveAmount: 120, payableAmount: 120,
    },
  } satisfies EN16931Invoice,
};
