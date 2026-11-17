import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import { join } from "node:path";
import { ZodError } from "zod";
import { loginCommandSchema, setupCommandSchema } from "@thunder/contracts";
import { DomainError, Engine, type EngineActor } from "@thunder/engine";
import { renderReceiptText } from "@thunder/printing";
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
  RETURN_EXCEEDS_SOLD: 422,
  PRODUCT_INACTIVE: 422
};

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
}

export function buildServer(options: ServerOptions): { app: FastifyInstance; engine: Engine } {
  const { config } = options;
  const engine = options.engine ?? new Engine({ databasePath: config.databasePath });
  const sessions = new SessionStore(config.sessionTtlMinutes * 60_000);
  const app = Fastify({ logger: options.logger ?? false, bodyLimit: 5 * 1024 * 1024 });

  app.register(cors, {
    origin: (origin, cb) => {
      // Requêtes sans origine (Electron, outils locaux) ou origine locale uniquement.
      if (!origin || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) cb(null, true);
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

  const PUBLIC = new Set(["/health", "/setup/status", "/setup", "/auth/login", "/auth/candidates"]);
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
  app.get("/users", async (req) => engine.auth.listUsers(req.actor));
  app.post("/users", async (req) => engine.auth.createUser(req.actor, req.body));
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
    const data = engine.sales.receiptData(req.actor, req.params.id, req.query.duplicate === "1", req.query.lang ?? "fr");
    const template = engine.sales.activeTemplate(req.actor);
    return reply.type("text/plain; charset=utf-8").send(renderReceiptText(data, template));
  });
  app.post<{ Params: { id: string } }>("/sales/:id/reprint", async (req) => engine.sales.reprint(req.actor, req.params.id));

  // --- Impression --------------------------------------------------------------
  app.get("/print/jobs", async (req) => engine.sales.pendingPrintJobs(req.actor).map((j) => ({ ...j, text: renderReceiptText(j.payload.data, j.payload.template) })));
  app.post<{ Params: { id: string }; Body: { ok: boolean; error?: string } }>("/print/jobs/:id/result", async (req) => {
    engine.sales.markPrintJob(req.actor, req.params.id, req.body.ok ? { ok: true } : { ok: false, error: req.body.error ?? "échec d'impression" });
    return { ok: true };
  });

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
  app.post<{ Body: { destinationPath?: string } }>("/backup", async (req) => {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const dest = req.body?.destinationPath ?? join(config.backupDir, `thunder-${stamp}.db`);
    return engine.backup(req.actor, dest);
  });

  return { app, engine };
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
