import { useEffect, useState } from "react";
import { describeError, get, post, type CashSessionView } from "../api.ts";
import { dateTime, money, parseMoney, methodLabel } from "../format.ts";
import { useT } from "../i18n.ts";
import type { AppContextValue } from "../App.tsx";

export function Cash({ ctx }: { ctx: AppContextValue }) {
  const { t } = useT();
  const [current, setCurrent] = useState<{ session: CashSessionView | null; expectedNow: number | null } | null>(null);
  const [history, setHistory] = useState<CashSessionView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState("");
  const [blind, setBlind] = useState(false);
  const [mvAmount, setMvAmount] = useState("");
  const [mvReason, setMvReason] = useState("");
  const [counted, setCounted] = useState("");
  const [comment, setComment] = useState("");
  const [closed, setClosed] = useState<CashSessionView | null>(null);

  const load = async () => {
    try {
      setCurrent(await get("/cash/current"));
      if (ctx.can("cash.view_history")) setHistory(await get<CashSessionView[]>("/cash/history"));
      setError(null);
    } catch (e) {
      setError(describeError(e));
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      await load();
      await ctx.refreshSession();
    } catch (e) {
      setError(describeError(e));
    }
  };

  const session = current?.session ?? null;
  const cur = ctx.currency;

  return (
    <div className="screen stack">
      {error && <div className="alert error">{error}</div>}
      {closed && (
        <div className={`alert ${closed.varianceMinor === 0 ? "ok" : "warn"}`}>
          Session clôturée. {t("expected")} {money(closed.expectedMinor ?? 0, cur)} · {t("counted")} {money(closed.countedMinor ?? 0, cur)} · {t("variance")} <strong>{money(closed.varianceMinor ?? 0, cur)}</strong>
          <button className="ghost" style={{ marginInlineStart: 10 }} onClick={() => setClosed(null)}>OK</button>
        </div>
      )}
      {!session ? (
        <div className="card" style={{ maxWidth: 520 }}>
          <h2>{t("openSession")}</h2>
          {!ctx.can("cash.open") && <div className="alert warn">Vous n'avez pas le droit d'ouvrir la caisse.</div>}
          <div className="field"><label>{t("opening")} ({cur})</label><input inputMode="decimal" value={opening} onChange={(e) => setOpening(e.target.value)} placeholder="500,00" /></div>
          <label className="row"><input type="checkbox" style={{ width: "auto", minHeight: 0 }} checked={blind} onChange={(e) => setBlind(e.target.checked)} /> {t("blind")}</label>
          <button className="primary big" style={{ marginTop: 10 }} disabled={!ctx.can("cash.open") || parseMoney(opening) === null} onClick={() => void run(() => post("/cash/open", { openingMinor: parseMoney(opening), blind }))}>
            {t("openSession")}
          </button>
        </div>
      ) : (
        <div className="two">
          <div className="card">
            <h2>{t("sessionOpen")}</h2>
            <p className="muted">{t("by")} {session.openedByName} · {dateTime(session.openedAt)}</p>
            <table>
              <tbody>
                <tr><td>{t("opening")}</td><td className="num">{money(session.figures.openingMinor, cur)}</td></tr>
                <tr><td>Ventes espèces</td><td className="num">{money(session.figures.cashSalesMinor, cur)}</td></tr>
                <tr><td>Entrées</td><td className="num">{money(session.figures.cashInMinor, cur)}</td></tr>
                <tr><td>Remboursements espèces</td><td className="num">−{money(session.figures.cashRefundsMinor, cur)}</td></tr>
                <tr><td>Sorties</td><td className="num">−{money(session.figures.cashOutMinor, cur)}</td></tr>
                {current?.expectedNow !== null && current?.expectedNow !== undefined && (
                  <tr><th>{t("expected")}</th><th className="num">{money(current.expectedNow, cur)}</th></tr>
                )}
                <tr><td>{t("salesCount")} / {t("returnsCount")}</td><td className="num">{session.figures.salesCount} / {session.figures.returnsCount}</td></tr>
              </tbody>
            </table>
            <h3 style={{ marginTop: 14 }}>{t("byMethod")}</h3>
            <table>
              <tbody>
                {session.figures.byMethod.map((m) => (
                  <tr key={m.method}><td>{methodLabel(m.method)}</td><td className="num">{money(m.grossMinor - m.refundsMinor, cur)}</td></tr>
                ))}
              </tbody>
            </table>
            {session.movements.length > 0 && (
              <>
                <h3 style={{ marginTop: 14 }}>Mouvements</h3>
                <table>
                  <tbody>
                    {session.movements.map((m) => (
                      <tr key={m.id}><td>{m.kind === "in" ? t("movementIn") : t("movementOut")}</td><td>{m.reason}</td><td>{m.userName}</td><td className="num">{m.kind === "in" ? "" : "−"}{money(m.amountMinor, cur)}</td></tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
          </div>
          <div className="stack">
            {ctx.can("cash.movement") && (
              <div className="card">
                <h3>{t("movementIn")} / {t("movementOut")}</h3>
                <div className="field"><label>Montant ({cur})</label><input inputMode="decimal" value={mvAmount} onChange={(e) => setMvAmount(e.target.value)} /></div>
                <div className="field"><label>{t("reason")}</label><input value={mvReason} onChange={(e) => setMvReason(e.target.value)} /></div>
                <div className="row">
                  <button disabled={mvReason.length < 2} title="Ouvre le tiroir sans vente ; le motif est journalisé" onClick={() => void run(() => post("/cash/drawer/open", { reason: mvReason }))}>{t("openDrawer")}</button>
                  <button disabled={parseMoney(mvAmount) === null || mvReason.length < 2} onClick={() => void run(async () => { await post("/cash/movement", { kind: "in", amountMinor: parseMoney(mvAmount), reason: mvReason }); setMvAmount(""); setMvReason(""); })}>{t("movementIn")}</button>
                  <button disabled={parseMoney(mvAmount) === null || mvReason.length < 2} onClick={() => void run(async () => { await post("/cash/movement", { kind: "out", amountMinor: parseMoney(mvAmount), reason: mvReason }); setMvAmount(""); setMvReason(""); })}>{t("movementOut")}</button>
                </div>
              </div>
            )}
            {ctx.can("cash.close") && (
              <div className="card">
                <h3>{t("closeSession")}</h3>
                <div className="field"><label>{t("counted")} ({cur})</label><input inputMode="decimal" value={counted} onChange={(e) => setCounted(e.target.value)} /></div>
                <div className="field"><label>{t("comment")}</label><input value={comment} onChange={(e) => setComment(e.target.value)} /></div>
                <button className="danger big" disabled={parseMoney(counted) === null} onClick={() => void run(async () => { const r = await post<CashSessionView>("/cash/close", { countedMinor: parseMoney(counted), comment }); setClosed(r); setCounted(""); setComment(""); })}>{t("closeSession")}</button>
              </div>
            )}
          </div>
        </div>
      )}
      {history.length > 0 && (
        <div className="card">
          <h3>{t("sessionHistory")}</h3>
          <table>
            <thead><tr><th>Ouverture</th><th>{t("by")}</th><th>{t("closedAt")}</th><th className="num">{t("expected")}</th><th className="num">{t("counted")}</th><th className="num">{t("variance")}</th><th>{t("comment")}</th></tr></thead>
            <tbody>
              {history.map((h) => (
                <tr key={h.id}>
                  <td>{dateTime(h.openedAt)}</td><td>{h.openedByName}</td><td>{h.closedAt ? dateTime(h.closedAt) : <span className="badge ok">ouverte</span>}</td>
                  <td className="num">{h.expectedMinor !== null ? money(h.expectedMinor, cur) : ""}</td><td className="num">{h.countedMinor !== null ? money(h.countedMinor, cur) : ""}</td>
                  <td className="num">{h.varianceMinor !== null ? <span className={`badge ${h.varianceMinor === 0 ? "ok" : "warn"}`}>{money(h.varianceMinor, cur)}</span> : ""}</td><td>{h.comment}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
