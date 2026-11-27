import { useCallback, useEffect, useMemo, useState } from "react";
import { describeError, get, post, type ImportPreview, type ProductView } from "../api.ts";
import { money, parseMoney, qty as fmtQty } from "../format.ts";
import { Icon } from "../icons.tsx";
import type { AppContextValue } from "../App.tsx";
import { CATEGORY_PALETTE, categoryColor } from "../categoryColors.ts";
import { Promotions } from "./Promotions.tsx";
import { promotionIsLive, type Promotion } from "@thunder/domain";

/*
 * Catalogue, pensé pour l'écran tactile : recherche instantanée, filtres en un toucher, liste lisible,
 * fiche article en panneau latéral (TVA en un toucher, marge calculée, codes-barres en étiquettes),
 * catégories avec leur couleur (celle des tuiles à l'écran de vente), import CSV avec aperçu.
 * Le moteur reste l'autorité (droits, validation, versions).
 */

interface Category {
  id: string;
  name: string;
  color: string | null;
  productCount: number;
}

interface Form {
  id?: string;
  version?: number;
  name: string;
  nameAr: string;
  sku: string;
  price: string;
  cost: string;
  taxBp: number;
  barcodes: string[];
  categoryId: string | null;
  isFavorite: boolean;
  isActive: boolean;
  threshold: string;
  unit: string;
  kind: "product" | "service";
}

type Filter = "all" | "fav" | "low" | "out" | "archived";

/** Taux de TVA au Maroc (points de base). */
const VAT_RATES = [0, 700, 1000, 1400, 2000];
const UNITS: [string, string][] = [["pc", "Pièce"], ["kg", "Kilo"], ["l", "Litre"], ["m", "Mètre"], ["h", "Heure"]];
const CATEGORY_COLORS = CATEGORY_PALETTE;

const emptyForm = (categoryId: string | null): Form => ({
  name: "", nameAr: "", sku: "", price: "", cost: "", taxBp: 2000, barcodes: [], categoryId, isFavorite: false, isActive: true, threshold: "", unit: "pc", kind: "product"
});

const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

function stockState(p: ProductView): "out" | "low" | null {
  if (!p.trackStock || p.stockMilli === null) return null;
  if (p.stockMilli <= 0) return "out";
  if (p.stockThresholdMilli !== null && p.stockMilli <= p.stockThresholdMilli) return "low";
  return null;
}

export function Catalog({ ctx }: { ctx: AppContextValue }) {
  const [products, setProducts] = useState<ProductView[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [cat, setCat] = useState<string | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ rows: unknown[]; result: ImportPreview } | null>(null);
  const [showCats, setShowCats] = useState(false);
  const [limit, setLimit] = useState(150);
  const [view, setView] = useState<"list" | "promos">("list");
  const [promos, setPromos] = useState<Promotion[]>([]);
  const canEdit = ctx.can("catalog.edit");
  const loadPromos = useCallback(() => get<Promotion[]>("/promotions").then(setPromos).catch(() => undefined), []);
  useEffect(() => {
    void loadPromos();
  }, [loadPromos]);
  const cur = ctx.currency;

  const load = useCallback(async () => {
    try {
      const [p, c] = await Promise.all([get<ProductView[]>("/catalog/products?limit=5000&inactive=1"), get<Category[]>("/catalog/categories")]);
      setProducts(p);
      setCategories(c);
    } catch (e) {
      setError(describeError(e));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 3000);
    return () => clearTimeout(id);
  }, [toast]);
  useEffect(() => setLimit(150), [q, filter, cat]);

  const catColor = useMemo(() => new Map(categories.map((c) => [c.id, categoryColor(c)])), [categories]);

  const counts = useMemo(() => {
    const active = products.filter((p) => p.isActive);
    return {
      all: active.length,
      fav: active.filter((p) => p.isFavorite).length,
      low: active.filter((p) => stockState(p) === "low").length,
      out: active.filter((p) => stockState(p) === "out").length,
      archived: products.length - active.length
    };
  }, [products]);

  const shown = useMemo(() => {
    const terms = norm(q.trim()).split(/\s+/).filter(Boolean);
    return products.filter((p) => {
      if (filter === "archived" ? p.isActive : !p.isActive) return false;
      if (filter === "fav" && !p.isFavorite) return false;
      if (filter === "low" && stockState(p) !== "low") return false;
      if (filter === "out" && stockState(p) !== "out") return false;
      if (cat && p.categoryId !== cat) return false;
      if (terms.length) {
        const hay = norm(`${p.name} ${p.nameAr ?? ""} ${p.sku ?? ""} ${p.barcodes.join(" ")}`);
        if (!terms.every((t) => hay.includes(t))) return false;
      }
      return true;
    });
  }, [products, q, filter, cat]);

  const save = async (f: Form) => {
    const priceMinor = parseMoney(f.price);
    if (!f.name.trim()) return setError("Le nom de l'article est obligatoire.");
    if (priceMinor === null) return setError("Prix de vente invalide.");
    const costMinor = f.cost.trim() ? parseMoney(f.cost) : null;
    if (f.cost.trim() && costMinor === null) return setError("Prix d'achat invalide.");
    try {
      await post("/catalog/products", {
        ...(f.id ? { id: f.id, expectedVersion: f.version } : {}),
        name: f.name.trim(),
        ...(f.nameAr.trim() ? { nameAr: f.nameAr.trim() } : {}),
        ...(f.sku.trim() ? { sku: f.sku.trim() } : {}),
        priceMinor,
        costMinor,
        taxRateBp: f.taxBp,
        barcodes: f.barcodes,
        categoryId: f.categoryId,
        isFavorite: f.isFavorite,
        isActive: f.isActive,
        unit: f.unit,
        stockThresholdMilli: f.threshold.trim() ? Math.round(Number(f.threshold.replace(",", ".")) * 1000) : null,
        kind: f.kind,
        trackStock: f.kind === "product"
      });
      setForm(null);
      setError(null);
      setToast(f.id ? "Article enregistré." : "Article créé.");
      await load();
    } catch (e) {
      setError(describeError(e));
    }
  };

  /** Étoile « Favori » en un toucher, depuis la liste. */
  const toggleFav = async (p: ProductView) => {
    if (!canEdit) return;
    try {
      await post("/catalog/products", { id: p.id, expectedVersion: p.version, name: p.name, priceMinor: p.priceMinor, costMinor: p.costMinor, taxRateBp: p.taxRateBp, barcodes: p.barcodes, categoryId: p.categoryId, unit: p.unit, kind: p.kind, trackStock: p.trackStock, stockThresholdMilli: p.stockThresholdMilli, isActive: p.isActive, ...(p.nameAr ? { nameAr: p.nameAr } : {}), ...(p.sku ? { sku: p.sku } : {}), isFavorite: !p.isFavorite });
      await load();
    } catch (e) {
      setError(describeError(e));
    }
  };

  const open = (p: ProductView) =>
    setForm({
      id: p.id, version: p.version, name: p.name, nameAr: p.nameAr ?? "", sku: p.sku ?? "",
      price: (p.priceMinor / 100).toFixed(2), cost: p.costMinor !== null ? (p.costMinor / 100).toFixed(2) : "",
      taxBp: p.taxRateBp, barcodes: [...p.barcodes], categoryId: p.categoryId, isFavorite: p.isFavorite, isActive: p.isActive,
      threshold: p.stockThresholdMilli !== null ? String(p.stockThresholdMilli / 1000) : "", unit: p.unit, kind: p.kind
    });

  const onFile = async (file: File) => {
    const rows = parseCsv(await file.text());
    try {
      setPreview({ rows, result: await post<ImportPreview>("/catalog/import/preview", { rows }) });
      setError(null);
    } catch (e) {
      setError(describeError(e));
    }
  };

  const commit = async () => {
    if (!preview) return;
    try {
      const r = await post<{ imported: number; skipped: number }>("/catalog/import/commit", { rows: preview.rows });
      setToast(`${r.imported} article(s) importé(s), ${r.skipped} ignoré(s).`);
      setPreview(null);
      await load();
    } catch (e) {
      setError(describeError(e));
    }
  };

  if (view === "promos") {
    return (
      <>
        {toast && <div className="toast ok catx-toast" onClick={() => setToast(null)}>{toast}</div>}
        <Promotions
          promotions={promos}
          products={products.filter((p) => p.isActive)}
          categories={categories}
          currency={cur}
          canEdit={canEdit}
          onBack={() => setView("list")}
          onChanged={async (msg) => {
            await loadPromos();
            if (msg) setToast(msg);
          }}
        />
      </>
    );
  }
  const livePromos = promos.filter((p) => promotionIsLive(p, new Date().toISOString())).length;

  const filters: [Filter, string, number][] = [
    ["all", "Tous", counts.all],
    ["fav", "Favoris", counts.fav],
    ["low", "Stock bas", counts.low],
    ["out", "Rupture", counts.out],
    ["archived", "Archivés", counts.archived]
  ];

  return (
    <div className={`screen catx${form ? " with-panel" : ""}`}>
      <div className="catx-main">
        {toast && <div className="toast ok catx-toast" onClick={() => setToast(null)}>{toast}</div>}
        <div className="catx-top">
          <div className="catx-search">
            <Icon name="search" size={20} />
            <input placeholder="Rechercher par nom, référence ou code-barres" value={q} onChange={(e) => setQ(e.target.value)} />
            {q && <button className="ghost icon" onClick={() => setQ("")} aria-label="Effacer la recherche"><Icon name="close" size={18} /></button>}
          </div>
          {canEdit && (
            <button className="primary big" onClick={() => setForm({ ...emptyForm(cat), ...(ctx.installation.activity === "salon" ? { kind: "service" as const } : {}) })}>
              + Nouvel article
            </button>
          )}
          <button className="big" onClick={() => setView("promos")}>
            Promotions {livePromos > 0 && <span className="count-badge">{livePromos}</span>}
          </button>
          {canEdit && <button className="big" onClick={() => setShowCats(true)}>Catégories</button>}
          {ctx.can("catalog.import") && (
            <label className="btn-like big-like">
              Importer
              <input type="file" accept=".csv,.txt" hidden onChange={(e) => e.target.files?.[0] && void onFile(e.target.files[0])} />
            </label>
          )}
        </div>

        <div className="catx-filters">
          {filters.map(([k, l, n]) => (
            <button key={k} className={`${filter === k ? "active" : ""}${(k === "low" || k === "out") && n > 0 ? ` warn-${k}` : ""}`} onClick={() => setFilter(k)}>
              {l} <span className="count">{n}</span>
            </button>
          ))}
        </div>
        <div className="opos-cats catx-cats">
          <button className={cat === null ? "active" : ""} onClick={() => setCat(null)}>Toutes catégories</button>
          {categories.map((c) => (
            <button key={c.id} className={cat === c.id ? "active" : ""} onClick={() => setCat(cat === c.id ? null : c.id)} style={{ "--cat": catColor.get(c.id) } as React.CSSProperties}>
              <span className="dot" />
              {c.name} <span className="muted small">{c.productCount}</span>
            </button>
          ))}
        </div>

        {error && <div className="alert error" onClick={() => setError(null)}>{error}</div>}

        <div className="catx-list card">
          <div className="catx-head muted small">
            <span>{shown.length} article(s)</span>
          </div>
          {shown.slice(0, limit).map((p) => {
            const st = stockState(p);
            return (
              <div key={p.id} className={`catx-row${form?.id === p.id ? " selected" : ""}${p.isActive ? "" : " archived"}`} style={{ "--cat": (p.categoryId && catColor.get(p.categoryId)) || "var(--hairline-strong)" } as React.CSSProperties}>
                <button className={`catx-fav${p.isFavorite ? " on" : ""}`} onClick={() => void toggleFav(p)} disabled={!canEdit} aria-label={p.isFavorite ? "Retirer des favoris" : "Ajouter aux favoris"} aria-pressed={p.isFavorite}>
                  <Icon name="star" size={20} strokeWidth={p.isFavorite ? 2.2 : 1.6} />
                </button>
                <button className="catx-body" onClick={() => canEdit && open(p)} disabled={!canEdit}>
                  <span className="catx-name">
                    {p.name}
                    {p.kind === "service" && <span className="badge plain">service</span>}
                  </span>
                  <span className="catx-meta">
                    <span className="catx-catdot" />
                    {p.categoryName ?? "Sans catégorie"}
                    {p.barcodes[0] && <span> · {p.barcodes[0]}{p.barcodes.length > 1 ? ` +${p.barcodes.length - 1}` : ""}</span>}
                    {p.taxRateBp > 0 && <span> · TVA {p.taxRateBp / 100} %</span>}
                  </span>
                </button>
                <span className="catx-stock">
                  {p.trackStock && p.stockMilli !== null ? (
                    <span className={`badge ${st === "out" ? "danger" : st === "low" ? "warn" : "plain"}`}>{st === "out" ? "Rupture" : `${fmtQty(p.stockMilli)} ${p.unit}`}</span>
                  ) : null}
                </span>
                <span className="catx-price">{money(p.priceMinor, cur)}</span>
              </div>
            );
          })}
          {shown.length > limit && (
            <button className="ptiles-more" onClick={() => setLimit((l) => l + 150)}>Afficher plus ({shown.length - limit} autres)</button>
          )}
          {shown.length === 0 && <p className="muted" style={{ padding: 16, margin: 0 }}>Aucun article ne correspond.</p>}
        </div>
      </div>

      {form && (
        <ProductPanel
          key={form.id ?? "new"}
          initial={form}
          categories={categories}
          catColor={catColor}
          cur={cur}
          canSeeCost={ctx.can("catalog.view_cost")}
          onCancel={() => setForm(null)}
          onSave={save}
          onNewCategory={async (name) => {
            const r = await post<{ id: string }>("/catalog/categories", { name, color: CATEGORY_COLORS[categories.length % CATEGORY_COLORS.length] });
            await load();
            return r.id;
          }}
        />
      )}

      {showCats && <CategoriesDialog categories={categories} catColor={catColor} onClose={() => setShowCats(false)} onChanged={load} />}

      {preview && (
        <div className="modal-backdrop" onClick={() => setPreview(null)}>
          <div className="modal" style={{ width: "min(900px, 100%)" }} onClick={(e) => e.stopPropagation()}>
            <h2>Importer des articles</h2>
            <div className="cashx-result" style={{ marginBottom: 12 }}>
              <div className="ok"><span>À importer</span><strong>{preview.result.toImport}</strong></div>
              <div><span>Déjà présents (ignorés)</span><strong>{preview.result.toSkip}</strong></div>
              <div className={preview.result.errors.length ? "warn" : ""}><span>Erreurs</span><strong>{preview.result.errors.length}</strong></div>
            </div>
            {preview.result.errors.map((e) => <div key={e.row} className="alert error" style={{ marginBottom: 6 }}>Ligne {e.row} : {e.message}</div>)}
            <div style={{ maxHeight: 320, overflow: "auto" }}>
              <table>
                <thead><tr><th>#</th><th>Nom</th><th>Code</th><th className="num">Prix</th><th>Catégorie</th><th>Remarques</th></tr></thead>
                <tbody>{preview.result.valid.map((r) => <tr key={r.row} style={{ opacity: r.skip ? 0.5 : 1 }}><td>{r.row}</td><td>{r.name}</td><td>{r.barcode}</td><td className="num">{money(r.priceMinor, cur)}</td><td>{r.category}</td><td className="muted">{r.warnings.join(" ; ")}</td></tr>)}</tbody>
              </table>
            </div>
            <p className="muted small">Colonnes reconnues : nom, code-barres, prix, coût, TVA, catégorie, unité, stock, référence. Séparateur « ; » ou « , ».</p>
            <div className="row">
              <button onClick={() => setPreview(null)}>Annuler</button>
              <button className="primary big grow" disabled={preview.result.errors.length > 0 || preview.result.toImport === 0} onClick={() => void commit()}>
                Importer {preview.result.toImport} article(s)
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------- Fiche article ---------- */

function ProductPanel({
  initial, categories, catColor, cur, canSeeCost, onCancel, onSave, onNewCategory
}: {
  initial: Form;
  categories: Category[];
  catColor: Map<string, string>;
  cur: string;
  canSeeCost: boolean;
  onCancel: () => void;
  onSave: (f: Form) => Promise<void>;
  onNewCategory: (name: string) => Promise<string>;
}) {
  const [f, setF] = useState<Form>(initial);
  const [code, setCode] = useState("");
  const [newCat, setNewCat] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<Form>) => setF((x) => ({ ...x, ...patch }));

  const price = parseMoney(f.price);
  const cost = f.cost.trim() ? parseMoney(f.cost) : null;
  const margin = price !== null && cost !== null && price > 0 ? Math.round(((price - cost) / price) * 1000) / 10 : null;

  const addCode = () => {
    const c = code.trim();
    if (c.length >= 3 && !f.barcodes.includes(c) && f.barcodes.length < 10) set({ barcodes: [...f.barcodes, c] });
    setCode("");
  };

  return (
    <aside className="catx-panel card">
      <div className="row">
        <h2 className="grow" style={{ margin: 0 }}>{f.id ? "Modifier l'article" : "Nouvel article"}</h2>
        <button className="ghost icon" onClick={onCancel} aria-label="Fermer"><Icon name="close" size={20} /></button>
      </div>

      <div className="catx-panel-body">
        <div className="field">
          <label>Nom</label>
          <input autoFocus={!f.id} value={f.name} maxLength={200} onChange={(e) => set({ name: e.target.value })} placeholder="Ex. : Eau minérale 1,5 L" />
        </div>
        <div className="field">
          <label>Nom en arabe (facultatif)</label>
          <input dir="rtl" value={f.nameAr} maxLength={200} onChange={(e) => set({ nameAr: e.target.value })} />
        </div>

        <div className="field">
          <label>Catégorie</label>
          <div className="catx-chiplist">
            <button className={f.categoryId === null ? "active" : ""} onClick={() => set({ categoryId: null })}>Aucune</button>
            {categories.map((c) => (
              <button key={c.id} className={f.categoryId === c.id ? "active" : ""} onClick={() => set({ categoryId: c.id })} style={{ "--cat": catColor.get(c.id) } as React.CSSProperties}>
                <span className="dot" /> {c.name}
              </button>
            ))}
            {newCat === null ? (
              <button className="ghost" onClick={() => setNewCat("")}>+ Nouvelle</button>
            ) : (
              <span className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
                <input autoFocus value={newCat} placeholder="Nom de la catégorie" onChange={(e) => setNewCat(e.target.value)} style={{ maxWidth: 200 }} />
                <button
                  className="primary"
                  disabled={newCat.trim().length < 1}
                  onClick={async () => {
                    const id = await onNewCategory(newCat.trim());
                    set({ categoryId: id });
                    setNewCat(null);
                  }}
                >
                  Créer
                </button>
              </span>
            )}
          </div>
        </div>

        <div className="field">
          <label>Type</label>
          <div className="segmented">
            <button className={f.kind === "product" ? "active" : ""} onClick={() => set({ kind: "product" })}>Produit (avec stock)</button>
            <button className={f.kind === "service" ? "active" : ""} onClick={() => set({ kind: "service" })}>Service (sans stock)</button>
          </div>
        </div>

        <div className="catx-prices">
          <div className="field">
            <label>Prix de vente TTC ({cur})</label>
            <input className="catx-bigprice" inputMode="decimal" value={f.price} placeholder="0,00" onChange={(e) => set({ price: e.target.value })} />
          </div>
          {canSeeCost && (
            <div className="field">
              <label>Prix d'achat ({cur})</label>
              <input inputMode="decimal" value={f.cost} placeholder="facultatif" onChange={(e) => set({ cost: e.target.value })} />
              {margin !== null && <span className={`catx-margin ${margin < 0 ? "neg" : ""}`}>Marge {margin.toString().replace(".", ",")} %</span>}
            </div>
          )}
        </div>
        <div className="field">
          <label>TVA</label>
          <div className="segmented">
            {VAT_RATES.map((r) => (
              <button key={r} className={f.taxBp === r ? "active" : ""} onClick={() => set({ taxBp: r })}>{r / 100} %</button>
            ))}
          </div>
        </div>

        <div className="field">
          <label>Codes-barres</label>
          <div className="catx-codes">
            {f.barcodes.map((b) => (
              <span key={b} className="catx-code">
                {b}
                <button className="ghost" onClick={() => set({ barcodes: f.barcodes.filter((x) => x !== b) })} aria-label={`Retirer ${b}`}><Icon name="close" size={14} /></button>
              </span>
            ))}
          </div>
          <div className="row" style={{ flexWrap: "nowrap", marginTop: 6 }}>
            <input
              value={code}
              placeholder="Scanner ou taper un code, puis Entrée"
              onChange={(e) => setCode(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addCode();
                }
              }}
            />
            <button disabled={code.trim().length < 3} onClick={addCode}>Ajouter</button>
          </div>
        </div>

        <div className="two">
          <div className="field">
            <label>Référence interne</label>
            <input value={f.sku} maxLength={64} onChange={(e) => set({ sku: e.target.value })} placeholder="facultatif" />
          </div>
          <div className="field">
            <label>Unité de vente</label>
            <select value={f.unit} onChange={(e) => set({ unit: e.target.value })}>
              {UNITS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              {!UNITS.some(([v]) => v === f.unit) && <option value={f.unit}>{f.unit}</option>}
            </select>
          </div>
        </div>
        {f.kind === "product" && (
          <div className="field">
            <label>Alerte de stock bas (quantité)</label>
            <input inputMode="decimal" value={f.threshold} placeholder="ex. 5" onChange={(e) => set({ threshold: e.target.value })} style={{ maxWidth: 160 }} />
          </div>
        )}

        <div className="catx-toggles">
          <label className="row"><input type="checkbox" checked={f.isFavorite} onChange={(e) => set({ isFavorite: e.target.checked })} /> Favori (visible dans « Favoris » à la caisse)</label>
          {f.id && (
            <label className="row"><input type="checkbox" checked={!f.isActive} onChange={(e) => set({ isActive: !e.target.checked })} /> Archivé (n'apparaît plus à la vente, historique conservé)</label>
          )}
        </div>
      </div>

      <div className="row catx-panel-foot">
        <button onClick={onCancel}>Annuler</button>
        <button
          className="primary big grow"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            await onSave(f);
            setBusy(false);
          }}
        >
          {f.id ? "Enregistrer" : "Créer l'article"}
        </button>
      </div>
    </aside>
  );
}

/* ---------- Catégories ---------- */

function CategoriesDialog({ categories, catColor, onClose, onChanged }: { categories: Category[]; catColor: Map<string, string>; onClose: () => void; onChanged: () => Promise<void> }) {
  const [name, setName] = useState("");
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const saveCat = async (body: { id?: string; name: string; color?: string | null }) => {
    try {
      await post("/catalog/categories", body);
      setError(null);
      await onChanged();
    } catch (e) {
      setError(describeError(e));
    }
  };
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" style={{ width: "min(640px, 100%)" }} onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ marginBottom: 8 }}>
          <h2 className="grow" style={{ margin: 0 }}>Catégories</h2>
          <button className="ghost icon" onClick={onClose} aria-label="Fermer"><Icon name="close" size={20} /></button>
        </div>
        <p className="muted small" style={{ marginTop: 0 }}>La couleur d'une catégorie est celle de ses articles à l'écran de vente.</p>
        {error && <div className="alert error">{error}</div>}
        <div className="catx-catlist">
          {categories.map((c) => (
            <div key={c.id} className="catx-catrow">
              <div className="catx-swatches">
                {CATEGORY_COLORS.map((col) => (
                  <button key={col} className={`swatch${catColor.get(c.id) === col ? " active" : ""}`} style={{ background: col }} aria-label={`Couleur ${col}`} onClick={() => void saveCat({ id: c.id, name: c.name, color: col })} />
                ))}
              </div>
              {editing?.id === c.id ? (
                <span className="row grow" style={{ flexWrap: "nowrap", gap: 6 }}>
                  <input autoFocus value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
                  <button className="primary" disabled={!editing.name.trim()} onClick={async () => { await saveCat({ id: c.id, name: editing.name.trim(), color: catColor.get(c.id) ?? null }); setEditing(null); }}>OK</button>
                </span>
              ) : (
                <button className="ghost grow catx-catname" onClick={() => setEditing({ id: c.id, name: c.name })}>
                  <span className="dot" style={{ background: catColor.get(c.id) }} /> {c.name} <span className="muted small">{c.productCount} article(s)</span>
                </button>
              )}
            </div>
          ))}
        </div>
        <div className="row" style={{ marginTop: 12, flexWrap: "nowrap" }}>
          <input value={name} placeholder="Nouvelle catégorie" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && name.trim() && void saveCat({ name: name.trim(), color: CATEGORY_COLORS[categories.length % CATEGORY_COLORS.length]! }).then(() => setName(""))} />
          <button className="primary" disabled={!name.trim()} onClick={() => void saveCat({ name: name.trim(), color: CATEGORY_COLORS[categories.length % CATEGORY_COLORS.length]! }).then(() => setName(""))}>Ajouter</button>
        </div>
      </div>
    </div>
  );
}

/** CSV simple avec en-tête ; séparateur « ; » ou « , » détecté sur la première ligne. */
export function parseCsv(text: string): Record<string, string>[] {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return [];
  const sep = (lines[0]!.match(/;/g)?.length ?? 0) >= (lines[0]!.match(/,/g)?.length ?? 0) ? ";" : ",";
  const split = (l: string) => {
    const out: string[] = [];
    let cur = "";
    let inQ = false;
    for (const ch of l) {
      if (ch === '"') inQ = !inQ;
      else if (ch === sep && !inQ) {
        out.push(cur);
        cur = "";
      } else cur += ch;
    }
    out.push(cur);
    return out.map((s) => s.trim());
  };
  const header = split(lines[0]!).map((h) => h.toLowerCase().replace(/[^a-z]/g, ""));
  const map: Record<string, string> = { nom: "name", name: "name", designation: "name", codebarres: "barcode", codebarre: "barcode", barcode: "barcode", ean: "barcode", code: "barcode", prix: "price", price: "price", prixvente: "price", cout: "cost", cost: "cost", tva: "taxRate", taxrate: "taxRate", taxe: "taxRate", categorie: "category", category: "category", groupe: "category", unite: "unit", unit: "unit", stock: "stock", quantite: "stock", sku: "sku", reference: "sku", ref: "sku" };
  return lines.slice(1).map((l) => {
    const cells = split(l);
    const row: Record<string, string> = {};
    header.forEach((h, i) => {
      const k = map[h];
      if (k && cells[i] !== undefined && cells[i] !== "") row[k] = cells[i]!;
    });
    return row;
  });
}
