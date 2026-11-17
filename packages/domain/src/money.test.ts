import { describe, expect, it } from "vitest";
import { applyBp, divRound, inclusiveTaxOf, mulQty, parseMajorToMinor } from "./money.js";

describe("money", () => {
  it("arrondit demi vers le haut sur la valeur absolue", () => {
    expect(divRound(5, 2)).toBe(3);
    expect(divRound(-5, 2)).toBe(-3);
    expect(divRound(4, 2)).toBe(2);
    expect(divRound(1, 3)).toBe(0);
  });
  it("multiplie prix × quantité au millième", () => {
    expect(mulQty(1250, 1000)).toBe(1250);
    expect(mulQty(1250, 1500)).toBe(1875);
    expect(mulQty(999, 333)).toBe(333); // 332.667 → 333
  });
  it("applique un taux en points de base", () => {
    expect(applyBp(20000, 1000)).toBe(2000);
    expect(applyBp(10001, 5000)).toBe(5001); // 5000.5 → 5001
  });
  it("extrait la taxe incluse", () => {
    expect(inclusiveTaxOf(12000, 2000)).toBe(2000); // 120 TTC à 20 % → 20 de taxe
    expect(inclusiveTaxOf(1000, 0)).toBe(0);
  });
  it("parse une saisie en dirhams", () => {
    expect(parseMajorToMinor("12,5")).toBe(1250);
    expect(parseMajorToMinor("200")).toBe(20000);
    expect(parseMajorToMinor(" 1 000.05 ")).toBe(100005);
    expect(() => parseMajorToMinor("abc")).toThrow();
    expect(() => parseMajorToMinor("1.234")).toThrow();
  });
});
