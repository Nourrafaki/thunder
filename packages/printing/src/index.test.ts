import { describe, expect, it } from "vitest";
import { columnsFor, fmtAmount, renderReceiptText, type ReceiptData } from "./index.js";

const data: ReceiptData = {
  number: "S1-C1-000012",
  kind: "sale",
  dateIso: "2026-11-15T10:30:00.000Z",
  terminalName: "Caisse 1",
  cashierName: "Sara",
  currency: "MAD",
  lines: [
    { label: "Sunsilk 180 ml shampooing nourrissant extra long libellé", qtyMilli: 2000, unitPriceMinor: 1400, netMinor: 2800, discountMinor: 0 },
    { label: "Tiger", qtyMilli: 1000, unitPriceMinor: 2000, netMinor: 1800, discountMinor: 200 }
  ],
  totals: { grossMinor: 4800, discountMinor: 200, taxMinor: 767, totalMinor: 4600 },
  payments: [{ method: "cash", amountMinor: 5000 }],
  changeMinor: 400,
  isDuplicate: false
};

describe("ticket texte", () => {
  it("respecte la largeur 58 mm et contient les champs obligatoires", () => {
    const text = renderReceiptText(data, { version: 1, paperWidthMm: 58, header: { businessName: "Épicerie Test", lines: [] }, showEmployee: false, showCashier: true, footer: { lines: [] } });
    for (const line of text.split("\n")) expect(line.length).toBeLessThanOrEqual(columnsFor(58));
    expect(text).toContain("S1-C1-000012");
    expect(text).toContain("TOTAL MAD");
    expect(text).toContain("46.00");
    expect(text).toContain("Rendu");
    expect(text).toContain("4.00");
  });
  it("marque un duplicata et un retour", () => {
    const text = renderReceiptText({ ...data, kind: "return", isDuplicate: true, originalNumber: "S1-C1-000011" });
    expect(text).toContain("DUPLICATA");
    expect(text).toContain("RETOUR");
    expect(text).toContain("S1-C1-000011");
  });
  it("rend en arabe", () => {
    const text = renderReceiptText({ ...data, lang: "ar" });
    expect(text).toContain("المجموع");
  });
  it("formate les montants", () => {
    expect(fmtAmount(5)).toBe("0.05");
    expect(fmtAmount(-1250)).toBe("-12.50");
  });
});
