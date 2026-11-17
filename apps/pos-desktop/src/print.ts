import { bitmapToBase64, lineToText, packMonochrome, type ReceiptLayout, type ReceiptLine } from "@thunder/printing";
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
  const heightOf = (l: ReceiptLine) => (l.kind === "rule" ? Math.round(base * 0.8) : l.kind === "feed" ? l.lines * base : Math.round(sizeOf(l) * 1.3));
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
    if (l.kind === "rule") {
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
    await post(`/print/jobs/${jobId}/send`, body);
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
