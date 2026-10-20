# C1 — Montée de version three r186 (mécanique seulement)

Branche : `codex/C1-r186`. Prérequis : C0 fusionné.

## Pourquoi
Toutes les phases suivantes s'appuient sur r186. Ce ticket ne fait QUE la montée de version ; l'audit des
changements de rendu (modèle d'éclairage) est fait à part par Claude.

## Périmètre
`package.json`, `package-lock.json`, `tools/build.mjs` (constante `THREE`), mentions de version dans
`README.md`, `src/lab/index.template.html`, `src/bench/bench.template.html`, `src/lab/main.ts` (textes affichés
seulement).

## À faire
1. `three` → `0.186.1` exact ; `@types/three` → `0.186.0` exact. `npm install`.
2. `tools/build.mjs` : `const THREE = '0.186.1'`.
3. Remplacer les mentions visibles « 0.185.1 » / « r185 » par « 0.186.1 » / « r186 » dans les textes
   (README, en-têtes HTML, panneau du lab). Ne modifie PAS les commentaires de code qui citent une ligne
   précise du source de three r185 (ex. `GlassLightingModel.ts` : « Couche épinglée three@0.185.1 ») :
   liste-les dans ton rapport, Claude les mettra à jour après l'audit.
4. `npm run typecheck` : s'il y a des erreurs de types, NE les corrige PAS par des casts. Liste-les avec
   fichier, ligne, message, et une hypothèse de cause. Corrige seulement les erreurs purement mécaniques
   (import renommé, export déplacé) en citant la note de migration three correspondante.
5. `npm run build`, puis `npm test` et `npm run test:gi` : rapporte les résultats tels quels, y compris les
   échecs. Des écarts sont attendus sur T3/T3b et T15–T17 à cause du modèle d'éclairage r186 : ne touche à
   rien, décris seulement.

## Critères d'acceptation
- Versions épinglées exactement, lockfile cohérent.
- `npm run build` passe.
- Rapport complet des erreurs de types et des tests en échec, sans correctif sémantique.
