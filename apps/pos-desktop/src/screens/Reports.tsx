import { useEffect, useState } from "react";
import { describeError, get, type DailySummary, type EmployeeAmountsReport } from "../api.ts";
import { dateTime, money, qty as fmtQty, rangeFor, methodLabel } from "../format.ts";
import { useT } from "../i18n.ts";
import type { AppContextValue } from "../App.tsx";

export function Reports({ ctx }: { ctx: AppContextValue }) {
  const { t } = useT();
  const [preset, setPreset] = useState<"today" | "week" | "month">("today");
  const [employees, setEmployees] = useState<EmployeeAmountsReport | null>(null);
  const [summary, setSummary] = useState<DailySummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const canTeam = ctx.can("reports.team") || ctx.can("reports.all");

  useEffect(() => {
    const r = rangeFor(preset);
    const qs = `from=${encodeURIComponent(r.from)}&to=${encodeURIComponent(r.to)}`;
    setError(null);
    get<EmployeeAmountsReport>(`/reports/employees?${qs}`).then(setEmployees).catch((e) => setError(describeError(e)));
    if (canTeam) get<DailySummary>(`/reports/summary?${qs}`).then(setSummary).catch((e) => setError(describeError(e)));
  }, [preset, canTeam]);

  const cur = ctx.currency;
  const maxHour = Math.max(1, ...(summary?.byHour.map((h) => h.netMinor) ?? [1]));
  return (
    <div className="screen stack">
      <div className="row">
        {(["today", "week", "month"] as const).map((p) => (
          <button key={p} className={preset === p ? "primary" : ""} onClick={() => setPreset(p)}>{t(p)}</button>
        ))}
        {employees && <span className="muted">{t("dataAsOf")} {dateTime(employees.dataAsOf)} · HT/TTC explicites · retours déduits</span>}
      </div>
      {error && <div className="alert error">{error}</div>}
      {summary && (
        <>
          <div className="kpis">
            <div className="kpi"><div className="v">{money(summary.netRevenueMinor, cur)}</div><div className="l">Chiffre d'affaires net (TTC)</div></div>
            <div className="kpi"><div className="v">{summary.salesCount}</div><div className="l">{t("salesCount")}</div></div>
            <div className="kpi"><div className="v">{summary.returnsCount}</div><div className="l">{t("returnsCount")} ({money(summary.refundsMinor, cur)})</div></div>
            <div className="kpi"><div className="v">{money(summary.discountMinor, cur)}</div><div className="l">{t("discounts")}</div></div>
            <div className="kpi"><div className="v">{money(summary.taxMinor, cur)}</div><div className="l">Taxes</div></div>
          </div>
          <div className="two">
            <div className="card">
              <h3>{t("byMethod")}</h3>
              <table><tbody>{summary.byMethod.map((m) => <tr key={m.method}><td>{methodLabel(m.method)}</td><td className="num">{money(m.netMinor, cur)}</td></tr>)}</tbody></table>
              <h3 style={{ marginTop: 14 }}>{t("topProducts")}</h3>
              <table><tbody>{summary.topProducts.map((p) => <tr key={p.productId}><td>{p.label}</td><td className="num">{fmtQty(p.qtyMilli)}</td><td className="num">{money(p.netMinor, cur)}</td></tr>)}</tbody></table>
            </div>
            <div className="card">
              <h3>{t("byHour")}</h3>
              {summary.byHour.map((h) => (
                <div key={h.hour} className="row" style={{ marginBottom: 6 }}>
                  <span style={{ width: 48 }}>{String(h.hour).padStart(2, "0")}h</span>
                  <div className="grow"><div className="bar" style={{ width: `${(100 * h.netMinor) / maxHour}%` }} /></div>
                  <span className="num" style={{ width: 130, textAlign: "end" }}>{money(h.netMinor, cur)} ({h.salesCount})</span>
                </div>
              ))}
              {summary.byHour.length === 0 && <div className="muted">Aucune vente.</div>}
            </div>
          </div>
        </>
      )}
      {employees && (
        <div className="two">
          <div className="card">
            <h3>{t("employeeAmounts")} — {t("attributedRevenue")}</h3>
            <p className="muted">Ventes/prestations réalisées, après remises et retours. Ce n'est ni le bénéfice ni le salaire.</p>
            <table>
              <thead><tr><th>Employé</th><th className="num">Lignes</th><th className="num">TTC</th><th className="num">HT</th></tr></thead>
              <tbody>
                {employees.revenue.map((r) => (
                  <tr key={r.employeeId}><td>{r.employeeName}</td><td className="num">{r.lineCount}</td><td className="num">{money(r.inclTaxMinor, cur)}</td><td className="num">{money(r.exclTaxMinor, cur)}</td></tr>
                ))}
                {canTeam && <tr><th>Entreprise</th><th /><th className="num">{money(employees.companyRevenueInclTaxMinor, cur)}</th><th /></tr>}
              </tbody>
            </table>
          </div>
          <div className="card">
            <h3>{t("collections")} par caissier</h3>
            <p className="muted">Argent encaissé, distinct du chiffre d'affaires attribué et du solde du tiroir.</p>
            <table>
              <thead><tr><th>Caissier</th><th>Moyen</th><th className="num">{t("gross")}</th><th className="num">{t("refunds")}</th><th className="num">{t("net")}</th></tr></thead>
              <tbody>
                {employees.collections.map((c) => (
                  <tr key={c.cashierUserId + c.method}><td>{c.cashierName}</td><td>{methodLabel(c.method)}</td><td className="num">{money(c.grossMinor, cur)}</td><td className="num">{money(c.refundsMinor, cur)}</td><td className="num">{money(c.netMinor, cur)}</td></tr>
                ))}
                {canTeam && <tr><th>Entreprise</th><th /><th /><th /><th className="num">{money(employees.companyNetCollectionsMinor, cur)}</th></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
