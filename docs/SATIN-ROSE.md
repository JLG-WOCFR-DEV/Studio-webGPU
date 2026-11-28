# Satin rose « pub parfum »

Accès : `dist/studio.html?decor=satinrose`, décor **Satin rose, pub**. Exemple avec un flacon :
`dist/studio.html?decor=satinrose&objet=parfum-for-her-edp`.

Référence visée : publicité de parfum sur satin rose pâle. Le flacon est niché dans de gros plis souples, devant un fond
drapé en plis verticaux, sous une lumière haute et douce.
Le matériau est celui du **Satin drapé** (`src/studio/satin.ts`), avec armure satin, reflets anisotropes et textures
Stager. Ce décor apporte la mise en scène qui manquait : le drapé et la lumière.

## Drapé

Monté comme sur un plateau photo, en deux pièces de satin simulées dans Blender puis figées :

1. **Sol** : retenu par son bord arrière, il tombe avec du mou sur sept rouleaux cachés.
   Deux de ces rouleaux sont placés de part et d'autre de l'objet. Une assise plane de 7,5 cm de rayon est gardée sous l'objet.
2. **Fond** : suspendu à une tringle avec des plis verticaux qui s'obliquent vers le haut, il retombe puis s'étale sur le sol figé,
   juste derrière l'objet.

Un cylindre de collision à la place de l'objet empêche le tissu de monter dessus. Les deux pièces font 11 unités
de large (2,75 m) : les bords restent hors champ même caméra reculée.

## Lumière

- Soleil haut et de face à gauche (élévation 50°, intensité 1,4), ambiance 1,35, reflets d'un environnement rose clair.
- Nouveau champ de décor `softness` : demi-angle apparent du soleil (2,4° ici, 0,27° ailleurs). Il règle à la fois les
  ombres PCSS et les caustiques. Il reste modifiable avec le curseur « Douceur de l'ombre ».
- Teinte d'origine `#f0c4ba`, modifiable dans le panneau Scène. Les curseurs « Matière du satin » (trame, relief,
  brillance) sont partagés avec le Satin drapé (paramètres d'URL `satin-*`).

## Sources

- `sources/satin-rose-v1/create-satin-rose.py` : génération reproductible (Blender 5.3).
  Commande : `blender --background --factory-startup --python sources/satin-rose-v1/create-satin-rose.py`.
  L'option `-- --preview` produit seulement un rendu de contrôle, sans export.
- `sources/satin-rose-v1/Satin-rose-v1.blend` : scène éditable (drapé, rouleaux, caméra et lumières de travail) ;
  `satin-rose-painter.obj` : géométrie en mètres avec UV continus, importable dans Painter.
- `src/studio/satin-rose-mesh.generated.ts` : positions quantifiées des deux grilles (UV et indices reconstruits), ≈ 590 Ko.
- `sources/satin-rose-v1/before/` : fichiers du Studio avant l'ajout.

## Vérification

- `node tools/check-satin-rose.mjs` vérifie :
  - les attributs, la grille et les indices 16 bits ;
  - l'assise plane sous l'objet ;
  - l'absence de tissu dans le volume de l'objet ;
  - un fond visible de face, dont le pied repose sur le sol.
  Résultats : `shots/satin-rose-validation.json`.
- `node tools/check-materials.mjs` (17 décors) et `node tools/check-satin.mjs` (Satin drapé inchangé) passent.
- Rendu vérifié dans le Studio : WebGPU, flacon For Her EDP, cadrage serré et caméra reculée, sans erreur de console.

Il s'agit d'un drapé construit et relaxé, pas d'un scan. Le satin ne bouge pas au rendu.
