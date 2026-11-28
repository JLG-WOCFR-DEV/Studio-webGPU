# Three.js r188dev — 10 novembre 2026

Les pages locales et CDN chargent un build de la branche `dev` de three.js, au commit
[`4f8dd20f8`](https://github.com/mrdoob/three.js/commit/4f8dd20f891df6660f8b0319529b953a5a5f1f48) du 10 novembre 2026
(91 commits après r187, `REVISION = '188dev'`). r188 finale est prévue le 25 novembre ; rien n'est publié sur npm avant.

Suite de [Three.js r187 et veille r188](THREE-R187-R188.md) et de [Nouveautés r187 / r188](THREE-FEATURES-2026-11-01.md).
Bilan de l'app et pistes d'amélioration du même jour : `../bilan-2026-11-10/BILAN.md` (hors dépôt).

## Installation et bascule

| Commande | Effet |
| --- | --- |
| `npm run three:dev` | Clone partiel au commit épinglé, build rollup de three, sortie dans `vendor/three-r188` (hors dépôt, 18 Mo). |
| `npm run build` | Importmaps vers `/vendor/three-r188` (local) et vers jsDelivr au même commit GitHub (pages CDN). |
| `npm run build:stable` | Importmaps vers `node_modules/three` 0.187.0 et le CDN npm. `THREE_STABLE=1` fait de même pour les tests. |
| `npm run test:r188` | Révision servie, importmaps, canevas WebGPU, décalage TRAA, Mutracer. |

Le commit est dans `tools/three-version.mjs`. Sans `vendor/three-r188`, le build retombe sur r187 ; avec un dossier
d'un autre commit, il refuse de construire. `node_modules/three` et `@types/three` restent en 0.187.0 : ils servent aux
types, à la variante « Reflets avancés » (trois PR épinglées sur une base r187) et au repli.

Le dossier `build/` du dépôt three n'est régénéré qu'à certains commits (le dernier : 6 novembre). Le build local est
donc refait depuis les sources du commit. **Les pages CDN, elles, reçoivent le `build/` du 6 novembre** avec les addons
du 10 : il leur manque les correctifs du cœur fusionnés entre les deux (#35392, #35402, #35434, #35435, #35439, #35444).

## Mise à jour du 24 novembre 2026

Commit épinglé : [`084ec0644`](https://github.com/mrdoob/three.js/commit/084ec06444244980752a420f0e1af5cd8f112aa1) (169 commits de
plus). Jalon r188 encore ouvert. Adaptations :

- `trackTimestamp` et `resolveTimestampsAsync` retirés (#35412, #35519) : `src/render/gpuFrameTime.ts` (GPUTimer, ancienne voie en
  r187) ; Three GPU reçoit le même correctif (`tools/patch-three-gpu-foil.mjs`), sans quoi son budget par image ne s'adapte plus.
- `iblIrradiance` retiré (#35570) : `GIEnvironmentNode` (`src/gi/DDGIVolume.ts`) remplace la part d'environnement de `irradiance`.
- `three.webgpu.nodes.js` devient `three.nodes.js` ; `iridescenceThicknessRange` devient Minimum / Maximum.
- Mutracer 0.4.0 : conversion three dans `@meimu/mutracer/three` (`src/studio/loadMutracer.ts`), correctif de diffraction reporté,
  50 événements par chemin. Les vieilles pages isolées de `dist/` liées à `node_modules/@meimu/mutracer` sont à reconstruire.
- `three-mesh-bvh` reste en 0.9.18 : `three-gpu-pathtracer` 0.0.28 utilise des API retirées en 0.10.

## Adaptations

- `VXGIIrradiance.js` est supprimé de r188 (#35302). La copie r187 est dans `vendor/r187/` ; `src/studio/lightmap.ts`
  et `src/lightmap/BakedGI.js` l'importent de là. Elle s'appuie sur `VXGIConeTracer.js`, toujours présent.
- `src/render/pipeline.ts` importe `TRAANode` et `MotionBlur` depuis les addons du moteur : les correctifs #35299 et
  #35290 y sont. `vendor/r188` ne sert plus qu'à `prepare:preview` et à la notice de licence.
- La TRAA de r188 (#35313) décale la matrice de projection au lieu d'appeler `setViewOffset`. Le décalage est identique
  (translation NDC de −2(j−½)/taille), la compensation du verre (`glassJitterUV`) ne change pas. `tests-r188.mjs` relit
  le décalage sur la matrice ; `tests-r187.mjs`, qui lit `camera.view`, ne vaut que pour un build `--stable`.
- `storage()` ignore son troisième argument (#35310). Retiré dans `DDGIVolume.ts` ; gardé dans `CausticsManager.ts`,
  où les types 0.187 l'exigent encore.

À la sortie de r188 sur npm : passer `three` et `@types/three` en 0.188.0, supprimer `vendor/three-r188`, le chemin
« dev » de `tools/three-version.mjs` et `vendor/r188`, puis vérifier que #34611 (RectAreaLight vers les addons) n'a pas
été fusionnée entre-temps : le Studio initialise les tables de ces lumières.

## Validation

Chrome installé, GPU matériel (RTX 4080, DXC), `PW_GPU=1`, une suite à la fois. Journaux : `upgrade-r188-2026-11-10/`.

| Suite | Résultat sur r188dev |
| --- | --- |
| `npm run typecheck`, `npm run build` | réussis |
| `tests-r188` (fumée : Lab, Studio, typographie, Mutracer, décalage TRAA) | réussie |
| `tests` (suite générale) | **88/88**, 1 256 s |
| `tests-features` (EXR, poussières, flou de mouvement et TRAA du moteur) | réussie |
| `tests-studio-lightmap`, `tests-lightmap` (sampler VXGI conservé) | réussies |
| `tests-fluids`, `tests-fluid-effects`, `tests-manipulation`, `tests-gestes` | réussies |
| `tests-render-modes`, `tests-startup`, `tests-lab-advanced` | réussies |
| `tests-fruits` (diffusion sous la surface) | réussie |
| `tests-three-gpu` (lancer de rayons Three GPU, relais Mutracer, OIDN) | 12/12 |
| `tests-gi` T18, T20, puis T19 lancé à part (0,5 m, 96 rayons) | 3/3 |

Lancé avec `all`, T19 tourne en profil bas et échoue, sur r188dev comme sur r187 (vérifié avec `THREE_STABLE=1`, même
2/3) : il se lance seul, avec son profil. Ce n'est pas un effet de r188. Non relancées : CEDEA, lunettes, eau du hall, la variante « preview » seule, et les pages CDN (contrôle
statique des importmaps seulement). Pas de téléphone, de Safari ni de Firefox.

A/B r187 contre r188dev (`tools/ab-three.mjs`, même bundle, importmap seule différente) : **aucun écart mesurable**. Quatre alternances, 1280 × 720 : image terminée en 50,8 ms (r187) contre 50,7 ms (r188dev), « prêt » en 13,5 s contre 13,2 s (médianes ; les passes vont de 40 à 54 ms). Le GPU était occupé à environ 70 % par Unreal Editor et par les tests d'une autre session pendant toute la mesure : ces chiffres disent « pas de régression visible », pas la vitesse réelle du Studio. À refaire GPU au repos : `node tools/run-tests.mjs tools/ab-three.mjs`.
