import { z } from "zod";
import { DomainError, requirePermission, type Promotion } from "@thunder/domain";
import { audit, iso, newId, type EngineActor, type EngineDeps } from "./context.js";

/**
 * Promotions automatiques (prix promo, %, X achetés = Y offerts, lot à prix fixe).
 * Gérées avec le droit catalog.edit ; appliquées par le moteur à l'encaissement (sales.complete).
 */
export const promotionUpsertSchema = z
  .object({
    id: z.string().uuid().optional(),
    name: z.string().trim().min(2).max(80),
    kind: z.enum(["percent", "price", "buy_get", "bundle"]),
    value: z.number().int().min(0).default(0),
    qtyA: z.number().int().min(1).max(100).nullable().default(null),
    qtyB: z.number().int().min(1).max(100).nullable().default(null),
    productIds: z.array(z.string().uuid()).max(500).default([]),
    categoryIds: z.array(z.string().uuid()).max(100).default([]),
    startsAt: z.string().datetime().nullable().default(null),
    endsAt: z.string().datetime().nullable().default(null),
    isActive: z.boolean().default(true)
  })
  .superRefine((p, ctx) => {
    if (p.productIds.length + p.categoryIds.length === 0) ctx.addIssue({ code: "custom", message: "choisir au moins un article ou une catégorie" });
    if (p.kind === "percent" && (p.value < 1 || p.value > 10_000)) ctx.addIssue({ code: "custom", message: "remise entre 0,01 % et 100 %" });
    if (p.kind === "price" && p.value < 1) ctx.addIssue({ code: "custom", message: "indiquer le prix promotionnel" });
    if (p.kind === "buy_get" && (!p.qtyA || !p.qtyB)) ctx.addIssue({ code: "custom", message: "indiquer combien d'articles achetés et offerts" });
    if (p.kind === "bundle" && (!p.qtyA || p.qtyA < 2 || p.value < 1)) ctx.addIssue({ code: "custom", message: "indiquer la quantité du lot (2 ou plus) et son prix" });
    if (p.startsAt && p.endsAt && p.endsAt <= p.startsAt) ctx.addIssue({ code: "custom", message: "la fin doit être après le début" });
  });

interface Row {
  id: string;
  name: string;
  kind: Promotion["kind"];
  value: number;
  qty_a: number | null;
  qty_b: number | null;
  starts_at: string | null;
  ends_at: string | null;
  is_active: number;
}

export class PromotionService {
  constructor(private readonly deps: EngineDeps) {}

  /** Toutes les promotions (écran de gestion). */
  list(actor: EngineActor): Promotion[] {
    requirePermission(actor, "catalog.view");
    const rows = this.deps.db.prepare("SELECT * FROM promotion WHERE tenant_id = ? ORDER BY is_active DESC, created_at DESC").all(actor.tenantId) as Row[];
    return rows.map((r) => this.toView(actor.tenantId, r));
  }

  /** Promotions en vigueur maintenant (utilisées à l'encaissement et pour l'aperçu en caisse). */
  live(actor: EngineActor): Promotion[] {
    requirePermission(actor, "catalog.view");
    return this.liveFor(actor.tenantId);
  }

  liveFor(tenantId: string): Promotion[] {
    const now = iso(this.deps.clock);
    const rows = this.deps.db
      .prepare("SELECT * FROM promotion WHERE tenant_id = ? AND is_active = 1 AND (starts_at IS NULL OR starts_at <= ?) AND (ends_at IS NULL OR ends_at > ?)")
      .all(tenantId, now, now) as Row[];
    return rows.map((r) => this.toView(tenantId, r));
  }

  upsert(actor: EngineActor, input: unknown): Promotion {
    requirePermission(actor, "catalog.edit");
    const parsed = promotionUpsertSchema.safeParse(input);
    if (!parsed.success) throw new DomainError("VALIDATION", parsed.error.issues.map((i) => i.message).join(" ; "));
    const p = parsed.data;
    const db = this.deps.db;
    const now = iso(this.deps.clock);
    const id = p.id ?? newId();
    db.transaction(() => {
      if (p.id) {
        const exists = db.prepare("SELECT 1 FROM promotion WHERE id = ? AND tenant_id = ?").get(p.id, actor.tenantId);
        if (!exists) throw new DomainError("NOT_FOUND", "promotion introuvable");
        db.prepare("UPDATE promotion SET name = ?, kind = ?, value = ?, qty_a = ?, qty_b = ?, starts_at = ?, ends_at = ?, is_active = ?, updated_at = ? WHERE id = ?").run(
          p.name, p.kind, p.value, p.qtyA, p.qtyB, p.startsAt, p.endsAt, p.isActive ? 1 : 0, now, id
        );
        db.prepare("DELETE FROM promotion_target WHERE promotion_id = ?").run(id);
      } else {
        db.prepare("INSERT INTO promotion (id, tenant_id, name, kind, value, qty_a, qty_b, starts_at, ends_at, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
          id, actor.tenantId, p.name, p.kind, p.value, p.qtyA, p.qtyB, p.startsAt, p.endsAt, p.isActive ? 1 : 0, now, now
        );
      }
      const ins = db.prepare("INSERT INTO promotion_target (promotion_id, product_id, category_id) VALUES (?, ?, ?)");
      for (const pid of new Set(p.productIds)) ins.run(id, pid, null);
      for (const cid of new Set(p.categoryIds)) ins.run(id, null, cid);
      audit(this.deps, actor, p.id ? "promotion.updated" : "promotion.created", "promotion", id, { name: p.name, kind: p.kind, value: p.value, active: p.isActive });
    })();
    return this.toView(actor.tenantId, db.prepare("SELECT * FROM promotion WHERE id = ?").get(id) as Row);
  }

  remove(actor: EngineActor, id: string): void {
    requirePermission(actor, "catalog.edit");
    const r = this.deps.db.prepare("DELETE FROM promotion WHERE id = ? AND tenant_id = ?").run(id, actor.tenantId);
    if (r.changes === 0) throw new DomainError("NOT_FOUND", "promotion introuvable");
    audit(this.deps, actor, "promotion.deleted", "promotion", id, {});
  }

  private toView(tenantId: string, r: Row): Promotion {
    const targets = this.deps.db.prepare("SELECT product_id, category_id FROM promotion_target WHERE promotion_id = ?").all(r.id) as { product_id: string | null; category_id: string | null }[];
    void tenantId;
    return {
      id: r.id,
      name: r.name,
      kind: r.kind,
      value: r.value,
      qtyA: r.qty_a,
      qtyB: r.qty_b,
      productIds: targets.filter((t) => t.product_id).map((t) => t.product_id!),
      categoryIds: targets.filter((t) => t.category_id).map((t) => t.category_id!),
      startsAt: r.starts_at,
      endsAt: r.ends_at,
      isActive: r.is_active === 1
    };
  }
}
