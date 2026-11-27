import { useEffect, useRef, useState } from "react";
import type { ReceiptLayout } from "@thunder/printing";
import { describeError, get, post } from "../api.ts";
import { rasterizeLayout, type PrinterSettingsView } from "../print.ts";
import { drawerSoundEnabled, drawerSoundStyle, playDrawerSound, RECORDING_CREDIT, setDrawerSoundEnabled, setDrawerSoundStyle, type DrawerSoundStyle } from "../sound.ts";
import type { AppContextValue } from "../App.tsx";
import { ReceiptEditor } from "./ReceiptEditor.tsx";
import { ThemeEditor } from "./ThemeEditor.tsx";
import { Users } from "./Users.tsx";
import { Backups } from "./Backups.tsx";
import { ScaleSettings } from "./ScaleSettings.tsx";
import { CustomerDisplaySettingsPanel } from "./CustomerDisplaySettings.tsx";

interface WindowsPrinter {
  name: string;
  driver: string;
  port: string;
  status: string;
  virtual: boolean;
}

const SAMPLE_LAYOUT = (rtl: boolean, paper: 58 | 80): ReceiptLayout & { dots: number } => {
  const columns = paper === 58 ? 32 : 48;
  const t = (fr: string, ar: string) => (rtl ? ar : fr);
  return {
    paperWidthMm: paper,
    columns,
    rtl,
    dots: paper === 58 ? 384 : 576,
    lines: [
      { kind: "text", text: t("Épicerie Démo", "بقالة تجريبية"), align: "center", bold: true, tall: true },
      { kind: "text", text: t("Test d'impression en image", "اختبار الطباعة"), align: "center" },
      { kind: "rule" },
      { kind: "pair", left: t("Café crème", "قهوة بالحليب"), right: "15.00" },
      { kind: "pair", left: t("Pain", "خبز"), right: "1.20" },
      { kind: "rule" },
      { kind: "pair", left: t("TOTAL MAD", "المجموع درهم"), right: "16.20", bold: true, tall: true },
      { kind: "rule" },
      { kind: "text", text: t("Merci de votre visite", "شكرا لزيارتكم"), align: "center" }
    ]
  };
};

function PrinterPanel({ ctx }: { ctx: AppContextValue }) {
  const [s, setS] = useState<PrinterSettingsView | null>(null);
  const [printers, setPrinters] = useState<WindowsPrinter[]>([]);
  const [msg, setMsg] = useState<{ kind: "ok" | "error" | "warn"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const canManage = ctx.can("settings.manage");

  useEffect(() => {
    get<PrinterSettingsView>("/settings/printer").then(setS).catch((e) => setMsg({ kind: "error", text: describeError(e) }));
    if (canManage) get<WindowsPrinter[]>("/printers").then(setPrinters).catch(() => setPrinters([]));
  }, [canManage]);

  useEffect(() => {
    if (s && canvasRef.current) rasterizeLayout(SAMPLE_LAYOUT(s.receiptLang === "ar", s.paperWidthMm), canvasRef.current);
  }, [s]);

  if (!s) return <div>{msg ? <div className="alert error">{msg.text}</div> : "Chargement…"}</div>;
  const set = <K extends keyof PrinterSettingsView>(k: K, v: PrinterSettingsView[K]) => {
    const next = { ...s, [k]: v };
    if (k === "receiptLang" && v === "ar") next.mode = "raster";
    setS(next);
  };

  const save = async (): Promise<boolean> => {
    setBusy(true);
    setMsg(null);
    try {
      const { dots: _dots, ...payload } = s;
      const saved = await post<PrinterSettingsView>("/settings/printer", payload);
      setS({ ...saved, dots: saved.paperWidthMm === 58 ? 384 : 576 });
      setMsg({ kind: "ok", text: "Réglages enregistrés." });
      return true;
    } catch (e) {
      setMsg({ kind: "error", text: describeError(e) });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    if (!(await save())) return;
    setBusy(true);
    try {
      const body = s.mode === "raster" ? { raster: rasterizeLayout(SAMPLE_LAYOUT(s.receiptLang === "ar", s.paperWidthMm)) } : {};
      await post("/print/test", body);
      setMsg({ kind: "ok", text: "Ticket de test envoyé. Vérifier accents, largeur, coupe" + (s.receiptLang === "ar" ? " et lecture de l'arabe." : ".") });
    } catch (e) {
      setMsg({ kind: "error", text: describeError(e) });
    } finally {
      setBusy(false);
    }
  };

  const drawer = async () => {
    try {
      await post("/cash/drawer/open", { reason: "test du tiroir" });
      playDrawerSound();
      setMsg({ kind: "ok", text: "Impulsion tiroir envoyée." });
    } catch (e) {
      setMsg({ kind: "error", text: describeError(e) });
    }
  };

  const real = printers.filter((p) => !p.virtual);
  return (
    <div className="two" style={{ alignItems: "start" }}>
      <div className="card stack">
        <h2>Imprimante de tickets — ce poste</h2>
        {!canManage && <div className="alert warn">Consultation seule : le gérant modifie ces réglages.</div>}
        {msg && <div className={`alert ${msg.kind}`}>{msg.text}</div>}
        <fieldset disabled={!canManage || busy} style={{ border: 0, padding: 0, margin: 0 }} className="stack">
          <div className="field">
            <label>Connexion</label>
            <select value={s.transport} onChange={(e) => set("transport", e.target.value as PrinterSettingsView["transport"])}>
              <option value="none">Aucune (boîte de dialogue d'impression)</option>
              <option value="windows">Imprimante Windows (USB, pilote installé)</option>
              <option value="tcp">Imprimante réseau (IP, port 9100)</option>
              <option value="file">Fichier (diagnostic)</option>
            </select>
          </div>
          {s.transport === "windows" && (
            <div className="field">
              <label>Imprimante</label>
              <select value={s.printerName} onChange={(e) => set("printerName", e.target.value)}>
                <option value="">— choisir —</option>
                {printers.map((p) => (
                  <option key={p.name} value={p.name}>
                    {p.name}{p.virtual ? " (virtuelle, déconseillée)" : ""} — {p.port}
                  </option>
                ))}
              </select>
              {real.length === 0 && (
                <p className="muted">Aucune imprimante thermique détectée. Installer le pilote (ex. XPrinter) puis brancher l'imprimante en USB, et recharger cette page.</p>
              )}
            </div>
          )}
          {s.transport === "tcp" && (
            <div className="two">
              <div className="field"><label>Adresse IP</label><input value={s.host} onChange={(e) => set("host", e.target.value.trim())} placeholder="192.168.1.100" /></div>
              <div className="field"><label>Port</label><input inputMode="numeric" value={s.port} onChange={(e) => set("port", Number(e.target.value) || 9100)} /></div>
            </div>
          )}
          {s.transport === "file" && (
            <div className="field"><label>Fichier de sortie</label><input value={s.filePath} onChange={(e) => set("filePath", e.target.value)} placeholder="C:\\Thunder\\ticket.bin" /></div>
          )}
          <div className="two">
            <div className="field">
              <label>Papier</label>
              <select value={s.paperWidthMm} onChange={(e) => set("paperWidthMm", Number(e.target.value) as 58 | 80)}>
                <option value={80}>80 mm (48 colonnes)</option>
                <option value={58}>58 mm (32 colonnes)</option>
              </select>
            </div>
            <div className="field">
              <label>Langue du ticket</label>
              <select value={s.receiptLang} onChange={(e) => set("receiptLang", e.target.value as "fr" | "ar")}>
                <option value="fr">Français</option>
                <option value="ar">العربية (mode image)</option>
              </select>
            </div>
            <div className="field">
              <label>Mode</label>
              <select value={s.mode} onChange={(e) => set("mode", e.target.value as "text" | "raster")} disabled={s.receiptLang === "ar"}>
                <option value="text">Texte ESC/POS (rapide)</option>
                <option value="raster">Image (arabe, rendu identique à l'aperçu)</option>
              </select>
            </div>
            <div className="field">
              <label>Page de code (mode texte)</label>
              <select value={s.codePage} onChange={(e) => set("codePage", e.target.value as PrinterSettingsView["codePage"])}>
                <option value="cp858">PC858 (accents + €)</option>
                <option value="cp850">PC850</option>
                <option value="cp437">PC437</option>
              </select>
            </div>
            <div className="field">
              <label>Valeur ESC t (si les accents sortent mal)</label>
              <input inputMode="numeric" placeholder="standard" value={s.escT ?? ""} onChange={(e) => set("escT", e.target.value === "" ? null : Math.max(0, Math.min(255, Number(e.target.value) || 0)))} />
            </div>
          </div>
          <label className="row"><input type="checkbox" style={{ width: "auto", minHeight: 0 }} checked={s.autoPrint} onChange={(e) => set("autoPrint", e.target.checked)} /> Imprimer automatiquement après chaque vente</label>
          <label className="row"><input type="checkbox" style={{ width: "auto", minHeight: 0 }} checked={s.cut} onChange={(e) => set("cut", e.target.checked)} /> Couper le papier</label>
          <label className="row"><input type="checkbox" style={{ width: "auto", minHeight: 0 }} checked={s.openDrawerOnCash} onChange={(e) => set("openDrawerOnCash", e.target.checked)} /> Ouvrir le tiroir pour un paiement en espèces</label>
          <DrawerSoundRow />
          <div className="row">
            <button className="primary" onClick={() => void save()}>Enregistrer</button>
            <button onClick={() => void test()} disabled={s.transport === "none"}>Imprimer un ticket de test</button>
            <button onClick={() => void drawer()} disabled={s.transport === "none" || !ctx.can("cash.movement")}>Tester le tiroir</button>
          </div>
        </fieldset>
      </div>
      <div className="card stack">
        <h3>Aperçu du rendu image ({s.paperWidthMm} mm, {s.receiptLang === "ar" ? "arabe" : "français"})</h3>
        <p className="muted">Ce rendu est celui envoyé en mode image. À valider sur l'imprimante réelle : lecture de l'arabe, largeur et coupe.</p>
        <div style={{ background: "#fff", padding: 8, borderRadius: 8, overflow: "auto", maxHeight: 520 }}>
          <canvas ref={canvasRef} style={{ width: s.paperWidthMm === 58 ? 288 : 384, imageRendering: "pixelated", border: "1px dashed #999" }} />
        </div>
      </div>
    </div>
  );
}

/** Paramètres du poste et de l'entreprise, regroupés par onglet selon les droits. */
export function Settings({ ctx }: { ctx: AppContextValue }) {
  const tabs = [
    { key: "users", label: "Utilisateurs", visible: ctx.can("users.manage") },
    { key: "appearance", label: "Apparence", visible: ctx.can("settings.theme") },
    { key: "receipt", label: "Tickets", visible: ctx.can("settings.receipt") },
    { key: "printer", label: "Imprimante", visible: true },
    { key: "scale", label: "Balance", visible: true },
    { key: "customer", label: "Écran client", visible: true },
    { key: "backups", label: "Sauvegardes", visible: ctx.can("backup.run") }
  ].filter((t) => t.visible);
  const [tab, setTab] = useState(() => {
    try {
      return sessionStorage.getItem("thunder.settingsTab") ?? "appearance";
    } catch {
      return "printer";
    }
  });
  const choose = (k: string) => {
    setTab(k);
    try {
      sessionStorage.setItem("thunder.settingsTab", k);
    } catch {
      /* préférence non mémorisée */
    }
  };
  const current = tabs.some((t) => t.key === tab) ? tab : (tabs[0]?.key ?? "printer");
  return (
    <div className="screen stack">
      <div className="page-head">
        <h1>Paramètres</h1>
      </div>
      <div className="tabs" role="tablist">
        {tabs.map((t) => (
          <button key={t.key} role="tab" aria-selected={current === t.key} className={current === t.key ? "active" : ""} onClick={() => choose(t.key)}>
            {t.label}
          </button>
        ))}
      </div>
      {current === "users" && <Users ctx={ctx} />}
      {current === "backups" && <Backups ctx={ctx} />}
      {current === "appearance" && <ThemeEditor ctx={ctx} />}
      {current === "printer" && <PrinterPanel ctx={ctx} />}
      {current === "scale" && <ScaleSettings ctx={ctx} />}
      {current === "customer" && <CustomerDisplaySettingsPanel />}
      {current === "receipt" && <ReceiptEditor ctx={ctx} />}
    </div>
  );
}

/** Son joué à chaque ouverture du tiroir (réglage propre à ce poste). */
function DrawerSoundRow() {
  const [on, setOn] = useState(drawerSoundEnabled);
  const [style, setStyle] = useState<DrawerSoundStyle>(drawerSoundStyle);
  const pick = (s: DrawerSoundStyle) => {
    setDrawerSoundStyle(s);
    setStyle(s);
    playDrawerSound(true, s);
  };
  return (
    <div className="stack" style={{ gap: 8 }}>
      <label className="row" style={{ margin: 0 }}>
        <input
          type="checkbox"
          style={{ width: "auto", minHeight: 0 }}
          checked={on}
          onChange={(e) => {
            setDrawerSoundEnabled(e.target.checked);
            setOn(e.target.checked);
          }}
        />{" "}
        Jouer un son à l'ouverture du tiroir (sur ce poste)
      </label>
      {on && (
        <div className="row" style={{ gap: 6, paddingInlineStart: 26 }}>
          <div className="segmented">
            <button className={style === "recording" ? "active" : ""} onClick={() => pick("recording")}>Vraie caisse (enregistrement)</button>
            <button className={style === "drawer" ? "active" : ""} onClick={() => pick("drawer")}>Tiroir (synthèse)</button>
            <button className={style === "register" ? "active" : ""} onClick={() => pick("register")}>Ka-tching (synthèse)</button>
          </div>
          <button className="ghost" onClick={() => playDrawerSound(true)}>Écouter</button>
        </div>
      )}
      {on && style === "recording" && <p className="muted small" style={{ margin: 0, paddingInlineStart: 26 }}>{RECORDING_CREDIT}</p>}
    </div>
  );
}
