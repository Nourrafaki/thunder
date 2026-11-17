# Politique d'arrondi et de calcul des montants

Implémentée dans `packages/domain/src/money.ts` et `sale.ts`, vérifiée par les tests.

| Grandeur | Représentation | Exemple |
|---|---|---|
| Montant | entier en unités mineures (centimes) | 14,00 MAD → `1400` |
| Quantité | entier en millièmes | 1,250 kg → `1250` |
| Taux (taxe, remise, part) | entier en points de base | 20 % → `2000`, 100 % → `10000` |

## Règles

1. **Arrondi** : division entière avec « demi vers le haut sur la valeur absolue » (`divRound`). 332,5 → 333 ; −332,5 → −333.
2. **Ligne** : `brut = round(prix_unitaire × qté / 1000)`. Si le prix est HT : `brut = base + round(base × taux / 10000)`.
3. **Remise ligne** : pourcentage → `round(brut × bp / 10000)` ; fixe → min(valeur, brut). `net = brut − remise`.
4. **Taxe incluse** : `taxe = net − round(net × 10000 / (10000 + taux))` ; `net_HT = net − taxe`.
5. **Remise ticket** : calculée sur la somme des nets, puis répartie sur les lignes au prorata (partie entière),
   le reste distribué centime par centime en partant de la dernière ligne non nulle. Somme des remises de ligne = remise ticket.
6. **Totaux** : `total = Σ net lignes`, `taxe = Σ taxes lignes`, `total_HT = total − taxe`. Jamais recalculés globalement.
7. **Parts entre employés** : chaque part = `round(net × part / 10000)`, la dernière part reçoit le reste exact.
8. **Retour partiel** : montant = `round(net_origine × qté_retour / qté_origine)` ; si la quantité retournée épuise le reste,
   montant = net d'origine − déjà remboursé.
9. **Paiements** : le rendu ne peut excéder les espèces reçues ; les paiements enregistrés sont nets du rendu.

Les règles fiscales par pays (arrondi réglementaire, mentions) restent à valider avant commercialisation (cahier des charges §10).
