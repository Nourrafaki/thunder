import { describe, expect, it } from "vitest";
import { closeCash, expectedCash } from "./cash-session.js";

describe("fond de caisse", () => {
  it("recette §13 : fond 500 + ventes 800 − sortie 100 ; compté 1 180 → écart −20", () => {
    const figures = { openingMinor: 50000, cashSalesMinor: 80000, cashInMinor: 0, cashRefundsMinor: 0, cashOutMinor: 10000 };
    expect(expectedCash(figures)).toBe(120000);
    const closing = closeCash(figures, 118000);
    expect(closing.varianceMinor).toBe(-2000);
  });
  it("déduit les remboursements en espèces", () => {
    expect(
      expectedCash({ openingMinor: 1000, cashSalesMinor: 5000, cashInMinor: 200, cashRefundsMinor: 500, cashOutMinor: 0 })
    ).toBe(5700);
  });
  it("refuse un montant compté négatif", () => {
    expect(() =>
      closeCash({ openingMinor: 0, cashSalesMinor: 0, cashInMinor: 0, cashRefundsMinor: 0, cashOutMinor: 0 }, -1)
    ).toThrow();
  });
});
