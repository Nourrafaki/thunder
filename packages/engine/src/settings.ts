import { z } from "zod";
import { DomainError, requirePermission } from "@thunder/domain";
import { audit, type EngineActor, type EngineDeps } from "./context.js";

/**
 * Réglages propres à un poste (terminal) : imprimante, langue du ticket, tiroir.
 * Stockés dans `terminal.settings_json`, validés à l'écriture comme à la lecture.
 */
export const printerSettingsSchema = z.object({
  /** none : impression via la boîte de dialogue système (aperçu, navigateur). */
  transport: z.enum(["none", "windows", "tcp", "file"]).default("none"),
  /** Nom de l'imprimante Windows (transport windows). */
  printerName: z.string().max(200).default(""),
  host: z.string().max(253).default(""),
  port: z.number().int().min(1).max(65535).default(9100),
  /** Chemin de fichier (transport file, pour tests et diagnostic). */
  filePath: z.string().max(500).default(""),
  paperWidthMm: z.union([z.literal(58), z.literal(80)]).default(80),
  codePage: z.enum(["cp858", "cp850", "cp437"]).default("cp858"),
  /** Valeur ESC t propre au modèle ; null = valeur standard de la page de code. */
  escT: z.number().int().min(0).max(255).nullable().default(null),
  /** text : ESC/POS texte ; raster : ticket dessiné par l'interface (obligatoire pour l'arabe). */
  mode: z.enum(["text", "raster"]).default("text"),
  receiptLang: z.enum(["fr", "ar"]).default("fr"),
  autoPrint: z.boolean().default(true),
  cut: z.boolean().default(true),
  openDrawerOnCash: z.boolean().default(true)
});
export type PrinterSettings = z.infer<typeof printerSettingsSchema>;

/**
 * Balance du poste.
 *  - connection « serial » : balance reliée au PC (RS-232 ou USB-série), lue par l'interface (Web Serial) ;
 *    request = commande envoyée pour demander le poids (« none » : la balance l'envoie en continu).
 *  - barcodes : étiquettes imprimées par une balance étiqueteuse, EAN-13 « 2X + PLU + valeur + clé »,
 *    la valeur étant le poids en grammes (« weight ») ou le prix en centimes (« price »).
 */
export const scaleSettingsSchema = z.object({
  connection: z.enum(["none", "serial"]).default("none"),
  baudRate: z.union([z.literal(1200), z.literal(2400), z.literal(4800), z.literal(9600), z.literal(19200), z.literal(38400)]).default(9600),
  request: z.enum(["none", "W", "ENQ", "P"]).default("none"),
  barcodes: z
    .object({
      enabled: z.boolean().default(false),
      prefixes: z.array(z.string().regex(/^2\d$/)).min(1).max(10).default(["21", "22", "23", "24", "25", "26", "27", "28", "29"]),
      content: z.enum(["weight", "price"]).default("weight"),
      pluLength: z.union([z.literal(4), z.literal(5), z.literal(6)]).default(5)
    })
    .default(() => ({ enabled: false, prefixes: ["21", "22", "23", "24", "25", "26", "27", "28", "29"], content: "weight" as const, pluLength: 5 as const }))
});
export type ScaleSettings = z.infer<typeof scaleSettingsSchema>;

const terminalSettingsSchema = z
  .object({
    printer: printerSettingsSchema.default(printerSettingsSchema.parse({})),
    scale: scaleSettingsSchema.default(scaleSettingsSchema.parse({}))
  })
  .passthrough();

export class SettingsService {
  constructor(private readonly deps: EngineDeps) {}

  private read(actor: EngineActor): z.infer<typeof terminalSettingsSchema> {
    const row = this.deps.db.prepare("SELECT settings_json FROM terminal WHERE id = ? AND tenant_id = ?").get(actor.terminalId, actor.tenantId) as
      | { settings_json: string }
      | undefined;
    if (!row) throw new DomainError("NOT_FOUND", "terminal introuvable");
    const parsed = terminalSettingsSchema.safeParse(JSON.parse(row.settings_json || "{}"));
    // Un réglage illisible ne doit jamais bloquer la caisse : retour aux valeurs par défaut.
    return parsed.success ? parsed.data : terminalSettingsSchema.parse({});
  }

  /** Lecture autorisée à tout utilisateur connecté du poste (nécessaire pour imprimer). */
  printer(actor: EngineActor): PrinterSettings {
    return this.read(actor).printer;
  }

  /** Lecture autorisée à tout utilisateur connecté du poste (nécessaire pour peser et scanner). */
  scale(actor: EngineActor): ScaleSettings {
    return this.read(actor).scale;
  }

  updateScale(actor: EngineActor, input: unknown): ScaleSettings {
    requirePermission(actor, "settings.manage");
    const current = this.read(actor);
    const patch = (input ?? {}) as Partial<ScaleSettings>;
    const next = scaleSettingsSchema.parse({ ...current.scale, ...patch, barcodes: { ...current.scale.barcodes, ...(patch.barcodes ?? {}) } });
    this.deps.db
      .prepare("UPDATE terminal SET settings_json = ? WHERE id = ? AND tenant_id = ?")
      .run(JSON.stringify({ ...current, scale: next }), actor.terminalId, actor.tenantId);
    audit(this.deps, actor, "settings.scale.updated", "terminal", actor.terminalId, { connection: next.connection, barcodes: next.barcodes.enabled, content: next.barcodes.content });
    return next;
  }

  updatePrinter(actor: EngineActor, input: unknown): PrinterSettings {
    requirePermission(actor, "settings.manage");
    const current = this.read(actor);
    const next = printerSettingsSchema.parse({ ...current.printer, ...(input as object) });
    if (next.transport === "windows" && !next.printerName) throw new DomainError("VALIDATION", "choisir une imprimante Windows");
    if (next.transport === "tcp" && !next.host) throw new DomainError("VALIDATION", "indiquer l'adresse IP de l'imprimante réseau");
    if (next.transport === "file" && !next.filePath) throw new DomainError("VALIDATION", "indiquer le fichier de sortie");
    if (next.receiptLang === "ar" && next.transport !== "none" && next.mode !== "raster") {
      throw new DomainError("VALIDATION", "le ticket en arabe nécessite le mode image (raster)");
    }
    this.deps.db
      .prepare("UPDATE terminal SET settings_json = ? WHERE id = ? AND tenant_id = ?")
      .run(JSON.stringify({ ...current, printer: next }), actor.terminalId, actor.tenantId);
    audit(this.deps, actor, "settings.printer.updated", "terminal", actor.terminalId, { transport: next.transport, mode: next.mode, paperWidthMm: next.paperWidthMm });
    return next;
  }
}
