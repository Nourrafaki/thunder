import { DomainError } from "./money.js";

/** Permissions contrôlées par le moteur local (pas seulement par l'interface). */
export const PERMISSIONS = [
  "sale.create",
  "sale.discount.line",
  "sale.discount.ticket",
  "sale.return",
  "sale.void",
  "sale.reprint",
  "cash.open",
  "cash.close",
  "cash.movement",
  "cash.view_history",
  "catalog.view",
  "catalog.edit",
  "catalog.import",
  "catalog.view_cost",
  "stock.view",
  "stock.adjust",
  "reports.own",
  "reports.team",
  "reports.all",
  "users.manage",
  "settings.manage",
  "settings.theme",
  "settings.receipt",
  "audit.view",
  "backup.run",
  "backup.restore"
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export interface RolePreset {
  name: string;
  permissions: Permission[];
  maxLineDiscountBp: number;
  maxTicketDiscountBp: number;
}

export const ROLE_PRESETS: Record<string, RolePreset> = {
  owner: {
    name: "Propriétaire / gérant",
    permissions: [...PERMISSIONS],
    maxLineDiscountBp: 10_000,
    maxTicketDiscountBp: 10_000
  },
  branch_manager: {
    name: "Responsable d'établissement",
    permissions: [
      "sale.create", "sale.discount.line", "sale.discount.ticket", "sale.return", "sale.void", "sale.reprint",
      "cash.open", "cash.close", "cash.movement", "cash.view_history",
      "catalog.view", "catalog.edit", "catalog.import", "catalog.view_cost",
      "stock.view", "stock.adjust", "reports.own", "reports.team", "settings.receipt", "settings.theme", "backup.run"
    ],
    maxLineDiscountBp: 5_000,
    maxTicketDiscountBp: 3_000
  },
  cashier: {
    name: "Caissier",
    permissions: [
      "sale.create", "sale.discount.line", "sale.reprint",
      "cash.open", "cash.close", "cash.movement", "catalog.view", "reports.own"
    ],
    maxLineDiscountBp: 1_000,
    maxTicketDiscountBp: 0
  },
  accountant: {
    name: "Comptable",
    permissions: ["reports.all", "cash.view_history", "audit.view", "catalog.view", "stock.view"],
    maxLineDiscountBp: 0,
    maxTicketDiscountBp: 0
  }
};

export interface Actor {
  userId: string;
  tenantId: string;
  branchId: string;
  permissions: ReadonlySet<Permission>;
  maxLineDiscountBp: number;
  maxTicketDiscountBp: number;
}

export function can(actor: Actor, permission: Permission): boolean {
  return actor.permissions.has(permission);
}

export function requirePermission(actor: Actor, permission: Permission): void {
  if (!can(actor, permission)) {
    throw new DomainError("FORBIDDEN", `droit requis : ${permission}`, { permission });
  }
}

/** Refus dans le moteur d'une remise au-delà du plafond du rôle (recette §13). */
export function assertDiscountAllowed(actor: Actor, scope: "line" | "ticket", effectiveBp: number): void {
  const perm: Permission = scope === "line" ? "sale.discount.line" : "sale.discount.ticket";
  requirePermission(actor, perm);
  const cap = scope === "line" ? actor.maxLineDiscountBp : actor.maxTicketDiscountBp;
  if (effectiveBp > cap) {
    throw new DomainError("DISCOUNT_ABOVE_CAP", `remise ${scope} au-delà du plafond autorisé`, { effectiveBp, cap });
  }
}
