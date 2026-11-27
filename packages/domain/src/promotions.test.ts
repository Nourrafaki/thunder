import { describe, expect, it } from "vitest";
import { bestPromotion, promotionBadge, promotionDiscount, type Promotion } from "./promotions.js";

const promo = (over: Partial<Promotion>): Promotion => ({
  id: "p1", name: "Promo", kind: "percent", value: 0, qtyA: null, qtyB: null,
  productIds: ["eau"], categoryIds: [], startsAt: null, endsAt: null, isActive: true, ...over
});
const line = (qtyMilli: number, unitPriceMinor = 600, productId = "eau", categoryId: string | null = "boissons") => ({ productId, categoryId, qtyMilli, unitPriceMinor });
const NOW = "2026-11-27T12:00:00.000Z";

describe("promotions", () => {
  it("remise en % et prix promo", () => {
    expect(promotionDiscount(promo({ kind: "percent", value: 2000 }), line(3000))).toBe(360); // 18,00 − 20 %
    expect(promotionDiscount(promo({ kind: "price", value: 500 }), line(3000))).toBe(300); // 3 × (6,00 − 5,00)
    expect(promotionDiscount(promo({ kind: "price", value: 700 }), line(3000))).toBe(0); // « promo » plus chère : rien
    expect(promotionDiscount(promo({ kind: "price", value: 500 }), line(1250, 800))).toBe(375); // au poids : 1,25 kg × 3,00
  });

  it("2 achetés = 1 offert, par unités entières", () => {
    const p = promo({ kind: "buy_get", qtyA: 2, qtyB: 1 });
    expect(promotionDiscount(p, line(2000))).toBe(0);
    expect(promotionDiscount(p, line(3000))).toBe(600);
    expect(promotionDiscount(p, line(7000))).toBe(1200); // 2 lots complets
    expect(promotionDiscount(p, line(1500))).toBe(0); // pas au poids
  });

  it("3 pour 15,00 : lots complets, le reste au prix normal", () => {
    const p = promo({ kind: "bundle", qtyA: 3, value: 1500 });
    expect(promotionDiscount(p, line(3000))).toBe(300); // 18,00 → 15,00
    expect(promotionDiscount(p, line(4000))).toBe(300);
    expect(promotionDiscount(p, line(6000))).toBe(600);
    expect(promotionDiscount(promo({ kind: "bundle", qtyA: 3, value: 2000 }), line(3000))).toBe(0); // lot plus cher : rien
  });

  it("dates, état actif, cible article ou catégorie", () => {
    const p = promo({ kind: "percent", value: 1000, productIds: [], categoryIds: ["boissons"] });
    expect(bestPromotion([p], line(1000), NOW)?.discountMinor).toBe(60);
    expect(bestPromotion([{ ...p, startsAt: "2026-12-01T00:00:00.000Z" }], line(1000), NOW)).toBeNull();
    expect(bestPromotion([{ ...p, endsAt: "2026-11-27T12:00:00.000Z" }], line(1000), NOW)).toBeNull();
    expect(bestPromotion([{ ...p, isActive: false }], line(1000), NOW)).toBeNull();
    expect(bestPromotion([p], line(1000, 600, "pain", "boulangerie"), NOW)).toBeNull();
  });

  it("plusieurs promotions : la plus avantageuse pour le client", () => {
    const a = promo({ id: "a", kind: "percent", value: 1000 });
    const b = promo({ id: "b", kind: "buy_get", qtyA: 2, qtyB: 1 });
    expect(bestPromotion([a, b], line(3000), NOW)?.promotion.id).toBe("b"); // 6,00 > 1,80
    expect(bestPromotion([a, b], line(2000), NOW)?.promotion.id).toBe("a");
  });

  it("libellés courts", () => {
    expect(promotionBadge(promo({ kind: "percent", value: 2000 }))).toBe("−20 %");
    expect(promotionBadge(promo({ kind: "buy_get", qtyA: 2, qtyB: 1 }))).toBe("2+1 offert");
    expect(promotionBadge(promo({ kind: "bundle", qtyA: 3, value: 1500 }))).toBe("3 pour 15,00");
  });
});
