import { requirePermission } from "@thunder/domain";
import { stockAdjustCommandSchema } from "@thunder/contracts";
import { audit, enqueueOutbox, iso, newId, notFound, type EngineActor, type EngineDeps } from "./context.js";

export interface StockLevelView {
  productId: string;
  name: string;
  sku: string | null;
  unit: string;
  qtyMilli: number;
  thresholdMilli: number | null;
  belowThreshold: boolean;
}

export class StockService {
  constructor(private readonly deps: EngineDeps) {}

  levels(actor: EngineActor, opts: { lowOnly?: boolean } = {}): StockLevelView[] {
    requirePermission(actor, "stock.view");
    const rows = this.deps.db
      .prepare(
        `SELECT p.id, p.name, p.sku, p.unit, p.stock_threshold_milli, COALESCE(sl.qty_milli, 0) AS qty
         FROM product p LEFT JOIN stock_level sl ON sl.product_id = p.id AND sl.branch_id = @branchId
         WHERE p.tenant_id = @tenantId AND p.is_active = 1 AND p.track_stock = 1 ORDER BY p.name`
      )
      .all({ tenantId: actor.tenantId, branchId: actor.branchId }) as { id: string; name: string; sku: string | null; unit: string; stock_threshold_milli: number | null; qty: number }[];
    const views = rows.map((r) => ({
      productId: r.id,
      name: r.name,
      sku: r.sku,
      unit: r.unit,
      qtyMilli: r.qty,
      thresholdMilli: r.stock_threshold_milli,
      belowThreshold: r.stock_threshold_milli !== null ? r.qty <= r.stock_threshold_milli : r.qty < 0
    }));
    return opts.lowOnly ? views.filter((v) => v.belowThreshold) : views;
  }

  movements(actor: EngineActor, productId: string, limit = 100): { id: string; qtyMilli: number; kind: string; reason: string | null; refType: string | null; refId: string | null; userName: string; createdAt: string }[] {
    requirePermission(actor, "stock.view");
    const rows = this.deps.db
      .prepare(
        `SELECT m.id, m.qty_milli, m.kind, m.reason, m.ref_type, m.ref_id, m.created_at, u.display_name FROM stock_movement m JOIN user u ON u.id = m.user_id
         WHERE m.tenant_id = ? AND m.branch_id = ? AND m.product_id = ? ORDER BY m.created_at DESC LIMIT ?`
      )
      .all(actor.tenantId, actor.branchId, productId, limit) as { id: string; qty_milli: number; kind: string; reason: string | null; ref_type: string | null; ref_id: string | null; created_at: string; display_name: string }[];
    return rows.map((r) => ({ id: r.id, qtyMilli: r.qty_milli, kind: r.kind, reason: r.reason, refType: r.ref_type, refId: r.ref_id, userName: r.display_name, createdAt: r.created_at }));
  }

  /** Entrée, correction motivée, perte ou inventaire : mouvement tracé, jamais une écriture directe du stock. */
  adjust(actor: EngineActor, input: unknown): { movementId: string; qtyMilli: number } {
    requirePermission(actor, "stock.adjust");
    const cmd = stockAdjustCommandSchema.parse(input);
    const product = this.deps.db.prepare("SELECT id, track_stock FROM product WHERE id = ? AND tenant_id = ?").get(cmd.productId, actor.tenantId) as { id: string; track_stock: number } | undefined;
    if (!product) throw notFound("produit", cmd.productId);
    const id = newId();
    this.deps.db.transaction(() => {
      this.deps.db
        .prepare(`INSERT INTO stock_movement (id, tenant_id, branch_id, product_id, qty_milli, kind, ref_type, ref_id, reason, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, 'manual', NULL, ?, ?, ?)`)
        .run(id, actor.tenantId, actor.branchId, cmd.productId, cmd.qtyMilli, cmd.kind, cmd.reason, actor.userId, iso(this.deps.clock));
      audit(this.deps, actor, `stock.${cmd.kind}`, "product", cmd.productId, { qtyMilli: cmd.qtyMilli, reason: cmd.reason });
      enqueueOutbox(this.deps, actor, "stock.adjusted", { movementId: id, productId: cmd.productId, qtyMilli: cmd.qtyMilli, kind: cmd.kind });
    })();
    const level = this.deps.db.prepare("SELECT COALESCE(SUM(qty_milli),0) AS q FROM stock_movement WHERE product_id = ? AND branch_id = ?").get(cmd.productId, actor.branchId) as { q: number };
    return { movementId: id, qtyMilli: level.q };
  }
}
