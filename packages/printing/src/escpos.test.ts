import { describe, expect, it } from "vitest";
import {
  bitmapFromBase64,
  bitmapToBase64,
  EscPosBuilder,
  encodeRasterJob,
  encodeReceiptEscPos,
  encodeTestPage,
  encodeText,
  packMonochrome
} from "./escpos.js";
import { layoutReceipt, type ReceiptData } from "./index.js";

const data: ReceiptData = {
  number: "S1-C1-000001",
  kind: "sale",
  dateIso: "2026-11-15T10:30:00.000Z",
  terminalName: "Caisse 1",
  cashierName: "Sara",
  currency: "MAD",
  lines: [{ label: "Café crème", qtyMilli: 1000, unitPriceMinor: 1500, netMinor: 1500, discountMinor: 0 }],
  totals: { grossMinor: 1500, discountMinor: 0, taxMinor: 250, totalMinor: 1500 },
  payments: [{ method: "cash", amountMinor: 2000 }],
  changeMinor: 500,
  isDuplicate: false
};

const indexOfSeq = (hay: Uint8Array, needle: number[]) => {
  outer: for (let i = 0; i <= hay.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
};

describe("encodage texte", () => {
  it("encode les accents français en PC858", () => {
    expect(encodeText("é", "cp858")).toEqual([0x82]);
    expect(encodeText("à", "cp858")).toEqual([0x85]);
    expect(encodeText("ç", "cp858")).toEqual([0x87]);
    expect(encodeText("É", "cp858")).toEqual([0x90]);
    expect(encodeText("€", "cp858")).toEqual([0xd5]);
    expect(encodeText("€", "cp850")).toEqual([0x3f]);
  });
  it("simplifie ou remplace un caractère non disponible", () => {
    expect(encodeText("ő", "cp858")).toEqual([0x6f]); // o sans double aigu
    expect(encodeText("م", "cp858")).toEqual([0x3f]);
  });
});

describe("ticket ESC/POS", () => {
  it("commence par l'initialisation et la page de code, finit par la coupe et le tiroir", () => {
    const bytes = encodeReceiptEscPos(layoutReceipt(data), { openDrawer: true });
    expect([...bytes.slice(0, 5)]).toEqual([0x1b, 0x40, 0x1b, 0x74, 19]);
    expect(indexOfSeq(bytes, [0x1d, 0x56, 0x42, 0x00])).toBeGreaterThan(0);
    expect(indexOfSeq(bytes, [0x1b, 0x70, 0x00])).toBeGreaterThan(indexOfSeq(bytes, [0x1d, 0x56]));
    expect(indexOfSeq(bytes, encodeText("Caf\u00e9 cr\u00e8me"))).toBeGreaterThan(0);
    expect(indexOfSeq(bytes, [0x1b, 0x45, 0x01])).toBeGreaterThan(0); // total en gras
  });
  it("sans tiroir ni coupe si demandé, page de code personnalisée", () => {
    const bytes = encodeReceiptEscPos(layoutReceipt(data), { cut: false, escT: 16 });
    expect(bytes[4]).toBe(16);
    expect(indexOfSeq(bytes, [0x1d, 0x56])).toBe(-1);
    expect(indexOfSeq(bytes, [0x1b, 0x70])).toBe(-1);
  });
  it("page de test", () => {
    expect(encodeTestPage(58).length).toBeGreaterThan(100);
  });
});

describe("mode image", () => {
  it("convertit un RGBA en bitmap 1 bit (bit fort à gauche)", () => {
    // 10×1 : pixels 0 et 9 noirs, pixel 1 transparent, autres blancs
    const rgba = new Uint8ClampedArray(10 * 4).fill(255);
    rgba.set([0, 0, 0, 255], 0);
    rgba.set([0, 0, 0, 0], 4);
    rgba.set([0, 0, 0, 255], 36);
    const bmp = packMonochrome(rgba, 10, 1);
    expect([...bmp.data]).toEqual([0b10000000, 0b01000000]);
    expect(bitmapFromBase64(10, 1, bitmapToBase64(bmp)).data).toEqual(bmp.data);
  });
  it("découpe l'image en bandes GS v 0", () => {
    const bmp = { width: 16, height: 300, data: new Uint8Array(2 * 300).fill(0xff) };
    const bytes = encodeRasterJob(bmp, { cut: true });
    const headers: number[] = [];
    for (let i = 0; i < bytes.length - 3; i++) if (bytes[i] === 0x1d && bytes[i + 1] === 0x76 && bytes[i + 2] === 0x30) headers.push(i);
    expect(headers).toHaveLength(3); // 128 + 128 + 44
    const last = headers[2]!;
    expect(bytes[last + 6]).toBe(44);
  });
  it("refuse un bitmap de taille incohérente", () => {
    expect(() => new EscPosBuilder().raster({ width: 16, height: 2, data: new Uint8Array(3) })).toThrow(/invalide/);
  });
});
