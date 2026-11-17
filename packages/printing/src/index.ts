/**
 * Rendu texte d'un ticket thermique (58 mm ≈ 32 colonnes, 80 mm ≈ 48 colonnes).
 * Modèle par blocs (cahier des charges §5.5) : en-tête, coordonnées, lignes, totaux,
 * paiements, pied de page. Les champs obligatoires (numéro, date, lignes, totaux,
 * paiements) ne peuvent pas être masqués par le modèle.
 *
 * La même mise en page sert à l'aperçu texte, à l'ESC/POS texte et au rendu image (arabe).
 */

export interface ReceiptTemplate {
  version: number;
  paperWidthMm: 58 | 80;
  header: { businessName: string; lines: string[] };
  showEmployee: boolean;
  showCashier: boolean;
  footer: { lines: string[] };
  /** Remise et taxes par ligne affichées ; les totaux et la taxe globale restent obligatoires. */
  showLineDetails?: boolean;
  /**
   * Référence du modèle versionné qui porte le logo. Le bitmap du logo n'est pas copié
   * dans chaque ticket : il est relu depuis la version du modèle au moment de l'impression.
   */
  logoRef?: string | null;
  /** Variables autorisées dans les textes : {{number}}, {{date}}, {{terminal}}. */
}

/** Logo déjà converti en 1 bit (bit fort à gauche, 1 = noir), prêt pour l'imprimante. */
export interface MonoLogo {
  width: number;
  height: number;
  monoBase64: string;
}

export const TEMPLATE_VARIABLES = ["{{number}}", "{{date}}", "{{terminal}}"] as const;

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

/**
 * Ligne structurée d'un ticket : la même mise en page sert au rendu texte (aperçu),
 * à l'encodage ESC/POS texte et au rendu image (arabe, logo).
 */
export type ReceiptLine =
  | { kind: "text"; text: string; align: "start" | "center"; bold?: boolean; tall?: boolean }
  | { kind: "pair"; left: string; right: string; bold?: boolean; tall?: boolean }
  | { kind: "rule" }
  | { kind: "feed"; lines: number }
  | { kind: "image"; width: number; height: number; monoBase64: string };

export interface ReceiptLayout {
  paperWidthMm: 58 | 80;
  columns: number;
  rtl: boolean;
  lines: ReceiptLine[];
}

export function layoutReceipt(data: ReceiptData, template: ReceiptTemplate = DEFAULT_TEMPLATE, logo: MonoLogo | null = null): ReceiptLayout {
  const width = columnsFor(template.paperWidthMm);
  const lang = data.lang ?? "fr";
  const t = (fr: string, ar: string) => (lang === "ar" ? ar : fr);
  const out: ReceiptLine[] = [];
  const text = (s: string, align: "start" | "center" = "start", extra: { bold?: boolean; tall?: boolean } = {}) =>
    out.push({ kind: "text", text: s, align, ...extra });
  const pair = (left: string, right: string, extra: { bold?: boolean; tall?: boolean } = {}) => out.push({ kind: "pair", left, right, ...extra });

  if (logo) out.push({ kind: "image", width: logo.width, height: logo.height, monoBase64: logo.monoBase64 });
  if (template.header.businessName) text(template.header.businessName, "center", { bold: true, tall: true });
  for (const l of template.header.lines) for (const w of wrap(substitute(l, data), width)) text(w, "center");
  out.push({ kind: "rule" });
  if (data.isDuplicate) text(`*** ${t("DUPLICATA", "نسخة")} ***`, "center", { bold: true });
  if (data.kind === "return") text(`*** ${t("RETOUR", "إرجاع")} ***`, "center", { bold: true });
  const ticketLabel = `${t("Ticket", "تذكرة")} ${data.number}`;
  const dateLabel = formatDate(data.dateIso);
  if (ticketLabel.length + dateLabel.length + 1 <= width) pair(ticketLabel, dateLabel);
  else {
    text(ticketLabel);
    text(dateLabel);
  }
  if (data.originalNumber) text(`${t("Réf. vente", "مرجع البيع")} ${data.originalNumber}`);
  text(`${t("Caisse", "الصندوق")}: ${data.terminalName}`);
  if (template.showCashier) text(`${t("Caissier", "أمين الصندوق")}: ${data.cashierName}`);
  out.push({ kind: "rule" });

  for (const line of data.lines) {
    const amount = fmtAmount(line.netMinor);
    const labelLines = wrap(line.label, width - amount.length - 1);
    pair(labelLines[0] ?? "", amount);
    for (const extra of labelLines.slice(1)) text(extra);
    const detail = `  ${fmtQty(line.qtyMilli)} x ${fmtAmount(line.unitPriceMinor)}`;
    const disc = line.discountMinor && template.showLineDetails !== false ? `  ${t("remise", "خصم")} -${fmtAmount(line.discountMinor)}` : "";
    text(detail + disc);
    if (template.showEmployee && line.performerName) text(`  ${t("par", "بواسطة")} ${line.performerName}`);
  }
  out.push({ kind: "rule" });
  if (data.totals.discountMinor > 0) {
    pair(t("Sous-total", "المجموع الفرعي"), fmtAmount(data.totals.grossMinor));
    pair(t("Remises", "الخصومات"), `-${fmtAmount(data.totals.discountMinor)}`);
  }
  pair(`${t("TOTAL", "المجموع")} ${data.currency}`, fmtAmount(data.totals.totalMinor), { bold: true, tall: true });
  pair(t("dont taxes", "منها ضرائب"), fmtAmount(data.totals.taxMinor));
  out.push({ kind: "rule" });
  for (const p of data.payments) {
    const label = METHOD_LABELS[p.method]?.[lang] ?? p.method;
    pair(label, fmtAmount(p.amountMinor));
  }
  if (data.changeMinor > 0) pair(t("Rendu", "الباقي"), fmtAmount(data.changeMinor), { bold: true });
  out.push({ kind: "rule" });
  for (const l of template.footer.lines) for (const w of wrap(substitute(l, data), width)) text(w, "center");
  return { paperWidthMm: template.paperWidthMm, columns: width, rtl: lang === "ar", lines: out };
}

/** Rendu texte d'une ligne structurée sur `width` colonnes. */
export function lineToText(line: ReceiptLine, width: number): string[] {
  switch (line.kind) {
    case "text":
      return [line.align === "center" ? center(line.text, width) : line.text.slice(0, width)];
    case "pair":
      return [padBoth(line.left, line.right, width)];
    case "rule":
      return ["-".repeat(width)];
    case "feed":
      return Array.from({ length: line.lines }, () => "");
    case "image":
      return [center("[ LOGO ]", width)];
  }
}

export function renderReceiptText(data: ReceiptData, template: ReceiptTemplate = DEFAULT_TEMPLATE, logo: MonoLogo | null = null): string {
  const layout = layoutReceipt(data, template, logo);
  return layout.lines.flatMap((l) => lineToText(l, layout.columns)).join("\n") + "\n";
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

export * from "./escpos.js";
