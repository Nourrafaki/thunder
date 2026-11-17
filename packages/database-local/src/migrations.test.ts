import { describe, expect, it } from "vitest";
import { integrityCheck, migrate, openDatabase } from "./index.js";

describe("migrations", () => {
  it("applique toutes les migrations sur une base vide puis est idempotent", () => {
    const db = openDatabase({ path: ":memory:" });
    const first = migrate(db);
    expect(first.applied.length).toBeGreaterThan(0);
    const second = migrate(db);
    expect(second.applied).toEqual([]);
    expect(second.currentVersion).toBe(first.currentVersion);
    expect(integrityCheck(db).ok).toBe(true);
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as { name: string }[]).map(
      (r) => r.name
    );
    expect(tables).toEqual(expect.arrayContaining(["tenant", "branch", "terminal", "user", "product", "barcode", "sale", "sale_line", "payment", "cash_session", "stock_movement", "outbox_event", "audit_event"]));
    db.close();
  });
});
