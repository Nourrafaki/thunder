import { useEffect, useState } from "react";
import { describeError, get, post } from "../api.ts";
import { connectScale, disconnectScale, subscribeScale, type ScaleState } from "../scale.ts";
import type { AppContextValue } from "../App.tsx";

interface Cfg {
  connection: "none" | "serial";
  baudRate: 1200 | 2400 | 4800 | 9600 | 19200 | 38400;
  request: "none" | "W" | "ENQ" | "P";
  barcodes: { enabled: boolean; prefixes: string[]; content: "weight" | "price"; pluLength: 4 | 5 | 6 };
}

/**
 * Paramètres > Balance (ce poste) : balance reliée au PC (lecture du poids en direct) et/ou étiquettes de balance
 * étiqueteuse (codes EAN-13 commençant par 2). Les articles au poids ont l'unité « Kilo » dans le Catalogue.
 */
export function ScaleSettings({ ctx }: { ctx: AppContextValue }) {
  const [cfg, setCfg] = useState<Cfg | null>(null);
  const [live, setLive] = useState<ScaleState | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const canEdit = ctx.can("settings.manage");

  useEffect(() => {
    get<Cfg>("/settings/scale").then(setCfg).catch((e) => setMsg({ kind: "error", text: describeError(e) }));
    return subscribeScale(setLive);
  }, []);
  if (!cfg) return <div className="card">{msg ? <div className="alert error">{msg.text}</div> : "Chargement…"}</div>;

  const save = async (next: Cfg) => {
    setCfg(next);
    try {
      setCfg(await post<Cfg>("/settings/scale", next));
      setMsg({ kind: "ok", text: "Réglages de la balance enregistrés." });
    } catch (e) {
      setMsg({ kind: "error", text: describeError(e) });
    }
  };
  const bc = cfg.barcodes;
  const body = `${bc.prefixes[0] ?? "21"}${"123".padStart(bc.pluLength, "0")}${(bc.content === "weight" ? "1250" : "600").padStart(10 - bc.pluLength, "0")}`;
  const check = (10 - ([...body].reduce((a, d, i) => a + Number(d) * (i % 2 === 0 ? 1 : 3), 0) % 10)) % 10;
  const example = body + String(check);

  return (
    <div className="two" style={{ alignItems: "start" }}>
      <div className="card stack">
        <h2 style={{ margin: 0 }}>Balance reliée à ce poste</h2>
        <p className="muted" style={{ margin: 0 }}>Câble série RS-232 ou adaptateur USB-série. En vente, toucher un article vendu au kilo affiche le poids en direct.</p>
        {msg && <div className={`alert ${msg.kind}`}>{msg.text}</div>}
        <div className="segmented">
          <button className={cfg.connection === "none" ? "active" : ""} disabled={!canEdit} onClick={() => { void disconnectScale(); void save({ ...cfg, connection: "none" }); }}>Pas de balance</button>
          <button className={cfg.connection === "serial" ? "active" : ""} disabled={!canEdit} onClick={() => void save({ ...cfg, connection: "serial" })}>Balance série / USB</button>
        </div>
        {cfg.connection === "serial" && (
          <>
            <div className="two">
              <div className="field">
                <label>Vitesse (bauds)</label>
                <select value={cfg.baudRate} disabled={!canEdit} onChange={(e) => void save({ ...cfg, baudRate: Number(e.target.value) as Cfg["baudRate"] })}>
                  {[1200, 2400, 4800, 9600, 19200, 38400].map((b) => <option key={b} value={b}>{b}</option>)}
                </select>
              </div>
              <div className="field">
                <label>Demande du poids</label>
                <select value={cfg.request} disabled={!canEdit} onChange={(e) => void save({ ...cfg, request: e.target.value as Cfg["request"] })}>
                  <option value="none">Aucune (la balance envoie en continu)</option>
                  <option value="ENQ">ENQ (CAS, Dibal…)</option>
                  <option value="W">W (Mettler-Toledo…)</option>
                  <option value="P">P (impression du poids)</option>
                </select>
              </div>
            </div>
            <div className={`weigh-display${live?.status === "connected" ? (live.stable ? " stable" : " moving") : ""}`}>
              <span className="weigh-kg">{live?.grams !== null && live?.grams !== undefined ? (live.grams / 1000).toFixed(3).replace(".", ",") : "—"} <small>kg</small></span>
              <span className="muted">
                {live?.status === "connected" ? (live.stable ? "Connectée · poids stable" : "Connectée · en mouvement") : live?.status === "unsupported" ? "Lecture série indisponible sur ce poste" : live?.status === "error" ? `Erreur : ${live.error}` : "Non connectée"}
              </span>
            </div>
            <div className="row">
              <button className="primary" onClick={() => void connectScale(cfg, true)}>Connecter et tester</button>
              <button onClick={() => void disconnectScale()}>Déconnecter</button>
            </div>
            <p className="muted small" style={{ margin: 0 }}>Posez un objet : le poids doit s'afficher et devenir « stable ». Sinon, essayez une autre vitesse ou une autre demande (voir la notice de la balance).</p>
          </>
        )}
      </div>

      <div className="card stack">
        <h2 style={{ margin: 0 }}>Étiquettes de balance</h2>
        <p className="muted" style={{ margin: 0 }}>Pour une balance étiqueteuse : le code-barres imprimé commence par 2 et contient le numéro d'article (PLU) et le poids ou le prix. Au scan, Thunder ajoute l'article avec la bonne quantité.</p>
        <label className="row">
          <input type="checkbox" checked={bc.enabled} disabled={!canEdit} onChange={(e) => void save({ ...cfg, barcodes: { ...bc, enabled: e.target.checked } })} /> Lire les étiquettes de balance
        </label>
        {bc.enabled && (
          <>
            <div className="field">
              <label>L'étiquette contient</label>
              <div className="segmented">
                <button className={bc.content === "weight" ? "active" : ""} disabled={!canEdit} onClick={() => void save({ ...cfg, barcodes: { ...bc, content: "weight" } })}>Le poids (en grammes)</button>
                <button className={bc.content === "price" ? "active" : ""} disabled={!canEdit} onClick={() => void save({ ...cfg, barcodes: { ...bc, content: "price" } })}>Le prix (en centimes)</button>
              </div>
            </div>
            <div className="two">
              <div className="field">
                <label>Longueur du PLU</label>
                <div className="segmented">
                  {([4, 5, 6] as const).map((n) => (
                    <button key={n} className={bc.pluLength === n ? "active" : ""} disabled={!canEdit} onClick={() => void save({ ...cfg, barcodes: { ...bc, pluLength: n } })}>{n} chiffres</button>
                  ))}
                </div>
              </div>
              <div className="field">
                <label>Préfixes</label>
                <input
                  defaultValue={bc.prefixes.join(", ")}
                  disabled={!canEdit}
                  onBlur={(e) => {
                    const list = e.target.value.split(/[\s,;]+/).filter((x) => /^2\d$/.test(x));
                    if (list.length) void save({ ...cfg, barcodes: { ...bc, prefixes: list } });
                  }}
                />
              </div>
            </div>
            <div className="alert info">
              Exemple : <code>{example}</code> → article de PLU <strong>123</strong>, {bc.content === "weight" ? "1,250 kg" : "6,00 " + ctx.currency}. Dans le Catalogue, indiquez <strong>123</strong> comme référence (ou code-barres) de l'article et choisissez l'unité <strong>Kilo</strong>.
            </div>
          </>
        )}
      </div>
    </div>
  );
}
