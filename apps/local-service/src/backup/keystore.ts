import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Conservation sur le poste de la clé de récupération, pour les sauvegardes automatiques.
 * Sous Windows : chiffrée par DPAPI (compte Windows de l'utilisateur), hors de la base SQLite
 * — une sauvegarde ne contient donc jamais sa propre clé. La clé de récupération notée par
 * le gérant reste indispensable pour restaurer sur un autre poste.
 */
export interface KeyStore {
  readonly kind: "dpapi" | "file" | "memory";
  load(): Promise<string | null>;
  save(key: string): Promise<void>;
  clear(): Promise<void>;
}

export class MemoryKeyStore implements KeyStore {
  readonly kind = "memory" as const;
  private key: string | null = null;
  async load() {
    return this.key;
  }
  async save(key: string) {
    this.key = key;
  }
  async clear() {
    this.key = null;
  }
}

function powershell(script: string, stdin: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
      { windowsHide: true, timeout: 20_000, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => (err ? reject(new Error(String(stderr).trim() || err.message)) : resolve(String(stdout).trim()))
    );
    // La clé transite par l'entrée standard, jamais par la ligne de commande (visible des autres processus).
    child.stdin?.end(stdin);
  });
}

const PROTECT = `Add-Type -AssemblyName System.Security; $t=[Console]::In.ReadToEnd().Trim(); $b=[Text.Encoding]::UTF8.GetBytes($t); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b,[Text.Encoding]::UTF8.GetBytes('thunder-backup'),'CurrentUser'))`;
const UNPROTECT = `Add-Type -AssemblyName System.Security; $t=[Console]::In.ReadToEnd().Trim(); $b=[Convert]::FromBase64String($t); [Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect($b,[Text.Encoding]::UTF8.GetBytes('thunder-backup'),'CurrentUser'))`;

export class DpapiKeyStore implements KeyStore {
  readonly kind = "dpapi" as const;
  private cache: string | null | undefined;
  constructor(private readonly file: string) {}

  async load(): Promise<string | null> {
    if (this.cache !== undefined) return this.cache;
    if (!existsSync(this.file)) return (this.cache = null);
    this.cache = await powershell(UNPROTECT, readFileSync(this.file, "utf8"));
    return this.cache;
  }
  async save(key: string): Promise<void> {
    const protectedB64 = await powershell(PROTECT, key);
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, protectedB64, "utf8");
    this.cache = key;
  }
  async clear(): Promise<void> {
    if (existsSync(this.file)) unlinkSync(this.file);
    this.cache = null;
  }
}

/** Repli hors Windows (développement) : fichier en clair, lisible par le seul propriétaire. */
export class FileKeyStore implements KeyStore {
  readonly kind = "file" as const;
  constructor(private readonly file: string) {}
  async load() {
    return existsSync(this.file) ? readFileSync(this.file, "utf8").trim() : null;
  }
  async save(key: string) {
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, key, { encoding: "utf8", mode: 0o600 });
  }
  async clear() {
    if (existsSync(this.file)) unlinkSync(this.file);
  }
}

export function defaultKeyStore(file: string): KeyStore {
  return process.platform === "win32" ? new DpapiKeyStore(file) : new FileKeyStore(file);
}
