import { describe, expect, it } from "vitest";
import { computeLine, computeSale, settlePayments, type SaleLineInput } from "./sale.js";

const line = (over: Partial<SaleLineInput> = {}): SaleLineInput => ({
  productId: "p1",
  label: "Article",
  qtyMilli: 1000,
  unitPriceMinor: 1400,
  taxRateBp: 2000,
  priceIncludesTax: true,
  ...over
});

describe("computeLine", () => {
  it("calcule une ligne TTC simple", () => {
    const l = computeLine(line());
    expect(l.grossMinor).toBe(1400);
    expect(l.netMinor).toBe(1400);
    expect(l.taxMinor).toBe(233); // 1400 − 1400/1.2 = 233.33 → 233
    expect(l.netExclTaxMinor).toBe(1167);
  });
  it("applique une remise en pourcentage", () => {
    const l = computeLine(line({ discount: { kind: "percent", value: 1000 } }));
    expect(l.discountMinor).toBe(140);
    expect(l.netMinor).toBe(1260);
  });
  it("plafonne une remise fixe au brut", () => {
    const l = computeLine(line({ discount: { kind: "fixed", value: 99999 } }));
    expect(l.netMinor).toBe(0);
  });
  it("convertit un prix HT en TTC", () => {
    const l = computeLine(line({ priceIncludesTax: false, unitPriceMinor: 1000 }));
    expect(l.grossMinor).toBe(1200);
    expect(l.taxMinor).toBe(200);
  });
  it("refuse des parts ne totalisant pas 100 %", () => {
    expect(() =>
      computeLine(line({ shares: [{ employeeId: "a", shareBp: 6000 }, { employeeId: "b", shareBp: 3000 }] }))
    ).toThrow(/100/);
  });
  it("refuse une quantité nulle", () => {
    expect(() => computeLine(line({ qtyMilli: 0 }))).toThrow();
  });
});

describe("computeSale", () => {
  it("répartit la remise ticket sans perdre de centime", () => {
    const sale = computeSale(
      [line({ unitPriceMinor: 333 }), line({ productId: "p2", unitPriceMinor: 333 }), line({ productId: "p3", unitPriceMinor: 333 })],
      { kind: "fixed", value: 100 }
    );
    expect(sale.totals.grossMinor).toBe(999);
    expect(sale.totals.ticketDiscountMinor).toBe(100);
    expect(sale.totals.totalMinor).toBe(899);
    expect(sale.lines.reduce((a, l) => a + l.netMinor, 0)).toBe(899);
    expect(sale.lines.reduce((a, l) => a + l.discountMinor, 0)).toBe(100);
  });
  it("total = somme des lignes et taxe = somme des taxes", () => {
    const sale = computeSale([
      line({ qtyMilli: 2500, unitPriceMinor: 1999 }),
      line({ productId: "p2", taxRateBp: 1000, unitPriceMinor: 550 })
    ]);
    expect(sale.totals.totalMinor).toBe(sale.lines.reduce((a, l) => a + l.netMinor, 0));
    expect(sale.totals.taxMinor).toBe(sale.lines.reduce((a, l) => a + l.taxMinor, 0));
    expect(sale.totals.totalExclTaxMinor + sale.totals.taxMinor).toBe(sale.totals.totalMinor);
  });
  it("refuse une vente vide", () => {
    expect(() => computeSale([])).toThrow(/ligne/);
  });
});

describe("settlePayments", () => {
  it("calcule le rendu en espèces", () => {
    const r = settlePayments(1850, [{ method: "cash", amountMinor: 2000 }]);
    expect(r).toEqual({ paidMinor: 2000, changeMinor: 150, status: "paid" });
  });
  it("accepte un paiement partagé", () => {
    const r = settlePayments(10000, [
      { method: "card_terminal", amountMinor: 6000 },
      { method: "cash", amountMinor: 4000 }
    ]);
    expect(r.status).toBe("paid");
    expect(r.changeMinor).toBe(0);
  });
  it("refuse un rendu supérieur aux espèces reçues", () => {
    expect(() => settlePayments(1000, [{ method: "card_terminal", amountMinor: 1500 }])).toThrow(/espèces/);
  });
  it("signale un paiement partiel", () => {
    expect(settlePayments(1000, [{ method: "cash", amountMinor: 400 }]).status).toBe("partial");
  });
});
