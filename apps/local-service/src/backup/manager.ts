import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statfsSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { z } from "zod";
import { DomainError, type Engine, type EngineActor } from "@thunder/engine";
import {
  ARCHIVE_EXTENSION,
  ArchiveError,
  createArchive,
  formatRecoveryKey,
  generateRecoveryKey,
  keyIdOf,
  normalizeRecoveryKey,
  openArchive,
  readHeader,
  sha256,
  type BackupManifest
} from "./archive.js";
import type { KeyStore } from "./keystore.js";
import { EXTERNAL_POLICY, LOCAL_POLICY, selectToKeep } from "./retention.js";

/**
 * Sauvegardes sans cloud (ARCHITECTURE_DESKTOP §5) :
 *  1. instantané cohérent par l'API de sauvegarde SQLite (jamais une copie brute de la base active) ;
 *  2. archive chiffrée écrite dans le dossier local, relue et vérifiée ;
 *  3. copie sur le support externe préparé (disque, NAS), vérifiée ; support absent = alerte visible ;
 *  4. conservation : récentes + quotidiennes / hebdomadaires / mensuelles ;
 *  5. vérification d'une archive sans toucher à la base active ; restauration au redémarrage.
 */

export const APP_VERSION = "0.1.0";
const MARKER = ".thunder-backup.json";
const SETTINGS_KEY = "backup";

export const backupSettingsSchema = z.object({
  // Décision du gérant (D20, 2026-11-27) : sauvegardes éteintes par défaut ; le gérant les rallume dans Paramètres.
  enabled: z.boolean().default(false),
  intervalMinutes: z.union([z.literal(15), z.literal(30), z.literal(60)]).default(15),
  externalPath: z.string().max(400).nullable().default(null)
});
export type BackupSettings = z.infer<typeof backupSettingsSchema>;

export interface BackupRunView {
  id: string;
  kind: "auto" | "manual";
  target: "local" | "external";
  path: string | null;
  sizeBytes: number | null;
  status: "ok" | "failed" | "skipped";
  verified: boolean;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface BackupAlert {
  level: "warn" | "danger";
  code: string;
  message: string;
}

export interface BackupStatus {
  keyConfigured: boolean;
  keyId: string | null;
  keyStorage: KeyStore["kind"];
  settings: BackupSettings;
  running: boolean;
  lastLocal: BackupRunView | null;
  lastExternalOk: BackupRunView | null;
  lastExternalAttempt: BackupRunView | null;
  external: { configured: boolean; present: boolean; label: string | null; freeBytes: number | null; path: string | null };
  local: { path: string; freeBytes: number | null; count: number };
  nextRunAt: string | null;
  pendingRestore: BackupManifest | null;
  alerts: BackupAlert[];
}

export interface ArchiveInfo {
  path: string;
  name: string;
  sizeBytes: number;
  createdAt: string;
  keyId: string;
  sameKey: boolean;
}

export interface VerifyReport {
  ok: true;
  manifest: BackupManifest;
  integrity: string;
  counts: BackupManifest["counts"];
}

export interface BackupManagerOptions {
  engine: Engine;
  databasePath: string;
  localDir: string;
  keyStore: KeyStore;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class BackupManager {
  private running: Promise<unknown> | null = null;
  private pendingKey: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  private lastAutoAt = 0;

  constructor(private readonly o: BackupManagerOptions) {}

  private get db() {
    return this.o.engine.db;
  }

  private tenant(): { id: string; name: string } {
    return this.db.prepare("SELECT id, name FROM tenant ORDER BY created_at LIMIT 1").get() as { id: string; name: string };
  }

  // --- Réglages -----------------------------------------------------------------

  settings(): BackupSettings {
    const row = this.db.prepare("SELECT value_json FROM app_setting WHERE key = ?").get(SETTINGS_KEY) as { value_json: string } | undefined;
    const parsed = backupSettingsSchema.safeParse(row ? JSON.parse(row.value_json) : {});
    return parsed.success ? parsed.data : backupSettingsSchema.parse({});
  }

  private saveSettings(s: BackupSettings): void {
    this.db
      .prepare("INSERT INTO app_setting (key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at")
      .run(SETTINGS_KEY, JSON.stringify(s), this.o.engine.now().toISOString());
  }

  updateSettings(actor: EngineActor, input: unknown): BackupSettings {
    this.require(actor, "backup.run");
    const raw = z
      .object({ enabled: z.boolean().optional(), intervalMinutes: z.union([z.literal(15), z.literal(30), z.literal(60)]).optional(), externalPath: z.string().nullable().optional() })
      .parse(input);
    const patch: Partial<BackupSettings> = {};
    if (raw.enabled !== undefined) patch.enabled = raw.enabled;
    if (raw.intervalMinutes !== undefined) patch.intervalMinutes = raw.intervalMinutes;
    if (raw.externalPath !== undefined) patch.externalPath = raw.externalPath;
    if (patch.externalPath !== undefined && patch.externalPath !== null) {
      throw new DomainError("VALIDATION", "utiliser « Préparer ce support » pour choisir un disque de sauvegarde");
    }
    const next = { ...this.settings(), ...patch };
    this.saveSettings(next);
    this.o.engine.recordAudit(actor.tenantId, actor, "backup.settings_updated", { enabled: next.enabled, intervalMinutes: next.intervalMinutes, externalPath: next.externalPath });
    return next;
  }

  private require(actor: EngineActor, perm: "backup.run" | "backup.restore"): void {
    if (!actor.permissions.has(perm)) throw new DomainError("FORBIDDEN", `droit requis : ${perm}`);
  }

  // --- Clé de récupération --------------------------------------------------------

  /** Étape 1 : génère une clé, conservée en mémoire tant qu'elle n'est pas confirmée. */
  generateKey(actor: EngineActor): { recoveryKey: string; replacesExisting: boolean } {
    this.require(actor, "backup.restore");
    this.pendingKey = generateRecoveryKey();
    return { recoveryKey: this.pendingKey, replacesExisting: false };
  }

  /** Étape 2 : le gérant recopie la clé ; elle est alors enregistrée (DPAPI) et les sauvegardes démarrent. */
  async confirmKey(actor: EngineActor, typed: string): Promise<{ keyId: string }> {
    this.require(actor, "backup.restore");
    if (!this.pendingKey) throw new DomainError("VALIDATION", "générer d'abord une clé de récupération");
    let normalized: string;
    try {
      normalized = normalizeRecoveryKey(typed);
    } catch (e) {
      throw new DomainError("VALIDATION", errorText(e));
    }
    if (normalized !== normalizeRecoveryKey(this.pendingKey)) {
      throw new DomainError("VALIDATION", "la clé saisie ne correspond pas : vérifiez la copie notée");
    }
    const replaced = await this.o.keyStore.load();
    await this.o.keyStore.save(formatRecoveryKey(normalized));
    this.pendingKey = null;
    const keyId = keyIdOf(normalized);
    this.o.engine.recordAudit(actor.tenantId, actor, "backup.key_configured", { keyId, replaced: !!replaced });
    return { keyId };
  }

  // --- Support externe ---------------------------------------------------------------

  /** Prépare un disque externe ou un dossier NAS : écrit un marqueur propre à cette installation. */
  prepareExternal(actor: EngineActor, path: string, label: string): BackupSettings {
    this.require(actor, "backup.run");
    const dir = String(path ?? "").trim();
    if (!dir || !isAbsolute(dir)) throw new DomainError("VALIDATION", "indiquer le chemin complet du support (ex. E:\\ ou \\\\NAS\\sauvegardes)");
    if (!existsSync(dir)) throw new DomainError("VALIDATION", "support introuvable : vérifier qu'il est branché et accessible");
    if (join(dir).toLowerCase().startsWith(join(this.o.localDir).toLowerCase())) {
      throw new DomainError("VALIDATION", "le support externe doit être distinct du dossier de sauvegarde locale");
    }
    const tenant = this.tenant();
    const marker = { installationId: tenant.id, label: String(label ?? "").slice(0, 40) || "Disque de sauvegarde", preparedAt: this.o.engine.now().toISOString() };
    try {
      writeFileSync(join(dir, MARKER), JSON.stringify(marker, null, 2), "utf8");
      mkdirSync(this.externalFolder(dir), { recursive: true });
    } catch (e) {
      throw new DomainError("VALIDATION", `impossible d'écrire sur ce support : ${errorText(e)}`);
    }
    const next = { ...this.settings(), externalPath: dir };
    this.saveSettings(next);
    this.o.engine.recordAudit(actor.tenantId, actor, "backup.external_prepared", { path: dir, label: marker.label });
    return next;
  }

  private externalFolder(root: string): string {
    return join(root, `Thunder-${this.tenant().id.slice(0, 8)}`);
  }

  /** Présence du support : chemin accessible ET marqueur de cette installation (rotation de deux disques possible). */
  private externalState(): BackupStatus["external"] {
    const path = this.settings().externalPath;
    if (!path) return { configured: false, present: false, label: null, freeBytes: null, path: null };
    try {
      const marker = JSON.parse(readFileSync(join(path, MARKER), "utf8")) as { installationId: string; label: string };
      if (marker.installationId !== this.tenant().id) return { configured: true, present: false, label: null, freeBytes: null, path };
      return { configured: true, present: true, label: marker.label, freeBytes: freeBytes(path), path };
    } catch {
      return { configured: true, present: false, label: null, freeBytes: null, path };
    }
  }

  // --- Exécution -----------------------------------------------------------------------

  private record(run: Omit<BackupRunView, "id"> & { sha256?: string | null; keyId?: string | null }): void {
    this.db
      .prepare(
        `INSERT INTO backup_run (id, tenant_id, kind, target, path, size_bytes, sha256, key_id, status, verified, error, started_at, finished_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        randomUUID(),
        this.tenant().id,
        run.kind,
        run.target,
        run.path,
        run.sizeBytes,
        run.sha256 ?? null,
        run.keyId ?? null,
        run.status,
        run.verified ? 1 : 0,
        run.error,
        run.startedAt,
        run.finishedAt
      );
  }

  private manifest(createdAt: string, dbBytes: Buffer): BackupManifest {
    const t = this.tenant();
    const n = (sql: string) => (this.db.prepare(sql).get() as { n: number }).n;
    const last = this.db.prepare("SELECT number, created_at FROM sale ORDER BY created_at DESC, rowid DESC LIMIT 1").get() as { number: string; created_at: string } | undefined;
    return {
      createdAt,
      installationId: t.id,
      tenantName: t.name,
      schemaVersion: this.o.engine.schemaVersion(),
      appVersion: APP_VERSION,
      dbSize: dbBytes.length,
      dbSha256: sha256(dbBytes),
      counts: {
        sales: n("SELECT COUNT(*) AS n FROM sale"),
        products: n("SELECT COUNT(*) AS n FROM product"),
        users: n("SELECT COUNT(*) AS n FROM user"),
        cashSessions: n("SELECT COUNT(*) AS n FROM cash_session")
      },
      lastSaleNumber: last?.number ?? null,
      lastSaleAt: last?.created_at ?? null
    };
  }

  /** Une seule sauvegarde à la fois ; un second appel attend la fin de la première. */
  run(kind: "auto" | "manual", actor: EngineActor | null): Promise<{ local: BackupRunView; external: BackupRunView | null }> {
    if (actor && !actor.permissions.has("backup.run")) return Promise.reject(new DomainError("FORBIDDEN", "droit requis : backup.run"));
    const job = (this.running ?? Promise.resolve()).catch(() => undefined).then(() => this.doRun(kind, actor));
    this.running = job.finally(() => {
      if (this.running === job) this.running = null;
    });
    return job;
  }

  private async doRun(kind: "auto" | "manual", actor: EngineActor | null): Promise<{ local: BackupRunView; external: BackupRunView | null }> {
    const startedAt = this.o.engine.now().toISOString();
    const tenant = this.tenant();
    const key = await this.o.keyStore.load();
    const base = { kind, path: null, sizeBytes: null, verified: false, startedAt } as const;
    if (!key) {
      const local: BackupRunView = { id: "", ...base, target: "local", status: "skipped", error: "clé de récupération non configurée", finishedAt: this.o.engine.now().toISOString() };
      this.record(local);
      return { local, external: null };
    }
    const stamp = startedAt.replace(/[:.]/g, "-");
    const name = `thunder-${stamp}${ARCHIVE_EXTENSION}`;
    const localPath = join(this.o.localDir, name);
    let local: BackupRunView;
    let archive: Buffer;
    try {
      mkdirSync(this.o.localDir, { recursive: true });
      const snap = join(tmpdir(), `thunder-snap-${randomUUID()}.db`);
      try {
        await this.db.backup(snap); // API de sauvegarde SQLite : instantané cohérent pendant l'activité
        const dbBytes = readFileSync(snap);
        archive = createArchive(dbBytes, this.manifest(startedAt, dbBytes), key);
      } finally {
        rmSync(snap, { force: true });
      }
      writeAtomic(localPath, archive);
      openArchive(readFileSync(localPath), key); // relecture complète : déchiffrement + empreinte
      local = { id: "", ...base, target: "local", path: localPath, sizeBytes: archive.length, status: "ok", verified: true, error: null, finishedAt: this.o.engine.now().toISOString() };
      this.record({ ...local, sha256: sha256(archive), keyId: keyIdOf(key) });
      this.prune(this.o.localDir, LOCAL_POLICY);
    } catch (e) {
      local = { id: "", ...base, target: "local", status: "failed", error: errorText(e), finishedAt: this.o.engine.now().toISOString() };
      this.record(local);
      this.o.engine.recordAudit(tenant.id, actor, "backup.failed", { target: "local", error: local.error });
      return { local, external: null };
    }

    let external: BackupRunView | null = null;
    const ext = this.externalState();
    if (ext.configured) {
      const extBase = { ...base, target: "external" as const };
      if (!ext.present) {
        external = { id: "", ...extBase, status: "skipped", error: "support de sauvegarde absent ou non préparé", finishedAt: this.o.engine.now().toISOString() };
      } else if (ext.freeBytes !== null && ext.freeBytes < archive.length * 1.2) {
        external = { id: "", ...extBase, status: "failed", error: "espace insuffisant sur le support de sauvegarde", finishedAt: this.o.engine.now().toISOString() };
      } else {
        const folder = this.externalFolder(ext.path!);
        const target = join(folder, name);
        try {
          mkdirSync(folder, { recursive: true });
          copyFileSync(localPath, `${target}.tmp`);
          renameSync(`${target}.tmp`, target);
          const copied = readFileSync(target);
          if (sha256(copied) !== sha256(archive)) throw new Error("copie différente de l'original après écriture");
          readHeader(copied);
          external = { id: "", ...extBase, path: target, sizeBytes: copied.length, status: "ok", verified: true, error: null, finishedAt: this.o.engine.now().toISOString() };
          this.prune(folder, EXTERNAL_POLICY);
        } catch (e) {
          external = { id: "", ...extBase, status: "failed", error: errorText(e), finishedAt: this.o.engine.now().toISOString() };
        }
      }
      this.record({ ...external, sha256: external.status === "ok" ? sha256(archive) : null, keyId: keyIdOf(key) });
    }
    if (kind === "manual" || local.status !== "ok" || (external && external.status !== "ok")) {
      this.o.engine.recordAudit(tenant.id, actor, external && external.status !== "ok" ? "backup.external_failed" : "backup.completed", {
        kind,
        local: local.status,
        external: external?.status ?? "not_configured",
        error: external?.error ?? null
      });
    }
    return { local, external };
  }

  private prune(folder: string, policy: typeof LOCAL_POLICY): void {
    const files = readdirSync(folder)
      .filter((f) => f.endsWith(ARCHIVE_EXTENSION))
      .map((f) => ({ f, createdAt: statSync(join(folder, f)).mtime }));
    const keep = selectToKeep(files, policy);
    for (const it of files) if (!keep.has(it)) rmSync(join(folder, it.f), { force: true });
  }

  // --- État, historique, archives ---------------------------------------------------------

  history(actor: EngineActor, limit = 50): BackupRunView[] {
    this.require(actor, "backup.run");
    return (this.db.prepare("SELECT * FROM backup_run ORDER BY started_at DESC, rowid DESC LIMIT ?").all(limit) as Record<string, unknown>[]).map(toView);
  }

  private lastRun(where: string): BackupRunView | null {
    const r = this.db.prepare(`SELECT * FROM backup_run WHERE ${where} ORDER BY started_at DESC, rowid DESC LIMIT 1`).get() as Record<string, unknown> | undefined;
    return r ? toView(r) : null;
  }

  async status(): Promise<BackupStatus> {
    const key = await this.o.keyStore.load();
    const settings = this.settings();
    const ext = this.externalState();
    const lastLocal = this.lastRun("target = 'local'");
    const lastLocalOk = this.lastRun("target = 'local' AND status = 'ok'");
    const lastExternalOk = this.lastRun("target = 'external' AND status = 'ok'");
    const lastExternalAttempt = this.lastRun("target = 'external'");
    const now = this.o.engine.now().getTime();
    const alerts: BackupAlert[] = [];
    // Sauvegardes éteintes (choix du gérant) : aucune alerte à l'écran ; l'état reste lisible dans Paramètres > Sauvegardes.
    const quiet = !settings.enabled;
    if (quiet) {
      /* rien : pas de badge « en retard », « pas de clé » ou « pas de support externe » */
    } else if (!key) alerts.push({ level: "danger", code: "NO_KEY", message: "Sauvegardes chiffrées non activées : aucune sauvegarde n'est faite." });
    if (!quiet && lastLocal?.status === "failed") alerts.push({ level: "danger", code: "LOCAL_FAILED", message: `Dernière sauvegarde en échec : ${lastLocal.error}` });
    const ageMin = lastLocalOk ? (now - Date.parse(lastLocalOk.startedAt)) / 60_000 : Infinity;
    if (key && settings.enabled && ageMin > settings.intervalMinutes * 3) {
      alerts.push({ level: "warn", code: "STALE", message: lastLocalOk ? `Aucune sauvegarde réussie depuis ${Math.round(ageMin)} min.` : "Aucune sauvegarde réussie pour l'instant." });
    }
    if (quiet) {
      /* idem */
    } else if (!ext.configured) alerts.push({ level: "warn", code: "NO_EXTERNAL", message: "Aucun support externe : une panne ou un vol du PC ferait perdre les données." });
    else if (!ext.present) alerts.push({ level: "danger", code: "EXTERNAL_ABSENT", message: "Disque de sauvegarde absent : le brancher pour que les copies reprennent." });
    else if (lastExternalAttempt?.status === "failed") alerts.push({ level: "danger", code: "EXTERNAL_FAILED", message: `Copie externe en échec : ${lastExternalAttempt.error}` });
    if (!quiet && ext.present && ext.freeBytes !== null && ext.freeBytes < 500 * 1024 * 1024) alerts.push({ level: "warn", code: "LOW_SPACE", message: "Moins de 500 Mo libres sur le support de sauvegarde." });
    const extAgeH = lastExternalOk ? (now - Date.parse(lastExternalOk.startedAt)) / 3_600_000 : Infinity;
    if (!quiet && ext.configured && ext.present && extAgeH > 24) alerts.push({ level: "warn", code: "EXTERNAL_STALE", message: "Aucune copie externe depuis plus de 24 h." });
    const pendingPath = `${this.o.databasePath}.restore-pending.json`;
    const localFiles = existsSync(this.o.localDir) ? readdirSync(this.o.localDir).filter((f) => f.endsWith(ARCHIVE_EXTENSION)).length : 0;
    return {
      keyConfigured: !!key,
      keyId: key ? keyIdOf(key) : null,
      keyStorage: this.o.keyStore.kind,
      settings,
      running: !!this.running,
      lastLocal,
      lastExternalOk,
      lastExternalAttempt,
      external: ext,
      local: { path: this.o.localDir, freeBytes: freeBytes(this.o.localDir), count: localFiles },
      nextRunAt: key && settings.enabled ? new Date(Math.max(now, (this.lastAutoAt || now) + settings.intervalMinutes * 60_000)).toISOString() : null,
      pendingRestore: existsSync(pendingPath) ? (JSON.parse(readFileSync(pendingPath, "utf8")) as BackupManifest) : null,
      alerts
    };
  }

  async listArchives(actor: EngineActor, target: "local" | "external"): Promise<ArchiveInfo[]> {
    this.require(actor, "backup.run");
    const key = await this.o.keyStore.load();
    const myKeyId = key ? keyIdOf(key) : null;
    let folder = this.o.localDir;
    if (target === "external") {
      const ext = this.externalState();
      if (!ext.present) return [];
      folder = this.externalFolder(ext.path!);
    }
    if (!existsSync(folder)) return [];
    const out: ArchiveInfo[] = [];
    for (const f of readdirSync(folder).filter((x) => x.endsWith(ARCHIVE_EXTENSION))) {
      const p = join(folder, f);
      try {
        const buf = readFileSync(p);
        const { header } = readHeader(buf);
        out.push({ path: p, name: f, sizeBytes: buf.length, createdAt: header.createdAt, keyId: header.keyId, sameKey: header.keyId === myKeyId });
      } catch {
        /* fichier illisible ignoré dans la liste */
      }
    }
    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** Ouvre une archive avec la clé saisie (ou celle du poste) ; erreurs explicites. */
  private async open(path: string, recoveryKey?: string | null) {
    if (!path || !isAbsolute(path) || !existsSync(path)) throw new DomainError("VALIDATION", "fichier de sauvegarde introuvable");
    const key = recoveryKey && recoveryKey.trim() ? recoveryKey : await this.o.keyStore.load();
    if (!key) throw new DomainError("VALIDATION", "saisir la clé de récupération");
    try {
      return openArchive(readFileSync(path), key);
    } catch (e) {
      if (e instanceof ArchiveError) throw new DomainError(e.code === "WRONG_KEY" || e.code === "INVALID_KEY_FORMAT" ? "WRONG_RECOVERY_KEY" : "VALIDATION", e.message);
      throw e;
    }
  }

  /**
   * Test de restauration (§5.6) : déchiffre dans un dossier temporaire, ouvre la base,
   * contrôle son intégrité et ses volumes. La base active n'est jamais touchée.
   */
  async verify(actor: EngineActor | null, path: string, recoveryKey?: string | null): Promise<VerifyReport> {
    if (actor) this.require(actor, "backup.run");
    const { manifest, db } = await this.open(path, recoveryKey);
    const tmp = join(tmpdir(), `thunder-verify-${randomUUID()}.db`);
    writeFileSync(tmp, db);
    try {
      const probe = new Database(tmp, { readonly: true });
      try {
        const integrity = (probe.pragma("integrity_check") as { integrity_check: string }[]).map((r) => r.integrity_check).join(", ");
        const n = (sql: string) => (probe.prepare(sql).get() as { n: number }).n;
        const counts = {
          sales: n("SELECT COUNT(*) AS n FROM sale"),
          products: n("SELECT COUNT(*) AS n FROM product"),
          users: n("SELECT COUNT(*) AS n FROM user"),
          cashSessions: n("SELECT COUNT(*) AS n FROM cash_session")
        };
        if (integrity !== "ok") throw new DomainError("VALIDATION", `base de la sauvegarde endommagée : ${integrity}`);
        if (JSON.stringify(counts) !== JSON.stringify(manifest.counts)) throw new DomainError("VALIDATION", "volumes de la base différents du manifeste");
        if (actor) this.o.engine.recordAudit(actor.tenantId, actor, "backup.verified", { file: basename(path), createdAt: manifest.createdAt });
        return { ok: true, manifest, integrity, counts };
      } finally {
        probe.close();
      }
    } finally {
      rmSync(tmp, { force: true });
    }
  }

  /**
   * Prépare la restauration : la base est vérifiée puis déposée à côté de la base active ;
   * l'échange est fait au prochain démarrage du service (la base active est conservée).
   */
  async stageRestore(actor: EngineActor | null, path: string, recoveryKey: string, confirm: string): Promise<BackupManifest> {
    if (actor) this.require(actor, "backup.restore");
    if (actor && String(confirm ?? "").trim().toUpperCase() !== "RESTAURER") {
      throw new DomainError("VALIDATION", "saisir RESTAURER pour confirmer");
    }
    if (!recoveryKey || !recoveryKey.trim()) throw new DomainError("VALIDATION", "la clé de récupération est obligatoire pour restaurer");
    const report = await this.verify(null, path, recoveryKey);
    const { db } = await this.open(path, recoveryKey);
    writeAtomic(`${this.o.databasePath}.restore-pending`, db);
    writeFileSync(`${this.o.databasePath}.restore-pending.json`, JSON.stringify(report.manifest), "utf8");
    const tenantId = actor?.tenantId ?? report.manifest.installationId;
    try {
      this.o.engine.recordAudit(tenantId, actor, "backup.restore_staged", { file: basename(path), createdAt: report.manifest.createdAt });
    } catch {
      /* poste vierge : pas encore d'entreprise pour journaliser */
    }
    return report.manifest;
  }

  async cancelRestore(actor: EngineActor): Promise<void> {
    this.require(actor, "backup.restore");
    rmSync(`${this.o.databasePath}.restore-pending`, { force: true });
    rmSync(`${this.o.databasePath}.restore-pending.json`, { force: true });
  }

  // --- Planification -----------------------------------------------------------------------

  start(tickMs = 60_000): void {
    this.stop();
    this.lastAutoAt = Date.now();
    this.timer = setInterval(() => void this.tick(), tickMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async tick(): Promise<void> {
    if (!this.o.engine.auth.isInitialized()) return;
    const s = this.settings();
    if (!s.enabled || this.running) return;
    if (Date.now() - this.lastAutoAt < s.intervalMinutes * 60_000) return;
    this.lastAutoAt = Date.now();
    try {
      await this.run("auto", null);
    } catch {
      /* consigné dans l'historique ; la caisse n'est jamais interrompue */
    }
  }
}

function toView(r: Record<string, unknown>): BackupRunView {
  return {
    id: String(r.id),
    kind: r.kind as BackupRunView["kind"],
    target: r.target as BackupRunView["target"],
    path: (r.path as string | null) ?? null,
    sizeBytes: (r.size_bytes as number | null) ?? null,
    status: r.status as BackupRunView["status"],
    verified: r.verified === 1,
    error: (r.error as string | null) ?? null,
    startedAt: String(r.started_at),
    finishedAt: (r.finished_at as string | null) ?? null
  };
}

function writeAtomic(path: string, data: Buffer): void {
  writeFileSync(`${path}.tmp`, data);
  renameSync(`${path}.tmp`, path);
}

function freeBytes(path: string): number | null {
  try {
    const s = statfsSync(path);
    return s.bavail * s.bsize;
  } catch {
    return null;
  }
}

/**
 * Au démarrage, avant d'ouvrir la base : applique une restauration préparée.
 * La base remplacée (et ses fichiers WAL/SHM) est conservée sous un nom horodaté.
 */
export function applyPendingRestore(databasePath: string, now = new Date()): { applied: boolean; previous: string | null } {
  const pending = `${databasePath}.restore-pending`;
  if (!existsSync(pending)) return { applied: false, previous: null };
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  const previous = `${databasePath}.before-restore-${stamp}`;
  if (existsSync(databasePath)) {
    renameSync(databasePath, previous);
    for (const ext of ["-wal", "-shm"]) if (existsSync(databasePath + ext)) renameSync(databasePath + ext, previous + ext);
  }
  renameSync(pending, databasePath);
  if (existsSync(`${pending}.json`)) unlinkSync(`${pending}.json`);
  return { applied: true, previous: existsSync(previous) ? previous : null };
}
