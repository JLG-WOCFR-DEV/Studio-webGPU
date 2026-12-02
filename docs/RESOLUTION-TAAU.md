# Suréchantillonnage temporel et résolution dynamique — 10 novembre 2026

Studio → Graphismes → Qualité → **Résolution de rendu** : `Auto`, `50 %`, `67 %`, `75 %`, `100 %`.

Avant, une résolution réduite rétrécissait le canevas entier, que le navigateur agrandissait ensuite. Maintenant, avec
l'anticrénelage temporel actif (tous les préréglages) :

- le canevas garde sa taille ;
- la scène, les captures du verre et les étages placés avant l'anticrénelage (reflets d'écran, lumière indirecte,
  ombres de contact, rayons, bokeh de l'objectif) sont rendus à l'échelle choisie ;
- `TAAUNode` de three reconstruit l'image à la taille du canevas à partir de son historique, à la place de la TRAA ;
- le flou de mouvement, la profondeur de champ, le bloom et l'optique restent en pleine taille.

`100 %` ne change rien : même graphe qu'avant (TRAA). Sans anticrénelage temporel, l'ancien comportement s'applique
(canevas réduit) et `Auto` vaut `100 %`. Le volet indique la taille de la scène, celle de l'image et la méthode en cours.

## Mode Auto

`src/render/dynamicResolution.ts` choisit l'échelle parmi 50, 59, 67, 77, 87 et 100 % pour tenir 60 images par seconde.
Changer de cran ne recompile rien et ne vide pas l'historique : les cibles sont redimensionnées à l'image suivante.

Il se règle sur le **temps de travail du GPU** de l'image (somme de ses passes, requêtes d'horodatage WebGPU, relevé une
image sur trois) :

- au-delà de 92 % du budget de 16,7 ms, un cran de moins (deux au-delà d'une fois et demie le budget) ;
- si le coût prédit au cran supérieur reste sous 72 % du budget deux demi-secondes de suite, un cran de plus.

Une image lente alors que le GPU est peu chargé est limitée par le processeur : l'échelle ne bouge pas, rendre moins de
pixels n'y changerait rien. Sans requêtes d'horodatage (`?nots`, GPU qui ne les offre pas), il se replie sur l'intervalle
entre images : descente quand la cadence est perdue, retour en arrière si la descente n'a rien amélioré, montées d'essai
espacées.

## Mesures

RTX 4080, Chrome installé, bouteille de soda givrée à 40 %, préréglage « Élevé », image fixe (`tools/bench-upscale.mjs`).
Mesures refaites après la correction des tampons du même jour ([PERF-TAMPONS-2026-11-10.md](PERF-TAMPONS-2026-11-10.md)) :
avant elle, le processeur plafonnait l'image à environ 32 ms quelle que soit la résolution, et l'échelle de rendu ne
pouvait rien gagner. Unreal Editor occupait le GPU par intermittence, d'où deux colonnes.

Image terminée, processeur et GPU ensemble, en 3840 × 2160 (entre parenthèses, la somme des passes GPU) :

| | GPU presque libre | GPU chargé par Unreal |
| --- | --- | --- |
| 100 % | 10,3 ms, 97 i/s (8,7 ms) | 20,0 ms, 50 i/s (17,1 ms) |
| 67 % TAAU | 7,5 ms, 133 i/s (5,3 ms) | 13,3 ms, 75 i/s (9,4 ms) |
| 67 % ancien (canevas réduit) | 7,5 ms (4,6 ms) | 11,2 ms (6,6 ms) |
| 50 % TAAU | 7,3 ms, 137 i/s (4,0 ms) | 9,1 ms, 110 i/s (5,1 ms) |

En 2560 × 1440, l'image prend 6 à 12 ms à 100 % et 4 à 8 ms à 67 % selon la charge : la marge est déjà large, l'échelle
y compte moins.
Ce sont des durées de rendu en rafale, sans attente de l'écran ; dans la page, le rafraîchissement du moniteur plafonne.

La TAAU coûte jusqu'à 2 ms de plus que l'ancienne réduction, parce que les effets d'après restent en pleine taille. En
échange, l'image (`tools/tests-upscale.mjs`, 1280 × 720, comparée à la pleine résolution) :

| À 67 % | TAAU | Ancien (canevas réduit) |
| --- | --- | --- |
| Au repos, bouteille sans givre : PSNR | 43,4 dB | 35,4 dB |
| Au repos : détail (gradient moyen, 5,37 en pleine résolution) | 5,07 | 4,54 |
| En orbite rapide (1,5° par image), givre 40 % : PSNR | 35,0 dB | 33,9 dB |

Au repos, la TAAU retrouve presque la pleine résolution. En mouvement rapide elle reste plus douce que le plein format
(texte de l'étiquette moins net), à peu près comme l'ancienne réduction : c'est sa limite.

Le poids de l'image courante est fixé à 0,05 (`TAAU_FRAME_WEIGHT`), celui de la TRAA. Le défaut de TAAUNode (0,025)
donnait 34,0 dB en orbite et 37,8 dB au repos sur la scène givrée, contre 35,0 et 38,4 dB ; au-delà de 0,05, le grain
des effets tirés au sort revient (stabilité d'une image à la suivante : 58 dB à 0,05 comme en TRAA, 54 dB à 0,1).


## Code

- `src/render/pipeline.ts` : `setUpscaling`, `setRenderScale`, `renderScale`. L'entrée de la TAAU doit avoir la taille
  de la scène : les étages d'avant sont composés dans une cible à la même échelle (`rtt` avec `resolutionScale`). Le
  décalage sous-pixel du verre se compte en pixels de cette entrée. L'échelle s'applique au rendu suivant et non à la
  reconstruction du graphe : `prepare()` fait encore tourner l'ancien graphe, et une TRAA dont la passe de scène vient
  de changer de taille provoquait une erreur de validation WebGPU.
- `src/glass/BackdropManager.ts` : `setRenderScale`. Les captures suivent la scène ; la taille de référence des flous
  reste celle du canevas, l'aspect du verre ne dépend pas de l'échelle.
- `src/studio/main.ts` : réglage (`res` dans l'adresse, 0 = Auto), boucle de régulation, `__studio.setResolution`.

Non couvert : le miroir du socle garde sa propre résolution ; le Lab n'a pas le réglage ; la variante « Reflets avancés »
compile le même pipeline mais n'a pas été mesurée avec la TAAU.

## Vérification

`npm run test:upscale` (GPU matériel) : sept tests.

- U1 : à 100 %, rien ne change (TRAA, scène à la taille du canevas).
- U2 : à 67 %, canevas plein, scène et captures à 67 %, décalage du verre égal au décalage de la projection.
- U3 : la TAAU est plus nette et plus proche de la pleine résolution que le canevas réduit, même luminance moyenne.
- U4 : échelle changée à chaud sans recompilation ni erreur GPU ; TAAU directe quand aucun étage ne la précède.
- U5 : sans TRAA, retour au canevas réduit.
- U6 : régulateur sur mesures synthétiques (tient le budget sans battre, remonte, ignore un processeur limitant,
  espace ses essais).
- U7 : mode Auto dans la boucle réelle de la page.

Non-régression après ces changements, GPU matériel, journaux dans `../upscale-2026-11-10/` : suite générale **88/88**
(970 s), `tests-r188`, `tests-features`, `tests-render-modes`, `tests-fruits`, `tests-lab-advanced` et
`tests-manipulation` réussies. Contrôle dans le navigateur intégré : le réglage passe à 67 % puis à Auto sans erreur de
console, l'adresse suit (`res=0.67`, `res=0`), le volet affiche la taille de la scène et la méthode.
Non relancées : fluides, gestes, lightmaps, GI, Three GPU, démarrage (elles n'utilisent pas ce réglage).

## TAAU « Mouvement net » caméra immobile — 2 décembre 2026

Le mode « Mouvement net » (Graphismes → Qualité → TAAU à résolution réduite, `?taau=mouvement`, nœud de
three-advanced-techniques) est plus net en orbite que « Standard », mais il variait davantage d'une image à l'autre
caméra fixe. Il change maintenant de réglages selon que la caméra bouge ou non (`src/render/pipeline.ts`, `TAAU_MOTION`
et `TAAU_REST`). Ce sont des uniformes du nœud : basculer ne recompile rien.

- **Repos :** caméra immobile depuis 3 images (pose et projection, hors décalage sous-pixel), et la page ne signale
  aucun mouvement d'objet (`stillScene` : plateau tournant à l'arrêt, rien en main).
- **Mouvement :** les réglages d'avant, inchangés, dès que la caméra bouge.

Ce qui change au repos, par ordre d'effet :

1. **Tolérance de profondeur à 10 % au lieu de 2 %.** Sur les silhouettes, la profondeur dilatée change d'un décalage à
   l'autre. Ces pixels passaient pour découverts à chaque image, perdaient leur verrou et repartaient de l'image
   courante : c'étaient les lignes qui clignotaient sur le dragon en verre.
2. **Poids de l'image courante 0,01 (au lieu de 0,05), accumulation jusqu'à 48 images, boîte de couleur RGB seule.** La
   boîte YCoCg en plus rognait l'historique un peu autrement à chaque décalage.
3. **Verrou des détails fins sans test de forme**, jamais levé par un changement de luminance (reflets fins du verre).
4. **Noyau de reconstruction un peu plus large** : σ de 0,6 pixel de sortie au lieu de 0,47. L'image courante varie
   moins d'un décalage à l'autre, et le détail revient par l'accumulation.

**Banc** (`tools/bench-taau-stability.mjs`) : 1280 × 720, RTX 4080, Chrome, boucle réelle de la page (`BENCH_LIVE=1`),
caméra libre immobile, 16 images consécutives relues dans la tâche de rendu.
- **Stabilité :** PSNR entre deux images consécutives.
- **Justesse :** PSNR de leur moyenne contre la pleine résolution (100 %, TRAA).
- **Scintillement :** écart type par pixel ; pires pixels = 99,9e centile, en niveaux sur 255.

| À 67 % | Stabilité, avant → après (Standard) | Pires pixels, avant → après (Standard) | Justesse, après (Standard) |
| --- | ---: | ---: | ---: |
| Dragon | 50,1 → 60,7 dB (57,9) | 8,0 → 2,3 (3,4) | 36,9 dB (36,0) |
| Bouteille | 58,6 → 62,2 dB (62,1) | 3,3 → 1,3 (1,8) | 45,1 dB (43,6) |
| Boule | 60,8 → 68,2 dB (65,5) | 1,9 → 0,9 (1,3) | 47,3 dB (45,1) |
| Prisme | 59,8 → 63,3 dB (63,4) | 1,8 → 0,9 (1,2) | 48,6 dB (46,6) |
| Lampe à pétrole | — → 57,3 dB (56,4) | — → 8,1 (8,9) | 41,3 dB (40,4) |

Au repos, « Mouvement net » est désormais au moins aussi stable que « Standard » sur ces cinq scènes, et plus proche de
la pleine résolution. Le scintillement moyen est divisé par 2 à 3 par rapport à « Standard ».

**Fumée de la lampe :** elle n'écrit pas de vecteur de mouvement. Avec l'historique plus long, elle ne traîne pas au
repos (planches comparées à « Standard » et au 100 %).

En mode `noloop` (tests, captures), les deux modes étaient déjà stables à moins d'un niveau sur 255. L'écart vient
de la boucle réelle : effets animés, temps qui avance.

**Vérifications :**
- `tsc` : 0 erreur.
- `tests-upscale` 7/7, `tests-interface`, `tests-veille` et `tests-features` : toutes réussies.
- Bascule contrôlée dans la page :
  - orbite (chorégraphie) : réglages de mouvement ;
  - caméra libre immobile : repos ;
  - glisser : mouvement pendant le geste, repos ensuite ;
  - plateau tournant : mouvement.
