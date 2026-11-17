import { z } from "zod";
import { DomainError, requirePermission } from "@thunder/domain";
import { DEFAULT_TEMPLATE, TEMPLATE_VARIABLES, type MonoLogo, type ReceiptData, type ReceiptTemplate } from "@thunder/printing";
import { audit, iso, newId, notFound, type EngineActor, type EngineDeps } from "./context.js";
import type { SettingsService } from "./settings.js";

/**
 * Modèles de ticket versionnés (cahier des charges §5.5) :
 * chaque enregistrement crée une nouvelle version en brouillon ; seule l'activation
 * change le ticket en service. Restaurer = réactiver une version antérieure.
 * Textes et variables autorisées uniquement : aucun HTML, script ni contenu distant.
 */

const MAX_LINE = 64;

// Caractères de contrôle, balises et séquences ESC/POS interdits dans les textes saisis.
const safeText = (max: number) =>
  z
    .string()
    .max(max, `texte limité à ${max} caractères`)
    .refine((v) => !/[\u0000-\u001f\u007f<>]/.test(v), "caractères interdits (balises ou caractères de contrôle)")
    .refine((v) => (v.match(/\{\{[^}]*\}\}/g) ?? []).every((m) => (TEMPLATE_VARIABLES as readonly string[]).includes(m)), {
      message: `variables autorisées : ${TEMPLATE_VARIABLES.join(", ")}`
    })
    .transform((v) => v.trim());

export const logoSchema = z
  .object({
    width: z.number().int().min(8).max(576),
    height: z.number().int().min(1).max(320),
    monoBase64: z.string().max(40_000)
  })
  .superRefine((l, ctx) => {
    if (l.width % 8 !== 0) ctx.addIssue({ code: "custom", message: "largeur du logo : multiple de 8 points" });
    const expected = Math.ceil(l.width / 8) * l.height;
    let decoded = 0;
    try {
      decoded = Buffer.from(l.monoBase64, "base64").length;
    } catch {
      decoded = -1;
    }
    if (decoded !== expected) ctx.addIssue({ code: "custom", message: "image du logo invalide ou incomplète" });
  });

export const templateBodySchema = z.object({
  name: safeText(60).default("Ticket de caisse"),
  header: z.object({
    businessName: safeText(48),
    lines: z.array(safeText(MAX_LINE)).max(6, "6 lignes d'en-tête au maximum")
  }),
  footer: z.object({ lines: z.array(safeText(MAX_LINE)).max(6, "6 lignes de pied de page au maximum") }),
  showCashier: z.boolean().default(true),
  showEmployee: z.boolean().default(false),
  showLineDetails: z.boolean().default(true),
  logo: logoSchema.nullable().default(null)
});
export type TemplateBody = z.infer<typeof templateBodySchema>;

export interface TemplateVersionView {
  id: string;
  name: string;
  version: number;
  isActive: boolean;
  authorName: string | null;
  createdAt: string;
  hasLogo: boolean;
}

export interface TemplateDetail extends TemplateVersionView {
  body: TemplateBody;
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
  FROM receipt_template t LEFT JOIN user u ON u.id = t.author_user_id
  WHERE t.tenant_id = @tenantId AND (t.branch_id IS NULL OR t.branch_id = @branchId)`;

export class ReceiptService {
  constructor(
    private readonly deps: EngineDeps,
    private readonly settings: SettingsService
  ) {}

  private toDetail(r: Row): TemplateDetail {
    const body = templateBodySchema.parse(JSON.parse(r.body_json));
    return {
      id: r.id,
      name: r.name,
      version: r.version,
      isActive: r.is_active === 1,
      authorName: r.author_name,
      createdAt: r.created_at,
      hasLogo: !!body.logo,
      body
    };
  }

  /** Modèle de départ quand aucune version n'a encore été enregistrée. */
  defaultBody(actor: EngineActor): TemplateBody {
    const tenant = this.deps.db.prepare("SELECT name, activity FROM tenant WHERE id = ?").get(actor.tenantId) as { name: string; activity: string };
    const branch = this.deps.db.prepare("SELECT address, phone FROM branch WHERE id = ?").get(actor.branchId) as { address: string | null; phone: string | null };
    const lang = this.settings.printer(actor).receiptLang;
    const thanks = lang === "ar" ? "شكرا لزيارتكم" : tenant.activity === "restaurant" ? "Merci et bon appétit" : "Merci de votre visite";
    return templateBodySchema.parse({
      header: { businessName: tenant.name.slice(0, 48), lines: [branch.address, branch.phone].filter((x): x is string => !!x).map((x) => x.slice(0, MAX_LINE)) },
      footer: { lines: [thanks] }
    });
  }

  versions(actor: EngineActor): TemplateVersionView[] {
    requirePermission(actor, "settings.receipt");
    const rows = this.deps.db.prepare(`${SELECT} ORDER BY t.version DESC`).all({ tenantId: actor.tenantId, branchId: actor.branchId }) as Row[];
    return rows.map((r) => {
      const { body: _body, ...view } = this.toDetail(r);
      return view;
    });
  }

  get(actor: EngineActor, id: string): TemplateDetail {
    requirePermission(actor, "settings.receipt");
    const row = this.deps.db.prepare(`${SELECT} AND t.id = @id`).get({ tenantId: actor.tenantId, branchId: actor.branchId, id }) as Row | undefined;
    if (!row) throw notFound("modèle de ticket", id);
    return this.toDetail(row);
  }

  /** Version active, ou null si le modèle par défaut est utilisé. */
  activeRow(actor: EngineActor): TemplateDetail | null {
    const row = this.deps.db
      .prepare(`${SELECT} AND t.is_active = 1 ORDER BY t.branch_id DESC, t.version DESC LIMIT 1`)
      .get({ tenantId: actor.tenantId, branchId: actor.branchId }) as Row | undefined;
    return row ? this.toDetail(row) : null;
  }

  /** Données d'édition : version active (ou modèle par défaut) et dernier brouillon plus récent. */
  editorState(actor: EngineActor): { active: TemplateDetail | null; draft: TemplateDetail | null; defaultBody: TemplateBody } {
    requirePermission(actor, "settings.receipt");
    const active = this.activeRow(actor);
    const latest = this.deps.db
      .prepare(`${SELECT} ORDER BY t.version DESC LIMIT 1`)
      .get({ tenantId: actor.tenantId, branchId: actor.branchId }) as Row | undefined;
    const draft = latest && latest.is_active !== 1 && (!active || latest.version > active.version) ? this.toDetail(latest) : null;
    return { active, draft, defaultBody: this.defaultBody(actor) };
  }

  /** Enregistre une nouvelle version en brouillon : le ticket en service ne change pas. */
  saveDraft(actor: EngineActor, input: unknown): TemplateDetail {
    requirePermission(actor, "settings.receipt");
    const body = templateBodySchema.parse(input);
    const next = (this.deps.db.prepare("SELECT COALESCE(MAX(version), 0) + 1 AS v FROM receipt_template WHERE tenant_id = ?").get(actor.tenantId) as { v: number }).v;
    const id = newId();
    this.deps.db.transaction(() => {
      this.deps.db
        .prepare(
          "INSERT INTO receipt_template (id, tenant_id, branch_id, name, version, body_json, is_active, author_user_id, created_at) VALUES (?, ?, NULL, ?, ?, ?, 0, ?, ?)"
        )
        .run(id, actor.tenantId, body.name, next, JSON.stringify(body), actor.userId, iso(this.deps.clock));
      audit(this.deps, actor, "receipt_template.saved", "receipt_template", id, { version: next, hasLogo: !!body.logo });
    })();
    return this.get(actor, id);
  }

  /** Active une version (nouvelle ou antérieure). Les tickets déjà émis gardent leur version d'origine. */
  activate(actor: EngineActor, id: string): TemplateDetail {
    requirePermission(actor, "settings.receipt");
    const target = this.get(actor, id);
    this.deps.db.transaction(() => {
      this.deps.db.prepare("UPDATE receipt_template SET is_active = 0 WHERE tenant_id = ? AND is_active = 1").run(actor.tenantId);
      this.deps.db.prepare("UPDATE receipt_template SET is_active = 1 WHERE id = ? AND tenant_id = ?").run(id, actor.tenantId);
      audit(this.deps, actor, "receipt_template.activated", "receipt_template", id, { version: target.version });
    })();
    return this.get(actor, id);
  }

  /** Revient au modèle par défaut (aucune version active) ; l'historique est conservé. */
  deactivateAll(actor: EngineActor): void {
    requirePermission(actor, "settings.receipt");
    this.deps.db.prepare("UPDATE receipt_template SET is_active = 0 WHERE tenant_id = ?").run(actor.tenantId);
    audit(this.deps, actor, "receipt_template.reset_default", "receipt_template", null, {});
  }

  /** Modèle imprimable (sans le bitmap du logo, référencé par `logoRef`). */
  toPrintable(body: TemplateBody, version: number, logoRef: string | null, paperWidthMm: 58 | 80): ReceiptTemplate {
    return {
      ...DEFAULT_TEMPLATE,
      version,
      paperWidthMm,
      header: { businessName: body.header.businessName, lines: body.header.lines.filter(Boolean) },
      footer: { lines: body.footer.lines.filter(Boolean) },
      showCashier: body.showCashier,
      showEmployee: body.showEmployee,
      showLineDetails: body.showLineDetails,
      logoRef: body.logo ? logoRef : null
    };
  }

  /** Modèle en service pour les nouveaux tickets de ce poste. */
  activeTemplate(actor: EngineActor): ReceiptTemplate {
    const paper = this.settings.printer(actor).paperWidthMm;
    const active = this.activeRow(actor);
    if (active) return this.toPrintable(active.body, active.version, active.id, paper);
    return this.toPrintable(this.defaultBody(actor), 0, null, paper);
  }

  /** Logo d'une version donnée (lecture autorisée à tout utilisateur : nécessaire pour imprimer). */
  logoFor(actor: EngineActor, logoRef: string | null | undefined): MonoLogo | null {
    if (!logoRef) return null;
    const row = this.deps.db.prepare("SELECT body_json FROM receipt_template WHERE id = ? AND tenant_id = ?").get(logoRef, actor.tenantId) as { body_json: string } | undefined;
    if (!row) return null;
    const logo = (JSON.parse(row.body_json) as TemplateBody).logo;
    return logo ?? null;
  }

  /** Vente fictive pour l'aperçu de l'éditeur (aucune écriture en base). */
  sampleData(actor: EngineActor): ReceiptData {
    const tenant = this.deps.db.prepare("SELECT currency FROM tenant WHERE id = ?").get(actor.tenantId) as { currency: string };
    const lang = this.settings.printer(actor).receiptLang;
    const ar = lang === "ar";
    return {
      number: "S1-C1-000123",
      kind: "sale",
      dateIso: this.deps.clock.now().toISOString(),
      terminalName: ar ? "الصندوق 1" : "Caisse 1",
      cashierName: actor.displayName,
      currency: tenant.currency,
      lines: [
        { label: ar ? "قهوة بالحليب" : "Café crème", qtyMilli: 2000, unitPriceMinor: 1500, netMinor: 3000, discountMinor: 0, performerName: actor.displayName },
        {
          label: ar ? "شامبو 400 مل" : "Shampooing nourrissant au karité, flacon 400 ml",
          qtyMilli: 1000,
          unitPriceMinor: 4500,
          netMinor: 4050,
          discountMinor: 450,
          performerName: actor.displayName
        },
        { label: ar ? "خبز" : "Pain", qtyMilli: 3000, unitPriceMinor: 120, netMinor: 360, discountMinor: 0 }
      ],
      totals: { grossMinor: 7860, discountMinor: 450, taxMinor: 1235, totalMinor: 7410 },
      payments: [{ method: "cash", amountMinor: 8000 }],
      changeMinor: 590,
      isDuplicate: false,
      lang
    };
  }
}
