import { join } from "node:path";

/**
 * Configuration du service local. Le service n'écoute que sur l'adresse locale :
 * l'accès distant du gérant passe par un réseau privé (VPN), jamais par une ouverture de port publique.
 */
export interface ServiceConfig {
  host: string;
  port: number;
  dataDir: string;
  databasePath: string;
  backupDir: string;
  sessionTtlMinutes: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServiceConfig {
  const dataDir = env.THUNDER_DATA_DIR ?? defaultDataDir(env);
  return {
    host: env.THUNDER_HOST ?? "127.0.0.1",
    port: Number(env.THUNDER_PORT ?? 7474),
    dataDir,
    databasePath: env.THUNDER_DB_PATH ?? join(dataDir, "thunder.db"),
    backupDir: env.THUNDER_BACKUP_DIR ?? join(dataDir, "backups"),
    sessionTtlMinutes: Number(env.THUNDER_SESSION_TTL_MINUTES ?? 12 * 60)
  };
}

function defaultDataDir(env: NodeJS.ProcessEnv): string {
  if (env.LOCALAPPDATA) return join(env.LOCALAPPDATA, "Thunder", "data");
  return join(process.cwd(), "data");
}
