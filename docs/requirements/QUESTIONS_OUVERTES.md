# Questions ouvertes avant de figer le pilote (cahier des charges §14)

Hypothèses prises pour démarrer, à confirmer avec le client pilote.

| # | Question | Hypothèse actuelle dans le code | Impact si différent |
|---|---|---|---|
| 1 | Pays de vente et exigences fiscales | Maroc (MA), MAD, prix TTC, taxes 0/7/10/20 % configurables par article | Mentions de ticket, numérotation, archivage |
| 2 | Métier et client pilote | Commerce de détail, un établissement, une caisse | Si salon/restaurant : inverser les lots métier |
| 3 | Nombre de postes et fonctionnement conjoint sans Internet | Un poste ; schéma prêt pour plusieurs terminaux via une seule API locale | Lot « plusieurs caisses » distinct |
| 4 | Imprimante, scanner, tiroir, balance, TPE | Scanner USB clavier ; imprimante thermique 80 mm (pilotes XPrinter présents sur le poste) ; TPE autonome | Adaptateur ESC/POS raster pour l'arabe et le logo |
| 5 | Budget, équipe, délai | — | — |
| 6 | Langues, OS, connexion | FR + AR (RTL), Windows 11, hors ligne d'abord | — |
| 7 | Modèle commercial (packs, licence, grâce hors ligne) | Licence signée hors ligne prévue, non implémentée | Lot « licence » |
| 8 | Export Aronium | `products.xml` importé (1 391 articles) ; bases `.db` disponibles pour reprise ventes/clients | Migration des historiques |

Autres points à trancher :

- « Lecture du fond selon le personnel » = sessions de caisse par employé (hypothèse retenue) ou droits/performances ?
- Politique de stock négatif : la vente est autorisée avec avertissement (écart signalé) ; à confirmer.
- Vente à crédit (paiement incomplet) : refusée dans le pilote.
- Clôture à l'aveugle : disponible par session (case à cocher), pas encore imposée par configuration.
