# C8 — Détecteur automatique du piège TSL (lecture du WGSL généré)

Branche : `codex/C8-lint-wgsl`. Prérequis : C0. Périmètre : `tools/wgsl-lint.mjs` (nouveau),
`tools/tests.mjs`, `README.md`. Parallélisable avec tout ticket.

## Pourquoi
Trois bugs du projet viennent du même mécanisme (voir `_COMMUN.md`, piège 1) : une variable du shader
assignée seulement à l'intérieur d'un `if`/`for` puis lue après la fin du bloc, alors qu'elle n'a pas été
initialisée avant. Le WGSL généré le montre directement ; on peut le détecter textuellement.

## À faire
1. `tools/wgsl-lint.mjs`, fonction pure `lintWGSL(code: string): Issue[]` (exportée, testable sans
   navigateur). Pour chaque fonction WGSL (`fn main(...)` et les autres) :
   - suivre la profondeur des accolades ; relever pour chaque identifiant `nodeVarN` (et autres variables
     déclarées par `var` en tête de fonction ou en `var<private>`) la première ligne où il est assigné
     (`nodeVarN = ...` en début d'instruction) et la profondeur de bloc à ce moment ;
   - signaler `nodeVarN` si sa première assignation est à une profondeur > profondeur de la fonction ET s'il
     est lu (apparaît hors d'un membre gauche d'assignation) à une ligne située APRÈS la fermeture de ce bloc,
     sans assignation intermédiaire au niveau de la fonction ;
   - ignorer les variables de boucle (`for ( var i ...`) et les déclarations `let`.
   Sortie : `{ fn, variable, assignedLine, readLine, snippet }`.
2. Tests unitaires du lint (sans navigateur, `node tools/wgsl-lint.mjs --self-test`) sur 4 extraits :
   (a) le cas réel des caustiques (assignation dans `if`, lecture après) → 1 signalement ;
   (b) même code avec assignation avant le `if` → 0 ;
   (c) le cas réel de la surface mouillée (assignation dans `for`, lecture après) → 1 ;
   (d) une variable assignée dans les deux branches `if/else` puis lue → 0 (cas légitime : le motif
       `select` de TSL produit exactement ça ; traite « assignée dans if ET dans else au même niveau »
       comme initialisée).
   Les extraits a et c se reconstruisent à partir de `README.md` (sections « Bug corrigé » et « Piège TSL ») ;
   écris-les à la main dans le fichier.
3. Intégration : test T42 dans `tools/tests.mjs`. Pour chaque scène du lab (`boule`, `noeud`, `atelier`,
   `vitre`, `dragon` après chargement), caustiques et GI actives, surface mouillée active sur `vitre` : récupérer
   le WGSL (fragment et vertex) de chaque mesh visible via `renderer.debug.getShaderAsync(scene, camera, mesh)`,
   plus celui des passes plein écran connues (`QuadMesh` des caustiques et de la surface : expose une liste
   `window.__lab.debugMeshes()` qui les renvoie avec une caméra) ; lancer `lintWGSL` ; T42 PASS si 0 signalement.
   Rapporter chaque signalement (matériau, variable, extrait) dans le détail du test.
4. README : une ligne dans la section des tests.

## Critères d'acceptation
- Self-test du lint : 4/4.
- T42 PASS sur la base actuelle (les trois bugs sont corrigés) ; et, vérification de non-régression du lint :
  si tu réintroduis temporairement le bug de `src/surface/WetGlass.ts` (retirer le `.toVar()` de `pm` dans
  `buildUpdate`), T42 échoue en le désignant. Remets le `.toVar()` avant de committer.
