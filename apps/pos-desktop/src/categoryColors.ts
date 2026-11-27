/**
 * Couleurs des catégories : une seule règle pour tout Thunder (écran de vente, catalogue, stock).
 * Couleur choisie par le gérant si elle existe, sinon une couleur stable déduite de l'identifiant.
 * Palette sans violet (règle de design), lisible en clair et en sombre.
 */
export const CATEGORY_PALETTE = ["#2563eb", "#0d9488", "#d97706", "#db2777", "#059669", "#dc2626", "#0891b2", "#65a30d", "#a16207", "#64748b"];

export function hashColor(key: string): string {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return CATEGORY_PALETTE[h % CATEGORY_PALETTE.length]!;
}

export function categoryColor(c: { id: string; color: string | null }): string {
  return c.color ?? hashColor(c.id);
}
