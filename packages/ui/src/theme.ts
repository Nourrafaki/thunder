import { contrast, ensureContrast, HEX_RE, luminance, mix, parseHex, readableOn } from "./color.js";

function distance(a: string, b: string): number {
  const x = parseHex(a);
  const y = parseHex(b);
  return Math.hypot(x.r - y.r, x.g - y.g, x.b - y.b);
}

/**
 * Thème de l'entreprise (cahier des charges §5.1) : quelques choix contrôlés à partir
 * desquels toutes les couleurs des modes clair et sombre sont dérivées et vérifiées.
 * Aucun CSS libre : uniquement des valeurs structurées, validées ici et par le moteur.
 */

/** « brand » : fonds teintés de la couleur principale (un blanc rosé pour un rose, etc.). */
export type NeutralTone = "cool" | "neutral" | "warm" | "brand";
type BaseTone = Exclude<NeutralTone, "brand">;
const baseTone = (t: NeutralTone): BaseTone => (t === "brand" ? "neutral" : t);
export type ButtonShape = "square" | "rounded" | "pill";
export type Density = "comfortable" | "compact";
export type TouchSize = "standard" | "large";
export type TileSize = "small" | "medium" | "large";
export type ColorMode = "light" | "dark" | "system";

export interface ThemeBody {
  name: string;
  preset: "thunder" | "retail" | "restaurant" | "salon" | "custom";
  brand: {
    displayName: string;
    /** Logo couleur de l'interface (PNG/JPEG/WebP en data URL, redimensionné). */
    logoDataUrl: string | null;
  };
  colors: {
    primary: string;
    accent: string;
    neutral: NeutralTone;
    /**
     * Fond personnalisé du mode sombre (null = fond des tons neutres choisis).
     * Panneaux, zones secondaires et bordures en sont dérivés ; textes vérifiés à 4,5:1.
     */
    darkBackground?: string | null;
  };
  shape: { buttons: ButtonShape };
  layout: {
    density: Density;
    touchSize: TouchSize;
    tileSize: TileSize;
    cartSide: "right" | "left";
    showStockOnTiles: boolean;
    /** Barre de navigation de gauche : claire, sombre (encre) ou de la couleur principale. */
    railStyle?: RailStyle;
    /** Tuiles d'articles : contour fin, fond teinté par catégorie, ou bandeau de couleur. */
    tileStyle?: TileStyle;
    /** Écran de vente : « tiles » = tactile à tuiles ; « scan » = supermarché (ticket, touches de fonction, pavé ×). */
    saleMode?: "tiles" | "scan";
  };
  defaultMode: ColorMode;
}

/** Préférences personnelles limitées : elles n'altèrent jamais l'identité de l'entreprise. */
export interface UserPreferences {
  mode: ColorMode | "company";
  textScale: 90 | 100 | 115 | 130;
  density: Density | "company";
  lang: "fr" | "ar";
}

export const DEFAULT_PREFERENCES: UserPreferences = { mode: "company", textScale: 100, density: "company", lang: "fr" };

interface Neutrals {
  bg: string;
  surface: string;
  surface2: string;
  border: string;
  text: string;
  muted: string;
}

const NEUTRALS: Record<BaseTone, { light: Neutrals; dark: Neutrals }> = {
  cool: {
    light: { bg: "#f3f5f8", surface: "#ffffff", surface2: "#eceff4", border: "#d5dbe3", text: "#0f172a", muted: "#556070" },
    dark: { bg: "#0b1120", surface: "#131b2c", surface2: "#1b2438", border: "#2b364b", text: "#e7ecf3", muted: "#9aa6ba" }
  },
  neutral: {
    light: { bg: "#f4f4f5", surface: "#ffffff", surface2: "#ececee", border: "#d6d6da", text: "#18181b", muted: "#5c5c66" },
    dark: { bg: "#0e0e10", surface: "#18181b", surface2: "#222226", border: "#34343b", text: "#ececee", muted: "#a5a5ae" }
  },
  warm: {
    light: { bg: "#f6f4f1", surface: "#fffdfa", surface2: "#efebe5", border: "#ddd6cc", text: "#1c1917", muted: "#625a52" },
    dark: { bg: "#12100e", surface: "#1c1917", surface2: "#26221f", border: "#3a342f", text: "#eeeae5", muted: "#aba49d" }
  }
};

const STATUS = {
  light: { ok: "#166534", okBg: "#dcfce7", warn: "#854d0e", warnBg: "#fef3c7", danger: "#b91c1c", dangerBg: "#fee2e2" },
  dark: { ok: "#4ade80", okBg: "#0f2a1a", warn: "#fbbf24", warnBg: "#33240a", danger: "#f87171", dangerBg: "#3a1212" }
};

export interface ModeTokens extends Neutrals {
  primary: string;
  primaryText: string;
  primaryHover: string;
  primaryInk: string;
  primarySoft: string;
  accentInk: string;
  accentSoft: string;
  focus: string;
  ok: string;
  okBg: string;
  warn: string;
  warnBg: string;
  danger: string;
  dangerBg: string;
}

export interface ThemeCheck {
  id: string;
  mode: "light" | "dark";
  label: string;
  ratio: number;
  min: number;
  ok: boolean;
}

export interface ThemeEvaluation {
  light: ModeTokens;
  dark: ModeTokens;
  sizes: SizeTokens;
  checks: ThemeCheck[];
  /** Bloquants : le thème ne peut pas être enregistré. */
  errors: string[];
  /** Ajustements automatiques signalés au gérant. */
  warnings: string[];
}

export interface SizeTokens {
  radius: number;
  radiusButton: number;
  controlHeight: number;
  tileMinHeight: number;
  tileMinWidth: number;
  gap: number;
}

export function sizeTokens(body: Pick<ThemeBody, "shape" | "layout">, densityOverride?: Density): SizeTokens {
  const density = densityOverride ?? body.layout.density;
  const compact = density === "compact";
  const large = body.layout.touchSize === "large";
  const control = (compact ? 40 : 46) + (large ? 8 : 0);
  const tile = { small: 72, medium: 92, large: 118 }[body.layout.tileSize] + (compact ? -8 : 0) + (large ? 10 : 0);
  const tileW = { small: 128, medium: 152, large: 184 }[body.layout.tileSize];
  const radius = { square: 4, rounded: 10, pill: 12 }[body.shape.buttons];
  const radiusButton = { square: 4, rounded: 10, pill: 999 }[body.shape.buttons];
  return { radius, radiusButton, controlHeight: control, tileMinHeight: tile, tileMinWidth: tileW, gap: compact ? 8 : 12 };
}

/** Luminance maximale d'un fond de mode sombre (au-delà, ce n'est plus un mode sombre lisible). */
export const DARK_BACKGROUND_MAX_LUMINANCE = 0.06;

/** Fonds sombres proposés dans l'éditeur. */
export const DARK_BACKGROUND_SWATCHES: { color: string; label: string }[] = [
  { color: "#0b1120", label: "Nuit bleue" },
  { color: "#121212", label: "Graphite" },
  { color: "#000000", label: "Noir" },
  { color: "#161b26", label: "Ardoise" },
  { color: "#0e1a14", label: "Forêt" },
  { color: "#160f1f", label: "Aubergine" },
  { color: "#1a0f12", label: "Bordeaux" },
  { color: "#17120e", label: "Café" }
];

/** Panneaux, zones secondaires et bordures dérivés d'un fond sombre choisi. */
export function darkNeutralsFrom(bg: string, tone: NeutralTone): Neutrals {
  const base = NEUTRALS[baseTone(tone)].dark;
  return {
    bg,
    surface: mix(bg, "#ffffff", 0.06),
    surface2: mix(bg, "#ffffff", 0.11),
    border: mix(bg, "#ffffff", 0.2),
    text: base.text,
    muted: base.muted
  };
}

/**
 * Fonds teintés de la couleur principale : la page entière prend une nuance très claire de la marque
 * (presque blanche), les textes restent quasi noirs ; en sombre, des gris très foncés légèrement teintés.
 */
export function brandNeutrals(primary: string, mode: "light" | "dark"): Neutrals {
  const p = HEX_RE.test(primary) ? primary : "#71717a";
  return mode === "light"
    ? {
        bg: mix("#ffffff", p, 0.08),
        surface: mix("#ffffff", p, 0.025),
        surface2: mix("#ffffff", p, 0.13),
        border: mix("#ffffff", p, 0.26),
        text: mix("#121214", p, 0.12),
        muted: mix("#505058", p, 0.16)
      }
    : {
        bg: mix("#0c0c0e", p, 0.1),
        surface: mix("#151518", p, 0.12),
        surface2: mix("#1f1f23", p, 0.14),
        border: mix("#36363c", p, 0.18),
        text: mix("#f2f2f4", p, 0.05),
        muted: mix("#a9a9b1", p, 0.1)
      };
}

function neutralsFor(body: ThemeBody, mode: "light" | "dark"): Neutrals {
  const custom = body.colors.darkBackground;
  if (mode === "dark" && custom && HEX_RE.test(custom)) return darkNeutralsFrom(custom.toLowerCase(), body.colors.neutral);
  if (body.colors.neutral === "brand") return brandNeutrals(body.colors.primary, mode);
  return NEUTRALS[body.colors.neutral][mode];
}

function modeTokens(body: ThemeBody, mode: "light" | "dark", warnings: string[]): ModeTokens {
  const n = neutralsFor(body, mode);
  const s = STATUS[mode];
  let primary = body.colors.primary;
  if (mode === "dark") {
    // En sombre, une couleur de marque foncée disparaîtrait : on l'éclaircit jusqu'à 3:1 contre le fond.
    // Marque quasi noire (style « encre ») : en sombre elle s'inverse en quasi blanc, comme une caisse noir et blanc.
    if (contrast(primary, "#ffffff") >= 15) primary = n.text;
    const fixed = ensureContrast(primary, [n.bg, n.surface], 3);
    // Dérivation normale du mode sombre : pas d'avertissement.
    primary = fixed.color;
  }
  const primaryText = readableOn(primary);
  const primaryHover = mix(primary, mode === "light" ? "#000000" : "#ffffff", 0.12);
  const primarySoft = mix(n.surface, primary, mode === "light" ? 0.12 : 0.22);
  const ink = ensureContrast(primary, [n.surface, n.bg, primarySoft], 4.5);
  if (ink.adjusted && mode === "light") warnings.push("Texte en couleur principale : teinte assombrie pour rester lisible (4,5:1).");
  const accentInk = ensureContrast(body.colors.accent, [n.surface, n.bg], 4.5);
  if (accentInk.adjusted && mode === "light") warnings.push("Prix et montants : couleur d'accent assombrie pour rester lisible (4,5:1).");
  return {
    ...n,
    primary,
    primaryText,
    primaryHover,
    primaryInk: ink.color,
    primarySoft,
    accentInk: accentInk.color,
    accentSoft: mix(n.surface, body.colors.accent, mode === "light" ? 0.14 : 0.24),
    focus: mix(primary, n.surface, 0.35),
    ...s
  };
}

/** Calcule les jetons des deux modes et vérifie toutes les paires texte/fond utilisées par l'interface. */
export function evaluateTheme(body: ThemeBody): ThemeEvaluation {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!HEX_RE.test(body.colors.primary)) errors.push("Couleur primary invalide (format #RRGGBB).");
  if (!HEX_RE.test(body.colors.accent)) errors.push("Couleur accent invalide (format #RRGGBB).");
  const darkBg = body.colors.darkBackground;
  if (darkBg != null) {
    if (!HEX_RE.test(darkBg)) errors.push("Fond du mode sombre invalide (format #RRGGBB).");
    else if (luminance(darkBg) > DARK_BACKGROUND_MAX_LUMINANCE)
      errors.push("Fond du mode sombre trop clair : choisir une teinte plus foncée pour que les textes restent lisibles.");
  }
  if (errors.length) {
    // Aperçu de repli : seules les valeurs invalides sont remplacées, les autres choix restent visibles.
    const c = body.colors;
    const fallback = {
      ...body,
      colors: {
        ...c,
        primary: HEX_RE.test(c.primary) ? c.primary : "#1d4ed8",
        accent: HEX_RE.test(c.accent) ? c.accent : "#0f766e",
        darkBackground: null
      }
    };
    const e = evaluateTheme(fallback);
    return { ...e, errors, warnings: [] };
  }
  const lightBg = neutralsFor(body, "light").bg;
  const fill = contrast(body.colors.primary, lightBg);
  // Le libellé du bouton reste lisible (texte noir ou blanc choisi automatiquement) ; seule une couleur
  // quasi identique au fond est refusée, une couleur vive peu contrastée est signalée.
  if (fill < 1.5) errors.push(`Couleur principale trop claire : boutons invisibles sur fond clair (${fill.toFixed(1)}:1).`);
  else if (fill < 3) warnings.push(`Couleur principale claire : les boutons ressortent peu du fond (${fill.toFixed(1)}:1, 3:1 recommandé).`);

  const light = modeTokens(body, "light", warnings);
  const dark = modeTokens(body, "dark", warnings);
  const checks: ThemeCheck[] = [];
  const add = (id: string, mode: "light" | "dark", label: string, a: string, b: string, min: number) => {
    const ratio = contrast(a, b);
    checks.push({ id, mode, label, ratio, min, ok: ratio >= min });
  };
  for (const [mode, t] of [["light", light], ["dark", dark]] as const) {
    add("text", mode, "Texte principal sur le fond", t.text, t.bg, 4.5);
    add("text-surface", mode, "Texte sur les panneaux", t.text, t.surface, 4.5);
    add("muted", mode, "Texte secondaire", t.muted, t.surface, 4.5);
    add("button", mode, "Texte des boutons principaux", t.primaryText, t.primary, 4.5);
    add("button-bg", mode, "Bouton principal visible sur le fond", t.primary, t.bg, 3);
    add("ink", mode, "Liens et onglets actifs", t.primaryInk, t.surface, 4.5);
    add("ink-soft", mode, "Élément sélectionné", t.primaryInk, t.primarySoft, 4.5);
    add("accent", mode, "Prix et montants (accent)", t.accentInk, t.surface, 4.5);
    add("ok", mode, "Statut « OK »", t.ok, t.okBg, 4.5);
    add("warn", mode, "Statut « attention »", t.warn, t.warnBg, 4.5);
    add("danger", mode, "Statut « erreur »", t.danger, t.dangerBg, 4.5);
  }
  for (const c of checks) if (!c.ok && c.id !== "button-bg") errors.push(`${c.label} (${c.mode === "light" ? "clair" : "sombre"}) : ${c.ratio.toFixed(1)}:1 < ${c.min}:1.`);
  if (distance(body.colors.primary, body.colors.accent) < 60) warnings.push("Couleurs principale et d'accent très proches : l'accent se distingue peu.");
  return { light, dark, sizes: sizeTokens(body), checks, errors, warnings: [...new Set(warnings)] };
}

/** Variables CSS appliquées par l'interface (aucune autre propriété n'est modifiable). */
export function cssVariables(t: ModeTokens, sizes: SizeTokens, textScale = 100): Record<string, string> {
  return {
    "--bg": t.bg,
    "--surface": t.surface,
    "--surface-2": t.surface2,
    "--border": t.border,
    "--text": t.text,
    "--muted": t.muted,
    "--primary": t.primary,
    "--primary-text": t.primaryText,
    "--primary-hover": t.primaryHover,
    "--primary-ink": t.primaryInk,
    "--primary-soft": t.primarySoft,
    "--accent": t.accentInk,
    "--accent-soft": t.accentSoft,
    "--focus": t.focus,
    "--ok": t.ok,
    "--ok-bg": t.okBg,
    "--warn": t.warn,
    "--warn-bg": t.warnBg,
    "--danger": t.danger,
    "--danger-bg": t.dangerBg,
    "--radius": `${sizes.radius}px`,
    "--radius-btn": `${sizes.radiusButton}px`,
    "--control-h": `${sizes.controlHeight}px`,
    "--tile": `${sizes.tileMinHeight}px`,
    "--tile-w": `${sizes.tileMinWidth}px`,
    "--gap": `${sizes.gap}px`,
    "--font": `${Math.round((16 * textScale) / 100)}px`
  };
}

export type RailStyle = "light" | "dark" | "brand";
export type TileStyle = "outline" | "tinted" | "banner";

const base = (over: Partial<ThemeBody> & Pick<ThemeBody, "name" | "preset" | "colors">): ThemeBody => ({
  brand: { displayName: "", logoDataUrl: null },
  shape: { buttons: "rounded" },
  layout: { density: "comfortable", touchSize: "standard", tileSize: "medium", cartSide: "right", showStockOnTiles: true, railStyle: "dark", tileStyle: "outline" },
  defaultMode: "light",
  ...over
});

/** Modèles de départ par métier (§5.1) : couleurs, densité et disposition adaptées. */
export const THEME_PRESETS: Record<"thunder" | "retail" | "restaurant" | "salon", ThemeBody> = {
  // Identité Thunder (maquette de marque) : « Orage » #0E1116 pour les actions, neutres chauds. L'accent est l'or
  // lisible de l'« Éclair » (#FFC400 reste réservé au logo et à l'animation : trop clair pour du texte sur fond clair).
  thunder: base({ name: "Thunder", preset: "thunder", colors: { primary: "#0E1116", accent: "#946200", neutral: "warm" } }),
  retail: base({
    name: "Commerce",
    preset: "retail",
    colors: { primary: "#047857", accent: "#1d4ed8", neutral: "cool" },
    layout: { density: "compact", touchSize: "standard", tileSize: "small", cartSide: "right", showStockOnTiles: true, railStyle: "light", tileStyle: "banner", saleMode: "scan" },
    shape: { buttons: "square" }
  }),
  restaurant: base({
    name: "Restaurant",
    preset: "restaurant",
    colors: { primary: "#b4441c", accent: "#15803d", neutral: "warm" },
    layout: { density: "comfortable", touchSize: "large", tileSize: "large", cartSide: "right", showStockOnTiles: false, railStyle: "brand", tileStyle: "tinted" },
    shape: { buttons: "pill" }
  }),
  salon: base({
    name: "Salon",
    preset: "salon",
    colors: { primary: "#be185d", accent: "#0f766e", neutral: "brand" },
    layout: { density: "comfortable", touchSize: "standard", tileSize: "medium", cartSide: "right", showStockOnTiles: false, railStyle: "brand", tileStyle: "outline" },
    shape: { buttons: "pill" }
  })
};

export function presetForActivity(activity: string): ThemeBody {
  if (activity === "restaurant") return THEME_PRESETS.restaurant;
  if (activity === "salon") return THEME_PRESETS.salon;
  // Commerce / supermarché : style compact, beaucoup d'articles à l'écran.
  if (activity === "retail") return THEME_PRESETS.retail;
  return THEME_PRESETS.thunder;
}

/** Mode effectif : préférence de l'utilisateur, sinon défaut de l'entreprise ; « system » suit Windows. */
export function resolveMode(theme: Pick<ThemeBody, "defaultMode">, prefs: Pick<UserPreferences, "mode">, systemDark: boolean): "light" | "dark" {
  const m = prefs.mode === "company" ? theme.defaultMode : prefs.mode;
  if (m === "system") return systemDark ? "dark" : "light";
  return m;
}
