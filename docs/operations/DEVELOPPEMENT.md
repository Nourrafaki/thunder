# Guide de développement

## Commandes

| Commande | Rôle |
|---|---|
| `npm install` | Installe tout le monorepo (workspaces) |
| `npm test` | Tous les tests (vitest) |
| `npm run typecheck` | Contrôle de type des paquets Node (`tsc -b`) |
| `npm run typecheck -w @thunder/pos-desktop` | Contrôle de type de l'interface |
| `npm run seed` | Base de démonstration (respecte `THUNDER_DATA_DIR`) ; `-- --aronium <products.xml>` pour importer un export Aronium |
| `npm run dev:service` | Service local avec rechargement (`tsx watch`) |
| `npm run dev:pos` | Interface Vite sur http://127.0.0.1:5173 |
| `npm run electron:dev -w @thunder/pos-desktop` | Coquille Electron pointant sur Vite |
| `npm run build -w @thunder/pos-desktop` | Build statique de l'interface dans `apps/pos-desktop/dist` |
| `npm run dist:win` | Installateur Windows dans `build/release` (`-- --dir` : application décompressée seulement) |
| `npm run icons` | Régénère l'icône (`apps/pos-desktop/build-resources`) |

## Variables d'environnement du service

| Variable | Défaut | Rôle |
|---|---|---|
| `THUNDER_DATA_DIR` | `%LOCALAPPDATA%\Thunder\data` | Dossier des données (base, sauvegardes) |
| `THUNDER_DB_PATH` | `<data>/thunder.db` | Fichier SQLite |
| `THUNDER_BACKUP_DIR` | `<data>/backups` | Destination par défaut de `POST /backup` |
| `THUNDER_HOST` / `THUNDER_PORT` | `127.0.0.1` / `7474` | Écoute locale uniquement |
| `THUNDER_SESSION_TTL_MINUTES` | `720` | Durée de session glissante |

Interface : `VITE_THUNDER_SERVICE_URL` (défaut `http://127.0.0.1:7474`) ; sous Electron, l'URL est transmise par le preload.

## API locale (résumé)

Toutes les routes sauf `/health`, `/setup/*`, `/auth/login`, `/auth/candidates` exigent `Authorization: Bearer <token>`.
Erreurs : `{ code, message, details }` avec codes de `packages/contracts` (ex. `NO_OPEN_CASH_SESSION` → 409, `FORBIDDEN` → 403).

- Auth : `POST /auth/login`, `POST /auth/logout`, `GET /auth/me`, `GET /employees`, `POST /me/pin`
- Utilisateurs : `GET /users`, `GET /roles`, `POST /users` (création), `POST /users/:id` (nom, rôles, actif, employé), `POST /users/:id/reset-pin`, `POST /users/:id/unlock`
- Catalogue : `GET /catalog/search?q=`, `GET /catalog/scan/:code`, `GET /catalog/favorites`, `GET/POST /catalog/products`, `GET /catalog/products/:id`, `GET/POST /catalog/categories`, `POST /catalog/import/preview|commit`
- Caisse : `GET /cash/sessions/:id/z` (rapport Z ou X : données + texte), `POST /cash/sessions/:id/z/print`, `GET /cash/current`, `POST /cash/open|movement|close`, `GET /cash/history`, `GET /cash/sessions/:id`
- Ventes : `POST /sales`, `POST /sales/return`, `GET /sales`, `GET /sales/:id`, `GET /sales/:id/receipt?duplicate=1&lang=ar`, `POST /sales/:id/reprint`, `POST /sales/hold`, `GET /sales/held`, `POST /sales/held/:id/take`
- Impression : `GET /print/jobs`, `POST /print/jobs/:id/result`, `GET /print/jobs/:id/layout`, `POST /print/jobs/:id/send` (corps optionnel `{ raster: { width, height, dataBase64 } }`), `POST /print/test`, `GET /sales/:id/print-job`
- Modèles de ticket : `GET /receipt-templates` (versions), `GET /receipt-templates/editor`, `GET /receipt-templates/:id`, `POST /receipt-templates` (brouillon), `POST /receipt-templates/:id/activate`, `POST /receipt-templates/reset-default`, `POST /receipt-templates/preview` ; `POST /print/test` accepte `{ template }` pour imprimer un brouillon
- Apparence : `GET /theme/active` (public), `GET /themes`, `GET /themes/editor`, `GET /themes/:id`, `POST /themes` (brouillon), `POST /themes/:id/activate`, `POST /themes/reset-default`, `POST /themes/evaluate` ; préférences : `GET/POST /me/preferences`
- Promotions : `GET /promotions`, `GET /promotions/live`, `POST /promotions` (création / modification), `POST /promotions/:id/delete`
- Réglages du poste : `GET/POST /settings/scale` (balance : connexion série, étiquettes EAN-13 « 2X »), `GET/POST /settings/printer`, `GET /printers` (imprimantes Windows), `POST /cash/drawer/open` (motif obligatoire)
- Stock : `GET /stock/levels?low=1`, `GET /stock/movements/:productId`, `POST /stock/adjust`
- Rapports : `GET /reports/employees?from&to`, `GET /reports/summary?from&to`
- Sauvegardes : `GET /backup/summary` (tous), `GET /backup/status`, `POST /backup/settings`, `POST /backup/key/generate`, `POST /backup/key/confirm`, `POST /backup/external/prepare`, `POST /backup/run`, `GET /backup/history`, `GET /backup/archives?target=local|external`, `POST /backup/verify`, `POST /backup/restore`, `POST /backup/restore/cancel` ; poste vierge : `POST /setup/restore/scan`, `POST /setup/restore`
- Technique : `GET /sync/outbox`, `POST /sync/outbox/ack`, `GET /audit`, `GET /health`

## Tests de recette couverts automatiquement

Scan connu / code inconnu, rejeu ×3 d'une vente (une seule vente, un seul effet de stock), remise interdite refusée par le moteur,
fond 500 + 800 − 100 → écart −20, Amine/Sara/Youssef (200 / 200 / −50), prestation partagée 60/40, retour partiel borné,
imprimante en panne sans nouvelle vente, duplicata, redémarrage hors ligne, sauvegarde cohérente restaurée, import avec doublons,
verrouillage après 5 PIN erronés, isolation des droits (caissier vs gérant).

## Prochain lot proposé

1. ~~Adaptateur d'impression ESC/POS~~ fait (voir `IMPRIMANTE.md`) ; validation sur l'imprimante XPrinter à faire.
2. ~~Éditeur de ticket~~ et ~~thème~~ faits (Paramètres > Tickets et Apparence). Restent : tableau de bord configurable, suggestion de palette par l'agent IA.
3. ~~Sauvegardes planifiées, support externe, alertes, restauration~~ faites (voir `SAUVEGARDES.md`).
4. ~~Empaquetage Electron + service, installateur~~ fait (voir `INSTALLATION.md`) ; signature à faire avec un certificat.
5. Portail du gérant en lecture via VPN, puis licence signée.
