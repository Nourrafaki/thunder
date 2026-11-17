import { useEffect, useState } from "react";
import { describeError, get, post, type StockLevelView } from "../api.ts";
import { qty as fmtQty } from "../format.ts";
import { useT } from "../i18n.ts";
import type { AppContextValue } from "../App.tsx";

export function Stock({ ctx }: { ctx: AppContextValue }) {
  const { t } = useT();
  const [levels, setLevels] = useState<StockLevelView[]>([]);
  const [low, setLow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState<StockLevelView | null>(null);
  const [qty, setQty] = useState("");
  const [kind, setKind] = useState("receipt");
  const [reason, setReason] = useState("");
  const [moves, setMoves] = useState<{ id: string; qtyMilli: number; kind: string; reason: string | null; userName: string; createdAt: string }[]>([]);

  const load = async () => {
    try {
      setLevels(await get<StockLevelView[]>(`/stock/levels?low=${low ? 1 : 0}`));
      setError(null);
    } catch (e) {
      setError(describeError(e));
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [low]);

  const select = async (l: StockLevelView) => {
    setSel(l);
    setMoves(await get<typeof moves>(`/stock/movements/${l.productId}`).catch(() => []));
  };

  const adjust = async () => {
    if (!sel) return;
    const n = Number(qty.replace(",", "."));
    if (!Number.isFinite(n) || n === 0) return setError("Quantité invalide.");
    const signed = kind === "loss" ? -Math.abs(n) : n;
    try {
      await post("/stock/adjust", { productId: sel.productId, qtyMilli: Math.round(signed * 1000), kind, reason });
      setQty("");
      setReason("");
      await load();
      await select({ ...sel });
    } catch (e) {
      setError(describeError(e));
    }
  };

  return (
    <div className="screen two" style={{ height: "100%" }}>
      <div className="stack">
        <label className="row"><input type="checkbox" style={{ width: "auto", minHeight: 0 }} checked={low} onChange={(e) => setLow(e.target.checked)} /> {t("lowOnly")}</label>
        {error && <div className="alert error">{error}</div>}
        <div className="card" style={{ overflow: "auto" }}>
          <table>
            <thead><tr><th>{t("product")}</th><th>Réf.</th><th className="num">{t("level")}</th><th className="num">{t("threshold")}</th></tr></thead>
            <tbody>
              {levels.map((l) => (
                <tr key={l.productId} onClick={() => void select(l)} style={{ cursor: "pointer" }}>
                  <td>{l.name}</td><td className="muted">{l.sku}</td>
                  <td className="num"><span className={`badge ${l.belowThreshold ? "warn" : "ok"}`}>{fmtQty(l.qtyMilli)} {l.unit}</span></td>
                  <td className="num">{l.thresholdMilli !== null ? fmtQty(l.thresholdMilli) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {sel && (
        <div className="stack">
          {ctx.can("stock.adjust") && (
            <div className="card">
              <h3>{t("adjust")} — {sel.name}</h3>
              <div className="two">
                <div className="field">
                  <label>Type</label>
                  <select value={kind} onChange={(e) => setKind(e.target.value)}>
                    <option value="receipt">Réception (+)</option><option value="correction">Correction (±)</option><option value="loss">Perte (−)</option><option value="inventory">Inventaire (±)</option>
                  </select>
                </div>
                <div className="field"><label>{t("qty")}</label><input inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} /></div>
              </div>
              <div className="field"><label>{t("reason")}</label><input value={reason} onChange={(e) => setReason(e.target.value)} /></div>
              <button className="primary" disabled={reason.length < 2} onClick={() => void adjust()}>{t("validate")}</button>
            </div>
          )}
          <div className="card">
            <h3>Mouvements</h3>
            <table>
              <thead><tr><th>Date</th><th>Type</th><th className="num">{t("qty")}</th><th>{t("reason")}</th><th>{t("by")}</th></tr></thead>
              <tbody>{moves.map((m) => <tr key={m.id}><td>{new Date(m.createdAt).toLocaleString("fr-FR")}</td><td>{m.kind}</td><td className="num">{m.qtyMilli > 0 ? "+" : ""}{fmtQty(m.qtyMilli)}</td><td>{m.reason}</td><td>{m.userName}</td></tr>)}</tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
