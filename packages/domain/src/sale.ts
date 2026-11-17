import {
  applyBp,
  assertBp,
  assertMinor,
  assertQty,
  DomainError,
  inclusiveTaxOf,
  exclusiveTaxOn,
  mulQty,
  sum,
  type Bp,
  type Minor,
  type QtyMilli
} from "./money.js";

/** Statuts séparés (cahier des charges §5.3) : vente, paiement, impression. */
export type SaleStatus = "draft" | "held" | "completed" | "returned" | "voided";
export type PaymentStatus = "unpaid" | "partial" | "paid" | "uncertain" | "refunded";
export type PrintStatus = "pending" | "printed" | "failed" | "skipped";

export type PaymentMethod = "cash" | "card_terminal" | "mobile" | "transfer" | "check" | "credit" | "other";
export const PAYMENT_METHODS: PaymentMethod[] = ["cash", "card_terminal", "mobile", "transfer", "check", "credit", "other"];

export interface LineDiscount {
  /** "percent" : valeur en points de base ; "fixed" : valeur en centimes sur toute la ligne. */
  kind: "percent" | "fixed";
  value: number;
  reason?: string | undefined;
}

export interface SaleLineInput {
  productId: string;
  label: string;
  qtyMilli: QtyMilli;
  unitPriceMinor: Minor;
  taxRateBp: Bp;
  /** true : le prix unitaire est TTC (défaut pour le détail au Maroc). */
  priceIncludesTax: boolean;
  discount?: LineDiscount;
  performerEmployeeId?: string | null;
  /** Parts explicites totalisant 100 % (10 000 bp) si plusieurs réalisateurs. */
  shares?: { employeeId: string; shareBp: Bp }[];
}

export interface ComputedLine {
  productId: string;
  label: string;
  qtyMilli: QtyMilli;
  unitPriceMinor: Minor;
  taxRateBp: Bp;
  priceIncludesTax: boolean;
  grossMinor: Minor;
  discountMinor: Minor;
  /** Montant TTC net de remise. */
  netMinor: Minor;
  taxMinor: Minor;
  /** Montant HT net de remise. */
  netExclTaxMinor: Minor;
  performerEmployeeId: string | null;
  shares: { employeeId: string; shareBp: Bp }[];
}

export interface SaleTotals {
  /** Somme des lignes avant remises (TTC). */
  grossMinor: Minor;
  lineDiscountMinor: Minor;
  ticketDiscountMinor: Minor;
  discountMinor: Minor;
  taxMinor: Minor;
  totalExclTaxMinor: Minor;
  /** Montant à payer (TTC). */
  totalMinor: Minor;
}

export interface ComputedSale {
  lines: ComputedLine[];
  totals: SaleTotals;
}

export function computeLine(input: SaleLineInput): ComputedLine {
  assertQty(input.qtyMilli, "quantité");
  assertMinor(input.unitPriceMinor, "prix unitaire");
  assertBp(input.taxRateBp, "taux de taxe");
  if (input.unitPriceMinor < 0) throw new DomainError("INVALID_AMOUNT", "prix unitaire négatif");

  const base = mulQty(input.unitPriceMinor, input.qtyMilli);
  // Si le prix est HT, on calcule d'abord le brut TTC pour une seule politique de remise/affichage.
  const grossMinor = input.priceIncludesTax ? base : base + exclusiveTaxOn(base, input.taxRateBp);

  let discountMinor = 0;
  if (input.discount) {
    if (input.discount.kind === "percent") {
      assertBp(input.discount.value, "remise");
      discountMinor = applyBp(grossMinor, input.discount.value);
    } else {
      assertMinor(input.discount.value, "remise");
      if (input.discount.value < 0) throw new DomainError("INVALID_DISCOUNT", "remise négative");
      discountMinor = Math.min(input.discount.value, grossMinor);
    }
  }
  const netMinor = grossMinor - discountMinor;
  const taxMinor = inclusiveTaxOf(netMinor, input.taxRateBp);

  const shares = normalizeShares(input);
  return {
    productId: input.productId,
    label: input.label,
    qtyMilli: input.qtyMilli,
    unitPriceMinor: input.unitPriceMinor,
    taxRateBp: input.taxRateBp,
    priceIncludesTax: input.priceIncludesTax,
    grossMinor,
    discountMinor,
    netMinor,
    taxMinor,
    netExclTaxMinor: netMinor - taxMinor,
    performerEmployeeId: input.performerEmployeeId ?? null,
    shares
  };
}

function normalizeShares(input: SaleLineInput): { employeeId: string; shareBp: Bp }[] {
  if (input.shares && input.shares.length > 0) {
    const total = input.shares.reduce((acc, s) => acc + assertBp(s.shareBp, "part"), 0);
    if (total !== 10_000) {
      throw new DomainError("INVALID_SHARES", "les parts d'une ligne doivent totaliser 100 %", { total });
    }
    const ids = new Set(input.shares.map((s) => s.employeeId));
    if (ids.size !== input.shares.length) {
      throw new DomainError("INVALID_SHARES", "un employé ne peut apparaître qu'une fois dans les parts");
    }
    return input.shares.map((s) => ({ employeeId: s.employeeId, shareBp: s.shareBp }));
  }
  if (input.performerEmployeeId) return [{ employeeId: input.performerEmployeeId, shareBp: 10_000 }];
  return [];
}

export interface TicketDiscount {
  kind: "percent" | "fixed";
  value: number;
  reason?: string | undefined;
}

/**
 * Calcule une vente. Une remise ticket est répartie sur les lignes au prorata
 * de leur net, le reste d'arrondi étant distribué centime par centime en partant
 * de la dernière ligne, afin que somme(lignes) == total (aucun centime perdu).
 */
export function computeSale(lineInputs: SaleLineInput[], ticketDiscount?: TicketDiscount): ComputedSale {
  if (lineInputs.length === 0) throw new DomainError("EMPTY_SALE", "une vente doit contenir au moins une ligne");
  let lines = lineInputs.map(computeLine);

  const grossMinor = sum(lines.map((l) => l.grossMinor));
  const lineDiscountMinor = sum(lines.map((l) => l.discountMinor));
  const netBeforeTicket = grossMinor - lineDiscountMinor;

  let ticketDiscountMinor = 0;
  if (ticketDiscount) {
    ticketDiscountMinor =
      ticketDiscount.kind === "percent"
        ? applyBp(netBeforeTicket, assertBp(ticketDiscount.value, "remise ticket"))
        : Math.min(assertMinor(ticketDiscount.value, "remise ticket"), netBeforeTicket);
    if (ticketDiscountMinor < 0) throw new DomainError("INVALID_DISCOUNT", "remise ticket négative");
    lines = allocateTicketDiscount(lines, ticketDiscountMinor, netBeforeTicket);
  }

  const taxMinor = sum(lines.map((l) => l.taxMinor));
  const totalMinor = sum(lines.map((l) => l.netMinor));
  return {
    lines,
    totals: {
      grossMinor,
      lineDiscountMinor,
      ticketDiscountMinor,
      discountMinor: lineDiscountMinor + ticketDiscountMinor,
      taxMinor,
      totalExclTaxMinor: totalMinor - taxMinor,
      totalMinor
    }
  };
}

function allocateTicketDiscount(lines: ComputedLine[], discount: Minor, base: Minor): ComputedLine[] {
  if (discount === 0 || base === 0) return lines;
  let allocated = 0;
  const out = lines.map((l) => {
    const part = Math.floor((l.netMinor * discount) / base);
    allocated += part;
    return { line: l, part };
  });
  let remainder = discount - allocated;
  for (let i = out.length - 1; i >= 0 && remainder > 0; i--) {
    const o = out[i]!;
    if (o.line.netMinor - o.part > 0) {
      o.part += 1;
      remainder -= 1;
    }
  }
  return out.map(({ line, part }) => {
    const discountMinor = line.discountMinor + part;
    const netMinor = line.grossMinor - discountMinor;
    const taxMinor = inclusiveTaxOf(netMinor, line.taxRateBp);
    return { ...line, discountMinor, netMinor, taxMinor, netExclTaxMinor: netMinor - taxMinor };
  });
}

export interface PaymentInput {
  method: PaymentMethod;
  amountMinor: Minor;
  reference?: string | undefined;
}

export interface PaymentResult {
  paidMinor: Minor;
  /** Rendu en espèces ; uniquement possible si un paiement espèces existe. */
  changeMinor: Minor;
  status: PaymentStatus;
}

export function settlePayments(totalMinor: Minor, payments: PaymentInput[]): PaymentResult {
  assertMinor(totalMinor, "total");
  let paid = 0;
  let cashPaid = 0;
  for (const p of payments) {
    assertMinor(p.amountMinor, "paiement");
    if (p.amountMinor <= 0) throw new DomainError("INVALID_PAYMENT", "un paiement doit être positif");
    paid += p.amountMinor;
    if (p.method === "cash") cashPaid += p.amountMinor;
  }
  if (paid < totalMinor) {
    return { paidMinor: paid, changeMinor: 0, status: paid === 0 ? "unpaid" : "partial" };
  }
  const over = paid - totalMinor;
  if (over > 0 && over > cashPaid) {
    throw new DomainError("OVERPAYMENT_NON_CASH", "le rendu ne peut dépasser les espèces reçues", { over, cashPaid });
  }
  return { paidMinor: paid, changeMinor: over, status: "paid" };
}
