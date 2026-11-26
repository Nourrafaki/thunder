import { useEffect, useState } from "react";
import { describeError, get, post, type ImportPreview, type ProductView } from "../api.ts";
import { money, parseMoney, qty as fmtQty } from "../format.ts";
import { useT } from "../i18n.ts";
import { Icon } from "../icons.tsx";
import type { AppContextValue } from "../App.tsx";

interface Form {
  id?: string;
  name: string;
  nameAr: string;
  price: string;
  cost: string;
  taxRate: string;
  barcodes: string;
  categoryId: string;
  isFavorite: boolean;
  threshold: string;
  kind: "product" | "service";
  version?: number;
}

const empty: Form = { name: "", nameAr: "", price: "", cost: "", taxRate: "0", barcodes: "", categoryId: "", isFavorite: false, threshold: "", kind: "product" };

export function Catalog({ ctx }: { ctx: AppContextValue }) {
  const { t } = useT();
  const [products, setProducts] = useState<ProductView[]>([]);
  const [categories, setCategories] = useState<{ id: string; name: string }[]>([]);
  const [q, setQ] = useState("");
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ rows: unknown[]; result: ImportPreview } | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const canEdit = ctx.can("catalog.edit");

  const load = async () => {
    try {
      setProducts(q.trim() ? (await get<{ products: ProductView[] }>(`/catalog/search?q=${encodeURIComponent(q)}&limit=200`)).products : await get<ProductView[]>("/catalog/products?limit=500"));
      setCategories(await get("/catalog/categories"));
    } catch (e) {
      setError(describeError(e));
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const edit = (p: ProductView) =>
    setForm({ id: p.id, name: p.name, nameAr: p.nameAr ?? "", price: (p.priceMinor / 100).toFixed(2), cost: p.costMinor !== null ? (p.costMinor / 100).toFixed(2) : "", taxRate: String(p.taxRateBp / 100), barcodes: p.barcodes.join(", "), categoryId: p.categoryId ?? "", isFavorite: p.isFavorite, threshold: p.stockThresholdMilli !== null ? String(p.stockThresholdMilli / 1000) : "", kind: p.kind, version: p.version });

  const save = async () => {
    if (!form) return;
    const priceMinor = parseMoney(form.price);
    if (priceMinor === null) return setError("Prix invalide.");
    try {
      await post("/catalog/products", {
        id: form.id,
        name: form.name,
        nameAr: form.nameAr || undefined,
        priceMinor,
        costMinor: form.cost ? parseMoney(form.cost) : null,
        taxRateBp: Math.round(Number(form.taxRate.replace(",", ".")) * 100),
        barcodes: form.barcodes.split(",").map((b) => b.trim()).filter(Boolean),
        categoryId: form.categoryId || null,
        isFavorite: form.isFavorite,
        stockThresholdMilli: form.threshold ? Math.round(Number(form.threshold.replace(",", ".")) * 1000) : null,
        kind: form.kind,
        trackStock: form.kind === "product",
        expectedVersion: form.version
      });
      setForm(null);
      setError(null);
      await load();
    } catch (e) {
      setError(describeError(e));
    }
  };

  const onFile = async (file: File) => {
    const text = await file.text();
    const rows = parseCsv(text);
    try {
      setPreview({ rows, result: await post<ImportPreview>("/catalog/import/preview", { rows }) });
      setError(null);
    } catch (e) {
      setError(describeError(e));
    }
  };

  const commit = async () => {
    if (!preview) return;
    try {
      const r = await post<{ imported: number; skipped: number }>("/catalog/import/commit", { rows: preview.rows });
      setInfo(`${r.imported} article(s) importé(s), ${r.skipped} ignoré(s).`);
      setPreview(null);
      await load();
    } catch (e) {
      setError(describeError(e));
    }
  };

  const cur = ctx.currency;
  return (
    <div className="screen two" style={{ height: "100%" }}>
      <div className="stack">
        <div className="row">
          <input placeholder={t("search")} value={q} onChange={(e) => setQ(e.target.value)} />
          {canEdit && <button className="primary" onClick={() => setForm({ ...empty })}>+ {t("product")}</button>}
          {ctx.can("catalog.import") && (
            <label className="row" style={{ margin: 0 }}>
              <span className="badge">{t("import")}</span>
              <input type="file" accept=".csv,.txt" style={{ display: "none" }} onChange={(e) => e.target.files?.[0] && void onFile(e.target.files[0])} />
            </label>
          )}
        </div>
        {error && <div className="alert error">{error}</div>}
        {info && <div className="alert ok">{info}</div>}
        <div className="card" style={{ overflow: "auto" }}>
          <table>
            <thead><tr><th>{t("product")}</th><th>{t("category")}</th><th className="num">{t("price")}</th><th className="num">{t("tax")}</th><th className="num">{t("level")}</th><th>Codes</th></tr></thead>
            <tbody>
              {products.map((p) => (
                <tr key={p.id} onClick={() => canEdit && edit(p)} style={{ cursor: canEdit ? "pointer" : "default", opacity: p.isActive ? 1 : 0.5 }}>
                  <td>{p.isFavorite ? <span className="fav-mark" title="Favori"><Icon name="star" size={14} /></span> : null}{p.name}{p.kind === "service" ? <span className="badge" style={{ marginInlineStart: 6 }}>service</span> : null}</td>
                  <td>{p.categoryName ?? ""}</td><td className="num">{money(p.priceMinor, cur)}</td><td className="num">{p.taxRateBp / 100}</td>
                  <td className="num">{p.stockMilli !== null ? fmtQty(p.stockMilli) : "—"}</td><td className="muted">{p.barcodes.join(", ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <div className="stack">
        {form && (
          <div className="card">
            <h3>{form.id ? "Modifier" : "Créer"} — {t("product")}</h3>
            <div className="field"><label>Nom</label><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
            <div className="field"><label>Nom (arabe)</label><input dir="rtl" value={form.nameAr} onChange={(e) => setForm({ ...form, nameAr: e.target.value })} /></div>
            <div className="two">
              <div className="field"><label>{t("price")}</label><input inputMode="decimal" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} /></div>
              <div className="field"><label>{t("tax")}</label><input inputMode="decimal" value={form.taxRate} onChange={(e) => setForm({ ...form, taxRate: e.target.value })} /></div>
              {ctx.can("catalog.view_cost") && <div className="field"><label>Coût</label><input inputMode="decimal" value={form.cost} onChange={(e) => setForm({ ...form, cost: e.target.value })} /></div>}
              <div className="field"><label>{t("threshold")}</label><input inputMode="decimal" value={form.threshold} onChange={(e) => setForm({ ...form, threshold: e.target.value })} /></div>
              <div className="field">
                <label>{t("category")}</label>
                <select value={form.categoryId} onChange={(e) => setForm({ ...form, categoryId: e.target.value })}>
                  <option value="">—</option>
                  {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
              <div className="field">
                <label>Type</label>
                <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as Form["kind"] })}><option value="product">Produit (stock)</option><option value="service">Service (sans stock)</option></select>
              </div>
            </div>
            <div className="field"><label>{t("barcodes")}</label><input value={form.barcodes} onChange={(e) => setForm({ ...form, barcodes: e.target.value })} /></div>
            <label className="row"><input type="checkbox" style={{ width: "auto", minHeight: 0 }} checked={form.isFavorite} onChange={(e) => setForm({ ...form, isFavorite: e.target.checked })} /> {t("favorite")}</label>
            <div className="row" style={{ marginTop: 10 }}>
              <button onClick={() => setForm(null)}>{t("cancel")}</button>
              <button className="primary grow" onClick={() => void save()}>{t("save")}</button>
            </div>
          </div>
        )}
        {preview && (
          <div className="card">
            <h3>{t("importPreview")}</h3>
            <p>{preview.result.toImport} à importer · {preview.result.toSkip} ignorée(s) (déjà présentes) · {preview.result.errors.length} erreur(s)</p>
            {preview.result.errors.map((e) => <div key={e.row} className="alert error">Ligne {e.row} : {e.message}</div>)}
            <div style={{ maxHeight: 300, overflow: "auto" }}>
              <table>
                <thead><tr><th>#</th><th>Nom</th><th>Code</th><th className="num">Prix</th><th>Catégorie</th><th>Avertissements</th></tr></thead>
                <tbody>{preview.result.valid.map((r) => <tr key={r.row} style={{ opacity: r.skip ? 0.5 : 1 }}><td>{r.row}</td><td>{r.name}</td><td>{r.barcode}</td><td className="num">{money(r.priceMinor, cur)}</td><td>{r.category}</td><td className="muted">{r.warnings.join(" ; ")}</td></tr>)}</tbody>
              </table>
            </div>
            <div className="row" style={{ marginTop: 10 }}>
              <button onClick={() => setPreview(null)}>{t("cancel")}</button>
              <button className="primary grow" disabled={preview.result.errors.length > 0 || preview.result.toImport === 0} onClick={() => void commit()}>{t("importCommit")}</button>
            </div>
            <p className="muted">Colonnes attendues (en-tête) : name, barcode, price, cost, taxRate, category, unit, stock, sku. Séparateur ; ou ,</p>
          </div>
        )}
      </div>
    </div>
  );
}

/** CSV simple avec en-tête ; séparateur « ; » ou « , » détecté sur la première ligne. */
export function parseCsv(text: string): Record<string, string>[] {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return [];
  const sep = (lines[0]!.match(/;/g)?.length ?? 0) >= (lines[0]!.match(/,/g)?.length ?? 0) ? ";" : ",";
  const split = (l: string) => {
    const out: string[] = [];
    let cur = "";
    let inQ = false;
    for (const ch of l) {
      if (ch === '"') inQ = !inQ;
      else if (ch === sep && !inQ) {
        out.push(cur);
        cur = "";
      } else cur += ch;
    }
    out.push(cur);
    return out.map((s) => s.trim());
  };
  const header = split(lines[0]!).map((h) => h.toLowerCase().replace(/[^a-z]/g, ""));
  const map: Record<string, string> = { nom: "name", name: "name", designation: "name", codebarres: "barcode", codebarre: "barcode", barcode: "barcode", ean: "barcode", code: "barcode", prix: "price", price: "price", prixvente: "price", cout: "cost", cost: "cost", tva: "taxRate", taxrate: "taxRate", taxe: "taxRate", categorie: "category", category: "category", groupe: "category", unite: "unit", unit: "unit", stock: "stock", quantite: "stock", sku: "sku", reference: "sku", ref: "sku" };
  return lines.slice(1).map((l) => {
    const cells = split(l);
    const row: Record<string, string> = {};
    header.forEach((h, i) => {
      const k = map[h];
      if (k && cells[i] !== undefined && cells[i] !== "") row[k] = cells[i]!;
    });
    return row;
  });
}
