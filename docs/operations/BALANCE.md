# Brancher une balance

Thunder accepte deux façons de vendre au poids. Les deux peuvent être actives en même temps.
Réglages : **Paramètres > Balance** (propres à chaque poste). Les articles vendus au poids ont l'unité **Kilo**
dans le Catalogue.

## 1. Balance étiqueteuse (CAS, Dibal, Bizerba, Mettler…)

La balance pèse, puis imprime une étiquette dont le code-barres EAN-13 commence par **2** :

```
2X  PPPPP  VVVVV  C
│   │      │      └ clé de contrôle (vérifiée : une étiquette mal lue est refusée)
│   │      └ poids en grammes, ou prix en centimes (selon le réglage)
│   └ numéro d'article de la balance (PLU), 4, 5 ou 6 chiffres
└ préfixe (21 à 29 par défaut)
```

1. Dans la balance, chaque article a un **PLU** (ex. 123 pour les tomates).
2. Dans Thunder > Catalogue, l'article « Tomates » : unité **Kilo**, **référence = 123** (ou code-barres = 123).
3. Paramètres > Balance : cocher **Lire les étiquettes de balance**, choisir **poids** ou **prix** et la
   longueur du PLU selon le format programmé dans la balance (voir sa notice : « format de code-barres »).
4. Au scan de l'étiquette, l'article s'ajoute avec le poids exact (ou la quantité déduite du prix, au gramme près).

## 2. Balance reliée au PC (câble série RS-232 ou USB-série)

1. Brancher la balance (adaptateur USB-série si le PC n'a pas de port COM ; installer son pilote Windows).
2. Paramètres > Balance : **Balance série / USB**, vitesse (souvent 9600 bauds) et **demande du poids** :
   - *Aucune* si la balance envoie le poids en continu ;
   - *ENQ* pour les CAS, Dibal… ; *W* pour les Mettler-Toledo ; voir la notice de la balance.
3. **Connecter et tester** : poser un objet, le poids doit s'afficher puis passer à « stable ».
4. En vente, toucher un article au kilo ouvre **Peser** : le poids s'affiche en direct, **Ajouter** n'est possible
   qu'avec un poids stable. Sans balance, le poids peut être saisi au pavé.

Formats de trame reconnus : CAS / A&D (`ST,GS,+  1.250kg`), Mettler-Toledo SICS (`S S 1.250 kg`), génériques
(`+0001.250kg`, `1250 g`), Dibal (grammes sans unité). Le premier port série du PC est utilisé.

## À valider avec la balance réelle du client

- Le format d'étiquette exact (préfixes, longueur du PLU, poids ou prix) : faire un essai de scan avant la mise en service.
- Pour une balance reliée : vitesse, parité (8N1 utilisé) et commande de demande ; tester la stabilité.
- Une balance **homologuée** (métrologie légale) reste la référence du poids : Thunder ne modifie jamais le poids lu.
