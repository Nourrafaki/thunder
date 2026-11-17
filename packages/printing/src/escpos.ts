/**
 * Encodeur ESC/POS (imprimantes thermiques compatibles Epson : XPrinter, Rongta, etc.).
 *
 *  - Mode texte : rapide, page de code configurable (PC858 par défaut : accents français + €).
 *    Ne convient pas à l'arabe (formes contextuelles et sens de lecture).
 *  - Mode image (raster GS v 0) : l'interface dessine le ticket (arabe, logo) puis envoie
 *    un bitmap 1 bit ; l'encodeur le découpe en bandes pour les tampons limités.
 *
 * Aucun accès matériel ici : ce module ne fait que produire des octets, testables.
 */
import { type ReceiptLayout, type ReceiptLine, lineToText } from "./index.js";

const ESC = 0x1b;
const GS = 0x1d;

export type CodePageName = "cp858" | "cp850" | "cp437";

export interface CodePage {
  name: CodePageName;
  /** Valeur n de la commande ESC t n (dépend du modèle ; voir la fiche de l'imprimante). */
  escT: number;
}

export const CODE_PAGES: Record<CodePageName, CodePage> = {
  cp858: { name: "cp858", escT: 19 },
  cp850: { name: "cp850", escT: 2 },
  cp437: { name: "cp437", escT: 0 }
};

// Moitié haute (0x80–0xFF) de la page de code 850 ; 858 est identique sauf 0xD5 = €.
const CP850_HIGH =
  "ÇüéâäàåçêëèïîìÄÅ" +
  "ÉæÆôöòûùÿÖÜø£Ø×ƒ" +
  "áíóúñÑªº¿®¬½¼¡«»" +
  "░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐" +
  "└┴┬├─┼ãÃ╚╔╩╦╠═╬¤" +
  "ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀" +
  "ÓßÔÒõÕµþÞÚÛÙýÝ¯´" +
  "­±‗¾¶§÷¸°¨·¹³²■ ";

const CP437_HIGH =
  "ÇüéâäàåçêëèïîìÄÅ" +
  "ÉæÆôöòûùÿÖÜ¢£¥₧ƒ" +
  "áíóúñÑªº¿⌐¬½¼¡«»" +
  "░▒▓│┤╡╢╖╕╣║╗╝╜╛┐" +
  "└┴┬├─┼╞╟╚╔╩╦╠═╬╧" +
  "╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀" +
  "αßΓπΣσµτΦΘΩδ∞φε∩" +
  "≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ";

const tableCache = new Map<CodePageName, Map<string, number>>();

function tableFor(cp: CodePageName): Map<string, number> {
  const cached = tableCache.get(cp);
  if (cached) return cached;
  let high = cp === "cp437" ? CP437_HIGH : CP850_HIGH;
  if (cp === "cp858") high = high.slice(0, 0x55) + "€" + high.slice(0x56);
  const map = new Map<string, number>();
  [...high].forEach((ch, i) => map.set(ch, 0x80 + i));
  tableCache.set(cp, map);
  return map;
}

/**
 * Encode une chaîne dans la page de code choisie. Un caractère absent est d'abord
 * simplifié (é → e), sinon remplacé par « ? » : l'impression ne doit jamais échouer pour un libellé.
 */
export function encodeText(text: string, cp: CodePageName = "cp858"): number[] {
  const table = tableFor(cp);
  const out: number[] = [];
  for (const ch of text.normalize("NFC")) {
    const code = ch.codePointAt(0)!;
    if (code === 0x0a) out.push(0x0a);
    else if (code >= 0x20 && code < 0x7f) out.push(code);
    else {
      const mapped = table.get(ch);
      if (mapped !== undefined) out.push(mapped);
      else {
        const base = ch.normalize("NFD").replace(/[̀-ͯ]/g, "");
        const b = base.codePointAt(0) ?? 0x3f;
        out.push(base.length === 1 && b >= 0x20 && b < 0x7f ? b : table.get(base) ?? 0x3f);
      }
    }
  }
  return out;
}

export interface EscPosOptions {
  codePage?: CodePageName;
  /** Remplace la valeur ESC t par défaut si le modèle numérote ses pages autrement. */
  escT?: number;
  cut?: boolean;
  openDrawer?: boolean;
  /** Lignes vides avant la coupe (la tête d'impression est au-dessus du massicot). */
  feedBeforeCut?: number;
}

export class EscPosBuilder {
  private readonly bytes: number[] = [];

  constructor(private readonly codePage: CodePageName = "cp858") {}

  raw(...b: number[]): this {
    this.bytes.push(...b);
    return this;
  }
  init(escT?: number): this {
    this.raw(ESC, 0x40);
    return this.raw(ESC, 0x74, escT ?? CODE_PAGES[this.codePage].escT);
  }
  align(a: "left" | "center" | "right"): this {
    return this.raw(ESC, 0x61, a === "left" ? 0 : a === "center" ? 1 : 2);
  }
  bold(on: boolean): this {
    return this.raw(ESC, 0x45, on ? 1 : 0);
  }
  /** Double hauteur seulement : la largeur des colonnes reste inchangée. */
  tall(on: boolean): this {
    return this.raw(GS, 0x21, on ? 0x01 : 0x00);
  }
  text(s: string): this {
    this.bytes.push(...encodeText(s, this.codePage));
    return this;
  }
  line(s = ""): this {
    return this.text(s).raw(0x0a);
  }
  feed(n: number): this {
    return this.raw(ESC, 0x64, Math.max(0, Math.min(255, n)));
  }
  /** Coupe partielle (GS V 66 n : avance n points puis coupe). */
  cut(): this {
    return this.raw(GS, 0x56, 0x42, 0x00);
  }
  /** Impulsion tiroir-caisse sur la broche 2 (ESC p 0 t1 t2). */
  drawerPulse(): this {
    return this.raw(ESC, 0x70, 0x00, 0x19, 0xfa);
  }
  /**
   * Image 1 bit (bit de poids fort = pixel de gauche, 1 = noir), envoyée en bandes
   * de `bandHeight` lignes pour les imprimantes à petit tampon.
   */
  raster(image: MonoBitmap, bandHeight = 128): this {
    const widthBytes = Math.ceil(image.width / 8);
    if (image.data.length !== widthBytes * image.height) {
      throw new Error(`bitmap invalide : ${image.data.length} octets pour ${widthBytes}×${image.height}`);
    }
    for (let y = 0; y < image.height; y += bandHeight) {
      const h = Math.min(bandHeight, image.height - y);
      this.raw(GS, 0x76, 0x30, 0x00, widthBytes & 0xff, (widthBytes >> 8) & 0xff, h & 0xff, (h >> 8) & 0xff);
      const slice = image.data.subarray(y * widthBytes, (y + h) * widthBytes);
      for (const b of slice) this.bytes.push(b);
    }
    return this;
  }
  build(): Uint8Array {
    return Uint8Array.from(this.bytes);
  }
}

export interface MonoBitmap {
  width: number;
  height: number;
  /** Lignes de ceil(width/8) octets, bit de poids fort à gauche, 1 = noir. */
  data: Uint8Array;
}

/** Largeur imprimable en points (203 dpi) selon la largeur du papier. */
export function dotsFor(paperWidthMm: 58 | 80): number {
  return paperWidthMm === 58 ? 384 : 576;
}

/** Encode un ticket en mode texte ESC/POS (français, langues latines). */
export function encodeReceiptEscPos(layout: ReceiptLayout, options: EscPosOptions = {}): Uint8Array {
  const b = new EscPosBuilder(options.codePage ?? "cp858").init(options.escT);
  for (const line of layout.lines) writeLine(b, line, layout.columns);
  finish(b, options);
  return b.build();
}

/** Encode un ticket dessiné en image (arabe, logo) : seules les commandes de contrôle sont textuelles. */
export function encodeRasterJob(image: MonoBitmap, options: EscPosOptions = {}): Uint8Array {
  const b = new EscPosBuilder(options.codePage ?? "cp858").init(options.escT).align("left").raster(image);
  finish(b, options);
  return b.build();
}

/** Ticket de test du matériel : accents, page de code, largeur, coupe. */
export function encodeTestPage(paperWidthMm: 58 | 80, options: EscPosOptions = {}): Uint8Array {
  const cols = paperWidthMm === 58 ? 32 : 48;
  const b = new EscPosBuilder(options.codePage ?? "cp858").init(options.escT);
  b.align("center").bold(true).tall(true).line("THUNDER").tall(false).bold(false);
  b.line("Test d'impression");
  b.align("left").line("-".repeat(cols));
  b.line("Accents : é è ê à â ç ù ô î ï");
  b.line("Majuscules : É È À Ç");
  b.line("Symboles : € £ ° ± ½");
  b.line(`Largeur : ${paperWidthMm} mm / ${cols} colonnes`);
  b.line("1234567890".repeat(Math.ceil(cols / 10)).slice(0, cols));
  b.line("-".repeat(cols));
  b.line("L'arabe s'imprime en mode image.");
  finish(b, options);
  return b.build();
}

function writeLine(b: EscPosBuilder, line: ReceiptLine, columns: number): void {
  const bold = "bold" in line && !!line.bold;
  const tall = "tall" in line && !!line.tall;
  if (line.kind === "image") {
    b.align("center").raster(bitmapFromBase64(line.width, line.height, line.monoBase64)).align("left");
    return;
  }
  if (bold) b.bold(true);
  if (tall) b.tall(true);
  if (line.kind === "text" && line.align === "center") b.align("center").line(line.text.slice(0, columns)).align("left");
  else for (const t of lineToText(line, columns)) b.line(t);
  if (tall) b.tall(false);
  if (bold) b.bold(false);
}

function finish(b: EscPosBuilder, options: EscPosOptions): void {
  b.feed(options.feedBeforeCut ?? 4);
  if (options.cut ?? true) b.cut();
  if (options.openDrawer) b.drawerPulse();
}

/**
 * Convertit une image RGBA (canvas) en bitmap 1 bit par seuil de luminance.
 * Les pixels transparents sont considérés comme blancs.
 */
export function packMonochrome(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number, threshold = 160): MonoBitmap {
  const widthBytes = Math.ceil(width / 8);
  const data = new Uint8Array(widthBytes * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const a = rgba[i + 3]! / 255;
      const lum = (0.299 * rgba[i]! + 0.587 * rgba[i + 1]! + 0.114 * rgba[i + 2]!) * a + 255 * (1 - a);
      if (lum < threshold) data[y * widthBytes + (x >> 3)]! |= 0x80 >> (x & 7);
    }
  }
  return { width, height, data };
}

export function bitmapToBase64(b: MonoBitmap): string {
  let s = "";
  for (const byte of b.data) s += String.fromCharCode(byte);
  return btoa(s);
}

export function bitmapFromBase64(width: number, height: number, base64: string): MonoBitmap {
  const bin = atob(base64);
  const data = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) data[i] = bin.charCodeAt(i);
  return { width, height, data };
}
