# C14 — Bulles de CO₂

Branche : `codex/C14-bulles`. Prérequis : C10 (milieu composite : `fillHeight`). Périmètre :
`src/studio/bubbles.ts` (nouveau), `src/lab/main.ts`, `tools/tests.mjs`, `README.md`.
Parallélisable avec C12, C13, C16.

## Pourquoi
Bulles qui montent dans le liquide, bulles collées à la paroi intérieure (très visibles dans le goulot sur la
référence, image 3), et qui alimentent la mousse à la ligne de remplissage.

## À faire
1. `Bubbles(bottleProfile, fillHeight, opts)` : `InstancedMesh` (≤ 400 instances) de petites sphères
   (rayon 0,4 à 1,5 mm × échelle), sur `BACKDROP_ONLY_LAYER` (couche 30) : elles n'existent que vues à
   travers le verre, donc réfractées et absorbées par le liquide (les captures du BackdropManager activent
   cette couche).
2. Dynamique (CPU, simple) : naissance au fond et sur des sites fixes de la paroi intérieure ; montée à vitesse
   ∝ √rayon avec oscillation latérale ; croissance légère ; disparition à `fillHeight` (impulsion de mousse :
   expose `onPop(y)` pour C10/C17 si utile). Toujours à l'intérieur du rayon intérieur du profil à la hauteur
   courante (utiliser le profil de C9, moins l'épaisseur de paroi).
3. Bulles collées : 150 instances fixes réparties sur la paroi intérieure, plus denses dans le goulot (air) et
   juste sous la ligne de remplissage ; elles se détachent de temps en temps (CO₂ élevé).
4. Matériau : air dans un liquide = bord brillant et cœur sombre. `MeshBasicNodeMaterial` avec
   couleur = environnement réfléchi × fresnel `pow(1 − |n·v|, 3)` + petit point spéculaire, gain artistique
   (le Beer-Lambert du liquide s'applique au chemin entier, il les assombrit trop sinon : gain réglable).
5. Curseur « CO₂ » (0–100 %) : taux de naissance, part de bulles collées qui se détachent.
6. Test T55 : avec CO₂ = 0, aucune instance active ; avec CO₂ = 1, après 5 s simulées, toutes les bulles sont
   à l'intérieur du profil et sous `fillHeight` ; la vitesse moyenne de montée croît avec le rayon.
7. Banc : configuration « bouteille + bulles ».

## Critères d'acceptation
Capture en gros plan du goulot (`shots/bouteille-bulles.png`) à comparer à l'image 3 de la planche.
