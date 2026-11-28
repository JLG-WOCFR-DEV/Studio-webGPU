# Reflets expérimentaux : comparaison et intégration facultative

Le moteur Temps réel reste le défaut. **Studio → Graphismes → Moteur → Reflets avancés**
et **Lab → Vue → Moteur de rendu → Reflets avancés** sélectionnent maintenant la nouvelle méthode.
La navigation ne contient que Lab et Studio. `studio-advanced.html` et `lab-advanced.html` utilisent les mêmes
applications et le moteur isolé ; `studio-preview.html` conserve les anciens liens partagés.
Le changement recharge la page, conserve le cadrage, les paramètres URL et les étages d’image du Studio ; le Lab
transfère son état de panneau. La simulation repart au chargement. Les réglages Studio avancés non sérialisés dans
l’adresse ne sont pas transférés. Le mode Comparer natif/custom du Lab revient au moteur Temps réel : sa double
vue scissor n’a pas encore de double historique temporel pour le SSR avancé.
Le prototype `preview.html` reste un outil interne de diagnostic, sans entrée dans la navigation de l’application.

La page `dist/reflections-comparison.html` présente les captures avec une séparation coulissante. Les captures
sont produites par `npm run compare:reflections` et servies depuis `shots/` ; cette planche est destinée au serveur local.

## Pourquoi le prototype n'affichait pas les gouttes et le givre

`preview/main.js` forçait le givre et la buée à zéro, masquait les deux couches et appelait la simulation avec un
pas nul. Ce n'était pas une incompatibilité démontrée du nouveau SSR avec les surfaces humides.
Le test initial `tests-preview-wet.mjs` échouait sur **0 au lieu de 0,4** malgré `?givre=0.4`.

Le prototype expose maintenant le givre, les masques de visibilité, la pause de condensation et un bouton
« Avancer de 10 secondes ». Sa boucle avance la simulation à pas bornés. La page Studio expérimental conserve
les commandes et la progression temporelle du Studio : le givre reste réglable, avec la même valeur par défaut
que le stable ; `?givre=0.4` l'active pour les comparaisons.

## Comparaison visuelle

Le test charge successivement le véritable Studio r187 et le Studio expérimental, dans Chrome avec WebGPU natif.
Résolution **900 × 600**, même caméra et focale, même éclairage et graine de simulation, **20 secondes par pas
de 1/60 s**, givre **40 %**. La profondeur de champ et le bloom sont coupés des deux côtés pour lire les matières.
Les commandes superposées sont masquées seulement dans les captures, sans modifier la scène.

La planche montre cinq cas : verre humide, givre sans grosses gouttes, verre sec, flaque sur laque et socle métallique.
Les sondes, le filtre PMREM et le SSR changent ensemble : la comparaison globale ne permet donc pas d'attribuer
chaque différence au SSR seul. L'atelier `preview.html` garde ses interrupteurs pour les isoler à moteur identique.

Les gouttes restent présentes et lisibles. Le verre conserve volontairement son environnement photographique
spécifique, pour garder ses grandes boîtes lumineuses. Le changement est plus directement perceptible sur les
surfaces opaques réfléchissantes et le décor. La planche permet de juger le résultat plutôt que de conclure
qu'une différence de luminance serait nécessairement une amélioration.

## Intégration

- `preview/reflections.js` est le graphe commun à l'atelier et au Studio expérimental : SSR coverage, Hi-Z,
  débruitage, sonde locale et repli sur l'environnement. Les objets animés sont exclus de la sonde statique.
- `render/scene-reflections.ts` décrit l'extension facultative. Le point d'entrée expérimental l'enregistre
  avant de charger le Studio. La version stable ne charge pas les addons expérimentaux et garde l'ancien chemin.
- Le pipeline partagé conserve TRAA, profondeur de champ, bloom, objectif, flou de mouvement et export EXR.
  Le lobe de base utilise le SSR avancé ; le chemin séparé du vernis est conservé quand `coatSSR` est actif,
  avec un masque excluant la contribution métallique déjà traitée par le nouveau SSR.
- La sonde est recalculée après changement du décor, de la plaque, de l'ambiance ou de la lumière. Les
  invalidations d'une même frame sont regroupées. Les gouttes, le givre et la manipulation n'imposent pas une
  recapture de l'objet, puisqu'il est exclu du décor capturé.
- La sortie de l'objet animé marque ses guides comme réactifs : des normales de gouttes peuvent changer même
  sans déplacement du maillage. Cela limite l'emploi d'un historique devenu inadapté.
- Les contrôles propres au mode se trouvent dans Graphismes : SSR, débruitage, sonde, parallaxe et recapture.
  Ils restent synchronisés avec les préréglages de qualité. La synchronisation attend la fin de `change` pour
  ne pas annuler le clic sur une case à cocher.

## Limites

Ces trois PR restent une combinaison expérimentale épinglée, pas une promesse sur le contenu de r188 finale.
Le mode requiert WebGPU et **24 textures par shader** ; un matériel insuffisant affiche un retour au Studio stable
avec les mêmes paramètres d'adresse. Les artefacts CDN restent en r187 stable.

Le SSR ne voit pas les surfaces hors écran. La sonde est une approximation statique du décor, pas le reflet
dynamique des gouttes ou de la bouteille. Le traitement séparé du vernis reste l'approximation existante du Studio.
Les décors animés ne sont pas recapturés à chaque frame. Les interrupteurs de contribution ne promettent pas de
supprimer toutes les passes de guidage du graphe ; désactiver SSR ne revient pas au coût du moteur stable.
Les mesures de FPS et le choix du moteur par défaut sont documentés dans [RENDER-MODES-2026-11-01.md](RENDER-MODES-2026-11-01.md). Aucune validation mobile/Safari n’est annoncée.

L'EXR expérimental contient la couleur HDR de la scène avec l'éclairage expérimental intégré aux matériaux,
avant les effets photographiques et le reflet de vernis ajouté en post-traitement. C'est différent d'une image
finale du canevas ; l'export stable conserve son comportement.

## Reproduction et preuves

```powershell
$env:PW_GPU='1'
$env:PW_CHROMIUM='C:/Program Files/Google/Chrome/Application/chrome.exe'
npm run test:preview:wet
npm run test:studio-preview
npm run compare:reflections
```

`shots/reflections-comparison.json` consigne la caméra, la simulation et l'effet réel du masquage sur les pixels.
`shots/studio-preview-results.json` couvre les interrupteurs, préréglages, invalidations, redimensionnement,
destruction de la cible de sonde et refus propre d'un adaptateur insuffisant.
Les sauvegardes avant intervention et journaux sont dans `../preview-comparison-2026-11-01/`.

Validation du stable après branchement de l'extension facultative : **87/87**, aucune erreur de page.
T78 reste à **424 contre 261** pixels nets, seuils inchangés. Le contrôle r187 sur canevas natif passe également.

Le Studio expérimental passe les commandes SSR/sonde/parallaxe/débruitage, les trois préréglages et le
redimensionnement. Trois changements simultanés du décor/lumière/ambiance entraînent une seule recapture
(compteur 2 → 3, puis reste à 3). La cible de sonde reçoit une destruction et sa texture est relâchée.
Le guide GPU marque **13 753 pixels** de l'objet comme réactifs ; les deux consommateurs (SSR et débruiteur)
sont branchés. Canette, bière blonde et parfum for-her EDP démarrent aussi sans erreur, avec des pixels HDR finis.

Les tests de fonctionnalités passent dans les deux pages : EXR PIZ/RLE relus sans perte, poussières d'objectif,
flou de mouvement et historique TRAA. Ces validations locales ne constituent pas une matrice exhaustive de tous
les objets, interactions, appareils et décors du mode expérimental.

Dernier comparatif : **64 gouttes et 10 coulures dans les deux versions**. Masquer les gouttes modifie les pixels
HDR de 0,004669 en moyenne dans le stable et 0,004676 dans l'expérimental ; masquer ensuite le givre/la buée les
modifie de 0,013479 et 0,013396. Ces écarts prouvent la contribution des couches, sans constituer une note de qualité.
Le prototype passe également le démarrage de la simulation en temps réel, sa pause et son avance manuelle.

Le menu expérimental décrit dans les vérifications historiques ci-dessus est désormais remplacé par le sélecteur commun de moteur. Les interrupteurs internes sonde/parallaxe/débruitage sont testés par API sans exposer de panneau supplémentaire.
