# Lampe à pétrole et fumée simulée (29 novembre 2026)

Le point de départ est l'exemple « censer » de [typegpu-kit](https://docs.swmansion.com/typegpu-kit/examples/censer/)
(Software Mansion) : une fumée simulée sur grille, éclairée et rendue en temps réel. La source de l'exemple est publiée,
mais pas sa licence, que je n'ai trouvée ni sur la page ni dans un dépôt. Le code est donc réécrit à partir des méthodes
publiées, sans rien reprendre de l'exemple :
- Stam 1999, « Stable Fluids » ;
- Fedkiw, Stam et Jensen 2001, confinement des tourbillons ;
- GPU Gems 3, chapitre 30 ;
- Selle et al. 2008, advection MacCormack.

La scène est une petite lampe de table. Sa mèche est un peu haute, donc elle fume. Toutes les mesures ont été faites
sur RTX 4080, Chrome (DXC), three r188dev `084ec0644`.

```
?objet=lampe-petrole            # catégorie « Objets du lab »
?fumee=0…400  ?flamme=0…200     # en %, aussi dans le tiroir de l'objet
node tools/build-fumee.mjs      # page isolée dist/studio-fumee.html
```

## La lampe (`src/studio/oilLamp.ts`)

- **Pièces** (dimensions réelles, échelle du studio × 4) :
  - pied et réservoir en laiton, d'un seul tour, avec col et bec ;
  - galerie qui tient le verre ;
  - molette et mèche plate ;
  - hauteur totale : 33 cm.
- **Verre de lampe** : c'est le verre de la scène. La paroi est un tour fermé de 1,6 mm, avec bords arrondis et un
  bulbe de 8 cm. Il réfracte et reflète, avec sortie exacte et dispersion. Il porte aussi les caustiques du soleil sur
  le plateau.
- **Flamme** : une goutte large dans le plan de la mèche, bleue à la base, jaune orangé au corps. Elle est additive et
  n'existe que dans les captures du verre (`BACKDROP_ONLY_LAYER`), donc on la voit toujours réfractée à travers lui. Elle
  vacille par sa forme, son inclinaison et son éclat.
- **Lumière** : ponctuelle, chaude, sans ombre, au centre de la flamme. Elle vacille avec elle, éclaire le laiton et le
  plateau, et éclaire aussi la fumée.
- **Cadre** : fond sombre et chaud, plateau en bois. La caméra est plus loin et vise plus haut que pour les autres objets,
  pour garder le panache dans l'image.

## La fumée (`src/studio/smoke.ts`, `smoke.wgsl.ts`)

C'est du compute WGSL sur le GPUDevice de three, comme l'étage sdfgi. La simulation se fait dans une boîte alignée sur les
axes, posée sur le haut du verre : 12 × 24 × 12 cm réels, soit 0,48 × 0,96 × 0,48 unité.

- **Grilles :**
  - grossière, 40 × 80 × 40 cellules de 3 mm : vitesse et chaleur ;
  - fine, 80 × 160 × 80 : fumée, ce qui garde les volutes fines sans calculer la pression à cette résolution ;
  - mémoire GPU : 28 Mo.
- **Pas fixe de 1/60 s**, au plus trois par image, en temps simulé de la page (donc figé sous `noloop`). Chaque pas :
  1. advection semi-lagrangienne de la vitesse et de la chaleur, avec remontée RK2 ;
  2. traînée, et éponge sur les côtés. Le haut reste libre : amortie, la fumée s'y entassait en plafond plat ;
  3. jet d'air chaud à la sortie du verre, avec un léger balancement et un bruit qui sèment les tourbillons ;
  4. rotationnel, puis confinement des tourbillons ε h (N × ω) et flottabilité (chaleur moins poids de la suie) ;
  5. divergence, puis pression par Gauss-Seidel rouge-noir sur-relaxé (24 paires, ω = 1,2). La pression repart de celle
     du pas d'avant. Bords ouverts : pression nulle hors de la boîte ;
  6. projection ;
  7. fumée sur la grille fine : advection MacCormack bornée aux huit voisins du point remonté (aucun nouvel extremum),
     décroissance, dissipation sur le dernier tiers de la boîte, puis émission de suie. Le filet de suie est plus étroit
     que le jet et sort par bouffées lentes.
- **Lumière, une fois par image** (grille grossière) : on calcule la transmittance de chaque cellule vers le soleil, vers
  la flamme et vers le haut (ambiance), par marche dans la fumée fine. Le volume rgba16f lu par le rendu contient la
  fumée, plus les trois transmittances interpolées.
- **Rendu** : une boîte vue par ses faces arrière, ce qui permet à la caméra d'y entrer. Son matériau TSL marche le long
  du rayon de vue, avec un pas d'une cellule fine et demie.
  - Départ décalé par pixel et par image : la TRAA lisse le grain.
  - Diffusion à deux lobes de Henyey-Greenstein (g = 0,75 et 0,2), qui fait briller la fumée en contre-jour.
  - Albédo de la suie : 0,7.
  - Fondu aux parois et au plafond : la boîte ne se devine pas.
  - Mélange prémultiplié, sans écriture de profondeur.
  - Couche de la poussière : vue par la caméra et par les captures du verre, pas par les caméras des caustiques ni par
    la carte d'ombre.
- **Réglages** (tiroir de l'objet) :
  - « Fumée » : émission de suie, de 0 à 400 % ;
  - « Flamme » : éclat de la flamme et de sa lumière, de 0 à 200 % ;
  - « Air au calme » : remet le fluide à zéro.
- **Veille du rendu** : jamais en veille tant que la lampe est dans la scène, puisque la fumée bouge toujours.
- **GPU modeste** : grilles de moitié (20 × 40 × 20, puis 40 × 80 × 40) et 16 paires de pression.

## Coût

Compteur GPU du Studio en 1080p, médiane sur 8 s, chorégraphie en cours :

| | GPU |
|---|---:|
| Scène complète | 3,0 ms |
| Fumée cachée | 2,9 ms |

Un pas de simulation avec la lumière prend environ 0,5 ms : temps de file mesuré sur 20 mises à jour, en même temps
que le rendu. Le compteur ne le voit pas, car il ne mesure que les passes de three. Démarrage de la page : 4,4 s,
dans la moyenne des objets du lab.

## Limites connues

- **Fumée et profondeur :** la fumée ne lit pas la profondeur de la scène. Rien d'opaque ne doit entrer dans la boîte ;
  elle commence 1 mm au-dessus du verre.
- **Fumée et lumière :**
  - la fumée ne porte pas d'ombre ;
  - la flamme éclaire la fumée sans tenir compte du verre de lampe ;
  - l'ambiance est une couleur fixe (pas l'environnement).
- **Lanceurs de rayons** (Mutracer, Three GPU) : ils voient la lampe et son verre, pas la flamme ni la fumée.
- **Bas du bulbe :** un semis de points sombres et dorés y apparaît, là où le bas du verre se voit à travers la galerie.
  La sortie exacte du rayon y bascule d'un pixel à l'autre. Un premier pas de marche tiré au hasard n'y change rien ; je
  ne l'ai pas gardé. L'ancien modèle, sans sortie exacte, fait bien pire ici : il étale la flamme en une grande lueur.
- **Boîte fixe :** elle suit la position de la lampe, pas sa rotation. Le verre est de révolution, la rotation n'y change
  rien.

## Correction en passant

La passe de la face arrière la plus lointaine (sortie exacte, commit 79939fa) avait pris le calque 28, celui de la
poussière et des faisceaux du prisme (`DUST_LAYER`). Ceux-ci s'y seraient dessinés. Elle passe au calque 26, le seul
libre (27 : miroir du support ; 29 et 30 : déjà pris).

## Vérifications

- `tsc` : 0 erreur.
- Essai rapide (`smoke-studio`, page isolée) : bouteille, lampe, prisme, boule, bière blonde, raisin noir et Lady
  Million. 0 erreur.
- Suites sur le vrai GPU : `tests-r188`, `tests-startup`, `tests-interface` et `tests-veille` passent toutes.
