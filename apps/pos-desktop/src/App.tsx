import { useCallback, useEffect, useMemo, useState } from "react";
import { get, hasToken, post, setToken, type CashSessionView, type PublicActor } from "./api.ts";
import { dictionaries, I18nContext, type Key, type Lang } from "./i18n.ts";
import { Setup } from "./screens/Setup.tsx";
import { Login } from "./screens/Login.tsx";
import { Pos } from "./screens/Pos.tsx";
import { Cash } from "./screens/Cash.tsx";
import { Sales } from "./screens/Sales.tsx";
import { Reports } from "./screens/Reports.tsx";
import { Catalog } from "./screens/Catalog.tsx";
import { Stock } from "./screens/Stock.tsx";
import { Settings } from "./screens/Settings.tsx";
import { time } from "./format.ts";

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

export function App() {
  const [lang, setLangState] = useState<Lang>(() => (localStorage.getItem("thunder.lang") as Lang) || "fr");
  const [theme, setTheme] = useState<string>(() => localStorage.getItem("thunder.theme") || "light");
  const [installation, setInstallation] = useState<Installation | null>(null);
  const [serviceError, setServiceError] = useState<string | null>(null);
  const [actor, setActor] = useState<PublicActor | null>(null);
  const [session, setSession] = useState<CashSessionView | null>(null);
  const [pendingSync, setPendingSync] = useState(0);
  const [failedPrints, setFailedPrints] = useState(0);
  const [screen, setScreen] = useState<Screen>("sell");

  const t = useCallback((k: Key) => dictionaries[lang][k] ?? dictionaries.fr[k], [lang]);
  const setLang = (l: Lang) => {
    setLangState(l);
    localStorage.setItem("thunder.lang", l);
  };
  useEffect(() => {
    document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
    document.documentElement.lang = lang;
  }, [lang]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("thunder.theme", theme);
  }, [theme]);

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

  const refreshSession = useCallback(async () => {
    if (!actor) return;
    try {
      const r = await get<{ session: CashSessionView | null }>("/cash/current");
      setSession(r.session);
      const health = await get<{ pendingOutbox: number; failedPrintJobs: number }>("/health");
      setPendingSync(health.pendingOutbox);
      setFailedPrints(health.failedPrintJobs);
    } catch {
      /* état affiché à la prochaine réussite */
    }
  }, [actor]);

  useEffect(() => {
    void refreshSession();
    const id = setInterval(() => void refreshSession(), 30_000);
    return () => clearInterval(id);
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
    }
  };

  const i18n = { lang, t, setLang };
  let body: React.ReactNode;
  if (serviceError) {
    body = (
      <div className="screen">
        <div className="alert error">
          <strong>{t("serviceDown")}</strong> — {serviceError}
        </div>
        <button onClick={() => void loadInstallation()}>Réessayer</button>
      </div>
    );
  } else if (!installation) {
    body = <div className="screen muted">Connexion au service local…</div>;
  } else if (!installation.initialized) {
    body = <Setup onDone={loadInstallation} />;
  } else if (!ctx) {
    body = <Login installation={installation} onLogin={setActor} />;
  } else {
    const nav: { key: Screen; label: Key; perm?: string }[] = [
      { key: "sell", label: "sell", perm: "sale.create" },
      { key: "cash", label: "cash" },
      { key: "sales", label: "sales" },
      { key: "reports", label: "reports", perm: "reports.own" },
      { key: "catalog", label: "catalog", perm: "catalog.view" },
      { key: "stock", label: "stock", perm: "stock.view" },
      { key: "settings", label: "settings" }
    ];
    body = (
      <div className="shell">
        <header className="topbar">
          <span className="brand">⚡ {t("app")}</span>
          <nav>
            {nav
              .filter((n) => !n.perm || ctx.can(n.perm))
              .map((n) => (
                <button key={n.key} className={screen === n.key ? "active" : ""} onClick={() => setScreen(n.key)}>
                  {t(n.label)}
                </button>
              ))}
          </nav>
          <span className="grow" />
          <button className="ghost" onClick={() => setLang(lang === "fr" ? "ar" : "fr")}>{t("language")}</button>
          <button className="ghost" onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>{theme === "dark" ? t("light") : t("dark")}</button>
          <span className="muted">{ctx.actor.displayName}</span>
          <button onClick={() => void logout()}>{t("logout")}</button>
        </header>
        <main style={{ minHeight: 0, overflow: "hidden" }}>
          {screen === "sell" && <Pos ctx={ctx} />}
          {screen === "cash" && <Cash ctx={ctx} />}
          {screen === "sales" && <Sales ctx={ctx} />}
          {screen === "reports" && <Reports ctx={ctx} />}
          {screen === "catalog" && <Catalog ctx={ctx} />}
          {screen === "stock" && <Stock ctx={ctx} />}
          {screen === "settings" && <Settings ctx={ctx} />}
        </main>
        <footer className="statusbar">
          <span>{installation.tenantName} · {installation.branchName} · {installation.terminalName}</span>
          <span>
            {session ? (
              <span className="badge ok">{t("sessionOpen")} {t("by")} {session.openedByName} {t("since")} {time(session.openedAt)}</span>
            ) : (
              <span className="badge warn">{t("noSession")}</span>
            )}
          </span>
          <span className={`badge ${pendingSync > 0 ? "warn" : "ok"}`}>{pendingSync} {t("pending")}</span>
          {failedPrints > 0 && <span className="badge danger">{failedPrints} {t("printFailed")}</span>}
          <span className="grow" />
          <span>hors ligne : OK · service local 127.0.0.1</span>
        </footer>
      </div>
    );
  }

  return <I18nContext.Provider value={i18n}>{body}</I18nContext.Provider>;
}
