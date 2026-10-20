# C3 — Libération des objets avec `Object3D.dispose()` (r186)

Branche : `codex/C3-dispose`. Prérequis : C1 fusionné.

## Pourquoi
r186 ajoute `Object3D.dispose()`, qui libère les ressources que le nouveau moteur garde par objet. Le lab
change souvent de scène (`clearScene()` dans `src/lab/main.ts`) : il libère géométries et matériaux, pas
les ressources par objet.

## Périmètre
`src/lab/main.ts` (fonction `clearScene`), `tools/tests.mjs` (T9), `README.md`.

## À faire
1. Lis `node_modules/three/src/core/Object3D.js` (méthode `dispose`) pour savoir exactement ce qu'elle libère
   et si elle est récursive. Dans `clearScene()`, appelle `dispose()` sur chaque objet retiré de `objRoot`
   (récursivement si la méthode ne l'est pas), APRÈS avoir libéré matériaux et géométries comme aujourd'hui.
   Attention : la géométrie du dragon est partagée et mise en cache (`dragonGeo`) : elle ne doit pas être
   libérée ; vérifie que `Object3D.dispose()` ne libère pas la géométrie.
2. Étends T9 : après 4 cycles `setScene('boule') → setScene('noeud') → setScene('dragon') → setScene('boule')`
   (attends le chargement du dragon), `renderer.info.memory.geometries` et `.textures` reviennent à leur
   valeur initiale (± les ressources mises en cache volontairement : la géométrie du dragon, à compter à
   part). Rapporte les valeurs.

## Critères d'acceptation
- T9 étendu PASS, suite complète PASS.
- Aucune régression visuelle : la scène dragon s'affiche encore après un aller-retour.
