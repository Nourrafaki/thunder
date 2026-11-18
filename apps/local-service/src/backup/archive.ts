import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";

/**
 * Format d'archive de sauvegarde Thunder (.thunderbak) :
 *
 *   "THNDRBK1" | u32 longueur de l'en-tête | en-tête JSON (en clair) | données chiffrées | étiquette GCM (16 o)
 *
 * En-tête en clair : uniquement ce qu'il faut pour déchiffrer et reconnaître l'archive
 * (date, paramètres scrypt, IV, empreinte de clé) — aucune donnée métier.
 * Données chiffrées (AES-256-GCM) : gzip( u32 longueur du manifeste | manifeste JSON | base SQLite ).
 * La clé est dérivée par scrypt de la clé de récupération et d'un sel propre à chaque archive.
 */

export const MAGIC = Buffer.from("THNDRBK1", "ascii");
export const ARCHIVE_EXTENSION = ".thunderbak";
const SCRYPT = { N: 1 << 15, r: 8, p: 1 } as const;
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export interface ArchiveHeader {
  format: 1;
  createdAt: string;
  kdf: { name: "scrypt"; salt: string; N: number; r: number; p: number };
  cipher: "aes-256-gcm";
  iv: string;
  /** Empreinte de la clé de récupération (ne permet pas de la retrouver). */
  keyId: string;
}

export interface BackupManifest {
  createdAt: string;
  installationId: string;
  tenantName: string;
  schemaVersion: number;
  appVersion: string;
  dbSize: number;
  dbSha256: string;
  counts: { sales: number; products: number; users: number; cashSessions: number };
  lastSaleNumber: string | null;
  lastSaleAt: string | null;
}

export class ArchiveError extends Error {
  constructor(
    public readonly code: "NOT_AN_ARCHIVE" | "WRONG_KEY" | "CORRUPTED" | "INVALID_KEY_FORMAT",
    message: string
  ) {
    super(message);
    this.name = "ArchiveError";
  }
}

/** Clé de récupération : 160 bits aléatoires, 32 caractères base32 en 8 groupes de 4. */
export function generateRecoveryKey(): string {
  const bytes = randomBytes(20);
  let bits = 0;
  let value = 0;
  let out = "";
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return out.match(/.{4}/g)!.join("-");
}

/** Normalise une saisie (minuscules, espaces, tirets, O/0 et I/1 confondus) et vérifie le format. */
export function normalizeRecoveryKey(input: string): string {
  const k = String(input ?? "")
    .toUpperCase()
    .replace(/[\s-]/g, "")
    .replace(/0/g, "O")
    .replace(/1/g, "I")
    .replace(/8/g, "B");
  if (!/^[A-Z2-7]{32}$/.test(k)) throw new ArchiveError("INVALID_KEY_FORMAT", "clé de récupération invalide : 32 caractères (8 groupes de 4)");
  return k;
}

export function formatRecoveryKey(normalized: string): string {
  return normalized.match(/.{4}/g)!.join("-");
}

export function keyIdOf(recoveryKey: string): string {
  return createHash("sha256").update(`thunder-key-id:${normalizeRecoveryKey(recoveryKey)}`).digest("hex").slice(0, 12);
}

function derive(recoveryKey: string, salt: Buffer, kdf: { N: number; r: number; p: number }): Buffer {
  return scryptSync(normalizeRecoveryKey(recoveryKey), salt, 32, { N: kdf.N, r: kdf.r, p: kdf.p, maxmem: 128 * kdf.N * kdf.r * 2 });
}

export function sha256(buf: Uint8Array): string {
  return createHash("sha256").update(buf).digest("hex");
}

export function createArchive(db: Buffer, manifest: BackupManifest, recoveryKey: string): Buffer {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const header: ArchiveHeader = {
    format: 1,
    createdAt: manifest.createdAt,
    kdf: { name: "scrypt", salt: salt.toString("base64"), ...SCRYPT },
    cipher: "aes-256-gcm",
    iv: iv.toString("base64"),
    keyId: keyIdOf(recoveryKey)
  };
  const headerBuf = Buffer.from(JSON.stringify(header), "utf8");
  const manifestBuf = Buffer.from(JSON.stringify(manifest), "utf8");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(manifestBuf.length);
  const plain = gzipSync(Buffer.concat([len, manifestBuf, db]), { level: 6 });
  const cipher = createCipheriv("aes-256-gcm", derive(recoveryKey, salt, SCRYPT), iv);
  cipher.setAAD(headerBuf); // l'en-tête en clair est authentifié : il ne peut pas être modifié
  const enc = Buffer.concat([cipher.update(plain), cipher.final()]);
  const hlen = Buffer.alloc(4);
  hlen.writeUInt32BE(headerBuf.length);
  return Buffer.concat([MAGIC, hlen, headerBuf, enc, cipher.getAuthTag()]);
}

export function readHeader(buf: Buffer): { header: ArchiveHeader; headerBuf: Buffer; bodyOffset: number } {
  if (buf.length < MAGIC.length + 4 + 16 || !buf.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new ArchiveError("NOT_AN_ARCHIVE", "ce fichier n'est pas une sauvegarde Thunder");
  }
  const hlen = buf.readUInt32BE(MAGIC.length);
  const start = MAGIC.length + 4;
  if (hlen > 4096 || start + hlen + 16 > buf.length) throw new ArchiveError("CORRUPTED", "en-tête de sauvegarde illisible");
  const headerBuf = buf.subarray(start, start + hlen);
  let header: ArchiveHeader;
  try {
    header = JSON.parse(headerBuf.toString("utf8")) as ArchiveHeader;
  } catch {
    throw new ArchiveError("CORRUPTED", "en-tête de sauvegarde illisible");
  }
  if (header.format !== 1 || header.cipher !== "aes-256-gcm") throw new ArchiveError("NOT_AN_ARCHIVE", "format de sauvegarde non pris en charge");
  return { header, headerBuf, bodyOffset: start + hlen };
}

export function openArchive(buf: Buffer, recoveryKey: string): { header: ArchiveHeader; manifest: BackupManifest; db: Buffer } {
  const { header, headerBuf, bodyOffset } = readHeader(buf);
  if (header.keyId !== keyIdOf(recoveryKey)) {
    throw new ArchiveError("WRONG_KEY", "cette sauvegarde a été chiffrée avec une autre clé de récupération");
  }
  const decipher = createDecipheriv("aes-256-gcm", derive(recoveryKey, Buffer.from(header.kdf.salt, "base64"), header.kdf), Buffer.from(header.iv, "base64"));
  decipher.setAAD(headerBuf);
  decipher.setAuthTag(buf.subarray(buf.length - 16));
  let plain: Buffer;
  try {
    plain = gunzipSync(Buffer.concat([decipher.update(buf.subarray(bodyOffset, buf.length - 16)), decipher.final()]));
  } catch {
    throw new ArchiveError("CORRUPTED", "sauvegarde altérée ou incomplète : contrôle d'intégrité en échec");
  }
  const mlen = plain.readUInt32BE(0);
  const manifest = JSON.parse(plain.subarray(4, 4 + mlen).toString("utf8")) as BackupManifest;
  const db = plain.subarray(4 + mlen);
  if (db.length !== manifest.dbSize || sha256(db) !== manifest.dbSha256) {
    throw new ArchiveError("CORRUPTED", "base contenue dans la sauvegarde incohérente avec son manifeste");
  }
  return { header, manifest, db };
}
