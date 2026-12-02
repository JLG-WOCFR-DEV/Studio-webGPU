# Studio : chargement, veille du GPU, interface (28 novembre 2026)

Suite de l'audit du 28 novembre (après l'intégration de Bloom 8 passes, SSR Newton, XeGTAO, MotionBlur par tuiles et
RectAreaLightShadow). Mesures sur RTX 4080, Chrome (DXC), three r188dev `084ec0644`.

## Chargement

| | Avant | Après |
|---|---:|---:|
| `dist/studio.js` (page locale) | 3,83 Mo, intégré au HTML | 1,95 Mo, fichier externe `studio.js?v=<empreinte>` |
| `dist/studio-artifact.html` | 4,0 Mo | 1,1 Mo (bundle minifié intégré) |
| Textiles (satin, soie) | 32,3 Mo | 22,2 Mo (WebP) |
| Scans de fruits | 22,2 Mo | 15,7 Mo (WebP, `EXT_texture_webp`) |
| Artefact assemblé | 106 Mo, 638 fichiers | 75,8 Mo, 640 fichiers |
| Requêtes vers Google Fonts au démarrage | 2 | 0 |

- **Données générées hors du bundle** : drapés de satin (`satin-mesh`, `satin-rose-mesh`) et lettrages des lunettes
  (`eyewear-marks`) sont écrits par `tools/build.mjs` dans `dist/data/*.json` depuis les modules `*.generated.ts` (retrait des
  types de Node), et lus à la demande : `prepareSatin(decor)` (main.ts, avec `prepareStagerTextile`) et
  `prepareEyewearMarks()` (objects.ts, avant la première paire). Les outils Node (`check-satin*.mjs`, `export-eyewear.mjs`)
  passent les données par `provideSatinData` / `provideEyewearMarks`.
- **Script externe** pour `dist/studio.html` (cache HTTP propre, versionné par empreinte). Les autres pages construites à
  part (`build-fruits.mjs`, `studio-advanced`) ne changent pas.
- **Polices de l'interface** (Archivo variable, IBM Plex Mono 400/500, latin + latin étendu) servies depuis
  `dist/ui-fonts/` (Fontsource, OFL), latin préchargé. Les polices d'étiquette choisies dans l'éditeur restent chargées à
  la demande depuis Google Fonts (`layers.ts`).
- **Textures** : `tools/compress-textures.py` (WebP sans perte pour les normales et cartes de surface, trop bruitées pour
  une compression avec perte ; avec perte pour l'anisotropie, quasi constante). Repli PNG/JPEG automatique.
  `assemble-artifact.mjs` n'envoie plus les PNG doublés d'un WebP ni le glTF JPEG d'origine, et supprime les `.bin` après
  la boucle (le citron partage un `.bin` entre deux glTF).
- **Barre de progression** du démarrage : trois étapes réelles (WebGPU, scène, shaders), chacune pondérée par sa durée à
  la visite précédente (`localStorage`).

Non fait, volontairement :
- **Affichage progressif** (première image avant la compilation des étages coûteux) : il déplacerait des compilations
  après l'ouverture, donc des saccades pendant l'usage, à l'inverse du choix « chargement plus long, usage fluide ».
- **Découpage du bundle en morceaux** (`esbuild --splitting`) : le gain restant est faible une fois les données sorties,
  et l'artefact (page unique, envois limités) comme les pages construites à part devraient tous gérer des morceaux.
- **KTX2/Basis** : aucun encodeur disponible sur la machine ; WebP réduit le téléchargement, pas la mémoire vidéo (une
  seule paire de cartes textiles 2K est chargée à la fois, ≈ 90 Mo).

## GPU et consommation

- **Mise en veille du rendu** (`src/studio/idle.ts`) : vue fixe, scène calme (`bs.quiet()` : ni bulles, ni mousse, ni
  coulures, ni flaque, ni poussière, ni décor animé) et aucun geste depuis 3 s → plus aucun rendu, le canevas garde la
  dernière image (TRAA et caustiques ont convergé). Réveil au premier geste (pointeur, molette, clavier, réglage,
  redimensionnement) ou dès qu'un sous-système bouge. Le temps simulé continue : la chorégraphie reprend (et réveille la
  page) à la fin de sa suspension, comme avant. Compteur : « 0 i/s · veille ». `?veille=0` la coupe. La bouteille
  pétillante par défaut ne dort jamais (bulles) ; fruits, lunettes, objets, éditeur d'étiquette, caméra libre au repos
  s'endorment. Un onglet caché était déjà en pause (requestAnimationFrame).
- **Compteur enrichi** : temps GPU de l'image (une mesure sur 30, ou sur 3 sous la résolution automatique) et échelle de
  rendu quand elle n'est pas 100 %, sans ouvrir Graphismes.
- **Profil de départ** (`src/render/gpuTier.ts`) : GPU modeste (mobile, Intel intégré, Qualcomm/ARM, adaptateur logiciel)
  → Équilibré et résolution automatique dès la compilation (aucune recompilation). Puis vérification de la cadence sur
  120 images : sous 33 i/s en Élevé ou Cinéma, un cran plus bas une seule fois, avec un bouton « Rétablir ». Jamais en
  navigateur piloté (tests), ni si l'adresse donne `?qualite=` ou si l'utilisateur a choisi un préréglage.
- **Caustiques des scènes qui n'en ont jamais** (fruits, canette sans bac, lettrage) : cartes de 4 px au lieu de 1024
  (≈ 160 Mo de mémoire vidéo rendus, 650 Mo en haute définition). Le volet affiche la mémoire réelle.

## Interface

- **Annuler / Rétablir** (`src/studio/history.ts`) : Ctrl+Z, Ctrl+Y ou Ctrl+Maj+Z, boutons du menu du compteur. Les
  contrôles (curseurs, cases, listes, couleurs, groupes radio des panneaux) sont photographiés au début et à la fin de
  chaque geste ; annuler réécrit les valeurs en émettant les mêmes événements qu'un geste, donc par les gestionnaires
  existants. Les calques de l'étiquette ont leur propre entrée (frappes rapprochées fusionnées). Hors historique
  (`data-history="off"`) : objet, modèle, décor, moteur et ombres haute définition (rechargent la page), options
  d'affichage.
- **Looks** (section du volet Graphismes) : enregistrer, appliquer, supprimer, exporter en JSON, importer, copier un lien
  `#look=…` (compressé, appliqué au chargement). Appliquer un look est une entrée d'historique.
- **Palette de commandes** (Ctrl+K, `src/studio/palette.ts`) : actions, volets, looks, qualité, décors, objets, modèles,
  objectifs et tous les réglages présents dans la scène (« aller au réglage » ouvre son volet et lui donne le focus).
  Recherche sans accents ni casse, mots dans le désordre.
- **Aide des raccourcis** (touche « ? »).
- **Rideau A/B** (touche B, ou menu du compteur ; `src/studio/compare.ts`) : A figée au clic, B en direct ; poignée au
  pointeur ou aux flèches ; chorégraphie suspendue tant qu'il est ouvert. Marche aussi entre temps réel et lancer de
  rayons.
- **Messages brefs** (`src/studio/toast.ts`) : annulé, rétabli, look appliqué, qualité adaptée.

## Rendu

- [ ] **Améliorer le TAAU du Studio.** Comparer notre reconstruction temporelle à la référence à résolution interne identique. Mesurer le temps GPU, les traînées au passage d’un objet et la stabilité des détails fins pendant une orbite, notamment sur le verre et les filaments lumineux. [Référence Three Advanced Techniques](https://three-advanced-techniques.com/rendering/taau/)

- **Bokeh à couches avant / arrière séparées** (`src/render/lens.ts`, `?bokehsplit=0/1`, actif par défaut ;
  `BOKEH_SPLIT_DEFAULT`, lens.ts:33) : l'avant-plan est « devant le plan net et devant le pixel », CoC exacte en demi-
  résolution, couleur des points flous pondérée seule, bord intérieur de l'avant-plan translucide. Plus de franges autour
  des branches de lunettes nettes ni de halo sombre autour des tiges. +0,78 ms en 1080p, +0,33 ms en 720p (lunettes,
  85 mm f/1.8). Interrupteur dans « Réglages de l'objectif ». Gardé par défaut, sauf sur un GPU modeste (main.ts,
  avant la préparation : ancienne collecte, sans recompilation) ; `?bokehsplit=1` le force.
- **Reflets à parallaxe corrigée** (`src/render/parallaxEnv.ts`, `?parallaxenv=0/1`, actif par défaut) : boîte du
  cyclorama resserrée sur les boîtes à lumière, appliquée aux reflets des objets seulement (ni décor, ni socle, ni
  environnement des lunettes). Coût non mesurable.
- **Photoélasticité** (`src/render/photoelastic.ts`, `?photoelastic=1`, désactivée par défaut) : franges de Michel-Lévy
  (16 longueurs d'onde) entre rétroéclairage polarisé et filtre polarisant de l'objectif, retard = carte de contraintes
  procédurale × épaisseur traversée ; polariscope circulaire ou plan. +0,25 ms active. Carte plausible, pas un calcul
  mécanique.
- **Éclairage indirect SDF** (`src/gi/sdfGI.ts`, portage des passes WGSL de Fast-SDF-AO sur le GPUDevice de three,
  `?sdfgi=1` ou interrupteur du panneau Moteur, désactivé par défaut) : volume de 80×54×80 sondes au pas de 10 cm,
  SDF non signée de 5 cm, SDF propre de l'objet posé (plateau et manipulation sans recuisson), éclairage direct de toutes
  les lumières, rebonds multiples, harmoniques L1 ; injecté par `getGI` sur l'indirect diffus seulement, lecture sans
  sampler. Cuisson 0,3–0,4 s, +0,12 ms convergé, 64 Mo. Sur `chaux` à sources égales : 36,6 dB contre la lightmap. Pas
  encore un remplaçant de la lightmap (sondes trop grossières pour le contact fruit contre fruit, pas d'IBL réinjecté,
  testé sur trois scènes). Captures : `bench/sdfgi/`.
- Corrigé au passage : `pipeline.ts` invalide désormais le contexte en cache de la passe de scène (activer XeGTAO, les
  ombres de contact ou sdfgi à chaud restait sans effet) ; l'option `shadowMapSize` de RectAreaLightShadow, mal nommée et
  donc ignorée, devient `mapSize: 1024` (la valeur réellement mesurée) ; quatre erreurs de typage de l'intégration.

## Code

`main.ts` n'est pas découpé : plusieurs sessions le modifient en même temps et un déplacement massif effacerait leurs
modifications en cours. Les nouveautés vivent dans six modules (`idle`, `history`, `palette`, `compare`, `toast`,
`render/gpuTier`) ; `main.ts` ne garde que le branchement.

## Vérifications

- Suites sur le vrai GPU : `tests-r188` PASS, `tests-upscale` 7/7, `tests-startup` PASS, `tests-eyewear` 8/8,
  `tests-gestes` 17/17 (adapté à la confirmation en deux temps du bouton de remise à zéro, ajoutée par une autre session),
  nouvelles `tests-veille` et `tests-interface` (`npm run test:veille`, `npm run test:interface`).
- `tools/smoke-studio.mjs` : bouteille, satin, satin rose, soie, lunettes, fruits, `?sdfgi=1`, `?photoelastic=1`, en
  local et dans l'artefact assemblé, 0 erreur. `tsc` : 0 erreur.

## Problèmes connus, hors de ces changements

- Page lunettes : toute reconfiguration du pipeline à chaud (aberration chromatique, bokeh) assombrit les verres.
- Lightmap sur `fruit-scans` : plus de 16 samplers (cyclorama noir, erreurs WebGPU), avec ou sans sdfgi.

## Publication

Artefact republié le 28 novembre 2026 (versions 5 et 6 : la page et tout sauf les textiles, puis les textiles WebP).
Les anciens PNG des textiles et les glTF JPEG des fruits sont retirés ; `tracers/` n'est toujours pas envoyé (lancer de
rayons absent en ligne, comme avant). Dans l'artefact, l'export JSON d'un look ne télécharge rien (comme les captures
PNG/EXR) : copier le lien `#look=…` à la place.
