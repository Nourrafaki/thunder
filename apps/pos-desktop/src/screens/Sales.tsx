import { useCallback, useEffect, useMemo, useState } from "react";
import { describeError, get, getText, post, type SaleView } from "../api.ts";
import { methodLabel, money, newIdempotencyKey, qty as fmtQty, rangeFor, time } from "../format.ts";
import { Icon, type IconName } from "../icons.tsx";
import type { AppContextValue } from "../App.tsx";
import { ReceiptActions } from "./Pos.tsx";

/*
 * Tickets, pensé pour l'écran tactile : période et filtres en un toucher, recherche par numéro, totaux de la
 * période, liste groupée par jour, ticket affiché comme sur papier avec impression / duplicata, et retour guidé
 * (quantités au + / −, « tout retourner », motif et moyen de remboursement en un toucher, montant estimé).
 * Le moteur reste l'autorité (droits, quantités retournables, montants, idempotence).
 */

type Preset = "today" | "week" | "month";
type Filter = "all" | "sale" | "return" | "failed";

const RETURN_REASONS = ["Article défectueux", "Erreur de caisse", "Le client a changé d'avis", "Mauvaise taille / variante"];
const METHODS: { k: string; label: string; icon: IconName }[] = [
  { k: "cash", label: "Espèces", icon: "banknote" },
  { k: "card_terminal", label: "Carte (TPE)", icon: "card" },
  { k: "mobile", label: "Mobile", icon: "phone" },
  { k: "other", label: "Autre", icon: "receipt" }
];

const dayLabel = (iso: string) => {
  const d = new Date(iso);
  const today = new Date();
  const y = new Date();
  y.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Aujourd'hui";
  if (d.toDateString() === y.toDateString()) return "Hier";
  return d.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
};

export function Sales({ ctx }: { ctx: AppContextValue }) {
  const [preset, setPreset] = useState<Preset>("today");
  const [filter, setFilter] = useState<Filter>("all");
  const [q, setQ] = useState("");
  const [list, setList] = useState<SaleView[]>([]);
  const [selected, setSelected] = useState<SaleView | null>(null);
  const [receipt, setReceipt] = useState("");
  const [returning, setReturning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const cur = ctx.currency;

  const load = useCallback(async () => {
    const r = rangeFor(preset);
    try {
      setList(await get<SaleView[]>(`/sales?from=${encodeURIComponent(r.from)}&to=${encodeURIComponent(r.to)}&q=${encodeURIComponent(q.trim())}&limit=500`));
      setError(null);
    } catch (e) {
      setError(describeError(e));
    }
  }, [preset, q]);
  useEffect(() => {
    const id = setTimeout(() => void load(), q ? 200 : 0);
    return () => clearTimeout(id);
  }, [load, q]);
  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 3000);
    return () => clearTimeout(id);
  }, [toast]);

  const open = async (s: SaleView) => {
    setSelected(s);
    setReturning(false);
    setReceipt("");
    setReceipt(await getText(`/sales/${s.id}/receipt`).catch(() => ""));
  };

  const stats = useMemo(() => {
    const sales = list.filter((s) => s.kind === "sale" && s.status === "completed");
    const returns = list.filter((s) => s.kind === "return");
    return {
      count: sales.length,
      total: sales.reduce((a, s) => a + s.totals.totalMinor, 0),
      returns: returns.reduce((a, s) => a + Math.abs(s.totals.totalMinor), 0),
      returnCount: returns.length,
      failed: list.filter((s) => s.printStatus === "failed").length
    };
  }, [list]);

  const shown = useMemo(
    () =>
      list.filter((s) => (filter === "all" ? true : filter === "failed" ? s.printStatus === "failed" : s.kind === filter)),
    [list, filter]
  );
  const groups = useMemo(() => {
    const out: { day: string; items: SaleView[] }[] = [];
    for (const s of shown) {
      const day = dayLabel(s.createdAt);
      const last = out[out.length - 1];
      if (last && last.day === day) last.items.push(s);
      else out.push({ day, items: [s] });
    }
    return out;
  }, [shown]);

  const filters: [Filter, string, number][] = [
    ["all", "Tous", list.length],
    ["sale", "Ventes", stats.count],
    ["return", "Retours", stats.returnCount],
    ["failed", "Impression en échec", stats.failed]
  ];

  return (
    <div className={`screen catx${selected ? " with-panel" : ""}`}>
      <div className="catx-main">
        {toast && <div className="toast ok catx-toast" onClick={() => setToast(null)}>{toast}</div>}
        <div className="catx-top">
          <div className="segmented tickx-period">
            {([["today", "Aujourd'hui"], ["week", "7 jours"], ["month", "30 jours"]] as const).map(([k, l]) => (
              <button key={k} className={preset === k ? "active" : ""} onClick={() => setPreset(k)}>{l}</button>
            ))}
          </div>
          <div className="catx-search">
            <Icon name="search" size={20} />
            <input placeholder="N° de ticket (ex. 000123)" value={q} onChange={(e) => setQ(e.target.value)} inputMode="numeric" />
            {q && <button className="ghost icon" onClick={() => setQ("")} aria-label="Effacer"><Icon name="close" size={18} /></button>}
          </div>
        </div>

        <div className="stockx-kpis tickx-kpis">
          <div className="cashx-kpi"><span className="label">Tickets de vente</span><strong>{stats.count}</strong></div>
          <div className="cashx-kpi"><span className="label">Total vendu</span><strong>{money(stats.total, cur)}</strong></div>
          <div className="cashx-kpi"><span className="label">Retours</span><strong>{stats.returns ? `−${money(stats.returns, cur)}` : money(0, cur)}</strong></div>
        </div>

        <div className="catx-filters">
          {filters.map(([k, l, n]) => (
            <button key={k} className={`${filter === k ? "active" : ""}${k === "failed" && n > 0 ? " warn-out" : ""}`} onClick={() => setFilter(k)}>
              {l} <span className="count">{n}</span>
            </button>
          ))}
        </div>

        {error && <div className="alert error" onClick={() => setError(null)}>{error}</div>}

        <div className="catx-list card">
          {groups.map((g) => (
            <div key={g.day}>
              <div className="catx-head muted small tickx-day">{g.day}</div>
              {g.items.map((s) => {
                const ret = s.kind === "return";
                const items = s.lines.reduce((a, l) => a + Math.abs(l.qtyMilli), 0);
                return (
                  <button key={s.id} className={`tickx-row${selected?.id === s.id ? " selected" : ""}${ret ? " ret" : ""}`} onClick={() => void open(s)}>
                    <span className="tickx-time">{time(s.createdAt)}</span>
                    <span className="tickx-main">
                      <span className="tickx-num">
                        {s.number}
                        {ret && <span className="badge warn">Retour</span>}
                        {s.status === "voided" && <span className="badge danger">Annulé</span>}
                        {s.printStatus === "failed" && <span className="badge danger">Non imprimé</span>}
                      </span>
                      <span className="muted small">
                        {s.cashierName} · {fmtQty(items)} article(s) · {s.payments.map((p) => methodLabel(p.method)).join(" + ") || "—"}
                        {ret && s.originalNumber ? ` · ticket ${s.originalNumber}` : ""}
                      </span>
                    </span>
                    <span className={`tickx-total${ret ? " neg" : ""}`}>{money(s.totals.totalMinor, cur)}</span>
                  </button>
                );
              })}
            </div>
          ))}
          {shown.length === 0 && <p className="muted" style={{ padding: 16, margin: 0 }}>{q ? "Aucun ticket avec ce numéro sur la période." : "Aucun ticket sur la période."}</p>}
        </div>
      </div>

      {selected && (
        <aside className="catx-panel card">
          <div className="row">
            <div className="grow">
              <h2 style={{ margin: 0 }}>Ticket {selected.number}</h2>
              <div className="muted small">
                {new Date(selected.createdAt).toLocaleString("fr-FR", { dateStyle: "medium", timeStyle: "short" })} · {selected.cashierName}
              </div>
            </div>
            <button className="ghost icon" onClick={() => setSelected(null)} aria-label="Fermer"><Icon name="close" size={20} /></button>
          </div>
          {selected.originalNumber && <div className="alert info">Retour du ticket {selected.originalNumber}{selected.reason ? ` · motif : ${selected.reason}` : ""}</div>}

          {returning ? (
            <ReturnForm
              ctx={ctx}
              sale={selected}
              onCancel={() => setReturning(false)}
              onDone={async (r) => {
                setReturning(false);
                setToast(`Retour enregistré : ${money(Math.abs(r.totals.totalMinor), cur)} remboursés.`);
                await load();
                await open(r);
                await ctx.refreshSession();
              }}
            />
          ) : (
            <div className="catx-panel-body">
              {selected.kind === "sale" && ctx.can("sale.return") && selected.status === "completed" && (
                <button className="tickx-return" onClick={() => setReturning(true)}>
                  <Icon name="back" size={20} /> Retour / remboursement
                </button>
              )}
              <div className="tickx-paper">
                {receipt ? <ReceiptActions ctx={ctx} saleId={selected.id} text={receipt} onPrinted={() => void load()} /> : <p className="muted">Chargement du ticket…</p>}
              </div>
            </div>
          )}
        </aside>
      )}
    </div>
  );
}

function ReturnForm({ ctx, sale, onCancel, onDone }: { ctx: AppContextValue; sale: SaleView; onCancel: () => void; onDone: (r: SaleView) => Promise<void> }) {
  const [qty, setQty] = useState<Record<string, number>>({});
  const [reason, setReason] = useState("");
  const [method, setMethod] = useState(sale.payments[0]?.method && METHODS.some((m) => m.k === sale.payments[0]!.method) ? sale.payments[0]!.method : "cash");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [key] = useState(newIdempotencyKey);
  const cur = ctx.currency;

  const left = (l: SaleView["lines"][number]) => Math.max(0, Math.abs(l.qtyMilli) - Math.abs(l.returnedQtyMilli));
  const step = (l: SaleView["lines"][number]) => (l.qtyMilli % 1000 === 0 ? 1000 : Math.min(left(l), 1000) || 1);
  const set = (id: string, v: number, max: number) => setQty((x) => ({ ...x, [id]: Math.max(0, Math.min(max, v)) }));
  const estimate = sale.lines.reduce((a, l) => a + (l.qtyMilli ? Math.round((l.netMinor * (qty[l.id] ?? 0)) / l.qtyMilli) : 0), 0);
  const any = Object.values(qty).some((v) => v > 0);

  const submit = async () => {
    const lines = sale.lines.map((l) => ({ saleLineId: l.id, qtyMilli: qty[l.id] ?? 0 })).filter((l) => l.qtyMilli > 0);
    setBusy(true);
    setError(null);
    try {
      const r = await post<{ sale: SaleView }>("/sales/return", { idempotencyKey: key, originalSaleId: sale.id, lines, refundMethod: method, reason: reason.trim() });
      await onDone(r.sale);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="catx-panel-body">
      <div className="row">
        <h3 className="grow" style={{ margin: 0 }}>Articles à retourner</h3>
        <button className="ghost" onClick={() => setQty(Object.fromEntries(sale.lines.map((l) => [l.id, left(l)])))}>Tout retourner</button>
      </div>
      {error && <div className="alert error">{error}</div>}
      {!ctx.session && <div className="alert warn">La caisse est fermée : ouvrez-la pour enregistrer un remboursement.</div>}
      <div className="cashx-list">
        {sale.lines.map((l) => {
          const max = left(l);
          const v = qty[l.id] ?? 0;
          return (
            <div key={l.id} className={`tickx-retline${v ? " on" : ""}`}>
              <span className="grow">
                <strong>{l.label}</strong>
                <span className="muted small">
                  {" "}· vendu {fmtQty(Math.abs(l.qtyMilli))}
                  {Math.abs(l.returnedQtyMilli) > 0 ? ` · déjà retourné ${fmtQty(Math.abs(l.returnedQtyMilli))}` : ""}
                </span>
              </span>
              {max > 0 ? (
                <span className="tickx-stepper">
                  <button onClick={() => set(l.id, v - step(l), max)} disabled={v <= 0} aria-label="Un de moins">−</button>
                  <span>{fmtQty(v)}</span>
                  <button onClick={() => set(l.id, v + step(l), max)} disabled={v >= max} aria-label="Un de plus">+</button>
                </span>
              ) : (
                <span className="badge plain">Déjà retourné</span>
              )}
            </div>
          );
        })}
      </div>

      <div className="field">
        <label>Motif</label>
        <div className="cashx-chips">
          {RETURN_REASONS.map((r) => <button key={r} className={reason === r ? "active" : ""} onClick={() => setReason(r)}>{r}</button>)}
        </div>
        <input placeholder="Ou écrire un autre motif" value={reason} onChange={(e) => setReason(e.target.value)} style={{ marginTop: 8 }} />
      </div>

      <div className="field">
        <label>Rembourser en</label>
        <div className="tickx-methods">
          {METHODS.map((m) => (
            <button key={m.k} className={method === m.k ? "active" : ""} onClick={() => setMethod(m.k)}>
              <Icon name={m.icon} size={20} /> {m.label}
            </button>
          ))}
        </div>
      </div>

      <div className="cashx-counted">
        <span>À rembourser (estimation)</span>
        <strong>{money(estimate, cur)}</strong>
      </div>
      <div className="row" style={{ flexWrap: "nowrap" }}>
        <button onClick={onCancel}>Annuler</button>
        <button className="danger big grow" disabled={!any || reason.trim().length < 2 || !ctx.session || busy} onClick={() => void submit()}>
          {busy ? "Enregistrement…" : `Rembourser ${money(estimate, cur)}`}
        </button>
      </div>
      <p className="muted small" style={{ margin: 0 }}>Le montant exact (remises et taxes comprises) est calculé par Thunder ; le stock est remis à jour automatiquement.</p>
    </div>
  );
}
