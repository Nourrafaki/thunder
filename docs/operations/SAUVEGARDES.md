# Sauvegardes et restauration

Thunder sauvegarde la base locale sans cloud (ARCHITECTURE_DESKTOP §5). Réglages : **Paramètres > Sauvegardes**.

## Mise en service (gérant)

1. **Créer la clé de récupération.** Elle s'affiche une seule fois : l'imprimer ou la noter, la ranger **hors du commerce**
   (coffre, domicile), puis la recopier pour confirmer. Sans elle, aucune sauvegarde ne peut être restaurée sur un autre PC.
   Sur le poste, une copie de la clé est protégée par Windows (DPAPI) pour les sauvegardes automatiques ; elle n'est
   jamais incluse dans les sauvegardes.
2. **Préparer le support externe** : disque USB ou dossier NAS (`E:\`, `\\NAS\sauvegardes`). Thunder y écrit un marqueur
   propre à cette installation. **Rotation conseillée** : préparer deux disques, en garder un branché et l'autre hors site,
   les échanger chaque semaine. Thunder reconnaît automatiquement le disque branché.
3. **Fréquence** : 15 min par défaut (15, 30 ou 60).

## Ce que fait chaque sauvegarde

| Étape | Détail |
|---|---|
| Instantané | API de sauvegarde SQLite : cohérent même pendant les ventes, jamais une copie brute de la base active |
| Archive | `.thunderbak` : base + manifeste (volumes, dernier ticket), compressée, chiffrée AES-256-GCM, clé dérivée par scrypt |
| Copie locale | `%LOCALAPPDATA%\Thunder\data\backups`, relue et déchiffrée pour vérification |
| Copie externe | dans `Thunder-xxxxxxxx` sur le support, relue et comparée octet par octet |
| Conservation | local : 8 récentes + 3 jours ; externe : 4 récentes + 7 quotidiennes + 4 hebdomadaires + 3 mensuelles |

## Alertes

Visibles dans Paramètres > Sauvegardes et dans la barre d'état (tous les utilisateurs) :
clé non créée, sauvegarde en échec ou en retard, **disque absent**, copie externe en échec ou en retard (> 24 h),
espace faible (< 500 Mo). Un support absent n'est jamais compté comme une réussite.

## Tester la restauration (à faire régulièrement)

Paramètres > Sauvegardes > Vérifier ou restaurer > choisir une sauvegarde > **Tester la restauration**, en saisissant la
clé notée sur papier : la sauvegarde est déchiffrée dans un dossier temporaire et la base contrôlée (intégrité, volumes).
La base en service n'est pas modifiée. C'est aussi le moyen de vérifier que la clé conservée est la bonne.

## Restaurer

- **Sur le même poste** (droit `backup.restore`, gérant) : choisir la sauvegarde, saisir la clé et `RESTAURER`.
  La restauration est appliquée au **prochain démarrage** ; la base remplacée est conservée à côté
  (`thunder.db.before-restore-<date>`). Les ventes faites après la sauvegarde ne seront plus dans la caisse.
- **Sur un poste de remplacement** : installer Thunder, à l'écran de configuration choisir
  « Restaurer une sauvegarde existante… », indiquer le disque, choisir la sauvegarde, saisir la clé, relancer Thunder.
  Se connecter avec les comptes habituels, puis **recréer la clé** de ce poste dans Paramètres > Sauvegardes.

## Limites

- Perte maximale ≈ l'intervalle (15 min) seulement si le support externe reste branché ; s'il n'est branché qu'une fois par
  jour, l'exposition peut atteindre une journée. Vol ou incendie du PC et de tous les disques sur place : seule une copie
  hors site permet de restaurer.
- L'archive est construite en mémoire : adapté aux bases de quelques centaines de Mo (pilote). Un traitement en flux sera
  nécessaire pour de très grosses bases.
- Restaurer exige de relancer Thunder ; le relancement automatique viendra avec l'empaquetage de l'application.
