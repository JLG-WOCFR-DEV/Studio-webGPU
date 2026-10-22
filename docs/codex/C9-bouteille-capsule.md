# C9 — Bouteille et capsule procédurales (forme originale)

Branche : `codex/C9-bouteille`. Prérequis : C1. Périmètre : `src/studio/bottle.ts` (nouveau),
`src/lab/main.ts` (scène `bouteille`), `tools/tests.mjs`, `README.md`. Parallélisable avec C11, C16.

## Pourquoi
Toute la suite (liquide, givre, étiquette, bulles) s'appuie sur une bouteille avec des UV propres. Silhouette
**originale** (pas la bouteille de la référence ni aucune bouteille de marque existante).

## À faire
1. `createBottle(opts)` dans `src/studio/bottle.ts` → `{ glass: BufferGeometry, liquid: { fillHeight }, cap: BufferGeometry, profile: Vector2[] }`.
   - Profil 2D (rayon, hauteur) défini par une courbe (Catmull-Rom ou spline) : fond légèrement concave,
     corps cylindrique avec une ceinture de deux renflements doux, épaule, goulot droit, bague sous la capsule.
     Hauteur totale 0,25 m × `scale` (option, défaut 4 pour l'échelle du lab ≈ 1 m), rayon max ≈ 0,12 de la hauteur.
   - **Rééchantillonner le profil à longueur d'arc constante** avant `LatheGeometry` : `LatheGeometry` met
     `uv.y = j / (n-1)` (indice du point), donc des UV proportionnels à l'abscisse curviligne exigent des
     points équidistants le long du profil. 256 points de profil, 128 segments.
   - Verre **plein** (un seul volume fermé : le fond et l'ouverture sont fermés par le profil qui revient à
     l'axe) : le moteur traite un volume par groupe ; le liquide et l'air seront des milieux À L'INTÉRIEUR de
     ce volume (C10), pas des maillages séparés.
   - `uv.x` = angle / 2π (couture en u = 0/1 : sommets dupliqués, normal), `uv.y` = abscisse curviligne
     normalisée, du bas vers le haut. Exporter aussi `metersPerV` (longueur totale du profil).
2. Capsule : `LatheGeometry` d'un profil de capsule couronne (dessus légèrement bombé, jupe) ; jupe crantée
   par déplacement radial `r · (1 + a · cos(N·θ))` sur la hauteur de la jupe avec N = 21 crans et un évasement
   vers le bas. Matériau : `MeshPhysicalNodeMaterial` rouge (`#b3121b`), `metalness 0.6`, `roughness 0.28`,
   `clearcoat 1`, `clearcoatRoughness 0.05` (peinture sur métal vernie).
3. Scène `bouteille` dans le lab : bouteille en `GlassMaterial` (préréglage `clair`, `thicknessMode: 'measured'`)
   sur le socle existant, capsule opaque, ombres et caustiques actives ; caméra cadrée sur la bouteille entière.
4. Test T43 : UV de la bouteille dans [0, 1] ; abscisse curviligne : sur 20 paires de sommets voisins le long
   d'un même méridien, l'écart relatif `Δv · metersPerV / distance 3D` est < 5 % ; volume fermé (aucune arête
   frontière hors couture : compte des arêtes partagées par un seul triangle, en ignorant la couture u=0/1).
5. Capture `shots/bouteille-nue.png`.

## Critères d'acceptation
- T43 PASS, suite PASS, capture fournie. Rendu : bouteille transparente lisible, capsule crantée rouge brillante.
