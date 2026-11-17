import { useEffect, useState } from "react";
import { describeError, get, getText, post, type SaleView } from "../api.ts";
import { dateTime, money, newIdempotencyKey, qty as fmtQty, rangeFor } from "../format.ts";
import { useT } from "../i18n.ts";
import type { AppContextValue } from "../App.tsx";
import { ReceiptActions } from "./Pos.tsx";

export function Sales({ ctx }: { ctx: AppContextValue }) {
  const { t } = useT();
  const [preset, setPreset] = useState<"today" | "week" | "month">("today");
  const [q, setQ] = useState("");
  const [list, setList] = useState<SaleView[]>([]);
  const [selected, setSelected] = useState<SaleView | null>(null);
  const [receipt, setReceipt] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [returning, setReturning] = useState(false);
  const [retQty, setRetQty] = useState<Record<string, string>>({});
  const [retReason, setRetReason] = useState("");
  const [retMethod, setRetMethod] = useState("cash");

  const load = async () => {
    const r = rangeFor(preset);
    try {
      setList(await get<SaleView[]>(`/sales?from=${encodeURIComponent(r.from)}&to=${encodeURIComponent(r.to)}&q=${encodeURIComponent(q)}`));
      setError(null);
    } catch (e) {
      setError(describeError(e));
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preset, q]);

  const open = async (s: SaleView) => {
    setSelected(s);
    setReturning(false);
    setReceipt(await getText(`/sales/${s.id}/receipt`).catch(() => ""));
  };

  const doReturn = async () => {
    if (!selected) return;
    const lines = selected.lines
      .map((l) => ({ saleLineId: l.id, qtyMilli: Math.round(Number((retQty[l.id] ?? "0").replace(",", ".")) * 1000) }))
      .filter((l) => l.qtyMilli > 0);
    if (lines.length === 0) return setError("Indiquer au moins une quantité à retourner.");
    try {
      const r = await post<{ sale: SaleView }>("/sales/return", { idempotencyKey: newIdempotencyKey(), originalSaleId: selected.id, lines, refundMethod: retMethod, reason: retReason });
      setError(null);
      setReturning(false);
      setRetQty({});
      await load();
      await open(r.sale);
      await ctx.refreshSession();
    } catch (e) {
      setError(describeError(e));
    }
  };

  const cur = ctx.currency;
  return (
    <div className="screen two" style={{ height: "100%" }}>
      <div className="stack">
        <div className="row">
          {(["today", "week", "month"] as const).map((p) => (
            <button key={p} className={preset === p ? "primary" : ""} onClick={() => setPreset(p)}>{t(p)}</button>
          ))}
          <input placeholder="N° de ticket" value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 220 }} />
        </div>
        {error && <div className="alert error">{error}</div>}
        <div className="card" style={{ overflow: "auto" }}>
          <table>
            <thead><tr><th>N°</th><th>Date</th><th>Caissier</th><th>Type</th><th className="num">{t("total")}</th><th>Impr.</th></tr></thead>
            <tbody>
              {list.map((s) => (
                <tr key={s.id} onClick={() => void open(s)} style={{ cursor: "pointer", background: selected?.id === s.id ? "var(--surface-2)" : undefined }}>
                  <td>{s.number}</td><td>{dateTime(s.createdAt)}</td><td>{s.cashierName}</td>
                  <td>{s.kind === "return" ? <span className="badge warn">{t("returnSale")}</span> : "Vente"}</td>
                  <td className="num">{money(s.totals.totalMinor, cur)}</td>
                  <td><span className={`badge ${s.printStatus === "printed" ? "ok" : s.printStatus === "failed" ? "danger" : ""}`}>{s.printStatus}</span></td>
                </tr>
              ))}
              {list.length === 0 && <tr><td colSpan={6} className="muted">Aucun ticket sur la période.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
      <div className="stack">
        {selected && (
          <div className="card">
            <div className="row">
              <h2 className="grow">{selected.number}</h2>
              {ctx.can("sale.reprint") && <button onClick={() => void post(`/sales/${selected.id}/reprint`).then(() => setReceipt((r) => r)).then(() => ctx.refreshSession())}>{t("reprint")}</button>}
              {ctx.can("sale.return") && selected.kind === "sale" && <button className="danger" onClick={() => setReturning(!returning)}>{t("returnSale")}</button>}
            </div>
            {selected.originalNumber && <p className="muted">Réf. vente {selected.originalNumber} · {selected.reason}</p>}
            {returning ? (
              <div className="stack">
                <table>
                  <thead><tr><th>{t("product")}</th><th className="num">Vendu</th><th className="num">Déjà retourné</th><th className="num">{t("returnQty")}</th></tr></thead>
                  <tbody>
                    {selected.lines.map((l) => (
                      <tr key={l.id}>
                        <td>{l.label}</td><td className="num">{fmtQty(l.qtyMilli)}</td><td className="num">{fmtQty(l.returnedQtyMilli)}</td>
                        <td className="num"><input style={{ width: 90 }} value={retQty[l.id] ?? ""} onChange={(e) => setRetQty({ ...retQty, [l.id]: e.target.value })} disabled={l.qtyMilli - l.returnedQtyMilli <= 0} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div className="field"><label>{t("reason")}</label><input value={retReason} onChange={(e) => setRetReason(e.target.value)} /></div>
                <div className="field">
                  <label>{t("refundMethod")}</label>
                  <select value={retMethod} onChange={(e) => setRetMethod(e.target.value)}>
                    <option value="cash">{t("cashMethod")}</option><option value="card_terminal">{t("cardMethod")}</option><option value="mobile">{t("mobileMethod")}</option><option value="other">{t("otherMethod")}</option>
                  </select>
                </div>
                <button className="danger big" disabled={retReason.length < 2 || !ctx.session} onClick={() => void doReturn()}>{t("validate")} {t("returnSale")}</button>
                {!ctx.session && <div className="alert warn">{t("noSession")}</div>}
              </div>
            ) : (
              <ReceiptActions ctx={ctx} saleId={selected.id} text={receipt} />
            )}
          </div>
        )}
      </div>
    </div>
  );
}
