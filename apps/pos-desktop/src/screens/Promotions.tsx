import { useMemo, useState } from "react";
import { promotionBadge, type Promotion, type PromotionKind } from "@thunder/domain";
import { describeError, post, type ProductView } from "../api.ts";
import { money, parseMoney } from "../format.ts";
import { Icon, type IconName } from "../icons.tsx";

/*
 * Promotions (Catalogue > Promotions) : liste avec état, éditeur en panneau (type en cartes, valeur, articles et
 * catégories visés, dates avec raccourcis, phrase de résumé). Le moteur valide et applique à l'encaissement.
 */

interface Category {
  id: string;
  name: string;
}

const KINDS: { k: PromotionKind; title: string; sub: string; icon: IconName }[] = [
  { k: "price", title: "Prix promo", sub: "8,00 au lieu de 10,00", icon: "receipt" },
  { k: "percent", title: "Remise en %", sub: "−20 %", icon: "percent" },
  { k: "buy_get", title: "Achetés + offerts", sub: "2 achetés = 1 offert", icon: "box" },
  { k: "bundle", title: "Lot à prix fixe", sub: "3 pour 10,00", icon: "layers" }
];

type State = "live" | "soon" | "ended" | "off";
const stateOf = (p: Promotion, now = new Date().toISOString()): State =>
  !p.isActive ? "off" : p.startsAt && now < p.startsAt ? "soon" : p.endsAt && now >= p.endsAt ? "ended" : "live";
const STATE_LABEL: Record<State, string> = { live: "En cours", soon: "À venir", ended: "Terminée", off: "Désactivée" };

const toDateInput = (iso: string | null, endExclusive = false) => {
  if (!iso) return "";
  const d = new Date(iso);
  if (endExclusive) d.setDate(d.getDate() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
/** Date du jour (locale) → début de journée ; fin incluse → minuit du lendemain. */
const fromDateInput = (v: string, endInclusive = false): string | null => {
  if (!v) return null;
  const [y, m, d] = v.split("-").map(Number);
  const dt = new Date(y!, m! - 1, d! + (endInclusive ? 1 : 0));
  return dt.toISOString();
};
const dayLabel = (v: string) => (v ? new Date(`${v}T12:00:00`).toLocaleDateString("fr-FR", { day: "numeric", month: "short" }) : "");

interface Form {
  id?: string;
  name: string;
  kind: PromotionKind;
  value: string; // prix (DH) ou % selon le type
  qtyA: string;
  qtyB: string;
  productIds: string[];
  categoryIds: string[];
  start: string;
  end: string;
  isActive: boolean;
}

const emptyForm = (): Form => ({ name: "", kind: "price", value: "", qtyA: "2", qtyB: "1", productIds: [], categoryIds: [], start: toDateInput(new Date().toISOString()), end: "", isActive: true });

const formOf = (p: Promotion): Form => ({
  id: p.id,
  name: p.name,
  kind: p.kind,
  value: p.kind === "percent" ? String(p.value / 100).replace(".", ",") : p.kind === "buy_get" ? "" : (p.value / 100).toFixed(2).replace(".", ","),
  qtyA: String(p.qtyA ?? 2),
  qtyB: String(p.qtyB ?? 1),
  productIds: [...p.productIds],
  categoryIds: [...p.categoryIds],
  start: toDateInput(p.startsAt),
  end: toDateInput(p.endsAt, true),
  isActive: p.isActive
});

export function Promotions({
  promotions, products, categories, currency, canEdit, onBack, onChanged
}: {
  promotions: Promotion[];
  products: ProductView[];
  categories: Category[];
  currency: string;
  canEdit: boolean;
  onBack: () => void;
  onChanged: (msg?: string) => Promise<void>;
}) {
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  const productName = useMemo(() => new Map(products.map((p) => [p.id, p.name])), [products]);
  const catName = useMemo(() => new Map(categories.map((c) => [c.id, c.name])), [categories]);

  const targetsText = (p: { productIds: string[]; categoryIds: string[] }) => {
    const parts = [
      ...p.categoryIds.map((c) => `catégorie ${catName.get(c) ?? "?"}`),
      ...p.productIds.slice(0, 3).map((id) => productName.get(id) ?? "article")
    ];
    if (p.productIds.length > 3) parts.push(`+${p.productIds.length - 3} article(s)`);
    return parts.join(" · ") || "Aucune cible";
  };

  const toggle = async (p: Promotion) => {
    try {
      await post("/promotions", { ...p, isActive: !p.isActive });
      await onChanged(p.isActive ? "Promotion désactivée." : "Promotion activée.");
    } catch (e) {
      setError(describeError(e));
    }
  };
  const remove = async (id: string) => {
    try {
      await post(`/promotions/${id}/delete`);
      setConfirmDel(null);
      if (form?.id === id) setForm(null);
      await onChanged("Promotion supprimée.");
    } catch (e) {
      setError(describeError(e));
    }
  };

  return (
    <div className={`screen catx${form ? " with-panel" : ""}`}>
      <div className="catx-main">
        <div className="catx-top">
          <button className="big" onClick={onBack}><Icon name="back" size={20} /> Catalogue</button>
          <h1 className="grow" style={{ margin: 0 }}>Promotions</h1>
          {canEdit && <button className="primary big" onClick={() => setForm(emptyForm())}>+ Nouvelle promotion</button>}
        </div>
        {error && <div className="alert error" onClick={() => setError(null)}>{error}</div>}
        <div className="catx-list card">
          {promotions.length === 0 && (
            <div className="promo-empty">
              <Icon name="percent" size={32} />
              <strong>Aucune promotion</strong>
              <span className="muted">Créez une promotion : elle s'appliquera toute seule en caisse pendant ses dates.</span>
            </div>
          )}
          {promotions.map((p) => {
            const st = stateOf(p);
            return (
              <div key={p.id} className={`promo-row${form?.id === p.id ? " selected" : ""}`}>
                <span className={`promo-badge ${st}`}>{promotionBadge(p)}</span>
                <button className="promo-body" onClick={() => canEdit && setForm(formOf(p))} disabled={!canEdit}>
                  <strong>{p.name}</strong>
                  <span className="muted small">{targetsText(p)}</span>
                  <span className="muted small">
                    {p.startsAt ? `du ${dayLabel(toDateInput(p.startsAt))}` : "dès maintenant"}
                    {p.endsAt ? ` au ${dayLabel(toDateInput(p.endsAt, true))} inclus` : ", sans date de fin"}
                  </span>
                </button>
                <span className={`pill ${st === "live" ? "ok" : st === "soon" ? "brand" : st === "ended" ? "" : "warn"}`}>{STATE_LABEL[st]}</span>
                {canEdit && (
                  <span className="promo-actions">
                    <button onClick={() => void toggle(p)}>{p.isActive ? "Désactiver" : "Activer"}</button>
                    {confirmDel === p.id ? (
                      <button className="danger" onClick={() => void remove(p.id)}>Supprimer ?</button>
                    ) : (
                      <button className="ghost icon" onClick={() => setConfirmDel(p.id)} aria-label="Supprimer"><Icon name="trash" size={18} /></button>
                    )}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      </div>
      {form && (
        <PromoPanel
          key={form.id ?? "new"}
          initial={form}
          products={products}
          categories={categories}
          currency={currency}
          onCancel={() => setForm(null)}
          onSaved={async (msg) => {
            setForm(null);
            await onChanged(msg);
          }}
        />
      )}
    </div>
  );
}

function PromoPanel({ initial, products, categories, currency, onCancel, onSaved }: { initial: Form; products: ProductView[]; categories: Category[]; currency: string; onCancel: () => void; onSaved: (msg: string) => Promise<void> }) {
  const [f, setF] = useState<Form>(initial);
  const [q, setQ] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<Form>) => setF((x) => ({ ...x, ...patch }));
  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const found = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (t.length < 2) return [];
    return products.filter((p) => !f.productIds.includes(p.id) && (p.name.toLowerCase().includes(t) || p.barcodes.some((b) => b.includes(t)))).slice(0, 8);
  }, [q, products, f.productIds]);

  const n = (v: string) => Number(v.replace(",", "."));
  const payload = () => {
    const base = {
      ...(f.id ? { id: f.id } : {}),
      name: f.name.trim(),
      kind: f.kind,
      productIds: f.productIds,
      categoryIds: f.categoryIds,
      startsAt: fromDateInput(f.start),
      endsAt: fromDateInput(f.end, true),
      isActive: f.isActive
    };
    if (f.kind === "percent") return { ...base, value: Math.round(n(f.value) * 100), qtyA: null, qtyB: null };
    if (f.kind === "price") return { ...base, value: parseMoney(f.value) ?? 0, qtyA: null, qtyB: null };
    if (f.kind === "buy_get") return { ...base, value: 0, qtyA: Math.round(n(f.qtyA)), qtyB: Math.round(n(f.qtyB)) };
    return { ...base, value: parseMoney(f.value) ?? 0, qtyA: Math.round(n(f.qtyA)), qtyB: null };
  };

  const summary = (() => {
    const who = [...f.categoryIds.map((c) => categories.find((x) => x.id === c)?.name ?? ""), ...f.productIds.map((id) => byId.get(id)?.name ?? "")].filter(Boolean);
    const target = who.length ? who.slice(0, 3).join(", ") + (who.length > 3 ? "…" : "") : "(choisir des articles)";
    const what =
      f.kind === "price" ? `au prix de ${f.value || "…"} ${currency}` :
      f.kind === "percent" ? `avec −${f.value || "…"} %` :
      f.kind === "buy_get" ? `: ${f.qtyA} achetés = ${f.qtyB} offert(s)` :
      `: ${f.qtyA} pour ${f.value || "…"} ${currency}`;
    const when = `${f.start ? `du ${dayLabel(f.start)}` : "dès maintenant"}${f.end ? ` au ${dayLabel(f.end)} inclus` : ", sans fin"}`;
    return `${target} ${what}, ${when}.`;
  })();

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await post("/promotions", payload());
      await onSaved(f.id ? "Promotion enregistrée." : "Promotion créée : elle s'applique en caisse pendant ses dates.");
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  const quickEnd = (days: number | "month" | null) => {
    if (days === null) return set({ end: "" });
    const d = new Date();
    if (days === "month") d.setMonth(d.getMonth() + 1, 0);
    else d.setDate(d.getDate() + days);
    set({ end: toDateInput(d.toISOString()) });
  };

  return (
    <aside className="catx-panel card">
      <div className="row">
        <h2 className="grow" style={{ margin: 0 }}>{f.id ? "Modifier la promotion" : "Nouvelle promotion"}</h2>
        <button className="ghost icon" onClick={onCancel} aria-label="Fermer"><Icon name="close" size={20} /></button>
      </div>
      <div className="catx-panel-body">
        {error && <div className="alert error">{error}</div>}
        <div className="field">
          <label>Nom (visible sur le ticket)</label>
          <input autoFocus={!f.id} value={f.name} maxLength={80} placeholder="Ex. : Semaine des boissons" onChange={(e) => set({ name: e.target.value })} />
        </div>
        <div className="field">
          <label>Type</label>
          <div className="stockx-actions">
            {KINDS.map((k) => (
              <button key={k.k} className={`stockx-action${f.kind === k.k ? " active" : ""}`} onClick={() => set({ kind: k.k, value: "" })}>
                <Icon name={k.icon} size={20} />
                <span className="t">{k.title}</span>
                <span className="s">{k.sub}</span>
              </button>
            ))}
          </div>
        </div>
        {f.kind === "price" && (
          <div className="field"><label>Prix promotionnel ({currency})</label><input className="catx-bigprice" inputMode="decimal" value={f.value} placeholder="0,00" onChange={(e) => set({ value: e.target.value })} /></div>
        )}
        {f.kind === "percent" && (
          <div className="field">
            <label>Remise (%)</label>
            <div className="row" style={{ flexWrap: "nowrap" }}>
              <input className="catx-bigprice" inputMode="decimal" value={f.value} placeholder="20" onChange={(e) => set({ value: e.target.value })} style={{ maxWidth: 140 }} />
              <div className="cashx-chips">{["10", "15", "20", "30", "50"].map((v) => <button key={v} className={f.value === v ? "active" : ""} onClick={() => set({ value: v })}>{v} %</button>)}</div>
            </div>
          </div>
        )}
        {f.kind === "buy_get" && (
          <div className="two">
            <div className="field"><label>Articles achetés</label><input inputMode="numeric" value={f.qtyA} onChange={(e) => set({ qtyA: e.target.value })} /></div>
            <div className="field"><label>Articles offerts</label><input inputMode="numeric" value={f.qtyB} onChange={(e) => set({ qtyB: e.target.value })} /></div>
          </div>
        )}
        {f.kind === "bundle" && (
          <div className="two">
            <div className="field"><label>Quantité du lot</label><input inputMode="numeric" value={f.qtyA} onChange={(e) => set({ qtyA: e.target.value })} /></div>
            <div className="field"><label>Prix du lot ({currency})</label><input inputMode="decimal" value={f.value} placeholder="0,00" onChange={(e) => set({ value: e.target.value })} /></div>
          </div>
        )}

        <div className="field">
          <label>Catégories entières</label>
          <div className="catx-chiplist">
            {categories.map((c) => {
              const on = f.categoryIds.includes(c.id);
              return (
                <button key={c.id} className={on ? "active" : ""} onClick={() => set({ categoryIds: on ? f.categoryIds.filter((x) => x !== c.id) : [...f.categoryIds, c.id] })}>
                  {on && <Icon name="check" size={14} strokeWidth={2.5} />} {c.name}
                </button>
              );
            })}
          </div>
        </div>
        <div className="field">
          <label>Articles</label>
          <div className="catx-codes">
            {f.productIds.map((id) => (
              <span key={id} className="catx-code" style={{ fontFamily: "var(--font)" }}>
                {byId.get(id)?.name ?? "Article"} {byId.get(id) ? <span className="muted small">{money(byId.get(id)!.priceMinor, currency)}</span> : null}
                <button className="ghost" onClick={() => set({ productIds: f.productIds.filter((x) => x !== id) })} aria-label="Retirer"><Icon name="close" size={14} /></button>
              </span>
            ))}
          </div>
          <input placeholder="Chercher un article à ajouter (nom ou code-barres)" value={q} onChange={(e) => setQ(e.target.value)} style={{ marginTop: 6 }} />
          {found.length > 0 && (
            <div className="promo-found">
              {found.map((p) => (
                <button key={p.id} onClick={() => { set({ productIds: [...f.productIds, p.id] }); setQ(""); }}>
                  <span className="grow">{p.name}</span>
                  <span className="muted small">{money(p.priceMinor, currency)}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="two">
          <div className="field"><label>Début</label><input type="date" value={f.start} onChange={(e) => set({ start: e.target.value })} /></div>
          <div className="field"><label>Fin (incluse)</label><input type="date" value={f.end} onChange={(e) => set({ end: e.target.value })} /></div>
        </div>
        <div className="cashx-chips">
          <button onClick={() => quickEnd(0)}>Aujourd'hui seulement</button>
          <button onClick={() => quickEnd(6)}>7 jours</button>
          <button onClick={() => quickEnd("month")}>Jusqu'à la fin du mois</button>
          <button onClick={() => quickEnd(null)}>Sans fin</button>
        </div>
        <label className="row"><input type="checkbox" checked={f.isActive} onChange={(e) => set({ isActive: e.target.checked })} /> Promotion active</label>
        <div className="alert info"><strong>Résumé :</strong> {summary}</div>
      </div>
      <div className="row catx-panel-foot">
        <button onClick={onCancel}>Annuler</button>
        <button className="primary big grow" disabled={busy} onClick={() => void save()}>{f.id ? "Enregistrer" : "Créer la promotion"}</button>
      </div>
    </aside>
  );
}
