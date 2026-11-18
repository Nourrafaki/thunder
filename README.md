# ⚡ Thunder — logiciel de caisse et de gestion multi-activité

Application de caisse Windows **sans hébergement obligatoire** : base métier locale (SQLite),
encaissement sans Internet, service métier local sur le PC du commerce, interface React/Electron.
Référence : `docs/requirements/CAHIER_DES_CHARGES_v1.2_2026-11-15.txt` (cadrage, architecture desktop, agent IA, offres).

## État du projet (lot « Socle + Caisse », pilote commerce de détail)

| Capacité | État |
|---|---|
| Configuration initiale (entreprise, établissement, caisse, gérant) | ✅ |
| Comptes individuels, PIN avec limitation des essais, rôles et droits contrôlés par le moteur | ✅ |
| Catalogue, codes-barres (unicité), favoris, recherche unique tolérante aux accents, scan | ✅ |
| Import CSV avec aperçu, validation, doublons ; import d'un export Aronium (`products.xml`) | ✅ |
| Vente : panier, attente/reprise, remises plafonnées par rôle, espèces + rendu, paiement partagé | ✅ |
| Vente immuable, retour partiel/total lié à l'original, idempotence (rejeu sans double effet) | ✅ |
| Fond de caisse : ouverture, entrées/sorties motivées, clôture (à l'aveugle possible), écart | ✅ |
| Montants par employé : CA attribué (parts explicites), encaissements par caissier, « Non attribué » | ✅ |
| Ticket 58/80 mm (texte), duplicata, file d'impression persistante, panne d'imprimante visible | ✅ |
| Impression ESC/POS : imprimante Windows (RAW), réseau 9100, fichier ; PC858 ; coupe ; tiroir-caisse | ✅ (validation papier à faire, voir `docs/operations/IMPRIMANTE.md`) |
| Ticket arabe en mode image (rendu navigateur → bitmap 1 bit → GS v 0) | ✅ |
| Stock simple : mouvements tracés, seuils, alertes | ✅ |
| Journal d'audit, outbox de synchronisation (événements en attente visibles) | ✅ |
| Sauvegardes chiffrées toutes les 15 min, copie vérifiée sur disque externe/NAS (rotation), alertes, conservation, test de restauration, restauration (y compris poste de remplacement) | ✅ (voir `docs/operations/SAUVEGARDES.md`) |
| Français / arabe (RTL), clair / sombre | ✅ (interface) |
| Paramètres > Tickets : logo, en-tête, pied de page, options, aperçu, test, brouillon → activation, historique et restauration | ✅ |
| Paramètres > Apparence : thème versionné (couleurs, logo, formes, disposition caisse), modèles par métier, aperçu clair/sombre caisse/tablette/mobile, contrôle WCAG | ✅ |
| Préférences personnelles (clair/sombre/système, taille du texte, densité, langue) | ✅ |
| Paramètres > Utilisateurs : création, rôles multiples, désactivation/réactivation, réinitialisation et déblocage du PIN, matrice des droits ; « Changer mon PIN » | ✅ |
| Installateur Windows (NSIS, sans droits admin, raccourci Bureau, données conservées à la désinstallation), application Electron autonome | ✅ (non signé : voir `docs/operations/INSTALLATION.md`) |
| Portail distant du gérant (VPN), licence signée, mises à jour automatiques signées | ⏳ |
| Modules restaurant / coiffure, agent IA | ⏳ après validation du pilote |

## Structure

```
apps/
  pos-desktop/      Interface de caisse (React + Vite) et coquille Electron sécurisée
  local-service/    Service métier local HTTP (Fastify, 127.0.0.1:7474), seed de démonstration
  manager-web/      Portail du gérant (lot ultérieur)
packages/
  ui/               Moteur de thème : contrastes WCAG, jetons clair/sombre, modèles par métier
  domain/           Calculs et règles métier purs : argent en centimes, ventes, caisse, attribution, droits
  contracts/        Schémas zod des commandes et codes d'erreur partagés
  database-local/   Schéma SQLite versionné (migrations), ouverture WAL, sauvegarde cohérente
  engine/           Moteur métier (autorité) : auth, catalogue, caisse, ventes, stock, rapports, audit, outbox
  printing/         Rendu de ticket par blocs (58/80 mm, FR/AR, duplicata)
docs/               Exigences, décisions d'architecture, exploitation
```

## Démarrer en développement

Prérequis : Node.js ≥ 22.12 (testé avec 24), npm ≥ 10, Windows 11.

```bash
npm install
npm test                      # 132 tests (domaine, base, impression, moteur, service)
npm run typecheck             # paquets Node ; l'interface : npm run typecheck -w @thunder/pos-desktop

# Données de démonstration (base dédiée, séparée des données réelles)
set THUNDER_DATA_DIR=%CD%\data
npm run seed -- --aronium "C:\Users\DELL\Desktop\speedsoft\products.xml"   # l'option --aronium est facultative

# Service local puis interface
npm run dev:service           # http://127.0.0.1:7474/health
npm run dev:pos               # http://127.0.0.1:5173
npm run electron:dev -w @thunder/pos-desktop   # coquille Electron (lance le service si besoin)

# Installateur Windows
npm run dist:win              # build/release/Thunder-Setup-0.1.0.exe
```

Comptes de démonstration : `amine / 1234` (gérant), `sara / 2222` (caissière), `youssef / 3333` (responsable).
Raccourcis caisse : **F2** recherche, **F9** attente, **F12** encaisser, **Échap** fermer.

Sans seed, l'interface affiche l'assistant de configuration à la première ouverture.

## Principes non négociables (issus du cahier des charges)

- Les prix, taxes et droits sont relus par le **moteur local** : l'interface ne décide jamais d'un montant ni d'une autorisation.
- Montants en **centimes entiers**, quantités en millièmes, arrondi documenté (`docs/architecture/ROUNDING.md`).
- Une vente validée est **immuable** ; correction uniquement par retour lié à l'original, motivé et journalisé.
- Vente, lignes, paiements, mouvements de stock, événement de synchronisation et travail d'impression sont écrits dans **une seule transaction**.
- Toute commande d'écriture porte une **clé d'idempotence** : rejouée, elle renvoie le résultat existant sans double effet.
- Statuts de **vente**, de **paiement** et d'**impression** séparés ; une panne d'imprimante ne recrée jamais une vente.
- Le service local n'écoute que sur **127.0.0.1** ; aucun secret éditeur, aucune clé IA dans l'application.

## Données de test disponibles sur ce poste

`C:\Users\DELL\Desktop\speedsoft\` contient un export Aronium (`products.xml`, ~1 400 articles réels importés par le seed),
des sauvegardes `.db` Aronium et les pilotes d'imprimante XPrinter — utiles pour le lot d'impression réelle.
