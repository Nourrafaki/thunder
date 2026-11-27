import { Fragment, useCallback, useEffect, useState } from "react";
import { describeError, get, post } from "../api.ts";
import { dateTime } from "../format.ts";
import { Icon } from "../icons.tsx";
import type { AppContextValue } from "../App.tsx";

interface Run {
  id: string;
  kind: "auto" | "manual";
  target: "local" | "external";
  path: string | null;
  sizeBytes: number | null;
  status: "ok" | "failed" | "skipped";
  verified: boolean;
  error: string | null;
  startedAt: string;
}
interface Alert {
  level: "warn" | "danger";
  code: string;
  message: string;
}
interface Manifest {
  createdAt: string;
  tenantName: string;
  counts: { sales: number; products: number; users: number; cashSessions: number };
  lastSaleNumber: string | null;
  lastSaleAt: string | null;
}
interface Status {
  keyConfigured: boolean;
  keyId: string | null;
  keyStorage: "dpapi" | "file" | "memory";
  settings: { enabled: boolean; intervalMinutes: 15 | 30 | 60; externalPath: string | null };
  running: boolean;
  lastLocal: Run | null;
  lastExternalOk: Run | null;
  lastExternalAttempt: Run | null;
  external: { configured: boolean; present: boolean; label: string | null; freeBytes: number | null; path: string | null };
  local: { path: string; freeBytes: number | null; count: number };
  nextRunAt: string | null;
  pendingRestore: Manifest | null;
  alerts: Alert[];
}
interface ArchiveInfo {
  path: string;
  name: string;
  sizeBytes: number;
  createdAt: string;
  keyId: string;
  sameKey: boolean;
}

export function bytes(n: number | null): string {
  if (n === null) return "—";
  const u = ["o", "Ko", "Mo", "Go", "To"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 10 || i === 0 ? 0 : 1)} ${u[i]}`;
}

export function ago(iso: string | null): string {
  if (!iso) return "jamais";
  const min = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (min < 1) return "à l'instant";
  if (min < 60) return `il y a ${min} min`;
  const h = Math.round(min / 60);
  if (h < 48) return `il y a ${h} h`;
  return `il y a ${Math.round(h / 24)} j`;
}

/**
 * Paramètres > Sauvegardes : état de protection, clé de récupération, support externe,
 * fréquence, historique, vérification et restauration.
 */
export function Backups({ ctx }: { ctx: AppContextValue }) {
  const [st, setSt] = useState<Status | null>(null);
  const [history, setHistory] = useState<Run[]>([]);
  const [msg, setMsg] = useState<{ kind: "ok" | "error" | "info"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [keyFlow, setKeyFlow] = useState(false);
  const canRestore = ctx.can("backup.restore");

  const load = useCallback(async () => {
    try {
      const [s, h] = await Promise.all([get<Status>("/backup/status"), get<Run[]>("/backup/history")]);
      setSt(s);
      setHistory(h);
    } catch (e) {
      setMsg({ kind: "error", text: describeError(e) });
    }
  }, []);
  useEffect(() => {
    void load();
    const id = setInterval(() => void load(), 30_000);
    return () => clearInterval(id);
  }, [load]);

  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      if (ok) setMsg({ kind: "ok", text: ok });
    } catch (e) {
      setMsg({ kind: "error", text: describeError(e) });
    } finally {
      setBusy(false);
      await load();
      window.dispatchEvent(new Event("thunder:backup-changed"));
    }
  };

  if (!st) return <div className="card">{msg ? <div className={`alert ${msg.kind}`}>{msg.text}</div> : "Chargement…"}</div>;

  const danger = st.alerts.some((a) => a.level === "danger");
  const off = !st.settings.enabled;
  const level = off ? "off" : danger ? "danger" : st.alerts.length ? "warn" : "ok";
  const headline = off
    ? "Sauvegardes désactivées"
    : !st.keyConfigured
      ? "Données non protégées"
      : level === "ok"
        ? "Données protégées"
        : level === "warn"
          ? "Protection partielle"
          : "Action requise";

  const runNow = () =>
    act(async () => {
      const r = await post<{ local: Run; external: Run | null }>("/backup/run");
      if (r.local.status !== "ok") throw new Error(r.local.error ?? "sauvegarde non réalisée");
      setMsg({
        kind: r.external && r.external.status !== "ok" ? "error" : "ok",
        text:
          r.external === null
            ? "Sauvegarde locale réalisée et vérifiée. Aucun support externe configuré."
            : r.external.status === "ok"
              ? "Sauvegarde réalisée et vérifiée, sur ce poste et sur le support externe."
              : `Sauvegarde locale réalisée, mais copie externe non faite : ${r.external.error}`
      });
    });

  return (
    <div className="stack">
      {st.pendingRestore && (
        <div className="alert warn row">
          <span className="grow">
            <strong>Restauration prête</strong> : sauvegarde du {dateTime(st.pendingRestore.createdAt)} ({st.pendingRestore.counts.sales} ventes, dernier ticket {st.pendingRestore.lastSaleNumber ?? "—"}).
            Fermez puis relancez Thunder pour l'appliquer. La base actuelle sera conservée à côté.
          </span>
          {window.thunder?.restartApp && <button className="primary" onClick={() => void window.thunder!.restartApp!()}>Redémarrer Thunder</button>}
          {canRestore && <button onClick={() => void act(() => post("/backup/restore/cancel"), "Restauration annulée.")}>Annuler</button>}
        </div>
      )}

      <div className={`card status-hero ${level}`}>
        <div className="row" style={{ alignItems: "flex-start" }}>
          <span className={`hero-icon ${level}`}>
            <Icon name={off ? "pause" : level === "ok" ? "check" : "alert"} size={26} />
          </span>
          <div className="grow">
            <h2 style={{ margin: 0 }}>{headline}</h2>
            {off && (
              <p style={{ margin: "4px 0" }}>
                Aucune copie automatique n'est faite. En cas de panne, de vol ou de virus sur ce PC, l'historique des ventes serait perdu.
              </p>
            )}
            <div className="muted">
              Sur ce poste : {st.lastLocal?.status === "ok" ? ago(st.lastLocal.startedAt) : "aucune sauvegarde"} · Support externe :{" "}
              {st.external.configured ? (st.lastExternalOk ? ago(st.lastExternalOk.startedAt) : "aucune copie") : "non configuré"}
              {st.nextRunAt && st.settings.enabled ? ` · Prochaine : ${new Date(st.nextRunAt).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}` : ""}
            </div>
          </div>
          {off && (
            <button className="primary" disabled={busy} onClick={() => void act(() => post("/backup/settings", { enabled: true }), "Sauvegardes activées.")}>
              Activer les sauvegardes
            </button>
          )}
          <button className={off ? "" : "primary"} disabled={busy || !st.keyConfigured} onClick={() => void runNow()}>
            {busy ? "Sauvegarde…" : "Sauvegarder maintenant"}
          </button>
        </div>
        {st.alerts.length > 0 && (
          <div className="stack" style={{ marginTop: 12, gap: 6 }}>
            {st.alerts.map((a) => (
              <div key={a.code} className={`alert ${a.level === "danger" ? "error" : "warn"}`}>{a.message}</div>
            ))}
          </div>
        )}
      </div>
      {msg && <div className={`alert ${msg.kind}`}>{msg.text}</div>}

      <div className="two" style={{ alignItems: "start" }}>
        <div className="stack">
          <div className="card stack">
            <div>
              <h3 style={{ margin: 0 }}>1. Clé de récupération</h3>
              <div className="muted small">Les sauvegardes sont chiffrées. Sans cette clé, personne ne peut les lire — ni restaurer sur un autre PC.</div>
            </div>
            {st.keyConfigured ? (
              <>
                <div className="row">
                  <span className="badge ok">Clé active</span>
                  <span className="muted small">Empreinte {st.keyId} · conservée sur ce poste {st.keyStorage === "dpapi" ? "protégée par Windows" : "(mode développement)"}</span>
                </div>
                <p className="muted small" style={{ margin: 0 }}>La clé notée sur papier reste indispensable pour restaurer sur un autre ordinateur.</p>
                {canRestore && (
                  <button className="ghost" style={{ alignSelf: "flex-start" }} onClick={() => setKeyFlow(true)}>
                    Remplacer la clé…
                  </button>
                )}
              </>
            ) : canRestore ? (
              <button className="primary" style={{ alignSelf: "flex-start" }} onClick={() => setKeyFlow(true)}>
                Créer la clé et activer les sauvegardes
              </button>
            ) : (
              <div className="alert warn">Seul le gérant peut créer la clé de récupération.</div>
            )}
          </div>

          <ExternalCard st={st} busy={busy} act={act} />

          <div className="card stack">
            <h3 style={{ margin: 0 }}>3. Fréquence</h3>
            <div className="row">
              <div className="segmented">
                {([15, 30, 60] as const).map((m) => (
                  <button key={m} className={st.settings.intervalMinutes === m ? "active" : ""} onClick={() => void act(() => post("/backup/settings", { intervalMinutes: m }))}>
                    Toutes les {m} min
                  </button>
                ))}
              </div>
              <label className="row">
                <input type="checkbox" checked={st.settings.enabled} onChange={(e) => void act(() => post("/backup/settings", { enabled: e.target.checked }))} />
                Sauvegardes automatiques
              </label>
            </div>
            <p className="muted small" style={{ margin: 0 }}>
              Perte maximale ≈ {st.settings.intervalMinutes} min si le support externe est branché en permanence. S'il n'est branché qu'une fois par jour, l'exposition peut atteindre une journée.
            </p>
          </div>
        </div>

        <div className="stack">
          <Archives canRestore={canRestore} busy={busy} act={act} onMessage={setMsg} externalPresent={st.external.present} />
          <div className="card stack">
            <h3 style={{ margin: 0 }}>Historique</h3>
            <div style={{ maxHeight: 320, overflow: "auto" }}>
              <table>
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Où</th>
                    <th>Type</th>
                    <th className="num">Taille</th>
                    <th>Résultat</th>
                  </tr>
                </thead>
                <tbody>
                  {history.map((h) => (
                    <tr key={h.id}>
                      <td className="small">{dateTime(h.startedAt)}</td>
                      <td>{h.target === "local" ? "Ce poste" : "Support externe"}</td>
                      <td className="muted small">{h.kind === "auto" ? "auto" : "manuelle"}</td>
                      <td className="num small">{bytes(h.sizeBytes)}</td>
                      <td>
                        {h.status === "ok" ? (
                          <span className="badge ok">{h.verified ? "vérifiée" : "ok"}</span>
                        ) : (
                          <span className={`badge ${h.status === "failed" ? "danger" : "warn"}`} title={h.error ?? ""}>
                            {h.status === "failed" ? "échec" : "non faite"}
                          </span>
                        )}
                        {h.error && <div className="muted small">{h.error}</div>}
                      </td>
                    </tr>
                  ))}
                  {history.length === 0 && (
                    <tr>
                      <td colSpan={5} className="muted">Aucune sauvegarde pour l'instant.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>

      {keyFlow && <KeyFlow replaces={st.keyConfigured} onClose={() => setKeyFlow(false)} onDone={async () => { setKeyFlow(false); await load(); window.dispatchEvent(new Event("thunder:backup-changed")); setMsg({ kind: "ok", text: "Clé enregistrée. Les sauvegardes chiffrées sont actives." }); }} />}
    </div>
  );
}

function ExternalCard({ st, busy, act }: { st: Status; busy: boolean; act: (fn: () => Promise<unknown>, ok?: string) => Promise<void> }) {
  const [path, setPath] = useState(st.external.path ?? "");
  const [label, setLabel] = useState("Disque A");
  return (
    <div className="card stack">
      <div>
        <h3 style={{ margin: 0 }}>2. Support externe</h3>
        <div className="muted small">Disque USB ou dossier NAS. Conseil : deux disques en alternance, dont un conservé hors du commerce.</div>
      </div>
      {st.external.configured && (
        <div className="row">
          {st.external.present ? <span className="badge ok">{st.external.label ?? "Branché"}</span> : <span className="badge danger">Absent</span>}
          <span className="muted small">
            {st.external.path} {st.external.present ? `· ${bytes(st.external.freeBytes)} libres` : "· brancher le disque préparé"}
          </span>
        </div>
      )}
      <div className="two">
        <div className="field">
          <label>Chemin du support</label>
          <input value={path} placeholder="E:\  ou  \\NAS\sauvegardes" onChange={(e) => setPath(e.target.value)} />
        </div>
        <div className="field">
          <label>Nom du disque</label>
          <input value={label} maxLength={40} onChange={(e) => setLabel(e.target.value)} />
        </div>
      </div>
      <div className="row">
        <button disabled={busy || !path.trim()} onClick={() => void act(() => post("/backup/external/prepare", { path: path.trim(), label }), `Support « ${label} » préparé. Les prochaines sauvegardes y seront copiées.`)}>
          Préparer ce support
        </button>
        {st.external.configured && (
          <button className="ghost" disabled={busy} onClick={() => void act(() => post("/backup/settings", { externalPath: null }), "Support externe retiré de la configuration (les fichiers déjà copiés restent sur le disque).")}>
            Ne plus utiliser
          </button>
        )}
      </div>
      <p className="muted small" style={{ margin: 0 }}>Pour la rotation, préparez chaque disque une fois : Thunder reconnaît automatiquement celui qui est branché.</p>
    </div>
  );
}

function Archives({ canRestore, busy, act, onMessage, externalPresent }: { canRestore: boolean; busy: boolean; act: (fn: () => Promise<unknown>, ok?: string) => Promise<void>; onMessage: (m: { kind: "ok" | "error" | "info"; text: string } | null) => void; externalPresent: boolean }) {
  const [target, setTarget] = useState<"local" | "external">("local");
  const [list, setList] = useState<ArchiveInfo[]>([]);
  const [selected, setSelected] = useState<ArchiveInfo | null>(null);
  const [mode, setMode] = useState<"verify" | "restore" | null>(null);
  const [key, setKey] = useState("");
  const [confirm, setConfirm] = useState("");
  const [report, setReport] = useState<Manifest | null>(null);

  useEffect(() => {
    get<ArchiveInfo[]>(`/backup/archives?target=${target}`).then(setList).catch(() => setList([]));
  }, [target, busy]);

  const verify = () =>
    act(async () => {
      const r = await post<{ manifest: Manifest; integrity: string }>("/backup/verify", { path: selected!.path, recoveryKey: key || undefined });
      setReport(r.manifest);
      onMessage({ kind: "ok", text: `Sauvegarde lisible et intègre${key ? " avec la clé saisie" : ""} : ${r.manifest.counts.sales} ventes, ${r.manifest.counts.products} articles. La base en service n'a pas été modifiée.` });
    });

  const restore = () =>
    act(async () => {
      await post("/backup/restore", { path: selected!.path, recoveryKey: key, confirm });
      setMode(null);
      setKey("");
      setConfirm("");
      onMessage({ kind: "info", text: "Restauration préparée. Fermez puis relancez Thunder pour l'appliquer." });
    });

  return (
    <div className="card stack">
      <div className="row">
        <h3 className="grow" style={{ margin: 0 }}>Vérifier ou restaurer</h3>
        <div className="segmented">
          <button className={target === "local" ? "active" : ""} onClick={() => setTarget("local")}>Ce poste</button>
          <button className={target === "external" ? "active" : ""} disabled={!externalPresent} onClick={() => setTarget("external")}>Support externe</button>
        </div>
      </div>
      <div style={{ maxHeight: 220, overflow: "auto" }}>
        <table>
          <tbody>
            {list.map((a) => (
              <tr key={a.path} onClick={() => { setSelected(a); setReport(null); setMode(null); }} style={{ cursor: "pointer", background: selected?.path === a.path ? "var(--primary-soft)" : undefined }}>
                <td>{dateTime(a.createdAt)}</td>
                <td className="num small">{bytes(a.sizeBytes)}</td>
                <td>{a.sameKey ? <span className="badge plain">clé actuelle</span> : <span className="badge warn">autre clé</span>}</td>
              </tr>
            ))}
            {list.length === 0 && (
              <tr>
                <td className="muted">Aucune sauvegarde ici.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {selected && (
        <div className="stack" style={{ gap: 8 }}>
          <div className="row">
            <button disabled={busy} onClick={() => setMode("verify")}>Tester la restauration</button>
            {canRestore && (
              <button className="danger" disabled={busy} onClick={() => setMode("restore")}>
                Restaurer…
              </button>
            )}
          </div>
          {mode && (
            <div className={`alert ${mode === "restore" ? "error" : "info"} stack`} style={{ gap: 8 }}>
              {mode === "verify" ? (
                <span>Déchiffre la sauvegarde dans un dossier temporaire et contrôle la base. Saisissez la clé notée sur papier pour vérifier qu'elle est correcte (facultatif).</span>
              ) : (
                <span>
                  <strong>Remplacer toutes les données par celles du {dateTime(selected.createdAt)} ?</strong> Les ventes faites depuis seront retirées de la caisse. La base actuelle est conservée à côté et la restauration s'applique au prochain démarrage.
                </span>
              )}
              <input placeholder="Clé de récupération (XXXX-XXXX-…)" value={key} onChange={(e) => setKey(e.target.value)} style={{ fontFamily: "ui-monospace, Consolas, monospace" }} />
              {mode === "restore" && <input placeholder="Saisir RESTAURER pour confirmer" value={confirm} onChange={(e) => setConfirm(e.target.value)} />}
              <div className="row">
                <button onClick={() => setMode(null)}>Annuler</button>
                {mode === "verify" ? (
                  <button className="primary" disabled={busy} onClick={() => void verify()}>Lancer le test</button>
                ) : (
                  <button className="danger" disabled={busy || !key.trim() || confirm.trim().toUpperCase() !== "RESTAURER"} onClick={() => void restore()}>
                    Préparer la restauration
                  </button>
                )}
              </div>
            </div>
          )}
          {report && (
            <div className="small muted">
              Contenu : {report.tenantName} · {report.counts.sales} ventes · {report.counts.products} articles · {report.counts.users} comptes · dernier ticket {report.lastSaleNumber ?? "—"}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Création de la clé : affichée une fois, imprimable, à recopier pour confirmer. */
function KeyFlow({ replaces, onClose, onDone }: { replaces: boolean; onClose: () => void; onDone: () => Promise<void> }) {
  const [key, setKey] = useState<string | null>(null);
  const [noted, setNoted] = useState(false);
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    post<{ recoveryKey: string }>("/backup/key/generate")
      .then((r) => setKey(r.recoveryKey))
      .catch((e) => setError(describeError(e)));
  }, []);

  const print = () => {
    if (!key) return;
    const w = window.open("", "_blank", "width=600,height=500");
    if (!w) return setError("Fenêtre d'impression bloquée.");
    w.document.write(`<html><head><title>Clé de récupération Thunder</title></head><body style="font-family:Segoe UI,sans-serif;padding:32px">
      <h2>Clé de récupération des sauvegardes Thunder</h2>
      <p>Indispensable pour restaurer les sauvegardes sur un autre ordinateur. À conserver hors du commerce (coffre, domicile du gérant).</p>
      <p style="font:700 26px Consolas,monospace;letter-spacing:2px;border:2px solid #000;padding:16px;text-align:center">${key}</p>
      <p>Imprimée le ${new Date().toLocaleString("fr-FR")}. Ne pas la photographier ni l'envoyer par message.</p></body></html>`);
    w.document.close();
    w.focus();
    w.print();
  };

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await post("/backup/key/confirm", { recoveryKey: typed });
      await onDone();
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop">
      <div className="modal stack" style={{ width: "min(620px, 100%)" }}>
        <h2>Clé de récupération</h2>
        {replaces && <div className="alert warn">Les sauvegardes déjà faites resteront lisibles uniquement avec l'ancienne clé. Conservez les deux.</div>}
        {error && <div className="alert error">{error}</div>}
        {key && (
          <>
            <p className="muted" style={{ margin: 0 }}>Notez cette clé sur papier ou imprimez-la, et rangez-la hors du PC. Elle ne sera plus affichée.</p>
            <div className="recovery-key" aria-label={`Clé de récupération ${key}`}>
              {key.split("-").map((g, i, all) => (
                <Fragment key={i}>
                  <span className="group">
                    {g}
                    {i < all.length - 1 ? "-" : ""}
                  </span>
                  {i === 3 && <br />}
                </Fragment>
              ))}
            </div>
            <div className="row">
              <button onClick={print}>
                <Icon name="printer" /> Imprimer
              </button>
              <label className="row">
                <input type="checkbox" checked={noted} onChange={(e) => setNoted(e.target.checked)} />
                J'ai noté la clé et je la conserve hors du PC
              </label>
            </div>
            {noted && (
              <div className="field">
                <label>Recopiez la clé pour confirmer</label>
                <input autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} style={{ fontFamily: "ui-monospace, Consolas, monospace", letterSpacing: 1 }} placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX" />
              </div>
            )}
          </>
        )}
        <div className="row">
          <button onClick={onClose}>Annuler</button>
          <button className="primary grow" disabled={!noted || typed.replace(/[\s-]/g, "").length < 32 || busy} onClick={() => void confirm()}>
            Confirmer et activer
          </button>
        </div>
      </div>
    </div>
  );
}
