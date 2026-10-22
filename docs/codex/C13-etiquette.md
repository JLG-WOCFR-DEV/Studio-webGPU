# C13 — Étiquette imprimée sur le verre (marque inventée), sous la condensation

Branche : `codex/C13-etiquette`. Prérequis : **C12 fusionné** (même fichier `src/glass/surface.ts`).
Périmètre : `src/studio/label.ts` (nouveau), `src/glass/surface.ts`, `src/glass/GlassMaterial.ts`,
`src/lab/main.ts`, `tools/tests.mjs`, `README.md`.

## Pourquoi
La référence a une impression blanche directement sur le verre (logo, mentions, code-barres), recouverte
par la condensation. Nous : **marque inventée** (par ex. « LUMEN — boisson pétillante »), aucun logo existant.

## À faire
1. `createLabelTexture(opts)` : `CanvasTexture` 2048×1024 (alpha = encre) générée à la volée : nom de marque
   en grande cursive (police système), une ligne de slogan, un bloc de mentions en petits caractères (texte
   inventé), un code-barres (barres aléatoires), un filet. Placement en UV de la bouteille : u ∈ [0,30, 0,70]
   (face caméra), v sur la ceinture du corps ; pas de répétition par la couture.
2. **Composition des couches dans `GlassMaterial`** : aujourd'hui `setSurface` pose `normalNode`,
   `roughnessNode`, `transmissionNode`. Refactoriser en une seule fonction de reconstruction qui compose :
   - transmission = base × (1 − buée × opacité) × (1 − encre) ;
   - rugosité = max(base, buée × r_buée, encre × 0,45) ;
   - couleur diffuse = mélange vers le blanc d'encre là où encre > 0 (l'encre est diffuse et opaque) ;
   - hauteur pour la normale = hauteur d'eau + relief d'encre (encre floutée × 0,05 mm).
   API : `setDecal(texture | null, opts)` en plus de `setSurface`. Les deux absents → graphe v2.6 au bit près.
3. La condensation passe AU-DESSUS de l'encre : les gouttes et le givre la recouvrent (normale d'eau
   appliquée partout) ; la buée voile légèrement l'encre.
4. Tests : T52 décalque absent ≡ v2.6 au bit près ; T53 sur un pixel d'encre, la transmission (debugView 3)
   < 0,1 et la luminance > celle d'un pixel de verre voisin (fond sombre derrière) ; T54 avec givre 0,8, le
   contraste encre/verre baisse mais reste > 1,5.
5. Capture `shots/bouteille-etiquette.png`.

## Critères d'acceptation
Comparer à l'image 4 de la planche (mise en page : grand nom, petites mentions, code-barres), avec notre
marque inventée.
