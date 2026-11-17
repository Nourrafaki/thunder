import { applyBp, type Minor } from "./money.js";

/**
 * Montants générés et encaissés par employé (cahier des charges §5.4.1).
 * Trois indicateurs distincts, jamais confondus :
 *  - chiffre d'affaires attribué au réalisateur (ventes validées, après remises et retours)
 *  - encaissements par caissier (bruts, remboursements, nets)
 *  - commissions (règle versionnée, lot ultérieur)
 */

export const UNATTRIBUTED = "__unattributed__";

export interface AttributableLine {
  /** Net TTC de la ligne ; négatif pour une ligne de retour. */
  netMinor: Minor;
  netExclTaxMinor: Minor;
  shares: { employeeId: string; shareBp: number }[];
}

export interface AttributedRevenue {
  employeeId: string;
  inclTaxMinor: Minor;
  exclTaxMinor: Minor;
  lineCount: number;
}

export function attributeRevenue(lines: AttributableLine[]): AttributedRevenue[] {
  const acc = new Map<string, AttributedRevenue>();
  const bump = (id: string, incl: Minor, excl: Minor) => {
    const row = acc.get(id) ?? { employeeId: id, inclTaxMinor: 0, exclTaxMinor: 0, lineCount: 0 };
    row.inclTaxMinor += incl;
    row.exclTaxMinor += excl;
    row.lineCount += 1;
    acc.set(id, row);
  };
  for (const line of lines) {
    if (line.shares.length === 0) {
      bump(UNATTRIBUTED, line.netMinor, line.netExclTaxMinor);
      continue;
    }
    // Répartition exacte : la dernière part reçoit le reste pour que la somme == ligne.
    let restIncl = line.netMinor;
    let restExcl = line.netExclTaxMinor;
    line.shares.forEach((s, i) => {
      const last = i === line.shares.length - 1;
      const incl = last ? restIncl : applyBp(line.netMinor, s.shareBp);
      const excl = last ? restExcl : applyBp(line.netExclTaxMinor, s.shareBp);
      restIncl -= incl;
      restExcl -= excl;
      bump(s.employeeId, incl, excl);
    });
  }
  return [...acc.values()].sort((a, b) => a.employeeId.localeCompare(b.employeeId));
}

export interface CollectedPayment {
  cashierUserId: string;
  method: string;
  /** positif = encaissement, négatif = remboursement. */
  amountMinor: Minor;
}

export interface CashierCollections {
  cashierUserId: string;
  method: string;
  grossMinor: Minor;
  refundsMinor: Minor;
  netMinor: Minor;
}

export function summarizeCollections(payments: CollectedPayment[]): CashierCollections[] {
  const acc = new Map<string, CashierCollections>();
  for (const p of payments) {
    const key = `${p.cashierUserId}|${p.method}`;
    const row = acc.get(key) ?? { cashierUserId: p.cashierUserId, method: p.method, grossMinor: 0, refundsMinor: 0, netMinor: 0 };
    if (p.amountMinor >= 0) row.grossMinor += p.amountMinor;
    else row.refundsMinor += -p.amountMinor;
    row.netMinor = row.grossMinor - row.refundsMinor;
    acc.set(key, row);
  }
  return [...acc.values()].sort(
    (a, b) => a.cashierUserId.localeCompare(b.cashierUserId) || a.method.localeCompare(b.method)
  );
}
