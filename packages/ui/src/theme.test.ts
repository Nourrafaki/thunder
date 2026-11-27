import { describe, expect, it } from "vitest";
import { contrast, ensureContrast, luminance, mix, readableOn } from "./color.js";
import { cssVariables, evaluateTheme, resolveMode, sizeTokens, THEME_PRESETS, type ThemeBody } from "./theme.js";

const withColors = (primary: string, accent = "#0f766e", neutral: ThemeBody["colors"]["neutral"] = "cool"): ThemeBody => ({
  ...THEME_PRESETS.thunder,
  colors: { primary, accent, neutral }
});

describe("couleur", () => {
  it("contraste WCAG de référence", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrast("#ffffff", "#ffffff")).toBeCloseTo(1, 5);
    expect(contrast("#767676", "#ffffff")).toBeGreaterThanOrEqual(4.5); // gris AA de référence
    expect(luminance("#ffffff")).toBeCloseTo(1, 5);
  });
  it("texte lisible automatique et ajustement jusqu'au contraste cible", () => {
    expect(readableOn("#1d4ed8")).toBe("#ffffff");
    expect(readableOn("#fde047")).toBe("#0b0f19");
    const r = ensureContrast("#7dd3fc", ["#ffffff"], 4.5);
    expect(r.adjusted).toBe(true);
    expect(contrast(r.color, "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(mix("#000000", "#ffffff", 0.5)).toBe("#808080");
  });
});

describe("évaluation du thème", () => {
  it("les modèles par métier passent tous les contrôles, en clair et en sombre", () => {
    for (const preset of Object.values(THEME_PRESETS)) {
      const e = evaluateTheme(preset);
      expect(e.errors, preset.name).toEqual([]);
      expect(e.checks.every((c) => c.ok), preset.name).toBe(true);
      expect(e.warnings, preset.name).toEqual([]);
      expect(e.checks.length).toBe(22);
    }
  });
  it("refuse une couleur principale trop claire (boutons invisibles)", () => {
    const e = evaluateTheme(withColors("#fef9c3"));
    expect(e.errors.some((m) => m.includes("trop claire"))).toBe(true);
  });
  it("assombrit le texte d'une couleur moyenne et éclaircit une couleur foncée en mode sombre", () => {
    const e = evaluateTheme(withColors("#0ea5e9", "#f59e0b"));
    expect(e.errors).toEqual([]);
    expect(e.warnings.some((w) => w.includes("ressortent peu"))).toBe(true);
    expect(e.light.primaryText).toBe("#0b0f19"); // texte noir sur bleu ciel
    expect(contrast(e.light.primaryInk, e.light.surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(e.light.accentInk, e.light.surface)).toBeGreaterThanOrEqual(4.5);
    expect(e.warnings.length).toBeGreaterThan(0);
    const dark = evaluateTheme(withColors("#1e1b4b"));
    expect(contrast(dark.dark.primary, dark.dark.bg)).toBeGreaterThanOrEqual(3);
    expect(dark.light.primary).toBe("#1e1b4b");
  });
  it("tout bouton principal a un texte lisible (≥ 4,5:1)", () => {
    for (const c of ["#ff0000", "#00ff00", "#808080", "#7c3aed", "#b45309", "#111111"]) {
      const e = evaluateTheme(withColors(c));
      expect(contrast(e.light.primaryText, e.light.primary), c).toBeGreaterThanOrEqual(4.5);
      expect(contrast(e.dark.primaryText, e.dark.primary), c).toBeGreaterThanOrEqual(4.5);
    }
  });
  it("refuse un format de couleur libre", () => {
    expect(evaluateTheme(withColors("red")).errors[0]).toMatch(/invalide/);
    expect(evaluateTheme(withColors("url(javascript:x)")).errors[0]).toMatch(/invalide/);
  });
});

describe("tailles et variables", () => {
  it("dérive tailles de touches et rayons des choix contrôlés", () => {
    const big = sizeTokens({ shape: { buttons: "pill" }, layout: { ...THEME_PRESETS.thunder.layout, touchSize: "large", tileSize: "large" } });
    const small = sizeTokens({ shape: { buttons: "square" }, layout: { ...THEME_PRESETS.thunder.layout, density: "compact", tileSize: "small" } });
    expect(big.controlHeight).toBeGreaterThan(small.controlHeight);
    expect(big.radiusButton).toBe(999);
    expect(small.controlHeight).toBeGreaterThanOrEqual(40); // cible tactile minimale
  });
  it("produit uniquement des variables CSS connues", () => {
    const e = evaluateTheme(THEME_PRESETS.salon);
    const vars = cssVariables(e.light, e.sizes, 115);
    expect(Object.keys(vars).every((k) => k.startsWith("--"))).toBe(true);
    expect(vars["--font"]).toBe("18px");
  });
  it("mode effectif : préférence personnelle, sinon entreprise, « system » suit Windows", () => {
    expect(resolveMode({ defaultMode: "light" }, { mode: "company" }, true)).toBe("light");
    expect(resolveMode({ defaultMode: "system" }, { mode: "company" }, true)).toBe("dark");
    expect(resolveMode({ defaultMode: "light" }, { mode: "dark" }, false)).toBe("dark");
  });
});

describe("fonds teintés de la couleur principale", () => {
  // Les couleurs proposées dans Paramètres > Apparence (étape 3).
  const offered = ["#0e1116", "#1d4ed8", "#0369a1", "#0f766e", "#15803d", "#946200", "#b4441c", "#b91c1c", "#be185d", "#334155"];
  it("chaque couleur proposée reste lisible avec la page teintée, en clair et en sombre", () => {
    for (const primary of offered) {
      const e = evaluateTheme({ ...THEME_PRESETS.thunder, colors: { ...THEME_PRESETS.thunder.colors, primary, neutral: "brand" } });
      expect(e.errors, primary).toEqual([]);
      expect(e.checks.filter((c) => !c.ok).map((c) => `${c.mode} ${c.label}`), primary).toEqual([]);
    }
  });
  it("le fond clair est une nuance de la couleur, presque blanche", () => {
    const e = evaluateTheme({ ...THEME_PRESETS.thunder, colors: { ...THEME_PRESETS.thunder.colors, primary: "#be185d", neutral: "brand" } });
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(e.light.bg.slice(i, i + 2), 16));
    expect(r).toBeGreaterThan(240);
    expect(r).toBeGreaterThan(g!); // teinte rose : plus de rouge que de vert
    expect(b).toBeGreaterThan(g!);
  });
});

describe("fond personnalisé du mode sombre", () => {
  const dark = (bg: string | null) => ({ ...THEME_PRESETS.thunder, colors: { ...THEME_PRESETS.thunder.colors, darkBackground: bg } });

  it("dérive panneaux et bordures du fond choisi, sans toucher au mode clair", () => {
    const base = evaluateTheme(THEME_PRESETS.thunder);
    const e = evaluateTheme(dark("#1a0f12"));
    expect(e.errors).toEqual([]);
    expect(e.dark.bg).toBe("#1a0f12");
    expect(e.dark.surface).not.toBe(e.dark.bg);
    expect(e.dark.border).not.toBe(e.dark.surface);
    expect(e.light).toEqual(base.light);
    expect(e.checks.filter((c) => c.mode === "dark").every((c) => c.ok)).toBe(true);
  });

  it("tous les fonds proposés passent les contrôles de lisibilité", async () => {
    const { DARK_BACKGROUND_SWATCHES } = await import("./theme.js");
    for (const s of DARK_BACKGROUND_SWATCHES) {
      const e = evaluateTheme(dark(s.color));
      expect(e.errors, s.label).toEqual([]);
      expect(e.checks.every((c) => c.ok), s.label).toBe(true);
    }
  });

  it("refuse un fond trop clair ou invalide, sans perdre les autres couleurs dans l'aperçu", () => {
    const tooLight = evaluateTheme({ ...dark("#5b6b80"), colors: { ...THEME_PRESETS.salon.colors, darkBackground: "#5b6b80" } });
    expect(tooLight.errors[0]).toMatch(/trop clair/);
    expect(tooLight.light.primary).toBe(THEME_PRESETS.salon.colors.primary);
    expect(evaluateTheme(dark("noir")).errors[0]).toMatch(/invalide/);
  });

  it("sans fond personnalisé, le mode sombre suit les tons neutres", () => {
    expect(evaluateTheme(dark(null)).dark.bg).toBe(evaluateTheme(THEME_PRESETS.thunder).dark.bg);
  });
});
