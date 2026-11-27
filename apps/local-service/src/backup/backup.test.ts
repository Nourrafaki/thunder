import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Engine, type EngineActor } from "@thunder/engine";
import { buildServer } from "../server.js";
import { createArchive, formatRecoveryKey, generateRecoveryKey, keyIdOf, normalizeRecoveryKey, openArchive, readHeader, sha256, type BackupManifest } from "./archive.js";
import { DpapiKeyStore, MemoryKeyStore } from "./keystore.js";
import { applyPendingRestore, BackupManager } from "./manager.js";
import { EXTERNAL_POLICY, selectToKeep } from "./retention.js";

const manifest = (db: Buffer): BackupManifest => ({
  createdAt: "2026-11-18T10:00:00.000Z",
  installationId: "t1",
  tenantName: "Test",
  schemaVersion: 7,
  appVersion: "0.1.0",
  dbSize: db.length,
  dbSha256: sha256(db),
  counts: { sales: 1, products: 2, users: 3, cashSessions: 1 },
  lastSaleNumber: "S1-C1-000001",
  lastSaleAt: null
});

describe("format d'archive chiffrée", () => {
  const key = generateRecoveryKey();
  const db = Buffer.from("SQLite format 3\u0000 données de test ".repeat(200));

  it("clé de récupération : 8 groupes de 4, saisie tolérante", () => {
    expect(key).toMatch(/^([A-Z2-7]{4}-){7}[A-Z2-7]{4}$/);
    expect(normalizeRecoveryKey(key.toLowerCase().replace(/-/g, " "))).toBe(key.replace(/-/g, ""));
    expect(normalizeRecoveryKey("OOOO-IIII-BBBB-AAAA-AAAA-AAAA-AAAA-AAAA")).toBe(normalizeRecoveryKey("0000-1111-8888-AAAA-AAAA-AAAA-AAAA-AAAA"));
    expect(() => normalizeRecoveryKey("trop-court")).toThrow(/32 caractères/);
    expect(formatRecoveryKey(normalizeRecoveryKey(key))).toBe(key);
  });

  it("aller-retour : manifeste et base identiques, en-tête sans donnée métier", () => {
    const a = createArchive(db, manifest(db), key);
    const out = openArchive(a, key);
    expect(out.db.equals(db)).toBe(true);
    expect(out.manifest.counts.sales).toBe(1);
    const { header } = readHeader(a);
    expect(header.keyId).toBe(keyIdOf(key));
    expect(a.toString("latin1")).not.toContain("Test");
    expect(a.toString("latin1")).not.toContain("SQLite format");
  });

  it("mauvaise clé, archive altérée, en-tête modifié, fichier étranger : refus explicites", () => {
    const a = createArchive(db, manifest(db), key);
    expect(() => openArchive(a, generateRecoveryKey())).toThrow(/autre clé/);
    const tampered = Buffer.from(a);
    tampered[tampered.length - 40] ^= 0xff;
    expect(() => openArchive(tampered, key)).toThrow(/altérée/);
    const h = Buffer.from(a);
    const i = h.indexOf(Buffer.from("2026-11-18"));
    h[i + 3] = "7".charCodeAt(0); // date d'en-tête modifiée : authentifiée par GCM
    expect(() => openArchive(h, key)).toThrow(/altérée/);
    expect(() => openArchive(Buffer.from("PK\u0003\u0004 zip"), key)).toThrow(/n'est pas une sauvegarde/);
  });
});

describe("conservation", () => {
  it("garde récentes + 7 jours + 4 semaines + 3 mois, au plus une par période", () => {
    const now = new Date("2026-11-18T12:00:00");
    const items = Array.from({ length: 24 * 4 * 120 }, (_, i) => ({ createdAt: new Date(now.getTime() - i * 15 * 60_000) }));
    const keep = selectToKeep(items, EXTERNAL_POLICY);
    expect(keep.size).toBeLessThanOrEqual(4 + 7 + 4 + 3);
    expect(keep.size).toBeGreaterThanOrEqual(12);
    expect(keep.has(items[0]!)).toBe(true);
    const oldest = Math.min(...[...keep].map((k) => k.createdAt.getTime()));
    // 3 mensuelles = mois en cours + 2 précédents : la plus ancienne date d'au moins 6 semaines
    expect(now.getTime() - oldest).toBeGreaterThan(42 * 86_400_000);
    const months = new Set([...keep].map((k) => `${k.createdAt.getFullYear()}-${k.createdAt.getMonth()}`));
    expect(months.size).toBe(3);
  });
});

describe("cycle de sauvegarde complet", () => {
  let dir: string;
  let engine: Engine;
  let owner: EngineActor;
  let manager: BackupManager;
  let dbPath: string;
  let ext: string;
  let productId: string;

  const sell = (k: string) => {
    engine.sales.complete(owner, { idempotencyKey: k, lines: [{ productId, qtyMilli: 1000 }], payments: [{ method: "cash", amountMinor: 1500 }] });
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "thunder-bk-"));
    dbPath = join(dir, "data", "thunder.db");
    ext = join(dir, "disque-E");
    mkdirSync(ext);
    engine = new Engine({ databasePath: dbPath });
    const ids = engine.auth.setup({
      tenantName: "Épicerie Sauvegarde",
      activity: "retail",
      currency: "MAD",
      country: "MA",
      timezone: "Africa/Casablanca",
      branchName: "B",
      branchCode: "S1",
      terminalName: "Caisse 1",
      terminalCode: "C1",
      owner: { displayName: "Amine", username: "amine", pin: "1234" }
    });
    owner = engine.auth.loginWithPin("amine", "1234", ids.terminalId);
    productId = engine.catalog.upsertProduct(owner, { name: "Café", priceMinor: 1500 }).id;
    engine.cash.open(owner, { openingMinor: 0 });
    sell("bk-sale-0001");
    manager = new BackupManager({ engine, databasePath: dbPath, localDir: join(dir, "data", "backups"), keyStore: new MemoryKeyStore() });
  });

  afterEach(() => {
    try {
      engine.close();
    } catch {
      /* déjà fermé */
    }
    rmSync(dir, { recursive: true, force: true });
  });

  const configureKey = async () => {
    const { recoveryKey } = manager.generateKey(owner);
    await manager.confirmKey(owner, recoveryKey.toLowerCase());
    return recoveryKey;
  };

  it("par défaut (D20) : sauvegardes éteintes, aucune alerte à l'écran, aucune sauvegarde automatique", async () => {
    const st = await manager.status();
    expect(st.settings.enabled).toBe(false);
    expect(st.alerts).toEqual([]);
    await manager.tick();
    expect(manager.history(owner)).toEqual([]);
  });

  it("allumées sans clé : aucune sauvegarde, alerte bloquante visible", async () => {
    manager.updateSettings(owner, { enabled: true });
    const r = await manager.run("manual", owner);
    expect(r.local.status).toBe("skipped");
    const st = await manager.status();
    expect(st.alerts.map((a) => a.code)).toContain("NO_KEY");
  });

  it("clé : la saisie recopiée doit correspondre", async () => {
    manager.generateKey(owner);
    await expect(manager.confirmKey(owner, generateRecoveryKey())).rejects.toThrow(/ne correspond pas/);
    await expect(manager.confirmKey(owner, "abc")).rejects.toThrow(/32 caractères/);
  });

  it("sauvegarde locale vérifiée, puis copie externe vérifiée ; disque absent = alerte, pas de fausse réussite", async () => {
    manager.updateSettings(owner, { enabled: true });
    await configureKey();
    const r1 = await manager.run("manual", owner);
    expect(r1.local).toMatchObject({ status: "ok", verified: true });
    expect(r1.external).toBeNull();
    expect((await manager.status()).alerts.map((a) => a.code)).toContain("NO_EXTERNAL");

    manager.prepareExternal(owner, ext, "Disque A");
    const r2 = await manager.run("manual", owner);
    expect(r2.external).toMatchObject({ status: "ok", verified: true });
    expect(readFileSync(r2.external!.path!).equals(readFileSync(r2.local.path!))).toBe(true);
    const ok = await manager.status();
    expect(ok.alerts).toEqual([]);
    expect(ok.external).toMatchObject({ present: true, label: "Disque A" });

    renameSync(ext, `${ext}-debranche`); // disque retiré
    const r3 = await manager.run("auto", null);
    expect(r3.local.status).toBe("ok");
    expect(r3.external).toMatchObject({ status: "skipped" });
    expect((await manager.status()).alerts.map((a) => a.code)).toContain("EXTERNAL_ABSENT");

    renameSync(`${ext}-debranche`, ext); // rebranché
    expect((await manager.run("auto", null)).external?.status).toBe("ok");
  });

  it("un disque préparé pour une autre installation n'est pas utilisé", async () => {
    await configureKey();
    manager.prepareExternal(owner, ext, "Disque A");
    writeFileSync(join(ext, ".thunder-backup.json"), JSON.stringify({ installationId: "autre", label: "X" }));
    expect((await manager.run("manual", owner)).external?.status).toBe("skipped");
  });

  it("refuse un support identique au dossier local ou inexistant", async () => {
    expect(() => manager.prepareExternal(owner, join(dir, "data", "backups", "sous"), "x")).toThrow(/introuvable|distinct/);
    expect(() => manager.prepareExternal(owner, join(dir, "nulle-part"), "x")).toThrow(/introuvable/);
    expect(() => manager.prepareExternal(owner, "relatif", "x")).toThrow(/chemin complet/);
  });

  it("vérification sans toucher à la base active, avec la clé du poste ou la clé notée", async () => {
    const key = await configureKey();
    const { local } = await manager.run("manual", owner);
    const report = await manager.verify(owner, local.path!);
    expect(report).toMatchObject({ ok: true, integrity: "ok", counts: { sales: 1 } });
    expect((await manager.verify(owner, local.path!, key)).manifest.tenantName).toBe("Épicerie Sauvegarde");
    await expect(manager.verify(owner, local.path!, generateRecoveryKey())).rejects.toThrow(/autre clé/);
    expect(engine.sales.list(owner)).toHaveLength(1);
  });

  it("deux sauvegardes demandées en même temps s'exécutent l'une après l'autre", async () => {
    await configureKey();
    const [a, b] = await Promise.all([manager.run("manual", owner), manager.run("auto", null)]);
    expect(a.local.status).toBe("ok");
    expect(b.local.status).toBe("ok");
    expect(a.local.path).not.toBe(b.local.path);
  });

  it("droits : caissier sans accès, responsable sans gestion de la clé ni restauration", async () => {
    engine.auth.createUser(owner, { displayName: "Sara", username: "sara", pin: "2222", roleCodes: ["cashier"] });
    engine.auth.createUser(owner, { displayName: "Youssef", username: "youssef", pin: "3333", roleCodes: ["branch_manager"] });
    const tid = engine.auth.defaultTerminalId();
    const cashier = engine.auth.loginWithPin("sara", "2222", tid);
    const manager2 = engine.auth.loginWithPin("youssef", "3333", tid);
    await expect(manager.run("manual", cashier)).rejects.toThrow(/backup.run/);
    expect(() => manager.generateKey(manager2)).toThrow(/backup.restore/);
    await configureKey();
    const { local } = await manager.run("manual", manager2);
    await expect(manager.stageRestore(manager2, local.path!, "x", "RESTAURER")).rejects.toThrow(/backup.restore/);
  });

  it("restauration : confirmation exigée, appliquée au redémarrage, ancienne base conservée", async () => {
    const key = await configureKey();
    const { local } = await manager.run("manual", owner);
    sell("bk-sale-0002"); // vente postérieure à la sauvegarde
    expect(engine.sales.list(owner)).toHaveLength(2);
    await expect(manager.stageRestore(owner, local.path!, key, "oui")).rejects.toThrow(/RESTAURER/);
    await expect(manager.stageRestore(owner, local.path!, "", "RESTAURER")).rejects.toThrow(/obligatoire/);
    const m = await manager.stageRestore(owner, local.path!, key, "restaurer");
    expect(m.counts.sales).toBe(1);
    expect((await manager.status()).pendingRestore?.lastSaleNumber).toBe("S1-C1-000001");
    expect(engine.sales.list(owner)).toHaveLength(2); // rien n'est remplacé pendant le service

    engine.close();
    const applied = applyPendingRestore(dbPath);
    expect(applied.applied).toBe(true);
    expect(existsSync(applied.previous!)).toBe(true);
    engine = new Engine({ databasePath: dbPath });
    const again = engine.auth.loginWithPin("amine", "1234", engine.auth.defaultTerminalId());
    expect(engine.sales.list(again)).toHaveLength(1);
    expect(engine.health().ok).toBe(true);
    expect(applyPendingRestore(dbPath).applied).toBe(false);
  });
});

describe("poste de remplacement (§5.6)", () => {
  it("restaure depuis l'écran de première installation avec la clé notée, puis refuse une fois configuré", async () => {
    const dir = mkdtempSync(join(tmpdir(), "thunder-new-"));
    try {
      // 1. sauvegarde produite par l'ancien poste
      const oldEngine = new Engine({ databasePath: join(dir, "old", "thunder.db") });
      const ids = oldEngine.auth.setup({
        tenantName: "Salon Ancien PC",
        activity: "salon",
        currency: "MAD",
        country: "MA",
        timezone: "Africa/Casablanca",
        branchName: "B",
        branchCode: "S1",
        terminalName: "Caisse 1",
        terminalCode: "C1",
        owner: { displayName: "Nadia", username: "nadia", pin: "4321" }
      });
      const nadia = oldEngine.auth.loginWithPin("nadia", "4321", ids.terminalId);
      const oldMgr = new BackupManager({ engine: oldEngine, databasePath: join(dir, "old", "thunder.db"), localDir: join(dir, "old", "backups"), keyStore: new MemoryKeyStore() });
      const { recoveryKey } = oldMgr.generateKey(nadia);
      await oldMgr.confirmKey(nadia, recoveryKey);
      const disk = join(dir, "disque");
      mkdirSync(disk);
      oldMgr.prepareExternal(nadia, disk, "Disque A");
      await oldMgr.run("manual", nadia);
      oldEngine.close();

      // 2. nouveau poste vierge
      const newDb = join(dir, "new", "thunder.db");
      const { app, engine } = buildServer({
        config: { host: "127.0.0.1", port: 0, dataDir: join(dir, "new"), databasePath: newDb, backupDir: join(dir, "new", "backups"), sessionTtlMinutes: 60 },
        keyStore: new MemoryKeyStore()
      });
      await app.ready();
      const scan = await app.inject({ method: "POST", url: "/setup/restore/scan", payload: { folder: disk } });
      expect(scan.statusCode).toBe(200);
      const archives = scan.json() as { path: string }[];
      expect(archives).toHaveLength(1);
      const wrong = await app.inject({ method: "POST", url: "/setup/restore", payload: { path: archives[0]!.path, recoveryKey: generateRecoveryKey() } });
      expect(wrong.statusCode).toBe(422);
      const ok = await app.inject({ method: "POST", url: "/setup/restore", payload: { path: archives[0]!.path, recoveryKey: recoveryKey.replace(/-/g, " ") } });
      expect(ok.statusCode).toBe(200);
      expect(ok.json().manifest.tenantName).toBe("Salon Ancien PC");
      await app.close();
      engine.close();

      // 3. redémarrage : la base restaurée est en service
      expect(applyPendingRestore(newDb).applied).toBe(true);
      const restored = buildServer({
        config: { host: "127.0.0.1", port: 0, dataDir: join(dir, "new"), databasePath: newDb, backupDir: join(dir, "new", "backups"), sessionTtlMinutes: 60 },
        keyStore: new MemoryKeyStore()
      });
      await restored.app.ready();
      expect((await restored.app.inject({ method: "GET", url: "/setup/status" })).json().tenantName).toBe("Salon Ancien PC");
      expect((await restored.app.inject({ method: "POST", url: "/auth/login", payload: { username: "nadia", pin: "4321" } })).statusCode).toBe(200);
      expect((await restored.app.inject({ method: "POST", url: "/setup/restore", payload: { path: archives[0]!.path, recoveryKey } })).statusCode).toBe(403);
      // la clé du poste n'est pas dans la sauvegarde : il faut la reconfigurer
      const summary = (await restored.app.inject({ method: "GET", url: "/backup/summary" })).statusCode;
      expect(summary).toBe(401);
      await restored.app.close();
      restored.engine.close();
      expect(readdirSync(join(dir, "new")).some((f) => f.startsWith("thunder.db.before-restore-"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe.runIf(process.platform === "win32")("clé protégée par Windows (DPAPI)", () => {
  it("enregistre la clé chiffrée et la relit ; le fichier ne contient pas la clé", async () => {
    const dir = mkdtempSync(join(tmpdir(), "thunder-dpapi-"));
    try {
      const file = join(dir, "backup-key.dpapi");
      const key = generateRecoveryKey();
      await new DpapiKeyStore(file).save(key);
      expect(readFileSync(file, "utf8")).not.toContain(key.slice(0, 9));
      expect(await new DpapiKeyStore(file).load()).toBe(key);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
