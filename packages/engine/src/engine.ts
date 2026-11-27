import { backupDatabase, integrityCheck, openAndMigrate, type LocalDatabase } from "@thunder/database-local";
import { buildZReport, type ZReport } from "./zreport.js";
import { PromotionService } from "./promotions.js";
import { requirePermission } from "@thunder/domain";
import { AuthService } from "./auth.js";
import { CashService } from "./cash.js";
import { CatalogService } from "./catalog.js";
import { systemClock, type Clock, type EngineActor, type EngineDeps } from "./context.js";
import { ReportsService } from "./reports.js";
import { SalesService } from "./sales.js";
import { SettingsService } from "./settings.js";
import { ReceiptService } from "./receipts.js";
import { ThemeService } from "./themes.js";
import { UsersService } from "./users.js";
import { StockService } from "./stock.js";

export interface EngineOptions {
  databasePath: string;
  clock?: Clock;
}

/**
 * Moteur métier local : autorité pour ventes, droits, caisse et stock.
 * Le processus d'interface ne lit jamais la base directement (ARCHITECTURE_DESKTOP §2).
 */
export class Engine {
  readonly db: LocalDatabase;
  readonly auth: AuthService;
  readonly catalog: CatalogService;
  readonly cash: CashService;
  readonly sales: SalesService;
  readonly stock: StockService;
  readonly reports: ReportsService;
  readonly settings: SettingsService;
  readonly promotions: PromotionService;
  readonly receipts: ReceiptService;
  readonly themes: ThemeService;
  readonly users: UsersService;
  private readonly deps: EngineDeps;

  constructor(options: EngineOptions) {
    this.db = openAndMigrate({ path: options.databasePath });
    this.deps = { db: this.db, clock: options.clock ?? systemClock };
    this.auth = new AuthService(this.deps);
    this.catalog = new CatalogService(this.deps);
    this.cash = new CashService(this.deps);
    this.settings = new SettingsService(this.deps);
    this.promotions = new PromotionService(this.deps);
    this.receipts = new ReceiptService(this.deps, this.settings);
    this.themes = new ThemeService(this.deps);
    this.users = new UsersService(this.deps);
    this.sales = new SalesService(this.deps, this.cash, this.settings, this.receipts);
    this.stock = new StockService(this.deps);
    this.reports = new ReportsService(this.deps);
  }

  /** Événements en attente de synchronisation (visibles dans l'interface, jamais masqués). */
  outboxPending(actor: EngineActor, limit = 100): { id: string; type: string; createdAt: string; attempts: number; lastError: string | null }[] {
    const rows = this.db
      .prepare("SELECT id, type, created_at, attempts, last_error FROM outbox_event WHERE tenant_id = ? AND acked_at IS NULL ORDER BY created_at LIMIT ?")
      .all(actor.tenantId, limit) as { id: string; type: string; created_at: string; attempts: number; last_error: string | null }[];
    return rows.map((r) => ({ id: r.id, type: r.type, createdAt: r.created_at, attempts: r.attempts, lastError: r.last_error }));
  }

  outboxAck(actor: EngineActor, ids: string[]): number {
    const stmt = this.db.prepare("UPDATE outbox_event SET acked_at = ? WHERE id = ? AND tenant_id = ? AND acked_at IS NULL");
    const now = this.deps.clock.now().toISOString();
    let n = 0;
    for (const id of ids) n += stmt.run(now, id, actor.tenantId).changes;
    return n;
  }

  auditTrail(actor: EngineActor, limit = 200): { id: string; action: string; entityType: string | null; entityId: string | null; userId: string | null; details: unknown; createdAt: string }[] {
    requirePermission(actor, "audit.view");
    const rows = this.db
      .prepare("SELECT id, action, entity_type, entity_id, user_id, details_json, created_at FROM audit_event WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?")
      .all(actor.tenantId, limit) as { id: string; action: string; entity_type: string | null; entity_id: string | null; user_id: string | null; details_json: string; created_at: string }[];
    return rows.map((r) => ({ id: r.id, action: r.action, entityType: r.entity_type, entityId: r.entity_id, userId: r.user_id, details: JSON.parse(r.details_json), createdAt: r.created_at }));
  }

  async backup(actor: EngineActor, destinationPath: string): Promise<{ totalPages: number; destinationPath: string }> {
    requirePermission(actor, "backup.run");
    const result = await backupDatabase(this.db, destinationPath);
    this.db
      .prepare("INSERT INTO audit_event (id, tenant_id, user_id, action, entity_type, entity_id, details_json, created_at) VALUES (?, ?, ?, 'backup.completed', NULL, NULL, ?, ?)")
      .run(crypto.randomUUID(), actor.tenantId, actor.userId, JSON.stringify({ destinationPath, totalPages: result.totalPages }), this.deps.clock.now().toISOString());
    return { ...result, destinationPath };
  }

  health(): { ok: boolean; integrity: string[]; pendingOutbox: number; failedPrintJobs: number } {
    const integrity = integrityCheck(this.db);
    const pending = (this.db.prepare("SELECT COUNT(*) AS n FROM outbox_event WHERE acked_at IS NULL").get() as { n: number }).n;
    const failed = (this.db.prepare("SELECT COUNT(*) AS n FROM print_job WHERE status = 'failed'").get() as { n: number }).n;
    return { ok: integrity.ok, integrity: integrity.messages, pendingOutbox: pending, failedPrintJobs: failed };
  }

  /** Journal d'audit pour les opérations système (sauvegardes, restauration) ; acteur facultatif. */
  /** Rapport Z (session clôturée) ou X (session ouverte) d'une session de caisse. */
  zReport(actor: EngineActor, sessionId: string): ZReport {
    return buildZReport(this.deps, this.cash, actor, sessionId);
  }

  recordAudit(tenantId: string, actor: EngineActor | null, action: string, details: Record<string, unknown> = {}): void {
    this.db
      .prepare("INSERT INTO audit_event (id, tenant_id, branch_id, terminal_id, user_id, action, entity_type, entity_id, details_json, created_at) VALUES (?, ?, ?, ?, ?, ?, 'backup', NULL, ?, ?)")
      .run(crypto.randomUUID(), tenantId, actor?.branchId ?? null, actor?.terminalId ?? null, actor?.userId ?? null, action, JSON.stringify(details), this.deps.clock.now().toISOString());
  }

  schemaVersion(): number {
    return (this.db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as { v: number }).v;
  }

  now(): Date {
    return this.deps.clock.now();
  }

  /** Ouverture manuelle du tiroir (sans vente) : droit caisse requis et trace dans le journal. */
  recordDrawerOpen(actor: EngineActor, reason: string): void {
    requirePermission(actor, "cash.movement");
    this.db
      .prepare("INSERT INTO audit_event (id, tenant_id, branch_id, terminal_id, user_id, action, entity_type, entity_id, details_json, created_at) VALUES (?, ?, ?, ?, ?, 'cash.drawer_opened', 'terminal', ?, ?, ?)")
      .run(crypto.randomUUID(), actor.tenantId, actor.branchId, actor.terminalId, actor.userId, actor.terminalId, JSON.stringify({ reason }), this.deps.clock.now().toISOString());
  }

  close(): void {
    this.db.close();
  }
}
