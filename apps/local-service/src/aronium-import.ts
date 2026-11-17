import { readFileSync } from "node:fs";

/**
 * Lecture tolérante d'un export XML Aronium (products.xml) vers des lignes d'import Thunder.
 * Seuls nom, code, prix, coût, groupe et codes-barres sont repris ; aucune donnée inventée.
 * Les fichiers importés sont des données non fiables : ils passent par l'aperçu d'import.
 */
export interface AroniumRow {
  name: string;
  sku?: string;
  barcode?: string;
  price: string;
  cost?: string;
  category?: string;
  unit?: string;
}

export function parseAroniumProductsXml(xml: string): AroniumRow[] {
  const rows: AroniumRow[] = [];
  const groupStack: { name: string; end: number }[] = [];
  const itemRe = /<PosItem xsi:type="(ProductGroup|Product)">([\s\S]*?)(?=<PosItem xsi:type=|<\/Items>)/g;
  let m: RegExpExecArray | null;
  while ((m = itemRe.exec(xml))) {
    const type = m[1];
    const body = m[2] ?? "";
    const pos = m.index;
    while (groupStack.length && groupStack[groupStack.length - 1]!.end < pos) groupStack.pop();
    if (type === "ProductGroup") {
      const name = text(body, "Name");
      const closing = xml.indexOf("</Items>", pos);
      groupStack.push({ name: name ?? "", end: closing === -1 ? xml.length : closing });
      continue;
    }
    const name = text(body, "Name");
    const price = text(body, "Price");
    if (!name || !price) continue;
    const enabled = text(body, "IsEnabled");
    if (enabled === "false") continue;
    const barcodes = [...body.matchAll(/<Barcode>[\s\S]*?<Value>([^<]+)<\/Value>/g)].map((b) => b[1]!.trim());
    const code = text(body, "Code");
    const cost = text(body, "Cost");
    const unit = text(body, "MeasurementUnit");
    const row: AroniumRow = { name: name.trim(), price: price.trim() };
    const barcode = barcodes[0] ?? code;
    if (barcode) row.barcode = barcode.trim();
    if (code && code !== barcode) row.sku = code.trim();
    if (cost && Number(cost) > 0) row.cost = cost.trim();
    const group = groupStack[groupStack.length - 1]?.name;
    if (group) row.category = group;
    if (unit) row.unit = unit.trim();
    rows.push(row);
  }
  return rows;
}

function text(body: string, tag: string): string | undefined {
  const m = new RegExp(`<${tag}(?: [^>]*)?>([^<]*)</${tag}>`).exec(body);
  return m?.[1] !== undefined ? decode(m[1]) : undefined;
}

function decode(s: string): string {
  return s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'");
}

export function readAroniumFile(path: string): AroniumRow[] {
  return parseAroniumProductsXml(readFileSync(path, "utf8"));
}
