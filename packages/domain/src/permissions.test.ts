import { describe, expect, it } from "vitest";
import { assertDiscountAllowed, ROLE_PRESETS, requirePermission, type Actor } from "./permissions.js";

const actorFor = (role: string): Actor => {
  const preset = ROLE_PRESETS[role]!;
  return {
    userId: "u",
    tenantId: "t",
    branchId: "b",
    permissions: new Set(preset.permissions),
    maxLineDiscountBp: preset.maxLineDiscountBp,
    maxTicketDiscountBp: preset.maxTicketDiscountBp
  };
};

describe("permissions", () => {
  it("un caissier ne peut pas faire de retour", () => {
    expect(() => requirePermission(actorFor("cashier"), "sale.return")).toThrow(/sale.return/);
  });
  it("recette §13 : remise interdite refusée dans le moteur", () => {
    expect(() => assertDiscountAllowed(actorFor("cashier"), "line", 2000)).toThrow(/plafond/);
    expect(() => assertDiscountAllowed(actorFor("cashier"), "ticket", 100)).toThrow(/sale.discount.ticket/);
    expect(() => assertDiscountAllowed(actorFor("cashier"), "line", 1000)).not.toThrow();
    expect(() => assertDiscountAllowed(actorFor("owner"), "ticket", 10000)).not.toThrow();
  });
});
