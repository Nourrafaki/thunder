import { DomainError, parseMajorToMinor, requirePermission } from "@thunder/domain";
import { scaleSettingsSchema } from "./settings.js";
import { importRowSchema, productUpsertSchema, type ImportRow, type ProductUpsert } from "@thunder/contracts";
import { audit, iso, newId, normalizeSearch, notFound, type EngineActor, type EngineDeps } from "./context.js";

export interface ProductView {
  id: string;
  sku: string | null;
  name: string;
  nameAr: string | null;
  categoryId: string | null;
  categoryName: string | null;
  unit: string;
  kind: "product" | "service";
  priceMinor: number;
  costMinor: number | null;
  taxRateBp: number;
  priceIncludesTax: boolean;
  trackStock: boolean;
  stockThresholdMilli: number | null;
  stockMilli: number | null;
  isFavorite: boolean;
  isActive: boolean;
  version: number;
  barcodes: string[];
}

interface ProductRow {
  id: string;
  sku: string | null;
  name: string;
  name_ar: string | null;
  category_id: string | null;
  category_name: string | null;
  unit: string;
  kind: "product" | "service";
  price_minor: number;
  cost_minor: number | null;
  tax_rate_bp: number;
  price_includes_tax: number;
  track_stock: number;
  stock_threshold_milli: number | null;
  stock_milli: number | null;
  is_favorite: number;
  is_active: number;
  version: number;
  barcodes: string | null;
}

const SELECT_PRODUCT = `
  SELECT p.*, c.name AS category_name,
    (SELECT SUM(qty_milli) FROM stock_movement sm WHERE sm.product_id = p.id AND sm.branch_id = @branchId) AS stock_milli,
    (SELECT GROUP_CONCAT(b.value, '|') FROM barcode b WHERE b.product_id = p.id) AS barcodes
  FROM product p LEFT JOIN category c ON c.id = p.category_id
  WHERE p.tenant_id = @tenantId`;

export class CatalogService {
  constructor(private readonly deps: EngineDeps) {}

  private toView(r: ProductRow, showCost: boolean): ProductView {
    return {
      id: r.id,
      sku: r.sku,
      name: r.name,
      nameAr: r.name_ar,
      categoryId: r.category_id,
      categoryName: r.category_name,
      unit: r.unit,
      kind: r.kind,
      priceMinor: r.price_minor,
      costMinor: showCost ? r.cost_minor : null,
      taxRateBp: r.tax_rate_bp,
      priceIncludesTax: r.price_includes_tax === 1,
      trackStock: r.track_stock === 1,
      stockThresholdMilli: r.stock_threshold_milli,
      stockMilli: r.track_stock === 1 ? (r.stock_milli ?? 0) : null,
      isFavorite: r.is_favorite === 1,
      isActive: r.is_active === 1,
      version: r.version,
      barcodes: r.barcodes ? r.barcodes.split("|") : []
    };
  }

  get(actor: EngineActor, productId: string): ProductView {
    requirePermission(actor, "catalog.view");
    const row = this.deps.db.prepare(`${SELECT_PRODUCT} AND p.id = @id`).get({ tenantId: actor.tenantId, branchId: actor.branchId, id: productId }) as ProductRow | undefined;
    if (!row) throw notFound("produit", productId);
    return this.toView(row, actor.permissions.has("catalog.view_cost"));
  }

  /**
   * Recherche unique nom / référence / code-barres (§10) :
   * un code-barres exact est prioritaire et renvoyé seul ; sinon recherche tolérante aux accents.
   */
  search(actor: EngineActor, query: string, limit = 30): { exact: boolean; products: ProductView[] } {
    requirePermission(actor, "catalog.view");
    const showCost = actor.permissions.has("catalog.view_cost");
    const q = query.trim();
    if (!q) return { exact: false, products: this.favorites(actor) };
    const byCode = this.deps.db
      .prepare(`${SELECT_PRODUCT} AND p.is_active = 1 AND p.id = (SELECT product_id FROM barcode WHERE tenant_id = @tenantId AND value = @code)`)
      .get({ tenantId: actor.tenantId, branchId: actor.branchId, code: q }) as ProductRow | undefined;
    if (byCode) return { exact: true, products: [this.toView(byCode, showCost)] };
    const terms = normalizeSearch(q).split(" ").filter(Boolean);
    if (terms.length === 0) return { exact: false, products: [] };
    const where = terms.map((_, i) => `p.search_text LIKE @t${i}`).join(" AND ");
    const params: Record<string, unknown> = { tenantId: actor.tenantId, branchId: actor.branchId, limit };
    terms.forEach((t, i) => (params[`t${i}`] = `%${t}%`));
    const rows = this.deps.db
      .prepare(`${SELECT_PRODUCT} AND p.is_active = 1 AND ${where} ORDER BY p.is_favorite DESC, p.name LIMIT @limit`)
      .all(params) as ProductRow[];
    return { exact: false, products: rows.map((r) => this.toView(r, showCost)) };
  }

  /** Scan : code connu → produit ; code inconnu → erreur explicite, aucun produit inventé (§13). */
  scan(actor: EngineActor, code: string): { product: ProductView; qtyMilli: number; scale?: { content: "weight" | "price"; value: number } } {
    requirePermission(actor, "catalog.view");
    const row = this.deps.db
      .prepare(`SELECT product_id, qty_milli FROM barcode WHERE tenant_id = ? AND value = ?`)
      .get(actor.tenantId, code.trim()) as { product_id: string; qty_milli: number } | undefined;
    if (!row) {
      const weighed = this.scanScaleLabel(actor, code.trim());
      if (weighed) return weighed;
      throw new DomainError("UNKNOWN_BARCODE", "code-barres inconnu. Créer la fiche si vous y êtes autorisé.", {
        code: code.trim(),
        canCreate: actor.permissions.has("catalog.edit")
      });
    }
    const product = this.get(actor, row.product_id);
    if (!product.isActive) throw new DomainError("PRODUCT_INACTIVE", "produit désactivé", { productId: product.id });
    return { product, qtyMilli: row.qty_milli };
  }

  /**
   * Étiquette de balance (EAN-13 « 2X + PLU + valeur + clé ») : retrouve l'article par son PLU (code-barres ou
   * référence égal au PLU, ou code « 2X + PLU ») et en déduit la quantité (poids en g, ou prix en centimes).
   * null si le code n'a pas ce format ou si les étiquettes de balance ne sont pas activées sur ce poste.
   */
  private scanScaleLabel(actor: EngineActor, code: string): { product: ProductView; qtyMilli: number; scale: { content: "weight" | "price"; value: number } } | null {
    const settingsRow = this.deps.db.prepare("SELECT settings_json FROM terminal WHERE id = ? AND tenant_id = ?").get(actor.terminalId, actor.tenantId) as { settings_json: string } | undefined;
    const parsed = scaleSettingsSchema.safeParse(JSON.parse(settingsRow?.settings_json || "{}").scale ?? {});
    const cfg = parsed.success ? parsed.data.barcodes : null;
    if (!cfg?.enabled || !/^\d{13}$/.test(code) || !cfg.prefixes.includes(code.slice(0, 2))) return null;
    if (!ean13Valid(code)) throw new DomainError("INVALID_BARCODE", "étiquette de balance mal lue (clé de contrôle fausse) : scanner à nouveau");
    const plu = code.slice(2, 2 + cfg.pluLength);
    const value = Number(code.slice(2 + cfg.pluLength, 12));
    const pluShort = String(Number(plu));
    const match = this.deps.db
      .prepare(
        `SELECT p.id FROM product p WHERE p.tenant_id = @t AND (
           p.sku IN (@plu, @pluShort) OR p.id IN (SELECT product_id FROM barcode WHERE tenant_id = @t AND value IN (@plu, @pluShort, @prefixed))
         ) ORDER BY p.is_active DESC LIMIT 1`
      )
      .get({ t: actor.tenantId, plu, pluShort, prefixed: code.slice(0, 2 + cfg.pluLength) }) as { id: string } | undefined;
    if (!match) {
      throw new DomainError("UNKNOWN_BARCODE", `article de balance inconnu (PLU ${pluShort}) : renseigner ce PLU comme référence ou code-barres de l'article`, {
        code,
        plu: pluShort,
        canCreate: actor.permissions.has("catalog.edit")
      });
    }
    const product = this.get(actor, match.id);
    if (!product.isActive) throw new DomainError("PRODUCT_INACTIVE", "produit désactivé", { productId: product.id });
    if (value <= 0) throw new DomainError("VALIDATION", "étiquette de balance sans poids ni prix");
    // Poids : valeur en grammes = millièmes de kilo. Prix : quantité = prix ÷ prix unitaire, au gramme près.
    const qtyMilli = cfg.content === "weight" ? value : Math.max(1, Math.round((value * 1000) / Math.max(1, product.priceMinor)));
    return { product, qtyMilli, scale: { content: cfg.content, value } };
  }

  favorites(actor: EngineActor): ProductView[] {
    requirePermission(actor, "catalog.view");
    const rows = this.deps.db
      .prepare(`${SELECT_PRODUCT} AND p.is_active = 1 AND p.is_favorite = 1 ORDER BY p.name LIMIT 60`)
      .all({ tenantId: actor.tenantId, branchId: actor.branchId }) as ProductRow[];
    return rows.map((r) => this.toView(r, actor.permissions.has("catalog.view_cost")));
  }

  list(actor: EngineActor, opts: { categoryId?: string | null; includeInactive?: boolean; limit?: number; offset?: number } = {}): ProductView[] {
    requirePermission(actor, "catalog.view");
    const params: Record<string, unknown> = { tenantId: actor.tenantId, branchId: actor.branchId, limit: opts.limit ?? 200, offset: opts.offset ?? 0 };
    let sql = SELECT_PRODUCT;
    if (!opts.includeInactive) sql += " AND p.is_active = 1";
    if (opts.categoryId) {
      sql += " AND p.category_id = @categoryId";
      params.categoryId = opts.categoryId;
    }
    sql += " ORDER BY p.name LIMIT @limit OFFSET @offset";
    return (this.deps.db.prepare(sql).all(params) as ProductRow[]).map((r) => this.toView(r, actor.permissions.has("catalog.view_cost")));
  }

  listCategories(actor: EngineActor): { id: string; name: string; parentId: string | null; color: string | null; productCount: number }[] {
    requirePermission(actor, "catalog.view");
    return (
      this.deps.db
        .prepare(
          `SELECT c.id, c.name, c.parent_id, c.color, (SELECT COUNT(*) FROM product p WHERE p.category_id = c.id AND p.is_active = 1) AS n
           FROM category c WHERE c.tenant_id = ? AND c.is_active = 1 ORDER BY c.sort_order, c.name`
        )
        .all(actor.tenantId) as { id: string; name: string; parent_id: string | null; color: string | null; n: number }[]
    ).map((r) => ({ id: r.id, name: r.name, parentId: r.parent_id, color: r.color, productCount: r.n }));
  }

  upsertCategory(actor: EngineActor, input: { id?: string; name: string; parentId?: string | null; color?: string | null }): { id: string } {
    requirePermission(actor, "catalog.edit");
    const name = input.name.trim();
    if (!name) throw new DomainError("VALIDATION", "nom de catégorie requis");
    const existing = this.deps.db.prepare("SELECT id FROM category WHERE tenant_id = ? AND name = ? AND parent_id IS ?").get(actor.tenantId, name, input.parentId ?? null) as { id: string } | undefined;
    if (existing && existing.id !== input.id) return { id: existing.id };
    const id = input.id ?? newId();
    if (input.id) {
      this.deps.db.prepare("UPDATE category SET name = ?, parent_id = ?, color = ? WHERE id = ? AND tenant_id = ?").run(name, input.parentId ?? null, input.color ?? null, id, actor.tenantId);
    } else {
      this.deps.db.prepare("INSERT INTO category (id, tenant_id, parent_id, name, color) VALUES (?, ?, ?, ?, ?)").run(id, actor.tenantId, input.parentId ?? null, name, input.color ?? null);
    }
    return { id };
  }

  upsertProduct(actor: EngineActor, input: unknown): ProductView {
    requirePermission(actor, "catalog.edit");
    const cmd: ProductUpsert = productUpsertSchema.parse(input);
    const db = this.deps.db;
    const now = iso(this.deps.clock);
    const barcodes = [...new Set(cmd.barcodes.map((b) => b.trim()).filter(Boolean))];
    const id = cmd.id ?? newId();
    db.transaction(() => {
      for (const value of barcodes) {
        const clash = db.prepare("SELECT product_id FROM barcode WHERE tenant_id = ? AND value = ?").get(actor.tenantId, value) as { product_id: string } | undefined;
        if (clash && clash.product_id !== id) {
          throw new DomainError("DUPLICATE_BARCODE", `code-barres ${value} déjà attribué à un autre produit`, { value, productId: clash.product_id });
        }
      }
      if (cmd.sku) {
        const clash = db.prepare("SELECT id FROM product WHERE tenant_id = ? AND sku = ?").get(actor.tenantId, cmd.sku) as { id: string } | undefined;
        if (clash && clash.id !== id) throw new DomainError("VALIDATION", `référence ${cmd.sku} déjà utilisée`);
      }
      const searchText = normalizeSearch([cmd.name, cmd.nameAr ?? "", cmd.sku ?? "", ...barcodes].join(" "));
      if (cmd.id) {
        const current = db.prepare("SELECT version FROM product WHERE id = ? AND tenant_id = ?").get(id, actor.tenantId) as { version: number } | undefined;
        if (!current) throw notFound("produit", id);
        if (cmd.expectedVersion !== undefined && cmd.expectedVersion !== current.version) {
          throw new DomainError("VERSION_CONFLICT", "la fiche a été modifiée entre-temps", { current: current.version });
        }
        db.prepare(
          `UPDATE product SET sku=@sku, name=@name, name_ar=@nameAr, search_text=@searchText, category_id=@categoryId, unit=@unit, kind=@kind,
             price_minor=@priceMinor, cost_minor=@costMinor, tax_rate_bp=@taxRateBp, price_includes_tax=@priceIncludesTax, track_stock=@trackStock,
             stock_threshold_milli=@threshold, is_favorite=@isFavorite, is_active=@isActive, version=version+1, updated_at=@now
           WHERE id=@id AND tenant_id=@tenantId`
        ).run(this.params(cmd, id, actor.tenantId, searchText, now));
        db.prepare("DELETE FROM barcode WHERE product_id = ?").run(id);
      } else {
        db.prepare(
          `INSERT INTO product (id, tenant_id, sku, name, name_ar, search_text, category_id, unit, kind, price_minor, cost_minor, tax_rate_bp, price_includes_tax,
             track_stock, stock_threshold_milli, is_favorite, is_active, version, created_at, updated_at)
           VALUES (@id, @tenantId, @sku, @name, @nameAr, @searchText, @categoryId, @unit, @kind, @priceMinor, @costMinor, @taxRateBp, @priceIncludesTax,
             @trackStock, @threshold, @isFavorite, @isActive, 1, @now, @now)`
        ).run(this.params(cmd, id, actor.tenantId, searchText, now));
      }
      const ins = db.prepare("INSERT INTO barcode (id, tenant_id, product_id, value) VALUES (?, ?, ?, ?)");
      for (const value of barcodes) ins.run(newId(), actor.tenantId, id, value);
      audit(this.deps, actor, cmd.id ? "product.updated" : "product.created", "product", id, { name: cmd.name, priceMinor: cmd.priceMinor });
    })();
    return this.get(actor, id);
  }

  private params(cmd: ProductUpsert, id: string, tenantId: string, searchText: string, now: string): Record<string, unknown> {
    return {
      id,
      tenantId,
      sku: cmd.sku?.trim() || null,
      name: cmd.name.trim(),
      nameAr: cmd.nameAr?.trim() || null,
      searchText,
      categoryId: cmd.categoryId ?? null,
      unit: cmd.unit,
      kind: cmd.kind,
      priceMinor: cmd.priceMinor,
      costMinor: cmd.costMinor ?? null,
      taxRateBp: cmd.taxRateBp,
      priceIncludesTax: cmd.priceIncludesTax ? 1 : 0,
      trackStock: cmd.kind === "service" ? 0 : cmd.trackStock ? 1 : 0,
      threshold: cmd.stockThresholdMilli ?? null,
      isFavorite: cmd.isFavorite ? 1 : 0,
      isActive: cmd.isActive ? 1 : 0,
      now
    };
  }

  /** Aperçu d'import avec validation et détection des doublons avant import définitif (§5.1). */
  importPreview(actor: EngineActor, rawRows: unknown[]): ImportPreview {
    requirePermission(actor, "catalog.import");
    const db = this.deps.db;
    const seenCodes = new Map<string, number>();
    const seenSku = new Map<string, number>();
    const valid: ImportPreviewRow[] = [];
    const errors: { row: number; message: string }[] = [];
    rawRows.forEach((raw, idx) => {
      const rowNo = idx + 1;
      const parsed = importRowSchema.safeParse(raw);
      if (!parsed.success) {
        errors.push({ row: rowNo, message: "colonnes invalides : nom et prix requis" });
        return;
      }
      const r = parsed.data;
      const warnings: string[] = [];
      let priceMinor: number;
      try {
        priceMinor = parseMajorToMinor(r.price);
      } catch {
        errors.push({ row: rowNo, message: `prix invalide « ${r.price} »` });
        return;
      }
      if (priceMinor < 0) {
        errors.push({ row: rowNo, message: "prix négatif" });
        return;
      }
      let costMinor: number | null = null;
      if (r.cost !== undefined && String(r.cost).trim() !== "") {
        try {
          costMinor = parseMajorToMinor(r.cost);
        } catch {
          warnings.push("coût ignoré (format invalide)");
        }
      }
      let taxRateBp = 0;
      if (r.taxRate !== undefined && String(r.taxRate).trim() !== "") {
        const n = Number(String(r.taxRate).replace(",", ".").replace("%", ""));
        if (!Number.isFinite(n) || n < 0 || n > 100) {
          errors.push({ row: rowNo, message: `taxe inconnue « ${r.taxRate} »` });
          return;
        }
        taxRateBp = Math.round(n * 100);
      }
      let barcode = r.barcode?.trim() || null;
      let sku = r.sku?.trim() || null;
      if (barcode && (barcode.length < 3 || barcode.length > 64)) {
        // Un code trop court est un PLU interne, pas un code-barres scannable : conservé comme référence.
        if (!sku) {
          sku = barcode;
          warnings.push(`code « ${barcode} » trop court pour un code-barres : repris comme référence interne`);
        } else warnings.push(`code « ${barcode} » ignoré (trop court pour un code-barres)`);
        barcode = null;
      }
      if (barcode) {
        if (seenCodes.has(barcode)) {
          errors.push({ row: rowNo, message: `code-barres ${barcode} en double avec la ligne ${seenCodes.get(barcode)}` });
          return;
        }
        seenCodes.set(barcode, rowNo);
        const existing = db.prepare("SELECT p.name FROM barcode b JOIN product p ON p.id = b.product_id WHERE b.tenant_id = ? AND b.value = ?").get(actor.tenantId, barcode) as { name: string } | undefined;
        if (existing) warnings.push(`code-barres déjà présent dans le catalogue (${existing.name}) : la ligne sera ignorée`);
      }
      if (sku) {
        if (seenSku.has(sku)) {
          errors.push({ row: rowNo, message: `référence ${sku} en double avec la ligne ${seenSku.get(sku)}` });
          return;
        }
        seenSku.set(sku, rowNo);
        const existing = db.prepare("SELECT name FROM product WHERE tenant_id = ? AND sku = ?").get(actor.tenantId, sku) as { name: string } | undefined;
        if (existing) warnings.push(`référence déjà présente (${existing.name}) : la ligne sera ignorée`);
      }
      let stockMilli: number | null = null;
      if (r.stock !== undefined && String(r.stock).trim() !== "") {
        const n = Number(String(r.stock).replace(",", "."));
        if (!Number.isFinite(n)) warnings.push("stock ignoré (format invalide)");
        else stockMilli = Math.round(n * 1000);
      }
      valid.push({
        row: rowNo,
        name: r.name.trim(),
        sku,
        barcode,
        priceMinor,
        costMinor,
        taxRateBp,
        category: r.category?.trim() || null,
        unit: r.unit?.trim() || "pc",
        stockMilli,
        warnings,
        skip: warnings.some((w) => w.includes("ignorée"))
      });
    });
    return { valid, errors, toImport: valid.filter((v) => !v.skip).length, toSkip: valid.filter((v) => v.skip).length };
  }

  importCommit(actor: EngineActor, rawRows: unknown[]): { imported: number; skipped: number; errors: { row: number; message: string }[] } {
    requirePermission(actor, "catalog.import");
    const preview = this.importPreview(actor, rawRows);
    if (preview.errors.length > 0) {
      throw new DomainError("VALIDATION", "corriger les erreurs du fichier avant l'import définitif", { errors: preview.errors });
    }
    let imported = 0;
    this.deps.db.transaction(() => {
      const categories = new Map<string, string>();
      for (const row of preview.valid) {
        if (row.skip) continue;
        let categoryId: string | null = null;
        if (row.category) {
          categoryId = categories.get(row.category) ?? this.upsertCategory(actor, { name: row.category }).id;
          categories.set(row.category, categoryId);
        }
        const product = this.upsertProduct(actor, {
          name: row.name,
          sku: row.sku ?? undefined,
          categoryId,
          unit: row.unit,
          priceMinor: row.priceMinor,
          costMinor: row.costMinor,
          taxRateBp: row.taxRateBp,
          barcodes: row.barcode ? [row.barcode] : []
        });
        if (row.stockMilli && row.stockMilli !== 0) {
          this.deps.db
            .prepare(
              `INSERT INTO stock_movement (id, tenant_id, branch_id, product_id, qty_milli, kind, ref_type, ref_id, reason, user_id, created_at)
               VALUES (?, ?, ?, ?, ?, 'inventory', 'import', NULL, 'stock initial importé', ?, ?)`
            )
            .run(newId(), actor.tenantId, actor.branchId, product.id, row.stockMilli, actor.userId, iso(this.deps.clock));
        }
        imported += 1;
      }
      audit(this.deps, actor, "catalog.imported", "product", null, { imported, skipped: preview.toSkip });
    })();
    return { imported, skipped: preview.toSkip, errors: [] };
  }
}

export interface ImportPreviewRow {
  row: number;
  name: string;
  sku: string | null;
  barcode: string | null;
  priceMinor: number;
  costMinor: number | null;
  taxRateBp: number;
  category: string | null;
  unit: string;
  stockMilli: number | null;
  warnings: string[];
  skip: boolean;
}

export interface ImportPreview {
  valid: ImportPreviewRow[];
  errors: { row: number; message: string }[];
  toImport: number;
  toSkip: number;
}

export type { ImportRow };

/** Clé de contrôle EAN-13. */
export function ean13Valid(code: string): boolean {
  if (!/^\d{13}$/.test(code)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(code[i]) * (i % 2 === 0 ? 1 : 3);
  return (10 - (sum % 10)) % 10 === Number(code[12]);
}
