# C15 — Flaque et socle mouillé

Branche : `codex/C15-flaque`. Prérequis : C11 (socle), C12 (événement `onDripEnd`). Périmètre :
`src/studio/stage.ts`, `src/lab/main.ts`, `tools/tests.mjs`. Parallélisable avec C13, C14, C16.

## À faire
1. Masque de mouillage du socle (texture 512², espace UV du socle) : anneau autour de la base de la bouteille,
   bord irrégulier (bruit), rayon qui croît avec le nombre de coulures arrivées en bas (`onDripEnd`) et sèche
   lentement ; gouttelettes éparses autour (Voronoï, comme les microgouttes de `WetGlass`).
2. Matériau du socle : dans la zone mouillée, rugosité 0,04, albédo ×0,6, clearcoat 1 ; relief des
   gouttelettes en normale (pente réelle, comme `src/glass/surface.ts`).
3. Le disque de rétroéclairage (C11) éclaire la flaque : vérifier que le bord de la flaque attrape la lumière.
4. Test T56 : le rayon de la flaque augmente après 10 coulures ; la rugosité moyenne de la zone mouillée est
   < 0,1 ; aucun effet hors de l'anneau.
5. Capture `shots/bouteille-flaque.png` (référence : images 1 et 5).
