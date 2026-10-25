# C19 — Typographie en cartes volantes (module `src/type/`)

Branche : `codex/C19-typo`. Prérequis : **C18 fusionné** (même `tools/build.mjs`, `src/bench/bench.ts`, `README.md`).
Périmètre : `src/type/` (nouveau dossier), `src/type/index.template.html` (nouveau), `src/render/pipeline.ts`
(deux étages optionnels uniquement), `tools/build.mjs` (nouvelle sortie `dist/type*.html`), `tools/tests.mjs`,
`tools/type-shot.mjs` (nouveau), `src/bench/bench.ts`, `README.md`, `assets/fonts/` (nouveau, police OFL).
Référence : `docs/ref/typo-planche-24.jpg` (24 images d'une vidéo de démonstration, une tous les 0,78 s).

## Pourquoi
Effet de typographie animée vu dans la référence : un texte se forme à partir de morceaux qui volent vers leur
place, se tordent le long de leur trajectoire et passent flous avec des franges colorées tant qu'ils sont hors
du plan de netteté. On le refait comme démonstration du pipeline d'image de C16 (profondeur de champ, TRAA),
avec deux étages en plus : flou de mouvement et aberration chromatique liée au flou.

## Analyse de la référence (à lire avant de coder)
- **Découpage** : le texte posé à plat est taillé en rectangles irréguliers à coupes droites (le « 2 » de 3,5 s
  coupé net, les pavés en escalier de « ALANDRIA », les lettres latines tranchées). Chaque morceau est une
  **carte plane sans épaisseur** qui porte sa fenêtre du texte. Vue fil de fer (7–9 s) : chaque carte est une
  grille d'environ 6 × 10 mailles, subdivisée pour pouvoir se courber.
- **Trajectoires** : les cartes partent des bords ou de tout près de la caméra (le « 0 » énorme et flou de
  3,8 s), tournent en volant (les traits fins de 2,4–2,8 s sont des cartes vues par la tranche) et se plient le
  long de leur courbe comme un ruban (les arcs blancs de 11,6 s). Arrivées décalées (« WOOAA » se remplit de
  gauche à droite). À l'arrivée, chaque carte est exactement à plat à sa place et le texte final est net.
- **Flou** : profondeur de champ, mise au point sur le plan du texte ; un peu de flou de mouvement sur les cartes
  rapides.
- **Aberration chromatique** : frange orangée d'un côté, violette de l'autre, **sur les morceaux flous
  seulement** (forte sur le « 2 » de 3,2 s, quasi nulle sur « 20 » posé à 4,6 s). Elle suit le flou, pas un
  décalage RVB uniforme de l'écran.
- L'éventail de 14 s (cartes autour d'un axe, vue des normales) est hors périmètre.

## À faire
1. **Texte en texture** (`src/type/glyphTexture.ts`) : rendu d'un bloc de texte (une ou plusieurs lignes,
   alignement, interlignage) dans un canvas 2D haute résolution (côté long 4096 px max), alpha conservé,
   mipmaps + anisotropie maximale. Police : une police **OFL** (avec son fichier de licence) dans
   `assets/fonts/`, chargée par `FontFace` ; pour `dist/type-artifact.html`, intégrée en base64 si < 200 Ko,
   sinon servie à côté comme `dragon.b64.txt`. Pas de nouvelle dépendance npm. Textes inventés (piège 7).
   Retourne la texture et le rectangle du texte en unités monde (largeur, hauteur, rapport d'aspect).
2. **Découpage** (`src/type/layout.ts`, CPU, pur et testable) : subdivision récursive du rectangle du texte en
   N rectangles irréguliers (coupes alternées ou au hasard, proportions bornées, pas de carte plus petite qu'un
   seuil réglable), graine déterministe. Sortie par carte : `uvRect` (vec4), centre et taille finaux dans le
   plan du texte, retard d'arrivée (selon une règle choisie : gauche → droite, centre → bords, hasard), graine.
   Les fenêtres couvrent le rectangle sans trou ni chevauchement.
3. **Cartes** (`src/type/TypeCards.ts`) : **un seul maillage**, une `InstancedBufferGeometry` (plan 8 × 8
   segments) avec attributs par instance, un `MeshBasicNodeMaterial` (ou `MeshStandardNodeMaterial` si un
   éclairage est voulu) en **test alpha** (`alphaTest`, pas de mélange : profondeur écrite, pas de tri, DoF et
   vitesse justes), double face. **Pas d'`instanceMatrix`** : tout le placement est fait dans `positionNode`.
   Trajectoire, entièrement dans le shader de sommets :
   - `t = ease(saturate((time − delay) / dur))` (ease réglable, défaut `easeOutExpo`), `time` en uniform
     `setGroup(renderGroup)` (piège 3) ;
   - courbe : Bézier cubique de `P0` (départ tiré de la graine : près de la caméra, hors axe, ou depuis un bord)
     à `P3` (position finale) ; `P1`, `P2` dérivés de la graine ; **tangente finale = axe x du plan du texte** ;
   - **flexion** : chaque sommet se place à son propre paramètre `t_v = t − x_local · k` (k réglable, borné
     pour que `t_v` reste dans [0, 1]) ; position = `B(t_v) + N(t_v) · y_local` avec un repère orthonormé tiré
     de la tangente et d'un vecteur haut de référence ; plus une torsion `roll · (1 − t)` autour de la tangente ;
   - à `t = 1`, la transformation doit être **exactement l'identité** (carte à plat, à sa place) : écrire le
     calcul pour que cela tienne au bit près (par ex. `mix(courbe, final, step(1, t))` sur la position finale),
     c'est la garantie du texte final net ;
   - forcer en `.toVar()` les valeurs partagées avant toute branche (piège 1) ; le détecteur C8 doit passer.
4. **Vitesse (point dur, vérifié dans three r186)** : `VelocityNode` compare `positionLocal` (déformée) à
   `positionPrevious`, qui vaut la géométrie brute ; seuls `Instance.js`, `Batch.js` et `Skinning.js` la
   corrigent. Sans correction, chaque carte a une vitesse fausse et énorme (traînées de TRAA, flou de mouvement
   faux). Dans le `positionNode`, réévaluer la même fonction de trajectoire à `time − dt` (uniform `prevTime`
   en `renderGroup`) et faire `positionPrevious.assign(...)`, comme `Instance.js` ligne 229.
5. **Pipeline** (`src/render/pipeline.ts`) : deux drapeaux de `ImageFlags`, **faux par défaut** et dans
   `IMAGE_FLAGS_OFF` :
   - `motionBlur` : `motionBlur(input, velocity, samples)` de three (`tsl/display/MotionBlur.js`), après la
     TRAA et avant la DoF ; uniform d'intensité (échelle de la vitesse) ;
   - `chroma` : aberration chromatique **pilotée par le flou**. Version attendue : décalage des canaux R et B le
     long de la direction radiale depuis le centre de l'écran, d'amplitude `k · |CoC|`, où le CoC est recalculé
     depuis `viewZ` avec les mêmes uniforms que la DoF (mise au point, focale), donc nulle sur le texte net.
     Après la DoF, avant le bloom. Si le rendu reste loin de la référence (frange d'un seul côté), décris-le
     dans le rapport au lieu d'écrire un nouveau flou de profondeur.
   Avec ces deux drapeaux à faux, le graphe et l'image du pipeline doivent rester identiques au bit près (T57,
   T58, T59 inchangés).
6. **Page démo** (`src/type/main.ts` + `index.template.html`) : plein écran, `ImagePipeline` avec TRAA, DoF
   (mise au point automatique sur la distance du plan du texte), flou de mouvement, aberration, bloom léger.
   Trois séquences en boucle, inspirées de la référence sans la copier (textes, polices et couleurs à nous) :
   - **A** : inscription en capitales à empattements sur plusieurs lignes, fond crème, encre bordeaux, cartes
     qui convergent du centre vers les bords ;
   - **B** : un grand nombre en chiffres gras, fond gris-bleu, cartes qui partent de tout près de la caméra
     (flou et franges forts), arrivée décalée ;
   - **C** : un mot gras blanc sur noir, cartes sur des arcs de cercle larges, flou de mouvement visible.
   Chaque séquence : assemblage (≈ 2,5 s), tenue (≈ 1 s), dispersion (la trajectoire inverse ou une autre
   courbe), fondu de fond vers la séquence suivante. Panneau discret : séquence, vitesse, nombre de cartes,
   flexion `k`, ouverture de la DoF, intensité du flou de mouvement et de l'aberration, **vues de mise au point**
   (fil de fer, couleur par instance avec `hash(instanceIndex)`, normales), pause et curseur de temps.
7. **Build** : `dist/type.html` (three local) et `dist/type-artifact.html` (CDN), sur le modèle du lab et de
   la page Studio.
8. **Banc** : configurations « typo : cartes seules », « + DoF + TRAA », « + flou de mouvement »,
   « + aberration », en 1440p et en 4K, séquence B figée en plein vol (temps fixé à mi-assemblage) puis animée.
9. **Captures** : `tools/type-shot.mjs` démarre son propre serveur et l'arrête par son handle (port par défaut
   5182) ; il produit `shots/type-planche.png` (les trois séquences à 25 %, 60 %, 100 % de l'assemblage, plus
   les trois vues de mise au point) et, en temps simulé, une vidéo de 20 s `shots/dbg-type-20s.webm` (ignorée
   par git).
10. **README** : section courte (principe, construction, ouverture, mesure, piège de la vitesse).

## Tests (numéros réservés T70 à T75, comparaisons dans la même page)
- **T70** (CPU) : découpage — pour 3 graines et N ∈ {20, 200, 800}, l'aire des fenêtres égale celle du
  rectangle à 1e-6 près, aucun chevauchement (test deux à deux sur grille), aucune carte sous le seuil, même
  sortie pour la même graine.
- **T71** : texte assemblé ≡ plan unique — à `t = 1` pour toutes les cartes, pipeline coupé, l'image des cartes
  est identique à celle d'un plan unique texturé avec tout le texte rendu dans la même page (écart max < 1/255
  hors des bords de cartes ; rapporte l'écart max sur les bords).
- **T72** : vitesse au repos — à `t = 1` et `prevTime = time`, la cible de vitesse de la MRT est nulle partout
  sur les cartes (|v| < 1e-5) ; en plein vol, elle est non nulle et **doit redevenir fausse et énorme** si la
  correction de `positionPrevious` est retirée (vérifie-le et rapporte les deux mesures).
- **T73** : flexion — en plein vol avec `k > 0`, les sommets d'une même carte ne sont plus coplanaires (écart au
  plan moyen > seuil) ; avec `k = 0` et `roll = 0`, ils le sont.
- **T74** : aberration liée au flou — séquence B en plein vol, DoF active : l'écart entre canaux R et B est
  fort sur une carte proche de la caméra et < 2/255 sur une carte déjà posée dans le plan net.
- **T75** : drapeaux coupés ≡ pipeline actuel — `motionBlur` et `chroma` à faux : image identique au bit près
  à celle du graphe construit sans ces étages (variante compilée dans la même page, pas d'empreinte figée).

## Coûts (mesure par Claude dans Chrome, 1440p, scène B en plein vol, 500 cartes)
| Poste | Budget |
|---|---|
| Cartes (500 × 81 sommets, test alpha) | ≤ 0,3 ms |
| Flou de mouvement (16 échantillons) | ≤ 0,4 ms |
| Aberration liée au flou | ≤ 0,15 ms |
| Frame complète de la page (TRAA + DoF + flou + aberration + bloom) | ≤ 3 ms |

## Critères d'acceptation
Tests PASS (suite complète en SwiftShader et avec `PW_GPU=1`), `npx tsc -p .` sans erreur, détecteur C8 vert ;
60 i/s en 4K sur la machine de référence (mesure par Claude) ; planche et vidéo pour comparaison côte à côte
avec `docs/ref/typo-planche-24.jpg`.
