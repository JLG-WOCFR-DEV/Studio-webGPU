# C11 — Studio : cyclorama rose, boîtes à lumière, socle noir brillant, rétroéclairage

Branche : `codex/C11-studio`. Prérequis : C1. Périmètre : `src/studio/stage.ts` (nouveau), `src/lab/main.ts`
(scène `bouteille` : décor), `tools/tests.mjs`, `README.md`. Parallélisable avec C9 (fusion : C9 crée la
scène, C11 son décor ; si C9 n'est pas fusionné, crée une scène `studio` avec une sphère de verre).

## Pourquoi
La moitié de la référence, c'est l'éclairage : fond rose chaud qui s'assombrit en vignette, longs reflets
francs sur le verre (boîtes à lumière), socle noir laqué, base de la bouteille qui s'illumine par-dessous.

## À faire
1. `createStage(renderer, opts)` → `{ group, environment: Texture, backlight: { disk, light, setIntensity(v) } }`.
2. **Cyclorama** : sol qui remonte en mur par un quart de cylindre (rayon 1,5 m), matériau standard
   `#b46a63`, rugosité 0,9. Le dégradé et le vignettage viennent de l'éclairage, pas d'une texture.
3. **Environnement studio** (c'est lui qui fait les reflets sur le verre) : une petite scène dédiée rendue en
   PMREM (`PMREMGenerator.fromScene`) contenant le cyclorama simplifié + 3 boîtes à lumière émissives :
   grande verticale à gauche (intensité 6), bande fine à droite (4), plafonnier doux (2). Remplace
   `scene.environment` dans la scène `bouteille` uniquement ; intensité d'environnement réglable.
4. **Lumières directes** cohérentes avec les boîtes : 2 `RectAreaLight` aux mêmes positions/tailles que les
   boîtes de gauche et droite (en WebGPU, initialiser les LTC : `RectAreaLightTexturesLib.init()` et
   `RectAreaLightNode.setLTC(...)` — vérifie les noms exacts dans r186). Le soleil du lab est coupé dans
   cette scène ; les caustiques suivent la boîte de gauche si possible, sinon restent sur une
   `DirectionalLight` alignée avec elle (intensité faible).
5. **Socle** : disque noir laqué (`#0c0c0e`, rugosité 0,15, clearcoat 1) de rayon 1,2 m, légèrement surélevé.
6. **Rétroéclairage** : disque émissif chaud (`#ffd7a0`) de rayon ≈ rayon du fond de la bouteille, encastré
   dans le socle sous la bouteille, + `SpotLight` vers le haut (angle 25°) placée juste sous le socle,
   sans ombre. `setIntensity(v)` pilote les deux (0 → éteint). Le disque doit être visible à travers le
   fond de la bouteille.
7. Panneau : section « Studio » (intensité d'environnement, rétroéclairage, couleur du fond).
8. Test T48 : la scène se construit sans erreur ; le rétroéclairage à 0 puis 2 change la luminance moyenne
   de la zone du fond de la bouteille d'au moins ×1,5 ; aucune erreur de pipeline (logs).
9. Captures `shots/studio-*.png` (rétroéclairage 0 et 1,5).

## Critères d'acceptation
Comparer à `docs/ref/planche-reference.jpg` (image 1) : fond rose qui s'assombrit vers le haut et les
bords, reflets verticaux nets sur les flancs de la bouteille, socle noir qui reflète, base lumineuse.

## Note de l'audit r186
L'irradiance diffuse lue dans le PMREM r186 sous-estime l'éclairage zénithal d'environ 12 % (README, « Montée
three r186 : audit » ; `tools/irradiance-check.mjs`). Si le cyclorama ou le socle paraissent trop sombres par
rapport à la référence, ne compense pas par l'intensité : signale-le, Claude décidera d'une irradiance par
harmoniques sphériques (`LightProbe`).
