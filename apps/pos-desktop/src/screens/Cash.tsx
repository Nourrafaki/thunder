import { useCallback, useEffect, useMemo, useState } from "react";
import { describeError, get, post, type CashSessionView } from "../api.ts";
import { dateTime, methodLabel, money, time } from "../format.ts";
import { Icon, type IconName } from "../icons.tsx";
import type { AppContextValue } from "../App.tsx";
import { playDrawerSound } from "../sound.ts";
import { printViaDialog } from "../print.ts";

/*
 * Écran Caisse, pensé pour l'écran tactile :
 *   - en haut, l'état du tiroir (ouvert depuis, espèces attendues, ventes, encaissé par moyen) ;
 *   - quatre grandes actions : entrée, sortie, ouvrir le tiroir, clôturer ;
 *   - montants au pavé, motifs en un toucher ;
 *   - clôture guidée : comptage billet par billet (ou total direct), écart affiché avant de confirmer.
 * Le moteur reste l'autorité (droits, calcul de l'attendu et de l'écart, comptage à l'aveugle).
 */

type Panel = null | "in" | "out" | "drawer" | "close";

/** Billets et pièces par devise (montants en centimes), du plus grand au plus petit. */
const DENOMINATIONS: Record<string, { bills: number[]; coins: number[] }> = {
  MAD: { bills: [20000, 10000, 5000, 2000], coins: [1000, 500, 200, 100, 50, 20, 10] },
  EUR: { bills: [50000, 20000, 10000, 5000, 2000, 1000, 500], coins: [200, 100, 50, 20, 10, 5, 2, 1] },
  DEFAULT: { bills: [20000, 10000, 5000, 2000, 1000], coins: [500, 200, 100, 50, 20, 10] }
};

const IN_REASONS = ["Monnaie ajoutée", "Fond de caisse complété", "Remboursement d'avance"];
const OUT_REASONS = ["Dépôt en banque", "Achat fournisseur", "Petite dépense", "Retrait du gérant"];
const DRAWER_REASONS = ["Faire la monnaie", "Vérification", "Erreur de rendu"];

export function Cash({ ctx }: { ctx: AppContextValue }) {
  const [current, setCurrent] = useState<{ session: CashSessionView | null; expectedNow: number | null } | null>(null);
  const [history, setHistory] = useState<CashSessionView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [closed, setClosed] = useState<CashSessionView | null>(null);
  const [zFor, setZFor] = useState<string | null>(null);
  const canZ = ctx.can("cash.view_history");
  const cur = ctx.currency;

  const load = useCallback(async () => {
    try {
      setCurrent(await get("/cash/current"));
      if (ctx.can("cash.view_history")) setHistory(await get<CashSessionView[]>("/cash/history"));
      setError(null);
    } catch (e) {
      setError(describeError(e));
    }
  }, [ctx]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(id);
  }, [toast]);

  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setError(null);
    try {
      await fn();
      await load();
      await ctx.refreshSession();
      setPanel(null);
      if (ok) setToast(ok);
      return true;
    } catch (e) {
      setError(describeError(e));
      return false;
    }
  };

  if (!current) return <div className="screen">{error ? <div className="alert error">{error}</div> : <span className="muted">Chargement…</span>}</div>;
  const session = current.session;

  return (
    <div className="screen cashx">
      {error && <div className="alert error">{error}</div>}
      {toast && <div className="toast ok cashx-toast" onClick={() => setToast(null)}>{toast}</div>}

      {closed ? (
        <ClosedSummary s={closed} cur={cur} onDone={() => setClosed(null)} onZ={canZ ? () => setZFor(closed.id) : undefined} />
      ) : !session ? (
        <OpenCash ctx={ctx} last={history.find((h) => h.status === "closed") ?? null} onOpen={(openingMinor, blind) => run(() => post("/cash/open", { openingMinor, blind }), "Caisse ouverte.")} />
      ) : (
        <>
          <section className="cashx-hero card">
            <div className="cashx-hero-main">
              <span className="pill ok"><span className="pill-dot" /> Caisse ouverte</span>
              <div className="muted">
                Depuis {time(session.openedAt)} par {session.openedByName} · fond de caisse {money(session.figures.openingMinor, cur)}
              </div>
            </div>
            <div className="cashx-kpis">
              <div className="cashx-kpi big">
                <span className="label">Espèces attendues dans le tiroir</span>
                <strong>{current.expectedNow !== null ? money(current.expectedNow, cur) : "Comptage à l'aveugle"}</strong>
              </div>
              <div className="cashx-kpi">
                <span className="label">Ventes</span>
                <strong>{session.figures.salesCount}</strong>
                {session.figures.returnsCount > 0 && <span className="muted small">{session.figures.returnsCount} retour(s)</span>}
              </div>
              {session.figures.byMethod.map((m) => (
                <div key={m.method} className="cashx-kpi">
                  <span className="label">{methodLabel(m.method)}</span>
                  <strong>{money(m.grossMinor - m.refundsMinor, cur)}</strong>
                </div>
              ))}
            </div>
          </section>

          <section className="cashx-actions">
            {ctx.can("cash.movement") && (
              <>
                <ActionTile icon="banknote" title="Entrée d'espèces" sub="Ajouter de la monnaie" onClick={() => setPanel("in")} />
                <ActionTile icon="cash" title="Sortie d'espèces" sub="Dépôt, achat, dépense" onClick={() => setPanel("out")} />
                <ActionTile icon="receipt" title="Ouvrir le tiroir" sub="Sans vente, motif noté" onClick={() => setPanel("drawer")} />
              </>
            )}
            {canZ && <ActionTile icon="chart" title="Rapport X" sub="Chiffres en cours de journée" onClick={() => setZFor(session.id)} />}
            {ctx.can("cash.close") && <ActionTile icon="check" title="Clôturer la caisse" sub="Compter et fermer" tone="strong" onClick={() => setPanel("close")} />}
          </section>

          <section className="card">
            <h3 style={{ margin: "0 0 8px" }}>Mouvements de la session</h3>
            {session.movements.length === 0 ? (
              <p className="muted" style={{ margin: 0 }}>Aucune entrée ni sortie d'espèces depuis l'ouverture.</p>
            ) : (
              <div className="cashx-list">
                {session.movements.map((m) => (
                  <div key={m.id} className="cashx-row">
                    <span className={`cashx-ico ${m.kind}`}><Icon name={m.kind === "in" ? "banknote" : "cash"} size={18} /></span>
                    <span className="grow">
                      <strong>{m.reason}</strong>
                      <span className="muted small"> · {m.userName} · {time(m.createdAt)}</span>
                    </span>
                    <strong className={m.kind === "in" ? "pos" : "neg"}>{m.kind === "in" ? "+" : "−"}{money(m.amountMinor, cur)}</strong>
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}

      {history.length > 0 && (
        <section className="card">
          <h3 style={{ margin: "0 0 8px" }}>Clôtures précédentes</h3>
          <div className="cashx-list">
            {history
              .filter((h) => h.status === "closed")
              .slice(0, 15)
              .map((h) => (
                <div key={h.id} className="cashx-row">
                  <span className="grow">
                    <strong>{h.closedAt ? dateTime(h.closedAt) : ""}</strong>
                    <span className="muted small"> · ouverte par {h.openedByName}{h.closedByName ? `, fermée par ${h.closedByName}` : ""}</span>
                    {h.comment && <span className="muted small"> · « {h.comment} »</span>}
                  </span>
                  <span className="muted small">compté {h.countedMinor !== null ? money(h.countedMinor, cur) : "—"}</span>
                  {h.varianceMinor !== null && <span className={`badge ${h.varianceMinor === 0 ? "ok" : "warn"}`}>{h.varianceMinor === 0 ? "Juste" : `Écart ${money(h.varianceMinor, cur)}`}</span>}
                  {canZ && <button onClick={() => setZFor(h.id)}>Rapport Z</button>}
                </div>
              ))}
          </div>
        </section>
      )}

      {zFor && <ZDialog sessionId={zFor} onClose={() => setZFor(null)} />}
      {session && (panel === "in" || panel === "out") && (
        <MovementPanel
          kind={panel}
          cur={cur}
          onCancel={() => setPanel(null)}
          onSubmit={(amountMinor, reason) =>
            run(() => post("/cash/movement", { kind: panel, amountMinor, reason }), panel === "in" ? "Entrée d'espèces enregistrée." : "Sortie d'espèces enregistrée.")
          }
        />
      )}
      {session && panel === "drawer" && (
        <ReasonPanel title="Ouvrir le tiroir" hint="L'ouverture sans vente est enregistrée avec son motif." reasons={DRAWER_REASONS} action="Ouvrir le tiroir" onCancel={() => setPanel(null)} onSubmit={(reason) =>
            run(async () => {
              await post("/cash/drawer/open", { reason });
              playDrawerSound();
            }, "Tiroir ouvert.")
          } />
      )}
      {session && panel === "close" && (
        <ClosePanel
          cur={cur}
          expected={current.expectedNow}
          onCancel={() => setPanel(null)}
          onSubmit={async (countedMinor, comment) => {
            try {
              const r = await post<CashSessionView>("/cash/close", { countedMinor, comment });
              setPanel(null);
              setClosed(r);
              await load();
              await ctx.refreshSession();
            } catch (e) {
              setError(describeError(e));
            }
          }}
        />
      )}
    </div>
  );
}

function ActionTile({ icon, title, sub, tone, onClick }: { icon: IconName; title: string; sub: string; tone?: "strong"; onClick: () => void }) {
  return (
    <button className={`cashx-action${tone ? ` ${tone}` : ""}`} onClick={onClick}>
      <span className="cashx-action-ico"><Icon name={icon} size={26} /></span>
      <span className="cashx-action-title">{title}</span>
      <span className="cashx-action-sub">{sub}</span>
    </button>
  );
}

/* ---------- Saisie de montant au pavé ---------- */

function useAmount() {
  const [buf, setBuf] = useState("");
  const press = (k: string) =>
    setBuf((b) => {
      if (k === "del") return b.slice(0, -1);
      if (k === "C") return "";
      if (k === ",") return b.includes(".") ? b : (b || "0") + ".";
      const dot = b.indexOf(".");
      if (dot >= 0 && b.length - dot > 2) return b;
      if (b.replace(".", "").length >= 9) return b;
      return b === "0" ? k : b + k;
    });
  const minor = Math.round((buf === "" || buf === "." ? 0 : Number(buf)) * 100);
  return { buf, setBuf, press, minor };
}

function AmountPad({ press }: { press: (k: string) => void }) {
  return (
    <div className="numpad three">
      {["1", "2", "3", "4", "5", "6", "7", "8", "9", ",", "0"].map((k) => (
        <button key={k} onClick={() => press(k)}>{k}</button>
      ))}
      <button onClick={() => press("del")} aria-label="Effacer"><Icon name="backspace" size={22} /></button>
    </div>
  );
}

function Sheet({ title, onCancel, children, wide }: { title: string; onCancel: () => void; children: React.ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onCancel();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);
  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <div className="modal cashx-sheet" style={{ width: wide ? "min(860px, 100%)" : "min(520px, 100%)" }} onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ marginBottom: 12 }}>
          <h2 className="grow" style={{ margin: 0 }}>{title}</h2>
          <button className="ghost icon" onClick={onCancel} aria-label="Fermer"><Icon name="close" size={20} /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

function ReasonChips({ reasons, value, onPick }: { reasons: string[]; value: string; onPick: (r: string) => void }) {
  return (
    <div className="cashx-chips">
      {reasons.map((r) => (
        <button key={r} className={value === r ? "active" : ""} onClick={() => onPick(r)}>{r}</button>
      ))}
    </div>
  );
}

function MovementPanel({ kind, cur, onCancel, onSubmit }: { kind: "in" | "out"; cur: string; onCancel: () => void; onSubmit: (amountMinor: number, reason: string) => Promise<boolean> }) {
  const { press, minor } = useAmount();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const ok = minor > 0 && reason.trim().length >= 2 && !busy;
  return (
    <Sheet title={kind === "in" ? "Entrée d'espèces" : "Sortie d'espèces"} onCancel={onCancel}>
      <div className="stack">
        <div className="pay-display">{money(minor, cur)}</div>
        <AmountPad press={press} />
        <div className="field">
          <label>Motif</label>
          <ReasonChips reasons={kind === "in" ? IN_REASONS : OUT_REASONS} value={reason} onPick={setReason} />
          <input placeholder="Ou écrire un autre motif" value={reason} onChange={(e) => setReason(e.target.value)} style={{ marginTop: 8 }} />
        </div>
        <button
          className="primary big"
          disabled={!ok}
          onClick={async () => {
            setBusy(true);
            await onSubmit(minor, reason.trim());
            setBusy(false);
          }}
        >
          {kind === "in" ? `Ajouter ${money(minor, cur)}` : `Retirer ${money(minor, cur)}`}
        </button>
      </div>
    </Sheet>
  );
}

function ReasonPanel({ title, hint, reasons, action, onCancel, onSubmit }: { title: string; hint: string; reasons: string[]; action: string; onCancel: () => void; onSubmit: (reason: string) => Promise<boolean> }) {
  const [reason, setReason] = useState("");
  return (
    <Sheet title={title} onCancel={onCancel}>
      <div className="stack">
        <p className="muted" style={{ margin: 0 }}>{hint}</p>
        <ReasonChips reasons={reasons} value={reason} onPick={setReason} />
        <input placeholder="Ou écrire un autre motif" value={reason} onChange={(e) => setReason(e.target.value)} />
        <button className="primary big" disabled={reason.trim().length < 2} onClick={() => void onSubmit(reason.trim())}>{action}</button>
      </div>
    </Sheet>
  );
}

/* ---------- Ouverture ---------- */

function OpenCash({ ctx, last, onOpen }: { ctx: AppContextValue; last: CashSessionView | null; onOpen: (openingMinor: number, blind: boolean) => Promise<boolean> }) {
  const { press, minor, setBuf } = useAmount();
  const [blind, setBlind] = useState(false);
  const [busy, setBusy] = useState(false);
  const allowed = ctx.can("cash.open");
  return (
    <section className="cashx-open card">
      <div className="cashx-open-info">
        <span className="pill warn"><span className="pill-dot" /> Caisse fermée</span>
        <h2 style={{ margin: "10px 0 4px" }}>Ouvrir la caisse</h2>
        <p className="muted" style={{ margin: 0 }}>Comptez les espèces présentes dans le tiroir : c'est le fond de caisse.</p>
        {last && last.countedMinor !== null && (
          <button className="cashx-suggest" onClick={() => setBuf((last.countedMinor! / 100).toString())}>
            Reprendre le montant compté à la dernière clôture : <strong>{money(last.countedMinor, ctx.currency)}</strong>
          </button>
        )}
        {allowed && (
          <label className="row" style={{ marginTop: 12 }}>
            <input type="checkbox" checked={blind} onChange={(e) => setBlind(e.target.checked)} />
            Clôture à l'aveugle (le caissier ne voit pas le montant attendu)
          </label>
        )}
        {!allowed && <div className="alert warn" style={{ marginTop: 12 }}>Votre compte ne peut pas ouvrir la caisse : demandez à un responsable.</div>}
      </div>
      {allowed && (
        <div className="cashx-open-pad">
          <div className="pay-display">{money(minor, ctx.currency)}</div>
          <AmountPad press={press} />
          <button
            className="primary big"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              await onOpen(minor, blind);
              setBusy(false);
            }}
          >
            Ouvrir la caisse
          </button>
        </div>
      )}
    </section>
  );
}

/* ---------- Clôture guidée ---------- */

function ClosePanel({ cur, expected, onCancel, onSubmit }: { cur: string; expected: number | null; onCancel: () => void; onSubmit: (countedMinor: number, comment: string) => Promise<void> }) {
  const den = DENOMINATIONS[cur] ?? DENOMINATIONS.DEFAULT!;
  const [mode, setMode] = useState<"count" | "total">("count");
  const [counts, setCounts] = useState<Record<number, number>>({});
  const total = useAmount();
  const [step, setStep] = useState<"count" | "confirm">("count");
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);

  const countedFromNotes = useMemo(() => Object.entries(counts).reduce((a, [v, n]) => a + Number(v) * n, 0), [counts]);
  const counted = mode === "count" ? countedFromNotes : total.minor;
  const variance = expected !== null ? counted - expected : null;
  const setCount = (v: number, n: number) => setCounts((c) => ({ ...c, [v]: Math.max(0, Math.min(9999, n)) }));
  const label = (v: number) => (v >= 100 ? `${v / 100}` : `${(v / 100).toFixed(2).replace(".", ",")}`);

  return (
    <Sheet title="Clôturer la caisse" onCancel={onCancel} wide>
      {step === "count" ? (
        <div className="stack">
          <div className="segmented">
            <button className={mode === "count" ? "active" : ""} onClick={() => setMode("count")}>Compter billets et pièces</button>
            <button className={mode === "total" ? "active" : ""} onClick={() => setMode("total")}>Saisir le total</button>
          </div>
          {mode === "count" ? (
            <div className="cashx-count">
              {[{ title: "Billets", list: den.bills }, { title: "Pièces", list: den.coins }].map((g) => (
                <div key={g.title} className="cashx-count-col">
                  <div className="muted small" style={{ fontWeight: 600 }}>{g.title}</div>
                  {g.list.map((v) => {
                    const n = counts[v] ?? 0;
                    return (
                      <div key={v} className={`cashx-den${n ? " has" : ""}`}>
                        <span className="cashx-den-v">{label(v)}</span>
                        <button onClick={() => setCount(v, n - 1)} disabled={!n} aria-label={`Un ${label(v)} de moins`}>−</button>
                        <input inputMode="numeric" value={n || ""} placeholder="0" onChange={(e) => setCount(v, Number(e.target.value.replace(/\D/g, "")) || 0)} aria-label={`Nombre de ${label(v)}`} />
                        <button onClick={() => setCount(v, n + 1)} aria-label={`Un ${label(v)} de plus`}>+</button>
                        <span className="cashx-den-sum">{n ? money(v * n, cur) : ""}</span>
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          ) : (
            <div className="cashx-total">
              <div className="pay-display">{money(total.minor, cur)}</div>
              <AmountPad press={total.press} />
            </div>
          )}
          <div className="cashx-counted">
            <span>Total compté</span>
            <strong>{money(counted, cur)}</strong>
          </div>
          <button className="primary big" onClick={() => setStep("confirm")}>Voir le résultat</button>
        </div>
      ) : (
        <div className="stack">
          <div className="cashx-result">
            {expected !== null && (
              <div><span>Attendu</span><strong>{money(expected, cur)}</strong></div>
            )}
            <div><span>Compté</span><strong>{money(counted, cur)}</strong></div>
            {variance !== null && (
              <div className={variance === 0 ? "ok" : "warn"}>
                <span>Écart</span>
                <strong>{variance === 0 ? "Juste" : `${variance > 0 ? "+" : ""}${money(variance, cur)}`}</strong>
              </div>
            )}
          </div>
          {expected === null && <p className="muted" style={{ margin: 0 }}>Clôture à l'aveugle : l'écart sera calculé et enregistré à la confirmation.</p>}
          <div className="field">
            <label>{variance !== null && variance !== 0 ? "Explication de l'écart (recommandé)" : "Commentaire (facultatif)"}</label>
            <input value={comment} maxLength={500} onChange={(e) => setComment(e.target.value)} placeholder={variance ? "Ex. : erreur de rendu sur une vente" : ""} />
          </div>
          <div className="row">
            <button onClick={() => setStep("count")}>Recompter</button>
            <button
              className="primary big grow"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                await onSubmit(counted, comment.trim());
                setBusy(false);
              }}
            >
              Confirmer et fermer la caisse
            </button>
          </div>
        </div>
      )}
    </Sheet>
  );
}

function ClosedSummary({ s, cur, onDone, onZ }: { s: CashSessionView; cur: string; onDone: () => void; onZ?: () => void }) {
  const v = s.varianceMinor ?? 0;
  return (
    <section className="card cashx-closed">
      <div className={`rcsc-check${v === 0 ? "" : " warn"}`}><Icon name={v === 0 ? "check" : "alert"} size={40} strokeWidth={2.25} /></div>
      <h2 style={{ margin: 0 }}>Caisse clôturée</h2>
      <div className="cashx-result">
        <div><span>Attendu</span><strong>{money(s.expectedMinor ?? 0, cur)}</strong></div>
        <div><span>Compté</span><strong>{money(s.countedMinor ?? 0, cur)}</strong></div>
        <div className={v === 0 ? "ok" : "warn"}><span>Écart</span><strong>{v === 0 ? "Juste" : `${v > 0 ? "+" : ""}${money(v, cur)}`}</strong></div>
      </div>
      <p className="muted" style={{ margin: 0 }}>{s.figures.salesCount} vente(s) · fermée par {s.closedByName ?? "—"} · {s.closedAt ? dateTime(s.closedAt) : ""}</p>
      <div className="row" style={{ justifyContent: "center" }}>
        {onZ && (
          <button className="big" onClick={onZ}>
            <Icon name="printer" size={20} /> Rapport Z
          </button>
        )}
        <button className="primary big" onClick={onDone}>Terminé</button>
      </div>
    </section>
  );
}

/** Rapport Z (session clôturée) ou X (en cours) : aperçu papier, impression sur l'imprimante de tickets. */
function ZDialog({ sessionId, onClose }: { sessionId: string; onClose: () => void }) {
  const [data, setData] = useState<{ report: { kind: "Z" | "X"; number: number | null }; text: string } | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    get<{ report: { kind: "Z" | "X"; number: number | null }; text: string }>(`/cash/sessions/${sessionId}/z`)
      .then(setData)
      .catch((e) => setMsg({ kind: "error", text: describeError(e) }));
  }, [sessionId]);
  const print = async () => {
    if (!data) return;
    setBusy(true);
    try {
      await post(`/cash/sessions/${sessionId}/z/print`);
      setMsg({ kind: "ok", text: "Rapport imprimé." });
    } catch (e) {
      // Pas d'imprimante de tickets configurée : impression par la boîte de dialogue de Windows.
      if (e instanceof Error && /imprimante configurée/i.test(e.message)) {
        const r = await printViaDialog(data.text);
        setMsg({ kind: r.ok ? "ok" : "error", text: r.message });
      } else setMsg({ kind: "error", text: describeError(e) });
    } finally {
      setBusy(false);
    }
  };
  const title = data ? (data.report.kind === "Z" ? `Rapport Z n° ${String(data.report.number ?? 0).padStart(4, "0")}` : "Rapport X (en cours de journée)") : "Rapport";
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" style={{ width: "min(560px, 100%)" }} onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ marginBottom: 10 }}>
          <h2 className="grow" style={{ margin: 0 }}>{title}</h2>
          <button className="ghost icon" onClick={onClose} aria-label="Fermer"><Icon name="close" size={20} /></button>
        </div>
        {msg && <div className={`alert ${msg.kind}`} style={{ marginBottom: 10 }}>{msg.text}</div>}
        {data ? <div className="receipt zreport">{data.text}</div> : !msg && <p className="muted">Chargement…</p>}
        <div className="row" style={{ marginTop: 12 }}>
          <button onClick={onClose}>Fermer</button>
          <button className="primary big grow" disabled={!data || busy} onClick={() => void print()}>
            <Icon name="printer" size={20} /> {busy ? "Impression…" : "Imprimer"}
          </button>
        </div>
      </div>
    </div>
  );
}
