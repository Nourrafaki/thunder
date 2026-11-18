import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { DARK_BACKGROUND_SWATCHES, evaluateTheme, formatRatio, mix, THEME_PRESETS, type ThemeBody, type ThemeCheck } from "@thunder/ui";
import { describeError, get, post } from "../api.ts";
import { dateTime } from "../format.ts";
import { Icon } from "../icons.tsx";
import { imageFileToMonoLogo } from "../print.ts";
import { themeStyle, useTheme } from "../theme.tsx";
import type { AppContextValue } from "../App.tsx";

interface Version {
  id: string;
  name: string;
  version: number;
  isActive: boolean;
  authorName: string | null;
  createdAt: string;
}
interface Detail extends Version {
  body: ThemeBody;
}

type Device = "pos" | "tablet" | "phone";
const DEVICES: Record<Device, { w: number; h: number; label: string; icon: "monitor" | "tablet" | "phone" }> = {
  pos: { w: 1366, h: 768, label: "Caisse 1366", icon: "monitor" },
  tablet: { w: 1024, h: 720, label: "Tablette 1024", icon: "tablet" },
  phone: { w: 390, h: 760, label: "Portail mobile", icon: "phone" }
};

const SWATCHES = ["#1d4ed8", "#0369a1", "#047857", "#15803d", "#b4441c", "#b91c1c", "#be185d", "#7e22ce", "#4338ca", "#334155", "#a16207", "#0f766e"];

/**
 * Paramètres > Apparence : identité visuelle de l'entreprise, choix contrôlés,
 * aperçu clair/sombre sur plusieurs écrans, contrôle des contrastes, versions.
 */
export function ThemeEditor({ ctx }: { ctx: AppContextValue }) {
  const { refreshTheme } = useTheme();
  const [body, setBody] = useState<ThemeBody | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [versions, setVersions] = useState<Version[]>([]);
  const [msg, setMsg] = useState<{ kind: "ok" | "error" | "warn" | "info"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [device, setDevice] = useState<Device>("pos");
  const [previewMode, setPreviewMode] = useState<"light" | "dark" | "both">("both");

  const loadVersions = () => get<Version[]>("/themes").then(setVersions).catch(() => undefined);
  useEffect(() => {
    get<{ active: Detail | null; draft: Detail | null; defaultBody: ThemeBody }>("/themes/editor")
      .then((st) => {
        const start = st.draft ?? st.active;
        setBody(start ? start.body : st.defaultBody);
        setSavedId(start?.id ?? null);
      })
      .catch((e) => setMsg({ kind: "error", text: describeError(e) }));
    void loadVersions();
  }, []);

  const evaluation = useMemo(() => (body ? evaluateTheme(body) : null), [body]);
  if (!body || !evaluation) return <div className="card">{msg ? <div className="alert error">{msg.text}</div> : "Chargement…"}</div>;

  const update = (patch: Partial<ThemeBody>) => {
    setBody({ ...body, ...patch, preset: patch.preset ?? (patch.colors || patch.layout || patch.shape ? "custom" : body.preset) });
    setDirty(true);
    setMsg(null);
  };
  const applyPreset = (key: keyof typeof THEME_PRESETS) => {
    const p = THEME_PRESETS[key];
    // Un nom resté celui d'un modèle suit le nouveau modèle ; un nom personnalisé est conservé.
    const presetNames = new Set<string>(["Thème", ...Object.values(THEME_PRESETS).map((x) => x.name)]);
    setBody({ ...p, name: presetNames.has(body.name) ? p.name : body.name, brand: body.brand, defaultMode: body.defaultMode, colors: { ...p.colors, darkBackground: body.colors.darkBackground ?? null } });
    setDirty(true);
    setMsg({ kind: "info", text: `Modèle « ${p.name} » appliqué : couleurs, formes et disposition. Votre nom et votre logo sont conservés.` });
  };

  const onLogo = async (file: File) => {
    try {
      update({ brand: { ...body.brand, logoDataUrl: await brandLogoFromFile(file) } });
    } catch (e) {
      setMsg({ kind: "error", text: describeError(e) });
    }
  };

  const logoToReceipt = async () => {
    if (!body.brand.logoDataUrl) return;
    try {
      const blob = await (await fetch(body.brand.logoDataUrl)).blob();
      const mono = await imageFileToMonoLogo(new File([blob], "logo.png", { type: "image/png" }), 336, 160, 160);
      const st = await get<{ active: { body: Record<string, unknown> } | null; draft: { body: Record<string, unknown> } | null; defaultBody: Record<string, unknown> }>("/receipt-templates/editor");
      const base = st.draft?.body ?? st.active?.body ?? st.defaultBody;
      const d = await post<{ version: number }>("/receipt-templates", { ...base, logo: mono });
      setMsg({ kind: "ok", text: `Brouillon de ticket v${d.version} créé avec ce logo. Le ticket en service n'a pas changé : vérifiez-le puis activez-le dans l'onglet Tickets.` });
    } catch (e) {
      setMsg({ kind: "error", text: describeError(e) });
    }
  };

  const save = async (): Promise<Detail | null> => {
    setBusy(true);
    try {
      const d = await post<Detail>("/themes", body);
      setSavedId(d.id);
      setDirty(false);
      await loadVersions();
      setMsg({ kind: "ok", text: `Brouillon v${d.version} enregistré. L'apparence en service n'a pas changé.` });
      return d;
    } catch (e) {
      setMsg({ kind: "error", text: describeError(e) });
      return null;
    } finally {
      setBusy(false);
    }
  };

  const activate = async (id?: string) => {
    let target = id ?? savedId;
    if (!id && (dirty || !savedId)) target = (await save())?.id ?? null;
    if (!target) return;
    setBusy(true);
    try {
      const d = await post<Detail>(`/themes/${target}/activate`);
      await loadVersions();
      if (id) {
        setBody(d.body);
        setSavedId(d.id);
        setDirty(false);
      }
      await refreshTheme();
      window.dispatchEvent(new Event("thunder:theme-changed"));
      setMsg({ kind: "ok", text: `Apparence v${d.version} active sur ce poste. Les caisses en cours de vente l'appliquent à la fin de la vente.` });
    } catch (e) {
      setMsg({ kind: "error", text: describeError(e) });
    } finally {
      setBusy(false);
    }
  };

  const open = async (id: string) => {
    try {
      const d = await get<Detail>(`/themes/${id}`);
      setBody(d.body);
      setSavedId(d.id);
      setDirty(false);
      setMsg({ kind: "info", text: `Version ${d.version} chargée dans l'éditeur. Enregistrer crée une nouvelle version.` });
    } catch (e) {
      setMsg({ kind: "error", text: describeError(e) });
    }
  };

  const resetDefault = async () => {
    try {
      await post("/themes/reset-default");
      await loadVersions();
      await refreshTheme();
      setMsg({ kind: "ok", text: "Apparence par défaut rétablie. L'historique est conservé." });
    } catch (e) {
      setMsg({ kind: "error", text: describeError(e) });
    }
  };

  const active = versions.find((v) => v.isActive);
  const editing = versions.find((v) => v.id === savedId);
  const blocked = evaluation.errors.length > 0;
  const failedChecks = evaluation.checks.filter((c) => !c.ok).length;

  return (
    <div className="stack">
      <div className="card row" style={{ position: "sticky", top: 0, zIndex: 3, padding: "12px 16px" }}>
        <div className="grow">
          <h2 style={{ margin: 0 }}>Apparence de l'entreprise</h2>
          <div className="muted small">Couleurs, logo et disposition de la caisse. Les droits et les modules ne dépendent pas du thème.</div>
        </div>
        <span className={`badge ${dirty ? "warn" : editing?.isActive ? "ok" : "plain"}`}>
          {dirty ? "Modifications non enregistrées" : editing ? `v${editing.version} · ${editing.isActive ? "active" : "brouillon"}` : "Apparence par défaut"}
        </span>
        <span className={`badge ${blocked ? "danger" : failedChecks ? "warn" : "ok"}`}>
          {blocked ? `${evaluation.errors.length} problème(s) de lisibilité` : `Contrastes conformes (${evaluation.checks.length}/${evaluation.checks.length})`}
        </span>
        <button disabled={busy || blocked} onClick={() => void save()}>Enregistrer le brouillon</button>
        <button className="primary" disabled={busy || blocked || (!dirty && !!editing?.isActive)} onClick={() => void activate()}>
          {dirty || !savedId ? "Enregistrer et activer" : "Activer cette version"}
        </button>
      </div>
      {msg && <div className={`alert ${msg.kind}`}>{msg.text}</div>}

      <div style={{ display: "grid", gridTemplateColumns: "minmax(360px, 440px) minmax(0, 1fr)", gap: "var(--gap)", alignItems: "start" }}>
        <div className="stack">
          <Section title="Modèle de départ" hint="Point de départ adapté au métier ; tout reste modifiable.">
            <div className="preset-grid">
              {(Object.keys(THEME_PRESETS) as (keyof typeof THEME_PRESETS)[]).map((k) => {
                const p = THEME_PRESETS[k];
                return (
                  <button key={k} className={`preset${body.preset === k ? " active" : ""}`} onClick={() => applyPreset(k)}>
                    <span className="chips">
                      <span style={{ background: p.colors.primary }} />
                      <span style={{ background: p.colors.accent }} />
                      <span style={{ background: p.colors.neutral === "warm" ? "#e9e2d8" : p.colors.neutral === "neutral" ? "#e4e4e7" : "#e2e8f0" }} />
                    </span>
                    <strong>{p.name}</strong>
                  </button>
                );
              })}
            </div>
          </Section>

          <Section title="Identité">
            <div className="field">
              <label>Nom du thème (historique des versions)</label>
              <input value={body.name} maxLength={60} onChange={(e) => update({ name: e.target.value })} />
            </div>
            <div className="field">
              <label>Nom affiché</label>
              <input value={body.brand.displayName} maxLength={40} onChange={(e) => update({ brand: { ...body.brand, displayName: e.target.value } })} />
            </div>
            <div className="field">
              <label>Logo (PNG, JPEG ou WebP, conservé sur ce poste)</label>
              <div className="row">
                <div style={{ width: 132, height: 56, border: "1px dashed var(--border)", borderRadius: 8, display: "grid", placeItems: "center", background: "var(--surface-2)" }}>
                  {body.brand.logoDataUrl ? <img src={body.brand.logoDataUrl} alt="" style={{ maxWidth: 120, maxHeight: 48 }} /> : <span className="muted small">Aucun logo</span>}
                </div>
                <label className="row" style={{ margin: 0 }}>
                  <span className="badge plain" style={{ cursor: "pointer" }}>Choisir une image…</span>
                  <input type="file" accept="image/png,image/jpeg,image/webp" style={{ display: "none" }} onChange={(e) => e.target.files?.[0] && void onLogo(e.target.files[0])} />
                </label>
                {body.brand.logoDataUrl && <button className="ghost" onClick={() => update({ brand: { ...body.brand, logoDataUrl: null } })}>Retirer</button>}
              </div>
              {body.brand.logoDataUrl && ctx.can("settings.receipt") && (
                <button className="ghost small" style={{ marginTop: 6, paddingInline: 0 }} onClick={() => void logoToReceipt()}>
                  <Icon name="printer" size={16} /> Proposer ce logo pour le ticket (brouillon, à valider)
                </button>
              )}
            </div>
          </Section>

          <Section title="Couleurs" hint="Les teintes de texte sont ajustées automatiquement si nécessaire pour rester lisibles.">
            <ColorField label="Couleur principale (boutons, sélection)" value={body.colors.primary} onChange={(v) => update({ colors: { ...body.colors, primary: v } })} />
            <ColorField label="Couleur d'accent (prix, montants)" value={body.colors.accent} onChange={(v) => update({ colors: { ...body.colors, accent: v } })} />
            <div className="field">
              <label>Tons neutres (fonds et bordures)</label>
              <Segmented
                value={body.colors.neutral}
                options={[
                  ["cool", "Froids"],
                  ["neutral", "Neutres"],
                  ["warm", "Chauds"]
                ]}
                onChange={(v) => update({ colors: { ...body.colors, neutral: v } })}
              />
            </div>
          </Section>

          <Section title="Mode sombre" hint="Couleur de fond utilisée quand l'affichage est en sombre. Panneaux et bordures en sont dérivés.">
            <Segmented
              value={body.colors.darkBackground ? "custom" : "auto"}
              options={[
                ["auto", "Selon les tons neutres"],
                ["custom", "Fond personnalisé"]
              ]}
              onChange={(v) =>
                update({ colors: { ...body.colors, darkBackground: v === "custom" ? (body.colors.darkBackground ?? DARK_BACKGROUND_SWATCHES[0]!.color) : null } })
              }
            />
            {body.colors.darkBackground && (
              <>
                <div className="dark-swatches" role="radiogroup" aria-label="Fonds sombres proposés">
                  {[...DARK_BACKGROUND_SWATCHES, { color: brandTint(body.colors.primary), label: "Teinte de marque" }].map((sw) => (
                    <button
                      key={sw.label}
                      role="radio"
                      aria-checked={sw.color === body.colors.darkBackground}
                      className={`dark-swatch${sw.color === body.colors.darkBackground ? " active" : ""}`}
                      title={sw.color}
                      onClick={() => update({ colors: { ...body.colors, darkBackground: sw.color } })}
                    >
                      <span className="chip" style={{ background: sw.color }} />
                      <span>{sw.label}</span>
                    </button>
                  ))}
                </div>
                <ColorField
                  label="Couleur de fond (sombre)"
                  value={body.colors.darkBackground}
                  swatches={[]}
                  onChange={(v) => update({ colors: { ...body.colors, darkBackground: v } })}
                />
                <DarkSample tokens={evaluation.dark} />
              </>
            )}
          </Section>

          <Section title="Formes et tailles">
            <div className="field">
              <label>Boutons</label>
              <Segmented value={body.shape.buttons} options={[["square", "Carrés"], ["rounded", "Arrondis"], ["pill", "Pilules"]]} onChange={(v) => update({ shape: { buttons: v } })} />
            </div>
            <div className="field">
              <label>Densité par défaut</label>
              <Segmented value={body.layout.density} options={[["comfortable", "Confortable"], ["compact", "Compacte"]]} onChange={(v) => update({ layout: { ...body.layout, density: v } })} />
            </div>
            <div className="field">
              <label>Touches tactiles</label>
              <Segmented value={body.layout.touchSize} options={[["standard", "Standard"], ["large", "Grandes (gants, écran éloigné)"]]} onChange={(v) => update({ layout: { ...body.layout, touchSize: v } })} />
            </div>
          </Section>

          <Section title="Disposition de la caisse" hint="Le total et le paiement restent toujours visibles. Appliqué entre deux ventes.">
            <div className="field">
              <label>Panier</label>
              <Segmented value={body.layout.cartSide} options={[["right", "À droite"], ["left", "À gauche"]]} onChange={(v) => update({ layout: { ...body.layout, cartSide: v } })} />
            </div>
            <div className="field">
              <label>Tuiles produits</label>
              <Segmented value={body.layout.tileSize} options={[["small", "Petites"], ["medium", "Moyennes"], ["large", "Grandes"]]} onChange={(v) => update({ layout: { ...body.layout, tileSize: v } })} />
            </div>
            <label className="row">
              <input type="checkbox" checked={body.layout.showStockOnTiles} onChange={(e) => update({ layout: { ...body.layout, showStockOnTiles: e.target.checked } })} />
              Afficher le stock sur les tuiles
            </label>
          </Section>

          <Section title="Mode d'affichage par défaut" hint="Chaque utilisateur peut choisir clair ou sombre pour lui-même.">
            <Segmented value={body.defaultMode} options={[["light", "Clair"], ["dark", "Sombre"], ["system", "Selon Windows"]]} onChange={(v) => update({ defaultMode: v })} />
          </Section>
        </div>

        <div className="stack">
          <div className="card stack">
            <div className="row">
              <h3 className="grow" style={{ margin: 0 }}>Aperçu</h3>
              <Segmented value={previewMode} options={[["both", "Clair + sombre"], ["light", "Clair"], ["dark", "Sombre"]]} onChange={setPreviewMode} />
              <div className="segmented">
                {(Object.keys(DEVICES) as Device[]).map((d) => (
                  <button key={d} className={device === d ? "active" : ""} onClick={() => setDevice(d)} title={DEVICES[d].label}>
                    <Icon name={DEVICES[d].icon} size={16} /> {DEVICES[d].label}
                  </button>
                ))}
              </div>
            </div>
            <div className="preview-stage">
              <div style={{ display: "grid", gridTemplateColumns: previewMode === "both" && device === "phone" ? "1fr 1fr" : "1fr", gap: 12 }}>
                {(previewMode === "both" ? (["light", "dark"] as const) : [previewMode]).map((m) => (
                  <ScaledPreview key={m} body={body} mode={m} device={device} currency={ctx.currency} />
                ))}
              </div>
            </div>
          </div>

          <div className="card">
            <div className="row" style={{ marginBottom: 6 }}>
              <h3 className="grow" style={{ margin: 0 }}>Lisibilité (WCAG AA)</h3>
              <span className="muted small">texte ≥ 4,5:1 · éléments ≥ 3:1</span>
            </div>
            {evaluation.errors.map((e) => (
              <div key={e} className="alert error" style={{ marginBottom: 6 }}>{e}</div>
            ))}
            {evaluation.warnings.map((w) => (
              <div key={w} className="alert warn" style={{ marginBottom: 6 }}>{w}</div>
            ))}
            <ChecksTable checks={evaluation.checks} />
          </div>

          <div className="card">
            <div className="row">
              <h3 className="grow" style={{ margin: 0 }}>Historique des versions</h3>
              <button className="ghost" disabled={!active} onClick={() => void resetDefault()}>Revenir à l'apparence par défaut</button>
            </div>
            {versions.length === 0 && <p className="muted">Aucune version enregistrée : l'apparence par défaut du métier est utilisée.</p>}
            <table>
              <tbody>
                {versions.map((v) => (
                  <tr key={v.id}>
                    <td>v{v.version}</td>
                    <td>{v.name}</td>
                    <td>{v.authorName ?? "—"}</td>
                    <td className="muted">{dateTime(v.createdAt)}</td>
                    <td>{v.isActive ? <span className="badge ok">active</span> : <span className="badge plain">archivée</span>}</td>
                    <td className="num">
                      <button className="ghost" onClick={() => void open(v.id)}>Ouvrir</button>
                      {!v.isActive && <button onClick={() => void activate(v.id)}>{(active?.version ?? 0) > v.version ? "Restaurer" : "Activer"}</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Fond sombre teinté de la couleur principale (≈ 90 % de noir). */
function brandTint(primary: string): string {
  return /^#[0-9a-fA-F]{6}$/.test(primary) ? mix(primary, "#000000", 0.88) : "#0b1120";
}

/** Échantillon des couleurs dérivées du fond sombre : fond, panneau, zone secondaire, bordure, textes. */
function DarkSample({ tokens }: { tokens: { bg: string; surface: string; surface2: string; border: string; text: string; muted: string; primary: string; primaryText: string; accentInk: string } }) {
  return (
    <div style={{ background: tokens.bg, padding: 12, borderRadius: 10, border: `1px solid ${tokens.border}` }}>
      <div style={{ background: tokens.surface, border: `1px solid ${tokens.border}`, borderRadius: 8, padding: 10, color: tokens.text }}>
        <div style={{ fontWeight: 650 }}>Panneau</div>
        <div style={{ color: tokens.muted, fontSize: "0.86em" }}>Texte secondaire</div>
        <div style={{ display: "flex", gap: 8, marginTop: 8, alignItems: "center" }}>
          <span style={{ background: tokens.surface2, borderRadius: 6, padding: "4px 8px", fontSize: "0.86em" }}>Zone secondaire</span>
          <span style={{ color: tokens.accentInk, fontWeight: 700 }}>20,00 MAD</span>
          <span style={{ marginInlineStart: "auto", background: tokens.primary, color: tokens.primaryText, borderRadius: 6, padding: "4px 10px", fontWeight: 600, fontSize: "0.86em" }}>Encaisser</span>
        </div>
      </div>
    </div>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <div className="card stack">
      <div>
        <h3 style={{ margin: 0 }}>{title}</h3>
        {hint && <div className="muted small">{hint}</div>}
      </div>
      {children}
    </div>
  );
}

function Segmented<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="segmented" role="radiogroup">
      {options.map(([v, l]) => (
        <button key={v} role="radio" aria-checked={value === v} className={value === v ? "active" : ""} onClick={() => onChange(v)}>
          {l}
        </button>
      ))}
    </div>
  );
}

function ColorField({ label, value, onChange, swatches = SWATCHES }: { label: string; value: string; onChange: (v: string) => void; swatches?: string[] }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <div className="field">
      <label>{label}</label>
      <div className="row" style={{ flexWrap: "nowrap" }}>
        <input type="color" value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} />
        <input
          value={text}
          maxLength={7}
          style={{ maxWidth: 120, fontFamily: "ui-monospace, Consolas, monospace" }}
          onChange={(e) => {
            setText(e.target.value);
            if (/^#[0-9a-fA-F]{6}$/.test(e.target.value)) onChange(e.target.value.toLowerCase());
          }}
        />
      </div>
      <div className="row" style={{ gap: 6, marginTop: swatches.length ? 6 : 0 }}>
        {swatches.map((c) => (
          <button key={c} className={`swatch${c === value ? " active" : ""}`} style={{ background: c }} title={c} aria-label={c} onClick={() => onChange(c)} />
        ))}
      </div>
    </div>
  );
}

function ChecksTable({ checks }: { checks: ThemeCheck[] }) {
  const rows = new Map<string, { label: string; light?: ThemeCheck; dark?: ThemeCheck }>();
  for (const c of checks) {
    const r = rows.get(c.id) ?? { label: c.label };
    r[c.mode] = c;
    rows.set(c.id, r);
  }
  const cell = (c?: ThemeCheck) =>
    c ? (
      <span className={`badge ${c.ok ? "ok" : "danger"}`} title={`minimum ${c.min}:1`}>
        {formatRatio(c.ratio)}
      </span>
    ) : null;
  return (
    <div>
      <div className="check-row muted small" style={{ fontWeight: 600 }}>
        <span>Élément</span>
        <span>Clair</span>
        <span>Sombre</span>
      </div>
      {[...rows.entries()].map(([id, r]) => (
        <div key={id} className="check-row">
          <span>{r.label}</span>
          {cell(r.light)}
          {cell(r.dark)}
        </div>
      ))}
    </div>
  );
}

/** Aperçu à l'échelle : l'interface réelle (mêmes classes) avec les variables du thème évalué. */
function ScaledPreview({ body, mode, device, currency }: { body: ThemeBody; mode: "light" | "dark"; device: Device; currency: string }) {
  const outer = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.4);
  const d = DEVICES[device];
  useLayoutEffect(() => {
    const el = outer.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setScale(Math.min(1, el.clientWidth / d.w)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [d.w]);
  const style = { ...themeStyle(body, mode), width: d.w, height: d.h, transform: `scale(${scale})`, transformOrigin: "top left", fontSize: "var(--font)" } as React.CSSProperties;
  return (
    <div ref={outer} style={{ height: d.h * scale, position: "relative" }}>
      <div className="preview-frame" data-mode={mode} style={{ ...style, position: "absolute", insetInlineStart: 0, top: 0 }} aria-label={`Aperçu ${mode === "dark" ? "sombre" : "clair"}`}>
        {device === "phone" ? <MockPortal body={body} currency={currency} /> : <MockPos body={body} currency={currency} compactNav={device === "tablet"} />}
      </div>
    </div>
  );
}

function BrandMark({ body }: { body: ThemeBody }) {
  const name = body.brand.displayName || "Mon commerce";
  return (
    <div className="brand">
      {body.brand.logoDataUrl ? <img src={body.brand.logoDataUrl} alt="" /> : <span className="mark">{name.slice(0, 1).toUpperCase()}</span>}
      <span className="name">{name}</span>
    </div>
  );
}

function MockPos({ body, currency, compactNav }: { body: ThemeBody; currency: string; compactNav: boolean }) {
  const tiles = [
    ["Café Tiger", "20,00", "12 pc"],
    ["Eau minérale 1,5 L", "6,00", "36 pc"],
    ["Lait 1 L", "7,50", "0 pc"],
    ["Pain", "1,20", "50 pc"],
    ["Huile 1 L", "18,00", "15 pc"],
    ["Sucre 1 kg", "8,50", "30 pc"],
    ["Sunsilk 180 ml", "14,00", "8 pc"],
    ["Thé vert 200 g", "12,00", "20 pc"]
  ];
  const nav: [string, "cart" | "cash" | "receipt" | "chart" | "box" | "settings"][] = [
    ["Vendre", "cart"],
    ["Caisse", "cash"],
    ["Tickets", "receipt"],
    ["Rapports", "chart"],
    ["Catalogue", "box"],
    ["Paramètres", "settings"]
  ];
  return (
    <div className="shell" style={{ background: "var(--bg)", color: "var(--text)" }}>
      <header className="topbar">
        <BrandMark body={body} />
        <nav>
          {nav.slice(0, compactNav ? 4 : 6).map(([l, i], idx) => (
            <button key={l} className={idx === 0 ? "active" : ""} tabIndex={-1}>
              <Icon name={i} />
              {l}
            </button>
          ))}
        </nav>
        <span className="grow" />
        <span className="user-chip">
          <span className="avatar">SA</span>
          <span>Sara</span>
        </span>
      </header>
      <div className={`pos${body.layout.cartSide === "left" ? " cart-left" : ""}`} style={{ minHeight: 0 }}>
        <section className="pos-left">
          <input className="search" placeholder="Rechercher ou scanner (nom, référence, code-barres)" readOnly tabIndex={-1} />
          <div className="muted small">Favoris</div>
          <div className="tiles">
            {tiles.map(([n, p, s]) => (
              <button key={n} className="tile" tabIndex={-1}>
                <span className="name">{n}</span>
                <span className="foot">
                  <span className="price">{p} {currency}</span>
                  {body.layout.showStockOnTiles && <span className={`stock${s === "0 pc" ? " badge warn" : ""}`}>{s}</span>}
                </span>
              </button>
            ))}
          </div>
        </section>
        <section className="pos-right">
          <div className="row">
            <h2 className="grow" style={{ margin: 0 }}>Panier</h2>
            <button tabIndex={-1}>Paniers en attente (1)</button>
          </div>
          <div className="cart">
            {[
              ["Café Tiger", "2 × 20,00", "40,00", false],
              ["Sunsilk 180 ml", "1 × 14,00 · remise 10 %", "12,60", true],
              ["Pain", "3 × 1,20", "3,60", false]
            ].map(([l, d, a, sel]) => (
              <div key={String(l)} className={`cart-line${sel ? " selected" : ""}`}>
                <div>
                  <div className="label">{l}</div>
                  <div className="detail">{d}</div>
                </div>
                <div className="amount">{a} {currency}</div>
              </div>
            ))}
          </div>
          <div className="totals">
            <div className="line grand">
              <span>Total</span>
              <span>56,20 {currency}</span>
            </div>
            <div className="line muted">
              <span>dont taxes</span>
              <span>8,95 {currency}</span>
            </div>
            <div className="actions">
              <button tabIndex={-1}>Attente (F9)</button>
              <button tabIndex={-1}>Rechercher (F2)</button>
              <button className="primary big pay" tabIndex={-1}>Encaisser (F12)</button>
            </div>
          </div>
        </section>
      </div>
      <footer className="statusbar">
        <span>Boutique · Caisse 1</span>
        <span className="badge ok">Session ouverte</span>
        <span className="badge warn">2 en attente de synchronisation</span>
        <span className="badge danger">1 échec d'impression</span>
      </footer>
    </div>
  );
}

function MockPortal({ body, currency }: { body: ThemeBody; currency: string }) {
  return (
    <div style={{ background: "var(--bg)", color: "var(--text)", height: "100%", display: "flex", flexDirection: "column" }}>
      <header className="topbar">
        <BrandMark body={body} />
        <span className="grow" />
        <span className="avatar">AM</span>
      </header>
      <div className="screen stack" style={{ height: "auto" }}>
        <div className="alert info small">Données au 17/11 à 18:40 · Caisse 1 synchronisée</div>
        <div className="segmented">
          <button className="active" tabIndex={-1}>Aujourd'hui</button>
          <button tabIndex={-1}>7 jours</button>
          <button tabIndex={-1}>30 jours</button>
        </div>
        <div className="kpis" style={{ gridTemplateColumns: "1fr 1fr" }}>
          <div className="kpi">
            <div className="v">3 482,50</div>
            <div className="l">CA net {currency}</div>
          </div>
          <div className="kpi">
            <div className="v">127</div>
            <div className="l">Ventes</div>
          </div>
        </div>
        <div className="card stack" style={{ padding: 14 }}>
          <h3 style={{ margin: 0 }}>À faire aujourd'hui</h3>
          <div className="row"><span className="badge warn">Stock</span><span className="grow">4 articles sous le seuil</span></div>
          <div className="row"><span className="badge danger">Caisse</span><span className="grow">Écart de clôture −20,00 {currency}</span></div>
          <div className="row"><span className="badge ok">Sauvegarde</span><span className="grow">Dernière copie il y a 12 min</span></div>
        </div>
        <button className="primary big" tabIndex={-1}>Voir le rapport du jour</button>
      </div>
    </div>
  );
}

/** Redimensionne le logo (360 × 120 au plus) et l'enregistre en PNG, ou WebP s'il dépasse 200 Ko. */
async function brandLogoFromFile(file: File): Promise<string> {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) throw new Error("Format accepté : PNG, JPEG ou WebP (le SVG n'est pas accepté).");
  if (file.size > 5 * 1024 * 1024) throw new Error("Image trop lourde (5 Mo maximum avant réduction).");
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error("Image illisible."));
      i.src = url;
    });
    const scale = Math.min(1, 360 / img.naturalWidth, 120 / img.naturalHeight);
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(img.naturalWidth * scale));
    c.height = Math.max(1, Math.round(img.naturalHeight * scale));
    c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
    let data = c.toDataURL("image/png");
    if (data.length * 0.75 > 200 * 1024) data = c.toDataURL("image/webp", 0.9);
    if (data.length * 0.75 > 200 * 1024) throw new Error("Logo trop détaillé : réduire l'image.");
    return data;
  } finally {
    URL.revokeObjectURL(url);
  }
}
