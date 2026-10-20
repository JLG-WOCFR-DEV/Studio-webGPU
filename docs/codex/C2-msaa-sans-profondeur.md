# C2 — Captures MSAA sans résolution de profondeur

Branche : `codex/C2-msaa`. Prérequis : C1 fusionné (r186).

## Pourquoi
Les captures du décor (`src/glass/BackdropManager.ts`, `makeTarget`) peuvent être multi-échantillonnées
(`captureSamples: 4`). Leur profondeur et leur stencil ne sont jamais relus après le rendu. r186 permet de ne
pas les résoudre (`resolveDepthBuffer`, `resolveStencilBuffer` dans les options de `RenderTarget`), ce qui
économise de la bande passante.

## Périmètre
`src/glass/BackdropManager.ts` (fonction `makeTarget` et ses appelants), `src/bench/bench.ts`,
`tools/tests.mjs`, `README.md`.

## À faire
1. `makeTarget` : quand `samples > 1`, passer `resolveDepthBuffer: false, resolveStencilBuffer: false`.
   Vérifie dans `node_modules/three/src/core/RenderTarget.js` le nom exact des options.
2. Vérifie qu'aucun code ne lit `depthTexture` de ces cibles (grep `depthTexture` dans `src/glass`). S'il y en
   a, arrête-toi et signale-le.
3. Banc (`src/bench/bench.ts`) : ajouter un champ `captureSamples?: 1 | 4` à `Cfg`, transmis à
   `manager.addGroup(m, { ..., captureSamples })`, et deux configurations :
   `custom G1 v2.2 MSAA×4` et `custom G4 v2.2 MSAA×4`. (La comparaison avant/après se fait en lançant le banc
   sur la branche et sur `master`.)
4. Test T35 dans `tools/tests.mjs` (style des autres tests) : scène 'boule', `captureMSAA` activé via
   `window.__lab.set({ captureMSAA: true })` puis `window.__lab.setScene('boule')` ; l'image linéaire
   (`window.__lab.renderLinear('custom')`) est identique au bit près à celle obtenue avec les options de
   résolution par défaut (fais la variante de référence via un paramètre temporaire exposé par le manager,
   ex. `manager.options.resolveCaptureDepth = true`, défaut false).

## Critères d'acceptation
- `npm test` : 23 existants + T35 PASS.
- Les deux configurations apparaissent dans le banc et tournent sans erreur.
