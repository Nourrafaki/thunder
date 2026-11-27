import { useEffect, useState } from "react";
import { closeCustomerDisplay, customerDisplaySettings, openCustomerDisplay, saveCustomerDisplaySettings, type CustomerDisplaySettings } from "../customerChannel.ts";

/** Paramètres > Écran client (ce poste) : activer, choisir le moniteur, message d'accueil, ouvrir pour tester. */
export function CustomerDisplaySettingsPanel() {
  const [s, setS] = useState<CustomerDisplaySettings>(customerDisplaySettings);
  const [screens, setScreens] = useState<{ id: number; label: string; primary: boolean; width: number; height: number }[] | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "error" | "info"; text: string } | null>(null);
  const installed = !!window.thunder?.customerDisplay;

  useEffect(() => {
    window.thunder?.customerDisplay?.list().then(setScreens).catch(() => setScreens([]));
  }, []);
  const update = (patch: Partial<CustomerDisplaySettings>) => {
    const next = { ...s, ...patch };
    setS(next);
    saveCustomerDisplaySettings(next);
  };
  const open = async () => {
    const r = await openCustomerDisplay(s.displayId);
    setMsg(r.ok ? { kind: "ok", text: installed ? "Écran client ouvert sur le second moniteur." : "Écran client ouvert dans une nouvelle fenêtre : faites-la glisser sur l'écran tourné vers le client." } : { kind: "error", text: r.error ?? "Ouverture impossible." });
  };

  return (
    <div className="two" style={{ alignItems: "start" }}>
      <div className="card stack">
        <h2 style={{ margin: 0 }}>Écran client — ce poste</h2>
        <p className="muted" style={{ margin: 0 }}>
          Un second écran tourné vers le client affiche les articles scannés, les promotions, le total, puis la monnaie à rendre. Entre deux clients :
          votre logo, un message d'accueil et les promotions en cours.
        </p>
        {msg && <div className={`alert ${msg.kind}`}>{msg.text}</div>}
        <label className="row">
          <input
            type="checkbox"
            checked={s.enabled}
            onChange={(e) => {
              update({ enabled: e.target.checked });
              if (!e.target.checked) void closeCustomerDisplay();
            }}
          />{" "}
          Ouvrir l'écran client automatiquement au démarrage
        </label>
        {installed && (
          <div className="field">
            <label>Moniteur du client</label>
            {screens && screens.length < 2 && <div className="alert warn">Un seul écran est branché sur ce PC. Branchez le second écran puis revenez ici.</div>}
            <div className="cashx-chips">
              <button className={s.displayId === null ? "active" : ""} onClick={() => update({ displayId: null })}>Automatique (le second écran)</button>
              {(screens ?? []).filter((d) => !d.primary).map((d) => (
                <button key={d.id} className={s.displayId === d.id ? "active" : ""} onClick={() => update({ displayId: d.id })}>
                  {d.label} · {d.width}×{d.height}
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="field">
          <label>Message d'accueil</label>
          <input value={s.welcome} maxLength={60} onChange={(e) => update({ welcome: e.target.value })} placeholder="Bienvenue" />
        </div>
        <div className="row">
          <button className="primary" onClick={() => void open()}>Ouvrir l'écran client maintenant</button>
          {installed && <button onClick={() => void closeCustomerDisplay()}>Fermer</button>}
        </div>
      </div>
      <div className="card stack">
        <h3 style={{ margin: 0 }}>Matériel</h3>
        <p className="muted" style={{ margin: 0 }}>
          Tout écran branché au PC convient (HDMI, DisplayPort ou USB) : petit écran 10 à 15 pouces ou moniteur classique. Windows doit être réglé en
          « Étendre ces affichages » (touche Windows + P), pas en « Dupliquer ».
        </p>
        <p className="muted small" style={{ margin: 0 }}>L'écran client n'affiche que le ticket en cours : aucun autre chiffre, ni le nom du caissier.</p>
      </div>
    </div>
  );
}
