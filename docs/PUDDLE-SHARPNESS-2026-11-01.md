# Flaque : correction du reflet r187

Le contrôle T78 échouait avec **212 pixels de reflet net**, contre **261** pour les réglages historiques C18.
Le correctif produit **424**, soit **×1,6245**, avec le même rayon compact de **0,147 m** (C18 : 0,2248 m).
Le seuil **×1,4**, le critère de rayon **≤ 70 %**, la caméra, le volume, les huit frames de stabilisation et la
mesure de contraste local restent identiques. Le matériau et l'environnement de référence C18 sont conservés.

## Correction du rendu

Le socle utilisait la capture d'environnement située au centre de la bouteille, à 0,54 m. Pour ses reflets rasants,
une capture dédiée à **0,04 m**, hauteur de sa surface, représente mieux les directions des boîtes lumineuses.
Cette capture seule donne 346 pixels nets. Une légère retouche du profil du ménisque, de **0,014 à 0,016 m**,
porte le résultat à 424. C'est une calibration visuelle de ce matériau, pas une simulation physique de l'eau.

La largeur du ménisque, le rayon, la rugosité, l'intensité des lumières et la résolution PMREM **256** ne changent pas.
Le verre conserve son environnement distinct et sa boîte frontale. Les essais de résolution 512 et 1024,
de gradient analytique du bord et de plafonnement de pente n'ont pas été retenus.

`StageOptions.localFloorEnvironment` active la capture dédiée ; le défaut de `createStage` reste historique.
Les réglages Studio courants l'activent, ceux de C18 la désactivent. La capture est générée au chargement et
rafraîchie dans la même cible lors d'un changement de couleur du décor ; elle n'est pas recalculée à chaque frame.
Le réglage d'ambiance synchronise son intensité, car une `envMap` explicite ne reprend pas celle de la scène.
La cible est libérée avec le Stage. Une texture PMREM supplémentaire est conservée ; aucun gain de performance
ou de mémoire n'est annoncé.

## Reproduction

```powershell
$env:PW_GPU='1'
$env:PW_CHROMIUM='C:/Program Files/Google/Chrome/Application/chrome.exe'
npm run test:puddle
npm test
```

Le scénario T78 est partagé par la suite complète et le test ciblé dans `tools/tests-puddle.mjs`.
Le test ciblé ajoute les contrôles de cycle de vie de l'environnement : recapture à la bonne hauteur,
réutilisation de la cible, intensité ambiante et destruction. Il enregistre les captures C18/courante et son
rapport sous `shots/puddle-*.png` et `shots/puddle-results.json`.

Suite complète après correction : **87/87 réussis en 562 s**, sans erreur de page, dont le balayage S6 des
26 scènes. TypeScript passe également. Le corps du scénario T78 a été comparé à la sauvegarde avant intervention,
ainsi que les réglages C18 : ils sont identiques (hors extraction en fonction et booléen désactivé pour C18).
Preuve : `../puddle-sharpness-2026-11-01/scenario-integrity.json` ; rapport complet conservé dans
`../puddle-sharpness-2026-11-01/full-suite-results.json` et journal `full-suite.log`.

Contrôles complémentaires après synchronisation de l'ambiance : `test:puddle`, `test:r187`, `test:features` et
`test:preview` passent. La capture du socle est réutilisée deux fois à y = 0,04 m, reste en 256, suit les intensités
0 / 0,3 / 1 et reçoit exactement une destruction, sans erreur GPU. T78 redonne 424 contre 261.
La variante expérimentale exécute désormais quatre filtrages PMREM compute / 24 dispatches avant recapture
(une capture supplémentaire pour le socle), sans erreur de shader, de redimensionnement ni de destruction.

Les mesures sont locales à Chrome/Windows et au GPU de cette machine. Le harnais historique relit une texture
WebGPU hors écran ; les tests r187, fonctionnalités et variante expérimentale utilisent aussi un canevas natif.

Sauvegardes avant intervention, échec initial, variantes isolées et journaux : `../puddle-sharpness-2026-11-01/`.
