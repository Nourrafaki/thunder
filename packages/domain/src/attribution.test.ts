import { describe, expect, it } from "vitest";
import { attributeRevenue, summarizeCollections, UNATTRIBUTED } from "./attribution.js";

describe("montants par employé (§5.4.1)", () => {
  it("recette : Amine réalise 200, Sara encaisse 200, Youssef rembourse 50", () => {
    const revenue = attributeRevenue([
      { netMinor: 20000, netExclTaxMinor: 20000, shares: [{ employeeId: "amine", shareBp: 10000 }] },
      // retour partiel lié au réalisateur initial
      { netMinor: -5000, netExclTaxMinor: -5000, shares: [{ employeeId: "amine", shareBp: 10000 }] }
    ]);
    expect(revenue).toEqual([{ employeeId: "amine", inclTaxMinor: 15000, exclTaxMinor: 15000, lineCount: 2 }]);

    const collections = summarizeCollections([
      { cashierUserId: "sara", method: "cash", amountMinor: 20000 },
      { cashierUserId: "youssef", method: "cash", amountMinor: -5000 }
    ]);
    expect(collections.find((c) => c.cashierUserId === "sara")?.grossMinor).toBe(20000);
    expect(collections.find((c) => c.cashierUserId === "youssef")?.refundsMinor).toBe(5000);
    const companyNet = collections.reduce((a, c) => a + c.netMinor, 0);
    expect(companyNet).toBe(15000);
  });
  it("prestation partagée 60/40 sans doublon", () => {
    const revenue = attributeRevenue([
      {
        netMinor: 20001,
        netExclTaxMinor: 20001,
        shares: [{ employeeId: "a", shareBp: 6000 }, { employeeId: "b", shareBp: 4000 }]
      }
    ]);
    const total = revenue.reduce((s, r) => s + r.inclTaxMinor, 0);
    expect(total).toBe(20001);
    expect(revenue.find((r) => r.employeeId === "a")?.inclTaxMinor).toBe(12001);
    expect(revenue.find((r) => r.employeeId === "b")?.inclTaxMinor).toBe(8000);
  });
  it("classe les lignes sans réalisateur en « Non attribué »", () => {
    const revenue = attributeRevenue([{ netMinor: 100, netExclTaxMinor: 100, shares: [] }]);
    expect(revenue[0]?.employeeId).toBe(UNATTRIBUTED);
  });
});
