import { useState } from "react";
import { describeError, post } from "../api.ts";
import { useT } from "../i18n.ts";

export function Setup({ onDone }: { onDone: () => Promise<void> }) {
  const { t } = useT();
  const [form, setForm] = useState({ tenantName: "", branchName: "Boutique principale", activity: "retail", ownerName: "", username: "", pin: "", pin2: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm({ ...form, [k]: e.target.value });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (form.pin !== form.pin2) return setError("Les deux PIN ne correspondent pas.");
    if (!/^\d{4,12}$/.test(form.pin)) return setError("Le PIN doit contenir 4 à 12 chiffres.");
    setBusy(true);
    try {
      await post("/setup", {
        tenantName: form.tenantName,
        branchName: form.branchName,
        activity: form.activity,
        owner: { displayName: form.ownerName, username: form.username, pin: form.pin }
      });
      await onDone();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login">
      <form className="card stack" onSubmit={submit} style={{ gridTemplateColumns: "1fr" }}>
        <h1>{t("setupTitle")}</h1>
        <p className="muted">{t("setupIntro")}</p>
        {error && <div className="alert error">{error}</div>}
        <div className="two">
          <div className="field"><label>{t("tenantName")}</label><input required value={form.tenantName} onChange={set("tenantName")} /></div>
          <div className="field"><label>{t("branchName")}</label><input required value={form.branchName} onChange={set("branchName")} /></div>
          <div className="field">
            <label>{t("activity")}</label>
            <select value={form.activity} onChange={set("activity")}>
              <option value="retail">{t("retail")}</option>
              <option value="restaurant">{t("restaurant")} (module ultérieur)</option>
              <option value="salon">{t("salon")} (module ultérieur)</option>
            </select>
          </div>
          <div className="field"><label>{t("ownerName")}</label><input required value={form.ownerName} onChange={set("ownerName")} /></div>
          <div className="field"><label>{t("username")}</label><input required autoCapitalize="none" value={form.username} onChange={set("username")} /></div>
          <div className="field"><label>{t("pin")}</label><input required type="password" inputMode="numeric" value={form.pin} onChange={set("pin")} /></div>
          <div className="field"><label>{t("pin")} (confirmation)</label><input required type="password" inputMode="numeric" value={form.pin2} onChange={set("pin2")} /></div>
        </div>
        <div className="row">
          <button className="primary big grow" disabled={busy} type="submit">{t("create")}</button>
        </div>
        <p className="muted">Devise MAD, pays MA, fuseau Africa/Casablanca par défaut (modifiables ensuite). Aucune donnée n'est envoyée hors de ce poste.</p>
      </form>
    </div>
  );
}
