# C10 — Milieu composite dans le verre : liquide, mousse, air

Branche : `codex/C10-milieu`. Prérequis : C9. Périmètre : `src/glass/uniforms.ts`,
`src/glass/transmissionNodes.ts`, `src/glass/GlassMaterial.ts`, `src/lab/main.ts`, `tools/tests.mjs`,
`README.md`. **Ne pas lancer en parallèle d'un autre ticket qui touche `transmissionNodes.ts`.**

## Pourquoi
Dans la référence, la bouteille contient un liquide rouge-brun jusqu'à une ligne de remplissage, une bande
de mousse dorée lumineuse, et de l'air dans le goulot. Le moteur a un seul milieu homogène (Beer-Lambert,
ior unique). Approche retenue (verdict) : **un seul volume, milieu fonction de la hauteur**, pas de volumes
imbriqués (le verre-à-travers-verre n'existe pas encore et la paroi de verre est fine : elle dévie peu).

## Modèle
Uniforms ajoutés (`GlassParams.medium`, optionnel ; absent → comportement actuel au bit près) :
`fillHeight` (y monde de la surface du liquide), `foamThickness` (m), `liquidAttenuationColor/Distance`,
`airAttenuationColor/Distance` (verre vert pâle vu à travers l'air : faible), `foamColor`, `foamDensity`,
`iorLiquid` (1,34), `iorAir` (1,02 : paroi fine), `mediumEnabled` (0/1).

Dans `buildGlassBackdrop` :
1. Point d'entrée P (fragment) et point de sortie P + offset (épaisseur mesurée, existant).
2. **Indice de réfraction par pixel** : fraction f_liq du segment sous `fillHeight` (calcul analytique : le
   segment est droit, intersection avec le plan y = fillHeight) ; `ior_eff = mix(iorAir, iorLiquid, f_liq)`.
   Attention : l'ior sert à la réfraction (rayOffset, dispersion) ET au Fresnel ; le Fresnel garde l'ior du
   verre (interface air/verre), seule la réfraction utilise `ior_eff`.
3. **Absorption** : `T = exp(−(σ_liq · L_liq + σ_air · L_air))` avec L_liq, L_air longueurs du segment
   sous/au-dessus de la ligne (analytique, pas d'échantillonnage).
4. **Mousse** : longueur L_foam du segment dans la bande [fillHeight − foamThickness, fillHeight] ; ajout
   additif `foamColor · foamDensity · (1 − exp(−k · L_foam))` multiplié par la luminance du fond capturé
   à cet endroit (la mousse est éclairée par la lumière qui la traverse, surtout le rétroéclairage) + un
   terme ambiant faible. La bande doit apparaître dorée et lumineuse quand le rétroéclairage (C11) est fort.
5. Branche uniforme sur `mediumEnabled` : 0 → graphe actuel strictement (pas de lecture supplémentaire).
6. Respecter le piège 1 (`_COMMUN.md`) : tout ce qui sert dans et hors des branches en `.toVar()`.

## Lab
Scène `bouteille` : milieu actif, liquide `#3a0a06` / distance 0,06 m (très absorbant : rouge-brun sombre,
clair aux bords fins), air `#e6f2ea` / 2 m, mousse `#ffc45a`, `fillHeight` à 82 % de la hauteur du corps.
Curseurs : niveau de remplissage, couleur du liquide, densité de mousse.

## Tests
- T44 : `mediumEnabled = 0` ≡ v2.6 au bit près (scène bouteille, même caméra).
- T45 : ior effectif — un pixel du goulot (air) a un déplacement d'UV réfracté (debugView 1) < 25 % de celui
  d'un pixel du corps (liquide).
- T46 : absorption — transmittance (debugView 3) au centre du corps < 0,5 × celle du bord du corps ; au
  goulot > 0,8.
- T47 : mousse — luminance moyenne d'une bande de 6 px autour de la ligne de remplissage > 1,3 × celle du
  liquide juste en dessous, avec un fond blanc derrière (`energyScene`).

## Critères d'acceptation
Tests PASS ; capture `shots/bouteille-liquide.png` à comparer à la planche (images 1 et 4 de
`docs/ref/planche-reference.jpg` : liquide sombre au centre, bords plus clairs, goulot quasi transparent,
bande dorée).
