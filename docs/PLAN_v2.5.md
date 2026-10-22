# PLAN v2.5 — r186, contenu hors écran par VXGI, pipeline temporel, volume dans le verre

Base : `glass-lab` v2.4 (commit `5dad388`), three 0.185.1, 23/23 tests + T18–T20 (GI), banc v2.4 mesuré
sur RTX 40 / Chrome Windows. Cible : three **0.186.1** (dernier patch r186, 24/09/2026).

## 0. Verdict et ordre

| Phase | Contenu | Gain | Risque | Exécutant | Effort |
|---|---|---|---|---|---|
| 0 | Harnais portable, scripts npm | prérequis Codex | nul | Codex (C0) | 1 h |
| 1 | Migration r186 | prérequis de tout | **moyen** : le modèle d'éclairage a changé | Codex (C1, mécanique) + Claude (audit) | ½ j |
| 2 | Petites choses r186 | qualité, mémoire | faible | Codex (C2–C4) | ½ j |
| 3 | `RenderPipeline` + MRT + TRAA (+ SSR option) | image stable, socle des effets | **élevé** : jitter et captures du verre | Claude | 1–1,5 j |
| 4 | VXGI : hors écran + spéculaire du verre | corrige une vraie limite du verre | moyen | Claude (+ Codex C5 albédo) | 1–1,5 j |
| 5 | Volume diffusant dans le verre | nouveau matériau (opale, fumée) | moyen | Claude | 1 j |
| 6 (option) | VXGI contre DDGI, mode comparé | décision chiffrée | faible | Claude + Codex (C6 banc) | ½ j |

Ordre imposé : 0 → 1 → 2 → 3 → 4 → 5 → 6. La phase 4 peut démarrer avant la 3 (elle n'a pas besoin du
pipeline), la 6 ne le peut pas (`VXGINode` est un nœud de post-traitement).

### Règles de travail (toutes phases)

- Une branche git par ticket (`codex/C1-r186-bump`, `claude/p3-pipeline`…), fusion seulement suite verte.
- Suite complète (`npm test` + `npm run test:gi`) avant chaque fusion. Aucun seuil existant modifié sans
  justification physique écrite dans le commit.
- Chaque phase ajoute ses tests et ses configurations au banc. Numérotation réservée pour éviter les
  conflits de fusion : T25 (phase 1), T26–T28 (phase 3), T29–T31 (phase 4), T32–T34 (phase 5) côté Claude ;
  T35–T37 pour les tickets Codex C2, C4, C5 (C3 étend T9).
- Lancement d'un ticket : dans ton clone, `git checkout -b <branche du ticket>`, puis donner à Codex
  `docs/codex/_COMMUN.md` + le fichier du ticket (par ex. `codex exec "$(cat docs/codex/_COMMUN.md docs/codex/C0-harnais-portable.md)"`).
- Mesure GPU dans Chrome Windows (RTX 40) en fin de phase 1, 3, 4, 5 : 1440p et 4K, tableau dans
  `shots/bench-v25.md`.
- **Codex ne tourne pas dans mon environnement** (pas d'accès à l'API OpenAI depuis ce bac à sable). Les
  tickets `docs/codex/C*.md` sont autonomes : tu les lances dans Codex sur ton clone, tu me renvoies la
  branche (bundle ou push), je relis le diff et je relance la suite ici.

---

## Phase 0 — Harnais portable (Codex, ticket C0)

Aujourd'hui le harnais pointe en dur vers `/opt/pw-browsers/chromium-1194/...` et force SwiftShader : il ne
tourne pas sur ta machine, donc Codex ne pourrait pas valider ses tickets.

- `PW_CHROMIUM` (chemin du navigateur, défaut : Chromium de Playwright), `PW_GPU=1` (vrai GPU au lieu de
  SwiftShader), `PORT` (déjà en place) lus par `tools/harness.mjs` et les 8 autres scripts qui lancent Chromium.
- Scripts npm : `typecheck`, `build`, `serve`, `test` (lance le serveur, la suite, l'arrête), `test:gi`.
- Critère : `npm test` passe ici (SwiftShader) **et** sur ta machine avec `PW_GPU=1`.

## Phase 1 — Migration r186

### 1.1 Montée de version (Codex, ticket C1)

`three@0.186.1` et `@types/three@0.186.0` épinglés exactement, constante `THREE` de `tools/build.mjs`
(importmap jsDelivr des artefacts), mentions de version dans README/HTML. Aucun changement de comportement :
le ticket s'arrête à `typecheck` + `build` verts et liste les erreurs de types sans les « corriger » par des
`any`.

### 1.2 Audit (Claude) — ce que le diff r185 → r186 change chez nous

Vérifié dans le paquet 0.186.0 :

| Changement r186 | Effet chez nous | Action |
|---|---|---|
| Diffus direct × (1 − F_Schlick(v·h)) (« glTF fresnel_mix ») | `CausticsManager.receiverNode()` ajoute (E − 1) × diffus direct **sans** ce facteur : sous le verre, l'ombre ne s'annule plus exactement (résidu ≈ F, 4 % à incidence normale, plus en rasant) | Reproduire le facteur dans le récepteur (mêmes `specularColor`, `specularF90`, v·h). Nouveau test : E = 0 forcé → diffus direct nul à 1e-4 près |
| Diffus indirect × (1 − énergie spéculaire) | DDGI : l'IBL raster est réduit, nos sondes non. T18 (« sol seul GI ≡ IBL ») passe toujours (même chemin), mais l'albédo tracé surestime le rebond de quelques % | Documenter ; option : albédo tracé × (1 − F0) |
| Compensation multi-diffusion du spéculaire direct | reflets du verre et du sol un peu plus forts ; T3 compare custom et natif qui partagent le modèle | Relancer T3/T3b, attendu inchangé |
| `PhysicalLightingModel(…, retroreflection)` : 7e paramètre | `GlassLightingModel` en passe 6 → `false` par défaut, correct | Avertir si `retroreflectivity > 0` est posé sur un `GlassMaterial` (ignoré) |
| `EnvironmentNode.setup` : radiance isolée, branche rétro | `GIEnvironmentNode` (DDGI) appelle `super.setup` puis modifie `ctx.radiance` | Vérifier l'occlusion spéculaire (test dédié dans T19) |
| `PCFSoftShadowMap` retiré | non utilisé (filtre PCSS via `filterNode`) | Vérifier la signature `{ depthTexture, shadowCoord, shadow, depthLayer }` |
| `TextureNode.getUniformHash` = uuid (inchangé) | le piège corrigé en v2.4 existe toujours | T24 reste |
| `Renderer.js` (281 lignes de diff), MRT, résolution MSAA | `BackdropManager` utilise `setMRT/getMRT` et des cibles MSAA | T7, T8, T12, T21 couvrent ; relire `setMRT` |

Critère de sortie : 23/23 + T18–T20, nouveau test « récepteur E = 0 » (T25), écarts d'image r185 → r186
documentés sur 4 scènes (captures avant/après dans `shots/r186/`), banc relancé (nouvelle référence de coût).
Retour arrière : si T3 ou T15–T17 cassent pour une raison non expliquée par le tableau, on reste en 0.185.1
et on ouvre une issue avec un cas minimal.

## Phase 2 — Petites choses r186 (Codex, tickets C2–C4)

- **C2 — MSAA des captures sans résolution de profondeur.** `resolveDepthBuffer: false`,
  `resolveStencilBuffer: false` sur les cibles de capture quand `captureSamples > 1` (la profondeur n'est
  jamais relue). Deux configurations au banc (MSAA ×4 avant/après). Gain attendu : bande passante en 4K, à
  chiffrer ; si < 0,02 ms on garde quand même (aucun coût).
- **C3 — `Object3D.dispose()` dans `clearScene()`**, en plus des géométries/matériaux déjà libérés.
  Extension de T9 : `renderer.info.memory` revient à sa valeur après 4 cycles changement de scène.
- **C4 — Tone mapping au choix** : ACES (défaut actuel), AgX, Khronos PBR Neutral, aucun ; exposition ;
  paramètre d'URL `tm=`. Test : chaque mode rend sans erreur et produit une image différente ; le passage
  d'un mode à l'autre ne recrée pas les pipelines du verre (seulement la sortie).

## Phase 3 — `RenderPipeline` + MRT + TRAA (Claude)

### 3.1 Structure

```
scenePass = pass(scene, camera) avec MRT { output, normal (RG16 encodé), velocity (RG16F), depth }
sortie    = traa(scenePass.output, depth, velocity, camera)  →  [ssr optionnel]  →  tone mapping
renderer  : antialias false (TRAA exige MSAA coupé)
```

Les passes préalables (ombres, caustiques, GI, VXGI) restent sous l'ordonnanceur, avant `pipeline.render()`.
Le mode « split » (natif | custom par ciseaux) reste sur le chemin direct actuel, sans TRAA : le pipeline ne
gère pas deux rendus partiels proprement, et ce mode sert à comparer, pas à montrer.

### 3.2 Le point dur : captures du verre et jitter

TRAA décale la caméra (`setViewOffset`, Halton) dans un rappel `OnBeforeRenderPipeline` et la restaure après.
`BackdropManager.capture()` tourne aujourd'hui **avant** : capture non décalée, rendu principal décalé → le
verre lit le décor avec un décalage sous-pixel qui change à chaque frame → scintillement du contenu réfracté.

Trois options, à départager par un spike de 2 h :

| Option | Principe | Pour | Contre |
|---|---|---|---|
| A | Capturer **dans** le rappel, après celui de TRAA (les rappels sont empilés dans l'ordre de `setup`) | captures jittées → le réfracté profite aussi de l'anticrénelage | dépend de l'ordre de construction du graphe : à verrouiller par un test |
| B | Piloter nous-mêmes le jitter (Halton) et le donner à TRAA | ordre maîtrisé | TRAA ne l'expose pas ; il faudrait sous-classer `TRAANode` |
| C | Captures non jittées + décalage d'UV compensatoire (uniform = jitter / taille) dans `transmissionNodes` | simple, local | réfracté non anticrénelé |

Décision : A si le spike montre un ordre stable, sinon C. Test associé (T26) : caméra fixe, 16 frames
convergées ; variance temporelle dans la zone du verre < 0,5 % de la luminance (contre la mesure actuelle
sans correction, qui doit échouer).

### 3.3 Vitesse du contenu réfracté

Le vecteur vitesse écrit par le verre est celui de sa surface, pas celui du décor vu à travers : en
mouvement de caméra, TRAA reprojette mal le réfracté (traînées). Mesure d'abord (T27 : caméra en orbite,
écart à une référence sans TRAA dans la zone du verre). Si les traînées dépassent le seuil : drapeau « verre »
dans une sortie MRT et historique réduit sur ces pixels (le clip AABB de TRAA fait le reste).

### 3.4 SSR (option, après TRAA)

`SSRNode` sur les opaques seulement (masque : verre exclu) : reflet du dragon dans un socle poli. Demande
métal/rugosité en MRT. Activé seulement si le banc le tient sous 0,3 ms en 1440p.

### Tests et banc

- T28 : pipeline sans TRAA ≡ rendu direct (écart max < 1e-3 en linéaire) — garantit que le passage au
  pipeline ne change rien d'autre.
- T26, T27 ci-dessus.
- Banc : coût du pipeline seul, TRAA, SSR ; 1440p et 4K.

## Phase 4 — VXGI : contenu hors écran et spéculaire du verre (Claude, + Codex C5)

On n'utilise pas `VXGINode` (diffus en post) mais ses briques, vérifiées dans r186 :
`VXGIVolume(resolution)` + `update(renderer, scene)` (revoxélise si `needsUpdate`, réinjecte la lumière si
les lumières changent), `createConeTracer(volume, { radianceNode, directionalNode })` →
`(origin, dir, tanHalfAngle, maxDistance) => { color, alpha }`. WebGPU seul, ≤ 256 voxels sur le grand axe,
géométrie statique, injection du soleil depuis **ses** shadow maps (donc cohérente avec nos ombres PCSS).

### 4.1 Spike (2 h)

Volume 128 sur la scène du lab, coût de voxélisation et d'injection sur RTX, faisabilité sous SwiftShader
(résolution 64 pour les tests). Si SwiftShader échoue : tests VXGI marqués « GPU seulement » (lancés via
`PW_GPU=1` sur ta machine).

### 4.2 Préparer la scène

- Couche `VOXEL_LAYER = 28` sur les opaques ; le verre n'y est pas (sinon il bouche les cônes), les objets
  `BACKDROP_ONLY` non plus.
- **Albédo** : le collecteur VXGI lit `material.color` / `map`, pas nos `colorNode` procéduraux (sol en
  damier, mur, panneaux). Le sol apparaîtrait blanc dans les reflets. → **C5 (Codex)** : utilitaire
  `bakeColorNode(renderer, node, size) → Texture` et passage du sol et du mur sur `map`, à rendu identique
  (écart < 1/255 sur des captures avant/après).
- Bornes fixées (`volume.bounds`) sur la zone utile (≈ 8 × 3,7 × 7,4 m) : 128 voxels → ~6 cm.
- Ordonnanceur : `vxgi-voxels` (dépend de `opaques` → `needsUpdate = true`), `vxgi-lumiere` (dépend de
  `sun`, `env`). Scène statique : coût nul.

### 4.3 Réfraction hors écran

Dans `transmissionNodes.ts`, le fondu `edgeFade` ramène aujourd'hui le rayon vers l'UV écran près du bord.
Nouveau :

```
w_off  = 1 − poids de bord (même calcul que edgeFade), aussi > 0 si l'UV projeté sort de l'image
P_exit = point de sortie (épaisseur mesurée si dispo, sinon uniforme)
cône   = coneTrace(P_exit, d_t, tan(demi-angle) = max(0.02, f(rugosité)), dMax = diagonale du volume)
hors   = cône.color + (1 − cône.alpha) × env(d_t)        // le reste du cône sort du volume
fond   = mix(lecture écran, hors, w_off)                 // puis Beer-Lambert, Fresnel : inchangés
```

Un seul cône (direction verte) par défaut ; dispersion des trois cônes en option (coût ×3). Branche
uniforme : `vxgi = 0` → graphe identique à v2.4 (test au bit près, comme T14).

### 4.4 Spéculaire du verre par cônes

Les reflets du verre lisent aujourd'hui l'environnement PMREM : ni le panneau orange, ni le sol, ni
l'occlusion. Même motif que `GIEnvironmentNode` (DDGI) mais sur le seul `GlassMaterial` : radiance =
cône le long de la direction réfléchie, ouverture déduite de la rugosité, reste du cône → env.

### 4.5 Ce qui ne change pas

Le DDGI reste la source du diffus indirect. Le VXGI ne sert qu'au verre (réfraction hors écran, reflets).
Écart connu : les voxels portent du direct + 1 rebond (VXGI), le raster du direct + rebonds DDGI multiples ;
à documenter, pas à unifier.

### Tests et banc

- T29 : VXGI coupé ≡ v2.4 au bit près.
- T30 : verre au bord de l'image, panneau coloré hors écran derrière lui → avec VXGI, la teinte du panneau
  apparaît dans la frange du verre (rapport R/B), sans VXGI non.
- T31 : reflets — la sphère devant le panneau orange reflète de l'orange (R/B sur le reflet) ; env seul non.
- Banc : voxélisation (une fois), injection (sur changement de soleil), cônes par pixel de verre (18 % de
  couverture) ; 1440p et 4K.

## Phase 5 — Volume diffusant dans le verre (Claude)

### Pourquoi pas `VolumeNodeMaterial`

Vérifié dans r186 : c'est un matériau à part (`VolumetricLightingModel`, faces arrière, marche caméra →
surface, lumières évaluées à chaque pas via le shadow map). Il ne suit pas le rayon **réfracté**, et le
soleil qui arrive dans un verre a d'abord traversé la surface du verre, que le shadow map ne voit pas (le
verre ne projette pas d'ombre). On reprend son idée de marche, pas le matériau.

### Modèle

Milieu homogène dans le verre : σa (absorption, déjà là via Beer-Lambert), **σs** (diffusion, couleur),
phase Henyey-Greenstein **g**. Diffusion simple + terme ambiant.

```
segment  : de l'entrée P à la sortie P + d_t · t   (t = épaisseur mesurée, phase 1 v2.4)
N pas    : 8–16, décalage IGN ; branche uniforme σs = 0 → graphe v2.4 au bit près
au pas x : L += T(P→x) · σs · [ Soleil · T(x→soleil) · HG(cos θ) + Ambiant / 4π ] · Δs
T(x→soleil) = exp(−σt · d_lum(x)),  d_lum = distance de x à la surface d'entrée côté soleil
fond     : lecture (écran ou VXGI) × exp(−σt · t),  σt = σa + σs
```

`d_lum` vient de la carte « positions des faces avant du verre vue du soleil » **que `CausticsManager`
calcule déjà** : on l'expose (`glassFrontMap`), et on permet de ne calculer que cette carte quand les
caustiques sont coupées. C'est une « translucent shadow map » gratuite.

Option fumée : densité ρ(x) par bruit 3D (σs · ρ par pas) ; `d_lum` gardé homogène (approximation documentée).
Préréglages : « Opale » (σs blanc élevé, g = 0,3), « Fumée » (densité bruitée, g = 0,6).

### Tests

- T32 : σs = 0 ≡ v2.4 au bit près.
- T33 : conservation — σa = 0, environnement blanc uniforme, soleil coupé : la sortie reste ≈ 1 (± 3 %)
  quelle que soit σs (la diffusion redistribue, n'absorbe pas).
- T34 : monotonie — opacité apparente croissante avec σs · t ; sur le dragon, griffes plus claires que le corps.
- Banc : coût par pas × couverture.

## Phase 6 (option) — VXGI contre DDGI

Troisième mode de GI (`VXGINode`, diffus en post, après la phase 3) sur la scène « atelier » : écart entre
les deux sur des points fixes (pied du socle, pied du panneau), coût, comportement quand le soleil tourne,
et surfaces émissives comme sources (le VXGI les injecte, pas notre DDGI). Livrable : tableau de décision,
pas un remplacement par défaut. Banc : ticket **C6 (Codex)** une fois les API posées.

## Phase 7 — Réalisme : environnement, surface, éclat (Claude + Codex C7)

Ordre par gain visuel / effort :

| # | Contenu | Exécutant | État |
|---|---|---|---|
| 7.1 | **Surface mouillée** : buée, gouttes de condensation qui coulent, pluie, essuyage | Claude | **prototype livré** (v2.6, scène « Vitre ») |
| 7.2 | HDRI de studio (CC0) + 2–3 `RectAreaLight` : reflets francs sur le verre | Codex C7 (chargement) + Claude (réglage) | à faire |
| 7.3 | Reflets internes du cristal : à la face de sortie, réflexion (totale ou Fresnel) lue dans l'env / VXGI | Claude | à faire (après phase 4) |
| 7.4 | Imperfections : carte de rugosité (traces, poussière), ondulation faible du verre ancien | Claude + C7 (textures) | à faire |
| 7.5 | Optique : bloom (foyers de caustiques, reflets), profondeur de champ, AgX/Neutral | Claude | après phase 3 |
| 7.6 | Surface sur formes courbes : écoulement le long de la gravité projetée (carte d'écoulement UV), dragon avec UV | Claude + C7 (UV du dragon) | à faire |

### 7.1 Surface mouillée — ce qui est en place

- `src/surface/WetGlass.ts` : cartes en espace UV (état ping-pong RGBA16F : buée, microgouttes, gouttelettes
  de pluie ; hauteur d'eau en mm), passes plein écran ; ≤ 64 gouttes mobiles simulées sur CPU (glisser /
  s'arrêter, errance latérale, fusion, perte de volume dans la traînée), pluie (impacts), nucléation dans la
  buée, essuyage au pointeur. Gravité projetée dans l'espace UV à partir du jacobien de la face principale.
- `src/glass/surface.ts` + `GlassMaterial.setSurface()` : normale perturbée par les pentes réelles de l'eau
  (repère cotangent depuis les dérivées écran, pas d'attribut tangent), effet loupe (décalage du point de
  sortie), buée = rugosité du fond réfracté + des reflets, transmission réduite (voile diffus éclairé).
  Sans couche, le graphe du verre est exactement celui de v2.4 (T38).
- Limites : faces planes ou peu courbes (gravité calculée sur la face principale) ; échelle artistique
  ×2,5 (la plaque fait 2 m) ; la buée ne modifie pas les caustiques ; TRAA (phase 3) devra recevoir la
  vitesse des gouttes ; les gouttes vivent dans l'UV : sur les objets dont les faces partagent l'UV (boîte
  arrondie) la même carte s'applique à chaque face.

## Risques principaux

| Risque | Phase | Probabilité | Parade |
|---|---|---|---|
| r186 change l'image au-delà de l'audit | 1 | moyenne | captures avant/après, retour arrière à 0.185.1 |
| Ordre des rappels du pipeline non maîtrisable | 3 | moyenne | option C |
| Traînées du réfracté sous TRAA | 3 | élevée | drapeau verre + historique réduit, mesure T27 |
| VXGI ne tourne pas sous SwiftShader | 4 | moyenne | tests « GPU seulement » via `PW_GPU=1` |
| Coût des cônes à 4K sur verre plein écran | 4 | faible | un cône (pas trois), demi-résolution en option |
| `d_lum` faux pour les verres concaves (plusieurs entrées) | 5 | moyenne | documenté ; première entrée seulement |

## Répartition Codex / Claude

| Ticket | Exécutant | Pourquoi |
|---|---|---|
| C0 harnais, scripts | Codex | mécanique, critère binaire |
| C1 montée de version | Codex | mécanique ; l'audit reste à Claude |
| C2 MSAA sans profondeur | Codex | 3 lignes + banc |
| C3 `dispose()` | Codex | local, testable |
| C4 tone mapping | Codex | UI + uniform, testable |
| C5 cuisson des `colorNode` | Codex | utilitaire isolé, critère pixel |
| C6 banc VXGI/DDGI | Codex | une fois les API figées |
| C7 UV du dragon, HDRI, textures d'imperfections | Codex | chargement d'assets, critères simples |
| Audit r186, récepteurs (1 − F) | Claude | modèle d'éclairage |
| Pipeline, jitter, vitesse | Claude | interactions fines avec les captures |
| VXGI dans le graphe du verre | Claude | graphe TSL du verre |
| Volume diffusant | Claude | physique + graphe |
