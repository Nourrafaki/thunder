import { useCallback, useEffect, useRef, useState } from "react";
import type { ReceiptLayout } from "@thunder/printing";
import { describeError, get, post } from "../api.ts";
import { dateTime } from "../format.ts";
import { imageFileToMonoLogo, rasterizeLayout, drawMono, type PrinterSettingsView } from "../print.ts";
import type { AppContextValue } from "../App.tsx";

interface Logo {
  width: number;
  height: number;
  monoBase64: string;
}

interface TemplateBody {
  name: string;
  header: { businessName: string; lines: string[] };
  footer: { lines: string[] };
  showCashier: boolean;
  showEmployee: boolean;
  showLineDetails: boolean;
  logo: Logo | null;
}

interface Version {
  id: string;
  name: string;
  version: number;
  isActive: boolean;
  authorName: string | null;
  createdAt: string;
  hasLogo: boolean;
}

interface Detail extends Version {
  body: TemplateBody;
}

type Preview = ReceiptLayout & { dots: number; text: string };

/**
 * Paramètres > Tickets : choisir un modèle > personnaliser > aperçu > impression de test > activer.
 * Enregistrer crée un brouillon versionné ; seule l'activation change le ticket en service.
 */
export function ReceiptEditor({ ctx }: { ctx: AppContextValue }) {
  const [body, setBody] = useState<TemplateBody | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [versions, setVersions] = useState<Version[]>([]);
  const [printer, setPrinter] = useState<PrinterSettingsView | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "error" | "warn"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [threshold, setThreshold] = useState(160);
  const lastFile = useRef<File | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const logoCanvas = useRef<HTMLCanvasElement>(null);

  const loadVersions = useCallback(() => get<Version[]>("/receipt-templates").then(setVersions).catch(() => undefined), []);

  useEffect(() => {
    get<{ active: Detail | null; draft: Detail | null; defaultBody: TemplateBody }>("/receipt-templates/editor")
      .then((st) => {
        const start = st.draft ?? st.active;
        setBody(start ? start.body : st.defaultBody);
        setSavedId(start?.id ?? null);
      })
      .catch((e) => setMsg({ kind: "error", text: describeError(e) }));
    get<PrinterSettingsView>("/settings/printer").then(setPrinter).catch(() => undefined);
    void loadVersions();
  }, [loadVersions]);

  // Aperçu calculé par le service (mêmes règles que l'impression), redessiné ici.
  useEffect(() => {
    if (!body) return;
    const id = setTimeout(() => {
      post<Preview>("/receipt-templates/preview", { template: body })
        .then((p) => {
          setPreview(p);
          setPreviewError(null);
        })
        .catch((e) => setPreviewError(describeError(e)));
    }, 250);
    return () => clearTimeout(id);
  }, [body]);

  useEffect(() => {
    if (preview && canvasRef.current) rasterizeLayout(preview, canvasRef.current);
  }, [preview]);

  useEffect(() => {
    const c = logoCanvas.current;
    if (!c || !body?.logo) return;
    c.width = body.logo.width;
    c.height = body.logo.height;
    drawMono(c.getContext("2d")!, body.logo, 0, 0);
  }, [body?.logo]);

  if (!body) return <div className="card">{msg ? <div className="alert error">{msg.text}</div> : "Chargement…"}</div>;

  const update = (patch: Partial<TemplateBody>) => {
    setBody({ ...body, ...patch });
    setDirty(true);
    setMsg(null);
  };
  const linesOf = (text: string) => text.split(/\r?\n/).slice(0, 6);
  const maxLogoWidth = Math.floor(((printer?.dots ?? 576) * 0.6) / 8) * 8;

  const loadLogo = async (file: File, th = threshold) => {
    try {
      lastFile.current = file;
      update({ logo: await imageFileToMonoLogo(file, maxLogoWidth, 200, th) });
    } catch (e) {
      setMsg({ kind: "error", text: describeError(e) });
    }
  };

  const save = async (): Promise<Detail | null> => {
    setBusy(true);
    try {
      const d = await post<Detail>("/receipt-templates", body);
      setSavedId(d.id);
      setDirty(false);
      await loadVersions();
      setMsg({ kind: "ok", text: `Brouillon v${d.version} enregistré. Le ticket en service n'a pas changé.` });
      return d;
    } catch (e) {
      setMsg({ kind: "error", text: describeError(e) });
      return null;
    } finally {
      setBusy(false);
    }
  };

  const activate = async (id?: string) => {
    let target = id ?? savedId;
    if (!id && (dirty || !savedId)) target = (await save())?.id ?? null;
    if (!target) return;
    setBusy(true);
    try {
      const d = await post<Detail>(`/receipt-templates/${target}/activate`);
      await loadVersions();
      if (id) {
        setBody(d.body);
        setSavedId(d.id);
        setDirty(false);
      }
      setMsg({ kind: "ok", text: `Version ${d.version} active : elle s'applique aux prochains tickets. Les tickets déjà émis gardent leur version.` });
    } catch (e) {
      setMsg({ kind: "error", text: describeError(e) });
    } finally {
      setBusy(false);
    }
  };

  const open = async (id: string) => {
    try {
      const d = await get<Detail>(`/receipt-templates/${id}`);
      setBody(d.body);
      setSavedId(d.id);
      setDirty(false);
      setMsg({ kind: "warn", text: `Version ${d.version} chargée dans l'éditeur. Enregistrer crée une nouvelle version.` });
    } catch (e) {
      setMsg({ kind: "error", text: describeError(e) });
    }
  };

  const resetDefault = async () => {
    try {
      await post("/receipt-templates/reset-default");
      await loadVersions();
      setMsg({ kind: "ok", text: "Modèle par défaut rétabli pour les prochains tickets. L'historique est conservé." });
    } catch (e) {
      setMsg({ kind: "error", text: describeError(e) });
    }
  };

  const testPrint = async () => {
    if (!printer || printer.transport === "none") {
      setMsg({ kind: "warn", text: "Aucune imprimante configurée : régler l'onglet Imprimante, ou utiliser l'aperçu." });
      return;
    }
    setBusy(true);
    try {
      const raster = printer.mode === "raster" || printer.receiptLang === "ar";
      await post("/print/test", raster && preview ? { raster: rasterizeLayout(preview) } : { template: body });
      setMsg({ kind: "ok", text: "Ticket de test imprimé avec ce brouillon. Vérifier logo, accents, nom long et largeur sur le papier." });
    } catch (e) {
      setMsg({ kind: "error", text: describeError(e) });
    } finally {
      setBusy(false);
    }
  };

  const active = versions.find((v) => v.isActive);
  const editingVersion = versions.find((v) => v.id === savedId);

  return (
    <div className="two" style={{ alignItems: "start" }}>
      <div className="stack">
        <div className="card stack">
          <div className="row">
            <h2 className="grow">Modèle de ticket</h2>
            <span className={`badge ${dirty ? "warn" : "ok"}`}>
              {dirty ? "modifications non enregistrées" : editingVersion ? `v${editingVersion.version}${editingVersion.isActive ? " (active)" : " (brouillon)"}` : "modèle par défaut"}
            </span>
          </div>
          {msg && <div className={`alert ${msg.kind}`}>{msg.text}</div>}

          <div className="field">
            <label>Logo (PNG ou JPEG, imprimé en noir et blanc)</label>
            <div className="row">
              <input type="file" accept="image/png,image/jpeg" style={{ maxWidth: 280 }} onChange={(e) => e.target.files?.[0] && void loadLogo(e.target.files[0])} />
              {body.logo && <button className="ghost" onClick={() => update({ logo: null })}>Retirer le logo</button>}
            </div>
            {body.logo && (
              <div className="row" style={{ marginTop: 8 }}>
                <canvas ref={logoCanvas} style={{ border: "1px dashed var(--border)", background: "#fff", maxWidth: 240, imageRendering: "pixelated" }} />
                {lastFile.current && (
                  <label className="grow">
                    Seuil noir/blanc : {threshold}
                    <input
                      type="range"
                      min={60}
                      max={230}
                      value={threshold}
                      onChange={(e) => {
                        const th = Number(e.target.value);
                        setThreshold(th);
                        if (lastFile.current) void loadLogo(lastFile.current, th);
                      }}
                    />
                  </label>
                )}
              </div>
            )}
          </div>

          <div className="field">
            <label>Nom commercial (en gras, double hauteur)</label>
            <input value={body.header.businessName} maxLength={48} onChange={(e) => update({ header: { ...body.header, businessName: e.target.value } })} />
          </div>
          <div className="field">
            <label>En-tête : adresse, téléphone, ICE… (une ligne par information, 6 au maximum)</label>
            <textarea rows={3} value={body.header.lines.join("\n")} onChange={(e) => update({ header: { ...body.header, lines: linesOf(e.target.value) } })} />
          </div>
          <div className="field">
            <label>Pied de page : remerciement, horaires, conditions (6 lignes au maximum)</label>
            <textarea rows={3} value={body.footer.lines.join("\n")} onChange={(e) => update({ footer: { lines: linesOf(e.target.value) } })} />
          </div>
          <p className="muted" style={{ margin: 0 }}>Variables possibles : {"{{number}}"} (n° de ticket), {"{{date}}"}, {"{{terminal}}"} (caisse). Texte simple uniquement.</p>
          <label className="row"><input type="checkbox" style={{ width: "auto", minHeight: 0 }} checked={body.showCashier} onChange={(e) => update({ showCashier: e.target.checked })} /> Afficher le caissier</label>
          <label className="row"><input type="checkbox" style={{ width: "auto", minHeight: 0 }} checked={body.showEmployee} onChange={(e) => update({ showEmployee: e.target.checked })} /> Afficher l'employé réalisateur sur chaque ligne</label>
          <label className="row"><input type="checkbox" style={{ width: "auto", minHeight: 0 }} checked={body.showLineDetails} onChange={(e) => update({ showLineDetails: e.target.checked })} /> Détail des remises par ligne</label>
          <div className="alert warn" style={{ margin: 0 }}>
            Toujours imprimés et non modifiables : numéro, date, caisse, lignes vendues, total, taxes, paiements et rendu.
          </div>
          <div className="row">
            <button className="primary" disabled={busy || !!previewError} onClick={() => void save()}>Enregistrer le brouillon</button>
            <button disabled={busy || !!previewError} onClick={() => void testPrint()}>Imprimer un test</button>
            <button className="primary" disabled={busy || !!previewError || (!dirty && !!editingVersion?.isActive)} onClick={() => void activate()}>
              {dirty || !savedId ? "Enregistrer et activer" : "Activer cette version"}
            </button>
          </div>
        </div>

        <div className="card">
          <div className="row">
            <h3 className="grow">Historique des versions</h3>
            <button className="ghost" disabled={!active} onClick={() => void resetDefault()}>Revenir au modèle par défaut</button>
          </div>
          {versions.length === 0 && <p className="muted">Aucune version enregistrée : le modèle par défaut est utilisé.</p>}
          <table>
            <tbody>
              {versions.map((v) => (
                <tr key={v.id}>
                  <td>v{v.version}{v.hasLogo ? " · logo" : ""}</td>
                  <td>{v.authorName ?? "—"}</td>
                  <td>{dateTime(v.createdAt)}</td>
                  <td>{v.isActive ? <span className="badge ok">active</span> : <span className="badge">brouillon / ancienne</span>}</td>
                  <td className="num">
                    <button className="ghost" onClick={() => void open(v.id)}>Ouvrir</button>
                    {!v.isActive && <button onClick={() => void activate(v.id)}>{(active?.version ?? 0) > v.version ? "Restaurer" : "Activer"}</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card stack">
        <h3>Aperçu — vente fictive ({printer?.paperWidthMm ?? 80} mm, {printer?.receiptLang === "ar" ? "arabe" : "français"})</h3>
        {previewError ? <div className="alert error">{previewError}</div> : <p className="muted">Rendu identique au mode image. En mode texte, seule la police diffère ; la mise en page est la même.</p>}
        <div style={{ background: "#fff", padding: 8, borderRadius: 8, overflow: "auto", maxHeight: 640 }}>
          <canvas ref={canvasRef} style={{ width: printer?.paperWidthMm === 58 ? 288 : 384, border: "1px dashed #999" }} />
        </div>
        {!ctx.can("settings.manage") && <p className="muted">La largeur du papier et la langue se règlent dans l'onglet Imprimante (gérant).</p>}
      </div>
    </div>
  );
}
