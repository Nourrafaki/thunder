import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import { join } from "node:path";
import { ZodError } from "zod";
import { loginCommandSchema, setupCommandSchema } from "@thunder/contracts";
import { DomainError, Engine, templateBodySchema, zReportText, type EngineActor } from "@thunder/engine";
import {
  bitmapFromBase64,
  dotsFor,
  encodeRasterJob,
  encodeReceiptEscPos,
  encodeTestPage,
  layoutReceipt,
  renderReceiptText,
  type EscPosOptions,
  EscPosBuilder
} from "@thunder/printing";
import { z } from "zod";
import { THEME_PRESETS } from "@thunder/ui";
import { listWindowsPrinters, PrinterError, sendBytes } from "./printers.js";
import { BackupManager } from "./backup/manager.js";
import { defaultKeyStore, type KeyStore } from "./backup/keystore.js";
import { ARCHIVE_EXTENSION, readHeader } from "./backup/archive.js";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import type { ServiceConfig } from "./config.js";
import { SessionStore } from "./sessions.js";

const STATUS_BY_CODE: Record<string, number> = {
  UNAUTHENTICATED: 401,
  LOCKED: 423,
  FORBIDDEN: 403,
  DISCOUNT_ABOVE_CAP: 403,
  NOT_FOUND: 404,
  VALIDATION: 400,
  VERSION_CONFLICT: 409,
  CASH_SESSION_ALREADY_OPEN: 409,
  DUPLICATE_BARCODE: 409,
  NO_OPEN_CASH_SESSION: 409,
  UNKNOWN_BARCODE: 404,
  INVALID_BARCODE: 422,
  RETURN_EXCEEDS_SOLD: 422,
  PRODUCT_INACTIVE: 422,
  PRINTER_NOT_CONFIGURED: 409,
  INVALID_PIN: 422,
  WRONG_RECOVERY_KEY: 422,
  PRINTER_UNAVAILABLE: 502
};

const rasterSchema = z.object({
  width: z.number().int().min(8).max(832),
  height: z.number().int().min(1).max(12_000),
  dataBase64: z.string().max(2_000_000)
});
const sendBodySchema = z.object({ raster: rasterSchema.optional() }).default({});

declare module "fastify" {
  interface FastifyRequest {
    actor: EngineActor;
    token: string;
  }
}

export interface ServerOptions {
  config: ServiceConfig;
  engine?: Engine;
  logger?: boolean;
  keyStore?: KeyStore;
}

export function buildServer(options: ServerOptions): { app: FastifyInstance; engine: Engine; backup: BackupManager } {
  const { config } = options;
  const engine = options.engine ?? new Engine({ databasePath: config.databasePath });
  const backup = new BackupManager({
    engine,
    databasePath: config.databasePath,
    localDir: config.backupDir,
    keyStore: options.keyStore ?? defaultKeyStore(join(config.dataDir, "backup-key.dpapi"))
  });
  const sessions = new SessionStore(config.sessionTtlMinutes * 60_000);
  const app = Fastify({ logger: options.logger ?? false, bodyLimit: 5 * 1024 * 1024 });

  app.register(cors, {
    origin: (origin, cb) => {
      // Requêtes sans origine (Electron, outils locaux) ou origine locale uniquement.
      // Origines autorisées : application installée (app://thunder), développement local, outils sans origine.
      if (!origin || origin === "app://thunder" || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) cb(null, true);
      else cb(new Error("origine non autorisée"), false);
    }
  });

  app.setErrorHandler((err: unknown, _req, reply) => {
    if (err instanceof DomainError) {
      return reply.status(STATUS_BY_CODE[err.code] ?? 400).send({ code: err.code, message: err.message, details: err.details ?? {} });
    }
    if (err instanceof ZodError) {
      return reply.status(400).send({ code: "VALIDATION", message: "données invalides", details: { issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })) } });
    }
    const e = err as { statusCode?: number; message?: string };
    if (e.statusCode && e.statusCode < 500) return reply.status(e.statusCode).send({ code: "VALIDATION", message: e.message ?? "requête invalide" });
    app.log.error(err);
    return reply.status(500).send({ code: "INTERNAL", message: "erreur interne du service local" });
  });

  const PUBLIC = new Set(["/health", "/setup/status", "/setup", "/setup/restore", "/setup/restore/scan", "/auth/login", "/auth/candidates", "/theme/active"]);
  app.addHook("onRequest", async (req: FastifyRequest, reply: FastifyReply) => {
    const path = req.url.split("?")[0] ?? req.url;
    if (PUBLIC.has(path) || req.method === "OPTIONS") return;
    const header = req.headers.authorization ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    const session = token ? sessions.get(token) : null;
    if (!session) {
      reply.status(401).send({ code: "UNAUTHENTICATED", message: "session expirée ou absente : se reconnecter" });
      return reply;
    }
    try {
      req.actor = engine.auth.buildActor(session.userId, session.terminalId);
      req.token = token;
    } catch {
      sessions.revoke(token);
      reply.status(401).send({ code: "UNAUTHENTICATED", message: "utilisateur inactif" });
      return reply;
    }
  });

  // --- Santé et configuration ------------------------------------------------
  app.get("/health", async () => ({ ...engine.health(), service: "thunder-local-service", version: "0.1.0", time: new Date().toISOString() }));
  app.get("/setup/status", async () => engine.auth.installationInfo());
  app.post("/setup", async (req) => engine.auth.setup(setupCommandSchema.parse(req.body)));

  // --- Authentification --------------------------------------------------------
  app.get("/auth/candidates", async () => engine.auth.loginCandidates());
  app.post("/auth/login", async (req) => {
    const cmd = loginCommandSchema.parse(req.body);
    const terminalId = engine.auth.defaultTerminalId();
    const actor = engine.auth.loginWithPin(cmd.username, cmd.pin, terminalId);
    const session = sessions.create(actor.userId, terminalId);
    return { token: session.token, expiresAt: new Date(session.expiresAt).toISOString(), actor: publicActor(actor) };
  });
  app.post("/auth/logout", async (req) => {
    sessions.revoke(req.token);
    return { ok: true };
  });
  app.get("/auth/me", async (req) => publicActor(req.actor));
  // --- Utilisateurs (Paramètres > Utilisateurs) ----------------------------------
  app.get("/users", async (req) => engine.users.list(req.actor));
  app.get("/roles", async (req) => engine.users.roles(req.actor));
  app.post("/users", async (req) => engine.auth.createUser(req.actor, req.body));
  app.post<{ Params: { id: string } }>("/users/:id", async (req) => {
    const updated = engine.users.update(req.actor, req.params.id, req.body);
    // Compte désactivé : ses sessions ouvertes sont coupées immédiatement (§10).
    if (!updated.isActive) sessions.revokeUser(req.params.id);
    return updated;
  });
  app.post<{ Params: { id: string }; Body: { pin?: string } }>("/users/:id/reset-pin", async (req) => {
    engine.users.resetPin(req.actor, req.params.id, req.body?.pin);
    // Les sessions existantes de la personne sont fermées : elle se reconnecte avec le nouveau PIN.
    if (req.params.id !== req.actor.userId) sessions.revokeUser(req.params.id);
    return { ok: true };
  });
  app.post<{ Params: { id: string } }>("/users/:id/unlock", async (req) => {
    engine.users.unlock(req.actor, req.params.id);
    return { ok: true };
  });
  app.post<{ Body: { currentPin?: string; newPin?: string } }>("/me/pin", async (req) => {
    engine.users.changeOwnPin(req.actor, String(req.body?.currentPin ?? ""), req.body?.newPin);
    return { ok: true };
  });
  app.get("/employees", async (req) => engine.auth.listEmployees(req.actor));

  // --- Catalogue ---------------------------------------------------------------
  app.get<{ Querystring: { q?: string; limit?: string } }>("/catalog/search", async (req) => engine.catalog.search(req.actor, req.query.q ?? "", Number(req.query.limit ?? 30)));
  app.get<{ Params: { code: string } }>("/catalog/scan/:code", async (req) => engine.catalog.scan(req.actor, req.params.code));
  app.get("/catalog/favorites", async (req) => engine.catalog.favorites(req.actor));
  app.get<{ Querystring: { categoryId?: string; inactive?: string; limit?: string; offset?: string } }>("/catalog/products", async (req) =>
    engine.catalog.list(req.actor, { categoryId: req.query.categoryId ?? null, includeInactive: req.query.inactive === "1", limit: Number(req.query.limit ?? 200), offset: Number(req.query.offset ?? 0) })
  );
  app.get<{ Params: { id: string } }>("/catalog/products/:id", async (req) => engine.catalog.get(req.actor, req.params.id));
  app.post("/catalog/products", async (req) => engine.catalog.upsertProduct(req.actor, req.body));
  app.get("/catalog/categories", async (req) => engine.catalog.listCategories(req.actor));
  app.post("/catalog/categories", async (req) => engine.catalog.upsertCategory(req.actor, req.body as { name: string }));
  app.post<{ Body: { rows: unknown[] } }>("/catalog/import/preview", async (req) => engine.catalog.importPreview(req.actor, req.body.rows ?? []));
  app.post<{ Body: { rows: unknown[] } }>("/catalog/import/commit", async (req) => engine.catalog.importCommit(req.actor, req.body.rows ?? []));

  // --- Caisse ------------------------------------------------------------------
  app.get("/cash/current", async (req) => ({ session: engine.cash.current(req.actor), expectedNow: engine.cash.expectedNow(req.actor) }));
  app.post("/cash/open", async (req) => engine.cash.open(req.actor, req.body));
  app.post("/cash/movement", async (req) => engine.cash.movement(req.actor, req.body));
  app.post("/cash/close", async (req) => engine.cash.close(req.actor, req.body));
  app.get("/cash/history", async (req) => engine.cash.history(req.actor));
  app.get<{ Params: { id: string } }>("/cash/sessions/:id", async (req) => engine.cash.get(req.actor, req.params.id));

  // --- Ventes ------------------------------------------------------------------
  app.post("/sales", async (req, reply) => {
    const result = engine.sales.complete(req.actor, req.body);
    return reply.status(result.replayed ? 200 : 201).send(result);
  });
  app.post("/sales/return", async (req, reply) => {
    const result = engine.sales.returnSale(req.actor, req.body);
    return reply.status(result.replayed ? 200 : 201).send(result);
  });
  app.get<{ Querystring: { from?: string; to?: string; q?: string; limit?: string; sessionId?: string } }>("/sales", async (req) =>
    engine.sales.list(req.actor, { ...(req.query.from ? { from: req.query.from } : {}), ...(req.query.to ? { to: req.query.to } : {}), ...(req.query.q ? { query: req.query.q } : {}), ...(req.query.sessionId ? { sessionId: req.query.sessionId } : {}), limit: Number(req.query.limit ?? 100) })
  );
  app.get("/sales/held", async (req) => engine.sales.listHeld(req.actor));
  app.post("/sales/hold", async (req) => engine.sales.holdCart(req.actor, req.body));
  app.post<{ Params: { id: string } }>("/sales/held/:id/take", async (req) => engine.sales.takeHeld(req.actor, req.params.id));
  app.get<{ Params: { id: string } }>("/sales/:id", async (req) => engine.sales.get(req.actor, req.params.id));
  app.get<{ Params: { id: string }; Querystring: { duplicate?: string; lang?: "fr" | "ar" } }>("/sales/:id/receipt", async (req, reply) => {
    // Le ticket s'affiche avec la version de modèle et la langue figées à la vente (jamais le modèle actuel).
    const job = engine.sales.latestPrintJobFor(req.actor, req.params.id);
    const template = job?.payload.template ?? engine.sales.activeTemplate(req.actor);
    const lang = req.query.lang ?? job?.payload.data.lang ?? "fr";
    const data = engine.sales.receiptData(req.actor, req.params.id, req.query.duplicate === "1", lang);
    return reply.type("text/plain; charset=utf-8").send(renderReceiptText(data, template, engine.receipts.logoFor(req.actor, template.logoRef)));
  });
  app.post<{ Params: { id: string } }>("/sales/:id/reprint", async (req) => engine.sales.reprint(req.actor, req.params.id));

  // --- Impression --------------------------------------------------------------
  app.get("/print/jobs", async (req) =>
    engine.sales.pendingPrintJobs(req.actor).map((j) => ({ ...j, text: renderReceiptText(j.payload.data, j.payload.template, engine.receipts.logoFor(req.actor, j.payload.template.logoRef)) }))
  );
  app.post<{ Params: { id: string }; Body: { ok: boolean; error?: string } }>("/print/jobs/:id/result", async (req) => {
    engine.sales.markPrintJob(req.actor, req.params.id, req.body.ok ? { ok: true } : { ok: false, error: req.body.error ?? "échec d'impression" });
    return { ok: true };
  });

  // --- Imprimante (réglages du poste, envoi ESC/POS, tiroir) --------------------
  // Les envois sont sérialisés : deux tickets ne doivent jamais s'entremêler sur le papier.
  let printQueue: Promise<unknown> = Promise.resolve();
  const enqueuePrint = <T,>(fn: () => Promise<T>): Promise<T> => {
    const next = printQueue.then(fn, fn);
    printQueue = next.catch(() => undefined);
    return next;
  };

  const escOptions = (actor: EngineActor, extra: Partial<EscPosOptions> = {}): EscPosOptions => {
    const p = engine.settings.printer(actor);
    return { codePage: p.codePage, ...(p.escT !== null ? { escT: p.escT } : {}), cut: p.cut, ...extra };
  };

  const decodeRaster = (actor: EngineActor, raster: z.infer<typeof rasterSchema>) => {
    const p = engine.settings.printer(actor);
    if (raster.width > dotsFor(p.paperWidthMm)) {
      throw new DomainError("VALIDATION", `image trop large pour du papier ${p.paperWidthMm} mm (${raster.width} > ${dotsFor(p.paperWidthMm)} points)`);
    }
    const bmp = bitmapFromBase64(raster.width, raster.height, raster.dataBase64);
    if (bmp.data.length !== Math.ceil(raster.width / 8) * raster.height) throw new DomainError("VALIDATION", "image de ticket incomplète");
    return bmp;
  };

  const sendOrFail = async (actor: EngineActor, bytes: Uint8Array): Promise<void> => {
    const p = engine.settings.printer(actor);
    if (p.transport === "none") throw new DomainError("PRINTER_NOT_CONFIGURED", "Aucune imprimante configurée sur ce poste. Paramètres > Imprimante.");
    try {
      await enqueuePrint(() => sendBytes(p, bytes));
    } catch (e) {
      const msg = e instanceof PrinterError ? e.message : (e as Error).message;
      throw new DomainError("PRINTER_UNAVAILABLE", `Imprimante indisponible. La vente est enregistrée. Réessayer l'impression. (${msg})`);
    }
  };

  app.get("/printers", async (req) => {
    if (!req.actor.permissions.has("settings.manage")) throw new DomainError("FORBIDDEN", "droit requis : settings.manage");
    return listWindowsPrinters();
  });
  app.get("/settings/printer", async (req) => ({ ...engine.settings.printer(req.actor), dots: dotsFor(engine.settings.printer(req.actor).paperWidthMm) }));
  app.post("/settings/printer", async (req) => engine.settings.updatePrinter(req.actor, req.body));
  app.get("/settings/scale", async (req) => engine.settings.scale(req.actor));
  app.get("/promotions", async (req) => engine.promotions.list(req.actor));
  app.get("/promotions/live", async (req) => engine.promotions.live(req.actor));
  app.post("/promotions", async (req) => engine.promotions.upsert(req.actor, req.body));
  app.post<{ Params: { id: string } }>("/promotions/:id/delete", async (req) => {
    engine.promotions.remove(req.actor, req.params.id);
    return { ok: true };
  });
  app.post("/settings/scale", async (req) => engine.settings.updateScale(req.actor, req.body));

  app.get<{ Params: { id: string } }>("/sales/:id/print-job", async (req) => engine.sales.latestPrintJobFor(req.actor, req.params.id));
  app.get<{ Params: { id: string } }>("/print/jobs/:id/layout", async (req) => {
    const job = engine.sales.getPrintJob(req.actor, req.params.id);
    const layout = layoutReceipt(job.payload.data, job.payload.template, engine.receipts.logoFor(req.actor, job.payload.template.logoRef));
    return { ...layout, dots: dotsFor(layout.paperWidthMm), isDuplicate: job.isDuplicate, status: job.status };
  });

  /**
   * Imprime un travail existant. Sans image : ESC/POS texte. Avec image : ticket dessiné par
   * l'interface (arabe, logo). Le résultat est enregistré sur le travail ; la vente n'est jamais touchée.
   */
  app.post<{ Params: { id: string } }>("/print/jobs/:id/send", async (req) => {
    const body = sendBodySchema.parse(req.body ?? {});
    const job = engine.sales.getPrintJob(req.actor, req.params.id);
    const p = engine.settings.printer(req.actor);
    const hasCash = job.payload.data.payments.some((x) => x.method === "cash");
    const options = escOptions(req.actor, { openDrawer: p.openDrawerOnCash && hasCash && !job.isDuplicate && job.attempts === 0 });
    let bytes: Uint8Array;
    if (body.raster) bytes = encodeRasterJob(decodeRaster(req.actor, body.raster), options);
    else {
      if (job.payload.data.lang === "ar") throw new DomainError("VALIDATION", "un ticket en arabe doit être envoyé en mode image");
      bytes = encodeReceiptEscPos(layoutReceipt(job.payload.data, job.payload.template, engine.receipts.logoFor(req.actor, job.payload.template.logoRef)), options);
    }
    try {
      await sendOrFail(req.actor, bytes);
    } catch (e) {
      if (e instanceof DomainError && e.code === "PRINTER_UNAVAILABLE") engine.sales.markPrintJob(req.actor, job.id, { ok: false, error: e.message });
      throw e;
    }
    engine.sales.markPrintJob(req.actor, job.id, { ok: true });
    return { ok: true, bytes: bytes.length, drawerOpened: !!options.openDrawer };
  });

  app.post("/print/test", async (req) => {
    const raw = (req.body ?? {}) as { template?: unknown };
    const body = sendBodySchema.parse({ raster: (req.body as { raster?: unknown } | null)?.raster });
    const p = engine.settings.printer(req.actor);
    if (raw.template !== undefined) {
      // Ticket fictif avec un modèle en cours d'édition (brouillon) : droit tickets suffisant.
      if (!req.actor.permissions.has("settings.receipt")) throw new DomainError("FORBIDDEN", "droit requis : settings.receipt");
    } else if (!req.actor.permissions.has("settings.manage")) throw new DomainError("FORBIDDEN", "droit requis : settings.manage");
    let bytes: Uint8Array;
    if (body.raster) bytes = encodeRasterJob(decodeRaster(req.actor, body.raster), escOptions(req.actor));
    else if (raw.template !== undefined) {
      const tpl = templateBodySchema.parse(raw.template);
      if (p.receiptLang === "ar") throw new DomainError("VALIDATION", "un ticket en arabe doit être envoyé en mode image");
      const layout = layoutReceipt(engine.receipts.sampleData(req.actor), engine.receipts.toPrintable(tpl, 0, null, p.paperWidthMm), tpl.logo);
      bytes = encodeReceiptEscPos(layout, escOptions(req.actor));
    } else bytes = encodeTestPage(p.paperWidthMm, escOptions(req.actor));
    await sendOrFail(req.actor, bytes);
    return { ok: true, bytes: bytes.length };
  });

  // Rapport Z / X d'une session : données + texte prêt à imprimer, et impression ESC/POS.
  app.get<{ Params: { id: string } }>("/cash/sessions/:id/z", async (req) => {
    const report = engine.zReport(req.actor, req.params.id);
    const p = engine.settings.printer(req.actor);
    return { report, text: zReportText(report, p.paperWidthMm === 58 ? 32 : 48).join(String.fromCharCode(10)) };
  });
  app.post<{ Params: { id: string } }>("/cash/sessions/:id/z/print", async (req) => {
    const report = engine.zReport(req.actor, req.params.id);
    const p = engine.settings.printer(req.actor);
    const lines = zReportText(report, p.paperWidthMm === 58 ? 32 : 48);
    const b = new EscPosBuilder(p.codePage).init(p.escT ?? undefined);
    lines.forEach((l, i) => {
      const title = i === 3;
      if (title) b.bold(true);
      b.line(l);
      if (title) b.bold(false);
    });
    b.feed(4);
    if (p.cut) b.cut();
    await sendOrFail(req.actor, b.build());
    engine.recordAudit(req.actor.tenantId, req.actor, `cash.report_${report.kind.toLowerCase()}_printed`, { sessionId: req.params.id, number: report.number });
    return { ok: true };
  });

  app.post<{ Body: { reason?: string } }>("/cash/drawer/open", async (req) => {
    const reason = String(req.body?.reason ?? "").trim();
    if (reason.length < 2) throw new DomainError("VALIDATION", "motif requis pour ouvrir le tiroir hors vente");
    engine.recordDrawerOpen(req.actor, reason);
    const p = engine.settings.printer(req.actor);
    const bytes = new Uint8Array([0x1b, 0x40, 0x1b, 0x70, 0x00, 0x19, 0xfa]);
    await sendOrFail(req.actor, bytes);
    return { ok: true, transport: p.transport };
  });

  // --- Modèles de ticket (Paramètres > Tickets) -------------------------------
  app.get("/receipt-templates", async (req) => engine.receipts.versions(req.actor));
  app.get("/receipt-templates/editor", async (req) => engine.receipts.editorState(req.actor));
  app.get<{ Params: { id: string } }>("/receipt-templates/:id", async (req) => engine.receipts.get(req.actor, req.params.id));
  app.post("/receipt-templates", async (req) => engine.receipts.saveDraft(req.actor, req.body));
  app.post<{ Params: { id: string } }>("/receipt-templates/:id/activate", async (req) => engine.receipts.activate(req.actor, req.params.id));
  app.post("/receipt-templates/reset-default", async (req) => {
    engine.receipts.deactivateAll(req.actor);
    return { ok: true };
  });
  /** Aperçu d'un modèle (enregistré ou non) sur une vente fictive, dans la langue et la largeur du poste. */
  app.post<{ Body: { template: unknown } }>("/receipt-templates/preview", async (req) => {
    if (!req.actor.permissions.has("settings.receipt")) throw new DomainError("FORBIDDEN", "droit requis : settings.receipt");
    const tpl = templateBodySchema.parse(req.body?.template);
    const p = engine.settings.printer(req.actor);
    const data = engine.receipts.sampleData(req.actor);
    const printable = engine.receipts.toPrintable(tpl, 0, null, p.paperWidthMm);
    const layout = layoutReceipt(data, printable, tpl.logo);
    return { ...layout, dots: dotsFor(layout.paperWidthMm), text: renderReceiptText(data, printable, tpl.logo) };
  });

  // --- Apparence : thème de l'entreprise et préférences personnelles -------------
  /** Public : l'écran de connexion s'affiche aux couleurs de l'entreprise (réglages visuels uniquement). */
  app.get("/theme/active", async () => {
    if (!engine.auth.isInitialized()) return { id: null, version: 0, body: THEME_PRESETS.thunder };
    return engine.themes.active(engine.auth.defaultTenantId());
  });
  app.get("/themes", async (req) => engine.themes.versions(req.actor));
  app.get("/themes/editor", async (req) => engine.themes.editorState(req.actor));
  app.get<{ Params: { id: string } }>("/themes/:id", async (req) => engine.themes.get(req.actor, req.params.id));
  app.post("/themes", async (req) => engine.themes.saveDraft(req.actor, req.body));
  app.post<{ Params: { id: string } }>("/themes/:id/activate", async (req) => engine.themes.activate(req.actor, req.params.id));
  app.post("/themes/reset-default", async (req) => {
    engine.themes.resetDefault(req.actor);
    return { ok: true };
  });
  app.post("/themes/evaluate", async (req) => {
    if (!req.actor.permissions.has("settings.theme")) throw new DomainError("FORBIDDEN", "droit requis : settings.theme");
    return engine.themes.evaluate(req.body).evaluation;
  });
  app.get("/me/preferences", async (req) => engine.themes.preferences(req.actor));
  app.post("/me/preferences", async (req) => engine.themes.updatePreferences(req.actor, req.body));

  // --- Stock -------------------------------------------------------------------
  app.get<{ Querystring: { low?: string } }>("/stock/levels", async (req) => engine.stock.levels(req.actor, { lowOnly: req.query.low === "1" }));
  app.get<{ Params: { productId: string } }>("/stock/movements/:productId", async (req) => engine.stock.movements(req.actor, req.params.productId));
  app.post("/stock/adjust", async (req) => engine.stock.adjust(req.actor, req.body));

  // --- Rapports ----------------------------------------------------------------
  app.get<{ Querystring: { from: string; to: string } }>("/reports/employees", async (req) => engine.reports.employeeAmounts(req.actor, rangeOf(req.query)));
  app.get<{ Querystring: { from: string; to: string } }>("/reports/summary", async (req) => engine.reports.summary(req.actor, rangeOf(req.query)));

  // --- Synchronisation, audit, sauvegarde ---------------------------------------
  app.get("/sync/outbox", async (req) => engine.outboxPending(req.actor));
  app.post<{ Body: { ids: string[] } }>("/sync/outbox/ack", async (req) => ({ acked: engine.outboxAck(req.actor, req.body.ids ?? []) }));
  app.get("/audit", async (req) => engine.auditTrail(req.actor));
  // --- Sauvegardes (Paramètres > Sauvegardes) -----------------------------------
  /** Résumé pour la barre d'état : visible par tous, sans chemin ni détail technique. */
  app.get("/backup/summary", async () => {
    const st = await backup.status();
    const worst = st.alerts.find((a) => a.level === "danger") ?? st.alerts.find((a) => a.level === "warn") ?? null;
    const SHORT: Record<string, string> = {
      NO_KEY: "Sauvegardes non activées",
      DISABLED: "Sauvegardes suspendues",
      LOCAL_FAILED: "Sauvegarde en échec",
      STALE: "Sauvegarde en retard",
      NO_EXTERNAL: "Pas de support externe",
      EXTERNAL_ABSENT: "Disque de sauvegarde absent",
      EXTERNAL_FAILED: "Copie externe en échec",
      LOW_SPACE: "Disque de sauvegarde presque plein",
      EXTERNAL_STALE: "Copie externe en retard"
    };
    return { level: worst ? worst.level : "ok", message: worst?.message ?? null, short: worst ? (SHORT[worst.code] ?? "Sauvegarde : action requise") : null, lastLocalAt: st.lastLocal?.status === "ok" ? st.lastLocal.startedAt : null, lastExternalAt: st.lastExternalOk?.startedAt ?? null, pendingRestore: !!st.pendingRestore };
  });
  app.get("/backup/status", async (req) => {
    if (!req.actor.permissions.has("backup.run")) throw new DomainError("FORBIDDEN", "droit requis : backup.run");
    return backup.status();
  });
  app.post("/backup/settings", async (req) => backup.updateSettings(req.actor, req.body));
  app.post("/backup/key/generate", async (req) => backup.generateKey(req.actor));
  app.post<{ Body: { recoveryKey?: string } }>("/backup/key/confirm", async (req) => backup.confirmKey(req.actor, String(req.body?.recoveryKey ?? "")));
  app.post<{ Body: { path?: string; label?: string } }>("/backup/external/prepare", async (req) => backup.prepareExternal(req.actor, String(req.body?.path ?? ""), String(req.body?.label ?? "")));
  app.post("/backup/run", async (req) => backup.run("manual", req.actor));
  app.get("/backup/history", async (req) => backup.history(req.actor));
  app.get<{ Querystring: { target?: "local" | "external" } }>("/backup/archives", async (req) => backup.listArchives(req.actor, req.query.target === "external" ? "external" : "local"));
  app.post<{ Body: { path?: string; recoveryKey?: string } }>("/backup/verify", async (req) => backup.verify(req.actor, String(req.body?.path ?? ""), req.body?.recoveryKey ?? null));
  app.post<{ Body: { path?: string; recoveryKey?: string; confirm?: string } }>("/backup/restore", async (req) =>
    backup.stageRestore(req.actor, String(req.body?.path ?? ""), String(req.body?.recoveryKey ?? ""), String(req.body?.confirm ?? ""))
  );
  app.post("/backup/restore/cancel", async (req) => {
    await backup.cancelRestore(req.actor);
    return { ok: true };
  });

  /**
   * Poste de remplacement (§5.6) : avant toute configuration, on peut chercher une sauvegarde
   * sur un support et la restaurer avec la clé de récupération. Refusé dès qu'une entreprise existe.
   */
  app.post<{ Body: { folder?: string } }>("/setup/restore/scan", async (req) => {
    if (engine.auth.isInitialized()) throw new DomainError("FORBIDDEN", "installation déjà configurée : restaurer depuis Paramètres > Sauvegardes");
    return scanForArchives(String(req.body?.folder ?? ""));
  });
  app.post<{ Body: { path?: string; recoveryKey?: string } }>("/setup/restore", async (req) => {
    if (engine.auth.isInitialized()) throw new DomainError("FORBIDDEN", "installation déjà configurée : restaurer depuis Paramètres > Sauvegardes");
    const manifest = await backup.stageRestore(null, String(req.body?.path ?? ""), String(req.body?.recoveryKey ?? ""), "RESTAURER");
    return { manifest, restartRequired: true };
  });

  return { app, engine, backup };
}

function rangeOf(q: { from?: string; to?: string }): { from: string; to: string } {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const from = q.from ?? start.toISOString();
  const to = q.to ?? new Date(start.getTime() + 86_400_000).toISOString();
  if (Number.isNaN(Date.parse(from)) || Number.isNaN(Date.parse(to))) throw new DomainError("VALIDATION", "période invalide");
  return { from: new Date(from).toISOString(), to: new Date(to).toISOString() };
}

function publicActor(actor: EngineActor) {
  return {
    userId: actor.userId,
    displayName: actor.displayName,
    employeeId: actor.employeeId,
    branchId: actor.branchId,
    terminalId: actor.terminalId,
    roleCodes: actor.roleCodes,
    permissions: [...actor.permissions],
    maxLineDiscountBp: actor.maxLineDiscountBp,
    maxTicketDiscountBp: actor.maxTicketDiscountBp
  };
}

/** Cherche les sauvegardes dans un dossier et ses sous-dossiers « Thunder-* » (un niveau). */
function scanForArchives(folder: string): { path: string; createdAt: string; sizeBytes: number; keyId: string }[] {
  if (!folder || !isAbsolute(folder) || !existsSync(folder)) throw new DomainError("VALIDATION", "dossier introuvable : vérifier que le support est branché");
  const dirs = [folder, ...readdirSync(folder).filter((d) => d.startsWith("Thunder-")).map((d) => join(folder, d))];
  const out: { path: string; createdAt: string; sizeBytes: number; keyId: string }[] = [];
  for (const d of dirs) {
    if (!statSync(d).isDirectory()) continue;
    for (const f of readdirSync(d).filter((x) => x.endsWith(ARCHIVE_EXTENSION))) {
      try {
        const buf = readFileSync(join(d, f));
        const { header } = readHeader(buf);
        out.push({ path: join(d, f), createdAt: header.createdAt, sizeBytes: buf.length, keyId: header.keyId });
      } catch {
        /* fichier non reconnu */
      }
    }
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
