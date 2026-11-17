import { randomUUID } from "node:crypto";
import type { LocalDatabase } from "@thunder/database-local";
import { DomainError, type Actor, type Permission } from "@thunder/domain";

/** Acteur authentifié enrichi du terminal et de l'employé associé. */
export interface EngineActor extends Actor {
  terminalId: string;
  displayName: string;
  employeeId: string | null;
  roleCodes: string[];
}

export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };

export interface EngineDeps {
  db: LocalDatabase;
  clock: Clock;
}

export const newId = (): string => randomUUID();

export function iso(clock: Clock): string {
  return clock.now().toISOString();
}

export function deviceOffsetMin(clock: Clock): number {
  return -clock.now().getTimezoneOffset();
}

export function notFound(entity: string, id: string): DomainError {
  return new DomainError("NOT_FOUND", `${entity} introuvable`, { entity, id });
}

export function normalizeSearch(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[ً-ْ]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function audit(
  deps: EngineDeps,
  actor: Pick<EngineActor, "tenantId" | "branchId" | "terminalId" | "userId"> | null,
  action: string,
  entityType: string | null,
  entityId: string | null,
  details: Record<string, unknown> = {},
  tenantIdOverride?: string
): void {
  deps.db
    .prepare(
      `INSERT INTO audit_event (id, tenant_id, branch_id, terminal_id, user_id, action, entity_type, entity_id, details_json, created_at, device_offset_min)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      newId(),
      tenantIdOverride ?? actor?.tenantId ?? "",
      actor?.branchId ?? null,
      actor?.terminalId ?? null,
      actor?.userId ?? null,
      action,
      entityType,
      entityId,
      JSON.stringify(details),
      iso(deps.clock),
      deviceOffsetMin(deps.clock)
    );
}

export function enqueueOutbox(
  deps: EngineDeps,
  actor: Pick<EngineActor, "tenantId" | "branchId" | "terminalId" | "userId">,
  type: string,
  payload: Record<string, unknown>
): string {
  const id = newId();
  deps.db
    .prepare(
      `INSERT INTO outbox_event (id, tenant_id, branch_id, terminal_id, author_user_id, type, schema_version, payload_json, created_at, device_offset_min)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`
    )
    .run(id, actor.tenantId, actor.branchId, actor.terminalId, actor.userId, type, JSON.stringify(payload), iso(deps.clock), deviceOffsetMin(deps.clock));
  return id;
}

export function hasPermission(actor: EngineActor, p: Permission): boolean {
  return actor.permissions.has(p);
}
