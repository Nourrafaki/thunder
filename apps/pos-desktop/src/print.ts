import { bitmapFromBase64, bitmapToBase64, lineToText, packMonochrome, type ReceiptLayout, type ReceiptLine } from "@thunder/printing";
import { playDrawerSound } from "./sound.ts";
import { ApiError, get, getText, post } from "./api.ts";

export interface PrinterSettingsView {
  transport: "none" | "windows" | "tcp" | "file";
  printerName: string;
  host: string;
  port: number;
  filePath: string;
  paperWidthMm: 58 | 80;
  codePage: "cp858" | "cp850" | "cp437";
  escT: number | null;
  mode: "text" | "raster";
  receiptLang: "fr" | "ar";
  autoPrint: boolean;
  cut: boolean;
  openDrawerOnCash: boolean;
  dots: number;
}

export interface Raster {
  width: number;
  height: number;
  dataBase64: string;
}

/**
 * Dessine un ticket structuré sur un canvas (moteur de texte du navigateur : formes arabes
 * et sens de lecture corrects), puis le convertit en bitmap 1 bit pour l'imprimante.
 */
export function rasterizeLayout(layout: ReceiptLayout & { dots: number }, preview?: HTMLCanvasElement): Raster {
  const width = layout.dots;
  const pad = 4;
  const base = Math.round((width / layout.columns) * 1.65); // ≈ largeur de colonne d'une police à chasse fixe
  const family = layout.rtl ? `"Segoe UI", Tahoma, Arial, sans-serif` : `Consolas, "Courier New", monospace`;
  const sizeOf = (l: ReceiptLine) => ("tall" in l && l.tall ? Math.round(base * 1.5) : base);
  const heightOf = (l: ReceiptLine) =>
    l.kind === "rule" ? Math.round(base * 0.8) : l.kind === "feed" ? l.lines * base : l.kind === "image" ? l.height + Math.round(base / 2) : Math.round(sizeOf(l) * 1.3);
  const height = Math.max(1, layout.lines.reduce((h, l) => h + heightOf(l), 0) + base * 2);

  const canvas = preview ?? document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#000";
  ctx.strokeStyle = "#000";
  ctx.textBaseline = "top";
  ctx.direction = layout.rtl ? "rtl" : "ltr";
  const start = layout.rtl ? width - pad : pad;
  const end = layout.rtl ? pad : width - pad;
  const startAlign: CanvasTextAlign = layout.rtl ? "right" : "left";
  const endAlign: CanvasTextAlign = layout.rtl ? "left" : "right";

  let y = base / 2;
  for (const l of layout.lines) {
    const h = heightOf(l);
    if (l.kind === "image") {
      drawMono(ctx, l, Math.max(0, Math.floor((width - l.width) / 2)), y);
    } else if (l.kind === "rule") {
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(pad, y + h / 2);
      ctx.lineTo(width - pad, y + h / 2);
      ctx.stroke();
      ctx.setLineDash([]);
    } else if (l.kind === "text" || l.kind === "pair") {
      ctx.font = `${l.bold ? "bold " : ""}${sizeOf(l)}px ${family}`;
      if (l.kind === "text") {
        // Une ligne sans lettre arabe (quantités, montants, références) garde l'ordre gauche-droite,
        // tout en restant alignée du côté du début de ligne.
        ctx.direction = layout.rtl && /[؀-ۿ]/.test(l.text) ? "rtl" : "ltr";
        ctx.textAlign = l.align === "center" ? "center" : startAlign;
        ctx.fillText(l.text, l.align === "center" ? width / 2 : start, y, width - 2 * pad);
      } else {
        ctx.direction = layout.rtl ? "rtl" : "ltr";
        ctx.textAlign = endAlign;
        const rightW = ctx.measureText(l.right).width;
        ctx.fillText(l.right, end, y);
        ctx.textAlign = startAlign;
        ctx.fillText(l.left, start, y, Math.max(10, width - 2 * pad - rightW - base));
      }
      ctx.direction = layout.rtl ? "rtl" : "ltr";
    }
    y += h;
  }
  const rgba = ctx.getImageData(0, 0, width, height).data;
  const bmp = packMonochrome(rgba, width, height);
  return { width, height, dataBase64: bitmapToBase64(bmp) };
}

/** Dessine un bitmap 1 bit (logo) sur le canvas. */
export function drawMono(ctx: CanvasRenderingContext2D, img: { width: number; height: number; monoBase64: string }, x: number, y: number): void {
  const bmp = bitmapFromBase64(img.width, img.height, img.monoBase64);
  const data = ctx.createImageData(img.width, img.height);
  const wb = Math.ceil(img.width / 8);
  for (let row = 0; row < img.height; row++) {
    for (let col = 0; col < img.width; col++) {
      const black = (bmp.data[row * wb + (col >> 3)]! >> (7 - (col & 7))) & 1;
      const i = (row * img.width + col) * 4;
      const v = black ? 0 : 255;
      data.data[i] = v;
      data.data[i + 1] = v;
      data.data[i + 2] = v;
      data.data[i + 3] = 255;
    }
  }
  ctx.putImageData(data, x, y);
}

/**
 * Convertit une image importée (PNG/JPEG) en logo 1 bit : réduit à `maxWidth` points
 * (multiple de 8) et `maxHeight`, fond blanc, seuil réglable.
 */
export async function imageFileToMonoLogo(file: File, maxWidth: number, maxHeight: number, threshold: number): Promise<{ width: number; height: number; monoBase64: string }> {
  if (!/^image\/(png|jpeg)$/.test(file.type)) throw new Error("Format accepté : PNG ou JPEG.");
  if (file.size > 2 * 1024 * 1024) throw new Error("Image trop lourde (2 Mo maximum).");
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error("Image illisible."));
      i.src = url;
    });
    const scale = Math.min(1, maxWidth / img.naturalWidth, maxHeight / img.naturalHeight);
    const width = Math.max(8, Math.floor((img.naturalWidth * scale) / 8) * 8);
    const height = Math.max(1, Math.round(img.naturalHeight * (width / img.naturalWidth)));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = Math.min(height, maxHeight);
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, width, height);
    const bmp = packMonochrome(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height, threshold);
    return { width: bmp.width, height: bmp.height, monoBase64: bitmapToBase64(bmp) };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function layoutToText(layout: ReceiptLayout): string {
  return layout.lines.flatMap((l) => lineToText(l, layout.columns)).join("\n");
}

export interface PrintOutcome {
  ok: boolean;
  message: string;
  /** true : aucune imprimante configurée, la boîte de dialogue système a été utilisée. */
  viaDialog?: boolean;
}

/** Imprime le dernier travail d'une vente selon les réglages du poste. */
export async function printSale(saleId: string, opts: { reprint?: boolean } = {}): Promise<PrintOutcome> {
  const settings = await get<PrinterSettingsView>("/settings/printer");
  let jobId: string;
  if (opts.reprint) jobId = (await post<{ printJobId: string }>(`/sales/${saleId}/reprint`)).printJobId;
  else {
    const job = await get<{ id: string } | null>(`/sales/${saleId}/print-job`);
    if (!job) return { ok: false, message: "Aucun ticket à imprimer pour cette vente." };
    jobId = job.id;
  }
  if (settings.transport === "none") {
    const text = await getText(`/sales/${saleId}/receipt${opts.reprint ? "?duplicate=1" : ""}`);
    const r = await printViaDialog(text);
    await post(`/print/jobs/${jobId}/result`, r.ok ? { ok: true } : { ok: false, error: r.message }).catch(() => undefined);
    return { ...r, viaDialog: true };
  }
  return sendJob(jobId, settings);
}

export async function sendJob(jobId: string, settings?: PrinterSettingsView): Promise<PrintOutcome> {
  const s = settings ?? (await get<PrinterSettingsView>("/settings/printer"));
  try {
    let body: { raster?: Raster } = {};
    const layout = await get<ReceiptLayout & { dots: number }>(`/print/jobs/${jobId}/layout`);
    if (s.mode === "raster" || layout.rtl) body = { raster: rasterizeLayout(layout) };
    const r = await post<{ drawerOpened?: boolean }>(`/print/jobs/${jobId}/send`, body);
    if (r.drawerOpened) playDrawerSound();
    return { ok: true, message: "Ticket imprimé." };
  } catch (e) {
    const msg = e instanceof ApiError ? e.message : (e as Error).message;
    return { ok: false, message: msg };
  }
}

export async function printViaDialog(text: string): Promise<PrintOutcome> {
  if (window.thunder?.printText) {
    const r = await window.thunder.printText(text);
    return r.ok ? { ok: true, message: "Ticket envoyé à l'impression." } : { ok: false, message: r.error ?? "impression annulée" };
  }
  const w = window.open("", "_blank", "width=420,height=640");
  if (!w) return { ok: false, message: "Fenêtre d'impression bloquée par le navigateur." };
  w.document.write(`<pre style="font: 13px/1.3 Consolas, monospace">${text.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</pre>`);
  w.document.close();
  w.focus();
  w.print();
  return { ok: true, message: "Ticket envoyé à l'impression." };
}
