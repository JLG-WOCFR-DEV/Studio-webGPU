# Verre : sortie exacte du rayon et dispersion spectrale (29 novembre 2026)

Suite de la comparaison avec [jeantimex/glass](https://github.com/jeantimex/glass) (analyses de Codex et de Gemini Neon dans le
fil). Leur avance tenait à un point : le rayon ressort vraiment de l'objet (seconde réfraction, réflexion totale), puis il
est suivi dans le décor (`traceGlass`, `lookThrough`). Notre transmission décalait le rayon réfracté à l'entrée d'une
épaisseur, puis lisait l'image des faces arrière, qui porte leur propre réfraction calculée comme une entrée. Sur un objet
plein, cela donne une loupe, jamais l'image renversée d'une lentille boule. Mesures sur RTX 4080, Chrome (DXC), three r188dev
`084ec0644`.

## Banc « mire » (`tools/bench-refraction.mjs`)

Le banc compare le temps réel à Mutracer : 1 024 échantillons, sans débruitage, 16 rebonds, caméra de départ fixe (`noloop`).
- **Mire :** un plan à damier texturé (24 cases, lignes rouges toutes les 4), posé derrière les verres. Mutracer ne reprend
  pas les motifs procéduraux du décor, mais il convertit ce matériau standard tel quel.
- **Isolement :** sol, socle, cyclorama et capsules sont masqués. Les deux moteurs ne rendent pas le sol et le socle vernis
  de la même façon, et une lentille les montre renversés. Les contenus vus seulement à travers le verre (parfum, pompe)
  restent visibles.
- **Profondeur de champ :** coupée (Mutracer n'en a pas ici).
- **Mesure :** dans la silhouette du verre seulement (masque rendu à part), après un recalage linéaire des tons par canal,
  ajusté sur la mire vue directement. Il reste l'écart dû à la réfraction.
- **Sorties :** une planche par scène, `bench/refraction/<version>/planche-<scène>.png` (référence, variantes, écarts ×4),
  et `results.json`.

```
node tools/build-refraction.mjs            # page isolée dist/studio-refraction.html
PORT=5481 PW_GPU=1 PW_CHROMIUM=<chrome.exe> node tools/bench-refraction.mjs [--ref] [scène…]
```

## Ce qui change (`src/glass/glassOptics.ts`, `transmissionNodes.ts`)

1. **Point de sortie.**
   - **Verre plein :** la passe arrière écrit désormais, en plus de la distance de la face arrière, sa normale
     géométrique (octaèdre, canaux b et a de son attache de profondeur, inutilisés jusque-là). Les faces avant réfractent
     le rayon de vue (air → verre), puis cherchent sa sortie : on projette le point courant à l'écran, on lit la face
     arrière vue à ce pixel et on la ramène sur le rayon réfracté. Trois passes suffisent.
   - **Verre à milieu (bouteille remplie) :** la face arrière la plus proche est la paroi intérieure avant. Une passe de
     plus rend la face arrière la plus lointaine, c'est-à-dire la paroi extérieure du fond (profondeur inversée, seul le
     maillage du verre, distance et normale). Les deux réfractions prennent l'indice effectif du milieu (liquide sous la
     ligne de remplissage, air au-dessus) : les parois minces et presque parallèles dévient peu. Cette passe ne tourne
     que si la sortie exacte est active et que le verre a un milieu. Elle est compilée d'avance (pas de saccade au
     premier usage).
2. **Seconde réfraction ou réflexion totale.** À la sortie (verre → air, normale de la face arrière), Fresnel diélectrique
   exact. Au-delà de l'angle limite, le rayon est réfléchi en totalité.
3. **Rayon suivi dans le décor.** Le rayon sorti marche dans la capture du décor sans verre, contre ses distances : 18 pas
   géométriques, puis 5 de dichotomie. Un point du décor plus proche que la face avant est devant le verre (une capsule
   vue en plongée) : il est ignoré. Sortie exacte active, les faces avant lisent cette capture au lieu de la passe arrière.
   Le BackdropManager rebranche la même texture : pas de sampler en plus, car les scènes de fruits sont déjà à la limite
   de 16 par étage.
4. **Dispersion spectrale.** Trois longueurs d'onde sont tirées par pixel et par image, dans trois bandes (400–490, 490–580,
   580–700 nm). Leurs indices suivent la loi de Cauchy au nombre d'Abbe du réglage. Les couleurs sont pondérées par CIE
   1931 (ajustement de Wyman, Sloan et Shirley), ramenée en sRGB linéaire et renormalisée à chaque image : un fond
   uniforme reste exactement blanc. La TRAA accumule un arc-en-ciel continu, pour les trois lectures d'avant.

**Réglages :** volet Moteur, section Verre (« Sortie exacte du rayon », « Dispersion spectrale ») ; dans l'adresse,
`?sortie=0/1` et `?spectre=0/1`.

**Défauts :**
- **Studio :** les deux options sont actives. La sortie exacte est coupée sur un GPU modeste.
- **Banc de verre (Lab) :** il garde l'ancien modèle, ses tests comparent au bit près.

## Résultats

Dans la silhouette du verre, en dB (plus haut = plus proche de Mutracer) :

| Scène | Actuel | Sortie exacte | + spectral |
|---|---:|---:|---:|
| Boule | 8,8 | 13,9 | 13,5 |
| Nœud | 8,6 | 12,9 | 12,8 |
| Dragon | 10,4 | 13,0 | 13,0 |
| Prisme | 8,3 | 9,9 | 9,9 |
| CEDEA (pleine d'eau) | 8,7 | 12,8 | 12,7 |
| Lady Million | 8,9 | 9,3 | 9,2 |
| Bouteille par défaut | 11,9 | 12,0 | 12,0 |
| Bière blonde | 8,3 | 8,5 | 8,5 |
| Boule, dispersion forte (Abbe 10) | 9,0 | 13,2 | 13,3 |
| Prisme, dispersion forte | 8,3 | 9,9 | 9,9 |

Les valeurs absolues restent basses. Elles comprennent aussi les reflets, l'éclairage de la mire et le bruit de la
référence ; c'est l'écart entre variantes qui compte.

**Ce que montrent les planches :**
- **Boule :** la mire renversée et rapetissée de la lentille boule, aux mêmes endroits que dans Mutracer. Avant, c'était une
  simple loupe.
- **Nœud :** le motif fin du damier dans les tubes.
- **CEDEA :** la bouteille pleine agit comme une lentille cylindrique ; elle resserre maintenant la mire en bandes verticales.
- **Bière :** le pied et la tige, en verre plein, sont nets et rapetissent la mire.
- **Spectral :** les franges deviennent jaune-orangé et bleu-violet, fondues comme dans la référence. Avec trois indices
  fixes, c'étaient des images cyan et rouges séparées. Le chiffre ne bouge pas, l'image si.

**Coût**, compteur GPU du Studio en 1080p (médiane sur 12 s, chorégraphie en cours) :

| Scène | Ancien modèle | Sortie exacte + spectral |
|---|---:|---:|
| Boule | 4,0 ms | 4,3 ms |
| Nœud | 6,0 ms | 6,3 ms |
| CEDEA | 3,6 ms | 3,6 ms |
| Bouteille par défaut | 3,5 ms | 3,7 ms |

Démarrage inchangé, à la variance près.

## Limites connues

- **Réflexion totale interne :** un seul rebond. Le rayon réfléchi est suivi dans le décor sans nouvelle réfraction (pas de
  second point de sortie). Les arêtes d'un prisme ou d'un flacon taillé restent approchées.
- **Bouteilles :**
  - parois minces ignorées ;
  - réfraction à la surface du liquide non modélisée (indice effectif par la fraction de liquide) ;
  - talon épais compté comme de l'air, heuristique héritée du milieu composite.
- **Rayon sorti de l'image :** repli sur le bord de la capture (pas d'environnement).
- **Passe arrière :** sortie exacte active, elle rend encore sa couleur, devenue inutile. Une économie est possible.
- **Écarts de la référence, sans lien avec la réfraction :**
  - Lady Million : le parfum doré remplit toute la cavité dans Mutracer, alors que le temps réel le rend comme une petite
    gemme au centre (modèle du liquide de `lady.ts`) ;
  - Mutracer rend le verre à bière vide.

## Vérifications

- `tsc` : 0 erreur.
- Suites sur le vrai GPU, version finale. Toutes passent :
  - `tests-r188`, `tests-startup` ;
  - `tests-cedea` 6/6, `tests-cedea-softbox` ;
  - `tests-eyewear` 8/8, `tests-gestes` 17/17 ;
  - `tests-interface` 8/8, `tests-veille`.
- Banc de verre (`tests.mjs`) : 86 réussis, 2 échecs, tous deux antérieurs à ce travail.
  - **T9 :** compteur de textures à −1 ; il échouait déjà dans les résultats commités.
  - **S6 :** givre des bières, des parfums et de Lady Million (déjà là). Il signale aussi 17 samplers sur les fruits
    après les préréglages Cinéma et Élevé et le mode appareil photo. L'erreur porte sur un matériau des fruits
    (`MeshPhysicalNodeMaterial`). La page d'avant ce travail la produit à l'identique, avec et sans sortie exacte.
- La première version ajoutait un sampler au verre et faisait dépasser les fruits dès leur ouverture. C'est corrigé
  (rebranchement de la texture de fond).
- Tests E3 à E10 : ils plantaient sous Node sur `renderer.backend.device` (`pipeline.ts`, commit 223f470). La lecture est
  protégée ; ils passent.
- Essai rapide (`smoke-studio`) sur la bouteille, la bière, la boule et les fruits : 0 erreur.
- Banc final : `bench/refraction/v3/` (planches et `results.json`).
