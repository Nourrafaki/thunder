import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { get, hasToken, post, setToken, type CashSessionView, type PublicActor } from "./api.ts";
import { dictionaries, I18nContext, type Key, type Lang } from "./i18n.ts";
import { Icon, type IconName } from "./icons.tsx";
import { useTheme } from "./theme.tsx";
import { Setup } from "./screens/Setup.tsx";
import { Login } from "./screens/Login.tsx";
import { Pos } from "./screens/Pos.tsx";
import { Cash } from "./screens/Cash.tsx";
import { Sales } from "./screens/Sales.tsx";
import { Reports } from "./screens/Reports.tsx";
import { Catalog } from "./screens/Catalog.tsx";
import { Stock } from "./screens/Stock.tsx";
import { Settings } from "./screens/Settings.tsx";
import { ChangePin } from "./screens/ChangePin.tsx";
import { time } from "./format.ts";
import { Splash } from "./brand.tsx";

type Screen = "sell" | "cash" | "sales" | "reports" | "catalog" | "stock" | "settings";

export interface Installation {
  initialized: boolean;
  tenantName?: string;
  currency?: string;
  branchName?: string;
  terminalName?: string;
  activity?: string;
}

export interface AppContextValue {
  actor: PublicActor;
  installation: Installation;
  currency: string;
  session: CashSessionView | null;
  refreshSession: () => Promise<void>;
  can: (p: string) => boolean;
}

const ROLE_LABELS: Record<string, string> = {
  owner: "Gérant",
  branch_manager: "Responsable",
  cashier: "Caissier",
  accountant: "Comptable"
};

export function App() {
  const { theme, prefs, setPrefs, mode, pendingTheme, loadUserPrefs, resetUserPrefs } = useTheme();
  const lang: Lang = prefs.lang;
  const [installation, setInstallation] = useState<Installation | null>(null);
  const [serviceError, setServiceError] = useState<string | null>(null);
  const [actor, setActor] = useState<PublicActor | null>(null);
  const [session, setSession] = useState<CashSessionView | null>(null);
  const [pendingSync, setPendingSync] = useState(0);
  const [failedPrints, setFailedPrints] = useState(0);
  const [backupSummary, setBackupSummary] = useState<{ level: "ok" | "warn" | "danger"; message: string | null; short: string | null; lastLocalAt: string | null; pendingRestore: boolean } | null>(null);
  const [screen, setScreen] = useState<Screen>("sell");
  const [menuOpen, setMenuOpen] = useState(false);
  const [pinOpen, setPinOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const [appMenuOpen, setAppMenuOpen] = useState(false);
  // Animation d'ouverture : une fois par lancement de l'application (pas à chaque connexion de caissier).
  const [splash, setSplash] = useState(() => {
    try {
      return window.location.hash === "#splash" || !sessionStorage.getItem("thunder.splashed");
    } catch {
      return true;
    }
  });
  const endSplash = useCallback(() => {
    setSplash(false);
    try {
      sessionStorage.setItem("thunder.splashed", "1");
    } catch {
      /* stockage indisponible : l'animation rejouera au prochain chargement */
    }
  }, []);
  const appMenuRef = useRef<HTMLDivElement>(null);

  const t = useCallback((k: Key) => dictionaries[lang][k] ?? dictionaries.fr[k], [lang]);
  const setLang = (l: Lang) => void setPrefs({ lang: l });

  const loadInstallation = useCallback(async () => {
    try {
      setInstallation(await get<Installation>("/setup/status"));
      setServiceError(null);
    } catch (e) {
      setServiceError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void loadInstallation();
    const onUnauth = () => setActor(null);
    window.addEventListener("thunder:unauthenticated", onUnauth);
    return () => window.removeEventListener("thunder:unauthenticated", onUnauth);
  }, [loadInstallation]);

  useEffect(() => {
    if (!installation?.initialized || actor || !hasToken()) return;
    get<PublicActor>("/auth/me").then(setActor).catch(() => setToken(null));
  }, [installation, actor]);

  useEffect(() => {
    if (actor) void loadUserPrefs();
  }, [actor, loadUserPrefs]);

  useEffect(() => {
    if (!appMenuOpen) return;
    const close = (e: MouseEvent) => {
      if (appMenuRef.current && !appMenuRef.current.contains(e.target as Node)) setAppMenuOpen(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [appMenuOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [menuOpen]);

  const refreshSession = useCallback(async () => {
    if (!actor) return;
    try {
      const r = await get<{ session: CashSessionView | null }>("/cash/current");
      setSession(r.session);
      const health = await get<{ pendingOutbox: number; failedPrintJobs: number }>("/health");
      setPendingSync(health.pendingOutbox);
      setFailedPrints(health.failedPrintJobs);
      setBackupSummary(await get("/backup/summary"));
    } catch {
      /* état affiché à la prochaine réussite */
    }
  }, [actor]);

  useEffect(() => {
    void refreshSession();
    const id = setInterval(() => void refreshSession(), 30_000);
    const onBackup = () => void refreshSession();
    window.addEventListener("thunder:backup-changed", onBackup);
    return () => {
      clearInterval(id);
      window.removeEventListener("thunder:backup-changed", onBackup);
    };
  }, [refreshSession]);

  const ctx = useMemo<AppContextValue | null>(
    () =>
      actor && installation
        ? { actor, installation, currency: installation.currency ?? "MAD", session, refreshSession, can: (p) => actor.permissions.includes(p) }
        : null,
    [actor, installation, session, refreshSession]
  );

  const logout = async () => {
    try {
      await post("/auth/logout");
    } finally {
      setToken(null);
      setActor(null);
      setSession(null);
      setScreen("sell");
      setMenuOpen(false);
      resetUserPrefs();
    }
  };

  const i18n = { lang, t, setLang };
  const brandName = theme.brand.displayName || installation?.tenantName || "Thunder";
  let body: React.ReactNode;
  if (serviceError) {
    body = (
      <div className="login">
        <div className="card" style={{ gridTemplateColumns: "1fr", maxWidth: 560 }}>
          <div className="alert error">
            <strong>{t("serviceDown")}</strong>
            <div className="small">{serviceError}</div>
          </div>
          <button className="primary" onClick={() => void loadInstallation()}>Réessayer</button>
        </div>
      </div>
    );
  } else if (!installation) {
    body = <div className="login muted">Connexion au service local…</div>;
  } else if (!installation.initialized) {
    body = <Setup onDone={loadInstallation} />;
  } else if (!ctx) {
    body = <Login installation={installation} onLogin={setActor} />;
  } else {
    const nav: { key: Screen; label: Key; icon: IconName; perm?: string; hint: string }[] = [
      { key: "sell", label: "sell", icon: "cart", perm: "sale.create", hint: "Encaisser une commande" },
      { key: "cash", label: "cash", icon: "cash", hint: "Ouverture, mouvements, clôture" },
      { key: "sales", label: "sales", icon: "receipt", hint: "Tickets, réimpression, retours" },
      { key: "reports", label: "reports", icon: "chart", perm: "reports.own", hint: "Chiffre du jour, employés" },
      { key: "catalog", label: "catalog", icon: "box", perm: "catalog.view", hint: "Articles, prix, catégories" },
      { key: "stock", label: "stock", icon: "layers", perm: "stock.view", hint: "Niveaux et ajustements" },
      { key: "settings", label: "settings", icon: "settings", hint: "Utilisateurs, apparence, imprimante" }
    ];
    const visibleNav = nav.filter((n) => !n.perm || ctx.can(n.perm));
    const currentNav = nav.find((n) => n.key === screen) ?? nav[0]!;
    const initials = ctx.actor.displayName.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
    const roles = ctx.actor.roleCodes.map((r) => ROLE_LABELS[r] ?? r).join(", ");
    body = (
      <div className="shell no-status">
        <header className="topbar">
          <div className="brand">
            {theme.brand.logoDataUrl ? <img src={theme.brand.logoDataUrl} alt={brandName} /> : <span className="mark">{brandName.slice(0, 1).toUpperCase()}</span>}
            <span className="name">{brandName}</span>
          </div>
          <div ref={appMenuRef} style={{ position: "relative" }}>
            <button className={`menu-btn${appMenuOpen ? " open" : ""}`} onClick={() => setAppMenuOpen((o) => !o)} aria-expanded={appMenuOpen}>
              <Icon name="menu" size={20} />
              <span>{t(currentNav.label)}</span>
            </button>
            {appMenuOpen && (
              <div className="appmenu">
                <div className="appmenu-grid">
                  {visibleNav.map((n) => (
                    <button key={n.key} className={screen === n.key ? "active" : ""} onClick={() => { setScreen(n.key); setAppMenuOpen(false); }}>
                      <span className="appmenu-icon"><Icon name={n.icon} size={26} /></span>
                      <span className="appmenu-label">{t(n.label)}</span>
                      <span className="appmenu-hint">{n.hint}</span>
                    </button>
                  ))}
                </div>
                <div className="appmenu-foot">
                  <span>{installation.branchName} · {installation.terminalName}</span>
                  <span className="grow" />
                  <span title="Ventes enregistrées sur ce poste, en attente d'envoi vers le serveur central">
                    <Icon name="cloud" size={14} /> {pendingSync} à synchroniser
                  </span>
                  <span><Icon name="shield" size={14} /> Fonctionne hors ligne</span>
                </div>
              </div>
            )}
          </div>
          {screen !== "sell" && ctx.can("sale.create") && (
            <button className="back-to-sale" onClick={() => setScreen("sell")}>
              <Icon name="cart" />
              Retour à la vente
            </button>
          )}
          <span className="grow" />
          <div className="indicators">
            {pendingTheme && <span className="pill brand">Nouveau thème après la vente</span>}
            {failedPrints > 0 && (
              <button className="pill danger" onClick={() => setScreen("sales")}>
                <Icon name="printer" size={15} /> {failedPrints} {t("printFailed").toLowerCase()}
              </button>
            )}
            {backupSummary && backupSummary.level !== "ok" && (
              <button className={`pill ${backupSummary.level === "warn" ? "warn" : "danger"}`} title={backupSummary.message ?? undefined} onClick={() => setScreen("settings")}>
                <Icon name="alert" size={15} />
                {backupSummary.pendingRestore ? "Restauration prête : relancer" : (backupSummary.short ?? "Sauvegarde à vérifier")}
              </button>
            )}
            <button className={`pill ${session ? "ok" : "warn"}`} onClick={() => setScreen("cash")} title={session ? `${t("sessionOpen")} · ${session.openedByName} · ${time(session.openedAt)}` : t("noSession")}>
              <span className="pill-dot" />
              {session ? "Caisse ouverte" : "Caisse fermée"}
            </button>
          </div>
          <div ref={menuRef} style={{ position: "relative" }}>
            <button className="user-chip" onClick={() => setMenuOpen((o) => !o)} aria-expanded={menuOpen}>
              <span className="avatar">{initials}</span>
              <span style={{ textAlign: "start", lineHeight: 1.15 }}>
                <span style={{ display: "block" }}>{ctx.actor.displayName}</span>
                <span className="muted small">{roles}</span>
              </span>
            </button>
            {menuOpen && (
              <div className="popover stack" style={{ top: 52, insetInlineEnd: 0 }}>
                <div className="section-title">Mes préférences</div>
                <div>
                  <label>Affichage</label>
                  <div className="segmented">
                    {(
                      [
                        ["company", "Entreprise"],
                        ["light", "Clair"],
                        ["dark", "Sombre"],
                        ["system", "Système"]
                      ] as const
                    ).map(([v, l]) => (
                      <button key={v} className={prefs.mode === v ? "active" : ""} onClick={() => void setPrefs({ mode: v })}>
                        {l}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <label>Taille du texte</label>
                  <div className="segmented">
                    {([90, 100, 115, 130] as const).map((v) => (
                      <button key={v} className={prefs.textScale === v ? "active" : ""} onClick={() => void setPrefs({ textScale: v })}>
                        {v} %
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <label>Densité</label>
                  <div className="segmented">
                    {(
                      [
                        ["company", "Entreprise"],
                        ["comfortable", "Confortable"],
                        ["compact", "Compacte"]
                      ] as const
                    ).map(([v, l]) => (
                      <button key={v} className={prefs.density === v ? "active" : ""} onClick={() => void setPrefs({ density: v })}>
                        {l}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <label>Langue</label>
                  <div className="segmented">
                    <button className={lang === "fr" ? "active" : ""} onClick={() => setLang("fr")}>Français</button>
                    <button className={lang === "ar" ? "active" : ""} onClick={() => setLang("ar")}>العربية</button>
                  </div>
                </div>
                <p className="muted small" style={{ margin: 0 }}>Ces choix ne concernent que vous. Les couleurs et le logo restent ceux de l'entreprise.</p>
                <button onClick={() => { setMenuOpen(false); setPinOpen(true); }}>
                  <Icon name="user" />
                  Changer mon PIN
                </button>
                <button onClick={() => void logout()}>
                  <Icon name="logout" />
                  {t("logout")}
                </button>
              </div>
            )}
          </div>
        </header>
        {pinOpen && <ChangePin onClose={() => setPinOpen(false)} />}
        <main style={{ minHeight: 0, overflow: "hidden" }}>
          {screen === "sell" && <Pos ctx={ctx} />}
          {screen === "cash" && <Cash ctx={ctx} />}
          {screen === "sales" && <Sales ctx={ctx} />}
          {screen === "reports" && <Reports ctx={ctx} />}
          {screen === "catalog" && <Catalog ctx={ctx} />}
          {screen === "stock" && <Stock ctx={ctx} />}
          {screen === "settings" && <Settings ctx={ctx} />}
        </main>
      </div>
    );
  }

  return (
    <I18nContext.Provider value={i18n}>
      {body}
      {splash && <Splash ready={installation !== null || serviceError !== null} onDone={endSplash} />}
    </I18nContext.Provider>
  );
}
