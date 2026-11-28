# Matières du Studio — passe de réalisme, 1 novembre 2026

Cette passe couvre les 13 décors, le cyclorama Studio et les 6 plaques interchangeables.
Les captures sont réunies dans `shots/materials-v2/index.html` ; chaque vignette ouvre le décor correspondant.

## Matières

| Famille | Changements |
| --- | --- |
| Satin drapé | Drapé continu relaxé dans Blender, armure cinq fils, normales et direction des reflets ancrées dans les UV. Voir `SATIN-REFERENCE.md`. |
| Soie fluide | Armure chaîne/trame, rugosité variable, anisotropie et lustre teinté. Suppression de l'éclaircissement artificiel de la couleur selon l'angle. |
| Velours | Plis moins réguliers, poil orienté, variations de sens du poil et lustre rasant teinté, sans couche de vernis. |
| Or et laiton | Réponse métallique, rugosité variable et polissage/brossage ; suppression de la composante diffuse utilisée pour éclaircir l'or. |
| Feuille d'or | Feuilles légèrement inclinées, froissures irrégulières fines, couleur modérée ; l'assiette dans les fissures reste diélectrique. |
| Métal brossé | Anisotropie, microstries filtrées, variation lente du polissage. |
| Marbre noir | Rugosité liée aux veines et au polissage, grain minéral ; les veines restent presque affleurantes. Vernis du sol atténué. |
| Chaux et travertin | Microrelief sur les surfaces courbes aussi, enduit mat, pores et occlusion locale du travertin. |
| Laques | Peau d'orange subtile sous un vernis plus lisse. Les plaques ont des textures répétables avec mipmaps. |
| Bois, marbre clair, béton | Cartes locales Poly Haven conservées ; intensité du relief, rugosité et finition adaptées à chaque matière. |
| Eau et ardoise | Eau diélectrique, IOR 1,333, sans vernis supplémentaire ; microrelief stratifié de l'ardoise. |
| Nuit et pétale | Petites facettes dorées dispersées avec orientations distinctes ; microrelief du pétale et liseré métallique. |
| Bokeh | Variation fine de rugosité ; relief animé et six réglages indépendants conservés. |
| Studio | Grain fin de peinture mate sur le cyclorama. |

Le détail fin s'atténue à distance pour limiter le scintillement et le moiré. Les tissus gardent leurs détails en UV ;
les minéraux et métaux fixes utilisent des coordonnées monde. Sur les plaques mouillées, le film atténue le microrelief
et l'anisotropie du matériau sec, y compris dans les zones d'eau sans pente.

## Vérifications

- `npm run typecheck` et `npm run build` passent.
- `node tools/check-materials.mjs` : positions, normales, UV et tangentes présents finis, indices valides, restauration
  des teintes des 13 décors ; présence des textures des 6 plaques. Résultat : `geometry-results.json`.
- Rendu réel dans le navigateur intégré, WebGPU : 13 décors et 6 plaques, pipeline prêt et aucun avertissement/erreur
  de console dans les captures contrôlées. Résultat : `browser-results.json`.
- Passage successif des 6 plaques avec une flaque de volume 8 : même instance de matériau, paramètres mis à jour,
  pipeline prêt. Résultat : `wet-switch-results.json` et capture `plaque-acier-wet.jpg`.
- Vérification séparée du satin : `tools/check-satin.mjs` et `shots/satin-validation.json`.

Ces contrôles ne constituent pas un benchmark ni une validation sur tous les GPU ou navigateurs.

## Textiles Adobe Stager — 2 novembre 2026

Le satin (`?decor=soie`) et la soie (`?decor=soiefluide`) utilisent maintenant des cartes
réellement exportées depuis **Adobe Substance 3D Stager**, à la demande de l’utilisateur.
Les autres matériaux restent ceux de la passe procédurale décrite plus haut.
Couleur, normales OpenGL, occlusion/rugosité et anisotropie sont chargées à la demande,
avant compilation. Les cartes exportées sont en 2048 × 2048, bien que les projets aient
été réglés à 4096. La soie conserve une trame plus douce que le satin et les deux décors
restent teintables dans le Studio.

Sources, réglages et précisions sur les fichiers natifs :
[`sources/stager-textiles-v1/README.md`](../sources/stager-textiles-v1/README.md).
Préparation des assets : `python tools/prepare-stager-textiles.py`, puis `npm run build`.
TypeScript, build, chargement des cartes, compilation WebGPU et restauration des teintes
ont été vérifiés ; captures dans `shots/stager-textiles-v1/`.

### Réglages du satin et de la soie

Dans **Scène → Matière du satin / Matière de la soie** :

- **Finesse de la trame**, 0,25 à 4× : multiplie la fréquence des fibres. Une valeur
  plus élevée donne des fils plus fins ; à 1×, la tuile Stager représente 64 mm.
- **Relief des fibres**, 0 à 300 % : intensité de la normale tangentielle. À zéro,
  le relief des fibres disparaît ; la géométrie des plis est conservée.
- **Brillance du tissu**, 0 à 200 % : ajuste la rugosité et le lustre. À zéro,
  finition mate ; à 100 %, finition Stager d'origine ; au-dessus, reflets plus serrés.

Le bouton **D’origine** rétablit 1× / 100 % / 100 %. Les trois valeurs sont indépendantes
et mises à jour par uniforms, sans remplacer les matériaux ou leurs textures.
Le mur et le sol de la soie sont réglés ensemble. Le repli procédural utilise aussi
ces contrôles lorsque les cartes ne sont pas disponibles.

Les liens conservent des paramètres distincts : `satin-trame`, `satin-relief`,
`satin-brillance` et `soie-trame`, `soie-relief`, `soie-brillance`. Changer de tissu
conserve les valeurs de l'autre ; le bouton D’origine ne réinitialise que le tissu actif.

Validation : typecheck/build réussis, contrôles réels au clavier sur les deux décors,
bornes, rechargement, passage d'un tissu à l'autre et remise à zéro vérifiés. Les trois
curseurs produisent chacun une différence d'image à caméra fixe, sans changer l'identité
ni la version du matériau. Aucune erreur/alerte de console observée. Preuves :
`shots/stager-textiles-v1/controls-browser-results.json` et `controls-render-differences.json`.

## Sources initiales et suite avec Substance Painter

La géométrie du satin a été créée dans Blender. La scène est `sources/satin-v1/Satin-reference-v1.blend` et le maillage
UV pour Painter est `sources/satin-v1/satin-painter.obj`. Les shaders de la première passe étaient procéduraux dans le
Studio ; aucune texture n'a été peinte dans Substance Painter pour cette livraison. La passe Stager ci-dessus
remplace les détails des deux tissus par des cartes exportées.

Pour une matière mesurée ou une finition précise, Painter peut fournir Base Color sans éclairage peint, Roughness,
Normal OpenGL et Height. Les normales/rugosités sont des données linéaires ; seule la couleur est en sRGB. La direction
des fils, l'anisotropie et le sheen doivent rester configurés dans le shader du Studio. L'import de ces nouvelles cartes
sur les tissus n'est pas encore une fonctionnalité de l'interface.

Le rendu reste une approximation temps réel : les tissus n'ont pas de diffusion volumique des fibres ni de transmission
à travers l'épaisseur ; l'eau du décor est une surface opaque de grande profondeur, et non un volume transparent.
L'absorption apparente des tissus repose sur la couleur diffuse, la rugosité et le lustre. Les paramètres ne proviennent
pas de mesures spectrales. L'étape suivante vers une référence photographique précise serait de calibrer une matière
et un éclairage sur un échantillon réel, puis d'ajouter les cartes spécifiques.
