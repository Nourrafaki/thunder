# Installer Thunder sur un poste de caisse

## Construire l'installateur (poste de développement)

```bash
npm install
npm run dist:win            # build/release/Thunder-Setup-<version>.exe
npm run dist:win -- --dir   # build/release/win-unpacked/Thunder.exe, sans installateur (tests)
```

Le script `scripts/build-desktop.mjs` :

1. construit l'interface (Vite) ;
2. regroupe le service local en un seul fichier (esbuild) ;
3. prépare un dossier d'application minimal dont la seule dépendance est `better-sqlite3`, avec le **binaire
   précompilé pour Electron** (aucun Visual Studio requis) ;
4. prépare les outils Windows d'electron-builder sans le mode développeur (archive extraite sans sa partie macOS) ;
5. produit un installateur NSIS (x64, français).

Prérequis : Windows 10/11 x64, Node.js ≥ 22.12, accès Internet au premier build (outils NSIS téléchargés une fois).

## Installer (poste du commerce)

Double-cliquer `Thunder-Setup-<version>.exe` :

- installation **pour l'utilisateur courant**, sans droits administrateur (dossier modifiable) ;
- raccourci **Bureau « Thunder »** et entrée dans le menu Démarrer ;
- au premier lancement : assistant de configuration, ou **« Restaurer une sauvegarde existante… »** pour un poste de remplacement.

Installation silencieuse (déploiement) : `Thunder-Setup-<version>.exe /S` (dossier : `/D=C:\Chemin` en dernier argument).

## Où sont les choses

| Élément | Emplacement |
|---|---|
| Programme | `%LOCALAPPDATA%\Programs\Thunder` (par défaut) |
| Base de données, clé de sauvegarde protégée, sauvegardes locales | `%LOCALAPPDATA%\Thunder\data` |
| Journaux (rotation à 5 Mo) | `%LOCALAPPDATA%\Thunder\logs\thunder.log` |
| Cache de l'interface | `%APPDATA%\Thunder` |

**La désinstallation ne supprime jamais les données de caisse** (`%LOCALAPPDATA%\Thunder\data`) : une réinstallation
retrouve la base. Pour effacer réellement les données, supprimer ce dossier à la main après une sauvegarde.

## Fonctionnement de l'application installée

- Une seule instance : relancer le raccourci ramène la fenêtre existante au premier plan.
- Le service local (ventes, droits, base SQLite, sauvegardes) tourne dans un processus séparé ; il écoute
  uniquement sur `127.0.0.1`, sur le premier port libre à partir de 7474.
- L'interface est servie par le protocole interne `app://thunder` ; aucune page distante n'est chargée.
- Si le service s'arrête, il est relancé automatiquement (3 tentatives) ; les ventes déjà validées sont sur disque.
- « Redémarrer Thunder » (après une restauration) relance l'application et le service.

## Signature de code — à faire avant commercialisation

L'installateur produit ici **n'est pas signé** : Windows SmartScreen affichera « Éditeur inconnu ». Pour signer,
obtenir un certificat de signature de code (OV ou EV) au nom de l'éditeur, puis définir avant le build :

```bash
set CSC_LINK=C:\chemin\certificat.pfx
set CSC_KEY_PASSWORD=...
npm run dist:win
```

electron-builder signe alors l'exécutable, le désinstalleur et l'installateur. Les mises à jour automatiques signées
(cahier des charges §10) nécessiteront ce certificat et un emplacement de publication ; elles ne sont pas activées.

## Vérifications faites sur le poste de développement

- Application décompressée lancée avec un dossier de données isolé : configuration, vente, sauvegarde chiffrée
  (clé protégée par Windows), redémarrage depuis l'application, relance automatique après arrêt forcé du service.
- Installateur : installation silencieuse, raccourci Bureau et menu Démarrer créés, entrée « Thunder 0.1.0 » dans
  les programmes installés, désinstallation silencieuse propre.
