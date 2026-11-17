import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { cssVariables, DEFAULT_PREFERENCES, evaluateTheme, resolveMode, sizeTokens, THEME_PRESETS, type ThemeBody, type UserPreferences } from "@thunder/ui";
import { get, hasToken, post } from "./api.ts";

/**
 * Applique le thème de l'entreprise et les préférences de l'utilisateur via des variables CSS.
 * Un nouveau thème reçu pendant une vente est mis en attente puis appliqué entre deux ventes
 * (§5.1 : ne pas déplacer les boutons pendant un encaissement).
 */

interface ThemeContextValue {
  theme: ThemeBody;
  themeVersion: number;
  prefs: UserPreferences;
  mode: "light" | "dark";
  pendingTheme: boolean;
  setPrefs: (p: Partial<UserPreferences>) => Promise<void>;
  /** La caisse signale une vente en cours : les changements de disposition attendent. */
  setPosBusy: (busy: boolean) => void;
  refreshTheme: () => Promise<void>;
  loadUserPrefs: () => Promise<void>;
  resetUserPrefs: () => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function useTheme(): ThemeContextValue {
  const v = useContext(ThemeContext);
  if (!v) throw new Error("ThemeProvider manquant");
  return v;
}

const LOCAL_KEY = "thunder.prefs.local";

function readLocalPrefs(): UserPreferences {
  try {
    const raw = localStorage.getItem(LOCAL_KEY);
    return raw ? { ...DEFAULT_PREFERENCES, ...(JSON.parse(raw) as Partial<UserPreferences>) } : DEFAULT_PREFERENCES;
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

function writeLocalPrefs(p: UserPreferences): void {
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify({ lang: p.lang }));
  } catch {
    /* stockage indisponible : préférence non mémorisée sur ce poste */
  }
}

/** Applique un thème à un élément (document entier ou cadre d'aperçu). */
export function themeStyle(body: ThemeBody, mode: "light" | "dark", prefs: Pick<UserPreferences, "textScale" | "density"> = DEFAULT_PREFERENCES): Record<string, string> {
  const ev = evaluateTheme(body);
  const sizes = sizeTokens(body, prefs.density === "company" ? undefined : prefs.density);
  return cssVariables(mode === "dark" ? ev.dark : ev.light, sizes, prefs.textScale);
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [active, setActive] = useState<{ body: ThemeBody; version: number }>({ body: THEME_PRESETS.thunder, version: 0 });
  const [pendingFlag, setPendingFlag] = useState(false);
  const [prefs, setPrefsState] = useState<UserPreferences>(readLocalPrefs);
  const [systemDark, setSystemDark] = useState(() => window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false);
  const busy = useRef(false);
  const activeRef = useRef(active);
  const pendingRef = useRef<{ body: ThemeBody; version: number } | null>(null);

  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!mq) return;
    const on = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);

  const apply = useCallback((t: { body: ThemeBody; version: number }) => {
    activeRef.current = t;
    pendingRef.current = null;
    setPendingFlag(false);
    setActive(t);
  }, []);

  const refreshTheme = useCallback(async () => {
    try {
      const t = await get<{ body: ThemeBody; version: number }>("/theme/active");
      const cur = activeRef.current;
      if (cur.version === t.version && JSON.stringify(cur.body) === JSON.stringify(t.body)) return;
      if (busy.current) {
        pendingRef.current = t;
        setPendingFlag(true);
      } else apply(t);
    } catch {
      /* hors service : on garde le dernier thème valide */
    }
  }, [apply]);

  useEffect(() => {
    void refreshTheme();
    const id = setInterval(() => void refreshTheme(), 60_000);
    const onFocus = () => void refreshTheme();
    window.addEventListener("focus", onFocus);
    window.addEventListener("thunder:theme-changed", onFocus);
    return () => {
      clearInterval(id);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("thunder:theme-changed", onFocus);
    };
  }, [refreshTheme]);

  const setPosBusy = useCallback(
    (b: boolean) => {
      busy.current = b;
      if (!b && pendingRef.current) apply(pendingRef.current);
    },
    [apply]
  );

  const loadUserPrefs = useCallback(async () => {
    if (!hasToken()) return;
    try {
      const p = await get<UserPreferences>("/me/preferences");
      setPrefsState(p);
      writeLocalPrefs(p);
    } catch {
      /* préférences locales conservées */
    }
  }, []);

  const resetUserPrefs = useCallback(() => setPrefsState((p) => ({ ...DEFAULT_PREFERENCES, lang: p.lang })), []);

  const setPrefs = useCallback(async (patch: Partial<UserPreferences>) => {
    setPrefsState((p) => {
      const next = { ...p, ...patch };
      writeLocalPrefs(next);
      return next;
    });
    if (hasToken()) {
      try {
        setPrefsState(await post<UserPreferences>("/me/preferences", patch));
      } catch {
        /* enregistrement local seulement */
      }
    }
  }, []);

  const mode = resolveMode(active.body, prefs, systemDark);

  useEffect(() => {
    const root = document.documentElement;
    for (const [k, v] of Object.entries(themeStyle(active.body, mode, prefs))) root.style.setProperty(k, v);
    root.dataset.mode = mode;
    root.dir = prefs.lang === "ar" ? "rtl" : "ltr";
    root.lang = prefs.lang;
    document.title = `${active.body.brand.displayName || "Thunder"} — Caisse`;
  }, [active, mode, prefs]);

  const value = useMemo<ThemeContextValue>(
    () => ({
      theme: active.body,
      themeVersion: active.version,
      prefs,
      mode,
      pendingTheme: pendingFlag,
      setPrefs,
      setPosBusy,
      refreshTheme,
      loadUserPrefs,
      resetUserPrefs
    }),
    [active, prefs, mode, pendingFlag, setPrefs, setPosBusy, refreshTheme, loadUserPrefs, resetUserPrefs]
  );
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}
