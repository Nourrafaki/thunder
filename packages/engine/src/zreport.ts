import { requirePermission } from "@thunder/domain";
import type { EngineActor, EngineDeps } from "./context.js";
import type { CashService, CashSessionView } from "./cash.js";

/**
 * Rapport Z (session clôturée) ou X (session ouverte, en cours de journée) d'une session de caisse.
 * Réservé à ceux qui peuvent consulter l'historique de caisse (pas les caissiers : décision D19).
 */
export interface ZReport {
  kind: "Z" | "X";
  number: number | null;
  tenantName: string;
  branchName: string;
  terminalName: string;
  currency: string;
  session: CashSessionView;
  sales: { count: number; grossMinor: number; discountMinor: number; totalMinor: number };
  returns: { count: number; totalMinor: number };
  netMinor: number;
  firstTicket: string | null;
  lastTicket: string | null;
  promotions: { name: string; lines: number; discountMinor: number }[];
  manualDiscountMinor: number;
  vat: { rateBp: number; exclTaxMinor: number; taxMinor: number; inclTaxMinor: number }[];
  methods: { method: string; netMinor: number }[];
  generatedAt: string;
}

const METHOD: Record<string, string> = { cash: "Especes", card_terminal: "Carte (TPE)", mobile: "Mobile", transfer: "Virement", check: "Cheque", credit: "Credit client", other: "Autre" };

export function buildZReport(deps: EngineDeps, cash: CashService, actor: EngineActor, sessionId: string): ZReport {
  requirePermission(actor, "cash.view_history");
  const session = cash.get(actor, sessionId);
  const db = deps.db;
  const info = db
    .prepare(
      `SELECT t.name AS tenant, t.currency, b.name AS branch, te.name AS terminal FROM cash_session s
       JOIN tenant t ON t.id = s.tenant_id JOIN branch b ON b.id = s.branch_id JOIN terminal te ON te.id = s.terminal_id WHERE s.id = ?`
    )
    .get(sessionId) as { tenant: string; currency: string; branch: string; terminal: string };
  const number =
    session.status === "closed"
      ? (db.prepare("SELECT COUNT(*) AS n FROM cash_session WHERE tenant_id = ? AND terminal_id = ? AND status = 'closed' AND closed_at <= ?").get(actor.tenantId, session.terminalId, session.closedAt) as { n: number }).n
      : null;

  const agg = db
    .prepare(
      `SELECT kind, COUNT(*) AS n, COALESCE(SUM(gross_minor),0) AS gross, COALESCE(SUM(discount_minor),0) AS disc, COALESCE(SUM(total_minor),0) AS total,
              MIN(number) AS first, MAX(number) AS last
       FROM sale WHERE cash_session_id = ? AND status = 'completed' GROUP BY kind`
    )
    .all(sessionId) as { kind: "sale" | "return"; n: number; gross: number; disc: number; total: number; first: string | null; last: string | null }[];
  const s = agg.find((a) => a.kind === "sale");
  const r = agg.find((a) => a.kind === "return");

  const promotions = (
    db
      .prepare(
        `SELECT SUBSTR(l.discount_reason, 9) AS name, COUNT(*) AS lines, SUM(l.discount_minor) AS d FROM sale_line l JOIN sale s ON s.id = l.sale_id
         WHERE s.cash_session_id = ? AND s.status = 'completed' AND s.kind = 'sale' AND l.discount_reason LIKE 'Promo : %' GROUP BY l.discount_reason ORDER BY d DESC`
      )
      .all(sessionId) as { name: string; lines: number; d: number }[]
  ).map((p) => ({ name: p.name, lines: p.lines, discountMinor: p.d }));
  const promoTotal = promotions.reduce((a, p) => a + p.discountMinor, 0);

  const vat = (
    db
      .prepare(
        `SELECT l.tax_rate_bp AS rate, SUM(l.net_minor) AS ttc, SUM(l.tax_minor) AS tva FROM sale_line l JOIN sale s ON s.id = l.sale_id
         WHERE s.cash_session_id = ? AND s.status = 'completed' GROUP BY l.tax_rate_bp ORDER BY l.tax_rate_bp`
      )
      .all(sessionId) as { rate: number; ttc: number; tva: number }[]
  ).map((v) => ({ rateBp: v.rate, inclTaxMinor: v.ttc, taxMinor: v.tva, exclTaxMinor: v.ttc - v.tva }));

  const sales = { count: s?.n ?? 0, grossMinor: s?.gross ?? 0, discountMinor: s?.disc ?? 0, totalMinor: s?.total ?? 0 };
  const returns = { count: r?.n ?? 0, totalMinor: r?.total ?? 0 };
  const numbers = agg.flatMap((a) => [a.first, a.last]).filter((x): x is string => !!x).sort();
  return {
    kind: session.status === "closed" ? "Z" : "X",
    number,
    tenantName: info.tenant,
    branchName: info.branch,
    terminalName: info.terminal,
    currency: info.currency,
    session,
    sales,
    returns,
    netMinor: sales.totalMinor + returns.totalMinor,
    firstTicket: numbers[0] ?? null,
    lastTicket: numbers[numbers.length - 1] ?? null,
    promotions,
    manualDiscountMinor: Math.max(0, sales.discountMinor - promoTotal),
    vat,
    methods: session.figures.byMethod.map((m) => ({ method: m.method, netMinor: m.grossMinor - m.refundsMinor })),
    generatedAt: deps.clock.now().toISOString()
  };
}

/** Texte du rapport pour imprimante thermique (`cols` = 32 en 58 mm, 48 en 80 mm). Sans accents : sûr sur toute page de code. */
export function zReportText(z: ZReport, cols: number): string[] {
  const m = (v: number) => `${v < 0 ? "-" : ""}${Math.floor(Math.abs(v) / 100).toLocaleString("fr-FR").replace(/\s/g, " ")},${String(Math.abs(v) % 100).padStart(2, "0")}`;
  const pair = (l: string, r: string) => {
    const space = Math.max(1, cols - l.length - r.length);
    return (l + " ".repeat(space) + r).slice(0, Math.max(cols, l.length + 1 + r.length));
  };
  const center = (t: string) => " ".repeat(Math.max(0, Math.floor((cols - t.length) / 2))) + t;
  const rule = "-".repeat(cols);
  const dt = (iso: string | null) => (iso ? new Date(iso).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "-");
  const ss = z.session;
  const out: string[] = [
    center(z.tenantName),
    center(`${z.branchName} - ${z.terminalName}`),
    rule,
    center(z.kind === "Z" ? `RAPPORT Z No ${String(z.number ?? 0).padStart(4, "0")}` : "RAPPORT X (en cours)"),
    rule,
    pair("Ouverture", dt(ss.openedAt)),
    pair("  par", ss.openedByName),
    pair("Cloture", ss.closedAt ? dt(ss.closedAt) : "caisse ouverte"),
    ...(ss.closedByName ? [pair("  par", ss.closedByName)] : []),
    ...(z.firstTicket ? [pair("Tickets", `${z.firstTicket} a ${z.lastTicket}`)] : []),
    rule,
    pair(`Ventes (${z.sales.count})`, m(z.sales.grossMinor)),
    ...(z.promotions.length ? [pair("Promotions", `-${m(z.promotions.reduce((a, p) => a + p.discountMinor, 0))}`)] : []),
    ...z.promotions.map((p) => pair(`  ${p.name}`.slice(0, cols - 12), `-${m(p.discountMinor)}`)),
    ...(z.manualDiscountMinor ? [pair("Remises caissier", `-${m(z.manualDiscountMinor)}`)] : []),
    pair("Total ventes TTC", m(z.sales.totalMinor)),
    pair(`Retours (${z.returns.count})`, m(z.returns.totalMinor)),
    pair(`NET TTC ${z.currency}`, m(z.netMinor)),
    rule,
    "Par moyen de paiement",
    ...(z.methods.length ? z.methods.map((x) => pair(`  ${METHOD[x.method] ?? x.method}`, m(x.netMinor))) : ["  aucun encaissement"]),
    rule,
    pair("TVA", "HT / TVA / TTC"),
    ...z.vat.flatMap((v) => [pair(`  ${v.rateBp / 100} %`, `${m(v.exclTaxMinor)} / ${m(v.taxMinor)} / ${m(v.inclTaxMinor)}`)]),
    rule,
    "Especes",
    pair("  Fond de caisse", m(ss.figures.openingMinor)),
    pair("  Ventes especes", m(ss.figures.cashSalesMinor)),
    pair("  Entrees", m(ss.figures.cashInMinor)),
    pair("  Sorties", `-${m(ss.figures.cashOutMinor)}`),
    pair("  Remboursements", `-${m(ss.figures.cashRefundsMinor)}`),
    ...(ss.expectedMinor !== null ? [pair("  Attendu", m(ss.expectedMinor))] : []),
    ...(ss.countedMinor !== null ? [pair("  Compte", m(ss.countedMinor))] : []),
    ...(ss.varianceMinor !== null ? [pair("  ECART", ss.varianceMinor === 0 ? "0,00 (juste)" : m(ss.varianceMinor))] : []),
    rule,
    center(`Edite le ${dt(z.generatedAt)}`)
  ];
  return out.map((l) => l.normalize("NFD").replace(/[̀-ͯ]/g, ""));
}
