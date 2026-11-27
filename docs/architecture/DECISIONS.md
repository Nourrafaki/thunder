# Décisions d'architecture — Thunder

Journal des décisions prises au démarrage (16 novembre 2026). Les décisions du cahier des charges
(architecture desktop sans hébergement, Electron + React + TypeScript, SQLite local) sont reprises telles quelles.

## D1 — Monorepo npm workspaces, TypeScript strict, sources consommées directement

Les paquets exposent `src/index.ts` (pas de build intermédiaire) ; Vite et tsx les consomment directement.
`tsc -b` sert au contrôle de type. Un build de distribution (esbuild/electron-builder) viendra avec le lot « installation reproductible ».

## D2 — Moteur métier séparé du service HTTP et de l'interface

`@thunder/engine` est une bibliothèque pure (SQLite + domaine). Le service local (`apps/local-service`) l'expose
en HTTP sur 127.0.0.1 ; l'interface (renderer Electron ou navigateur) n'accède jamais à la base.
Avantages : le futur portail du gérant et l'agent IA réutilisent les mêmes services et les mêmes droits ;
les tests du moteur tournent sans serveur ; plusieurs caisses passeront par une seule API locale (jamais un SQLite partagé).

## D3 — better-sqlite3, WAL, synchronous=FULL, STRICT tables

Transactions synchrones simples, performance suffisante pour 20 000 références. Les tables STRICT évitent
les dérives de type. Le fichier reste sur disque local. Pour Electron, le service tourne dans un processus Node
séparé (pas de recompilation native du renderer).

## D4 — Argent : centimes entiers, quantités en millièmes, taux en points de base

Jamais de flottants. Arrondi « demi vers le haut sur la valeur absolue » par ligne ; totaux = sommes de lignes.
Remise ticket répartie au prorata des lignes, reste distribué centime par centime (aucun centime perdu).
Taxe incluse par défaut (TTC, détail marocain) ; un prix HT est converti en TTC à la ligne.

## D5 — Identité et droits

Un utilisateur = compte individuel avec PIN (scrypt + sel), verrouillage 5 minutes après 5 échecs.
Les rôles portent des plafonds de remise ligne/ticket ; le moteur refuse une remise au-delà du plafond,
indépendamment de l'interface. Un `employee` distinct du `user` permet un intervenant sans compte de connexion.

## D6 — Pilote mono-tenant, schéma multi-tenant

Chaque table métier porte `tenant_id` et le moteur filtre systématiquement, mais une installation ne contient
qu'une entreprise, un établissement et un terminal (commande `setup`). Le multi-établissement reste un lot ultérieur.

## D7 — Paiements enregistrés nets du rendu

Les lignes `payment` stockent les montants appliqués à la vente (somme = total). Le rendu est stocké sur la vente.
Le ticket affiche « Espèces reçues » = espèces appliquées + rendu. La formule de caisse utilise directement les paiements.

## D8 — Retours comme documents compensateurs

Un retour est une `sale` de type `return` avec montants négatifs, liée à l'original ligne par ligne (`original_line_id`),
même réalisateur et mêmes parts que la ligne d'origine (le CA attribué est corrigé), paiement négatif attribué au caissier
qui rembourse. Impossible de retourner plus que le reste vendu. Dernière quantité = reste exact (pas de centime perdu).

## D9 — Outbox et audit dès le premier lot

Chaque écriture métier ajoute un événement `outbox_event` (jamais masqué dans l'interface) et un `audit_event`.
La synchronisation vers un site central n'est pas requise par l'architecture desktop ; l'outbox sert de journal
exportable et prépare un éventuel portail/consolidation.

## D10 — Impression en deux temps

La vente crée un `print_job` persistant avec la version du modèle et les données figées du ticket.
L'impression (navigateur/Electron aujourd'hui, ESC/POS raster ensuite) marque le job `printed` ou `failed` ;
un réessai ou un duplicata ne touche jamais la vente.

## D11 — Modèles de ticket versionnés, logo référencé

Chaque enregistrement de Paramètres > Tickets crée une version (`receipt_template`) en brouillon ; seule l'activation
change le ticket des prochaines ventes. Restaurer = réactiver une ancienne version ; l'historique n'est jamais effacé.
Chaque ticket fige au moment de la vente le modèle, la largeur et la langue ; un duplicata reproduit exactement cette
version (§5.5). Le logo est converti en 1 bit dans l'interface puis stocké dans la version du modèle ; les tickets n'en
gardent qu'une référence (`logoRef`) pour ne pas dupliquer ~15 Ko par vente. Textes saisis : texte simple, 64 caractères
par ligne, 6 lignes, variables `{{number}}`, `{{date}}`, `{{terminal}}` seulement ; balises et caractères de contrôle
(dont ESC) refusés. Numéro, date, caisse, lignes, total, taxes, paiements et rendu ne sont pas désactivables.

## D12 — Thème : choix contrôlés, couleurs dérivées et vérifiées

Le gérant ne saisit jamais de CSS : il choisit une couleur principale, une couleur d'accent, des tons neutres
(froids/neutres/chauds), une forme de bouton, une densité, une taille de touche, une disposition de caisse et un mode
par défaut. `@thunder/ui` dérive toutes les couleurs des modes clair et sombre (texte sur bouton noir ou blanc selon le
meilleur contraste, teinte de texte assombrie ou éclaircie jusqu'à 4,5:1, couleur de marque éclaircie en sombre) et
vérifie 22 paires texte/fond (WCAG AA). Une couleur quasi invisible ou une paire illisible bloque l'enregistrement,
côté interface et côté moteur. Logo d'interface : PNG/JPEG/WebP ≤ 200 Ko, vérifié par signature de fichier ; SVG refusé.
Le thème actif est public (écran de connexion à la marque) et ne contient aucune donnée métier. Un thème activé pendant
une vente est mis en attente et appliqué quand le panier est vide. Préférences personnelles (mode, taille du texte,
densité, langue) stockées par utilisateur ; elles ne modifient ni les couleurs ni le logo de l'entreprise.
Fond du mode sombre personnalisable (`colors.darkBackground`) : huit fonds proposés, une teinte dérivée de la couleur
principale ou une couleur libre ; panneaux, zones secondaires et bordures en sont dérivés, et un fond trop clair
(luminance > 0,06) est refusé. Sans réglage, le mode sombre suit les tons neutres.
Variante par établissement : prévue par le schéma (`theme.branch_id`), non exposée dans le pilote mono-établissement.

## D13 — Administration des comptes

Aucun compte n'est supprimé : un compte désactivé ne peut plus se connecter, ses sessions sont coupées immédiatement
et il n'apparaît plus comme réalisateur possible, mais ses ventes, encaissements et sessions de caisse restent attribués.
Garde-fous du moteur : pas d'auto-désactivation ni de retrait de son propre rôle de gérant ; au moins un gérant actif ;
seul un gérant crée, nomme, retire, désactive ou réinitialise un gérant. Un changement de rôle s'applique à la requête
suivante (l'acteur est reconstruit depuis la base à chaque appel). Réinitialiser un PIN lève le verrou et ferme les
sessions de la personne ; changer son propre PIN exige l'ancien. Un PIN faux lors de ce changement renvoie
`INVALID_PIN` (422), jamais 401, pour ne pas être confondu avec une session expirée. Aucun PIN n'est journalisé.
Les rôles restent ceux livrés (gérant, responsable, caissier, comptable) ; leur personnalisation est un lot ultérieur.

## D14 — Sauvegardes chiffrées sans cloud

Archive `.thunderbak` : en-tête en clair minimal (date, paramètres scrypt, IV, empreinte de clé) authentifié comme données
associées GCM ; contenu gzip(manifeste + base) chiffré AES-256-GCM, clé dérivée par scrypt (N=2^15) d'une clé de
récupération de 160 bits affichée une fois et confirmée par recopie. La clé du poste est protégée par DPAPI (compte
Windows) dans un fichier hors de la base : une sauvegarde ne contient jamais sa clé, et la clé papier est indispensable
sur un autre PC. Chaque archive est relue et déchiffrée après écriture ; la copie externe est comparée octet par octet.
Le support externe est identifié par un marqueur d'installation (rotation de disques, refus d'un disque d'une autre
installation). Restauration en deux temps (dépôt `restore-pending` puis échange au démarrage, ancienne base conservée)
pour ne jamais remplacer la base sous un service actif. Restauration publique autorisée uniquement sur un poste vierge.
Planification par minuterie dans le service local (1 contrôle/min) ; une seule sauvegarde à la fois.

## D15 — Empaquetage Windows

Electron 39 ; interface servie par un protocole privilégié `app://thunder` (origine stable, CORS restreint à cette
origine) ; service local regroupé par esbuild et exécuté par `utilityProcess` (Node d'Electron), hors de l'archive asar
avec `better-sqlite3` en binaire précompilé pour Electron (version 12.5.0, la 12.4.1 n'en publiait pas pour Electron 39).
Port local choisi au démarrage (7474 et suivants), transmis à l'interface par le preload. Instance unique, relance
automatique du service (3 tentatives), journal avec rotation, redémarrage complet via IPC. Installateur NSIS par
utilisateur (pas d'élévation), données dans `%LOCALAPPDATA%\Thunder\data` jamais supprimées à la désinstallation.
Signature de code et mises à jour automatiques : prévues via `CSC_LINK`, non actives sans certificat.

## Hors périmètre volontaire de ce lot

Portail distant (VPN), licence signée, sauvegardes planifiées vers support externe, éditeur de ticket/thème,
modules restaurant/coiffure, agent IA, clients/fidélité, multi-caisses. Le schéma les prévoit (tables `receipt_template`,
`theme`, `outbox_event`, `tenant/branch/terminal`).

## D16 — Écran de vente « tactile » inspiré des caisses du marché (2026-11-26)

Retour du gérant : l'écran de vente n'était pas assez simple. Il suit désormais le parcours habituel des caisses
tactiles (type Odoo POS), en trois écrans :

1. **Commande** — tous les articles en tuiles colorées par catégorie (pastilles de catégorie, Favoris, recherche/
   douchette) ; à côté, le ticket et un **pavé numérique** : on touche une ligne puis `Qté` ou `% Remise` et on tape
   la valeur (la première touche remplace, `⌫` deux fois supprime la ligne). Gros bouton **Paiement** avec le total.
   Si la caisse est fermée, l'ouverture (fond de caisse au pavé) se fait directement ici.
2. **Paiement** (plein écran) — toucher un moyen de paiement ajoute une ligne pour le reste dû ; pavé + billets
   rapides (+20, +50, +100, +200 : le premier billet remplace, les suivants s'additionnent) ; le **rendu** s'affiche en
   grand ; `Valider` (Entrée). Taper un montant sans choisir de moyen = espèces.
3. **Reçu** (plein écran) — « Paiement réussi », rendu, impression automatique si configurée, gros bouton
   **Nouvelle commande** (Entrée).

Inchangé : le moteur recalcule et vérifie tout (plafonds de remise, rendu uniquement sur espèces, idempotence).
Grands catalogues : 120 tuiles affichées puis « Afficher plus » ; la recherche reste le moyen rapide.

### D16 bis — Postes tactiles

Les caisses sont des écrans tactiles. Sur un poste tactile (détecté automatiquement ; forçage possible par
`localStorage["thunder.touch"] = "1" | "0"`) :

- le champ de recherche n'ouvre jamais le clavier de Windows (il masquerait la caisse) : toucher le champ ouvre un
  **clavier AZERTY intégré** sous les articles ;
- la **douchette** est captée même quand aucun champ n'a le focus (frappes + Entrée = scan) ;
- pas de zoom par pincement (Electron), pas de sélection de texte sur appui long, catégories sur plusieurs lignes
  (pas de défilement horizontal), retour visuel à l'appui au lieu des effets de survol.

### D16 ter — Coque épurée

- Les 7 onglets sont remplacés par un bouton **☰ <écran courant>** qui ouvre un menu en grandes tuiles (icône,
  nom, rôle de l'écran) ; hors de la vente, un bouton **Retour à la vente** reste visible.
- Plus de barre d'état permanente : en haut à droite, seulement « Caisse ouverte / fermée » et les alertes qui
  demandent une action (sauvegarde, impression échouée, thème en attente), chacune menant à l'écran concerné.
  Le poste, la file de synchronisation et le mode hors ligne sont en pied du menu.
- Tuiles d'articles : nom en clair sur 3 lignes, prix en gras, bandeau de couleur de la catégorie.
- Ticket : quantité en pastille devant le nom, prix unitaire et unité dessous.
- Les avertissements de vente (stock) sont des notifications brèves qui ne décalent plus les articles.
- Moyens de paiement affichés en français partout (plus de codes « cash », « card_terminal »).

## D17 — Design « Thunder 2 » (2026-11-26)

Demande du gérant : un design moderne, interactif, qui ne « fasse pas IA ». Choix :

- Identité par défaut **noir et blanc de terminal** (encre `#1c1917`, neutres chauds, touche ambre), inversée en mode
  sombre ; préréglage Salon sans violet (framboise).
- Police **IBM Plex Sans / Plex Sans Arabic** embarquée (hors ligne, français et arabe, chiffres tabulaires).
- Icônes **Lucide** (un seul jeu au trait, licence ISC) à la place des icônes dessinées et des emojis.
- Filets plutôt qu'ombres, un seul style de bouton, casse de phrase, animations courtes et sans rebond (onde sur la
  tuile touchée, ligne qui glisse dans le ticket, total qui saute, entrée des écrans), coupées si le système demande
  moins d'animations.
- Les règles sont dans le skill `thunder-pos-ui`. Le skill tiers « taste » (installé localement, hors dépôt) a servi
  de référence pour les principes, pas pour ses règles de site vitrine.

## D18 — Marque Thunder (2026-11-27)

Le gérant a créé le logo et l'animation d'ouverture dans un outil de design (« Thunder — Logo & ouverture »). Intégration :

- Symbole ticket dentelé + éclair repris à l'identique (`src/brand.tsx`), sur la connexion, la configuration,
  l'écran d'attente Electron et l'**icône Windows** (`npm run icons`, carré Orage, ticket Éclair).
- Polices de la maquette : Inter (interface) et Space Grotesk (logo, titres, montants), embarquées.
- Couleurs : Orage `#0E1116` pour les actions du thème Thunder ; Éclair `#FFC400` réservé au logo et à l'animation ;
  accent du thème en or lisible `#946200` (le jaune vif échoue au contraste de texte, que le moteur de thème contrôle).
- Animation d'ouverture jouée une fois par lancement, passable d'un toucher, coupée si Windows réduit les animations.

## D19 — Rapports réservés à la direction (2026-11-27)

Demande du gérant : le personnel ne doit voir aucun rapport.

- Rôles **Caissier** et **Responsable** : plus de `reports.own` ni `reports.team` (préréglages, et migration 8 pour les
  bases existantes). **Propriétaire** et **Comptable** gardent l'accès.
- Refus côté moteur (403 « droit requis : reports… »), pas seulement un onglet masqué. L'onglet Rapports apparaît dès
  qu'un des droits `reports.own` / `reports.team` / `reports.all` est présent (le comptable le voit).
- Non concerné : l'écran Caisse montre au caissier les chiffres de sa session (attendu en espèces) ; l'option
  « clôture à l'aveugle » permet de les masquer.

## D20 — Sauvegardes éteintes par défaut (2026-11-27)

Choix du gérant, après explication du risque (perte de l'historique en cas de panne, vol ou virus) : la fonction reste
dans Thunder mais est **désactivée par défaut**.

- `enabled` vaut `false` par défaut ; aucune sauvegarde automatique tant que le gérant ne l'active pas.
- Éteintes, elles ne produisent **aucune alerte** à l'écran (plus de badge « en retard », « pas de clé », « pas de
  support externe »).
- Paramètres > Sauvegardes affiche « Sauvegardes désactivées », le risque en une phrase et le bouton « Activer les
  sauvegardes » ; « Sauvegarder maintenant » et la restauration restent disponibles.

## D21 — Apparence simplifiée (2026-11-27)

Paramètres > Apparence refait pour être facile : quatre étapes numérotées (logo et nom, style en cartes illustrées,
couleur principale en pastilles nommées sans violet + « Autre… », affichage clair/sombre/Windows avec taille des boutons
et des articles), un aperçu fidèle de la caisse actuelle (rail, articles, ticket, pavé) en clair ou en sombre, et **un
seul bouton « Appliquer »** (enregistre et active la version ; « Annuler les modifications » revient à l'apparence en
service). Réglages fins, lisibilité détaillée et historique (« Remettre » une version) sont repliés. Le moteur de thème
bloque toujours une combinaison illisible.

### D21 bis — Styles vraiment différents

Retour du gérant : changer de style changeait trop peu. Deux réglages visibles sont ajoutés au thème (`layout.railStyle` :
barre de gauche claire / sombre / couleur ; `layout.tileStyle` : articles en contour / teintés par catégorie / bandeau),
réglables sous les cartes de style. Chaque modèle a son caractère : Thunder = barre sombre, contours, arrondi ;
Commerce = barre claire, bandeaux, carré, compact ; Restaurant = barre couleur, tuiles teintées, grandes touches, pilule ;
Salon = barre couleur framboise, contours, pilule. Les thèmes déjà enregistrés gardent leur aspect (valeurs par défaut
« claire » et « contour »).

### D21 ter — Page teintée de la couleur choisie

Demande du gérant : choisir le rose doit rendre toute la page « rose comme du blanc », pas du rose vif. Nouveau ton
de fond `neutral: "brand"` : fonds, panneaux et bordures calculés à partir de la couleur principale (≈ 2 à 26 % de la
couleur dans du blanc ; en sombre, gris très foncés légèrement teintés), textes quasi noirs. Choisir une couleur à
l étape 3 teinte la page automatiquement, sauf si « Fond blanc » a été choisi ; le modèle Salon est teinté. Testé :
les 10 couleurs proposées restent lisibles en clair et en sombre.

## D22 — Écran Caisse tactile (2026-11-27)

État du tiroir en tête (ouverte depuis, espèces attendues en grand sauf clôture à l aveugle, ventes, encaissé par
moyen), quatre grandes actions (entrée, sortie, ouvrir le tiroir, clôturer), montants au pavé et motifs en un toucher,
clôture guidée : comptage billet par billet et pièce par pièce (MAD : 200/100/50/20, 10/5/2/1/0,50/0,20/0,10 ; EUR et
générique prévus) ou total direct, résultat attendu / compté / écart avant confirmation, explication demandée si
écart. Ouverture au pavé avec reprise du montant compté à la dernière clôture. Mouvements et clôtures en listes.
Le moteur reste l autorité (droits, attendu, écart).

### D22 bis — Son d ouverture du tiroir

À chaque ouverture réussie du tiroir (après une vente en espèces quand le service confirme l impulsion `drawerOpened`,
bouton « Ouvrir le tiroir » de l écran Caisse, test dans Paramètres > Imprimante), Thunder joue un son synthétisé
(Web Audio : glissement du tiroir puis tintement de caisse ; aucun fichier, hors ligne). Réglable par poste
(Paramètres > Imprimante : « Jouer un son à l ouverture du tiroir », bouton « Écouter »), activé par défaut.
Sans imprimante configurée il n y a pas de tiroir, donc pas de son.

### D22 ter — Vrai enregistrement de caisse

Les sons de synthèse ne ressemblaient pas assez à une ouverture de caisse (retour du gérant). Son par défaut :
enregistrement réel d une caisse Sam4s ER-180T (« WWS Electroniccashregister.ogg », Work With Sounds / Werstas,
Wikimedia Commons, **CC BY 4.0**), intégré sans modification (`src/assets/sounds/`, crédits dans `CREDITS.md`) ;
seul le passage du tiroir (10,15 s à 11,15 s : verrou, choc, roulement) est joué, avec fondus. Crédit affiché dans
Paramètres > Imprimante. Les deux sons de synthèse restent au choix ; repli automatique sur la synthèse si
l enregistrement ne peut pas être lu.

## D23 — Catalogue tactile (2026-11-27)

Recherche instantanée (nom, nom arabe, référence, code-barres, sans accents), filtres en un toucher (Tous, Favoris,
Stock bas, Rupture, Archivés) et catégories en pastilles ; liste lisible (couleur de catégorie, prix, badge de
stock, étoile Favori en un toucher). Fiche article en panneau latéral : nom (+ arabe), catégorie en pastilles (création
sur place), produit/service, prix TTC en grand, TVA marocaine en un toucher (0/7/10/14/20 %), prix d achat avec marge
calculée, codes-barres en étiquettes (scanner + Entrée), référence, unité, seuil d alerte, favori, archivage.
Fenêtre Catégories : créer, renommer, choisir la couleur. Une seule règle de couleur de catégorie
(`src/categoryColors.ts`) pour la vente et le catalogue, palette sans violet. Import CSV avec aperçu conservé.

## D24 — Stock tactile (2026-11-27)

Chiffres clés (suivis, rupture, stock bas) cliquables, recherche, filtres (Tous, Stock bas, Rupture, En stock) et
catégories ; quantités en grand avec jauge par rapport au seuil ; « + Réception » sur chaque ligne. Panneau article :
stock actuel, quatre actions (Réception +, Perte −, Inventaire = quantité comptée avec écart calculé, Correction ±),
quantité au pavé, motifs en un toucher, aperçu « avant → après », historique en clair (Vente, Réception, Perte...).
« Inventaire rapide » : scanner ou nom, quantité comptée, Entrée ; l écart est enregistré comme mouvement
« inventaire », un compte juste n enregistre rien. Toujours des mouvements tracés par le moteur.

### D16 quater — Vente plus tactile (2026-11-27)

Catégories sur une seule ligne à faire glisser (boutons 48 px, fondu sur le bord) au lieu de 2-3 lignes ; démarrage
sur « Favoris » s il y en a ; pastille « ×n » sur les tuiles déjà dans le ticket ; sous la ligne sélectionnée, gros
boutons − / + / % Remise / Retirer (le pavé reste pour les quantités précises) ; « Vider » demande une confirmation
(3 s).

## D25 — Tickets tactiles (2026-11-27)

Période en un toucher (aujourd hui, 7 jours, 30 jours), recherche par numéro, totaux de la période (tickets, total
vendu, retours), filtres (Tous, Ventes, Retours, Impression en échec), liste groupée par jour (heure, numéro, caissier,
nombre d articles, moyens de paiement, total ; retours en orange). Ticket affiché comme sur papier avec Imprimer /
Réimprimer. Retour guidé : quantités au − / + bornées au retournable, « Tout retourner », motif et moyen de
remboursement en un toucher (moyen d origine par défaut), montant estimé ; le moteur calcule le montant exact,
remet le stock et refuse un retour au-delà du vendu.

## D26 — Balance (2026-11-27)

Deux modes, cumulables, réglés par poste (Paramètres > Balance ; notice `docs/operations/BALANCE.md`) :
1. étiquettes de balance étiqueteuse : EAN-13 « 2X + PLU + valeur + clé », valeur = poids (g) ou prix (centimes),
   PLU de 4 à 6 chiffres ; l article est retrouvé par référence ou code-barres égal au PLU ; clé de contrôle vérifiée
   (`INVALID_BARCODE`) ; un vrai EAN connu reste prioritaire ; désactivé par défaut ;
2. balance reliée au PC (RS-232 / USB-série) lue par Web Serial (aucun module natif) : seule la permission « serial »
   est accordée dans Electron ; demande du poids aucune / ENQ / W / P ; trames CAS, Toledo SICS, génériques, Dibal ;
   « Ajouter » seulement sur poids stable ; saisie au pavé en secours.
Articles au kilo : toucher la tuile ouvre la pesée ; chaque pesée est une ligne distincte. Quantités affichées avec
virgule (1,25). À valider sur la balance réelle du client (format d étiquette, vitesse, commande).

## D27 — Type de caisse choisi à l installation (2026-11-27)

Première étape de l installation : « Quel type de caisse voulez-vous ? » en trois grandes cartes (Commerce /
Supermarché, Restaurant / Café, Salon de coiffure / Beauté) indiquant ce qui est prêt et ce qui arrive (plan de salle et
cuisine ; rendez-vous et fiche client). Le choix prépare Thunder : style (Commerce = style « Commerce » compact,
Restaurant, Salon), cinq catégories de départ colorées propres au métier, et en salon un nouvel article est une
prestation par défaut. Tout reste modifiable ensuite. Le changement « commerce → style Commerce » remplace l ancien
« commerce → style Thunder ».

## D28 — Promotions automatiques (2026-11-27)

Quatre types (calcul pur `@thunder/domain/promotions`, partagé moteur / écran) : prix promo, remise en %, « X achetés
= Y offerts » (unités entières), lot à prix fixe (lots complets). Cible : articles et/ou catégories ; dates de début
et de fin (fin incluse côté écran, exclusive en base) ; activable. Règles : la promotion la plus avantageuse pour le
client l emporte ; une remise manuelle du caissier remplace la promotion sur la ligne (pas de cumul) ; le **moteur**
applique les promotions à l encaissement (jamais reprises de l écran) et note « Promo : nom » sur la ligne.
Gestion : Catalogue > Promotions (droit catalog.edit) ; en vente, badge sur les tuiles et remise affichée sur la
ligne. Migration 9 : tables `promotion`, `promotion_target`.

## D29 — Rapport Z / X (2026-11-27)

Pour chaque session de caisse : rapport **X** tant qu elle est ouverte, rapport **Z** numéroté par poste (Z0001,
Z0002… dans l ordre des clôtures) une fois clôturée. Contenu : ouverture / clôture (qui, quand), premier et dernier
ticket, ventes (brut, promotions détaillées par promotion, remises caissier, total TTC), retours, net TTC, par moyen
de paiement, TVA par taux (HT / TVA / TTC), espèces (fond, ventes, entrées, sorties, remboursements, attendu,
compté, écart). Calculé à la demande depuis les ventes (rien de stocké en plus). Texte sans accents dans la largeur
du papier (32 / 48 colonnes), imprimé en ESC/POS ou par la boîte de dialogue Windows sans imprimante de tickets.
Accès : droit cash.view_history (gérant, responsable, comptable) ; pas les caissiers (D19). Écran Caisse : tuile
« Rapport X », bouton « Rapport Z » après clôture et sur chaque clôture précédente.

## D30 — Écran client (2026-11-27)

Second écran tourné vers le client : accueil (logo, message d accueil réglable, promotions en cours), ticket en
cours (articles, promotions, « vous économisez », total en très grand, dernière ligne mise en avant), paiement
(total, reçu, monnaie à rendre / reste), puis « Merci de votre visite » avec la monnaie. La caisse publie l état sur un
BroadcastChannel (rien ne sort du poste) ; l écran client est la même interface en lecture seule (`#customer`).
Application installée : fenêtre Electron plein écran, sans cadre, non focalisable, sur le second moniteur
(automatique ou choisi), ouverte au démarrage si activée (Paramètres > Écran client, réglage par poste) ; pont
preload limité à ouvrir / fermer / lister les moniteurs. Sans Electron : ouverture dans une fenêtre à part.
N affiche jamais d autre chiffre que le ticket en cours ni le nom du caissier.

## D31 — Mode « Supermarché » de l écran de vente (2026-11-27)

D après les photos de caisse de grande surface fournies par le gérant : écran à scanner d abord. Ticket en grand à
gauche (« Client suivant » quand vide, dernière vente rappelée), gros TOTAL ; à droite douze touches de fonction
colorées (Choix article, Info prix, Retour article, Duplicata dernier ticket, Mise en attente, Rappeler, Quantité,
Remise %, Supprimer ligne, Ouvrir tiroir, Abandon ticket confirmé, Clôture), champ de code, pavé de caisse avec ×
(quantité multipliée pour le prochain article), ←, C, 00, TOTAL et ✓. Paiement : billets de 20 / 50 / 100 / 200
à toucher (MAD, EUR). Choix par thème (`layout.saleMode` : tactile à tuiles ou supermarché ; Commerce = supermarché)
dans Paramètres > Apparence. Même moteur, mêmes promotions, balance et écran client. Photos gardées hors dépôt.
