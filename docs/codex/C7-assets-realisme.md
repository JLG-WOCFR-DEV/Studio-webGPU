# C7 — Assets du réalisme : UV du dragon, HDRI de studio, textures d'imperfections

Branche : `codex/C7-assets`. Prérequis : C0 fusionné (C1 souhaitable).

## Pourquoi
La phase 7 (réalisme) a besoin : (1) des UV du dragon pour y poser la buée et les gouttes, (2) d'un vrai
environnement HDR (les reflets sont l'essentiel de ce qui fait lire un objet comme du verre), (3) de
textures d'imperfections (traces de doigts, poussière). Ce ticket ne fait que les amener proprement
jusqu'au lab ; les réglages visuels sont faits par Claude.

## Périmètre
`tools/extract-dragon.py`, `assets/`, `src/lab/dragon.ts`, `src/lab/main.ts` (chargement de l'environnement,
sélecteur), `tools/build.mjs` (copie des assets), `README.md`, `tools/tests.mjs`.

## À faire
1. **UV du dragon.** Étendre le format `DRG1` en `DRG2` : après les normales, `u16 uv[2n]` quantifiées sur la
   boîte UV (stocker uvMin/uvMax en en-tête). `extract-dragon.py` lit `TEXCOORD_0` du glTF Khronos
   `DragonAttenuation` (même source que DRG1, voir l'en-tête du script). `loadDragon` lit DRG1 (sans UV) et
   DRG2 (avec `uv`). Régénérer `assets/dragon.bin` et la variante base64 (`tools/build.mjs`). Vérifie que la
   taille reste < 3 Mo.
2. **HDRI.** Télécharger un HDRI de studio **CC0** de Poly Haven (par ex. `studio_small_09` ou
   `brown_photostudio_02`) en 2K `.hdr` ; le convertir en une version compacte pour le web (au choix :
   `.hdr` 1K, ou RGBE PNG), à déclarer dans `README.md` avec sa licence et son URL. Dans le lab : état
   `env: 'room' | 'studio'` (défaut `room` = comportement actuel), paramètre d'URL `env=studio`, contrôle
   segmenté « Environnement ». Charger avec `HDRLoader` (`three/addons/loaders/HDRLoader.js` ; vérifie le nom
   exact en r185/r186), PMREM, `scene.environment` ; `scene.background` reste la couleur unie actuelle.
   Les tests existants doivent tourner avec `room` (défaut) sans changement.
3. **Imperfections.** Générer (script Node ou Python dans `tools/`, procédural, pas de téléchargement) deux
   textures 1024² en niveaux de gris : `smudge.png` (traces de doigts et voiles, faible contraste) et
   `dust.png` (points et fibres clairsemés). Les placer dans `assets/` et les copier dans `dist/` au build.
   Ne pas les brancher sur le matériau (Claude le fera) ; juste les rendre disponibles et documentées.
4. Test T41 : la scène dragon chargée en DRG2 a un attribut `uv` de même nombre de sommets que `position`,
   valeurs dans [0, 1] ; l'environnement `studio` se charge sans erreur et change l'image du verre (écart
   moyen > 1/255 sur la scène « boule »).

## Critères d'acceptation
- `npm test` : existants + T41 PASS.
- Licences des assets écrites dans le README (HDRI : CC0, URL Poly Haven ; dragon : inchangé).
