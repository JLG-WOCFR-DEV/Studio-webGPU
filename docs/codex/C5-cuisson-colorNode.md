# C5 — Cuire les couleurs procédurales en textures

Branche : `codex/C5-cuisson`. Prérequis : C1 fusionné.

## Pourquoi
Le sol (damier) et le mur du lab ont une couleur procédurale (`material.colorNode`, TSL). Le module VXGI de
three (phase 4 du plan) construit ses voxels en lisant `material.color` et `material.map`, pas `colorNode` :
le sol y apparaîtrait d'une couleur unie. Il faut que la même texture serve au rendu et aux voxels.

## Périmètre
Nouveau fichier `src/render/bakeColorNode.ts`, `src/lab/main.ts` (matériaux du sol et du mur, section
« décor »), `tools/tests.mjs`, `README.md`. Ne touche pas à `src/gi` (le DDGI a déjà sa propre cuisson).

## À faire
1. `bakeColorNode(renderer, node, width, height): Texture` : rend un quad plein écran avec un
   `MeshBasicNodeMaterial` dont `colorNode = node` (les `uv()` du nœud doivent correspondre aux UV du quad)
   dans un `RenderTarget` (format RGBA8, espace sRGB pour la couleur, ou HalfFloat linéaire : choisis et
   justifie), avec mipmaps et filtrage linéaire ; tone mapping désactivé pendant la cuisson ; état du
   renderer restauré (cible, viewport, tone mapping) même en cas d'erreur (try/finally). Renvoie la texture.
   Résolution : 2048 × 1024 pour le mur (motifs fins : bande de texte), 1024 × 1024 pour le sol.
2. Sol et mur : remplacer `colorNode` par `map = bakeColorNode(...)` (garder le `colorNode` d'origine dans
   une fonction pour pouvoir le recuire). Le mur est un `MeshBasicNodeMaterial` (non éclairé) : vérifie que
   `map` est bien lue dans ce cas.
3. Test T37 : capture linéaire de la scène 'boule' (mode custom, caméra par défaut, caustiques et GI coupées)
   avant (colorNode) et après (map) : écart moyen < 1/255 et écart max < 8/255 hors des arêtes du damier
   (le filtrage diffère exactement sur les transitions : exclus un masque de ±1 px autour). Pour avoir
   l'avant dans la même exécution, garde une option temporaire `?bake=0`.
4. README : une ligne dans la section du lab.

## Critères d'acceptation
- T37 PASS, suite complète PASS (les tests de caustiques et de GI lisent le sol : ils ne doivent pas bouger
  au-delà de leurs tolérances).
