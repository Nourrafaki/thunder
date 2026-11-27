import {
  assertDiscountAllowed,
  bestPromotion,
  computeSale,
  divRound,
  DomainError,
  requirePermission,
  settlePayments,
  type SaleLineInput
} from "@thunder/domain";
import { completeSaleCommandSchema, holdCartCommandSchema, returnSaleCommandSchema, type CompleteSaleCommand } from "@thunder/contracts";
import type { ReceiptData, ReceiptTemplate } from "@thunder/printing";
import { audit, deviceOffsetMin, enqueueOutbox, iso, newId, notFound, type EngineActor, type EngineDeps } from "./context.js";
import type { CashService } from "./cash.js";
import type { SettingsService } from "./settings.js";
import type { ReceiptService } from "./receipts.js";
import { PromotionService } from "./promotions.js";

export interface SaleLineView {
  id: string;
  lineNo: number;
  productId: string;
  label: string;
  qtyMilli: number;
  unitPriceMinor: number;
  discountMinor: number;
  netMinor: number;
  taxMinor: number;
  performerEmployeeId: string | null;
  performerName: string | null;
  originalLineId: string | null;
  /** Pour une vente : quantité déjà retournée. */
  returnedQtyMilli: number;
}

export interface SaleView {
  id: string;
  number: string;
  kind: "sale" | "return";
  status: "completed" | "voided";
  paymentStatus: string;
  printStatus: string;
  createdAt: string;
  cashierUserId: string;
  cashierName: string;
  cashSessionId: string | null;
  originalSaleId: string | null;
  originalNumber: string | null;
  reason: string | null;
  note: string | null;
  totals: { grossMinor: number; discountMinor: number; ticketDiscountMinor: number; taxMinor: number; totalExclTaxMinor: number; totalMinor: number };
  paidMinor: number;
  changeMinor: number;
  lines: SaleLineView[];
  payments: { id: string; method: string; amountMinor: number; reference: string | null }[];
}

interface SaleRow {
  id: string;
  number: string;
  kind: "sale" | "return";
  status: "completed" | "voided";
  payment_status: string;
  print_status: string;
  created_at: string;
  cashier_user_id: string;
  cashier_name: string;
  cash_session_id: string | null;
  original_sale_id: string | null;
  original_number: string | null;
  reason: string | null;
  note: string | null;
  gross_minor: number;
  discount_minor: number;
  ticket_discount_minor: number;
  tax_minor: number;
  total_excl_tax_minor: number;
  total_minor: number;
  paid_minor: number;
  change_minor: number;
  terminal_name: string;
}

const SELECT_SALE = `
  SELECT s.*, u.display_name AS cashier_name, o.number AS original_number, t.name AS terminal_name
  FROM sale s JOIN user u ON u.id = s.cashier_user_id LEFT JOIN sale o ON o.id = s.original_sale_id JOIN terminal t ON t.id = s.terminal_id
  WHERE s.tenant_id = @tenantId`;

export class SalesService {
  constructor(
    private readonly deps: EngineDeps,
    private readonly cash: CashService,
    private readonly settings: SettingsService,
    private readonly receipts: ReceiptService
  ) {}

  get(actor: EngineActor, saleId: string): SaleView {
    const row = this.deps.db.prepare(`${SELECT_SALE} AND s.id = @id`).get({ tenantId: actor.tenantId, id: saleId }) as SaleRow | undefined;
    if (!row) throw notFound("vente", saleId);
    return this.toView(row);
  }

  list(actor: EngineActor, opts: { from?: string; to?: string; limit?: number; sessionId?: string; query?: string } = {}): SaleView[] {
    const params: Record<string, unknown> = { tenantId: actor.tenantId, limit: opts.limit ?? 100 };
    let sql = SELECT_SALE;
    if (opts.from) {
      sql += " AND s.created_at >= @from";
      params.from = opts.from;
    }
    if (opts.to) {
      sql += " AND s.created_at < @to";
      params.to = opts.to;
    }
    if (opts.sessionId) {
      sql += " AND s.cash_session_id = @sessionId";
      params.sessionId = opts.sessionId;
    }
    if (opts.query) {
      sql += " AND s.number LIKE @q";
      params.q = `%${opts.query.trim()}%`;
    }
    sql += " ORDER BY s.created_at DESC LIMIT @limit";
    return (this.deps.db.prepare(sql).all(params) as SaleRow[]).map((r) => this.toView(r));
  }

  private toView(row: SaleRow): SaleView {
    const db = this.deps.db;
    const lines = db
      .prepare(
        `SELECT l.*, e.display_name AS performer_name,
           (SELECT COALESCE(SUM(r.qty_milli), 0) FROM sale_line r JOIN sale rs ON rs.id = r.sale_id WHERE r.original_line_id = l.id AND rs.status = 'completed') AS returned_qty
         FROM sale_line l LEFT JOIN employee e ON e.id = l.performer_employee_id WHERE l.sale_id = ? ORDER BY l.line_no`
      )
      .all(row.id) as {
      id: string; line_no: number; product_id: string; label: string; qty_milli: number; unit_price_minor: number; discount_minor: number; net_minor: number; tax_minor: number;
      performer_employee_id: string | null; performer_name: string | null; original_line_id: string | null; returned_qty: number;
    }[];
    const payments = db.prepare(`SELECT id, method, amount_minor, reference FROM payment WHERE sale_id = ? ORDER BY created_at`).all(row.id) as {
      id: string; method: string; amount_minor: number; reference: string | null;
    }[];
    return {
      id: row.id,
      number: row.number,
      kind: row.kind,
      status: row.status,
      paymentStatus: row.payment_status,
      printStatus: row.print_status,
      createdAt: row.created_at,
      cashierUserId: row.cashier_user_id,
      cashierName: row.cashier_name,
      cashSessionId: row.cash_session_id,
      originalSaleId: row.original_sale_id,
      originalNumber: row.original_number,
      reason: row.reason,
      note: row.note,
      totals: {
        grossMinor: row.gross_minor,
        discountMinor: row.discount_minor,
        ticketDiscountMinor: row.ticket_discount_minor,
        taxMinor: row.tax_minor,
        totalExclTaxMinor: row.total_excl_tax_minor,
        totalMinor: row.total_minor
      },
      paidMinor: row.paid_minor,
      changeMinor: row.change_minor,
      lines: lines.map((l) => ({
        id: l.id,
        lineNo: l.line_no,
        productId: l.product_id,
        label: l.label,
        qtyMilli: l.qty_milli,
        unitPriceMinor: l.unit_price_minor,
        discountMinor: l.discount_minor,
        netMinor: l.net_minor,
        taxMinor: l.tax_minor,
        performerEmployeeId: l.performer_employee_id,
        performerName: l.performer_name,
        originalLineId: l.original_line_id,
        returnedQtyMilli: l.returned_qty
      })),
      payments: payments.map((p) => ({ id: p.id, method: p.method, amountMinor: p.amount_minor, reference: p.reference }))
    };
  }

  private nextNumber(actor: EngineActor): string {
    const db = this.deps.db;
    db.prepare("UPDATE terminal SET receipt_sequence = receipt_sequence + 1 WHERE id = ?").run(actor.terminalId);
    const row = db
      .prepare("SELECT t.receipt_sequence AS seq, t.code AS tcode, b.code AS bcode FROM terminal t JOIN branch b ON b.id = t.branch_id WHERE t.id = ?")
      .get(actor.terminalId) as { seq: number; tcode: string; bcode: string };
    return `${row.bcode}-${row.tcode}-${String(row.seq).padStart(6, "0")}`;
  }

  /**
   * Valide une vente : prix et taxes relus depuis le catalogue (jamais depuis le client),
   * droits de remise vérifiés dans le moteur, session de caisse ouverte obligatoire,
   * écriture atomique de la vente, des lignes, des paiements, des mouvements de stock,
   * de l'événement de synchronisation et du travail d'impression (§7 règle 1).
   * Clé d'idempotence : une commande rejouée renvoie la vente existante sans double effet.
   */
  private promoService: PromotionService | null = null;
  private livePromotions(tenantId: string) {
    this.promoService ??= new PromotionService(this.deps);
    return this.promoService.liveFor(tenantId);
  }

  complete(actor: EngineActor, input: unknown): { sale: SaleView; replayed: boolean } {
    requirePermission(actor, "sale.create");
    const cmd: CompleteSaleCommand = completeSaleCommandSchema.parse(input);
    const db = this.deps.db;

    const existing = db.prepare("SELECT id FROM sale WHERE tenant_id = ? AND idempotency_key = ?").get(actor.tenantId, cmd.idempotencyKey) as { id: string } | undefined;
    if (existing) return { sale: this.get(actor, existing.id), replayed: true };

    const session = this.cash.requireOpenSession(actor);

    // Promotions en vigueur : appliquées par le moteur, jamais reprises de l'écran ; une remise manuelle les remplace.
    const promos = this.livePromotions(actor.tenantId);
    const nowIso = iso(this.deps.clock);
    const lineInputs: SaleLineInput[] = cmd.lines.map((l) => {
      const p = db
        .prepare("SELECT id, name, price_minor, tax_rate_bp, price_includes_tax, is_active, kind, track_stock, category_id FROM product WHERE id = ? AND tenant_id = ?")
        .get(l.productId, actor.tenantId) as { id: string; name: string; price_minor: number; tax_rate_bp: number; price_includes_tax: number; is_active: number; kind: string; track_stock: number; category_id: string | null } | undefined;
      if (!p) throw notFound("produit", l.productId);
      if (p.is_active !== 1) throw new DomainError("PRODUCT_INACTIVE", `produit désactivé : ${p.name}`, { productId: p.id });
      const gross = divRound(p.price_minor * l.qtyMilli, 1000);
      if (l.discount) {
        const effectiveBp = l.discount.kind === "percent" ? l.discount.value : gross > 0 ? Math.ceil((l.discount.value * 10_000) / gross) : 0;
        assertDiscountAllowed(actor, "line", effectiveBp);
      }
      const performer = l.performerEmployeeId === undefined ? actor.employeeId : l.performerEmployeeId;
      const promo = l.discount ? null : bestPromotion(promos, { productId: p.id, categoryId: p.category_id, qtyMilli: l.qtyMilli, unitPriceMinor: p.price_minor }, nowIso);
      const discount = l.discount ?? (promo ? { kind: "fixed" as const, value: promo.discountMinor, reason: `Promo : ${promo.promotion.name}` } : undefined);
      return {
        productId: p.id,
        label: p.name,
        qtyMilli: l.qtyMilli,
        unitPriceMinor: p.price_minor,
        taxRateBp: p.tax_rate_bp,
        priceIncludesTax: p.price_includes_tax === 1,
        ...(discount ? { discount } : {}),
        performerEmployeeId: performer,
        ...(l.shares ? { shares: l.shares } : {})
      };
    });

    if (cmd.ticketDiscount) {
      const preview = computeSale(lineInputs);
      const base = preview.totals.totalMinor;
      const effectiveBp = cmd.ticketDiscount.kind === "percent" ? cmd.ticketDiscount.value : base > 0 ? Math.ceil((cmd.ticketDiscount.value * 10_000) / base) : 0;
      assertDiscountAllowed(actor, "ticket", effectiveBp);
    }
    const computed = computeSale(lineInputs, cmd.ticketDiscount);
    const settlement = settlePayments(computed.totals.totalMinor, cmd.payments);
    if (settlement.status !== "paid") {
      throw new DomainError("INVALID_PAYMENT", "paiement incomplet : le montant reçu est inférieur au total", {
        totalMinor: computed.totals.totalMinor,
        paidMinor: settlement.paidMinor
      });
    }

    const saleId = newId();
    const now = iso(this.deps.clock);
    db.transaction(() => {
      const number = this.nextNumber(actor);
      db.prepare(
        `INSERT INTO sale (id, tenant_id, branch_id, terminal_id, cash_session_id, number, kind, original_sale_id, idempotency_key, status, payment_status, print_status,
           gross_minor, discount_minor, ticket_discount_minor, ticket_discount_reason, tax_minor, total_excl_tax_minor, total_minor, paid_minor, change_minor,
           cashier_user_id, customer_id, note, created_at, device_offset_min)
         VALUES (?, ?, ?, ?, ?, ?, 'sale', NULL, ?, 'completed', 'paid', 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        saleId, actor.tenantId, actor.branchId, actor.terminalId, session.id, number, cmd.idempotencyKey,
        computed.totals.grossMinor, computed.totals.discountMinor, computed.totals.ticketDiscountMinor, cmd.ticketDiscount?.reason ?? null,
        computed.totals.taxMinor, computed.totals.totalExclTaxMinor, computed.totals.totalMinor, settlement.paidMinor - settlement.changeMinor, settlement.changeMinor,
        actor.userId, cmd.customerId ?? null, cmd.note ?? null, now, deviceOffsetMin(this.deps.clock)
      );
      const insLine = db.prepare(
        `INSERT INTO sale_line (id, tenant_id, sale_id, line_no, product_id, original_line_id, label, qty_milli, unit_price_minor, tax_rate_bp, price_includes_tax,
           discount_bp, discount_minor, discount_reason, gross_minor, net_minor, tax_minor, net_excl_tax_minor, performer_employee_id)
         VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      const insShare = db.prepare("INSERT INTO sale_line_share (sale_line_id, employee_id, share_bp) VALUES (?, ?, ?)");
      const insStock = db.prepare(
        `INSERT INTO stock_movement (id, tenant_id, branch_id, product_id, qty_milli, kind, ref_type, ref_id, reason, user_id, created_at) VALUES (?, ?, ?, ?, ?, 'sale', 'sale', ?, NULL, ?, ?)`
      );
      computed.lines.forEach((l, i) => {
        const lineId = newId();
        const src = lineInputs[i]!;
        insLine.run(
          lineId, actor.tenantId, saleId, i + 1, l.productId, l.label, l.qtyMilli, l.unitPriceMinor, l.taxRateBp, l.priceIncludesTax ? 1 : 0,
          src.discount?.kind === "percent" ? src.discount.value : null, l.discountMinor, src.discount?.reason ?? null,
          l.grossMinor, l.netMinor, l.taxMinor, l.netExclTaxMinor, l.performerEmployeeId
        );
        for (const s of l.shares) insShare.run(lineId, s.employeeId, s.shareBp);
        const track = db.prepare("SELECT track_stock FROM product WHERE id = ?").get(l.productId) as { track_stock: number };
        if (track.track_stock === 1) insStock.run(newId(), actor.tenantId, actor.branchId, l.productId, -l.qtyMilli, saleId, actor.userId, now);
      });
      // Les paiements enregistrés sont les montants appliqués à la vente ; le rendu espèces est déduit du paiement espèces.
      let changeLeft = settlement.changeMinor;
      const insPay = db.prepare(
        `INSERT INTO payment (id, tenant_id, sale_id, cash_session_id, method, amount_minor, status, reference, cashier_user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, 'recorded', ?, ?, ?)`
      );
      for (const p of cmd.payments) {
        let amount = p.amountMinor;
        if (p.method === "cash" && changeLeft > 0) {
          const deduct = Math.min(changeLeft, amount);
          amount -= deduct;
          changeLeft -= deduct;
        }
        if (amount > 0) insPay.run(newId(), actor.tenantId, saleId, session.id, p.method, amount, p.reference ?? null, actor.userId, now);
      }
      if (cmd.heldCartId) db.prepare("DELETE FROM held_cart WHERE id = ? AND tenant_id = ?").run(cmd.heldCartId, actor.tenantId);
      this.enqueuePrintJob(actor, saleId, false);
      enqueueOutbox(this.deps, actor, "sale.completed", { saleId, number, totals: computed.totals, idempotencyKey: cmd.idempotencyKey });
      audit(this.deps, actor, "sale.completed", "sale", saleId, { number, totalMinor: computed.totals.totalMinor, discountMinor: computed.totals.discountMinor });
    })();
    return { sale: this.get(actor, saleId), replayed: false };
  }

  /**
   * Retour partiel ou total : document compensateur lié à l'original (§5.3),
   * montants proportionnels aux quantités, dernière quantité = reste exact (aucun centime perdu),
   * remboursement attribué au caissier courant, chiffre d'affaires corrigé pour le réalisateur initial.
   */
  returnSale(actor: EngineActor, input: unknown): { sale: SaleView; replayed: boolean } {
    requirePermission(actor, "sale.return");
    const cmd = returnSaleCommandSchema.parse(input);
    const db = this.deps.db;
    const existing = db.prepare("SELECT id FROM sale WHERE tenant_id = ? AND idempotency_key = ?").get(actor.tenantId, cmd.idempotencyKey) as { id: string } | undefined;
    if (existing) return { sale: this.get(actor, existing.id), replayed: true };

    const original = this.get(actor, cmd.originalSaleId);
    if (original.kind !== "sale" || original.status !== "completed") throw new DomainError("VALIDATION", "seule une vente validée peut faire l'objet d'un retour");
    const session = this.cash.requireOpenSession(actor);

    type RetLine = { orig: SaleLineView; qty: number; net: number; tax: number; gross: number; discount: number; shares: { employeeId: string; shareBp: number }[] };
    const retLines: RetLine[] = cmd.lines.map((rl) => {
      const orig = original.lines.find((l) => l.id === rl.saleLineId);
      if (!orig) throw notFound("ligne de vente", rl.saleLineId);
      const remaining = orig.qtyMilli - orig.returnedQtyMilli;
      if (rl.qtyMilli > remaining) {
        throw new DomainError("RETURN_EXCEEDS_SOLD", `quantité retournée supérieure au reste vendu pour « ${orig.label} »`, { remaining, requested: rl.qtyMilli });
      }
      const alreadyNet = (db.prepare(`SELECT COALESCE(SUM(-net_minor),0) AS v FROM sale_line WHERE original_line_id = ?`).get(orig.id) as { v: number }).v;
      const alreadyTax = (db.prepare(`SELECT COALESCE(SUM(-tax_minor),0) AS v FROM sale_line WHERE original_line_id = ?`).get(orig.id) as { v: number }).v;
      const full = rl.qtyMilli === remaining;
      const net = full ? orig.netMinor - alreadyNet : divRound(orig.netMinor * rl.qtyMilli, orig.qtyMilli);
      const tax = full ? orig.taxMinor - alreadyTax : divRound(orig.taxMinor * rl.qtyMilli, orig.qtyMilli);
      const gross = divRound(orig.unitPriceMinor * rl.qtyMilli, 1000);
      const shares = db.prepare("SELECT employee_id, share_bp FROM sale_line_share WHERE sale_line_id = ?").all(orig.id) as { employee_id: string; share_bp: number }[];
      return { orig, qty: rl.qtyMilli, net, tax, gross, discount: gross - net, shares: shares.map((s) => ({ employeeId: s.employee_id, shareBp: s.share_bp })) };
    });
    const totalNet = retLines.reduce((a, l) => a + l.net, 0);
    const totalTax = retLines.reduce((a, l) => a + l.tax, 0);
    const totalGross = retLines.reduce((a, l) => a + l.gross, 0);

    const returnId = newId();
    const now = iso(this.deps.clock);
    db.transaction(() => {
      const number = this.nextNumber(actor);
      db.prepare(
        `INSERT INTO sale (id, tenant_id, branch_id, terminal_id, cash_session_id, number, kind, original_sale_id, idempotency_key, status, payment_status, print_status,
           gross_minor, discount_minor, ticket_discount_minor, tax_minor, total_excl_tax_minor, total_minor, paid_minor, change_minor, cashier_user_id, reason, created_at, device_offset_min)
         VALUES (?, ?, ?, ?, ?, ?, 'return', ?, ?, 'completed', 'refunded', 'pending', ?, ?, 0, ?, ?, ?, ?, 0, ?, ?, ?, ?)`
      ).run(
        returnId, actor.tenantId, actor.branchId, actor.terminalId, session.id, number, original.id, cmd.idempotencyKey,
        -totalGross, -(totalGross - totalNet), -totalTax, -(totalNet - totalTax), -totalNet, -totalNet, actor.userId, cmd.reason, now, deviceOffsetMin(this.deps.clock)
      );
      const insLine = db.prepare(
        `INSERT INTO sale_line (id, tenant_id, sale_id, line_no, product_id, original_line_id, label, qty_milli, unit_price_minor, tax_rate_bp, price_includes_tax,
           discount_bp, discount_minor, discount_reason, gross_minor, net_minor, tax_minor, net_excl_tax_minor, performer_employee_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NULL, ?, NULL, ?, ?, ?, ?, ?)`
      );
      const insShare = db.prepare("INSERT INTO sale_line_share (sale_line_id, employee_id, share_bp) VALUES (?, ?, ?)");
      const insStock = db.prepare(
        `INSERT INTO stock_movement (id, tenant_id, branch_id, product_id, qty_milli, kind, ref_type, ref_id, reason, user_id, created_at) VALUES (?, ?, ?, ?, ?, 'return', 'sale', ?, ?, ?, ?)`
      );
      retLines.forEach((l, i) => {
        const lineId = newId();
        const taxRate = (db.prepare("SELECT tax_rate_bp FROM sale_line WHERE id = ?").get(l.orig.id) as { tax_rate_bp: number }).tax_rate_bp;
        insLine.run(lineId, actor.tenantId, returnId, i + 1, l.orig.productId, l.orig.id, l.orig.label, l.qty, l.orig.unitPriceMinor, taxRate, -l.discount, -l.gross, -l.net, -l.tax, -(l.net - l.tax), l.orig.performerEmployeeId);
        for (const s of l.shares) insShare.run(lineId, s.employeeId, s.shareBp);
        const track = db.prepare("SELECT track_stock FROM product WHERE id = ?").get(l.orig.productId) as { track_stock: number };
        if (track.track_stock === 1) insStock.run(newId(), actor.tenantId, actor.branchId, l.orig.productId, l.qty, returnId, cmd.reason, actor.userId, now);
      });
      if (totalNet > 0) {
        db.prepare(
          `INSERT INTO payment (id, tenant_id, sale_id, cash_session_id, method, amount_minor, status, reference, cashier_user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, 'recorded', NULL, ?, ?)`
        ).run(newId(), actor.tenantId, returnId, session.id, cmd.refundMethod, -totalNet, actor.userId, now);
      }
      this.enqueuePrintJob(actor, returnId, false);
      enqueueOutbox(this.deps, actor, "sale.returned", { returnId, originalSaleId: original.id, number, refundMinor: totalNet, idempotencyKey: cmd.idempotencyKey });
      audit(this.deps, actor, "sale.returned", "sale", returnId, { originalSaleId: original.id, refundMinor: totalNet, reason: cmd.reason });
    })();
    return { sale: this.get(actor, returnId), replayed: false };
  }

  holdCart(actor: EngineActor, input: unknown): { id: string } {
    requirePermission(actor, "sale.create");
    const cmd = holdCartCommandSchema.parse(input);
    const id = newId();
    this.deps.db
      .prepare("INSERT INTO held_cart (id, tenant_id, terminal_id, user_id, label, cart_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(id, actor.tenantId, actor.terminalId, actor.userId, cmd.label ?? null, JSON.stringify(cmd.cart), iso(this.deps.clock));
    return { id };
  }

  listHeld(actor: EngineActor): { id: string; label: string | null; userName: string; createdAt: string; lineCount: number }[] {
    const rows = this.deps.db
      .prepare("SELECT h.id, h.label, h.cart_json, h.created_at, u.display_name FROM held_cart h JOIN user u ON u.id = h.user_id WHERE h.tenant_id = ? AND h.terminal_id = ? ORDER BY h.created_at")
      .all(actor.tenantId, actor.terminalId) as { id: string; label: string | null; cart_json: string; created_at: string; display_name: string }[];
    return rows.map((r) => ({ id: r.id, label: r.label, userName: r.display_name, createdAt: r.created_at, lineCount: (JSON.parse(r.cart_json) as { lines: unknown[] }).lines.length }));
  }

  takeHeld(actor: EngineActor, id: string): unknown {
    const row = this.deps.db.prepare("SELECT cart_json FROM held_cart WHERE id = ? AND tenant_id = ?").get(id, actor.tenantId) as { cart_json: string } | undefined;
    if (!row) throw notFound("panier en attente", id);
    this.deps.db.prepare("DELETE FROM held_cart WHERE id = ?").run(id);
    return JSON.parse(row.cart_json);
  }

  // --- Impression ---------------------------------------------------------

  receiptData(actor: EngineActor, saleId: string, duplicate: boolean, lang: "fr" | "ar" = "fr"): ReceiptData {
    const sale = this.get(actor, saleId);
    const tenant = this.deps.db.prepare("SELECT currency FROM tenant WHERE id = ?").get(actor.tenantId) as { currency: string };
    const terminal = this.deps.db.prepare("SELECT name FROM terminal WHERE id = ?").get(actor.terminalId) as { name: string };
    const cashPaid = sale.payments.filter((p) => p.method === "cash").reduce((a, p) => a + p.amountMinor, 0);
    const payments = sale.payments.map((p) => ({ method: p.method, amountMinor: p.method === "cash" && sale.kind === "sale" ? cashPaid + sale.changeMinor : p.amountMinor }));
    return {
      number: sale.number,
      kind: sale.kind,
      dateIso: sale.createdAt,
      terminalName: terminal.name,
      cashierName: sale.cashierName,
      currency: tenant.currency,
      lines: sale.lines.map((l) => ({ label: l.label, qtyMilli: l.qtyMilli, unitPriceMinor: l.unitPriceMinor, netMinor: l.netMinor, discountMinor: l.discountMinor, performerName: l.performerName })),
      totals: { grossMinor: sale.totals.grossMinor, discountMinor: sale.totals.discountMinor, taxMinor: sale.totals.taxMinor, totalMinor: sale.totals.totalMinor },
      payments,
      changeMinor: sale.changeMinor,
      isDuplicate: duplicate,
      originalNumber: sale.originalNumber,
      lang
    };
  }

  /** Modèle en service (versionné) ; voir ReceiptService. */
  activeTemplate(actor: EngineActor): ReceiptTemplate {
    return this.receipts.activeTemplate(actor);
  }

  private enqueuePrintJob(actor: EngineActor, saleId: string, duplicate: boolean): string {
    const id = newId();
    const now = iso(this.deps.clock);
    // Modèle, largeur et langue sont figés au premier ticket de la vente : un duplicata reproduit
    // l'original (§5.5 : aucun nouveau contenu appliqué silencieusement à un ancien ticket).
    const original = duplicate
      ? (this.deps.db
          .prepare("SELECT payload_json FROM print_job WHERE sale_id = ? AND tenant_id = ? AND is_duplicate = 0 ORDER BY created_at, rowid LIMIT 1")
          .get(saleId, actor.tenantId) as { payload_json: string } | undefined)
      : undefined;
    const originalPayload = original ? (JSON.parse(original.payload_json) as { data: ReceiptData; template: ReceiptTemplate }) : null;
    const template = originalPayload?.template ?? this.activeTemplate(actor);
    const lang = originalPayload?.data.lang ?? this.settings.printer(actor).receiptLang;
    const payload = this.receiptData(actor, saleId, duplicate, lang);
    this.deps.db
      .prepare(
        `INSERT INTO print_job (id, tenant_id, terminal_id, sale_id, kind, is_duplicate, template_version, payload_json, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'receipt', ?, ?, ?, 'pending', ?, ?)`
      )
      .run(id, actor.tenantId, actor.terminalId, saleId, duplicate ? 1 : 0, template.version, JSON.stringify({ data: payload, template }), now, now);
    return id;
  }

  /** Réimpression identifiée comme duplicata ; ne recrée jamais la vente (§5.5). */
  reprint(actor: EngineActor, saleId: string): { printJobId: string } {
    requirePermission(actor, "sale.reprint");
    this.get(actor, saleId);
    const printJobId = this.enqueuePrintJob(actor, saleId, true);
    audit(this.deps, actor, "sale.reprinted", "sale", saleId, { printJobId });
    return { printJobId };
  }

  pendingPrintJobs(actor: EngineActor): { id: string; saleId: string | null; isDuplicate: boolean; attempts: number; lastError: string | null; payload: { data: ReceiptData; template: ReceiptTemplate } }[] {
    const rows = this.deps.db
      .prepare("SELECT id, sale_id, is_duplicate, attempts, last_error, payload_json FROM print_job WHERE tenant_id = ? AND terminal_id = ? AND status IN ('pending','failed') ORDER BY created_at")
      .all(actor.tenantId, actor.terminalId) as { id: string; sale_id: string | null; is_duplicate: number; attempts: number; last_error: string | null; payload_json: string }[];
    return rows.map((r) => ({ id: r.id, saleId: r.sale_id, isDuplicate: r.is_duplicate === 1, attempts: r.attempts, lastError: r.last_error, payload: JSON.parse(r.payload_json) }));
  }

  getPrintJob(actor: EngineActor, jobId: string): PrintJobView {
    const r = this.deps.db
      .prepare("SELECT id, sale_id, is_duplicate, status, attempts, last_error, payload_json FROM print_job WHERE id = ? AND tenant_id = ?")
      .get(jobId, actor.tenantId) as { id: string; sale_id: string | null; is_duplicate: number; status: string; attempts: number; last_error: string | null; payload_json: string } | undefined;
    if (!r) throw notFound("travail d'impression", jobId);
    return { id: r.id, saleId: r.sale_id, isDuplicate: r.is_duplicate === 1, status: r.status, attempts: r.attempts, lastError: r.last_error, payload: JSON.parse(r.payload_json) };
  }

  /** Dernier travail d'impression d'une vente (celui créé à la validation ou par une réimpression). */
  latestPrintJobFor(actor: EngineActor, saleId: string): PrintJobView | null {
    const r = this.deps.db
      .prepare("SELECT id FROM print_job WHERE sale_id = ? AND tenant_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1")
      .get(saleId, actor.tenantId) as { id: string } | undefined;
    return r ? this.getPrintJob(actor, r.id) : null;
  }

  markPrintJob(actor: EngineActor, jobId: string, result: { ok: true } | { ok: false; error: string }): void {
    const now = iso(this.deps.clock);
    const job = this.deps.db.prepare("SELECT sale_id FROM print_job WHERE id = ? AND tenant_id = ?").get(jobId, actor.tenantId) as { sale_id: string | null } | undefined;
    if (!job) throw notFound("travail d'impression", jobId);
    this.deps.db.transaction(() => {
      this.deps.db
        .prepare("UPDATE print_job SET status = ?, attempts = attempts + 1, last_error = ?, updated_at = ? WHERE id = ?")
        .run(result.ok ? "printed" : "failed", result.ok ? null : result.error, now, jobId);
      if (job.sale_id) this.deps.db.prepare("UPDATE sale SET print_status = ? WHERE id = ?").run(result.ok ? "printed" : "failed", job.sale_id);
    })();
  }
}

export interface PrintJobView {
  id: string;
  saleId: string | null;
  isDuplicate: boolean;
  status: string;
  attempts: number;
  lastError: string | null;
  payload: { data: ReceiptData; template: ReceiptTemplate };
}
