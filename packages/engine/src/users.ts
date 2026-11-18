import { randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { DomainError, PERMISSIONS, requirePermission, type Permission } from "@thunder/domain";
import { hashPin } from "./auth.js";
import { audit, type EngineActor, type EngineDeps } from "./context.js";

/**
 * Administration des comptes (cahier des charges §4) : un compte individuel par personne,
 * plusieurs rôles possibles, désactivation sans suppression (l'historique des ventes reste
 * attribué), PIN réinitialisable par un gérant et modifiable par son titulaire.
 */

export interface UserAdminView {
  id: string;
  username: string;
  displayName: string;
  isActive: boolean;
  isLocked: boolean;
  lockedUntil: string | null;
  roleCodes: string[];
  isEmployee: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  isSelf: boolean;
}

export interface RoleView {
  code: string;
  name: string;
  permissions: Permission[];
  maxLineDiscountBp: number;
  maxTicketDiscountBp: number;
  userCount: number;
}

const pinSchema = z.string().regex(/^\d{4,12}$/, "le PIN doit contenir 4 à 12 chiffres");

export const updateUserSchema = z.object({
  displayName: z.string().trim().min(1).max(100).optional(),
  roleCodes: z.array(z.string()).min(1, "au moins un rôle").optional(),
  isActive: z.boolean().optional(),
  isEmployee: z.boolean().optional()
});

interface UserRow {
  id: string;
  username: string;
  display_name: string;
  is_active: number;
  locked_until: string | null;
  created_at: string;
  pin_hash: string;
  pin_salt: string;
}

export class UsersService {
  constructor(private readonly deps: EngineDeps) {}

  private row(actor: EngineActor, userId: string): UserRow {
    const r = this.deps.db.prepare("SELECT * FROM user WHERE id = ? AND tenant_id = ?").get(userId, actor.tenantId) as UserRow | undefined;
    if (!r) throw new DomainError("NOT_FOUND", "utilisateur introuvable", { userId });
    return r;
  }

  private rolesOf(userId: string): string[] {
    return (this.deps.db.prepare("SELECT r.code FROM user_role ur JOIN role r ON r.id = ur.role_id WHERE ur.user_id = ? ORDER BY r.code").all(userId) as { code: string }[]).map((r) => r.code);
  }

  /** Nombre de gérants actifs autres que `exceptUserId`. */
  private otherActiveOwners(actor: EngineActor, exceptUserId: string): number {
    return (
      this.deps.db
        .prepare(
          `SELECT COUNT(DISTINCT u.id) AS n FROM user u JOIN user_role ur ON ur.user_id = u.id JOIN role r ON r.id = ur.role_id
           WHERE u.tenant_id = ? AND u.is_active = 1 AND r.code = 'owner' AND u.id <> ?`
        )
        .get(actor.tenantId, exceptUserId) as { n: number }
    ).n;
  }

  list(actor: EngineActor): UserAdminView[] {
    requirePermission(actor, "users.manage");
    const now = this.deps.clock.now();
    const rows = this.deps.db
      .prepare(
        `SELECT u.*, (SELECT COUNT(*) FROM employee e WHERE e.user_id = u.id AND e.is_active = 1) AS emp,
           (SELECT MAX(a.created_at) FROM audit_event a WHERE a.user_id = u.id AND a.action = 'login.succeeded') AS last_login
         FROM user u WHERE u.tenant_id = ? ORDER BY u.is_active DESC, u.display_name`
      )
      .all(actor.tenantId) as (UserRow & { emp: number; last_login: string | null })[];
    return rows.map((r) => ({
      id: r.id,
      username: r.username,
      displayName: r.display_name,
      isActive: r.is_active === 1,
      isLocked: !!r.locked_until && new Date(r.locked_until) > now,
      lockedUntil: r.locked_until,
      roleCodes: this.rolesOf(r.id),
      isEmployee: r.emp > 0,
      lastLoginAt: r.last_login,
      createdAt: r.created_at,
      isSelf: r.id === actor.userId
    }));
  }

  roles(actor: EngineActor): RoleView[] {
    requirePermission(actor, "users.manage");
    const rows = this.deps.db
      .prepare(
        `SELECT r.id, r.code, r.name, r.max_line_discount_bp, r.max_ticket_discount_bp,
           (SELECT COUNT(*) FROM user_role ur JOIN user u ON u.id = ur.user_id WHERE ur.role_id = r.id AND u.is_active = 1) AS n
         FROM role r WHERE r.tenant_id = ? ORDER BY r.max_line_discount_bp DESC, r.code`
      )
      .all(actor.tenantId) as { id: string; code: string; name: string; max_line_discount_bp: number; max_ticket_discount_bp: number; n: number }[];
    return rows.map((r) => ({
      code: r.code,
      name: r.name,
      permissions: (this.deps.db.prepare("SELECT permission FROM role_permission WHERE role_id = ?").all(r.id) as { permission: string }[])
        .map((p) => p.permission as Permission)
        .sort((a, b) => PERMISSIONS.indexOf(a) - PERMISSIONS.indexOf(b)),
      maxLineDiscountBp: r.max_line_discount_bp,
      maxTicketDiscountBp: r.max_ticket_discount_bp,
      userCount: r.n
    }));
  }

  /**
   * Modifie nom, rôles, statut actif et statut d'employé. Garde-fous :
   * on ne se désactive pas soi-même, on ne retire pas son propre droit d'administration,
   * il reste toujours au moins un gérant actif, seul un gérant attribue ou retire le rôle gérant.
   */
  update(actor: EngineActor, userId: string, input: unknown): UserAdminView {
    requirePermission(actor, "users.manage");
    const cmd = updateUserSchema.parse(input);
    const target = this.row(actor, userId);
    const isSelf = userId === actor.userId;
    const actorIsOwner = actor.roleCodes.includes("owner");
    const currentRoles = this.rolesOf(userId);
    const db = this.deps.db;

    if (cmd.isActive === false && isSelf) throw new DomainError("VALIDATION", "vous ne pouvez pas désactiver votre propre compte");
    if (cmd.roleCodes) {
      const known = (db.prepare("SELECT id, code FROM role WHERE tenant_id = ?").all(actor.tenantId) as { id: string; code: string }[]);
      for (const c of cmd.roleCodes) if (!known.some((k) => k.code === c)) throw new DomainError("VALIDATION", `rôle inconnu : ${c}`);
      const ownerChange = currentRoles.includes("owner") !== cmd.roleCodes.includes("owner");
      if (ownerChange && !actorIsOwner) throw new DomainError("FORBIDDEN", "seul un gérant peut attribuer ou retirer le rôle gérant");
      if (isSelf && currentRoles.includes("owner") && !cmd.roleCodes.includes("owner")) {
        throw new DomainError("VALIDATION", "vous ne pouvez pas retirer votre propre rôle de gérant");
      }
    }
    const losesOwner =
      currentRoles.includes("owner") && target.is_active === 1 && ((cmd.roleCodes && !cmd.roleCodes.includes("owner")) || cmd.isActive === false);
    if (losesOwner && this.otherActiveOwners(actor, userId) === 0) throw new DomainError("VALIDATION", "il doit rester au moins un gérant actif");
    if (cmd.isActive !== undefined && currentRoles.includes("owner") && !actorIsOwner) {
      throw new DomainError("FORBIDDEN", "seul un gérant peut désactiver ou réactiver un gérant");
    }

    db.transaction(() => {
      if (cmd.displayName) {
        db.prepare("UPDATE user SET display_name = ? WHERE id = ?").run(cmd.displayName, userId);
        db.prepare("UPDATE employee SET display_name = ? WHERE user_id = ?").run(cmd.displayName, userId);
      }
      if (cmd.roleCodes) {
        db.prepare("DELETE FROM user_role WHERE user_id = ?").run(userId);
        const ins = db.prepare("INSERT INTO user_role (user_id, role_id) SELECT ?, id FROM role WHERE tenant_id = ? AND code = ?");
        for (const c of new Set(cmd.roleCodes)) ins.run(userId, actor.tenantId, c);
      }
      if (cmd.isActive !== undefined) {
        db.prepare("UPDATE user SET is_active = ? WHERE id = ?").run(cmd.isActive ? 1 : 0, userId);
        // L'historique reste attribué ; un compte inactif n'apparaît plus comme réalisateur possible.
        db.prepare("UPDATE employee SET is_active = ? WHERE user_id = ?").run(cmd.isActive ? 1 : 0, userId);
      }
      if (cmd.isEmployee !== undefined && cmd.isActive !== false) {
        const emp = db.prepare("SELECT id FROM employee WHERE user_id = ?").get(userId) as { id: string } | undefined;
        if (cmd.isEmployee && !emp) {
          db.prepare("INSERT INTO employee (id, tenant_id, user_id, display_name, created_at) VALUES (?, ?, ?, ?, ?)").run(
            crypto.randomUUID(),
            actor.tenantId,
            userId,
            cmd.displayName ?? target.display_name,
            this.deps.clock.now().toISOString()
          );
        } else if (emp) db.prepare("UPDATE employee SET is_active = ? WHERE id = ?").run(cmd.isEmployee ? 1 : 0, emp.id);
      }
      const details: Record<string, unknown> = {};
      if (cmd.displayName) details.displayName = cmd.displayName;
      if (cmd.roleCodes) details.roles = { before: currentRoles, after: [...new Set(cmd.roleCodes)].sort() };
      if (cmd.isActive !== undefined) details.isActive = cmd.isActive;
      if (cmd.isEmployee !== undefined) details.isEmployee = cmd.isEmployee;
      const action = cmd.isActive === false ? "user.deactivated" : cmd.isActive === true && target.is_active === 0 ? "user.reactivated" : "user.updated";
      audit(this.deps, actor, action, "user", userId, details);
    })();
    return this.list(actor).find((u) => u.id === userId)!;
  }

  /** Réinitialisation par un gérant : nouveau PIN communiqué de vive voix, verrou levé. */
  resetPin(actor: EngineActor, userId: string, newPin: unknown): void {
    requirePermission(actor, "users.manage");
    const pin = pinSchema.parse(newPin);
    const target = this.row(actor, userId);
    if (this.rolesOf(userId).includes("owner") && userId !== actor.userId && !actor.roleCodes.includes("owner")) {
      throw new DomainError("FORBIDDEN", "seul un gérant peut réinitialiser le PIN d'un gérant");
    }
    this.setPin(target.id, pin);
    audit(this.deps, actor, "user.pin_reset", "user", userId, {});
  }

  unlock(actor: EngineActor, userId: string): void {
    requirePermission(actor, "users.manage");
    this.row(actor, userId);
    this.deps.db.prepare("UPDATE user SET failed_attempts = 0, locked_until = NULL WHERE id = ?").run(userId);
    audit(this.deps, actor, "user.unlocked", "user", userId, {});
  }

  /** Changement de son propre PIN : l'ancien PIN est exigé. */
  changeOwnPin(actor: EngineActor, currentPin: string, newPin: unknown): void {
    const pin = pinSchema.parse(newPin);
    const me = this.row(actor, actor.userId);
    const expected = Buffer.from(me.pin_hash, "hex");
    const given = Buffer.from(hashPin(String(currentPin ?? ""), me.pin_salt), "hex");
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
      audit(this.deps, actor, "user.pin_change_failed", "user", actor.userId, {});
      // Code distinct de UNAUTHENTICATED : la session reste valide, seul le PIN saisi est faux.
      throw new DomainError("INVALID_PIN", "PIN actuel incorrect");
    }
    if (currentPin === pin) throw new DomainError("VALIDATION", "le nouveau PIN doit être différent de l'actuel");
    this.setPin(me.id, pin);
    audit(this.deps, actor, "user.pin_changed", "user", actor.userId, {});
  }

  private setPin(userId: string, pin: string): void {
    const salt = randomBytes(16).toString("hex");
    this.deps.db.prepare("UPDATE user SET pin_hash = ?, pin_salt = ?, failed_attempts = 0, locked_until = NULL WHERE id = ?").run(hashPin(pin, salt), salt, userId);
  }
}
