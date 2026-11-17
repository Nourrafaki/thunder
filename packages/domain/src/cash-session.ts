import { assertMinor, DomainError, type Minor } from "./money.js";

/**
 * Formule du cahier des charges §5.4 :
 * espèces attendues = fond initial + ventes en espèces + entrées − remboursements en espèces − sorties.
 */
export interface CashSessionFigures {
  openingMinor: Minor;
  cashSalesMinor: Minor;
  cashInMinor: Minor;
  cashRefundsMinor: Minor;
  cashOutMinor: Minor;
}

export function expectedCash(f: CashSessionFigures): Minor {
  const keys = ["openingMinor", "cashSalesMinor", "cashInMinor", "cashRefundsMinor", "cashOutMinor"] as const;
  for (const k of keys) {
    const v = f[k];
    assertMinor(v, k);
    if (v < 0) throw new DomainError("INVALID_AMOUNT", `${k} doit être un montant positif`);
  }
  return f.openingMinor + f.cashSalesMinor + f.cashInMinor - f.cashRefundsMinor - f.cashOutMinor;
}

export interface CashClosing {
  expectedMinor: Minor;
  countedMinor: Minor;
  /** compté − attendu : négatif = manque, positif = excédent. */
  varianceMinor: Minor;
}

export function closeCash(f: CashSessionFigures, countedMinor: Minor): CashClosing {
  assertMinor(countedMinor, "montant compté");
  if (countedMinor < 0) throw new DomainError("INVALID_AMOUNT", "le montant compté ne peut être négatif");
  const expectedMinor = expectedCash(f);
  return { expectedMinor, countedMinor, varianceMinor: countedMinor - expectedMinor };
}
