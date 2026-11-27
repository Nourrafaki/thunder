import { z } from "zod";
import { DomainError, requirePermission } from "@thunder/domain";
import { DEFAULT_PREFERENCES, evaluateTheme, presetForActivity, type ThemeBody, type ThemeEvaluation, type UserPreferences } from "@thunder/ui";
import { audit, iso, newId, notFound, type EngineActor, type EngineDeps } from "./context.js";

/**
 * Thème de l'entreprise versionné (Paramètres > Apparence, cahier des charges §5.1).
 * Valeurs structurées uniquement ; chaque version est évaluée (contrastes clair/sombre)
 * et refusée si un texte ou une action deviendrait illisible.
 */

const MAX_LOGO_BYTES = 200 * 1024;
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, "couleur au format #RRGGBB");

/** Logo d'interface : PNG, JPEG ou WebP uniquement (pas de SVG : il peut contenir du script). */
const logoDataUrl = z
  .string()
  .max(Math.ceil((MAX_LOGO_BYTES * 4) / 3) + 40)
  .refine((v) => /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(v), "logo : PNG, JPEG ou WebP uniquement")
  .refine((v) => {
    const bytes = Buffer.from(v.slice(v.indexOf(",") + 1), "base64");
    if (bytes.length === 0 || bytes.length > MAX_LOGO_BYTES) return false;
    const png = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
    const jpg = bytes[0] === 0xff && bytes[1] === 0xd8;
    const webp = bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP";
    return png || jpg || webp;
  }, "logo : fichier image invalide ou supérieur à 200 Ko");

const plainText = (max: number) =>
  z
    .string()
    .max(max)
    .refine((v) => !/[\u0000-\u001f\u007f<>]/.test(v), "caractères interdits")
    .transform((v) => v.trim());

export const themeBodySchema = z.object({
  name: plainText(60).default("Thème"),
  preset: z.enum(["thunder", "retail", "restaurant", "salon", "custom"]).default("custom"),
  brand: z.object({ displayName: plainText(40).default(""), logoDataUrl: logoDataUrl.nullable().default(null) }),
  colors: z.object({
    primary: hex,
    accent: hex,
    neutral: z.enum(["cool", "neutral", "warm", "brand"]),
    /** Fond personnalisé du mode sombre ; null = fond des tons neutres. */
    darkBackground: hex.nullable().default(null)
  }),
  shape: z.object({ buttons: z.enum(["square", "rounded", "pill"]) }),
  layout: z.object({
    density: z.enum(["comfortable", "compact"]),
    touchSize: z.enum(["standard", "large"]),
    tileSize: z.enum(["small", "medium", "large"]),
    cartSide: z.enum(["right", "left"]),
    showStockOnTiles: z.boolean(),
    // Ajoutés le 2026-11-27 : absents des thèmes plus anciens, qui gardent l'aspect d'avant (barre claire, contours).
    railStyle: z.enum(["light", "dark", "brand"]).default("light"),
    tileStyle: z.enum(["outline", "tinted", "banner"]).default("outline"),
    saleMode: z.enum(["tiles", "scan"]).default("tiles")
  }),
  defaultMode: z.enum(["light", "dark", "system"])
}) satisfies z.ZodType<ThemeBody, unknown>;

export const userPreferencesSchema = z.object({
  mode: z.enum(["company", "light", "dark", "system"]).default("company"),
  textScale: z.union([z.literal(90), z.literal(100), z.literal(115), z.literal(130)]).default(100),
  density: z.enum(["company", "comfortable", "compact"]).default("company"),
  lang: z.enum(["fr", "ar"]).default("fr")
});

export interface ThemeVersionView {
  id: string;
  name: string;
  version: number;
  isActive: boolean;
  authorName: string | null;
  createdAt: string;
}

export interface ThemeDetail extends ThemeVersionView {
  body: ThemeBody;
}

interface Row {
  id: string;
  name: string;
  version: number;
  is_active: number;
  body_json: string;
  created_at: string;
  author_name: string | null;
}

const SELECT = `SELECT t.id, t.name, t.version, t.is_active, t.body_json, t.created_at, u.display_name AS author_name
  FROM theme t LEFT JOIN user u ON u.id = t.author_user_id WHERE t.tenant_id = @tenantId`;

export class ThemeService {
  constructor(private readonly deps: EngineDeps) {}

  private toDetail(r: Row): ThemeDetail {
    return {
      id: r.id,
      name: r.name,
      version: r.version,
      isActive: r.is_active === 1,
      authorName: r.author_name,
      createdAt: r.created_at,
      body: themeBodySchema.parse(JSON.parse(r.body_json))
    };
  }

  /** Thème par défaut : modèle du métier, nom de l'entreprise. */
  defaultBody(tenantId: string): ThemeBody {
    const t = this.deps.db.prepare("SELECT name, activity FROM tenant WHERE id = ?").get(tenantId) as { name: string; activity: string } | undefined;
    const preset = presetForActivity(t?.activity ?? "retail");
    return { ...preset, brand: { displayName: (t?.name ?? "").slice(0, 40), logoDataUrl: null } };
  }

  /**
   * Thème en service, lisible avant connexion (écran de connexion à la marque de l'entreprise).
   * Ne contient que des réglages visuels : aucune donnée métier.
   */
  active(tenantId: string): { id: string | null; version: number; body: ThemeBody } {
    const row = this.deps.db.prepare(`${SELECT} AND t.is_active = 1 ORDER BY t.version DESC LIMIT 1`).get({ tenantId }) as Row | undefined;
    if (!row) return { id: null, version: 0, body: this.defaultBody(tenantId) };
    try {
      const d = this.toDetail(row);
      return { id: d.id, version: d.version, body: d.body };
    } catch {
      // Une version illisible ne doit jamais bloquer la caisse : retour au thème par défaut.
      return { id: null, version: 0, body: this.defaultBody(tenantId) };
    }
  }

  versions(actor: EngineActor): ThemeVersionView[] {
    requirePermission(actor, "settings.theme");
    return (this.deps.db.prepare(`${SELECT} ORDER BY t.version DESC`).all({ tenantId: actor.tenantId }) as Row[]).map((r) => ({
      id: r.id,
      name: r.name,
      version: r.version,
      isActive: r.is_active === 1,
      authorName: r.author_name,
      createdAt: r.created_at
    }));
  }

  get(actor: EngineActor, id: string): ThemeDetail {
    requirePermission(actor, "settings.theme");
    const row = this.deps.db.prepare(`${SELECT} AND t.id = @id`).get({ tenantId: actor.tenantId, id }) as Row | undefined;
    if (!row) throw notFound("thème", id);
    return this.toDetail(row);
  }

  editorState(actor: EngineActor): { active: ThemeDetail | null; draft: ThemeDetail | null; defaultBody: ThemeBody } {
    requirePermission(actor, "settings.theme");
    const activeRow = this.deps.db.prepare(`${SELECT} AND t.is_active = 1 LIMIT 1`).get({ tenantId: actor.tenantId }) as Row | undefined;
    const latest = this.deps.db.prepare(`${SELECT} ORDER BY t.version DESC LIMIT 1`).get({ tenantId: actor.tenantId }) as Row | undefined;
    const active = activeRow ? this.toDetail(activeRow) : null;
    const draft = latest && latest.is_active !== 1 && (!active || latest.version > active.version) ? this.toDetail(latest) : null;
    return { active, draft, defaultBody: this.defaultBody(actor.tenantId) };
  }

  /** Évaluation sans enregistrement (aperçu de l'éditeur). */
  evaluate(input: unknown): { body: ThemeBody; evaluation: ThemeEvaluation } {
    const body = themeBodySchema.parse(input);
    return { body, evaluation: evaluateTheme(body) };
  }

  saveDraft(actor: EngineActor, input: unknown): ThemeDetail & { evaluation: ThemeEvaluation } {
    requirePermission(actor, "settings.theme");
    const { body, evaluation } = this.evaluate(input);
    if (evaluation.errors.length > 0) {
      throw new DomainError("VALIDATION", `thème illisible : ${evaluation.errors[0]}`, { errors: evaluation.errors });
    }
    const next = (this.deps.db.prepare("SELECT COALESCE(MAX(version), 0) + 1 AS v FROM theme WHERE tenant_id = ?").get(actor.tenantId) as { v: number }).v;
    const id = newId();
    this.deps.db.transaction(() => {
      this.deps.db
        .prepare("INSERT INTO theme (id, tenant_id, branch_id, name, version, body_json, is_active, author_user_id, created_at) VALUES (?, ?, NULL, ?, ?, ?, 0, ?, ?)")
        .run(id, actor.tenantId, body.name, next, JSON.stringify(body), actor.userId, iso(this.deps.clock));
      audit(this.deps, actor, "theme.saved", "theme", id, { version: next, preset: body.preset, warnings: evaluation.warnings.length });
    })();
    return { ...this.get(actor, id), evaluation };
  }

  activate(actor: EngineActor, id: string): ThemeDetail {
    requirePermission(actor, "settings.theme");
    const target = this.get(actor, id);
    const evaluation = evaluateTheme(target.body);
    if (evaluation.errors.length > 0) throw new DomainError("VALIDATION", `thème illisible : ${evaluation.errors[0]}`);
    this.deps.db.transaction(() => {
      this.deps.db.prepare("UPDATE theme SET is_active = 0 WHERE tenant_id = ? AND is_active = 1").run(actor.tenantId);
      this.deps.db.prepare("UPDATE theme SET is_active = 1 WHERE id = ? AND tenant_id = ?").run(id, actor.tenantId);
      audit(this.deps, actor, "theme.activated", "theme", id, { version: target.version });
    })();
    return this.get(actor, id);
  }

  resetDefault(actor: EngineActor): void {
    requirePermission(actor, "settings.theme");
    this.deps.db.prepare("UPDATE theme SET is_active = 0 WHERE tenant_id = ?").run(actor.tenantId);
    audit(this.deps, actor, "theme.reset_default", "theme", null, {});
  }

  // --- Préférences personnelles (tout utilisateur, pour lui-même uniquement) -----

  preferences(actor: EngineActor): UserPreferences {
    const row = this.deps.db.prepare("SELECT prefs_json FROM user WHERE id = ? AND tenant_id = ?").get(actor.userId, actor.tenantId) as { prefs_json: string } | undefined;
    const parsed = userPreferencesSchema.safeParse(JSON.parse(row?.prefs_json || "{}"));
    return parsed.success ? parsed.data : DEFAULT_PREFERENCES;
  }

  updatePreferences(actor: EngineActor, input: unknown): UserPreferences {
    const next = userPreferencesSchema.parse({ ...this.preferences(actor), ...(input as object) });
    this.deps.db.prepare("UPDATE user SET prefs_json = ? WHERE id = ? AND tenant_id = ?").run(JSON.stringify(next), actor.userId, actor.tenantId);
    return next;
  }
}
