/**
 * Données de démonstration (séparées des données réelles : utiliser un THUNDER_DATA_DIR dédié).
 *
 *   npm run seed                                  → entreprise démo + articles de base
 *   npm run seed -- --aronium "C:\...\products.xml" → + import de l'export Aronium
 *
 * Comptes : amine / 1234 (gérant), sara / 2222 (caissière), youssef / 3333 (responsable).
 */
import { existsSync } from "node:fs";
import { Engine } from "@thunder/engine";
import { loadConfig } from "./config.js";
import { readAroniumFile } from "./aronium-import.js";

const config = loadConfig();
const args = process.argv.slice(2);
const aroniumIdx = args.indexOf("--aronium");
const aroniumPath = aroniumIdx >= 0 ? args[aroniumIdx + 1] : undefined;

const engine = new Engine({ databasePath: config.databasePath });
if (engine.auth.isInitialized()) {
  console.log(`Base déjà configurée (${config.databasePath}). Supprimer le fichier ou choisir THUNDER_DATA_DIR pour une nouvelle démo.`);
} else {
  const ids = engine.auth.setup({
    tenantName: "Épicerie Démo Thunder",
    activity: "retail",
    currency: "MAD",
    country: "MA",
    timezone: "Africa/Casablanca",
    branchName: "Boutique principale",
    branchCode: "S1",
    terminalName: "Caisse 1",
    terminalCode: "C1",
    owner: { displayName: "Amine", username: "amine", pin: "1234" }
  });
  const owner = engine.auth.loginWithPin("amine", "1234", ids.terminalId);
  engine.auth.createUser(owner, { displayName: "Sara", username: "sara", pin: "2222", roleCodes: ["cashier"] });
  engine.auth.createUser(owner, { displayName: "Youssef", username: "youssef", pin: "3333", roleCodes: ["branch_manager"] });

  const base = [
    { name: "Pain", barcode: "2000000000017", price: "1.20", taxRate: "0", category: "Boulangerie", stock: "50" },
    { name: "Lait 1 L", barcode: "6111000000001", price: "7.50", taxRate: "0", category: "Frais", stock: "24" },
    { name: "Eau minérale 1,5 L", barcode: "6111000000002", price: "6.00", taxRate: "7", category: "Boissons", stock: "36", cost: "4.50" },
    { name: "Café Tiger", barcode: "6111251841251", price: "20.00", taxRate: "20", category: "Épicerie", stock: "12", cost: "17" },
    { name: "Sunsilk 180 ml", barcode: "6221155025302", price: "14.00", taxRate: "20", category: "Hygiène", stock: "8", cost: "11" },
    { name: "Sucre 1 kg", barcode: "6111000000003", price: "8.50", taxRate: "7", category: "Épicerie", stock: "30" },
    { name: "Huile 1 L", barcode: "6111000000004", price: "18.00", taxRate: "10", category: "Épicerie", stock: "15" }
  ];
  const r = engine.catalog.importCommit(owner, base);
  for (const p of engine.catalog.list(owner).slice(0, 6)) engine.catalog.upsertProduct(owner, { ...productToUpsert(p), isFavorite: true });
  console.log(`Démo créée : ${r.imported} articles, comptes amine/1234, sara/2222, youssef/3333`);

  if (aroniumPath) {
    if (!existsSync(aroniumPath)) {
      console.error(`Fichier Aronium introuvable : ${aroniumPath}`);
    } else {
      const rows = readAroniumFile(aroniumPath);
      const preview = engine.catalog.importPreview(owner, rows);
      const clean = rows.filter((_, i) => !preview.errors.some((e) => e.row === i + 1));
      const res = engine.catalog.importCommit(owner, clean);
      console.log(`Import Aronium : ${rows.length} lignes lues, ${res.imported} importées, ${res.skipped} ignorées (doublons), ${preview.errors.length} en erreur`);
      for (const e of preview.errors.slice(0, 10)) console.log(`  ligne ${e.row} : ${e.message}`);
    }
  }
}
engine.close();

function productToUpsert(p: ReturnType<Engine["catalog"]["get"]>) {
  return {
    id: p.id,
    sku: p.sku ?? undefined,
    name: p.name,
    nameAr: p.nameAr ?? undefined,
    categoryId: p.categoryId,
    unit: p.unit,
    kind: p.kind,
    priceMinor: p.priceMinor,
    costMinor: p.costMinor,
    taxRateBp: p.taxRateBp,
    priceIncludesTax: p.priceIncludesTax,
    barcodes: p.barcodes,
    trackStock: p.trackStock,
    stockThresholdMilli: p.stockThresholdMilli,
    isActive: p.isActive
  };
}
