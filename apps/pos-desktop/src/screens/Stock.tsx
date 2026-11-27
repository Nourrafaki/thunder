import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, describeError, get, post, type ProductView } from "../api.ts";
import { qty as fmtQty } from "../format.ts";
import { Icon, type IconName } from "../icons.tsx";
import type { AppContextValue } from "../App.tsx";
import { categoryColor } from "../categoryColors.ts";

/*
 * Stock, pensé pour l'écran tactile : chiffres clés, recherche et filtres, quantités lisibles avec jauge,
 * panneau d'article avec quatre actions (réception, perte, inventaire, correction), quantités au pavé et motifs
 * en un toucher, historique en clair, et « Inventaire rapide » au scanner.
 * Chaque changement est un mouvement tracé par le moteur (jamais une écriture directe du stock).
 */

interface Category {
  id: string;
  name: string;
  color: string | null;
  productCount: number;
}
interface Move {
  id: string;
  qtyMilli: number;
  kind: string;
  reason: string | null;
  userName: string;
  createdAt: string;
}
type Filter = "all" | "low" | "out" | "ok";
type Action = "receipt" | "loss" | "inventory" | "correction";

const KIND_LABEL: Record<string, string> = {
  sale: "Vente",
  return: "Retour client",
  receipt: "Réception",
  loss: "Perte",
  inventory: "Inventaire",
  correction: "Correction",
  transfer_in: "Transfert reçu",
  transfer_out: "Transfert envoyé"
};

const ACTIONS: { k: Action; title: string; sub: string; icon: IconName; reasons: string[] }[] = [
  { k: "receipt", title: "Réception", sub: "Marchandise reçue (+)", icon: "box", reasons: ["Livraison fournisseur", "Retour en rayon", "Transfert d'un autre magasin"] },
  { k: "loss", title: "Perte", sub: "Casse, périmé, vol (−)", icon: "trash", reasons: ["Casse", "Périmé", "Vol", "Consommation interne"] },
  { k: "inventory", title: "Inventaire", sub: "Saisir la quantité comptée", icon: "check", reasons: ["Inventaire"] },
  { k: "correction", title: "Correction", sub: "Erreur de saisie (±)", icon: "settings", reasons: ["Erreur de saisie", "Erreur de réception"] }
];

const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

function state(p: ProductView): "out" | "low" | "ok" {
  const q = p.stockMilli ?? 0;
  if (q <= 0) return "out";
  if (p.stockThresholdMilli !== null && q <= p.stockThresholdMilli) return "low";
  return "ok";
}

export function Stock({ ctx }: { ctx: AppContextValue }) {
  const [products, setProducts] = useState<ProductView[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [cat, setCat] = useState<string | null>(null);
  const [selId, setSelId] = useState<string | null>(null);
  const [preset, setPreset] = useState<Action | null>(null);
  const [quick, setQuick] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [limit, setLimit] = useState(150);
  const canAdjust = ctx.can("stock.adjust");

  const load = useCallback(async () => {
    try {
      const [p, c] = await Promise.all([get<ProductView[]>("/catalog/products?limit=5000"), get<Category[]>("/catalog/categories")]);
      setProducts(p.filter((x) => x.trackStock && x.kind === "product"));
      setCategories(c);
      setError(null);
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
  const counts = useMemo(
    () => ({
      all: products.length,
      out: products.filter((p) => state(p) === "out").length,
      low: products.filter((p) => state(p) === "low").length,
      ok: products.filter((p) => state(p) === "ok").length
    }),
    [products]
  );
  const shown = useMemo(() => {
    const terms = norm(q.trim()).split(/\s+/).filter(Boolean);
    return products.filter((p) => {
      if (filter !== "all" && state(p) !== filter) return false;
      if (cat && p.categoryId !== cat) return false;
      if (terms.length) {
        const hay = norm(`${p.name} ${p.sku ?? ""} ${p.barcodes.join(" ")}`);
        if (!terms.every((t) => hay.includes(t))) return false;
      }
      return true;
    });
  }, [products, q, filter, cat]);
  const sel = products.find((p) => p.id === selId) ?? null;

  const adjust = async (p: ProductView, kind: Action, qtyMilli: number, reason: string): Promise<boolean> => {
    try {
      await post("/stock/adjust", { productId: p.id, qtyMilli, kind, reason });
      await load();
      setToast(`${KIND_LABEL[kind]} enregistrée : ${qtyMilli > 0 ? "+" : ""}${fmtQty(qtyMilli)} ${p.unit} · ${p.name}`);
      return true;
    } catch (e) {
      setError(describeError(e));
      return false;
    }
  };

  const filters: [Filter, string, number][] = [
    ["all", "Tous", counts.all],
    ["low", "Stock bas", counts.low],
    ["out", "Rupture", counts.out],
    ["ok", "En stock", counts.ok]
  ];

  return (
    <div className={`screen catx${sel ? " with-panel" : ""}`}>
      <div className="catx-main">
        {toast && <div className="toast ok catx-toast" onClick={() => setToast(null)}>{toast}</div>}
        <div className="stockx-kpis">
          <div className="cashx-kpi"><span className="label">Articles suivis</span><strong>{counts.all}</strong></div>
          <button className={`cashx-kpi stockx-kpi-btn${counts.out ? " danger" : ""}`} onClick={() => setFilter("out")}><span className="label">En rupture</span><strong>{counts.out}</strong></button>
          <button className={`cashx-kpi stockx-kpi-btn${counts.low ? " warn" : ""}`} onClick={() => setFilter("low")}><span className="label">Stock bas</span><strong>{counts.low}</strong></button>
          {canAdjust && (
            <button className="primary stockx-quick" onClick={() => setQuick(true)}>
              <Icon name="check" size={22} />
              <span>Inventaire rapide</span>
              <span className="sub">Scanner et compter</span>
            </button>
          )}
        </div>

        <div className="catx-top">
          <div className="catx-search">
            <Icon name="search" size={20} />
            <input placeholder="Rechercher par nom, référence ou code-barres" value={q} onChange={(e) => setQ(e.target.value)} />
            {q && <button className="ghost icon" onClick={() => setQ("")} aria-label="Effacer la recherche"><Icon name="close" size={18} /></button>}
          </div>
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
              {c.name}
            </button>
          ))}
        </div>

        {error && <div className="alert error" onClick={() => setError(null)}>{error}</div>}

        <div className="catx-list card">
          <div className="catx-head muted small"><span>{shown.length} article(s)</span></div>
          {shown.slice(0, limit).map((p) => {
            const st = state(p);
            const qn = p.stockMilli ?? 0;
            const ref = p.stockThresholdMilli ? p.stockThresholdMilli * 3 : Math.max(qn, 1000) * 1.2;
            const pct = Math.max(0, Math.min(100, (qn / ref) * 100));
            return (
              <div key={p.id} className={`catx-row stockx-row${selId === p.id ? " selected" : ""}`} style={{ "--cat": (p.categoryId && catColor.get(p.categoryId)) || "var(--hairline-strong)" } as React.CSSProperties}>
                <button className="catx-body" onClick={() => { setSelId(p.id); setPreset(null); }}>
                  <span className="catx-name">{p.name}</span>
                  <span className="catx-meta">
                    <span className="catx-catdot" />
                    {p.categoryName ?? "Sans catégorie"}
                    {p.stockThresholdMilli !== null && <span> · alerte à {fmtQty(p.stockThresholdMilli)}</span>}
                  </span>
                </button>
                <span className="stockx-gauge" aria-hidden><span className={st} style={{ width: `${pct}%` }} /></span>
                <span className={`stockx-qty ${st}`}>
                  {st === "out" && qn <= 0 ? (qn < 0 ? `${fmtQty(qn)} ${p.unit}` : "Rupture") : `${fmtQty(qn)} ${p.unit}`}
                </span>
                {canAdjust ? (
                  <button className="stockx-add" onClick={() => { setSelId(p.id); setPreset("receipt"); }} aria-label={`Réception de ${p.name}`}>+ Réception</button>
                ) : (
                  <span />
                )}
              </div>
            );
          })}
          {shown.length > limit && <button className="ptiles-more" onClick={() => setLimit((l) => l + 150)}>Afficher plus ({shown.length - limit} autres)</button>}
          {shown.length === 0 && <p className="muted" style={{ padding: 16, margin: 0 }}>Aucun article ne correspond.</p>}
        </div>
      </div>

      {sel && (
        <StockPanel
          key={`${sel.id}-${preset ?? ""}`}
          p={sel}
          canAdjust={canAdjust}
          preset={preset}
          onClose={() => setSelId(null)}
          onAdjust={(kind, qtyMilli, reason) => adjust(sel, kind, qtyMilli, reason)}
        />
      )}
      {quick && <QuickInventory onClose={() => { setQuick(false); void load(); }} onAdjust={adjust} />}
    </div>
  );
}

/* ---------- Pavé de quantité ---------- */

function useQty() {
  const [buf, setBuf] = useState("");
  const press = (k: string) =>
    setBuf((b) => {
      if (k === "del") return b.slice(0, -1);
      if (k === ",") return b.includes(".") ? b : (b || "0") + ".";
      const dot = b.indexOf(".");
      if (dot >= 0 && b.length - dot > 3) return b;
      if (b.replace(".", "").length >= 8) return b;
      return b === "0" ? k : b + k;
    });
  const milli = Math.round((buf === "" || buf === "." ? 0 : Number(buf)) * 1000);
  return { buf, setBuf, press, milli };
}

function QtyPad({ press }: { press: (k: string) => void }) {
  return (
    <div className="numpad three">
      {["1", "2", "3", "4", "5", "6", "7", "8", "9", ",", "0"].map((k) => (
        <button key={k} onClick={() => press(k)}>{k}</button>
      ))}
      <button onClick={() => press("del")} aria-label="Effacer"><Icon name="backspace" size={22} /></button>
    </div>
  );
}

/* ---------- Panneau d'un article ---------- */

function StockPanel({ p, canAdjust, preset, onClose, onAdjust }: { p: ProductView; canAdjust: boolean; preset: Action | null; onClose: () => void; onAdjust: (kind: Action, qtyMilli: number, reason: string) => Promise<boolean> }) {
  const [action, setAction] = useState<Action | null>(preset);
  const [moves, setMoves] = useState<Move[] | null>(null);
  const amount = useQty();
  const [sign, setSign] = useState<1 | -1>(1);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const current = p.stockMilli ?? 0;

  const loadMoves = useCallback(() => {
    get<Move[]>(`/stock/movements/${p.id}`).then(setMoves).catch(() => setMoves([]));
  }, [p.id]);
  useEffect(() => loadMoves(), [loadMoves, p.stockMilli]);

  const pick = (a: Action) => {
    setAction(a);
    amount.setBuf("");
    setSign(1);
    const def = ACTIONS.find((x) => x.k === a)!.reasons[0]!;
    setReason(a === "inventory" ? def : "");
  };
  useEffect(() => {
    if (preset) pick(preset);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const delta = action === "inventory" ? amount.milli - current : action === "loss" ? -amount.milli : action === "correction" ? sign * amount.milli : amount.milli;
  const after = current + delta;
  const ready = action !== null && reason.trim().length >= 2 && delta !== 0 && (action === "inventory" ? amount.buf !== "" : amount.milli > 0) && !busy;
  const def = ACTIONS.find((x) => x.k === action);

  return (
    <aside className="catx-panel card">
      <div className="row">
        <div className="grow">
          <h2 style={{ margin: 0 }}>{p.name}</h2>
          <div className="muted small">{p.categoryName ?? "Sans catégorie"}{p.barcodes[0] ? ` · ${p.barcodes[0]}` : ""}</div>
        </div>
        <button className="ghost icon" onClick={onClose} aria-label="Fermer"><Icon name="close" size={20} /></button>
      </div>

      <div className="catx-panel-body">
        <div className="stockx-now">
          <span className="muted">En stock</span>
          <strong className={state(p)}>{fmtQty(current)} {p.unit}</strong>
          {p.stockThresholdMilli !== null && <span className="muted small">alerte à {fmtQty(p.stockThresholdMilli)} {p.unit}</span>}
        </div>

        {canAdjust && (
          <div className="stockx-actions">
            {ACTIONS.map((a) => (
              <button key={a.k} className={`stockx-action${action === a.k ? " active" : ""}`} onClick={() => pick(a.k)}>
                <Icon name={a.icon} size={22} />
                <span className="t">{a.title}</span>
                <span className="s">{a.sub}</span>
              </button>
            ))}
          </div>
        )}

        {canAdjust && action && def && (
          <div className="stack stockx-form">
            <div className="row" style={{ flexWrap: "nowrap", alignItems: "stretch" }}>
              {action === "correction" && (
                <div className="segmented" style={{ flex: "none" }}>
                  <button className={sign === 1 ? "active" : ""} onClick={() => setSign(1)}>+ Ajouter</button>
                  <button className={sign === -1 ? "active" : ""} onClick={() => setSign(-1)}>− Retirer</button>
                </div>
              )}
              <div className="pay-display grow">
                <span className="muted small" style={{ display: "block", fontWeight: 500, fontFamily: "var(--font)" }}>{action === "inventory" ? "Quantité comptée" : "Quantité"}</span>
                {amount.buf === "" ? "0" : amount.buf.replace(".", ",")} {p.unit}
              </div>
            </div>
            <QtyPad press={amount.press} />
            <div className={`stockx-preview ${delta < 0 ? "neg" : delta > 0 ? "pos" : ""}`}>
              {fmtQty(current)} → <strong>{fmtQty(after)} {p.unit}</strong>
              <span>({delta > 0 ? "+" : ""}{fmtQty(delta)})</span>
              {action === "inventory" && amount.buf !== "" && delta === 0 && <span className="muted"> · compte juste, rien à enregistrer</span>}
            </div>
            {action !== "inventory" && (
              <div className="field">
                <label>Motif</label>
                <div className="cashx-chips">
                  {def.reasons.map((r) => <button key={r} className={reason === r ? "active" : ""} onClick={() => setReason(r)}>{r}</button>)}
                </div>
                <input placeholder="Ou écrire un autre motif" value={reason} onChange={(e) => setReason(e.target.value)} style={{ marginTop: 8 }} />
              </div>
            )}
            <button
              className="primary big"
              disabled={!ready}
              onClick={async () => {
                setBusy(true);
                const ok = await onAdjust(action, delta, reason.trim());
                setBusy(false);
                if (ok) {
                  amount.setBuf("");
                  setAction(null);
                }
              }}
            >
              Enregistrer {def.title.toLowerCase()} ({delta > 0 ? "+" : ""}{fmtQty(delta)} {p.unit})
            </button>
          </div>
        )}

        <div>
          <h3 style={{ margin: "4px 0 6px" }}>Historique</h3>
          {moves === null ? (
            <p className="muted">Chargement…</p>
          ) : moves.length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>Aucun mouvement pour cet article.</p>
          ) : (
            <div className="cashx-list">
              {moves.slice(0, 40).map((m) => (
                <div key={m.id} className="cashx-row">
                  <span className={`cashx-ico ${m.qtyMilli >= 0 ? "in" : "out"}`}><Icon name={m.kind === "sale" ? "cart" : m.kind === "loss" ? "trash" : m.kind === "inventory" ? "check" : "box"} size={16} /></span>
                  <span className="grow">
                    <strong>{KIND_LABEL[m.kind] ?? m.kind}</strong>
                    <span className="muted small"> · {new Date(m.createdAt).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })} · {m.userName}{m.reason ? ` · ${m.reason}` : ""}</span>
                  </span>
                  <strong className={m.qtyMilli >= 0 ? "pos" : "neg"}>{m.qtyMilli > 0 ? "+" : ""}{fmtQty(m.qtyMilli)}</strong>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}

/* ---------- Inventaire rapide au scanner ---------- */

function QuickInventory({ onClose, onAdjust }: { onClose: () => void; onAdjust: (p: ProductView, kind: Action, qtyMilli: number, reason: string) => Promise<boolean> }) {
  const [code, setCode] = useState("");
  const [item, setItem] = useState<ProductView | null>(null);
  const [counted, setCounted] = useState("");
  const [msg, setMsg] = useState<{ kind: "error" | "info"; text: string } | null>(null);
  const [done, setDone] = useState<{ name: string; before: number; after: number; unit: string }[]>([]);
  const codeRef = useRef<HTMLInputElement>(null);
  const countRef = useRef<HTMLInputElement>(null);

  const find = async () => {
    const c = code.trim();
    if (!c) return;
    setMsg(null);
    try {
      const r = await get<{ product: ProductView }>(`/catalog/scan/${encodeURIComponent(c)}`);
      setItem(r.product);
      setCounted("");
      setTimeout(() => countRef.current?.focus(), 0);
    } catch (e) {
      if (e instanceof ApiError && e.code === "UNKNOWN_BARCODE") {
        const s = await get<{ products: ProductView[] }>(`/catalog/search?q=${encodeURIComponent(c)}&limit=2`).catch(() => ({ products: [] as ProductView[] }));
        if (s.products.length === 1) {
          setItem(s.products[0]!);
          setCounted("");
          setTimeout(() => countRef.current?.focus(), 0);
        } else setMsg({ kind: "error", text: s.products.length ? "Plusieurs articles correspondent : scannez le code-barres ou précisez le nom." : `Aucun article pour « ${c} ».` });
      } else setMsg({ kind: "error", text: describeError(e) });
    }
  };

  const save = async () => {
    if (!item) return;
    const n = Number(counted.replace(",", "."));
    if (!Number.isFinite(n) || n < 0 || counted.trim() === "") return;
    const target = Math.round(n * 1000);
    const before = item.stockMilli ?? 0;
    if (target !== before && !(await onAdjust(item, "inventory", target - before, "Inventaire"))) return;
    setDone((d) => [{ name: item.name, before, after: target, unit: item.unit }, ...d]);
    setItem(null);
    setCode("");
    setCounted("");
    setMsg({ kind: "info", text: target === before ? "Compte juste, rien à corriger." : "Enregistré. Scannez l'article suivant." });
    setTimeout(() => codeRef.current?.focus(), 0);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" style={{ width: "min(720px, 100%)" }} onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ marginBottom: 8 }}>
          <h2 className="grow" style={{ margin: 0 }}>Inventaire rapide</h2>
          <button className="ghost icon" onClick={onClose} aria-label="Fermer"><Icon name="close" size={20} /></button>
        </div>
        <p className="muted" style={{ marginTop: 0 }}>Scannez un article (ou tapez son nom), saisissez la quantité comptée en rayon, Entrée. Thunder enregistre l'écart.</p>
        <div className="row" style={{ flexWrap: "nowrap" }}>
          <input ref={codeRef} autoFocus placeholder="Code-barres ou nom" value={code} onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void find()} />
          <button onClick={() => void find()} disabled={!code.trim()}>Chercher</button>
        </div>
        {msg && <div className={`alert ${msg.kind}`} style={{ marginTop: 10 }}>{msg.text}</div>}
        {item && (
          <div className="stockx-quickitem">
            <div className="grow">
              <strong>{item.name}</strong>
              <div className="muted small">Stock enregistré : {fmtQty(item.stockMilli ?? 0)} {item.unit}</div>
            </div>
            <input ref={countRef} inputMode="decimal" placeholder="Compté" value={counted} onChange={(e) => setCounted(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void save()} style={{ maxWidth: 140, fontSize: "1.3em", textAlign: "center" }} />
            <button className="primary" disabled={counted.trim() === ""} onClick={() => void save()}>Valider</button>
          </div>
        )}
        {done.length > 0 && (
          <div className="cashx-list" style={{ marginTop: 12, maxHeight: 260, overflow: "auto" }}>
            {done.map((d, i) => (
              <div key={i} className="cashx-row">
                <span className="grow"><strong>{d.name}</strong></span>
                <span className="muted small">{fmtQty(d.before)} → {fmtQty(d.after)} {d.unit}</span>
                <span className={`badge ${d.after === d.before ? "ok" : "warn"}`}>{d.after === d.before ? "Juste" : `${d.after > d.before ? "+" : ""}${fmtQty(d.after - d.before)}`}</span>
              </div>
            ))}
          </div>
        )}
        <div className="row" style={{ marginTop: 12 }}>
          <span className="grow muted small">{done.length} article(s) compté(s)</span>
          <button className="primary big" onClick={onClose}>Terminer</button>
        </div>
      </div>
    </div>
  );
}
