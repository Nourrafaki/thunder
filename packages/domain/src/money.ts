/**
 * Argent et quantités en entiers exacts (cahier des charges §9) :
 *  - montants en unités mineures (centimes) : `Minor`
 *  - quantités en millièmes : `QtyMilli` (1.250 kg = 1250)
 *  - taux en points de base : `Bp` (20 % = 2000, 100 % = 10000)
 *
 * Politique d'arrondi (voir docs/architecture/ROUNDING.md) :
 *  arrondi au centime, demi vers le haut sur les valeurs absolues (half away from zero),
 *  appliqué par ligne ; les totaux sont des sommes de lignes déjà arrondies.
 */

export type Minor = number;
export type QtyMilli = number;
export type Bp = number;

export const BP_SCALE = 10_000;
export const QTY_SCALE = 1_000;

export class DomainError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "DomainError";
  }
}

export function assertInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value)) {
    throw new DomainError("INVALID_AMOUNT", `${label} doit être un entier sûr (reçu: ${value})`);
  }
}

export function assertMinor(value: number, label = "montant"): Minor {
  assertInteger(value, label);
  return value;
}

export function assertQty(value: number, label = "quantité"): QtyMilli {
  assertInteger(value, label);
  if (value <= 0) throw new DomainError("INVALID_QUANTITY", `${label} doit être positive`);
  return value;
}

export function assertBp(value: number, label = "taux"): Bp {
  assertInteger(value, label);
  if (value < 0 || value > BP_SCALE) {
    throw new DomainError("INVALID_RATE", `${label} doit être entre 0 et ${BP_SCALE} points de base`);
  }
  return value;
}

/** Division entière avec arrondi demi vers le haut sur la valeur absolue. */
export function divRound(numerator: number, denominator: number): number {
  if (denominator === 0) throw new DomainError("DIVISION_BY_ZERO", "division par zéro");
  const sign = Math.sign(numerator) * Math.sign(denominator) || 1;
  const n = Math.abs(numerator);
  const d = Math.abs(denominator);
  const q = Math.floor(n / d);
  const r = n - q * d;
  const rounded = r * 2 >= d ? q + 1 : q;
  return sign * rounded;
}

/** prix unitaire (centimes) × quantité (millièmes) → centimes arrondis. */
export function mulQty(unitMinor: Minor, qtyMilli: QtyMilli): Minor {
  return divRound(unitMinor * qtyMilli, QTY_SCALE);
}

/** montant × taux (points de base) → centimes arrondis. */
export function applyBp(amountMinor: Minor, bp: Bp): Minor {
  return divRound(amountMinor * bp, BP_SCALE);
}

/** Part de taxe incluse dans un montant TTC au taux donné. */
export function inclusiveTaxOf(grossMinor: Minor, rateBp: Bp): Minor {
  if (rateBp === 0) return 0;
  const net = divRound(grossMinor * BP_SCALE, BP_SCALE + rateBp);
  return grossMinor - net;
}

/** Taxe ajoutée à un montant HT au taux donné. */
export function exclusiveTaxOn(netMinor: Minor, rateBp: Bp): Minor {
  return applyBp(netMinor, rateBp);
}

export function formatMinor(amount: Minor, currency = "MAD", locale = "fr-MA"): string {
  const major = amount / 100;
  return new Intl.NumberFormat(locale, { style: "currency", currency, minimumFractionDigits: 2 }).format(major);
}

export function parseMajorToMinor(input: string | number): Minor {
  const text = String(input).trim().replace(/\s/g, "").replace(",", ".");
  if (!/^-?\d+(\.\d{0,2})?$/.test(text)) {
    throw new DomainError("INVALID_AMOUNT", `montant invalide: ${input}`);
  }
  const negative = text.startsWith("-");
  const [intPart = "0", fracPart = ""] = text.replace("-", "").split(".");
  const minor = Number(intPart) * 100 + Number((fracPart + "00").slice(0, 2));
  return negative ? -minor : minor;
}

export function sum(values: number[]): number {
  return values.reduce((a, b) => a + b, 0);
}
