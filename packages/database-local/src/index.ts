import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { migrations } from "./migrations.js";

export type LocalDatabase = Database.Database;
export { migrations } from "./migrations.js";

export interface OpenOptions {
  /** Chemin du fichier ; ":memory:" pour les tests. */
  path: string;
  readonly?: boolean;
}

/**
 * Ouvre la base locale avec les réglages de fiabilité recommandés :
 * WAL (lectures concurrentes, écritures durables), clés étrangères,
 * synchronous=FULL pour une vente jamais perdue après confirmation.
 * Le fichier est sur disque local, jamais partagé par dossier réseau (§7).
 */
export function openDatabase(options: OpenOptions): LocalDatabase {
  if (options.path !== ":memory:") mkdirSync(dirname(options.path), { recursive: true });
  const db = new Database(options.path, { readonly: options.readonly ?? false });
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = FULL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  db.pragma("temp_store = MEMORY");
  return db;
}

export interface MigrationResult {
  applied: number[];
  currentVersion: number;
}

export function migrate(db: LocalDatabase): MigrationResult {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL
  ) STRICT;`);
  const done = new Set<number>(
    (db.prepare("SELECT version FROM schema_migrations").all() as { version: number }[]).map((r) => r.version)
  );
  const applied: number[] = [];
  const insert = db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)");
  for (const m of [...migrations].sort((a, b) => a.version - b.version)) {
    if (done.has(m.version)) continue;
    db.transaction(() => {
      db.exec(m.sql);
      insert.run(m.version, m.name, new Date().toISOString());
    })();
    applied.push(m.version);
  }
  const row = db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as { v: number | null };
  return { applied, currentVersion: row.v ?? 0 };
}

export function openAndMigrate(options: OpenOptions): LocalDatabase {
  const db = openDatabase(options);
  migrate(db);
  return db;
}

/**
 * Sauvegarde cohérente d'une base active via l'API de sauvegarde SQLite
 * (jamais une copie brute des fichiers .db/.wal, cf. ARCHITECTURE_DESKTOP §5).
 */
export async function backupDatabase(db: LocalDatabase, destinationPath: string): Promise<{ totalPages: number }> {
  mkdirSync(dirname(destinationPath), { recursive: true });
  const result = await db.backup(destinationPath);
  return { totalPages: result.totalPages };
}

export function integrityCheck(db: LocalDatabase): { ok: boolean; messages: string[] } {
  const rows = db.pragma("integrity_check") as { integrity_check: string }[];
  const messages = rows.map((r) => r.integrity_check);
  return { ok: messages.length === 1 && messages[0] === "ok", messages };
}
