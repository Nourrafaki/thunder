import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { renderReceiptText } from "@thunder/printing";
import { Engine } from "./engine.js";
import type { EngineActor } from "./context.js";

let engine: Engine;
let owner: EngineActor;
let cashier: EngineActor;
let terminalId: string;
let shampoo: string;
let coffee: string;
let haircut: string;
let amineEmployeeId: string;

const key = (() => {
  let n = 0;
  return () => `test-key-${++n}-${Date.now()}`;
})();

function freshEngine(path = ":memory:"): Engine {
  const e = new Engine({ databasePath: path });
  const ids = e.auth.setup({
    tenantName: "Épicerie Test",
    activity: "retail",
    currency: "MAD",
    country: "MA",
    timezone: "Africa/Casablanca",
    branchName: "Boutique",
    branchCode: "S1",
    terminalName: "Caisse 1",
    terminalCode: "C1",
    owner: { displayName: "Amine", username: "amine", pin: "1234" }
  });
  terminalId = ids.terminalId;
  return e;
}

beforeEach(() => {
  engine = freshEngine();
  owner = engine.auth.loginWithPin("amine", "1234", terminalId);
  amineEmployeeId = owner.employeeId!;
  engine.auth.createUser(owner, { displayName: "Sara", username: "sara", pin: "2222", roleCodes: ["cashier"] });
  cashier = engine.auth.loginWithPin("sara", "2222", terminalId);
  shampoo = engine.catalog.upsertProduct(owner, { name: "Sunsilk 180 ml", priceMinor: 1400, taxRateBp: 2000, barcodes: ["6221155025302"], costMinor: 1100, stockThresholdMilli: 2000 }).id;
  coffee = engine.catalog.upsertProduct(owner, { name: "Café Tiger", priceMinor: 2000, taxRateBp: 2000, barcodes: ["6111251841251"], isFavorite: true }).id;
  haircut = engine.catalog.upsertProduct(owner, { name: "Coupe homme", kind: "service", priceMinor: 20000, taxRateBp: 0, trackStock: false }).id;
  engine.stock.adjust(owner, { productId: shampoo, qtyMilli: 10000, kind: "receipt", reason: "réception initiale" });
  engine.stock.adjust(owner, { productId: coffee, qtyMilli: 1000, kind: "receipt", reason: "réception initiale" });
});

afterEach(() => engine.close());

describe("type de caisse choisi à l'installation", () => {
  it("chaque type crée ses catégories de départ et son apparence", () => {
    for (const [activity, expected] of [["retail", "Épicerie"], ["restaurant", "Plats"], ["salon", "Coupes"]] as const) {
      const e = new Engine({ databasePath: ":memory:" });
      const ids = e.auth.setup({ tenantName: "T", activity, currency: "MAD", country: "MA", timezone: "Africa/Casablanca", branchName: "B", branchCode: "S1", terminalName: "C", terminalCode: "C1", owner: { displayName: "A", username: "amine", pin: "1234" } });
      const a = e.auth.loginWithPin("amine", "1234", ids.terminalId);
      const cats = e.catalog.listCategories(a).map((c) => c.name);
      expect(cats).toContain(expected);
      expect(cats).toHaveLength(5);
      expect(e.auth.installationInfo().activity).toBe(activity);
      expect(e.themes.editorState(a).defaultBody.preset).toBe(activity);
      e.close();
    }
  });
});

describe("authentification", () => {
  it("refuse un mauvais PIN et verrouille après 5 essais", () => {
    for (let i = 0; i < 5; i++) expect(() => engine.auth.loginWithPin("sara", "0000", terminalId)).toThrow();
    expect(() => engine.auth.loginWithPin("sara", "2222", terminalId)).toThrow(/verrouillé/);
  });
  it("construit les droits depuis les rôles", () => {
    expect(cashier.permissions.has("sale.create")).toBe(true);
    expect(cashier.permissions.has("sale.return")).toBe(false);
    expect(cashier.maxLineDiscountBp).toBe(1000);
  });
});

describe("catalogue", () => {
  it("scan d'un article connu", () => {
    const r = engine.catalog.scan(cashier, "6221155025302");
    expect(r.product.id).toBe(shampoo);
    expect(r.product.stockMilli).toBe(10000);
    expect(r.product.costMinor).toBeNull(); // coût masqué au caissier
  });
  it("code inconnu : aucun produit inventé, création soumise aux droits", () => {
    expect(() => engine.catalog.scan(cashier, "0000000000000")).toThrow(/inconnu/);
    try {
      engine.catalog.scan(cashier, "0000000000000");
    } catch (e) {
      expect((e as { details?: { canCreate: boolean } }).details?.canCreate).toBe(false);
    }
  });
  it("recherche unique : code exact prioritaire, sinon tolérance aux accents", () => {
    expect(engine.catalog.search(cashier, "6111251841251").exact).toBe(true);
    const r = engine.catalog.search(cashier, "cafe tiger");
    expect(r.exact).toBe(false);
    expect(r.products.map((p) => p.id)).toEqual([coffee]);
  });
  it("refuse un code-barres en double", () => {
    expect(() => engine.catalog.upsertProduct(owner, { name: "Autre", priceMinor: 100, barcodes: ["6221155025302"] })).toThrow(/déjà attribué/);
  });
  it("import : aperçu avec erreurs et doublons, puis import définitif", () => {
    const rows = [
      { name: "Lait 1L", barcode: "6111000000001", price: "7,50", taxRate: "0", category: "Frais", stock: "12" },
      { name: "Doublon catalogue", barcode: "6221155025302", price: "10" },
      { name: "Prix invalide", barcode: "6111000000002", price: "abc" }
    ];
    const preview = engine.catalog.importPreview(owner, rows);
    expect(preview.errors).toHaveLength(1);
    expect(preview.toSkip).toBe(1);
    expect(() => engine.catalog.importCommit(owner, rows)).toThrow(/corriger/);
    const result = engine.catalog.importCommit(owner, rows.slice(0, 2));
    expect(result.imported).toBe(1);
    const lait = engine.catalog.search(owner, "6111000000001").products[0]!;
    expect(lait.priceMinor).toBe(750);
    expect(lait.stockMilli).toBe(12000);
    expect(lait.categoryName).toBe("Frais");
    expect(() => engine.catalog.importPreview(cashier, rows)).toThrow(/catalog.import/);
  });
});

describe("caisse et vente", () => {
  it("refuse d'encaisser sans session ouverte", () => {
    expect(() =>
      engine.sales.complete(cashier, { idempotencyKey: key(), lines: [{ productId: coffee, qtyMilli: 1000 }], payments: [{ method: "cash", amountMinor: 2000 }] })
    ).toThrow(/session/);
  });

  it("vente espèces avec rendu, stock, ticket et outbox dans une même transaction", () => {
    engine.cash.open(cashier, { openingMinor: 50000 });
    const { sale } = engine.sales.complete(cashier, {
      idempotencyKey: key(),
      lines: [{ productId: shampoo, qtyMilli: 2000 }, { productId: coffee, qtyMilli: 1000 }],
      payments: [{ method: "cash", amountMinor: 5000 }]
    });
    expect(sale.number).toBe("S1-C1-000001");
    expect(sale.totals.totalMinor).toBe(4800);
    expect(sale.changeMinor).toBe(200);
    expect(sale.paidMinor).toBe(4800);
    expect(sale.payments).toEqual([expect.objectContaining({ method: "cash", amountMinor: 4800 })]);
    expect(sale.lines[0]?.performerEmployeeId).toBe(cashier.employeeId);
    expect(engine.catalog.get(cashier, shampoo).stockMilli).toBe(8000);
    expect(engine.catalog.get(cashier, coffee).stockMilli).toBe(0);
    expect(engine.outboxPending(cashier).map((e) => e.type)).toContain("sale.completed");
    const jobs = engine.sales.pendingPrintJobs(cashier);
    expect(jobs).toHaveLength(1);
    const text = renderReceiptText(jobs[0]!.payload.data, jobs[0]!.payload.template);
    expect(text).toContain("S1-C1-000001");
    expect(text).toContain("Épicerie Test");
    expect(text).toContain("50.00"); // espèces reçues
    expect(text).toContain("2.00"); // rendu
  });

  it("recette §13 : le même événement envoyé 3 fois ne crée qu'une vente et un seul effet de stock", () => {
    engine.cash.open(cashier, { openingMinor: 0 });
    const cmd = { idempotencyKey: key(), lines: [{ productId: shampoo, qtyMilli: 1000 }], payments: [{ method: "cash" as const, amountMinor: 1400 }] };
    const a = engine.sales.complete(cashier, cmd);
    const b = engine.sales.complete(cashier, cmd);
    const c = engine.sales.complete(cashier, cmd);
    expect(a.replayed).toBe(false);
    expect(b.replayed).toBe(true);
    expect(c.sale.id).toBe(a.sale.id);
    expect(engine.sales.list(cashier)).toHaveLength(1);
    expect(engine.catalog.get(cashier, shampoo).stockMilli).toBe(9000);
  });

  it("recette §13 : remise interdite refusée dans le moteur, pas seulement dans l'interface", () => {
    engine.cash.open(cashier, { openingMinor: 0 });
    expect(() =>
      engine.sales.complete(cashier, { idempotencyKey: key(), lines: [{ productId: coffee, qtyMilli: 1000, discount: { kind: "percent", value: 2000 } }], payments: [{ method: "cash", amountMinor: 2000 }] })
    ).toThrow(/plafond/);
    expect(() =>
      engine.sales.complete(cashier, { idempotencyKey: key(), lines: [{ productId: coffee, qtyMilli: 1000 }], ticketDiscount: { kind: "fixed", value: 100 }, payments: [{ method: "cash", amountMinor: 2000 }] })
    ).toThrow(/sale.discount.ticket/);
    const ok = engine.sales.complete(cashier, { idempotencyKey: key(), lines: [{ productId: coffee, qtyMilli: 1000, discount: { kind: "percent", value: 1000, reason: "fidélité" } }], payments: [{ method: "cash", amountMinor: 1800 }] });
    expect(ok.sale.totals.totalMinor).toBe(1800);
  });

  it("refuse un paiement incomplet et un rendu sur carte", () => {
    engine.cash.open(cashier, { openingMinor: 0 });
    expect(() => engine.sales.complete(cashier, { idempotencyKey: key(), lines: [{ productId: coffee, qtyMilli: 1000 }], payments: [{ method: "cash", amountMinor: 1000 }] })).toThrow(/incomplet/);
    expect(() => engine.sales.complete(cashier, { idempotencyKey: key(), lines: [{ productId: coffee, qtyMilli: 1000 }], payments: [{ method: "card_terminal", amountMinor: 2500 }] })).toThrow(/espèces/);
  });

  it("recette §13 : fond 500 + ventes espèces 800 − sortie 100 ; compté 1 180 → écart −20", () => {
    engine.cash.open(cashier, { openingMinor: 50000 });
    engine.sales.complete(cashier, { idempotencyKey: key(), lines: [{ productId: haircut, qtyMilli: 4000 }], payments: [{ method: "cash", amountMinor: 80000 }] });
    engine.cash.movement(cashier, { kind: "out", amountMinor: 10000, reason: "achat fournitures" });
    const closed = engine.cash.close(cashier, { countedMinor: 118000, comment: "écart à examiner" });
    expect(closed.expectedMinor).toBe(120000);
    expect(closed.varianceMinor).toBe(-2000);
    expect(closed.status).toBe("closed");
    expect(engine.cash.current(cashier)).toBeNull();
    expect(() => engine.cash.history(cashier)).toThrow(/cash.view_history/);
    expect(engine.cash.history(owner)).toHaveLength(1);
  });

  it("une seule session ouverte par poste", () => {
    engine.cash.open(cashier, { openingMinor: 0 });
    expect(() => engine.cash.open(owner, { openingMinor: 0 })).toThrow(/déjà ouverte/);
  });

  it("panier en attente puis reprise", () => {
    const { id } = engine.sales.holdCart(cashier, { label: "client bleu", cart: { lines: [{ productId: coffee, qtyMilli: 2000 }] } });
    expect(engine.sales.listHeld(cashier)).toHaveLength(1);
    const cart = engine.sales.takeHeld(cashier, id) as { lines: { qtyMilli: number }[] };
    expect(cart.lines[0]?.qtyMilli).toBe(2000);
    expect(engine.sales.listHeld(cashier)).toHaveLength(0);
  });
});

describe("retours et montants par employé", () => {
  it("recette §5.4.1 : Amine réalise 200, Sara encaisse 200, Youssef rembourse 50", () => {
    engine.auth.createUser(owner, { displayName: "Youssef", username: "youssef", pin: "3333", roleCodes: ["branch_manager"] });
    const youssef = engine.auth.loginWithPin("youssef", "3333", terminalId);
    engine.cash.open(cashier, { openingMinor: 0 });
    const { sale } = engine.sales.complete(cashier, {
      idempotencyKey: key(),
      lines: [{ productId: haircut, qtyMilli: 1000, performerEmployeeId: amineEmployeeId }],
      payments: [{ method: "cash", amountMinor: 20000 }]
    });
    // retour partiel de 50 MAD (le quart de la prestation) par Youssef
    expect(() => engine.sales.returnSale(cashier, { idempotencyKey: key(), originalSaleId: sale.id, lines: [{ saleLineId: sale.lines[0]!.id, qtyMilli: 250 }], refundMethod: "cash", reason: "geste commercial" })).toThrow(/sale.return/);
    const ret = engine.sales.returnSale(youssef, { idempotencyKey: key(), originalSaleId: sale.id, lines: [{ saleLineId: sale.lines[0]!.id, qtyMilli: 250 }], refundMethod: "cash", reason: "geste commercial" });
    expect(ret.sale.kind).toBe("return");
    expect(ret.sale.totals.totalMinor).toBe(-5000);
    expect(ret.sale.originalNumber).toBe(sale.number);

    const report = engine.reports.employeeAmounts(owner, { from: "2000-01-01T00:00:00.000Z", to: "2100-01-01T00:00:00.000Z" });
    const amine = report.revenue.find((r) => r.employeeId === amineEmployeeId)!;
    expect(amine.inclTaxMinor).toBe(15000);
    expect(report.collections.find((c) => c.cashierUserId === cashier.userId)?.grossMinor).toBe(20000);
    expect(report.collections.find((c) => c.cashierUserId === youssef.userId)?.refundsMinor).toBe(5000);
    expect(report.companyNetCollectionsMinor).toBe(15000);
    expect(report.companyRevenueInclTaxMinor).toBe(15000);

    // le personnel ne voit aucun rapport (décision du gérant, D19) : refus par le moteur, pas seulement l'écran
    expect(() => engine.reports.employeeAmounts(cashier, report)).toThrow(/reports.own/);

    // la caisse reflète le remboursement en espèces
    const session = engine.cash.current(cashier)!;
    expect(session.figures.cashSalesMinor).toBe(20000);
    expect(session.figures.cashRefundsMinor).toBe(5000);
  });

  it("retour partiel : stock et quantités cohérents, pas de dépassement, idempotent", () => {
    engine.cash.open(owner, { openingMinor: 0 });
    const { sale } = engine.sales.complete(owner, { idempotencyKey: key(), lines: [{ productId: shampoo, qtyMilli: 3000 }], payments: [{ method: "cash", amountMinor: 4200 }] });
    const line = sale.lines[0]!;
    const k = key();
    const r1 = engine.sales.returnSale(owner, { idempotencyKey: k, originalSaleId: sale.id, lines: [{ saleLineId: line.id, qtyMilli: 1000 }], refundMethod: "cash", reason: "défaut" });
    const r2 = engine.sales.returnSale(owner, { idempotencyKey: k, originalSaleId: sale.id, lines: [{ saleLineId: line.id, qtyMilli: 1000 }], refundMethod: "cash", reason: "défaut" });
    expect(r2.replayed).toBe(true);
    expect(r1.sale.totals.totalMinor).toBe(-1400);
    expect(engine.catalog.get(owner, shampoo).stockMilli).toBe(8000);
    expect(engine.sales.get(owner, sale.id).lines[0]?.returnedQtyMilli).toBe(1000);
    expect(() => engine.sales.returnSale(owner, { idempotencyKey: key(), originalSaleId: sale.id, lines: [{ saleLineId: line.id, qtyMilli: 2500 }], refundMethod: "cash", reason: "trop" })).toThrow(/supérieure/);
    const rest = engine.sales.returnSale(owner, { idempotencyKey: key(), originalSaleId: sale.id, lines: [{ saleLineId: line.id, qtyMilli: 2000 }], refundMethod: "cash", reason: "reste" });
    expect(rest.sale.totals.totalMinor).toBe(-2800);
  });

  it("prestation partagée 60/40 attribuée sans doublon", () => {
    engine.cash.open(owner, { openingMinor: 0 });
    engine.sales.complete(owner, {
      idempotencyKey: key(),
      lines: [{ productId: haircut, qtyMilli: 1000, shares: [{ employeeId: amineEmployeeId, shareBp: 6000 }, { employeeId: cashier.employeeId!, shareBp: 4000 }] }],
      payments: [{ method: "cash", amountMinor: 20000 }]
    });
    const report = engine.reports.employeeAmounts(owner, { from: "2000-01-01T00:00:00.000Z", to: "2100-01-01T00:00:00.000Z" });
    expect(report.revenue.find((r) => r.employeeId === amineEmployeeId)?.inclTaxMinor).toBe(12000);
    expect(report.revenue.find((r) => r.employeeId === cashier.employeeId)?.inclTaxMinor).toBe(8000);
    expect(report.companyRevenueInclTaxMinor).toBe(20000);
  });

  it("synthèse journalière", () => {
    engine.cash.open(owner, { openingMinor: 0 });
    engine.sales.complete(owner, { idempotencyKey: key(), lines: [{ productId: coffee, qtyMilli: 1000 }], payments: [{ method: "card_terminal", amountMinor: 2000 }] });
    engine.sales.complete(owner, { idempotencyKey: key(), lines: [{ productId: shampoo, qtyMilli: 1000 }], payments: [{ method: "cash", amountMinor: 1400 }] });
    const s = engine.reports.summary(owner, { from: "2000-01-01T00:00:00.000Z", to: "2100-01-01T00:00:00.000Z" });
    expect(s.salesCount).toBe(2);
    expect(s.netRevenueMinor).toBe(3400);
    expect(s.byMethod).toEqual([{ method: "card_terminal", netMinor: 2000 }, { method: "cash", netMinor: 1400 }]);
    expect(s.topProducts[0]?.productId).toBe(coffee);
    expect(() => engine.reports.summary(cashier, s)).toThrow(/droit requis : reports/);
  });
});

describe("impression et stock", () => {
  it("imprimante en panne : vente conservée, échec visible, réessai sans nouvelle vente, réimpression = duplicata", () => {
    engine.cash.open(owner, { openingMinor: 0 });
    const { sale } = engine.sales.complete(owner, { idempotencyKey: key(), lines: [{ productId: coffee, qtyMilli: 1000 }], payments: [{ method: "cash", amountMinor: 2000 }] });
    const job = engine.sales.pendingPrintJobs(owner)[0]!;
    engine.sales.markPrintJob(owner, job.id, { ok: false, error: "imprimante déconnectée" });
    expect(engine.sales.get(owner, sale.id).printStatus).toBe("failed");
    expect(engine.health().failedPrintJobs).toBe(1);
    expect(engine.sales.pendingPrintJobs(owner)[0]?.lastError).toContain("déconnectée");
    engine.sales.markPrintJob(owner, job.id, { ok: true });
    expect(engine.sales.get(owner, sale.id).printStatus).toBe("printed");
    expect(engine.sales.list(owner)).toHaveLength(1);
    engine.sales.reprint(owner, sale.id);
    const dup = engine.sales.pendingPrintJobs(owner)[0]!;
    expect(dup.isDuplicate).toBe(true);
    expect(renderReceiptText(dup.payload.data, dup.payload.template)).toContain("DUPLICATA");
  });

  it("alertes de seuil et mouvements tracés", () => {
    engine.cash.open(owner, { openingMinor: 0 });
    engine.sales.complete(owner, { idempotencyKey: key(), lines: [{ productId: shampoo, qtyMilli: 9000 }], payments: [{ method: "cash", amountMinor: 12600 }] });
    const low = engine.stock.levels(owner, { lowOnly: true });
    expect(low.map((l) => l.productId)).toContain(shampoo);
    expect(engine.stock.movements(owner, shampoo).map((m) => m.kind)).toEqual(["sale", "receipt"]);
    expect(() => engine.stock.adjust(cashier, { productId: shampoo, qtyMilli: 1000, kind: "correction", reason: "x" })).toThrow(/stock.adjust/);
  });
});

describe("persistance hors ligne", () => {
  it("vente puis redémarrage : vente, paiement et événement en attente retrouvés", async () => {
    const dir = mkdtempSync(join(tmpdir(), "thunder-"));
    const path = join(dir, "thunder.db");
    const e1 = freshEngine(path);
    const a = e1.auth.loginWithPin("amine", "1234", terminalId);
    const p = e1.catalog.upsertProduct(a, { name: "Pain", priceMinor: 120 });
    e1.cash.open(a, { openingMinor: 10000 });
    const { sale } = e1.sales.complete(a, { idempotencyKey: "restart-key-0001", lines: [{ productId: p.id, qtyMilli: 2000 }], payments: [{ method: "cash", amountMinor: 240 }] });
    const backupPath = join(dir, "backup.db");
    const backup = await e1.backup(a, backupPath);
    expect(backup.totalPages).toBeGreaterThan(0);
    e1.close();

    const e2 = new Engine({ databasePath: path });
    const t = e2.auth.defaultTerminalId();
    const again = e2.auth.loginWithPin("amine", "1234", t);
    const found = e2.sales.get(again, sale.id);
    expect(found.totals.totalMinor).toBe(240);
    expect(found.payments).toHaveLength(1);
    expect(e2.cash.current(again)?.figures.cashSalesMinor).toBe(240);
    expect(e2.outboxPending(again).length).toBeGreaterThan(0);
    expect(e2.sales.complete(again, { idempotencyKey: "restart-key-0001", lines: [{ productId: p.id, qtyMilli: 2000 }], payments: [{ method: "cash", amountMinor: 240 }] }).replayed).toBe(true);
    e2.close();

    const e3 = new Engine({ databasePath: backupPath });
    expect(e3.health().ok).toBe(true);
    expect(e3.sales.list(e3.auth.loginWithPin("amine", "1234", e3.auth.defaultTerminalId()))).toHaveLength(1);
    e3.close();
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("réglages d'impression du poste", () => {
  it("valeurs par défaut lisibles par tous, modification réservée au gérant", () => {
    expect(engine.settings.printer(cashier)).toMatchObject({ transport: "none", paperWidthMm: 80, codePage: "cp858", mode: "text", receiptLang: "fr" });
    expect(() => engine.settings.updatePrinter(cashier, { transport: "tcp", host: "192.168.1.50" })).toThrow(/settings.manage/);
    const s = engine.settings.updatePrinter(owner, { transport: "tcp", host: "192.168.1.50", paperWidthMm: 58 });
    expect(s).toMatchObject({ transport: "tcp", host: "192.168.1.50", port: 9100, paperWidthMm: 58 });
    expect(engine.settings.printer(cashier).paperWidthMm).toBe(58);
  });
  it("refuse une configuration incohérente", () => {
    expect(() => engine.settings.updatePrinter(owner, { transport: "windows" })).toThrow(/imprimante Windows/);
    expect(() => engine.settings.updatePrinter(owner, { transport: "file", filePath: "x.bin", receiptLang: "ar", mode: "text" })).toThrow(/mode image/);
    expect(() => engine.settings.updatePrinter(owner, { paperWidthMm: 72 })).toThrow();
  });
  it("le ticket fige la largeur et la langue au moment de la vente", () => {
    engine.settings.updatePrinter(owner, { transport: "file", filePath: "ticket.bin", paperWidthMm: 58, mode: "raster", receiptLang: "ar" });
    engine.cash.open(owner, { openingMinor: 0 });
    const { sale } = engine.sales.complete(owner, { idempotencyKey: key(), lines: [{ productId: coffee, qtyMilli: 1000 }], payments: [{ method: "cash", amountMinor: 2000 }] });
    const job = engine.sales.latestPrintJobFor(owner, sale.id)!;
    expect(job.payload.template.paperWidthMm).toBe(58);
    expect(job.payload.data.lang).toBe("ar");
    engine.settings.updatePrinter(owner, { paperWidthMm: 80, receiptLang: "fr", mode: "text" });
    expect(engine.sales.getPrintJob(owner, job.id).payload.template.paperWidthMm).toBe(58);
    const dup = engine.sales.reprint(owner, sale.id);
    expect(engine.sales.latestPrintJobFor(owner, sale.id)?.id).toBe(dup.printJobId);
  });
  it("ouverture manuelle du tiroir tracée et soumise aux droits", () => {
    engine.recordDrawerOpen(cashier, "monnaie");
    expect(engine.auditTrail(owner).some((a) => a.action === "cash.drawer_opened")).toBe(true);
    engine.auth.createUser(owner, { displayName: "Compta", username: "compta", pin: "4444", roleCodes: ["accountant"] });
    const compta = engine.auth.loginWithPin("compta", "4444", terminalId);
    expect(() => engine.recordDrawerOpen(compta, "x")).toThrow(/cash.movement/);
  });
});

describe("rapport Z / X de caisse", () => {
  it("journée complète : ventes, promotion, retour, mouvements, TVA, écart ; numéro Z séquentiel", () => {
    const session = engine.cash.open(owner, { openingMinor: 50000 });
    engine.promotions.upsert(owner, { name: "Shampoing à 10", kind: "price", value: 1000, productIds: [shampoo] });
    const s1 = engine.sales.complete(owner, { idempotencyKey: key(), lines: [{ productId: shampoo, qtyMilli: 2000 }, { productId: coffee, qtyMilli: 1000 }], payments: [{ method: "cash", amountMinor: 4000 }] }).sale;
    engine.sales.complete(owner, { idempotencyKey: key(), lines: [{ productId: haircut, qtyMilli: 1000 }], payments: [{ method: "card_terminal", amountMinor: 20000 }] });
    engine.sales.returnSale(owner, { idempotencyKey: key(), originalSaleId: s1.id, lines: [{ saleLineId: s1.lines[1]!.id, qtyMilli: 1000 }], refundMethod: "cash", reason: "erreur" });
    engine.cash.movement(owner, { kind: "in", amountMinor: 1000, reason: "monnaie" });

    const x = engine.zReport(owner, session.id);
    expect(x.kind).toBe("X");
    expect(x.number).toBeNull();

    engine.cash.close(owner, { countedMinor: 53000 });
    const z = engine.zReport(owner, session.id);
    expect(z.kind).toBe("Z");
    expect(z.number).toBe(1);
    expect(z.sales).toMatchObject({ count: 2, grossMinor: 4800 + 20000, totalMinor: 4000 + 20000 });
    expect(z.promotions).toEqual([{ name: "Shampoing à 10", lines: 1, discountMinor: 800 }]);
    expect(z.returns).toMatchObject({ count: 1, totalMinor: -2000 });
    expect(z.netMinor).toBe(22000);
    expect(z.methods).toEqual(expect.arrayContaining([{ method: "cash", netMinor: 2000 }, { method: "card_terminal", netMinor: 20000 }]));
    expect(z.vat.reduce((a, v) => a + v.inclTaxMinor, 0)).toBe(22000);
    expect(z.vat.find((v) => v.rateBp === 2000)?.taxMinor).toBe(333); // 2 000,00 TTC à 20 % → 333 de TVA
    expect(z.session.expectedMinor).toBe(50000 + 4000 + 1000 - 2000);
    expect(z.session.varianceMinor).toBe(0);
    expect(z.firstTicket).toBeTruthy();

    // deuxième journée : Z numéro 2
    const s2 = engine.cash.open(owner, { openingMinor: 0 });
    engine.cash.close(owner, { countedMinor: 0 });
    expect(engine.zReport(owner, s2.id).number).toBe(2);
  });

  it("texte imprimable dans la largeur du papier ; réservé à la direction", async () => {
    const { zReportText } = await import("./zreport.js");
    const session = engine.cash.open(owner, { openingMinor: 0 });
    engine.cash.close(owner, { countedMinor: 0 });
    const z = engine.zReport(owner, session.id);
    for (const cols of [32, 48]) {
      const lines = zReportText(z, cols);
      expect(lines.some((l) => l.includes("RAPPORT Z No 0001"))).toBe(true);
      expect(lines.every((l) => !/[àâéèêëîïôûùç]/i.test(l))).toBe(true);
    }
    expect(() => engine.zReport(cashier, session.id)).toThrow(/cash.view_history/);
  });
});

describe("promotions automatiques", () => {
  beforeEach(() => engine.cash.open(owner, { openingMinor: 0 }));
  const sell = (lines: { productId: string; qtyMilli: number; discount?: { kind: "percent"; value: number } }[], pay: number) =>
    engine.sales.complete(owner, { idempotencyKey: key(), lines, payments: [{ method: "cash", amountMinor: pay }] }).sale;

  it("prix promo appliqué par le moteur, motif enregistré sur la ligne", () => {
    engine.promotions.upsert(owner, { name: "Shampoing à 10", kind: "price", value: 1000, productIds: [shampoo] });
    const s = sell([{ productId: shampoo, qtyMilli: 2000 }], 2000);
    expect(s.totals.totalMinor).toBe(2000); // 2 × 10,00 au lieu de 2 × 14,00
    expect(s.lines[0]!.discountMinor).toBe(800);
    const reason = (engine["deps"] as { db: { prepare: (q: string) => { get: (id: string) => { discount_reason: string } } } }).db.prepare("SELECT discount_reason FROM sale_line WHERE id = ?").get(s.lines[0]!.id).discount_reason;
    expect(reason).toBe("Promo : Shampoing à 10");
  });

  it("2 achetés = 1 offert sur une catégorie ; la plus avantageuse l'emporte", () => {
    const cat = engine.catalog.upsertCategory(owner, { name: "Boissons" }).id;
    const ver = engine.catalog.get(owner, coffee).version;
    engine.catalog.upsertProduct(owner, { id: coffee, expectedVersion: ver, name: "Café Tiger", priceMinor: 2000, taxRateBp: 2000, barcodes: ["6111251841251"], categoryId: cat });
    engine.promotions.upsert(owner, { name: "2+1", kind: "buy_get", qtyA: 2, qtyB: 1, categoryIds: [cat] });
    engine.promotions.upsert(owner, { name: "−10 %", kind: "percent", value: 1000, productIds: [coffee] });
    engine.stock.adjust(owner, { productId: coffee, qtyMilli: 5000, kind: "receipt", reason: "test" });
    expect(sell([{ productId: coffee, qtyMilli: 3000 }], 4000).totals.totalMinor).toBe(4000); // 2+1 (−20,00) > −10 % (−6,00)
    expect(sell([{ productId: coffee, qtyMilli: 1000 }], 1800).totals.totalMinor).toBe(1800); // seul −10 % s'applique
  });

  it("une remise manuelle remplace la promotion (pas de cumul)", () => {
    engine.promotions.upsert(owner, { name: "−50 %", kind: "percent", value: 5000, productIds: [shampoo] });
    expect(sell([{ productId: shampoo, qtyMilli: 1000, discount: { kind: "percent", value: 1000 } }], 1260).totals.totalMinor).toBe(1260);
  });

  it("promotion désactivée, pas encore commencée ou terminée : ignorée", () => {
    const p = engine.promotions.upsert(owner, { name: "Bientôt", kind: "percent", value: 5000, productIds: [shampoo], startsAt: "2099-01-01T00:00:00.000Z" });
    expect(engine.promotions.live(owner)).toHaveLength(0);
    engine.promotions.upsert(owner, { ...p, startsAt: null, endsAt: "2000-01-01T00:00:00.000Z" });
    expect(engine.promotions.live(owner)).toHaveLength(0);
    engine.promotions.upsert(owner, { ...p, startsAt: null, endsAt: null, isActive: false });
    expect(sell([{ productId: shampoo, qtyMilli: 1000 }], 1400).totals.totalMinor).toBe(1400);
    engine.promotions.remove(owner, p.id);
    expect(engine.promotions.list(owner)).toHaveLength(0);
  });

  it("droits et validations", () => {
    expect(() => engine.promotions.upsert(cashier, { name: "X", kind: "percent", value: 1000, productIds: [shampoo] })).toThrow(/catalog.edit/);
    expect(() => engine.promotions.upsert(owner, { name: "Sans cible", kind: "percent", value: 1000 })).toThrow(/au moins un article/);
    expect(() => engine.promotions.upsert(owner, { name: "Lot", kind: "bundle", qtyA: 1, value: 500, productIds: [shampoo] })).toThrow(/2 ou plus/);
    expect(engine.promotions.live(cashier)).toEqual([]);
  });
});

describe("balance (articles au poids)", () => {
  /** Construit une étiquette EAN-13 « préfixe + PLU + valeur » avec sa clé de contrôle. */
  const label = (prefix: string, plu: string, value: string) => {
    const body = prefix + plu + value;
    let sum = 0;
    for (let i = 0; i < 12; i++) sum += Number(body[i]) * (i % 2 === 0 ? 1 : 3);
    return body + String((10 - (sum % 10)) % 10);
  };
  let tomatoes: string;
  beforeEach(() => {
    tomatoes = engine.catalog.upsertProduct(owner, { name: "Tomates", unit: "kg", sku: "123", priceMinor: 800, taxRateBp: 0 }).id;
  });

  it("désactivé par défaut : une étiquette de balance reste un code inconnu", () => {
    expect(engine.settings.scale(owner).barcodes.enabled).toBe(false);
    expect(() => engine.catalog.scan(owner, label("21", "00123", "01250"))).toThrow(/code-barres inconnu/);
  });

  it("étiquette au poids : PLU retrouvé par la référence, 1,250 kg ajouté", () => {
    engine.settings.updateScale(owner, { barcodes: { enabled: true } });
    const r = engine.catalog.scan(owner, label("21", "00123", "01250"));
    expect(r.product.id).toBe(tomatoes);
    expect(r.qtyMilli).toBe(1250);
    engine.cash.open(owner, { openingMinor: 0 });
    const sale = engine.sales.complete(owner, {
      idempotencyKey: key(),
      lines: [{ productId: r.product.id, qtyMilli: r.qtyMilli }],
      payments: [{ method: "cash", amountMinor: 1000 }]
    });
    expect(sale.sale.totals.totalMinor).toBe(1000); // 1,250 kg × 8,00 = 10,00
  });

  it("étiquette au prix : la quantité est déduite du prix unitaire, au gramme près", () => {
    engine.settings.updateScale(owner, { barcodes: { enabled: true, content: "price" } });
    const r = engine.catalog.scan(owner, label("22", "00123", "00600")); // 6,00 MAD à 8,00 le kg
    expect(r.qtyMilli).toBe(750);
  });

  it("clé de contrôle fausse ou PLU inconnu : refus explicite, jamais un mauvais article", () => {
    engine.settings.updateScale(owner, { barcodes: { enabled: true } });
    const good = label("21", "00123", "01250");
    const bad = good.slice(0, 12) + String((Number(good[12]) + 1) % 10);
    expect(() => engine.catalog.scan(owner, bad)).toThrow(/clé de contrôle/);
    expect(() => engine.catalog.scan(owner, label("21", "00999", "01250"))).toThrow(/PLU 999/);
  });

  it("le PLU peut aussi être un code-barres de l'article ; un vrai EAN reste prioritaire", () => {
    engine.settings.updateScale(owner, { barcodes: { enabled: true } });
    const bananas = engine.catalog.upsertProduct(owner, { name: "Bananes", unit: "kg", priceMinor: 1500, barcodes: ["2100456"] }).id;
    expect(engine.catalog.scan(owner, label("21", "00456", "00500")).product.id).toBe(bananas);
    expect(engine.catalog.scan(owner, "6111251841251").product.id).toBe(coffee);
  });

  it("réglages de la balance réservés au gérant", () => {
    expect(() => engine.settings.updateScale(cashier, { connection: "serial" })).toThrow(/settings.manage/);
    expect(engine.settings.updateScale(owner, { connection: "serial", baudRate: 9600, request: "ENQ" })).toMatchObject({ connection: "serial", request: "ENQ" });
  });
});

describe("modèles de ticket versionnés (§5.5)", () => {
  const logo = { width: 16, height: 2, monoBase64: Buffer.from([0xff, 0x00, 0x0f, 0xf0]).toString("base64") };
  const body = (over: Record<string, unknown> = {}) => ({
    header: { businessName: "Épicerie Test", lines: ["12 rue des Fleurs", "Tél. {{terminal}}"] },
    footer: { lines: ["Merci, ticket {{number}}"] },
    ...over
  });

  it("modèle par défaut tant qu'aucune version n'est active", () => {
    const t = engine.sales.activeTemplate(owner);
    expect(t.version).toBe(0);
    expect(t.header.businessName).toBe("Épicerie Test");
    expect(t.footer.lines).toEqual(["Merci de votre visite"]);
  });

  it("un brouillon ne change pas le ticket en service ; l'activation oui ; restauration possible", () => {
    const v1 = engine.receipts.saveDraft(owner, body());
    expect(v1.version).toBe(1);
    expect(v1.isActive).toBe(false);
    expect(engine.sales.activeTemplate(owner).version).toBe(0);
    expect(engine.receipts.editorState(owner).draft?.id).toBe(v1.id);
    engine.receipts.activate(owner, v1.id);
    expect(engine.sales.activeTemplate(owner).footer.lines).toEqual(["Merci, ticket {{number}}"]);
    const v2 = engine.receipts.saveDraft(owner, body({ footer: { lines: ["À bientôt"] } }));
    engine.receipts.activate(owner, v2.id);
    expect(engine.sales.activeTemplate(owner).version).toBe(2);
    engine.receipts.activate(owner, v1.id); // restauration
    expect(engine.sales.activeTemplate(owner).version).toBe(1);
    expect(engine.receipts.versions(owner).filter((v) => v.isActive)).toHaveLength(1);
    expect(engine.receipts.versions(owner)[0]?.authorName).toBe("Amine");
    engine.receipts.deactivateAll(owner);
    expect(engine.sales.activeTemplate(owner).version).toBe(0);
  });

  it("refuse balises, caractères de contrôle, variables inconnues et textes trop longs", () => {
    expect(() => engine.receipts.saveDraft(owner, body({ header: { businessName: "<script>x</script>", lines: [] } }))).toThrow(/interdits/);
    expect(() => engine.receipts.saveDraft(owner, body({ footer: { lines: ["\u001b@ hack"] } }))).toThrow(/interdits/);
    expect(() => engine.receipts.saveDraft(owner, body({ footer: { lines: ["{{total}}"] } }))).toThrow(/variables autorisées/);
    expect(() => engine.receipts.saveDraft(owner, body({ footer: { lines: ["x".repeat(65)] } }))).toThrow(/64/);
    expect(() => engine.receipts.saveDraft(owner, body({ footer: { lines: Array(7).fill("x") } }))).toThrow(/6 lignes/);
  });

  it("valide le logo et refuse un bitmap incohérent", () => {
    expect(engine.receipts.saveDraft(owner, body({ logo })).hasLogo).toBe(true);
    expect(() => engine.receipts.saveDraft(owner, body({ logo: { ...logo, height: 3 } }))).toThrow(/logo/);
    expect(() => engine.receipts.saveDraft(owner, body({ logo: { ...logo, width: 12 } }))).toThrow(/multiple de 8/);
  });

  it("réservé au droit settings.receipt", () => {
    expect(() => engine.receipts.saveDraft(cashier, body())).toThrow(/settings.receipt/);
    expect(() => engine.receipts.versions(cashier)).toThrow(/settings.receipt/);
  });

  it("un ancien ticket se réimprime avec sa version d'origine ; le logo est référencé, pas copié", () => {
    const v1 = engine.receipts.activate(owner, engine.receipts.saveDraft(owner, body({ logo })).id);
    engine.cash.open(owner, { openingMinor: 0 });
    const { sale } = engine.sales.complete(owner, { idempotencyKey: key(), lines: [{ productId: coffee, qtyMilli: 1000 }], payments: [{ method: "cash", amountMinor: 2000 }] });
    const job = engine.sales.latestPrintJobFor(owner, sale.id)!;
    expect(job.payload.template.version).toBe(v1.version);
    expect(job.payload.template.logoRef).toBe(v1.id);
    expect(JSON.stringify(job.payload)).not.toContain(logo.monoBase64);
    expect(engine.receipts.logoFor(cashier, job.payload.template.logoRef)).toEqual(logo);

    engine.receipts.activate(owner, engine.receipts.saveDraft(owner, body({ footer: { lines: ["Nouveau pied"] } })).id);
    engine.settings.updatePrinter(owner, { paperWidthMm: 58 });
    const dup = engine.sales.reprint(owner, sale.id);
    // le duplicata reproduit la version d'origine (pied de page, logo, largeur), avec la mention duplicata
    const dupJob = engine.sales.getPrintJob(owner, dup.printJobId);
    expect(dupJob.isDuplicate).toBe(true);
    expect(dupJob.payload.data.isDuplicate).toBe(true);
    expect(dupJob.payload.template.footer.lines).toEqual(["Merci, ticket {{number}}"]);
    expect(dupJob.payload.template.logoRef).toBe(v1.id);
    expect(dupJob.payload.template.paperWidthMm).toBe(80);
    // une nouvelle vente utilise bien le nouveau modèle
    const next = engine.sales.complete(owner, { idempotencyKey: key(), lines: [{ productId: coffee, qtyMilli: 1000 }], payments: [{ method: "cash", amountMinor: 2000 }] });
    expect(engine.sales.latestPrintJobFor(owner, next.sale.id)?.payload.template.footer.lines).toEqual(["Nouveau pied"]);
  });
});

describe("thème de l'entreprise et préférences (§5.1)", () => {
  const PNG_1PX = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const theme = (over: Record<string, unknown> = {}) => ({
    name: "Marque",
    preset: "custom",
    brand: { displayName: "Épicerie Test", logoDataUrl: PNG_1PX },
    colors: { primary: "#047857", accent: "#1d4ed8", neutral: "cool" },
    shape: { buttons: "rounded" },
    layout: { density: "compact", touchSize: "standard", tileSize: "small", cartSide: "left", showStockOnTiles: true },
    defaultMode: "light",
    ...over
  });

  it("thème par défaut du métier, lisible sans droit particulier", () => {
    const a = engine.themes.active(owner.tenantId);
    expect(a.version).toBe(0);
    expect(a.body.preset).toBe("retail" /* commerce → style Commerce (D27) */);
    expect(a.body.brand.displayName).toBe("Épicerie Test");
  });

  it("brouillon, activation, restauration et retour au défaut", () => {
    const v1 = engine.themes.saveDraft(owner, theme());
    expect(v1.isActive).toBe(false);
    expect(v1.evaluation.checks.every((c) => c.ok)).toBe(true);
    expect(engine.themes.active(owner.tenantId).version).toBe(0);
    engine.themes.activate(owner, v1.id);
    expect(engine.themes.active(owner.tenantId).body.layout.cartSide).toBe("left");
    const v2 = engine.themes.saveDraft(owner, theme({ colors: { primary: "#7e22ce", accent: "#be185d", neutral: "neutral" } }));
    expect(engine.themes.editorState(owner).draft?.id).toBe(v2.id);
    engine.themes.activate(owner, v2.id);
    engine.themes.activate(owner, v1.id);
    expect(engine.themes.active(owner.tenantId).version).toBe(1);
    expect(engine.themes.versions(owner).filter((v) => v.isActive)).toHaveLength(1);
    engine.themes.resetDefault(owner);
    expect(engine.themes.active(owner.tenantId).version).toBe(0);
  });

  it("refuse un thème illisible, du CSS libre, un logo SVG ou trop lourd", () => {
    expect(() => engine.themes.saveDraft(owner, theme({ colors: { primary: "#f4f5f8", accent: "#1d4ed8", neutral: "cool" } }))).toThrow(/illisible/);
    expect(() => engine.themes.saveDraft(owner, theme({ colors: { primary: "red; background:url(x)", accent: "#1d4ed8", neutral: "cool" } }))).toThrow(/#RRGGBB/);
    expect(() => engine.themes.saveDraft(owner, theme({ brand: { displayName: "x", logoDataUrl: "data:image/svg+xml;base64,PHN2Zz48c2NyaXB0Lz48L3N2Zz4=" } }))).toThrow(/PNG, JPEG ou WebP/);
    expect(() => engine.themes.saveDraft(owner, theme({ brand: { displayName: "x", logoDataUrl: "data:image/png;base64,AAAA" } }))).toThrow(/invalide/);
    expect(() => engine.themes.saveDraft(owner, theme({ brand: { displayName: "<b>", logoDataUrl: null } }))).toThrow(/interdits/);
  });

  it("fond du mode sombre personnalisable, refusé s'il est trop clair", () => {
    const v = engine.themes.saveDraft(owner, theme({ colors: { primary: "#047857", accent: "#1d4ed8", neutral: "cool", darkBackground: "#160f1f" } }));
    expect(v.body.colors.darkBackground).toBe("#160f1f");
    expect(v.evaluation.dark.bg).toBe("#160f1f");
    expect(() => engine.themes.saveDraft(owner, theme({ colors: { primary: "#047857", accent: "#1d4ed8", neutral: "cool", darkBackground: "#8899aa" } }))).toThrow(/trop clair/);
    expect(() => engine.themes.saveDraft(owner, theme({ colors: { primary: "#047857", accent: "#1d4ed8", neutral: "cool", darkBackground: "black" } }))).toThrow(/#RRGGBB/);
    // les thèmes enregistrés avant ce réglage restent valides (fond des tons neutres)
    expect(engine.themes.saveDraft(owner, theme()).body.colors.darkBackground).toBeNull();
  });

  it("modification réservée au droit settings.theme", () => {
    expect(() => engine.themes.saveDraft(cashier, theme())).toThrow(/settings.theme/);
    expect(() => engine.themes.versions(cashier)).toThrow(/settings.theme/);
  });

  it("préférences personnelles limitées et propres à chaque utilisateur", () => {
    expect(engine.themes.preferences(cashier)).toEqual({ mode: "company", textScale: 100, density: "company", lang: "fr" });
    engine.themes.updatePreferences(cashier, { mode: "dark", textScale: 115 });
    expect(engine.themes.preferences(cashier)).toMatchObject({ mode: "dark", textScale: 115 });
    expect(engine.themes.preferences(owner).mode).toBe("company");
    expect(() => engine.themes.updatePreferences(cashier, { textScale: 300 })).toThrow();
    expect(() => engine.themes.updatePreferences(cashier, { primary: "#000000" })).not.toThrow();
    expect(engine.themes.preferences(cashier)).not.toHaveProperty("primary");
  });
});

describe("administration des utilisateurs (§4)", () => {
  let saraId: string;
  beforeEach(() => {
    saraId = engine.users.list(owner).find((u) => u.username === "sara")!.id;
  });

  it("liste avec rôles, statut employé, dernière connexion et soi-même", () => {
    const list = engine.users.list(owner);
    const me = list.find((u) => u.isSelf)!;
    expect(me.username).toBe("amine");
    expect(me.roleCodes).toEqual(["owner"]);
    expect(me.lastLoginAt).not.toBeNull();
    expect(list.find((u) => u.id === saraId)).toMatchObject({ roleCodes: ["cashier"], isEmployee: true, isActive: true });
    expect(() => engine.users.list(cashier)).toThrow(/users.manage/);
    const roles = engine.users.roles(owner);
    expect(roles.find((r) => r.code === "cashier")?.permissions).toContain("sale.create");
    expect(roles.find((r) => r.code === "owner")?.userCount).toBe(1);
  });

  it("modifie nom et rôles ; l'employé suit ; les droits changent aussitôt", () => {
    const u = engine.users.update(owner, saraId, { displayName: "Sara B.", roleCodes: ["cashier", "branch_manager"] });
    expect(u.roleCodes).toEqual(["branch_manager", "cashier"]);
    expect(engine.auth.listEmployees(owner).some((e) => e.displayName === "Sara B.")).toBe(true);
    const sara = engine.auth.buildActor(saraId, terminalId);
    expect(sara.permissions.has("sale.return")).toBe(true);
    expect(engine.auditTrail(owner).some((a) => a.action === "user.updated" && a.entityId === saraId)).toBe(true);
  });

  it("désactivation : connexion refusée, plus réalisatrice possible, historique conservé ; réactivation", () => {
    engine.cash.open(cashier, { openingMinor: 0 });
    const { sale } = engine.sales.complete(cashier, { idempotencyKey: key(), lines: [{ productId: coffee, qtyMilli: 1000 }], payments: [{ method: "cash", amountMinor: 2000 }] });
    engine.users.update(owner, saraId, { isActive: false });
    expect(() => engine.auth.loginWithPin("sara", "2222", terminalId)).toThrow();
    expect(() => engine.auth.buildActor(saraId, terminalId)).toThrow(/inactif/);
    expect(engine.auth.listEmployees(owner).some((e) => e.userId === saraId)).toBe(false);
    expect(engine.auth.loginCandidates().some((c) => c.username === "sara")).toBe(false);
    expect(engine.sales.get(owner, sale.id).lines[0]?.performerName).toBe("Sara");
    engine.users.update(owner, saraId, { isActive: true });
    expect(engine.auth.loginWithPin("sara", "2222", terminalId).userId).toBe(saraId);
  });

  it("garde-fous : pas d'auto-désactivation, toujours un gérant, rôle gérant réservé aux gérants", () => {
    const meId = owner.userId;
    expect(() => engine.users.update(owner, meId, { isActive: false })).toThrow(/propre compte/);
    expect(() => engine.users.update(owner, meId, { roleCodes: ["cashier"] })).toThrow(/propre rôle/);
    engine.auth.createUser(owner, { displayName: "Youssef", username: "youssef", pin: "3333", roleCodes: ["branch_manager"] });
    const youssef = engine.auth.loginWithPin("youssef", "3333", terminalId);
    // un responsable n'a pas users.manage par défaut ; on lui donne le droit via un rôle gérant seulement
    expect(() => engine.users.update(youssef, saraId, { roleCodes: ["owner"] })).toThrow(/users.manage/);
    expect(() => engine.auth.createUser(cashier, { displayName: "X", username: "xx", pin: "1111", roleCodes: ["owner"] })).toThrow();
    engine.users.update(owner, youssef.userId, { roleCodes: ["owner"] });
    const youssefOwner = engine.auth.buildActor(youssef.userId, terminalId);
    engine.users.update(youssefOwner, meId, { roleCodes: ["branch_manager"] }); // il reste Youssef gérant
    // le service reconstruit l'acteur à chaque requête : Amine, devenu responsable, perd l'administration
    const amineNow = engine.auth.buildActor(meId, terminalId);
    expect(() => engine.users.update(amineNow, youssef.userId, { isActive: false })).toThrow(/users.manage/);
    // et le dernier gérant actif ne peut pas être désactivé
    engine.auth.createUser(youssefOwner, { displayName: "Nadia", username: "nadia", pin: "4444", roleCodes: ["owner"] });
    const nadia = engine.auth.loginWithPin("nadia", "4444", terminalId);
    engine.users.update(nadia, youssef.userId, { isActive: false });
    expect(() => engine.users.update(nadia, nadia.userId, { isActive: false })).toThrow(/propre compte/);
    expect(() => engine.users.update(youssefOwner, youssef.userId, { roleCodes: ["cashier"] })).toThrow(/propre rôle/);
  });

  it("refuse un identifiant invalide ou un rôle inconnu", () => {
    expect(() => engine.auth.createUser(owner, { displayName: "Éva", username: "éva!", pin: "4444", roleCodes: ["cashier"] })).toThrow(/identifiant/);
    expect(() => engine.users.update(owner, saraId, { roleCodes: ["superadmin"] })).toThrow(/inconnu/);
    expect(() => engine.users.update(owner, saraId, { roleCodes: [] })).toThrow(/au moins un rôle/);
  });

  it("PIN : réinitialisation par le gérant (lève le verrou), changement par le titulaire avec l'ancien PIN", () => {
    for (let i = 0; i < 5; i++) expect(() => engine.auth.loginWithPin("sara", "0000", terminalId)).toThrow();
    expect(engine.users.list(owner).find((u) => u.id === saraId)?.isLocked).toBe(true);
    engine.users.resetPin(owner, saraId, "5678");
    expect(engine.auth.loginWithPin("sara", "5678", terminalId).userId).toBe(saraId);
    expect(() => engine.users.resetPin(owner, saraId, "12a4")).toThrow(/4 à 12 chiffres/);
    const sara = engine.auth.buildActor(saraId, terminalId);
    expect(() => engine.users.changeOwnPin(sara, "0000", "9999")).toThrow(/incorrect/);
    expect(() => engine.users.changeOwnPin(sara, "5678", "5678")).toThrow(/différent/);
    engine.users.changeOwnPin(sara, "5678", "9999");
    expect(() => engine.auth.loginWithPin("sara", "5678", terminalId)).toThrow();
    expect(engine.auth.loginWithPin("sara", "9999", terminalId).userId).toBe(saraId);
    const actions = engine.auditTrail(owner).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(["user.pin_reset", "user.pin_changed", "user.pin_change_failed"]));
    expect(JSON.stringify(engine.auditTrail(owner))).not.toContain("9999");
  });

  it("déverrouillage manuel", () => {
    for (let i = 0; i < 5; i++) expect(() => engine.auth.loginWithPin("sara", "0000", terminalId)).toThrow();
    engine.users.unlock(owner, saraId);
    expect(engine.auth.loginWithPin("sara", "2222", terminalId).userId).toBe(saraId);
  });
});
