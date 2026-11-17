# Mise en service d'une imprimante de tickets

Thunder envoie des commandes ESC/POS directement à l'imprimante thermique (compatibles Epson : XPrinter, Rongta, Sewoo…).
Les réglages sont propres à chaque poste : **Paramètres > Imprimante de tickets** (droit `settings.manage`).

## Connexions possibles

| Connexion | Quand l'utiliser | Ce qu'il faut |
|---|---|---|
| Imprimante Windows | Imprimante USB avec son pilote installé | Pilote du fabricant (ex. `XPrinter Driver Setup V7.77.exe` dans `Bureau\speedsoft`) ; Thunder envoie les octets en mode RAW via la file Windows |
| Imprimante réseau | Imprimante Ethernet/Wi-Fi | Adresse IP fixe, port 9100 ouvert sur le réseau local |
| Fichier | Diagnostic sans matériel | Un chemin de fichier ; les octets ESC/POS y sont écrits |
| Aucune | Pas d'imprimante thermique | Boîte de dialogue d'impression du système |

## Procédure de recette sur matériel réel (cahier des charges §5.5 et §13)

1. Installer le pilote, brancher l'imprimante, vérifier qu'elle apparaît dans Windows (Paramètres > Imprimantes).
2. Dans Thunder : connexion « Imprimante Windows », choisir l'imprimante (les imprimantes virtuelles PDF/XPS sont signalées), papier 58 ou 80 mm.
3. **Français, mode texte** : « Imprimer un ticket de test ». Vérifier les accents (é è à ç É), le symbole €, la largeur (la ligne de chiffres doit tenir sur une ligne) et la coupe.
   - Accents remplacés par des symboles : essayer « Page de code » PC850, ou saisir la valeur `ESC t` indiquée dans le manuel du modèle (souvent 16 pour WPC1252, 19 pour PC858).
4. **Arabe** : langue du ticket « العربية » (le mode image est imposé). Imprimer le test et vérifier sur papier : lettres liées, lecture de droite à gauche, montants alignés, netteté.
5. **Tiroir-caisse** : brancher le tiroir sur la prise RJ11 de l'imprimante, « Tester le tiroir ».
6. **Vente réelle de test** : un article payé en espèces → ticket imprimé automatiquement et tiroir ouvert ; un paiement carte → ticket sans ouverture du tiroir.
7. **Panne** : débrancher l'imprimante, faire une vente → message « Imprimante indisponible. La vente est enregistrée. Réessayer l'impression. », statut d'impression en échec dans Tickets ; rebrancher, « Réessayer l'impression » → aucune nouvelle vente créée.
8. **Duplicata** : depuis Tickets, « Réimprimer (duplicata) » → mention DUPLICATA, pas d'ouverture du tiroir.

## Comportements garantis par le logiciel

- La vente est enregistrée avant toute impression ; une panne d'imprimante ne recrée ni n'annule jamais une vente.
- Chaque ticket est figé au moment de la vente (largeur, langue, contenu) : une réimpression reproduit l'original avec la mention duplicata.
- Les envois sont sérialisés : deux tickets ne s'entremêlent pas.
- Le tiroir ne s'ouvre automatiquement qu'au premier envoi d'un ticket comportant des espèces ; l'ouverture manuelle exige un motif et est journalisée.
- Le nom d'imprimante est transmis sans interpréteur de commandes (aucune injection possible).

## Limites connues

- Le mode image envoie environ 20 Ko par ticket : quasi instantané en USB/réseau, plus lent sur une imprimante série.
- Le premier envoi Windows d'une session compile un petit utilitaire (1 à 3 s) ; les suivants sont plus rapides. Un service natif pourra remplacer ce mécanisme lors de l'empaquetage.
- Logo : réglé dans Paramètres > Tickets (PNG/JPEG converti en noir et blanc, seuil réglable, 60 % de la largeur au plus). Vérifier sur papier la netteté et le temps d'impression.
- Aucune imprimante thermique n'était branchée sur le poste de développement : les tests automatiques couvrent les octets produits, l'envoi réseau réel et l'appel Windows réel ; la validation sur papier reste à faire (étapes 3 à 8).
