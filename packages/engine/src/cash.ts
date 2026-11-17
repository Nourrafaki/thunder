import { closeCash, DomainError, expectedCash, requirePermission, type CashSessionFigures } from "@thunder/domain";
import { cashMovementCommandSchema, closeCashSessionCommandSchema, openCashSessionCommandSchema } from "@thunder/contracts";
import { audit, enqueueOutbox, iso, newId, notFound, type EngineActor, type EngineDeps } from "./context.js";

export interface CashSessionView {
  id: string;
  terminalId: string;
  status: "open" | "closed";
  openedByUserId: string;
  openedByName: string;
  openedAt: string;
  openingMinor: number;
  blind: boolean;
  closedAt: string | null;
  closedByName: string | null;
  countedMinor: number | null;
  expectedMinor: number | null;
  varianceMinor: number | null;
  comment: string | null;
  figures: CashSessionFigures & { salesCount: number; returnsCount: number; byMethod: { method: string; grossMinor: number; refundsMinor: number }[] };
  movements: { id: string; kind: "in" | "out"; amountMinor: number; reason: string; userName: string; createdAt: string }[];
}

interface SessionRow {
  id: string;
  terminal_id: string;
  status: "open" | "closed";
  opened_by_user_id: string;
  opened_by_name: string;
  opened_at: string;
  opening_minor: number;
  blind: number;
  closed_at: string | null;
  closed_by_name: string | null;
  counted_minor: number | null;
  expected_minor: number | null;
  variance_minor: number | null;
  comment: string | null;
}

const SELECT_SESSION = `
  SELECT s.*, u.display_name AS opened_by_name, cu.display_name AS closed_by_name
  FROM cash_session s JOIN user u ON u.id = s.opened_by_user_id LEFT JOIN user cu ON cu.id = s.closed_by_user_id
  WHERE s.tenant_id = @tenantId`;

export class CashService {
  constructor(private readonly deps: EngineDeps) {}

  openSessionRow(actor: EngineActor): SessionRow | undefined {
    return this.deps.db.prepare(`${SELECT_SESSION} AND s.terminal_id = @terminalId AND s.status = 'open'`).get({ tenantId: actor.tenantId, terminalId: actor.terminalId }) as SessionRow | undefined;
  }

  requireOpenSession(actor: EngineActor): SessionRow {
    const row = this.openSessionRow(actor);
    if (!row) throw new DomainError("NO_OPEN_CASH_SESSION", "aucune session de caisse ouverte sur ce poste. Ouvrir la caisse avant d'encaisser.");
    return row;
  }

  current(actor: EngineActor): CashSessionView | null {
    const row = this.openSessionRow(actor);
    return row ? this.toView(row) : null;
  }

  get(actor: EngineActor, sessionId: string): CashSessionView {
    const row = this.deps.db.prepare(`${SELECT_SESSION} AND s.id = @id`).get({ tenantId: actor.tenantId, id: sessionId }) as SessionRow | undefined;
    if (!row) throw notFound("session de caisse", sessionId);
    if (row.opened_by_user_id !== actor.userId) requirePermission(actor, "cash.view_history");
    return this.toView(row);
  }

  history(actor: EngineActor, limit = 50): CashSessionView[] {
    requirePermission(actor, "cash.view_history");
    const rows = this.deps.db.prepare(`${SELECT_SESSION} ORDER BY s.opened_at DESC LIMIT @limit`).all({ tenantId: actor.tenantId, limit }) as SessionRow[];
    return rows.map((r) => this.toView(r));
  }

  figures(sessionId: string): CashSessionView["figures"] {
    const db = this.deps.db;
    const session = db.prepare("SELECT opening_minor FROM cash_session WHERE id = ?").get(sessionId) as { opening_minor: number };
    const byMethodRows = db
      .prepare(
        `SELECT method, SUM(CASE WHEN amount_minor > 0 THEN amount_minor ELSE 0 END) AS gross, SUM(CASE WHEN amount_minor < 0 THEN -amount_minor ELSE 0 END) AS refunds
         FROM payment WHERE cash_session_id = ? GROUP BY method ORDER BY method`
      )
      .all(sessionId) as { method: string; gross: number; refunds: number }[];
    const cash = byMethodRows.find((r) => r.method === "cash");
    const mv = db
      .prepare(`SELECT kind, SUM(amount_minor) AS total FROM cash_movement WHERE cash_session_id = ? GROUP BY kind`)
      .all(sessionId) as { kind: "in" | "out"; total: number }[];
    const counts = db
      .prepare(`SELECT kind, COUNT(*) AS n FROM sale WHERE cash_session_id = ? AND status = 'completed' GROUP BY kind`)
      .all(sessionId) as { kind: "sale" | "return"; n: number }[];
    return {
      openingMinor: session.opening_minor,
      cashSalesMinor: cash?.gross ?? 0,
      cashRefundsMinor: cash?.refunds ?? 0,
      cashInMinor: mv.find((m) => m.kind === "in")?.total ?? 0,
      cashOutMinor: mv.find((m) => m.kind === "out")?.total ?? 0,
      salesCount: counts.find((c) => c.kind === "sale")?.n ?? 0,
      returnsCount: counts.find((c) => c.kind === "return")?.n ?? 0,
      byMethod: byMethodRows.map((r) => ({ method: r.method, grossMinor: r.gross, refundsMinor: r.refunds }))
    };
  }

  private toView(row: SessionRow): CashSessionView {
    const movements = this.deps.db
      .prepare(`SELECT m.id, m.kind, m.amount_minor, m.reason, m.created_at, u.display_name FROM cash_movement m JOIN user u ON u.id = m.user_id WHERE m.cash_session_id = ? ORDER BY m.created_at`)
      .all(row.id) as { id: string; kind: "in" | "out"; amount_minor: number; reason: string; created_at: string; display_name: string }[];
    return {
      id: row.id,
      terminalId: row.terminal_id,
      status: row.status,
      openedByUserId: row.opened_by_user_id,
      openedByName: row.opened_by_name,
      openedAt: row.opened_at,
      openingMinor: row.opening_minor,
      blind: row.blind === 1,
      closedAt: row.closed_at,
      closedByName: row.closed_by_name,
      countedMinor: row.counted_minor,
      expectedMinor: row.expected_minor,
      varianceMinor: row.variance_minor,
      comment: row.comment,
      figures: this.figures(row.id),
      movements: movements.map((m) => ({ id: m.id, kind: m.kind, amountMinor: m.amount_minor, reason: m.reason, userName: m.display_name, createdAt: m.created_at }))
    };
  }

  open(actor: EngineActor, input: unknown): CashSessionView {
    requirePermission(actor, "cash.open");
    const cmd = openCashSessionCommandSchema.parse(input);
    if (this.openSessionRow(actor)) throw new DomainError("CASH_SESSION_ALREADY_OPEN", "une session est déjà ouverte sur ce poste");
    const id = newId();
    this.deps.db.transaction(() => {
      this.deps.db
        .prepare(`INSERT INTO cash_session (id, tenant_id, branch_id, terminal_id, status, opened_by_user_id, opened_at, opening_minor, blind) VALUES (?, ?, ?, ?, 'open', ?, ?, ?, ?)`)
        .run(id, actor.tenantId, actor.branchId, actor.terminalId, actor.userId, iso(this.deps.clock), cmd.openingMinor, cmd.blind ? 1 : 0);
      audit(this.deps, actor, "cash.opened", "cash_session", id, { openingMinor: cmd.openingMinor });
      enqueueOutbox(this.deps, actor, "cash_session.opened", { id, openingMinor: cmd.openingMinor });
    })();
    return this.get(actor, id);
  }

  movement(actor: EngineActor, input: unknown): CashSessionView {
    requirePermission(actor, "cash.movement");
    const cmd = cashMovementCommandSchema.parse(input);
    const session = this.requireOpenSession(actor);
    const id = newId();
    this.deps.db.transaction(() => {
      this.deps.db
        .prepare(`INSERT INTO cash_movement (id, tenant_id, cash_session_id, kind, amount_minor, reason, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, actor.tenantId, session.id, cmd.kind, cmd.amountMinor, cmd.reason, actor.userId, iso(this.deps.clock));
      audit(this.deps, actor, `cash.movement.${cmd.kind}`, "cash_movement", id, { amountMinor: cmd.amountMinor, reason: cmd.reason });
      enqueueOutbox(this.deps, actor, "cash_movement.recorded", { id, sessionId: session.id, kind: cmd.kind, amountMinor: cmd.amountMinor, reason: cmd.reason });
    })();
    return this.get(actor, session.id);
  }

  close(actor: EngineActor, input: unknown): CashSessionView {
    requirePermission(actor, "cash.close");
    const cmd = closeCashSessionCommandSchema.parse(input);
    const session = this.requireOpenSession(actor);
    const figures = this.figures(session.id);
    const closing = closeCash(figures, cmd.countedMinor);
    this.deps.db.transaction(() => {
      this.deps.db
        .prepare(`UPDATE cash_session SET status = 'closed', closed_by_user_id = ?, closed_at = ?, counted_minor = ?, expected_minor = ?, variance_minor = ?, comment = ? WHERE id = ? AND status = 'open'`)
        .run(actor.userId, iso(this.deps.clock), closing.countedMinor, closing.expectedMinor, closing.varianceMinor, cmd.comment ?? null, session.id);
      audit(this.deps, actor, "cash.closed", "cash_session", session.id, { ...closing });
      enqueueOutbox(this.deps, actor, "cash_session.closed", { id: session.id, ...closing, figures });
    })();
    return this.get(actor, session.id);
  }

  /** Attendu courant (utile à l'affichage, sans clôture à l'aveugle). */
  expectedNow(actor: EngineActor): number | null {
    const row = this.openSessionRow(actor);
    if (!row || row.blind === 1) return null;
    return expectedCash(this.figures(row.id));
  }
}
