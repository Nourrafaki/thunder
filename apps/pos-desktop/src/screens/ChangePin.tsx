import { useState } from "react";
import { describeError, post } from "../api.ts";

/** Changement de son propre PIN : ancien PIN exigé, confirmation du nouveau. */
export function ChangePin({ onClose }: { onClose: () => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [next2, setNext2] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const clean = (v: string) => v.replace(/\D/g, "").slice(0, 12);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (next.length < 4) return setError("Le nouveau PIN doit contenir au moins 4 chiffres.");
    if (next !== next2) return setError("Les deux nouveaux PIN ne correspondent pas.");
    if (/^(\d)\1+$/.test(next)) return setError("Évitez un PIN composé d'un seul chiffre répété.");
    setBusy(true);
    try {
      await post("/me/pin", { currentPin: current, newPin: next });
      setDone(true);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <form className="modal stack" style={{ width: "min(440px, 100%)" }} onMouseDown={(e) => e.stopPropagation()} onSubmit={submit}>
        <h2>Changer mon PIN</h2>
        {done ? (
          <>
            <div className="alert ok">PIN modifié. Utilisez-le dès votre prochaine connexion.</div>
            <button type="button" className="primary" autoFocus onClick={onClose}>Fermer</button>
          </>
        ) : (
          <>
            {error && <div className="alert error">{error}</div>}
            <div className="field">
              <label>PIN actuel</label>
              <input type="password" inputMode="numeric" autoComplete="current-password" autoFocus value={current} onChange={(e) => setCurrent(clean(e.target.value))} />
            </div>
            <div className="field">
              <label>Nouveau PIN (4 à 12 chiffres)</label>
              <input type="password" inputMode="numeric" autoComplete="new-password" value={next} onChange={(e) => setNext(clean(e.target.value))} />
            </div>
            <div className="field">
              <label>Confirmer le nouveau PIN</label>
              <input type="password" inputMode="numeric" autoComplete="new-password" value={next2} onChange={(e) => setNext2(clean(e.target.value))} />
            </div>
            <div className="row">
              <button type="button" onClick={onClose}>Annuler</button>
              <button type="submit" className="primary grow" disabled={busy || current.length < 4}>Enregistrer</button>
            </div>
          </>
        )}
      </form>
    </div>
  );
}
