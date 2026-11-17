/**
 * Rendu texte d'un ticket thermique (58 mm ≈ 32 colonnes, 80 mm ≈ 48 colonnes).
 * Modèle par blocs (cahier des charges §5.5) : en-tête, coordonnées, lignes, totaux,
 * paiements, pied de page. Les champs obligatoires (numéro, date, lignes, totaux,
 * paiements) ne peuvent pas être masqués par le modèle.
 *
 * Ce rendu sert à l'aperçu et à l'impression texte ; l'arabe et le logo sur
 * imprimante réelle nécessitent un adaptateur raster (lot « maquette et faisabilité »).
 */

export interface ReceiptTemplate {
  version: number;
  paperWidthMm: 58 | 80;
  header: { businessName: string; lines: string[] };
  showEmployee: boolean;
  showCashier: boolean;
  footer: { lines: string[] };
  /** Variables autorisées dans les textes : {{number}}, {{date}}, {{terminal}}. */
}

export interface ReceiptData {
  number: string;
  kind: "sale" | "return";
  dateIso: string;
  terminalName: string;
  cashierName: string;
  currency: string;
  lines: { label: string; qtyMilli: number; unitPriceMinor: number; netMinor: number; discountMinor: number; performerName?: string | null }[];
  totals: { grossMinor: number; discountMinor: number; taxMinor: number; totalMinor: number };
  payments: { method: string; amountMinor: number }[];
  changeMinor: number;
  isDuplicate: boolean;
  originalNumber?: string | null;
  lang?: "fr" | "ar";
}

export const DEFAULT_TEMPLATE: ReceiptTemplate = {
  version: 1,
  paperWidthMm: 80,
  header: { businessName: "", lines: [] },
  showEmployee: false,
  showCashier: true,
  footer: { lines: ["Merci de votre visite"] }
};

const METHOD_LABELS: Record<string, { fr: string; ar: string }> = {
  cash: { fr: "Espèces", ar: "نقدا" },
  card_terminal: { fr: "Carte (TPE)", ar: "بطاقة" },
  mobile: { fr: "Mobile", ar: "محمول" },
  transfer: { fr: "Virement", ar: "تحويل" },
  check: { fr: "Chèque", ar: "شيك" },
  credit: { fr: "Crédit", ar: "دين" },
  other: { fr: "Autre", ar: "أخرى" }
};

export function columnsFor(widthMm: 58 | 80): number {
  return widthMm === 58 ? 32 : 48;
}

export function fmtAmount(minor: number): string {
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(minor);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

export function fmtQty(qtyMilli: number): string {
  if (qtyMilli % 1000 === 0) return String(qtyMilli / 1000);
  return (qtyMilli / 1000).toFixed(3).replace(/0+$/, "");
}

function padBoth(left: string, right: string, width: number): string {
  const space = width - left.length - right.length;
  if (space < 1) return `${left.slice(0, Math.max(0, width - right.length - 1))} ${right}`;
  return left + " ".repeat(space) + right;
}

function center(text: string, width: number): string {
  if (text.length >= width) return text.slice(0, width);
  const left = Math.floor((width - text.length) / 2);
  return " ".repeat(left) + text;
}

function wrap(text: string, width: number): string[] {
  const words = text.split(/\s+/);
  const out: string[] = [];
  let line = "";
  for (const w of words) {
    if ((line + " " + w).trim().length > width) {
      if (line) out.push(line);
      line = w.length > width ? w.slice(0, width) : w;
    } else line = (line + " " + w).trim();
  }
  if (line) out.push(line);
  return out;
}

export function renderReceiptText(data: ReceiptData, template: ReceiptTemplate = DEFAULT_TEMPLATE): string {
  const width = columnsFor(template.paperWidthMm);
  const lang = data.lang ?? "fr";
  const sep = "-".repeat(width);
  const out: string[] = [];
  const t = (fr: string, ar: string) => (lang === "ar" ? ar : fr);

  if (template.header.businessName) out.push(center(template.header.businessName, width));
  for (const l of template.header.lines) out.push(center(substitute(l, data), width));
  out.push(sep);
  if (data.isDuplicate) out.push(center(`*** ${t("DUPLICATA", "نسخة")} ***`, width));
  if (data.kind === "return") out.push(center(`*** ${t("RETOUR", "إرجاع")} ***`, width));
  const ticketLabel = `${t("Ticket", "تذكرة")} ${data.number}`;
  const dateLabel = formatDate(data.dateIso);
  if (ticketLabel.length + dateLabel.length + 1 <= width) out.push(padBoth(ticketLabel, dateLabel, width));
  else out.push(ticketLabel, dateLabel);
  if (data.originalNumber) out.push(`${t("Réf. vente", "مرجع البيع")} ${data.originalNumber}`);
  out.push(`${t("Caisse", "الصندوق")}: ${data.terminalName}`);
  if (template.showCashier) out.push(`${t("Caissier", "أمين الصندوق")}: ${data.cashierName}`);
  out.push(sep);

  for (const line of data.lines) {
    const amount = fmtAmount(line.netMinor);
    const labelLines = wrap(line.label, width - amount.length - 1);
    out.push(padBoth(labelLines[0] ?? "", amount, width));
    for (const extra of labelLines.slice(1)) out.push(extra);
    const detail = `  ${fmtQty(line.qtyMilli)} x ${fmtAmount(line.unitPriceMinor)}`;
    const disc = line.discountMinor ? `  ${t("remise", "خصم")} -${fmtAmount(line.discountMinor)}` : "";
    out.push(detail + disc);
    if (template.showEmployee && line.performerName) out.push(`  ${t("par", "بواسطة")} ${line.performerName}`);
  }
  out.push(sep);
  if (data.totals.discountMinor > 0) {
    out.push(padBoth(t("Sous-total", "المجموع الفرعي"), fmtAmount(data.totals.grossMinor), width));
    out.push(padBoth(t("Remises", "الخصومات"), `-${fmtAmount(data.totals.discountMinor)}`, width));
  }
  out.push(padBoth(`${t("TOTAL", "المجموع")} ${data.currency}`, fmtAmount(data.totals.totalMinor), width));
  out.push(padBoth(t("dont taxes", "منها ضرائب"), fmtAmount(data.totals.taxMinor), width));
  out.push(sep);
  for (const p of data.payments) {
    const label = METHOD_LABELS[p.method]?.[lang] ?? p.method;
    out.push(padBoth(label, fmtAmount(p.amountMinor), width));
  }
  if (data.changeMinor > 0) out.push(padBoth(t("Rendu", "الباقي"), fmtAmount(data.changeMinor), width));
  out.push(sep);
  for (const l of template.footer.lines) for (const w of wrap(substitute(l, data), width)) out.push(center(w, width));
  return out.join("\n") + "\n";
}

function substitute(text: string, data: ReceiptData): string {
  return text
    .replaceAll("{{number}}", data.number)
    .replaceAll("{{date}}", formatDate(data.dateIso))
    .replaceAll("{{terminal}}", data.terminalName);
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
