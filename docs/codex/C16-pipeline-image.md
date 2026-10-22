# C16 — Pipeline d'image : TRAA, bloom, profondeur de champ, SSR, AgX

Branche : `codex/C16-pipeline`. Prérequis : C1 et **C10 fusionné** (même fichier `transmissionNodes.ts`). Périmètre : `src/render/pipeline.ts` (nouveau),
`src/lab/main.ts` (boucle de rendu), `src/glass/transmissionNodes.ts` (compensation du jitter uniquement),
`tools/tests.mjs`, `src/bench/bench.ts`, `README.md`. Lis `docs/PLAN_v2.5.md` §3 (conception déjà faite).

## Pourquoi
La référence est une image « photographique » : halo sur les reflets et la base lumineuse, flou de profondeur
en gros plan, arêtes stables. Il faut passer de `renderer.render` à `RenderPipeline`.

## À faire
1. `createImagePipeline(renderer, scene, camera, opts)` : `pass(scene, camera)` avec MRT
   `{ output, normal (encodé, RG16), velocity, metalrough }` ; chaîne : SSR (opaques seulement, verre masqué)
   → TRAA → profondeur de champ (mise au point réglable, ouverture) → bloom (seuil, intensité) → AgX
   (`renderer.toneMapping`) → vignettage léger + grain (optionnels). `renderer` créé avec `antialias: false`
   quand le pipeline est actif (TRAA exige le MSAA coupé).
2. **Captures du verre et jitter** (le point dur, voir PLAN_v2.5 §3.2) : implémente l'**option C** :
   captures non décalées + décalage d'UV compensatoire dans `transmissionNodes` (uniform `jitterUV` =
   décalage TRAA de la frame / taille du drawing buffer, 0 hors pipeline). Récupère le décalage de la frame
   depuis `TRAANode` (lis son code : `_jitterIndex` et la table de Halton ; s'il n'y a pas d'accès public,
   recalcule la même séquence). Avec `jitterUV = 0`, le graphe du verre doit être identique au bit près.
3. Les passes préalables (ombres, caustiques, GI, surface mouillée) restent sous l'ordonnanceur, avant
   `pipeline.render()`. Le mode « split » du lab reste sur le chemin direct actuel.
4. Panneau : section « Image » (pipeline on/off, TRAA, bloom seuil/intensité, DoF mise au point/ouverture,
   SSR on/off, tone mapping AgX/ACES/Neutral).
5. Tests :
   - T57 : pipeline actif, TRAA/bloom/DoF/SSR coupés, AgX remplacé par ACES → image ≈ rendu direct
     (écart max < 2e-3 en linéaire).
   - T58 : caméra fixe, TRAA actif, 16 frames : variance temporelle de la zone du verre < 0,5 % de sa
     luminance moyenne (doit échouer si `jitterUV` est forcé à 0 : vérifie-le et rapporte les deux mesures).
   - T59 : bloom — un pixel très lumineux (rétroéclairage, C11 si disponible, sinon une sphère émissive)
     déborde sur ses voisins.
6. Banc : configurations « pipeline seul », « + TRAA », « + bloom + DoF », « + SSR ».

## Critères d'acceptation
Tests PASS ; coût total du pipeline ≤ 2,5 ms en 1440p (mesuré par Claude dans Chrome) ; captures avant/après.
