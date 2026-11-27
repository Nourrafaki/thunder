import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { DARK_BACKGROUND_SWATCHES, evaluateTheme, formatRatio, mix, THEME_PRESETS, type ThemeBody, type ThemeCheck } from "@thunder/ui";
import { describeError, get, post } from "../api.ts";
import { dateTime } from "../format.ts";
import { Icon, type IconName } from "../icons.tsx";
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

type PresetKey = keyof typeof THEME_PRESETS;

/** Couleurs principales proposées : lisibles en clair et en sombre, sans violet. */
const COLORS: { color: string; label: string }[] = [
  { color: "#0e1116", label: "Orage" },
  { color: "#1d4ed8", label: "Bleu" },
  { color: "#0369a1", label: "Océan" },
  { color: "#0f766e", label: "Pétrole" },
  { color: "#15803d", label: "Vert" },
  { color: "#946200", label: "Or" },
  { color: "#b4441c", label: "Terracotta" },
  { color: "#b91c1c", label: "Rouge" },
  { color: "#be185d", label: "Framboise" },
  { color: "#334155", label: "Ardoise" }
];

const PRESET_INFO: Record<PresetKey, { hint: string; icon: IconName }> = {
  thunder: { hint: "Barre sombre, sobre", icon: "monitor" },
  retail: { hint: "Compact, beaucoup d'articles", icon: "cart" },
  restaurant: { hint: "Grandes touches, barre colorée", icon: "receipt" },
  salon: { hint: "Doux et arrondi", icon: "star" }
};

/**
 * Paramètres > Apparence, en quatre étapes simples (logo, style, couleur, affichage), un aperçu fidèle de la caisse
 * actuelle et un seul bouton « Appliquer ». Les réglages fins, la lisibilité détaillée et l'historique sont repliés.
 * Le moteur de thème reste l'autorité : une combinaison illisible ne peut pas être appliquée.
 */
export function ThemeEditor({ ctx }: { ctx: AppContextValue }) {
  const { refreshTheme } = useTheme();
  const [body, setBody] = useState<ThemeBody | null>(null);
  const [initial, setInitial] = useState<ThemeBody | null>(null);
  const [versions, setVersions] = useState<Version[]>([]);
  const [msg, setMsg] = useState<{ kind: "ok" | "error" | "warn" | "info"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [previewMode, setPreviewMode] = useState<"light" | "dark">("light");
  // Choisir une couleur teinte toute la page (demande du gérant), sauf si « Fond blanc » a été choisi exprès.
  const wantsWhite = useRef(false);

  const loadVersions = () => get<Version[]>("/themes").then(setVersions).catch(() => undefined);
  const loadActive = () =>
    get<{ active: Detail | null; draft: Detail | null; defaultBody: ThemeBody }>("/themes/editor")
      .then((st) => {
        const start = st.active?.body ?? st.defaultBody;
        setBody(start);
        setInitial(start);
      })
      .catch((e) => setMsg({ kind: "error", text: describeError(e) }));
  useEffect(() => {
    void loadActive();
    void loadVersions();
  }, []);

  const evaluation = useMemo(() => (body ? evaluateTheme(body) : null), [body]);
  if (!body || !evaluation || !initial) return <div className="card">{msg ? <div className="alert error">{msg.text}</div> : "Chargement…"}</div>;

  const dirty = JSON.stringify(body) !== JSON.stringify(initial);
  const blocked = evaluation.errors.length > 0;

  const update = (patch: Partial<ThemeBody>) => {
    setBody({ ...body, ...patch, preset: patch.preset ?? (patch.colors || patch.layout || patch.shape ? "custom" : body.preset) });
    setMsg(null);
  };
  const setColors = (c: Partial<ThemeBody["colors"]>) => update({ colors: { ...body.colors, ...c } });
  const setLayout = (l: Partial<ThemeBody["layout"]>) => update({ layout: { ...body.layout, ...l } });

  const applyPreset = (key: PresetKey) => {
    const p = THEME_PRESETS[key];
    const presetNames = new Set<string>(["Thème", ...Object.values(THEME_PRESETS).map((x) => x.name)]);
    setBody({ ...p, name: presetNames.has(body.name) ? p.name : body.name, brand: body.brand, defaultMode: body.defaultMode, colors: { ...p.colors, darkBackground: body.colors.darkBackground ?? null }, layout: { ...p.layout, saleMode: body.layout.saleMode ?? "tiles" } });
    setMsg(null);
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
      setMsg({ kind: "ok", text: `Brouillon de ticket v${d.version} créé avec ce logo : vérifiez-le puis activez-le dans l'onglet Tickets.` });
    } catch (e) {
      setMsg({ kind: "error", text: describeError(e) });
    }
  };

  /** Un seul geste : enregistrer la version et l'activer. */
  const apply = async () => {
    if (blocked || busy) return;
    setBusy(true);
    try {
      const d = await post<Detail>("/themes", body);
      await post<Detail>(`/themes/${d.id}/activate`);
      setInitial(body);
      await loadVersions();
      await refreshTheme();
      window.dispatchEvent(new Event("thunder:theme-changed"));
      setMsg({ kind: "ok", text: "Apparence appliquée. Une caisse en pleine vente la prendra à la fin de la vente." });
    } catch (e) {
      setMsg({ kind: "error", text: describeError(e) });
    } finally {
      setBusy(false);
    }
  };

  const restore = async (id: string) => {
    setBusy(true);
    try {
      const d = await post<Detail>(`/themes/${id}/activate`);
      setBody(d.body);
      setInitial(d.body);
      await loadVersions();
      await refreshTheme();
      window.dispatchEvent(new Event("thunder:theme-changed"));
      setMsg({ kind: "ok", text: `Version ${d.version} remise en service.` });
    } catch (e) {
      setMsg({ kind: "error", text: describeError(e) });
    } finally {
      setBusy(false);
    }
  };

  const resetDefault = async () => {
    try {
      await post("/themes/reset-default");
      await loadVersions();
      await refreshTheme();
      await loadActive();
      setMsg({ kind: "ok", text: "Apparence d'origine rétablie. L'historique est conservé." });
    } catch (e) {
      setMsg({ kind: "error", text: describeError(e) });
    }
  };

  const pickColor = (primary: string) => setColors(wantsWhite.current ? { primary } : { primary, neutral: "brand" });
  const tinted = body.colors.neutral === "brand";

  const isCustomColor = !COLORS.some((c) => c.color.toLowerCase() === body.colors.primary.toLowerCase());

  return (
    <div className="appearance">
      <div className="appearance-steps">
        {msg && <div className={`alert ${msg.kind}`}>{msg.text}</div>}

        <Step n={1} title="Logo et nom de la boutique">
          <div className="logo-row">
            <label className="logo-drop">
              {body.brand.logoDataUrl ? <img src={body.brand.logoDataUrl} alt="Logo" /> : (
                <span className="logo-empty">
                  <Icon name="palette" size={22} />
                  Ajouter un logo
                </span>
              )}
              <input type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => e.target.files?.[0] && void onLogo(e.target.files[0])} />
            </label>
            <div className="stack grow" style={{ gap: 8 }}>
              <div className="field">
                <label>Nom affiché</label>
                <input value={body.brand.displayName} maxLength={40} placeholder="Nom de la boutique" onChange={(e) => update({ brand: { ...body.brand, displayName: e.target.value } })} />
              </div>
              <div className="row" style={{ gap: 6 }}>
                <label className="btn-like">
                  {body.brand.logoDataUrl ? "Changer le logo" : "Choisir une image"}
                  <input type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => e.target.files?.[0] && void onLogo(e.target.files[0])} />
                </label>
                {body.brand.logoDataUrl && <button className="ghost" onClick={() => update({ brand: { ...body.brand, logoDataUrl: null } })}>Retirer</button>}
              </div>
            </div>
          </div>
          <p className="muted small" style={{ margin: 0 }}>PNG, JPEG ou WebP. Il s'affiche en haut de la barre de gauche.</p>
          {body.brand.logoDataUrl && ctx.can("settings.receipt") && (
            <button className="linklike-plain" onClick={() => void logoToReceipt()}>
              <Icon name="printer" size={16} /> Utiliser aussi ce logo sur le ticket
            </button>
          )}
        </Step>

        <Step n={2} title="Style">
          <div className="style-grid">
            {(Object.keys(THEME_PRESETS) as PresetKey[]).map((k) => {
              const p = THEME_PRESETS[k];
              return (
                <button key={k} className={`style-card${body.preset === k ? " active" : ""}`} onClick={() => applyPreset(k)} aria-pressed={body.preset === k}>
                  <MiniPos body={p} />
                  <span className="style-name">{p.name}</span>
                  <span className="style-hint">{PRESET_INFO[k].hint}</span>
                  {body.preset === k && <span className="style-check"><Icon name="check" size={16} strokeWidth={2.5} /></span>}
                </button>
              );
            })}
          </div>
          <div className="field">
            <label>Barre de gauche</label>
            <div className="choice-row">
              <Choice label="Claire" on={(body.layout.railStyle ?? "light") === "light"} onClick={() => setLayout({ railStyle: "light" })} />
              <Choice label="Sombre" on={body.layout.railStyle === "dark"} onClick={() => setLayout({ railStyle: "dark" })} />
              <Choice label="Couleur" sub="couleur principale" on={body.layout.railStyle === "brand"} onClick={() => setLayout({ railStyle: "brand" })} />
            </div>
          </div>
          <div className="field">
            <label>Articles</label>
            <div className="choice-row">
              <Choice label="Contour" on={(body.layout.tileStyle ?? "outline") === "outline"} onClick={() => setLayout({ tileStyle: "outline" })} />
              <Choice label="Teintés" sub="couleur de la catégorie" on={body.layout.tileStyle === "tinted"} onClick={() => setLayout({ tileStyle: "tinted" })} />
              <Choice label="Bandeau" sub="bande de couleur" on={body.layout.tileStyle === "banner"} onClick={() => setLayout({ tileStyle: "banner" })} />
            </div>
          </div>
        </Step>

        <Step n={3} title="Couleur principale" hint="Boutons d'action, onglet sélectionné, bouton Paiement.">
          <div className="color-grid">
            {COLORS.map((c) => {
              const on = c.color.toLowerCase() === body.colors.primary.toLowerCase();
              return (
                <button key={c.color} className={`color-pick${on ? " active" : ""}`} onClick={() => pickColor(c.color)} aria-pressed={on}>
                  <span className="color-dot" style={{ background: c.color }}>{on && <Icon name="check" size={16} strokeWidth={2.75} />}</span>
                  <span>{c.label}</span>
                </button>
              );
            })}
            <label className={`color-pick${isCustomColor ? " active" : ""}`}>
              <span className="color-dot custom" style={isCustomColor ? { background: body.colors.primary } : undefined}>
                {isCustomColor ? <Icon name="check" size={16} strokeWidth={2.75} /> : <Icon name="palette" size={16} />}
              </span>
              <span>Autre…</span>
              <input type="color" value={body.colors.primary} onChange={(e) => pickColor(e.target.value)} className="visually-hidden" />
            </label>
          </div>
          <div className="field">
            <label>Fond de la page</label>
            <div className="choice-row">
              <Choice
                label="Teinté de la couleur"
                sub="toute la page en nuance très claire"
                on={tinted}
                onClick={() => {
                  wantsWhite.current = false;
                  setColors({ neutral: "brand" });
                }}
              />
              <Choice
                label="Blanc"
                sub="fond neutre"
                on={!tinted}
                onClick={() => {
                  wantsWhite.current = true;
                  setColors({ neutral: initial.colors.neutral === "brand" ? "neutral" : initial.colors.neutral });
                }}
              />
            </div>
          </div>
          {blocked && <div className="alert error">Cette couleur rend des textes illisibles : choisissez-en une plus foncée.</div>}
        </Step>

        <Step n={4} title="Affichage">
          <div className="field">
            <label>Écran de vente</label>
            <div className="choice-row">
              <Choice icon="tablet" label="Tactile" sub="articles en tuiles à toucher" on={(body.layout.saleMode ?? "tiles") === "tiles"} onClick={() => setLayout({ saleMode: "tiles" })} />
              <Choice icon="cart" label="Supermarché" sub="scanner, touches de fonction, pavé ×" on={body.layout.saleMode === "scan"} onClick={() => setLayout({ saleMode: "scan" })} />
            </div>
          </div>
          <div className="field">
            <label>Mode</label>
            <div className="choice-row">
              <Choice icon="sun" label="Clair" on={body.defaultMode === "light"} onClick={() => update({ defaultMode: "light" })} />
              <Choice icon="moon" label="Sombre" on={body.defaultMode === "dark"} onClick={() => update({ defaultMode: "dark" })} />
              <Choice icon="monitor" label="Selon Windows" on={body.defaultMode === "system"} onClick={() => update({ defaultMode: "system" })} />
            </div>
          </div>
          <div className="field">
            <label>Taille des boutons</label>
            <div className="choice-row">
              <Choice label="Normale" on={body.layout.touchSize === "standard"} onClick={() => setLayout({ touchSize: "standard" })} />
              <Choice label="Grande" sub="écran loin, doigts pressés" on={body.layout.touchSize === "large"} onClick={() => setLayout({ touchSize: "large" })} />
            </div>
          </div>
          <div className="field">
            <label>Taille des articles</label>
            <div className="choice-row">
              <Choice label="Petits" sub="plus d'articles" on={body.layout.tileSize === "small"} onClick={() => setLayout({ tileSize: "small" })} />
              <Choice label="Moyens" on={body.layout.tileSize === "medium"} onClick={() => setLayout({ tileSize: "medium" })} />
              <Choice label="Grands" sub="plus faciles à toucher" on={body.layout.tileSize === "large"} onClick={() => setLayout({ tileSize: "large" })} />
            </div>
          </div>
        </Step>

        <details className="more card">
          <summary>
            <Icon name="settings" size={18} /> Plus d'options
          </summary>
          <div className="stack" style={{ marginTop: 12 }}>
            <ColorField label="Couleur des prix et montants" value={body.colors.accent} onChange={(v) => setColors({ accent: v })} />
            <div className="field">
              <label>Teinte des fonds</label>
              <Segmented value={body.colors.neutral} options={[["brand", "Couleur"], ["cool", "Froide"], ["neutral", "Neutre"], ["warm", "Chaude"]]} onChange={(v) => setColors({ neutral: v })} />
            </div>
            <div className="field">
              <label>Fond du mode sombre</label>
              <Segmented
                value={body.colors.darkBackground ? "custom" : "auto"}
                options={[["auto", "Automatique"], ["custom", "Personnalisé"]]}
                onChange={(v) => setColors({ darkBackground: v === "custom" ? (body.colors.darkBackground ?? DARK_BACKGROUND_SWATCHES[0]!.color) : null })}
              />
              {body.colors.darkBackground && (
                <div className="dark-swatches" role="radiogroup" aria-label="Fonds sombres proposés" style={{ marginTop: 8 }}>
                  {[...DARK_BACKGROUND_SWATCHES, { color: brandTint(body.colors.primary), label: "Teinte de marque" }].map((sw) => (
                    <button key={sw.label} role="radio" aria-checked={sw.color === body.colors.darkBackground} className={`dark-swatch${sw.color === body.colors.darkBackground ? " active" : ""}`} onClick={() => setColors({ darkBackground: sw.color })}>
                      <span className="chip" style={{ background: sw.color }} />
                      <span>{sw.label}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="field">
              <label>Forme des boutons</label>
              <Segmented value={body.shape.buttons} options={[["square", "Carrés"], ["rounded", "Arrondis"], ["pill", "Pilules"]]} onChange={(v) => update({ shape: { buttons: v } })} />
            </div>
            <div className="field">
              <label>Espacement</label>
              <Segmented value={body.layout.density} options={[["comfortable", "Confortable"], ["compact", "Compact"]]} onChange={(v) => setLayout({ density: v })} />
            </div>
            <div className="field">
              <label>Ticket de la commande</label>
              <Segmented value={body.layout.cartSide} options={[["right", "À droite"], ["left", "À gauche"]]} onChange={(v) => setLayout({ cartSide: v })} />
            </div>
            <label className="row">
              <input type="checkbox" checked={body.layout.showStockOnTiles} onChange={(e) => setLayout({ showStockOnTiles: e.target.checked })} />
              Afficher le stock sur les articles
            </label>
            <details>
              <summary className="muted small">Lisibilité détaillée ({evaluation.checks.filter((c) => c.ok).length}/{evaluation.checks.length} contrôles réussis)</summary>
              {evaluation.warnings.map((w) => <div key={w} className="alert warn" style={{ margin: "6px 0" }}>{w}</div>)}
              <ChecksTable checks={evaluation.checks} />
            </details>
          </div>
        </details>

        <details className="more card">
          <summary>
            <Icon name="receipt" size={18} /> Historique ({versions.length})
          </summary>
          <div className="stack" style={{ marginTop: 10, gap: 0 }}>
            {versions.length === 0 && <p className="muted">Aucune modification enregistrée pour l'instant.</p>}
            {versions.map((v) => (
              <div key={v.id} className="history-row">
                <span className="grow">
                  <strong>{v.name}</strong> <span className="muted small">· {dateTime(v.createdAt)}{v.authorName ? ` · ${v.authorName}` : ""}</span>
                </span>
                {v.isActive ? <span className="badge ok">En service</span> : <button disabled={busy} onClick={() => void restore(v.id)}>Remettre</button>}
              </div>
            ))}
            {versions.length > 0 && (
              <button className="ghost" style={{ alignSelf: "flex-start", marginTop: 8 }} onClick={() => void resetDefault()}>
                Revenir à l'apparence d'origine
              </button>
            )}
          </div>
        </details>
      </div>

      <aside className="appearance-preview">
        <div className="card stack">
          <div className="row">
            <h3 className="grow" style={{ margin: 0 }}>Aperçu</h3>
            <Segmented value={previewMode} options={[["light", "Clair"], ["dark", "Sombre"]]} onChange={setPreviewMode} />
          </div>
          <ScaledPreview body={body} mode={previewMode} currency={ctx.currency} />
          <div className={`readability ${blocked ? "bad" : "good"}`}>
            <Icon name={blocked ? "alert" : "check"} size={16} />
            {blocked ? evaluation.errors[0] : "Textes lisibles en clair et en sombre"}
          </div>
        </div>
        <div className="apply-bar">
          <button disabled={!dirty || busy} onClick={() => { setBody(initial); setMsg(null); }}>Annuler les modifications</button>
          <button className="primary big" disabled={!dirty || busy || blocked} onClick={() => void apply()}>
            {busy ? "Application…" : dirty ? "Appliquer" : "À jour"}
          </button>
        </div>
      </aside>
    </div>
  );
}

function Step({ n, title, hint, children }: { n: number; title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="card stack step">
      <div className="step-head">
        <span className="step-n">{n}</span>
        <div>
          <h3 style={{ margin: 0 }}>{title}</h3>
          {hint && <div className="muted small">{hint}</div>}
        </div>
      </div>
      {children}
    </section>
  );
}

function Choice({ label, sub, icon, on, onClick }: { label: string; sub?: string; icon?: IconName; on: boolean; onClick: () => void }) {
  return (
    <button className={`choice${on ? " active" : ""}`} onClick={onClick} aria-pressed={on}>
      {icon && <Icon name={icon} size={20} />}
      <span className="choice-label">{label}</span>
      {sub && <span className="choice-sub">{sub}</span>}
    </button>
  );
}

/** Vignette d'un style : barre de gauche, tuiles, ticket et bouton de paiement, avec la forme des boutons. */
function MiniPos({ body }: { body: ThemeBody }) {
  const { primary } = body.colors;
  const bg = body.colors.neutral === "brand" ? `color-mix(in srgb, ${primary} 10%, #fff)` : body.colors.neutral === "warm" ? "#f3efe9" : body.colors.neutral === "cool" ? "#eef1f5" : "#f1f1f2";
  const rail = body.layout.railStyle ?? "light";
  const railBg = rail === "dark" ? "#0e1116" : rail === "brand" ? primary : "#ffffff";
  const railItem = rail === "light" ? "rgb(0 0 0 / 0.12)" : "rgb(255 255 255 / 0.28)";
  const railActive = rail === "light" ? primary : "#ffffff";
  const tile = body.layout.tileStyle ?? "outline";
  const r = { square: 2, rounded: 4, pill: 7 }[body.shape.buttons];
  const cats = ["#0d9488", "#2563eb", "#d97706", "#db2777", "#0d9488", "#2563eb"];
  const n = body.layout.tileSize === "small" ? 6 : 4;
  return (
    <span className="mini-pos" style={{ background: bg }} aria-hidden>
      <span className="mini-rail" style={{ background: railBg }}>
        <span style={{ background: railActive, borderRadius: r }} />
        <span style={{ background: railItem, borderRadius: r }} />
        <span style={{ background: railItem, borderRadius: r }} />
        <span style={{ background: railItem, borderRadius: r }} />
      </span>
      <span className="mini-tiles" style={{ gridTemplateColumns: n === 6 ? "1fr 1fr 1fr" : "1fr 1fr" }}>
        {cats.slice(0, n).map((c, i) => (
          <span
            key={i}
            style={{
              borderRadius: r,
              background: tile === "tinted" ? `color-mix(in srgb, ${c} 22%, #fff)` : "#fff",
              borderTop: tile === "banner" ? `3px solid ${c}` : undefined
            }}
          />
        ))}
      </span>
      <span className="mini-ticket" style={{ borderRadius: r }}>
        <span />
        <span />
        <span className="mini-pay" style={{ background: primary, borderRadius: r }} />
      </span>
    </span>
  );
}

/** Fond sombre teinté de la couleur principale (≈ 90 % de noir). */
function brandTint(primary: string): string {
  return /^#[0-9a-fA-F]{6}$/.test(primary) ? mix(primary, "#000000", 0.88) : "#0b1120";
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

function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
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

const PREVIEW = { w: 1366, h: 768 };

/** Aperçu à l'échelle : la vraie caisse (mêmes classes que l'écran de vente) avec les couleurs du thème en cours. */
function ScaledPreview({ body, mode, currency }: { body: ThemeBody; mode: "light" | "dark"; currency: string }) {
  const outer = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.4);
  useLayoutEffect(() => {
    const el = outer.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setScale(Math.min(1, el.clientWidth / PREVIEW.w)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const style = { ...themeStyle(body, mode), width: PREVIEW.w, height: PREVIEW.h, transform: `scale(${scale})`, transformOrigin: "top left", fontSize: "var(--font)" } as React.CSSProperties;
  return (
    <div ref={outer} className="preview-holder" style={{ height: PREVIEW.h * scale }}>
      <div className="preview-frame" data-mode={mode} style={{ ...style, position: "absolute", insetInlineStart: 0, top: 0 }} aria-label={`Aperçu ${mode === "dark" ? "sombre" : "clair"}`} inert>
        <MockPos body={body} currency={currency} />
      </div>
    </div>
  );
}

function MockPos({ body, currency }: { body: ThemeBody; currency: string }) {
  const tiles: [string, string, string][] = [
    ["Café Tiger", "20,00", "12 pc"],
    ["Eau minérale 1,5 L", "6,00", "36 pc"],
    ["Lait 1 L", "7,50", "0 pc"],
    ["Pain", "1,20", "50 pc"],
    ["Huile 1 L", "18,00", "15 pc"],
    ["Sucre 1 kg", "8,50", "30 pc"],
    ["Sunsilk 180 ml", "14,00", "8 pc"],
    ["Thé vert 200 g", "12,00", "20 pc"],
    ["Biscuits", "4,00", "40 pc"],
    ["Yaourt", "3,50", "24 pc"],
    ["Riz 1 kg", "11,00", "18 pc"],
    ["Savon", "6,50", "22 pc"]
  ];
  const nav: [string, IconName][] = [
    ["Vendre", "cart"],
    ["Caisse", "cash"],
    ["Tickets", "receipt"],
    ["Rapports", "chart"],
    ["Catalogue", "box"],
    ["Stock", "layers"],
    ["Paramètres", "settings"]
  ];
  const name = body.brand.displayName || "Mon commerce";
  const cats = ["#0d9488", "#2563eb", "#d97706", "#db2777"];
  return (
    <div className={`shell no-status with-rail no-top navstyle-${body.layout.railStyle ?? "light"} tiles-${body.layout.tileStyle ?? "outline"}`} style={{ background: "var(--bg)", color: "var(--text)", height: "100%" }}>
      <nav className="posnav rail">
        <div className="rail-brand">{body.brand.logoDataUrl ? <img src={body.brand.logoDataUrl} alt="" /> : <span className="mark">{name.slice(0, 1).toUpperCase()}</span>}</div>
        {nav.map(([l, i], idx) => (
          <button key={l} className={idx === 0 ? "active" : ""} tabIndex={-1}>
            <Icon name={i} size={22} />
            <span>{l}</span>
          </button>
        ))}
        <span className="rail-spacer" />
        <div className="rail-user">
          <span className="user-chip">
            <span className="avatar">SA</span>
            <span className="user-name">Sara</span>
          </span>
        </div>
      </nav>
      <main style={{ minHeight: 0, overflow: "hidden" }}>
        <div className={`opos${body.layout.cartSide === "left" ? " order-left" : ""}`} style={{ animation: "none" }}>
          <section className="opos-products">
            <div className="opos-search">
              <input className="search" placeholder="Rechercher ou scanner (nom, référence, code-barres)" readOnly tabIndex={-1} />
            </div>
            <div className="opos-cats">
              <button className="active" tabIndex={-1}>Tous</button>
              {["Boissons", "Épicerie", "Frais", "Hygiène"].map((c, i) => (
                <button key={c} tabIndex={-1} style={{ "--cat": cats[i] } as React.CSSProperties}>
                  <span className="dot" />
                  {c}
                </button>
              ))}
            </div>
            <div className="ptiles">
              {tiles.map(([n, p, s], i) => (
                <button key={n} className="ptile" tabIndex={-1} style={{ "--cat": cats[i % cats.length] } as React.CSSProperties}>
                  <span className="ptile-name">{n}</span>
                  <span className="ptile-foot">
                    <span className="ptile-price">{p} {currency}</span>
                    {body.layout.showStockOnTiles && <span className={`ptile-stock${s === "0 pc" ? " out" : ""}`}>{s === "0 pc" ? "Rupture" : s}</span>}
                  </span>
                </button>
              ))}
            </div>
          </section>
          <section className="opos-order">
            <div className="opos-order-head">
              <strong className="grow">Commande en cours</strong>
            </div>
            <div className="olines">
              {[
                ["2", "Café Tiger", "20,00", "40,00", false, null],
                ["1", "Sunsilk 180 ml", "14,00", "12,60", true, "10"],
                ["3", "Pain", "1,20", "3,60", false, null]
              ].map(([q, l, u, a, sel, d]) => (
                <div key={String(l)} className={`oline${sel ? " selected" : ""}`}>
                  <span className="oline-name">
                    <span className="oline-qty">{q}</span>
                    {l}
                  </span>
                  <span className="oline-total">{a} {currency}</span>
                  <span className="oline-detail">
                    {u} {currency} / pc{d && <span className="oline-disc">remise {d} %</span>}
                  </span>
                </div>
              ))}
            </div>
            <div className="ototal">
              <div className="row">
                <span className="grow muted small">6 article(s)</span>
                <span className="muted small">dont taxes 8,95 {currency}</span>
              </div>
              <div className="ototal-grand">
                <span>Total</span>
                <span>56,20 {currency}</span>
              </div>
            </div>
            <div className="opad">
              <div className="numpad">
                {["1", "2", "3", "Qté", "4", "5", "6", "% Remise", "7", "8", "9", "Supprimer"].map((k) => (
                  <button key={k} tabIndex={-1} className={k.length > 1 ? `mode${k === "Qté" ? " active" : ""}${k === "Supprimer" ? " danger-soft" : ""}` : ""}>
                    {k}
                  </button>
                ))}
              </div>
              <div className="opad-actions">
                <button tabIndex={-1}>Attente</button>
                <button className="primary opay" tabIndex={-1}>
                  <span>Paiement</span>
                  <span className="opay-amount">56,20 {currency}</span>
                </button>
              </div>
            </div>
          </section>
        </div>
      </main>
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
