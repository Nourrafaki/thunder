import { useState } from "react";
import { describeError, post } from "../api.ts";
import { useT } from "../i18n.ts";
import { ThunderLogo } from "../brand.tsx";
import { Icon, type IconName } from "../icons.tsx";

type Activity = "retail" | "restaurant" | "salon";

/** Types de caisse proposés à l'installation : ce qui est prêt, et ce qui arrive. */
const TYPES: { k: Activity; title: string; sub: string; icon: IconName; ready: string[]; soon?: string; cats: string }[] = [
  {
    k: "retail",
    title: "Commerce / Supermarché",
    sub: "Épicerie, supérette, boutique",
    icon: "cart",
    ready: ["Scanner de codes-barres", "Balance et articles au poids", "Stock, inventaire, réceptions"],
    cats: "Épicerie · Boissons · Frais · Fruits et légumes · Hygiène"
  },
  {
    k: "restaurant",
    title: "Restaurant / Café",
    sub: "Restaurant, café, snack, boulangerie",
    icon: "receipt",
    ready: ["Grandes touches, menu en catégories", "Commandes en attente", "Encaissement rapide"],
    soon: "Plan de salle, tables et envoi en cuisine : prochainement",
    cats: "Entrées · Plats · Desserts · Boissons chaudes · Boissons fraîches"
  },
  {
    k: "salon",
    title: "Salon de coiffure / Beauté",
    sub: "Coiffure, barbier, institut",
    icon: "star",
    ready: ["Prestations sans stock", "Vente de produits", "Montants par collaborateur"],
    soon: "Rendez-vous et fiche client : prochainement",
    cats: "Coupes · Couleurs · Soins · Barbe · Produits"
  }
];

export function Setup({ onDone }: { onDone: () => Promise<void> }) {
  const { t } = useT();
  const [step, setStep] = useState<"type" | "info">("type");
  const [form, setForm] = useState({ tenantName: "", branchName: "Boutique principale", activity: "retail" as Activity, ownerName: "", username: "", pin: "", pin2: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm({ ...form, [k]: e.target.value });
  const [restoreMode, setRestoreMode] = useState(false);
  const chosen = TYPES.find((x) => x.k === form.activity)!;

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

  if (restoreMode) return <SetupRestore onBack={() => setRestoreMode(false)} />;

  if (step === "type") {
    return (
      <div className="login setupx">
        <div className="login-brand"><ThunderLogo size={34} tagline /></div>
        <div className="setupx-card card">
          <div className="setupx-steps"><span className="on">1. Type de caisse</span><span>2. Votre commerce</span></div>
          <h1 style={{ margin: "4px 0 2px" }}>Quel type de caisse voulez-vous ?</h1>
          <p className="muted" style={{ margin: 0 }}>Thunder se prépare selon votre métier : apparence, catégories de départ et façon de vendre. Vous pourrez tout modifier ensuite.</p>
          <div className="setupx-types" role="radiogroup" aria-label="Type de caisse">
            {TYPES.map((x) => (
              <button key={x.k} role="radio" aria-checked={form.activity === x.k} className={`setupx-type${form.activity === x.k ? " active" : ""}`} onClick={() => setForm({ ...form, activity: x.k })}>
                <span className="setupx-ico"><Icon name={x.icon} size={30} /></span>
                <span className="setupx-title">{x.title}</span>
                <span className="setupx-sub">{x.sub}</span>
                <ul>
                  {x.ready.map((r) => <li key={r}><Icon name="check" size={15} strokeWidth={2.4} /> {r}</li>)}
                </ul>
                {x.soon && <span className="setupx-soon">{x.soon}</span>}
                {form.activity === x.k && <span className="style-check"><Icon name="check" size={16} strokeWidth={2.5} /></span>}
              </button>
            ))}
          </div>
          <div className="setupx-foot">
            <button className="ghost" onClick={() => setRestoreMode(true)}>Restaurer une sauvegarde existante…</button>
            <span className="grow" />
            <button className="primary big" onClick={() => setStep("info")}>Continuer avec « {chosen.title} »</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="login setupx">
      <div className="login-brand"><ThunderLogo size={34} tagline /></div>
      <form className="card stack setupx-card" onSubmit={submit}>
        <div className="setupx-steps"><span>1. Type de caisse</span><span className="on">2. Votre commerce</span></div>
        <div className="row">
          <h1 className="grow" style={{ margin: 0 }}>{t("setupTitle")}</h1>
          <button type="button" className="setupx-chosen" onClick={() => setStep("type")}>
            <Icon name={chosen.icon} size={18} /> {chosen.title} <span className="muted small">· changer</span>
          </button>
        </div>
        <p className="muted" style={{ margin: 0 }}>Catégories créées pour démarrer : {chosen.cats}.</p>
        {error && <div className="alert error">{error}</div>}
        <div className="two">
          <div className="field"><label>{t("tenantName")}</label><input required autoFocus value={form.tenantName} onChange={set("tenantName")} /></div>
          <div className="field"><label>{t("branchName")}</label><input required value={form.branchName} onChange={set("branchName")} /></div>
          <div className="field"><label>{t("ownerName")}</label><input required value={form.ownerName} onChange={set("ownerName")} /></div>
          <div className="field"><label>{t("username")}</label><input required autoCapitalize="none" value={form.username} onChange={set("username")} /></div>
          <div className="field"><label>{t("pin")}</label><input required type="password" inputMode="numeric" value={form.pin} onChange={set("pin")} /></div>
          <div className="field"><label>{t("pin")} (confirmation)</label><input required type="password" inputMode="numeric" value={form.pin2} onChange={set("pin2")} /></div>
        </div>
        <div className="row">
          <button type="button" onClick={() => setStep("type")}>Retour</button>
          <button className="primary big grow" disabled={busy} type="submit">{t("create")}</button>
        </div>
        <p className="muted small" style={{ margin: 0 }}>Devise MAD, pays MA, fuseau Africa/Casablanca par défaut (modifiables ensuite). Aucune donnée n'est envoyée hors de ce poste.</p>
      </form>
    </div>
  );
}

interface FoundArchive {
  path: string;
  createdAt: string;
  sizeBytes: number;
}

/**
 * Poste de remplacement : retrouver une sauvegarde sur le disque externe ou le NAS
 * et la restaurer avec la clé de récupération notée par le gérant.
 */
function SetupRestore({ onBack }: { onBack: () => void }) {
  const [folder, setFolder] = useState("");
  const [found, setFound] = useState<FoundArchive[] | null>(null);
  const [selected, setSelected] = useState<FoundArchive | null>(null);
  const [key, setKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ tenantName: string; createdAt: string; sales: number } | null>(null);
  const [busy, setBusy] = useState(false);

  const scan = async () => {
    setBusy(true);
    setError(null);
    try {
      const list = await post<FoundArchive[]>("/setup/restore/scan", { folder: folder.trim() });
      setFound(list);
      setSelected(list[0] ?? null);
      if (list.length === 0) setError("Aucune sauvegarde Thunder trouvée dans ce dossier.");
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  const restore = async () => {
    if (!selected) return;
    setBusy(true);
    setError(null);
    try {
      const r = await post<{ manifest: { tenantName: string; createdAt: string; counts: { sales: number } } }>("/setup/restore", { path: selected.path, recoveryKey: key });
      setDone({ tenantName: r.manifest.tenantName, createdAt: r.manifest.createdAt, sales: r.manifest.counts.sales });
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login">
      <div className="card stack" style={{ gridTemplateColumns: "1fr", maxWidth: 640 }}>
        <h1 style={{ margin: 0 }}>Restaurer une sauvegarde</h1>
        {done ? (
          <>
            <div className="alert ok">
              Sauvegarde de <strong>{done.tenantName}</strong> du {new Date(done.createdAt).toLocaleString("fr-FR")} prête ({done.sales} ventes).
            </div>
            {window.thunder?.restartApp && (
              <button className="primary big" onClick={() => void window.thunder!.restartApp!()}>
                Redémarrer Thunder maintenant
              </button>
            )}
            <p>Fermez puis relancez Thunder pour terminer. Connectez-vous ensuite avec vos identifiants habituels, puis réactivez les sauvegardes dans Paramètres &gt; Sauvegardes (la clé de ce poste doit être recréée).</p>
          </>
        ) : (
          <>
            <p className="muted" style={{ margin: 0 }}>Pour un ordinateur de remplacement : branchez le disque de sauvegarde ou ouvrez l'accès au NAS, puis indiquez son emplacement.</p>
            {error && <div className="alert error">{error}</div>}
            <div className="row" style={{ flexWrap: "nowrap" }}>
              <input placeholder="E:\  ou  \\NAS\sauvegardes" value={folder} onChange={(e) => setFolder(e.target.value)} />
              <button disabled={busy || !folder.trim()} onClick={() => void scan()}>Rechercher</button>
            </div>
            {found && found.length > 0 && (
              <>
                <div className="field">
                  <label>Sauvegarde à restaurer</label>
                  <select value={selected?.path ?? ""} onChange={(e) => setSelected(found.find((f) => f.path === e.target.value) ?? null)}>
                    {found.map((f) => (
                      <option key={f.path} value={f.path}>
                        {new Date(f.createdAt).toLocaleString("fr-FR")} — {(f.sizeBytes / 1024).toFixed(0)} Ko
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label>Clé de récupération notée lors de l'activation des sauvegardes</label>
                  <input value={key} onChange={(e) => setKey(e.target.value)} placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX" style={{ fontFamily: "ui-monospace, Consolas, monospace" }} />
                </div>
                <button className="primary big" disabled={busy || key.replace(/[\s-]/g, "").length < 32} onClick={() => void restore()}>
                  Restaurer cette sauvegarde
                </button>
              </>
            )}
          </>
        )}
        <button className="ghost" onClick={onBack}>Retour à la configuration</button>
      </div>
    </div>
  );
}
