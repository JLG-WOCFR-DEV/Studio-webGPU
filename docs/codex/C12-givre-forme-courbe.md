# C12 — Surface mouillée sur forme courbe : givre, coulures, optique des gouttes

Branche : `codex/C12-givre`. Prérequis : C9 (bouteille avec UV à longueur d'arc). Périmètre :
`src/surface/WetGlass.ts`, `src/glass/surface.ts`, `src/lab/main.ts`, `tools/tests.mjs`, `README.md`.
Lis d'abord `README.md` (section « Surface mouillée ») et `src/surface/WetGlass.ts` en entier.

## Pourquoi
La simulation actuelle suppose une face plane (gravité unique par objet). Sur la bouteille, la gravité
projetée change avec la pente (les coulures ralentissent sur l'épaule, s'arrêtent sur le haut du fond),
l'UV est périodique en u (couture), et le givre de la référence est fait de microgouttes très denses en
relief, plus des gouttes plus grosses et des coulures sombres qui laissent voir le liquide.

## À faire
A. **Gravité par texel** : remplacer `analyzeSurface` (une face) par une **carte d'écoulement** 64×64
   (RG = direction unitaire de la gravité projetée en espace mètres-UV, B = intensité = norme de la
   projection, 0 sur une face horizontale). Construction CPU : pour chaque triangle, jacobien UV → monde
   (le code de `analyzeSurface` le fait déjà pour un triangle), rasterisation du triangle dans la grille UV
   64×64 ; moyenne pondérée par l'aire. Les gouttes lisent la carte (bilinéaire) à leur position ;
   `metersPerUV` devient aussi local (carte ou moyenne par ligne v).
B. **Périodicité en u** (option `wrapU`, vraie pour la bouteille) : positions des gouttes modulo 1 en u ;
   dans les passes, différence en u ramenée dans [−0,5, 0,5] avant conversion en mètres ; cellules de
   Voronoï en nombre entier sur la circonférence (`nU = round(circonférence / cellule)`).
C. **Givre dense** : nouveau paramètre `frost ∈ [0, 1]` (curseur « Givre ») qui pilote ensemble : buée cible,
   couverture initiale de microgouttes (bouteille sortie du froid : `w` part de `0,9·frost`), taille de cellule
   plus fine (1,5 mm × échelle), nucléation de gouttes ∝ frost. Les microgouttes doivent être lisibles en
   relief en gros plan (référence, images 2 à 6).
D. **Optique des gouttes** (dans `src/glass/surface.ts`) :
   - effet loupe proportionnel à l'épaisseur locale d'eau (hauteur en m × gain), pas seulement à la pente ;
   - bord sombre : atténuation de la transmission quand la pente dépasse ~45° (la lumière ressort ailleurs) ;
   - point brillant : petit terme spéculaire supplémentaire décalé vers le bas de la goutte (concentration).
   Respecte le piège 1 (`_COMMUN.md`) : `.toVar()` sur tout ce qui est partagé.
E. **Traînées perlées** : le long du trajet d'une goutte, déposer de petites gouttelettes à intervalles
   irréguliers dans le canal b (impacts CPU), au lieu d'une traînée parfaitement claire.
F. **Coulures qui atteignent le bas** : événement `onDripEnd(u)` quand une goutte sort par v < 0,02
   (servira à la flaque, C15) ; compteur exposé.

## Tests
- T49 : carte d'écoulement de la bouteille — intensité ≈ 1 sur le corps cylindrique (± 0,05), < 0,4 sur la
  partie la plus plate de l'épaule, direction ≈ (0, −1).
- T50 : couture — une goutte placée en u = 0,995 qui glisse reste continue (pas de saut en hauteur d'eau entre
  u = 0,999 et u = 0,001 : écart < 5 %).
- T51 : une goutte lâchée sur le corps descend plus vite qu'une goutte identique lâchée sur l'épaule.
- T38–T40 existants PASS (la plaque reste un cas particulier).

## Critères d'acceptation
Capture `shots/bouteille-givre.png` (givre 0,6, gouttes actives, 20 s simulées) à comparer aux images 1–2 et
5–6 de la planche : givre mat granuleux, coulures sinueuses sombres qui laissent voir le liquide, gouttes
rondes avec bord sombre et reflet vif.
