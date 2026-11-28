# Satin de référence — première passe

Accès : `dist/studio.html?decor=soie`, décor **Satin drapé**.

Le fond et le sol sont désormais une seule surface, créée dans Blender puis relaxée
avec une simulation de tissu de 42 images. Les plis sont asymétriques ; une zone
plane de 8,5 cm de rayon est ménagée sous la bouteille. La géométrie est figée :
aucune simulation de tissu n'est exécutée dans le navigateur.

Le matériau WebGPU utilise une armure satin à cinq fils dans les UV du drapé :
normales tangentes, reflets anisotropes, rugosité variable et lustre modéré.
Le pas des fils est d'environ 0,36 mm. Le microrelief s'atténue lorsque les fils
deviennent plus petits qu'un pixel, afin de limiter le moiré et le scintillement.
La couleur reste réglable par le panneau Scène. Le satin est un diélectrique sans
vernis ; il ne simule pas une absorption volumique ou une transmission dans les fibres.

## Sources et reprise dans Painter

- `sources/satin-v1/Satin-reference-v1.blend` : drapé éditable, caméra et éclairage de travail.
- `sources/satin-v1/satin-painter.obj` : géométrie en mètres, UV continus, importable dans Painter.
- `sources/satin-v1/create-satin.py` : génération reproductible dans Blender 5.3.
- `src/studio/satin.ts` : matériau procédural et reconstruction du maillage.
- `src/studio/satin-mesh.generated.ts` : positions quantifiées, UV et indices reconstruits.
- `sources/satin-v1/before/decor.ts` : sauvegarde du décor avant cette passe.

Le matériau de prévisualisation Blender est indicatif : le rendu de référence pour
l'application est celui du Studio. Painter n'a pas été utilisé pour cette passe.
Pour une texture peinte, conserver ces UV, utiliser une normale OpenGL et exporter
couleur, normale et rugosité séparément. L'orientation anisotrope devra être raccordée
au matériau du moteur ; une simple texture de couleur ne remplace pas le shader.

## Vérification

`node tools/check-satin.mjs` contrôle les positions, normales, tangentes et indices,
la présence du fond de face et cinq points de contact sous la bouteille.
Résultats : `shots/satin-validation.json`.

- 51 145 sommets et 101 376 triangles ; environ 400 Kio de positions encodées.
- Compilation TypeScript et build vérifiés.
- Rendu Studio vérifié à cadrage identique et en gros plan sans profondeur de champ.
- Captures : `shots/satin-v1-before.jpg`, `shots/satin-v1-after.jpg`, `shots/satin-v1-detail.jpg`.

Cette passe porte sur le satin uniquement. Les autres décors conservent leurs matériaux.
Il s'agit d'un matériau construit et ajusté visuellement, pas d'une mesure ou d'un scan
de satin réel. La comparaison sous une autre lumière reste utile pour une calibration fine.
