import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { DomainError, ROLE_PRESETS, type Permission } from "@thunder/domain";
import { createUserCommandSchema, type SetupCommand } from "@thunder/contracts";
import { audit, iso, newId, type EngineActor, type EngineDeps } from "./context.js";

const MAX_ATTEMPTS = 5;
const LOCK_MINUTES = 5;

export function hashPin(pin: string, salt: string): string {
  return scryptSync(pin, salt, 32).toString("hex");
}

interface UserRow {
  id: string;
  tenant_id: string;
  username: string;
  display_name: string;
  pin_hash: string;
  pin_salt: string;
  is_active: number;
  failed_attempts: number;
  locked_until: string | null;
}

/** Catégories créées à l'installation selon le type de caisse (nom, couleur). */
export const STARTER_CATEGORIES: Record<string, [string, string][]> = {
  retail: [["Épicerie", "#d97706"], ["Boissons", "#2563eb"], ["Frais", "#0891b2"], ["Fruits et légumes", "#65a30d"], ["Hygiène", "#64748b"]],
  restaurant: [["Entrées", "#65a30d"], ["Plats", "#dc2626"], ["Desserts", "#db2777"], ["Boissons chaudes", "#a16207"], ["Boissons fraîches", "#0891b2"]],
  salon: [["Coupes", "#2563eb"], ["Couleurs", "#db2777"], ["Soins", "#0d9488"], ["Barbe", "#a16207"], ["Produits", "#64748b"]]
};

export class AuthService {
  constructor(private readonly deps: EngineDeps) {}

  isInitialized(): boolean {
    return !!this.deps.db.prepare("SELECT 1 FROM tenant LIMIT 1").get();
  }

  /** Installation locale : une seule entreprise par base (multi-tenant prévu dans le schéma). */
  defaultTenantId(): string {
    const row = this.deps.db.prepare("SELECT id FROM tenant ORDER BY created_at LIMIT 1").get() as { id: string } | undefined;
    if (!row) throw new DomainError("NOT_FOUND", "aucune entreprise configurée : lancer l'assistant de configuration");
    return row.id;
  }

  setup(cmd: SetupCommand): { tenantId: string; branchId: string; terminalId: string; ownerUserId: string } {
    if (this.isInitialized()) throw new DomainError("VALIDATION", "l'installation est déjà configurée");
    const db = this.deps.db;
    const now = iso(this.deps.clock);
    const tenantId = newId();
    const branchId = newId();
    const terminalId = newId();
    const ownerUserId = newId();
    db.transaction(() => {
      db.prepare("INSERT INTO tenant (id, name, activity, currency, country, settings_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
        tenantId, cmd.tenantName, cmd.activity, cmd.currency, cmd.country, JSON.stringify({ timezone: cmd.timezone }), now
      );
      db.prepare("INSERT INTO branch (id, tenant_id, code, name, timezone, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(
        branchId, tenantId, cmd.branchCode, cmd.branchName, cmd.timezone, now
      );
      db.prepare("INSERT INTO terminal (id, tenant_id, branch_id, code, name, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(
        terminalId, tenantId, branchId, cmd.terminalCode, cmd.terminalName, now
      );
      for (const [code, preset] of Object.entries(ROLE_PRESETS)) {
        const roleId = newId();
        db.prepare("INSERT INTO role (id, tenant_id, code, name, max_line_discount_bp, max_ticket_discount_bp) VALUES (?, ?, ?, ?, ?, ?)").run(
          roleId, tenantId, code, preset.name, preset.maxLineDiscountBp, preset.maxTicketDiscountBp
        );
        const ins = db.prepare("INSERT INTO role_permission (role_id, permission) VALUES (?, ?)");
        for (const p of preset.permissions) ins.run(roleId, p);
      }
      this.insertUser(tenantId, ownerUserId, cmd.owner.displayName, cmd.owner.username, cmd.owner.pin, ["owner"], true, now);
      // Catégories de départ adaptées au type de caisse choisi (modifiables ensuite dans le Catalogue).
      const insCat = db.prepare("INSERT INTO category (id, tenant_id, parent_id, name, color, sort_order) VALUES (?, ?, NULL, ?, ?, ?)");
      (STARTER_CATEGORIES[cmd.activity] ?? []).forEach(([name, color], i) => insCat.run(newId(), tenantId, name, color, i));
      audit(this.deps, { tenantId, branchId, terminalId, userId: ownerUserId }, "setup.completed", "tenant", tenantId, { activity: cmd.activity });
    })();
    return { tenantId, branchId, terminalId, ownerUserId };
  }

  private insertUser(tenantId: string, userId: string, displayName: string, username: string, pin: string, roleCodes: string[], isEmployee: boolean, now: string): void {
    const db = this.deps.db;
    if (!/^\d{4,12}$/.test(pin)) throw new DomainError("VALIDATION", "le PIN doit contenir 4 à 12 chiffres");
    const salt = randomBytes(16).toString("hex");
    db.prepare("INSERT INTO user (id, tenant_id, username, display_name, pin_hash, pin_salt, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      userId, tenantId, username.trim().toLowerCase(), displayName, hashPin(pin, salt), salt, now
    );
    const roleIds = db.prepare("SELECT id, code FROM role WHERE tenant_id = ?").all(tenantId) as { id: string; code: string }[];
    for (const code of roleCodes) {
      const role = roleIds.find((r) => r.code === code);
      if (!role) throw new DomainError("VALIDATION", `rôle inconnu : ${code}`);
      db.prepare("INSERT INTO user_role (user_id, role_id) VALUES (?, ?)").run(userId, role.id);
    }
    if (isEmployee) {
      db.prepare("INSERT INTO employee (id, tenant_id, user_id, display_name, created_at) VALUES (?, ?, ?, ?, ?)").run(newId(), tenantId, userId, displayName, now);
    }
  }

  createUser(actor: EngineActor, input: unknown): { userId: string } {
    if (!actor.permissions.has("users.manage")) throw new DomainError("FORBIDDEN", "droit requis : users.manage");
    const cmd = createUserCommandSchema.parse(input);
    if (cmd.roleCodes.includes("owner") && !actor.roleCodes.includes("owner")) {
      throw new DomainError("FORBIDDEN", "seul un gérant peut créer un compte gérant");
    }
    if (!/^[a-z0-9][a-z0-9._-]{1,31}$/.test(cmd.username.trim().toLowerCase())) {
      throw new DomainError("VALIDATION", "identifiant : 2 à 32 caractères, lettres sans accent, chiffres, point, tiret ou souligné");
    }
    const existing = this.deps.db.prepare("SELECT 1 FROM user WHERE tenant_id = ? AND username = ?").get(actor.tenantId, cmd.username.trim().toLowerCase());
    if (existing) throw new DomainError("VALIDATION", "nom d'utilisateur déjà utilisé");
    const userId = newId();
    this.deps.db.transaction(() => {
      this.insertUser(actor.tenantId, userId, cmd.displayName, cmd.username, cmd.pin, cmd.roleCodes, cmd.isEmployee, iso(this.deps.clock));
      audit(this.deps, actor, "user.created", "user", userId, { roleCodes: cmd.roleCodes });
    })();
    return { userId };
  }

  listUsers(actor: EngineActor): { id: string; username: string; displayName: string; isActive: boolean; roleCodes: string[] }[] {
    if (!actor.permissions.has("users.manage")) throw new DomainError("FORBIDDEN", "droit requis : users.manage");
    const rows = this.deps.db.prepare("SELECT id, username, display_name, is_active FROM user WHERE tenant_id = ? ORDER BY display_name").all(actor.tenantId) as { id: string; username: string; display_name: string; is_active: number }[];
    return rows.map((r) => ({ id: r.id, username: r.username, displayName: r.display_name, isActive: r.is_active === 1, roleCodes: this.roleCodesOf(r.id) }));
  }

  listEmployees(actor: EngineActor): { id: string; displayName: string; userId: string | null }[] {
    const rows = this.deps.db.prepare("SELECT id, display_name, user_id FROM employee WHERE tenant_id = ? AND is_active = 1 ORDER BY display_name").all(actor.tenantId) as { id: string; display_name: string; user_id: string | null }[];
    return rows.map((r) => ({ id: r.id, displayName: r.display_name, userId: r.user_id }));
  }

  /** Liste publique des comptes pour l'écran de connexion (sans aucun secret). */
  loginCandidates(): { username: string; displayName: string }[] {
    if (!this.isInitialized()) return [];
    const rows = this.deps.db.prepare("SELECT username, display_name FROM user WHERE tenant_id = ? AND is_active = 1 ORDER BY display_name").all(this.defaultTenantId()) as { username: string; display_name: string }[];
    return rows.map((r) => ({ username: r.username, displayName: r.display_name }));
  }

  private roleCodesOf(userId: string): string[] {
    return (this.deps.db.prepare("SELECT r.code FROM user_role ur JOIN role r ON r.id = ur.role_id WHERE ur.user_id = ?").all(userId) as { code: string }[]).map((r) => r.code);
  }

  /** Connexion par PIN individuel avec limitation des essais (§10). */
  loginWithPin(username: string, pin: string, terminalId: string): EngineActor {
    const db = this.deps.db;
    const tenantId = this.defaultTenantId();
    const user = db.prepare("SELECT * FROM user WHERE tenant_id = ? AND username = ?").get(tenantId, username.trim().toLowerCase()) as UserRow | undefined;
    const now = this.deps.clock.now();
    if (!user || user.is_active !== 1) {
      audit(this.deps, null, "login.failed", "user", null, { username }, tenantId);
      throw new DomainError("UNAUTHENTICATED", "identifiant ou PIN incorrect");
    }
    if (user.locked_until && new Date(user.locked_until) > now) {
      throw new DomainError("LOCKED", `compte verrouillé jusqu'à ${user.locked_until}`, { lockedUntil: user.locked_until });
    }
    const expected = Buffer.from(user.pin_hash, "hex");
    const given = Buffer.from(hashPin(pin, user.pin_salt), "hex");
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
      const attempts = user.failed_attempts + 1;
      const lockedUntil = attempts >= MAX_ATTEMPTS ? new Date(now.getTime() + LOCK_MINUTES * 60_000).toISOString() : null;
      db.prepare("UPDATE user SET failed_attempts = ?, locked_until = ? WHERE id = ?").run(lockedUntil ? 0 : attempts, lockedUntil, user.id);
      audit(this.deps, null, "login.failed", "user", user.id, { attempts, lockedUntil }, tenantId);
      throw new DomainError("UNAUTHENTICATED", "identifiant ou PIN incorrect");
    }
    db.prepare("UPDATE user SET failed_attempts = 0, locked_until = NULL WHERE id = ?").run(user.id);
    const actor = this.buildActor(user.id, terminalId);
    audit(this.deps, actor, "login.succeeded", "user", user.id);
    return actor;
  }

  buildActor(userId: string, terminalId: string): EngineActor {
    const db = this.deps.db;
    const user = db.prepare("SELECT * FROM user WHERE id = ?").get(userId) as UserRow | undefined;
    if (!user || user.is_active !== 1) throw new DomainError("UNAUTHENTICATED", "utilisateur inactif");
    const terminal = db.prepare("SELECT id, branch_id FROM terminal WHERE id = ? AND tenant_id = ?").get(terminalId, user.tenant_id) as { id: string; branch_id: string } | undefined;
    if (!terminal) throw new DomainError("NOT_FOUND", "terminal inconnu pour cette entreprise");
    const roles = db
      .prepare("SELECT r.id, r.code, r.max_line_discount_bp, r.max_ticket_discount_bp FROM user_role ur JOIN role r ON r.id = ur.role_id WHERE ur.user_id = ?")
      .all(userId) as { id: string; code: string; max_line_discount_bp: number; max_ticket_discount_bp: number }[];
    const permissions = new Set<Permission>();
    let maxLine = 0;
    let maxTicket = 0;
    for (const r of roles) {
      maxLine = Math.max(maxLine, r.max_line_discount_bp);
      maxTicket = Math.max(maxTicket, r.max_ticket_discount_bp);
      for (const p of db.prepare("SELECT permission FROM role_permission WHERE role_id = ?").all(r.id) as { permission: string }[]) {
        permissions.add(p.permission as Permission);
      }
    }
    const employee = db.prepare("SELECT id FROM employee WHERE user_id = ? AND is_active = 1").get(userId) as { id: string } | undefined;
    return {
      userId: user.id,
      tenantId: user.tenant_id,
      branchId: terminal.branch_id,
      terminalId: terminal.id,
      displayName: user.display_name,
      employeeId: employee?.id ?? null,
      roleCodes: roles.map((r) => r.code),
      permissions,
      maxLineDiscountBp: maxLine,
      maxTicketDiscountBp: maxTicket
    };
  }

  /** Terminal par défaut de l'installation (un poste pour le pilote). */
  defaultTerminalId(): string {
    const row = this.deps.db.prepare("SELECT id FROM terminal ORDER BY created_at LIMIT 1").get() as { id: string } | undefined;
    if (!row) throw new DomainError("NOT_FOUND", "aucun terminal configuré");
    return row.id;
  }

  installationInfo(): { initialized: boolean; tenantName?: string; currency?: string; branchName?: string; terminalName?: string; activity?: string } {
    if (!this.isInitialized()) return { initialized: false };
    const t = this.deps.db.prepare("SELECT name, currency, activity FROM tenant ORDER BY created_at LIMIT 1").get() as { name: string; currency: string; activity: string };
    const b = this.deps.db.prepare("SELECT name FROM branch ORDER BY created_at LIMIT 1").get() as { name: string };
    const term = this.deps.db.prepare("SELECT name FROM terminal ORDER BY created_at LIMIT 1").get() as { name: string };
    return { initialized: true, tenantName: t.name, currency: t.currency, activity: t.activity, branchName: b.name, terminalName: term.name };
  }
}
