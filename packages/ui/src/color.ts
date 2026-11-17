/**
 * Outils de couleur sans dépendance : sRGB, luminance relative et contraste WCAG 2.x,
 * mélange et ajustement de clarté pour atteindre un contraste cible.
 */

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export const HEX_RE = /^#[0-9a-fA-F]{6}$/;

export function parseHex(hex: string): Rgb {
  if (!HEX_RE.test(hex)) throw new Error(`couleur invalide : ${hex} (format attendu #RRGGBB)`);
  return { r: parseInt(hex.slice(1, 3), 16), g: parseInt(hex.slice(3, 5), 16), b: parseInt(hex.slice(5, 7), 16) };
}

export function toHex({ r, g, b }: Rgb): string {
  const h = (v: number) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0");
  return `#${h(r)}${h(g)}${h(b)}`;
}

function channel(v: number): number {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** Luminance relative WCAG (0 = noir, 1 = blanc). */
export function luminance(hex: string): number {
  const { r, g, b } = parseHex(hex);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** Rapport de contraste WCAG entre deux couleurs (1 à 21). */
export function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Mélange linéaire en sRGB : t = 0 → a, t = 1 → b. */
export function mix(a: string, b: string, t: number): string {
  const x = parseHex(a);
  const y = parseHex(b);
  return toHex({ r: x.r + (y.r - x.r) * t, g: x.g + (y.g - x.g) * t, b: x.b + (y.b - x.b) * t });
}

/** Blanc ou quasi-noir : celui qui contraste le plus avec le fond donné. */
export function readableOn(bg: string, dark = "#0b0f19", light = "#ffffff"): string {
  return contrast(bg, light) >= contrast(bg, dark) ? light : dark;
}

/**
 * Rapproche `color` du noir (ou du blanc) par petits pas jusqu'à atteindre `target`
 * contre tous les fonds donnés. Conserve la teinte autant que possible.
 */
export function ensureContrast(color: string, backgrounds: string[], target: number): { color: string; adjusted: boolean } {
  const worst = (c: string) => Math.min(...backgrounds.map((bg) => contrast(c, bg)));
  if (worst(color) >= target) return { color, adjusted: false };
  const avgBgLum = backgrounds.reduce((s, bg) => s + luminance(bg), 0) / backgrounds.length;
  const toward = avgBgLum > 0.4 ? "#000000" : "#ffffff";
  for (let i = 1; i <= 40; i++) {
    const c = mix(color, toward, i / 40);
    if (worst(c) >= target) return { color: c, adjusted: true };
  }
  return { color: toward, adjusted: true };
}

export function formatRatio(r: number): string {
  return `${(Math.floor(r * 10) / 10).toFixed(1)}:1`;
}
