import { attributeRevenue, DomainError, summarizeCollections, UNATTRIBUTED, type AttributedRevenue, type CashierCollections } from "@thunder/domain";
import type { EngineActor, EngineDeps } from "./context.js";

export interface EmployeeAmountsReport {
  from: string;
  to: string;
  /** Les chiffres sont locaux au poste : pas de synchronisation intersite dans le pilote. */
  dataAsOf: string;
  revenue: (AttributedRevenue & { employeeName: string })[];
  collections: (CashierCollections & { cashierName: string })[];
  companyRevenueInclTaxMinor: number;
  companyNetCollectionsMinor: number;
}

export interface DailySummary {
  from: string;
  to: string;
  salesCount: number;
  returnsCount: number;
  grossSalesMinor: number;
  refundsMinor: number;
  netRevenueMinor: number;
  discountMinor: number;
  taxMinor: number;
  byMethod: { method: string; netMinor: number }[];
  topProducts: { productId: string; label: string; qtyMilli: number; netMinor: number }[];
  byHour: { hour: number; salesCount: number; netMinor: number }[];
}

export class ReportsService {
  constructor(private readonly deps: EngineDeps) {}

  private scope(actor: EngineActor): "all" | "own" {
    if (actor.permissions.has("reports.all") || actor.permissions.has("reports.team")) return "all";
    if (actor.permissions.has("reports.own")) return "own";
    throw new DomainError("FORBIDDEN", "droit requis : reports.own");
  }

  /** Montants générés et encaissés par employé (§5.4.1), sans jamais confondre les trois notions. */
  employeeAmounts(actor: EngineActor, range: { from: string; to: string }): EmployeeAmountsReport {
    const scope = this.scope(actor);
    const db = this.deps.db;
    const lines = db
      .prepare(
        `SELECT l.id, l.net_minor, l.net_excl_tax_minor FROM sale_line l JOIN sale s ON s.id = l.sale_id
         WHERE s.tenant_id = ? AND s.branch_id = ? AND s.status = 'completed' AND s.created_at >= ? AND s.created_at < ?`
      )
      .all(actor.tenantId, actor.branchId, range.from, range.to) as { id: string; net_minor: number; net_excl_tax_minor: number }[];
    const sharesStmt = db.prepare("SELECT employee_id, share_bp FROM sale_line_share WHERE sale_line_id = ?");
    const attributable = lines.map((l) => ({
      netMinor: l.net_minor,
      netExclTaxMinor: l.net_excl_tax_minor,
      shares: (sharesStmt.all(l.id) as { employee_id: string; share_bp: number }[]).map((s) => ({ employeeId: s.employee_id, shareBp: s.share_bp }))
    }));
    const payments = db
      .prepare(
        `SELECT p.cashier_user_id, p.method, p.amount_minor FROM payment p JOIN sale s ON s.id = p.sale_id
         WHERE s.tenant_id = ? AND s.branch_id = ? AND s.status = 'completed' AND s.created_at >= ? AND s.created_at < ?`
      )
      .all(actor.tenantId, actor.branchId, range.from, range.to) as { cashier_user_id: string; method: string; amount_minor: number }[];

    const names = new Map<string, string>();
    for (const e of db.prepare("SELECT id, display_name FROM employee WHERE tenant_id = ?").all(actor.tenantId) as { id: string; display_name: string }[]) names.set(e.id, e.display_name);
    const userNames = new Map<string, string>();
    for (const u of db.prepare("SELECT id, display_name FROM user WHERE tenant_id = ?").all(actor.tenantId) as { id: string; display_name: string }[]) userNames.set(u.id, u.display_name);

    let revenue = attributeRevenue(attributable).map((r) => ({ ...r, employeeName: r.employeeId === UNATTRIBUTED ? "Non attribué" : (names.get(r.employeeId) ?? r.employeeId) }));
    let collections = summarizeCollections(payments.map((p) => ({ cashierUserId: p.cashier_user_id, method: p.method, amountMinor: p.amount_minor }))).map((c) => ({ ...c, cashierName: userNames.get(c.cashierUserId) ?? c.cashierUserId }));
    const companyRevenueInclTaxMinor = revenue.reduce((a, r) => a + r.inclTaxMinor, 0);
    const companyNetCollectionsMinor = collections.reduce((a, c) => a + c.netMinor, 0);
    if (scope === "own") {
      revenue = revenue.filter((r) => r.employeeId === actor.employeeId);
      collections = collections.filter((c) => c.cashierUserId === actor.userId);
    }
    return {
      from: range.from,
      to: range.to,
      dataAsOf: this.deps.clock.now().toISOString(),
      revenue,
      collections,
      companyRevenueInclTaxMinor: scope === "all" ? companyRevenueInclTaxMinor : 0,
      companyNetCollectionsMinor: scope === "all" ? companyNetCollectionsMinor : 0
    };
  }

  summary(actor: EngineActor, range: { from: string; to: string }): DailySummary {
    if (this.scope(actor) !== "all") throw new DomainError("FORBIDDEN", "droit requis : reports.team");
    const db = this.deps.db;
    const base = `FROM sale s WHERE s.tenant_id = @tenantId AND s.branch_id = @branchId AND s.status = 'completed' AND s.created_at >= @from AND s.created_at < @to`;
    const params = { tenantId: actor.tenantId, branchId: actor.branchId, from: range.from, to: range.to };
    const agg = db
      .prepare(
        `SELECT SUM(CASE WHEN kind='sale' THEN 1 ELSE 0 END) AS sales, SUM(CASE WHEN kind='return' THEN 1 ELSE 0 END) AS returns,
           SUM(CASE WHEN kind='sale' THEN total_minor ELSE 0 END) AS gross, SUM(CASE WHEN kind='return' THEN -total_minor ELSE 0 END) AS refunds,
           SUM(total_minor) AS net, SUM(discount_minor) AS discount, SUM(tax_minor) AS tax ${base}`
      )
      .get(params) as { sales: number | null; returns: number | null; gross: number | null; refunds: number | null; net: number | null; discount: number | null; tax: number | null };
    const byMethod = db
      .prepare(`SELECT p.method, SUM(p.amount_minor) AS net FROM payment p JOIN sale s ON s.id = p.sale_id WHERE s.tenant_id = @tenantId AND s.branch_id = @branchId AND s.status='completed' AND s.created_at >= @from AND s.created_at < @to GROUP BY p.method ORDER BY p.method`)
      .all(params) as { method: string; net: number }[];
    const topProducts = db
      .prepare(`SELECT l.product_id, l.label, SUM(l.qty_milli * CASE WHEN s.kind='return' THEN -1 ELSE 1 END) AS qty, SUM(l.net_minor) AS net FROM sale_line l JOIN sale s ON s.id = l.sale_id WHERE s.tenant_id = @tenantId AND s.branch_id = @branchId AND s.status='completed' AND s.created_at >= @from AND s.created_at < @to GROUP BY l.product_id ORDER BY net DESC LIMIT 10`)
      .all(params) as { product_id: string; label: string; qty: number; net: number }[];
    const byHour = db
      .prepare(`SELECT CAST(strftime('%H', s.created_at, '+' || s.device_offset_min || ' minutes') AS INTEGER) AS hour, COUNT(*) AS n, SUM(s.total_minor) AS net ${base} AND s.kind='sale' GROUP BY hour ORDER BY hour`)
      .all(params) as { hour: number; n: number; net: number }[];
    return {
      from: range.from,
      to: range.to,
      salesCount: agg.sales ?? 0,
      returnsCount: agg.returns ?? 0,
      grossSalesMinor: agg.gross ?? 0,
      refundsMinor: agg.refunds ?? 0,
      netRevenueMinor: agg.net ?? 0,
      discountMinor: agg.discount ?? 0,
      taxMinor: agg.tax ?? 0,
      byMethod: byMethod.map((m) => ({ method: m.method, netMinor: m.net })),
      topProducts: topProducts.map((t) => ({ productId: t.product_id, label: t.label, qtyMilli: t.qty, netMinor: t.net })),
      byHour: byHour.map((h) => ({ hour: h.hour, salesCount: h.n, netMinor: h.net }))
    };
  }
}
