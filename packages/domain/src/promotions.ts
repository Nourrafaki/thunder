import { divRound, type Minor } from "./money.js";

/**
 * Promotions automatiques (calcul pur, partagé par le moteur et l'écran de vente).
 *   percent : remise de `value` points de base (2000 = −20 %) ;
 *   price   : prix unitaire promotionnel `value` (centimes), appliqué à toute la quantité ;
 *   buy_get : « qtyA achetés = qtyB offerts » (2 + 1), par unités entières ;
 *   bundle  : « qtyA pour `value` » (3 pour 10,00), par lots complets, le reste au prix normal.
 * Une promotion vise des articles et/ou des catégories, entre deux dates facultatives.
 */
export type PromotionKind = "percent" | "price" | "buy_get" | "bundle";

export interface Promotion {
  id: string;
  name: string;
  kind: PromotionKind;
  value: number;
  qtyA: number | null;
  qtyB: number | null;
  productIds: string[];
  categoryIds: string[];
  startsAt: string | null;
  endsAt: string | null;
  isActive: boolean;
}

export interface PromoLine {
  productId: string;
  categoryId: string | null;
  qtyMilli: number;
  unitPriceMinor: Minor;
}

export function promotionIsLive(p: Promotion, nowIso: string): boolean {
  if (!p.isActive) return false;
  if (p.startsAt && nowIso < p.startsAt) return false;
  if (p.endsAt && nowIso >= p.endsAt) return false;
  return true;
}

export function promotionTargets(p: Promotion, line: Pick<PromoLine, "productId" | "categoryId">): boolean {
  return p.productIds.includes(line.productId) || (line.categoryId !== null && p.categoryIds.includes(line.categoryId));
}

/** Remise (centimes) qu'apporte une promotion sur une ligne ; 0 si elle ne s'applique pas. Jamais plus que le brut. */
export function promotionDiscount(p: Promotion, line: PromoLine): Minor {
  const gross = divRound(line.unitPriceMinor * line.qtyMilli, 1000);
  if (gross <= 0 || line.qtyMilli <= 0) return 0;
  let d = 0;
  switch (p.kind) {
    case "percent":
      d = divRound(gross * Math.min(10_000, Math.max(0, p.value)), 10_000);
      break;
    case "price":
      d = p.value < line.unitPriceMinor ? divRound((line.unitPriceMinor - p.value) * line.qtyMilli, 1000) : 0;
      break;
    case "buy_get": {
      const buy = p.qtyA ?? 0;
      const get = p.qtyB ?? 0;
      if (buy < 1 || get < 1 || line.qtyMilli % 1000 !== 0) return 0;
      const units = line.qtyMilli / 1000;
      d = Math.floor(units / (buy + get)) * get * line.unitPriceMinor;
      break;
    }
    case "bundle": {
      const n = p.qtyA ?? 0;
      if (n < 2 || line.qtyMilli % 1000 !== 0) return 0;
      const groups = Math.floor(line.qtyMilli / 1000 / n);
      d = Math.max(0, groups * (n * line.unitPriceMinor - p.value));
      break;
    }
  }
  return Math.max(0, Math.min(gross, d));
}

/** La promotion la plus avantageuse pour le client sur cette ligne (ou null). */
export function bestPromotion(promos: Promotion[], line: PromoLine, nowIso: string): { promotion: Promotion; discountMinor: Minor } | null {
  let best: { promotion: Promotion; discountMinor: Minor } | null = null;
  for (const p of promos) {
    if (!promotionIsLive(p, nowIso) || !promotionTargets(p, line)) continue;
    const d = promotionDiscount(p, line);
    if (d > 0 && (!best || d > best.discountMinor)) best = { promotion: p, discountMinor: d };
  }
  return best;
}

/** Libellé court pour une tuile ou un ticket : « −20 % », « 8,00 », « 2+1 offert », « 3 pour 10,00 ». */
export function promotionBadge(p: Promotion): string {
  const m = (v: number) => (v / 100).toFixed(2).replace(".", ",");
  switch (p.kind) {
    case "percent":
      return `−${String(p.value / 100).replace(".", ",")} %`;
    case "price":
      return `Promo ${m(p.value)}`;
    case "buy_get":
      return `${p.qtyA ?? "?"}+${p.qtyB ?? "?"} offert`;
    case "bundle":
      return `${p.qtyA ?? "?"} pour ${m(p.value)}`;
  }
}
