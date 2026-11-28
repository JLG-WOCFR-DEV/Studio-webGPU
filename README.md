# glass-lab — banc de verre WebGPU (three r188dev, TSL)

> Depuis le 10 novembre 2026, les pages chargent three **r188dev** (commit épinglé, `npm run three:dev`) ; `npm run build:stable`
> revient à 0.187.0. Voir [docs/THREE-R188.md](docs/THREE-R188.md). Résolution de rendu par suréchantillonnage temporel et mode
> Auto : [docs/RESOLUTION-TAAU.md](docs/RESOLUTION-TAAU.md). Les mesures et captures plus bas datent de r186 et r187.

Implémentation du plan v2.1 : un module verre TypeScript strict, sans React, et un banc de comparaison
natif / custom. Ce dépôt contient le code, la suite de validation et ses résultats.

Dans le **Studio**, un clic sur l’objet le prend en main, sans bouton à maintenir : il flotte sur place, seuls les mouvements
vifs de la souris le secouent, et un déplacement lent laisse le curseur libre. Le clic suivant le pose : sur le socle, à
l’endroit cliqué ; sur la capsule, sur place en le débouchant ; ailleurs, sur place. Presser et glisser le déplace, et il reste
là où on le relâche. **Maj + glisser** l’incline, et le bouton **Geste : incliner** permet le même geste au tactile.
Le rétroéclairage suit l’objet ; une flaque laissée derrière lui sèche, puis la suivante naît à son pied. Sur le piédestal d’un
décor, la place manque : l’objet n’y bouge que de quelques centimètres. Une canette dans son bac y retourne toujours.
**Réinitialiser**, qui n’apparaît qu’après un geste, remet la scène d’origine. Échap repose ce qui est en main, puis fait de même.
Cliquer sur la capsule débouche la bouteille. Secouer la bouteille fermée fait monter la pression : la mousse et les bulles
gagnent le col, la pression retombe lentement une fois la bouteille posée (constante de 30 s), et le jet au débouchage suit cette pression.
Les coulures d’une bouteille soulevée s’en détachent et tombent en gouttes d’eau claire au lieu de nourrir la flaque.
Les liquides ballottent ; les verres et les bouteilles ouverts se vident en étant inclinés.
Les flacons fermés restent étanches. Les canettes se manipulent comme des objets fermés ; leur bac à glaçons reste posé.
Ces gestes fonctionnent dans le moteur temps réel, hors caméra libre, mode appareil photo et tiroir d’étiquette ; le passage à Mutracer réinitialise la manipulation.

Le liquide utilise un pas fixe de 1/120 s, une gravité convertie depuis les mètres (4 unités de scène par mètre),
l’accélération du récipient et ses rotations. Trois modes de vagues amorties déforment la surface ; le shader et
le calcul de volume partagent les mêmes fonctions de surface. Le débit dépend de la surface immergée de l’ouverture
et de la hauteur de liquide, avec un filet continu qui se fragmente en gouttes. Le volume passe du récipient aux
gouttes puis aux flaques, qui fusionnent, s’étalent et persistent jusqu’à la réinitialisation. Au bord du socle,
le surplus s’écoule vers le sol. Le rattrapage d’une interruption est limité à 0,25 s pour éviter les grands sauts.

Les bouteilles ouvertes font maintenant **glouglou** quand le liquide bouche le goulot : la dépression freine le jet,
puis une bulle d’air entre et le débit repart. **Son : activé** ajoute une brève résonance à chaque entrée d’air
(désactivée par défaut). Une ouverture qui laisse passer l’air garde un écoulement continu.
Les fortes secousses accentuent les crêtes et en détachent de petits éventails de liquide, puis des gouttes et de la mousse.
Les gouttes heurtent les parois, retombent dans le liquide ou sortent par l’ouverture ; une bouteille fermée reste étanche.
Le volume des gouttes intérieures est inclus dans le pourcentage restant. Les effets se dissipent au repos.

C’est un modèle visuel réduit, pas un solveur de fluide 3D : volume intérieur estimé par échantillonnage du profil,
volume approché pour les flacons sans profil, déferlement représenté par des crêtes et particules,
air du goulot représenté par un modèle réduit de pression et de bulles. Il ne résout pas les tourbillons ni toutes les interfaces air/liquide.
Les bulles de CO₂ sont masquées pendant l’inclinaison. Les collisions du liquide versé couvrent le socle et le sol,
pas les autres objets du décor. Tests : `npm run test:gestes`, `npm run test:manipulation` et `npm run test:fluids` (conservation,
inertie de rotation, amortissement, débit, flaques, 15/30/60/144 Hz et accord de la surface CPU/WebGPU).
`npm run test:fluid-effects` vérifie aussi le glouglou, les crêtes détachées, les collisions internes, le son, le retour au repos et le rendu.
Voir [le modèle et les vérifications des nouveaux effets](docs/FLUID-EFFECTS.md).

Ajouts disponibles et variante expérimentale : [Nouveautés r187 / r188 intégrées](docs/THREE-FEATURES-2026-11-01.md).
Rayons de lumière, poussière en suspension et cache du soleil (Graphismes → Moteur ; décor d'essai `?decor=atelier`) : [modèle, coût et limites](docs/RAYONS-LUMIERE.md).
Nouveaux reflets dans le Studio complet, avec gouttes et givre : [comparaison et mode facultatif](docs/REFLECTIONS-COMPARISON-2026-11-01.md).
Planche locale après build et comparaison : `http://localhost:5173/dist/reflections-comparison.html`.
Flaque corrigée, seuils conservés et **87/87 tests réussis** : [diagnostic et validation](docs/PUDDLE-SHARPNESS-2026-11-01.md).
Historique de migration et étude initiale : [Three.js r187 / veille r188](docs/THREE-R187-R188.md).
Les résultats historiques ci-dessous gardent leur contexte de version ; consulter cette note pour la validation r187.

## Lightmap dans le Studio

**Studio → Graphismes → Moteur de rendu → Lightmap** applique les rebonds diffus au décor de la scène actuelle.
Accès direct : `dist/studio.html?renderer=lightmap` ; le choix est conservé lors d'un changement d'objet ou de décor.
Le verre custom, les reflets, les captures de réfraction, la flaque et les caustiques gardent leur pipeline.
Le moteur ne modifie ni les matériaux ni les UV du verre. Les nœuds émissifs des caustiques restent dynamiques.
Le retour à « Temps réel » restaure les géométries et les lightmaps d'origine du décor ; Mutracer désactive aussi ce mode.

Le module `src/studio/lightmap.ts` calcule sur une copie figée des surfaces opaques visibles du décor.
Les atlas séparés réservent une résolution utile au socle malgré les 60 m du cyclorama. Le volume VXGI est limité
autour du produit. Le soleil et le rétroéclairage ponctuel fournissent les rebonds ; les RectAreaLight et
l'environnement PMREM restent calculés comme auparavant et ne sont pas enregistrés dans les lightmaps.
Les couleurs/maps de base servent d'albédo au volume : les graphes procéduraux détaillés ne sont pas reproduits
dans ce calcul. Les objets transparents ou animés ne sont pas des obstacles de GI ; leurs ombres et caustiques
continuent dans le pipeline existant. C'est un mode hybride expérimental, pas un remplacement du lancer de rayons.

La lumière, la teinte du décor ou les transformations des surfaces fixes invalident les rebonds après 250 ms
de stabilité. Un résultat devenu obsolète pendant le calcul est rejeté. Aucun calcul de GI ne tourne au repos.
Les réglages proposent trois qualités, une intensité 0–2, la progression, la durée et un recalcul manuel.

Validation dédiée : `npm run test:studio-lightmap`. Elle mesure les contributions de GI, de verre et de caustiques
dans le Studio et le décor à la chaux, puis vérifie le recalcul, le repos, les qualités, la restauration,
l'annulation et le lien direct. Rapport : `shots/studio-lightmap-results.json`.

## Banc Lightmap séparé

Depuis **Studio → Graphismes → Moteur de rendu → Ouvrir le banc Lightmap**, ouvrir le banc dans un nouvel onglet.
La scène du Studio reste dans son onglet ; le banc utilise une petite pièce opaque dédiée, pas la bouteille.
Accès direct après `npm run build` et `npm run serve` : `http://localhost:5173/dist/lightmap.html`.

Le banc utilise les addons livrés avec Three.js **0.187.0**, sans dépendance supplémentaire :
`unwrapUVs` → `VXGIVolume` / `vxgiIrradiance` → `LightMapper`.
Le mode **Direct seul / Direct + rebonds** compare la même scène, la même caméra et les mêmes ombres.
La cloison, sa couleur et la direction de la lumière déclenchent un nouveau calcul à la fin du réglage.
Trois qualités (atlas 256 / 512 / 1024 px), progression, temps mesuré et affichage de l'atlas sont disponibles.

Le calcul accumule 8 / 24 / 48 échantillons, en attendant les commandes GPU entre les échantillons.
La durée est un temps mural incluant la préparation du volume, les pauses de rendu et, au premier calcul,
la compilation ; la préparation des UV est indiquée séparément. Ce n'est pas un chronométrage GPU isolé.
La GI n'est recalculée qu'après modification ou action sur « Recalculer » ; la caméra continue à fonctionner.
Le direct reste calculé au rendu, sans éclairage ambiant additionnel ni double comptage des rebonds.

Ce test exige WebGPU et vise des surfaces opaques fixes. Il n'évalue ni le verre, ni les caustiques,
ni les personnages animés, ni la compatibilité d'un téléphone physique. Les petites résolutions peuvent
produire des fuites et des artefacts ; aucune promesse de durée de calcul n'est faite pour d'autres scènes.

Validation : `npm run typecheck`, puis `npm run test:lightmap` (configuration Chrome/GPU ci-dessous).
Résultats : `shots/lightmap-results.json`, captures `shots/lightmap-*.png`.
Le module est dans `src/lightmap/BakedGI.js`, l'interface dans `src/lightmap/main.js`.
Le build produit aussi `dist/lightmap-artifact.html`, avec les imports CDN épinglés en 0.187.0.

## Contenu

```
src/glass/                 module livrable (dépend uniquement de three/webgpu + three/tsl)
  GlassMaterial.ts         MeshPhysicalNodeMaterial dérivé ; transmissionNode toujours non nul
  GlassLightingModel.ts    PhysicalLightingModel(transmission=false) + backdrop custom dans start()
  transmissionNodes.ts     rayon de volume, épaisseur uniforme ou mesurée, dispersion Khronos, LOD, jitter Vogel+IGN, Beer-Lambert, Fresnel DFG
  BackdropManager.ts       groupes, cibles HalfFloat+mips, passes clean/arrière (+ profondeur arrière en MRT), restauration try/finally
  uniforms.ts, layers.ts, index.ts
src/caustics/              module caustiques, séparé (dépend de src/glass pour lire ior/teinte)
  CausticsManager.ts       cartes vues de la lumière, grille de rayons réfractée, splat additif, nœud récepteur
src/gi/                    illumination globale temps réel (DDGI), séparée
  DDGIVolume.ts            sondes tracées en compute, atlas irradiance/visibilité, branchement sur les matériaux
  bvh.ts                   BVH triangles (SAH par bacs) parcouru sans pile (liens « miss »)
src/studio/bottle.ts       bouteille (volume plein, UV) et capsule crantée, procédurales (C9)
src/studio/                décor « studio » : cyclorama, socle, environnement PMREM, RectAreaLight, rétroéclairage (createStage)
  bubbles.ts               bulles de CO₂ : sites collés et bulles libres, couche BACKDROP_ONLY (C14)
  label.ts                 étiquette imprimée (C13) : texture d'encre et placement en UV de la bouteille
  pathtracer.ts            moteur de rendu « Mutracer » (volet Graphismes) : lancer de rayons @meimu/mutracer, chargé à la
                           demande par l'importmap ; coque de verre, liquide, mousse et encre en maillages réels, boîtes de l'environnement en sources
src/bench/                 banc de mesure GPU (lots saturés)
src/render/                ordonnanceur, ombres PCSS, pipeline d'image (C16 : MRT, SSR, TRAA, DoF, bloom, sortie)
src/type/                  typographie en cartes volantes (C19 : texte en texture, découpage, cartes instanciées, trajectoire)
src/lab/                   banc : scènes, préréglages, panneau, API de test window.__lab
tools/                     build (esbuild), harnais Chromium headless, tests, captures
shots/test-results.json    dernier résultat de la suite (20/20)
```

## Commandes

```bash
npm ci                       # three et @types/three 0.187.0 épinglés exactement (lockfile)
npx playwright install chromium   # Chromium de test (une fois par machine)
npm run typecheck            # tsc -p . : typecheck strict (0 erreur)
npm run build                # dist/local.html (tests) + dist/artifact.html (CDN jsDelivr)
npm run serve                # serveur statique sur PORT (défaut 5173), boucle locale ; HOST=0.0.0.0 pour le réseau local
npm test                     # build, serveur, suite tools/tests.mjs, arrêt du serveur ; code ≠ 0 si un test échoue
npm run test:r187            # importmaps, canevas WebGPU natif, jitter du verre et intégration Mutracer
npm run test:features        # lens dirt, export HDR EXR PIZ/RLE, TRAA et motion blur intégrés
npm run test:preview         # trois PR expérimentales ensemble, vrai canevas WebGPU
npm run prepare:preview      # seulement pour régénérer les 36 sources vendoriées depuis les SHA épinglés (réseau)
npm run test:gi              # idem pour tools/tests-gi.mjs, T18–T20 en basse qualité (T19 n'y est pas significatif)
npm run test:gi:19           # T19 seul, en qualité nominale (sondes 0,5 m, 96 rayons)
```

`npm test` et `npm run test:gi` passent par `tools/run-tests.mjs` (Node pur, portable sous Windows).
`dist/studio.html` reste en r187 avec deux addons r188 déjà fusionnés. `dist/preview.html` contient les trois PR
encore ouvertes dans un moteur isolé. **Graphismes → Moteur → Reflets avancés** dans le Studio et **Vue → Moteur de rendu** dans le Lab sélectionnent ce moteur. La navigation reste **Lab | Studio**. Le build normal est hors réseau.
Tous les scripts qui lancent Chromium prennent leurs options dans `launchOptions()` (`tools/harness.mjs`) :

| Variable | Effet |
|---|---|
| `PW_GPU=1` | adaptateur WebGPU matériel (`--enable-gpu`) au lieu de SwiftShader. Sous Windows, le Chromium de Playwright n'a pas d'adaptateur SwiftShader : sans `PW_GPU=1`, il faut `PW_CHROMIUM` vers un Chrome installé |
| `PW_CHROMIUM` | chemin d'un binaire Chromium/Chrome ; sinon `/opt/pw-browsers/chromium-1194/…` s'il existe, sinon le Chromium de Playwright |
| `PW_HEADFUL=1` | fenêtre visible au lieu du mode headless |
| `PORT` | port du serveur local (défaut 5173) |

Sous PowerShell : `$env:PW_GPU='1'; npm test`. Sous bash : `PW_GPU=1 npm test`.

Le Chromium de Playwright pour Windows n'embarque pas `dxil.dll` : avec `PW_GPU=1` et sans `PW_CHROMIUM`, le
harnais désactive DXC (`--disable-dawn-features=use_dxc`, Dawn compile alors avec FXC). Un Chrome installé
(`PW_CHROMIUM="C:/Program Files/Google/Chrome/Application/chrome.exe"`) garde DXC.

Sous Windows, SwiftShader passe par Chrome avec la seule option `--use-webgpu-adapter=swiftshader` (les options
Vulkan/ANGLE de Linux y font disparaître l'adaptateur ; le Chromium de Playwright n'en a aucun). Sans `PW_CHROMIUM`,
le harnais prend le Chrome installé (Program Files, puis LOCALAPPDATA) ; sans Chrome, il s'arrête avec un message.
Une page qui signale l'absence de WebGPU (repli WebGL) fait échouer `open()` tout de suite au lieu d'attendre 300 s.

Windows 11, RTX 40 Ada : `npm test` 26/26 en 11 à 16 s sur GPU (Chromium 140 FXC ou Chrome 155 DXC), 26/26 en
184 s sous SwiftShader (Chrome 155). `test:gi:19` passe (4 passages sur 5 ; sol libre à 1,044–1,051 pour une
tolérance de ±5 %, à la limite). Le premier passage sur GPU avait fait échouer T15 : voir « Caustiques », splat.

## Utilisation du module

```ts
import { GlassMaterial, BackdropManager, BACKDROP_ONLY_LAYER } from './glass';

const manager = new BackdropManager(renderer);
const mesh = new Mesh(geo, new GlassMaterial({ physical: { roughness: 0 }, glass: { thickness: 0.7, thicknessMode: 'measured', dispersion: 0.25 }, samples: 4 }));
manager.addGroup(mesh, { backside: true, backsideThickness: 0.35 });   // une instance = un groupe

renderer.setAnimationLoop(() => {
  manager.capture(scene, camera);   // captures de tous les groupes, aucun rendu principal caché
  renderer.render(scene, camera);   // l'unique rendu principal, fait par l'application
});
```

## Résultats de validation (Chromium 141 headless, WebGPU SwiftShader)

| Test | Résultat |
|---|---|
| T1 WGSL custom sans bicubique ni texture de viewport natives | PASS (natif : 4 `textureDimensions`, custom : 0) |
| T2 copies de framebuffer natives en mode custom | PASS (custom 0, natif 1 par frame) |
| T3 four blanc (fond + env blancs), custom vs natif, tolérance bilatérale | PASS, écart max 0 (samples 1 et 8+arrière) |
| T3b décor réel, biais moyen custom − natif | PASS, +0.0002 en radiance linéaire |
| T4 ior = 1 : déplacement UV et effet de la rugosité | PASS, déplacement < 6e-5 UV ; LOD identique à r = 0 et r = 0.6 |
| T5 Beer-Lambert T(0), T(D), T(2D), D = ∞, composante nulle | PASS, (0.19995, 0.5, 0.7998) pour c = (0.2, 0.5, 0.8) |
| T6 transmission 0→1→0, dispersion 0→2→0 sur une instance construite à 0 | PASS, images identiques au retour, 0 pipeline créé |
| T7 isolation des groupes et ordre d'enregistrement | PASS, clean[A]/arrière[A] inchangés au bit près |
| T8 restauration après erreur injectée et appel réentrant | PASS |
| T9 création/resize/suppression ×4 | PASS, 19 textures avant et après |
| T10 dépoli entre échelles de capture 1 et 0.5 | PASS, écart 0.0044 (heuristique du plan : 0.0193) |
| T11 domaine public (D > 0 ou ∞, ior ≥ 1…) | PASS |
| T12 capture clean partagée : G+1 captures au lieu de 2G, image identique au bit près | PASS |
| T13 mips plafonnées (mipLevelCount GPU = 8) | PASS |
| T14 sans flou : 8 échantillons ≡ 1 au bit près | PASS |
| T15 caustiques : conservation de l'énergie du splat (poids unitaires) ; transmission physique (Fresnel ×2) | PASS, E moyen 0.997 ; énergie conservée 0.963 ; transmis 0.828 |
| T16 caustiques à ior = 1 : carte uniforme sous le verre | PASS, médiane \|E−1\| 0.0044, 1.2 % des pixels > 0.02 |
| T17 caustiques : focalisation et déplacement quand le soleil tourne de 90° | PASS, E max 4888, déplacement 1.03 unité |
| T22 caustiques douces (0,25°, accumulation 48 frames) : énergie ±2 % du mode dur, E max plus faible, variation inter-frame < 1 %, invalidation au déplacement du soleil | PASS, énergie +1.1 %, E max 4292 (dur 4888), variation 0.16–0.19 % |
| T21 épaisseur mesurée : boule centre/bord (atténuation #ff8a50, D = 0,5, canal vert) ; plaque 0,14 ; repli sans passe arrière | PASS, T vert centre/bord 0,30 (mesurée) contre 1,00 (uniforme) ; plaque 0,1401 (min 0,1388, max 0,1412) ; sans passe arrière ≡ uniforme |
| T42 lint WGSL du piège TSL (`tools/wgsl-lint.mjs` ; self-test : `node tools/wgsl-lint.mjs --self-test`) : 0 signalement sur boule, noeud, atelier, vitre, dragon, bouteille | PASS, self-test 7/7 ; 24 programmes par scène (4 de calcul), 26 sur vitre et bouteille ; retrait du `.toVar()` de `pm` → FAIL désigne `nodeVar13` sur `surface0.passe0` |
| T43 géométrie de la bouteille (`src/studio/bottle.ts`) : UV dans [0,1] ; abscisse curviligne, 20 paires : Δv · metersPerV / corde < 5 % ; volume fermé | PASS, UV dans [0,1] ; pire écart 0,70 % ; 0 arête frontière, 0 arête non variété ; 256 points × 128 segments, 32 514 sommets après fusion par position (couture et axe), 256 triangles dégénérés sur l'axe |

Aucune mesure de performance GPU n'est fournie : SwiftShader est un rasteriseur CPU. Le banc affiche le temps
GPU par frame via les timestamp queries sur la machine de l'utilisateur.

## Dragon (scène « Dragon », préréglage « Ambre »)

Maillage du dragon de Stanford (91 k triangles), extrait du glTF Khronos `DragonAttenuation` par
`tools/extract-dragon.py` vers `assets/dragon.bin` (2 Mo, positions 16 bits, normales 16 bits), chargé à la demande.
Sur l'artefact il est servi en base64 (`dragon.b64.txt`) : l'hébergement ne sert pas de binaire brut.

**Licence : pas libre de droits.** © 1996 Stanford University Computer Graphics Laboratory (nettoyage © 2017
Morgan McGuire). Usage recherche et non commercial, crédit obligatoire (affiché dans le pied du panneau). Pas
d'usage commercial ni d'intégration dans un produit vendu sans autorisation de Stanford. Stanford demande aussi
de ne pas l'animer, le déformer ni lui appliquer d'opérations booléennes. Pour un produit : remplacer par un
modèle CC0 ou CC-BY.

## Bouteille et capsule (C9, scène « bouteille »)

`src/studio/bottle.ts` : `createBottle({ scale })` renvoie le verre (volume plein fermé sur l'axe au fond et au
sommet), la capsule, le profil en mètres et `metersPerV`. Le profil est dessiné en fractions de la hauteur totale
H (capsule comprise), puis mis à l'échelle : H = 0,25 m × scale (défaut 4, soit 1 m dans le lab). Silhouette
originale : fond concave (centre à 0,026 H, anneau d'appui à y = 0), rayon du corps 0,12 H avec deux renflements
doux à y = 0,22 et 0,40 H, épaule de y = 0,60 à 0,86 H, goulot droit de rayon 0,036 H, bague à 0,906–0,918 H, lèvre
à 0,946 H. Capsule de 0,925 à 1,0 H : couronne bombée, jupe évasée (0,0425 → 0,0445 H), 21 crans à 4 % de rayon.
Tous les raccords du profil sont tangents (un angle vif fausserait l'abscisse curviligne des points rééchantillonnés).

UV du verre : `uv.x` = angle / 2π (couture en u = 0/1), `uv.y` = abscisse curviligne normalisée, du bas vers le haut
(256 points à longueur d'arc constante, donc `uv.y = j/(n-1)`). `metersPerV` = 1,113 m. Le liquide est un milieu à
l'intérieur de ce volume (C10, section suivante) ; `liquid.fillHeight` = 0,66 m (dans l'épaule).

La scène `bouteille` place ce verre en `GlassMaterial` (préréglage « Verre clair », épaisseur mesurée : le volume est
plein) et la capsule en `MeshPhysicalNodeMaterial` rouge `#b3121b` (metalness 0,6, roughness 0,28, clearcoat 1 /
0,05), posée sur le dessus du socle du décor studio (C11, base à `socleTop`, GI coupée). Capture :
`shots/bouteille-nue.png` (`node tools/serve.mjs . 5175`, puis `PW_GPU=1 PORT=5175 node tools/bouteille-shot.mjs`).
## Décor studio (C11, scène « bouteille »)

`src/studio/stage.ts` : `createStage(renderer, { backlightRadius, objectHeight, background })` renvoie le groupe du
décor : cyclorama rose (`#b67971`, rugosité 0,9) en quart de cylindre de rayon 1,5 m qui commence 0,35 m derrière le
socle ; socle noir laqué (rayon 1,5 m, dessus à `socleTop` = 0,04 m, `#0c0c0e`, rugosité 0,15, clearcoat 1) ; disque
de rétroéclairage (`#ffd7a0`, rayon 0,10 m, rayon d'appui du fond) ; SpotLight sans ombre juste sous le socle ; deux
RectAreaLight (boîtes gauche et droite) ; environnement PMREM (`PMREMGenerator.fromScene`) avec cyclorama simplifié
(radiance × 0,5) et trois boîtes émissives de 6, 4 et 2. `backlight.setIntensity(v)` : 1 = référence, 0 = éteint.

La scène `bouteille` pose la bouteille (C9) sur le socle. Dans cette scène : le décor du lab est masqué, l'environnement
et le soleil du lab sont remplacés (DirectionalLight d'intensité 1, azimut −101°, élévation 28°, alignée sur la boîte
gauche, qui sert aussi aux caustiques) et la GI DDGI est coupée. Tout est restauré à la sortie.

Géométrie : la boîte gauche est centrée en (−2 ; 1,1 ; −0,4), hauteur 2 m, intensités du ticket (6/4/2). Son reflet sur le
socle tombe devant la bouteille, à gauche, depuis la caméra de la scène. Le clair du reflet est clipé à l'écran.

RectAreaLight en WebGPU (r186) : `import { RectAreaLightNode } from 'three/webgpu'` et
`import { RectAreaLightTexturesLib } from 'three/addons/lights/RectAreaLightTexturesLib.js'`, puis
`RectAreaLightNode.setLTC(RectAreaLightTexturesLib.init())` une fois avant la compilation (sans cela, le shader
de la lumière rectangulaire lit une `_ltcLib` nulle).

`giMeshes` utilise `traverseVisible` : le décor caché entrerait sinon dans le BVH des autres scènes (mesuré sur
« boule » : 388 triangles au lieu de 1064 avec `traverse`).

| Test | Résultat |
|---|---|
| T48 : bouteille construite (1 objet, 2 RectAreaLight, env PMREM, GI coupée) ; fond de la bouteille à travers le verre, rétroéclairage 0 → 2 | PASS, 0,0475 → 0,0905 (×1,90) ; 0 erreur de pipeline |

## Milieu composite (C10, scène « bouteille »)

Un seul volume de verre dont le contenu dépend de la hauteur (pas de volumes imbriqués) : sous `fillHeight`, du
liquide ; dans la bande de mousse [fillHeight − foamThickness, fillHeight], de la mousse ; au-dessus, de l'air.
Bloc « Milieu composite » de `src/glass/transmissionNodes.ts`, réglage `GlassMaterial.setMedium({ enabled, … })`
(uniforms, aucune recompilation). `enabled: false` (défaut) : rendu identique au bit près à la base v2.6 (T44).
`fillHeight` est une hauteur MONDE : la base du verre est à `socleTop`, donc la ligne de remplissage de C9 est
à `socleTop + 0,66 m`.

Calcul par pixel, sur le segment de réfraction (entrée → sortie) :
- **Fraction de liquide** : y est affine le long du segment, donc f = clamp((h − y_min)/(y_max − y_min), 0, 1) pour
  h = fillHeight, sans échantillonnage. L_liq = f·L, L_air = (1 − f)·L, L_mousse = (f(h) − f(h − foamThickness))·L.
- **Ior effectif** : ior_eff = mix(iorAir, iorLiquid, f). Il règle la réfraction du point de sortie et la dispersion ;
  le Fresnel garde l'ior du verre. Le segment de sortie est recalculé avec ior_eff ; f et L viennent du premier segment
  (ior du verre). Heuristique : pas de réfraction à l'interface liquide/air.
- **Absorption** : T = exp(−(σ_liq·L_liq + σ_air·L_air)), σ = −ln(couleur)/distance (comme KHR_materials_volume).
  Remplace l'atténuation globale quand le milieu est actif.
- **Mousse** : α = 1 − exp(−densité·L_mousse). Sortie = (1 − α)·sortie + α·couleur·(ambiant + luminance du fond
  traversé)·(1 − F).
- **Passe arrière** : sans milieu (son segment sort de la paroi, pas du contenu).
- **Piège 1** : f, L, ior_eff, T et la mousse sont des variables (`toVar`) déclarées avant les branches `If`. Le milieu
  désactivé ne lit aucune donnée supplémentaire.
- **Vues de debug** : 3 = T, 1 = déplacement UV, 7 = r : fraction de liquide, g : fraction de mousse.

Réglages de la scène « bouteille » (panneau « Milieu de la bouteille ») :

| Paramètre | Valeur | Écart avec le ticket C10 |
|---|---|---|
| Niveau du liquide | 0,66 m au-dessus de la base (C9), soit y monde 0,70 | — |
| Liquide | `#3a0a06`, distance 0,45 m | 0,06 m : corps noir (couleur convertie en linéaire) ; 0,8 m : T46 échoue (0,60) |
| Air | `#e6f2ea`, distance 2 m | — |
| Mousse | `#ffa124`, densité 12 /m, épaisseur 2,5 cm, lueur ambiante 0,8 | `#ffc45a` : bande crème après tone mapping |

Tests (lab, scène « bouteille », préréglage « clair ») :

| Test | Résultat |
|---|---|
| T44 : milieu coupé par uniform ≡ graphe sans milieu (`mediumGraph = false`) au bit près, même page | PASS, empreintes identiques (895655787, égale à celle de la base v2.6 sur RTX 40) |
| T45 : ior effectif, déplacement UV goulot < 25 % du corps | PASS, 0,020 (corps 0,0127, goulot 0,00026) |
| T46 : transmittance centre < 0,5 × bord ; goulot > 0,8 | PASS, centre/bord 0,432 (0,068 / 0,157), goulot 0,997 |
| T47 : mousse sur fond blanc, bande > 1,3 × liquide dessous | PASS, 5,17 (bande 0,700, dessous 0,136) |
| T42 : lint WGSL avec le milieu actif (scène « bouteille ») | PASS, 0 signalement |

T44 compare, dans la même page, le verre au milieu coupé et la variante de compilation sans aucun nœud du milieu
(`GlassMaterial.mediumGraph = false`, graphe v2.6) : portable d'une machine à l'autre. L'empreinte de la base v2.6
sur la machine de référence est rapportée à titre d'information seulement (elle dépend du GPU et du pilote).

Limites :
- La mousse ne recevait pas le rétroéclairage (elle lisait le fond derrière la bouteille, pas le disque sous le verre).
  Mesure de C10 (rétroéclairage 1 contre 2, lignes 330 à 400 du cadre 740 px, corps et mousse) : écart de luminance
  linéaire au plus 2·10⁻⁵. **Corrigé par C17** (section suivante) : la mousse est éclairée par le bas.
- Les caustiques lisent l'ior et la teinte du verre seuls : le milieu n'y entre pas.
- Le milieu remplace l'atténuation globale (`attenuation*`) et ne se compose pas avec elle.
- Un seul point de sortie (pas de réfraction en sortie) ; l'ior effectif est un mélange linéaire par fraction.

Captures (`shots/`) : `bouteille-liquide.png` (vue standard, caustiques, rétroéclairage 1),
`bouteille-liquide-retro2.png` (rétroéclairage 2), `bouteille-liquide-goulot.png` (vue rapprochée, champ 14°).

## Diffusion dans le liquide (C17, scène « bouteille »)

La lumière du rétroéclairage entre par la base du verre et diffuse dans le liquide : la base rougeoie, la lueur décroît
en montant, la bande de mousse s'allume. Bloc « Diffusion » de `src/glass/transmissionNodes.ts` (après la mousse de
C10), uniforms `scatter` de `src/glass/uniforms.ts`, réglage `applyGlassScatter(glass, { liquid, foam, g, backlight,
baseY })` (aucune recompilation). Panneau « Diffusion dans le liquide » (scène « bouteille »).

Modèle (diffusion simple, source étendue sous le fond) :
- σs (1/m, par canal) du liquide et de la bande de mousse, phase de Henyey-Greenstein g = 0,6 (normalisée : 1 pour
  g = 0). σt = σa + σs(liquide), σa est l'absorption du liquide de C10.
- Marche de **8 pas** (`SCATTER_STEPS`, décalage IGN) sur la portion liquide du segment réfracté, mêmes fractions que C10
  (`fLiq` du premier segment ; segment de sortie avec l'ior effectif).
- Au point x : lumière reçue `L = backlight · exp(−σt · d)`, d = hauteur au-dessus de la face inférieure
  (`baseY` = `stage.socleTop`). Il n'y a pas de rayon d'ombre : la source est étendue sous le fond (approximation).
- Ajout : `Σ T(entrée → x) · σs(x) · phase(cos θ) · L · Δs`, avec cos θ = v · ŷ, sous le même `(1 − F)` que la
  transmission. σs(x) = σs de la mousse dans la bande [fillHeight − foamThickness, fillHeight], sinon σs du liquide.
- **Piège 1** : `S`, `σt`, `t0`, `Lout`, `dt`, `ph`, `ds`, `tk`, `yk` sont des `toVar` déclarés avant les branches et la
  boucle ; `dy1`, `pW` (position), `ign` (bruit) sont déclarés avant `If`.
- **Branche uniforme** : aucun pas si σs = 0 (liquide et mousse) ou rétroéclairage = 0. Vue de debug 8 : la diffusion
  seule (σs × lumière diffusée, avant transmission).
- **σs = 0 ≡ C10 au bit près** : `GlassMaterial.scatterGraph = false` compile le graphe sans aucun nœud de diffusion
  (même logique que `mediumGraph`). Le rétroéclairage est une source lue dans `stage.backlight.intensity` (lab : 0 hors
  scène « bouteille »).

Réglages du lab (défauts) : σs liquide 2,5 /m (blanc), σs mousse 2000 /m (blanc), g 0,6.
Pourquoi la mousse a besoin de σs si grand : le segment qui traverse la bande est presque horizontal, donc la bande ne
fournit que 2,5 cm de matière pour un chemin de 0,2 m, et la lumière qui l'atteint est déjà atténuée sur 0,62 m de
liquide foncé (σa ≈ 7 /m dans le rouge, 13 /m dans le vert). Avec σs = 25 /m la mousse ne change pas (+1 %) ; à 2000 /m
elle s'allume nettement. Le rouge domine donc la lueur : la lumière qui atteint le haut du liquide ne transporte que le rouge.

Tests (lab, scène « bouteille », préréglage « clair ») :

| Test | Résultat |
|---|---|
| T60 : σs = 0 (liquide et mousse, rétroéclairage 2) ≡ graphe sans nœud de diffusion, au bit près, même page ; deux cas (mousse C10 densité 12 /m, mousse nulle) ; contrôle σs > 0 : écart max 0,51 | PASS, empreintes identiques (1461370038 et 2260733857) |
| T61 : rétroéclairage 0 → 2 : luminance du bas du corps (0,10–0,16 m) × ≥ 1,5 ; lueur ajoutée (Y2 − Y0) décroissante, bas > milieu > haut | PASS, ×3,98 ; ajout 0,0268 > 0,0028 > 0,0004 |
| T42 : lint WGSL avec la diffusion active (6 scènes + pipeline) | PASS, 0 signalement |
| T44, T47, T48 : milieu coupé, mousse sur fond blanc, rétroéclairage 0 → 2 | PASS |

T61 (valeurs, rétroéclairage 0 puis 2, luminance linéaire moyenne d'une zone ± 0,05 m) :
bas 0,00900 → 0,03584 (×3,98) ; milieu 0,01543 → 0,01818 (×1,18) ; haut 0,02027 → 0,02068 (×1,02).
L'ordre de la luminance TOTALE ne peut pas tenir : le fond transmis à rétroéclairage 0 croît vers le haut (0,009 / 0,015 /
0,020, C10 et le décor vus à travers le verre), indépendamment de la diffusion. Le critère du ticket a donc été révisé par
Claude : l'ordre porte sur la part ajoutée par la diffusion (Y2 − Y0), qui décroît bien : bas 0,0268, milieu 0,0028,
haut 0,0004.

Captures (`shots/`, `tools/lueur-shot.mjs`) : `bouteille-lueur.png` (rétroéclairage 1,5), `bouteille-lueur-bl0.png`
(rétroéclairage 0), `bouteille-diffusion-seule.png` (vue 8, rétroéclairage 1,5).

Coût (banc, 1440p, lots saturés, GPU RTX 40 de la machine de développement, indicatif) : 3 configurations ajoutées,
« custom bouteille G1 + milieu C10 » et « + milieu + diffusion ». Deux exécutions : 0,89 / 0,82 ms (2 tours × 2 lots × 40
frames) puis 1,30 / 1,19 ms (4 tours × 3 lots × 60 frames). L'écart diffusion − milieu (−0,07 et −0,10 ms) est dans le
bruit du banc (±0,3 ms) : le coût de la marche de 8 pas n'est pas mesurable ici. Limite : dans le banc, la bouteille ne
couvre que 0,2 % du cadre (`coverage`), alors que la cible de la feuille de route est ≈ 40 % : la mesure réelle reste à
faire sur la scène « bouteille » au cadre de la page démo.

## Bulles de CO₂ (C14, scène « bouteille »)

`src/studio/bubbles.ts` : `new Bubbles(profile, fillHeight, opts)`, un `InstancedMesh` de 400 instances au plus, en
repère de la bouteille (base du verre à y = 0, comme `createBottle().profile`) ; la scène le pose à `socleTop`.
Rayon intérieur = rayon du profil à la hauteur courante − paroi nominale (3 mm × 4 = 12 mm). Rayons des bulles :
0,4 à 1,5 mm × 4, soit 1,6 à 6 mm.

- **Sites collés (150)** : fixes sur la paroi intérieure, tous dans le liquide : 75 juste sous la ligne, 75 dans le
  corps. (Il y en avait 60 dans l'air du goulot, au-dessus de la ligne : retirés, des bulles hors du liquide n'ont pas
  de sens.) Avec CO₂ > 0, un site sous la ligne se décroche à 0,01 /s × CO₂, puis se réattache après 2 à 6 s.
- **Bulles libres (250 emplacements)** : naissent au fond à 14 /s × CO₂ ; vitesse de montée 0,05 m/s × √(r / 4 mm) ±8 % ;
  croissance de 12 % jusqu'à la ligne ; oscillation latérale de 0,5 r à 1,5 Hz ; éclatement quand le sommet atteint la
  ligne (`onPop(y, r)`, pas encore branché à la mousse de C17). Toute position est ramenée dans le rayon intérieur.
- **CO₂ = 0** : toutes les instances sont retirées (aucune bulle). Le défaut du lab est 0 : le rendu des autres tests est inchangé.
- **Matériau transparent** (`MeshBasicNodeMaterial`, `transparent`, `depthWrite` false) : aucun cœur opaque. L'opacité est
  le liseré Fresnel (1 − |n·v|)³ × gain 3, plus le point spéculaire, × un fondu par taille apparente (une bulle sous ~1,5 px
  s'estompe au lieu de scintiller ; `setView` fournit caméra et pixels par mètre). La couleur est le reflet PMREM (niveau 0)
  désaturé à moitié, blanchi au point spéculaire. Le point spéculaire (lobe `specPower` 80, gain 2) est dirigé vers la boîte
  gauche du studio (`stage.rectLights[0]`). Le fond reste visible à travers la bulle ; l'éclaircissement seul ne peut pas
  l'assombrir (pas de bord plus sombre selon l'angle).
- **Couche 30** (`BACKDROP_ONLY_LAYER`) : les bulles sont dans les captures du verre (clean et passe arrière), donc vues et
  réfractées par le verre ; absentes du rendu principal (T55 d).
- Lab : curseur « CO₂ » (panneau « Bulles de CO₂ »), API `setBubbles`, `stepBubbles(s, dt)`, `renderMainLinear()`.
  Captures : `shots/bouteille-bulles.png` (gros plan du goulot, CO₂ 1, champ 14°, `node tools/bulles-shot.mjs`) et
  `shots/bulles-ensemble.png` (vue d'ensemble).
- Banc : configurations « custom bouteille G1 (sans bulles) » et « … + bulles CO₂ ». Mesure courte (4 lots de 40 frames,
  GPU de la machine de développement) : 0,866 ms contre 0,841 ms par frame, donc surcoût GPU non mesurable dans le bruit ;
  soumission CPU 0,23 ms contre 0,35 ms. **Mesure faite avant la révision du matériau** (transparence, fondu) : à refaire.

| Test | Résultat |
|---|---|
| T55 (CO₂ = 0 → 0 instance ; CO₂ = 1, 5 s : toutes les bulles dans le rayon intérieur ; bulles libres sous la ligne ; sites collés au-dessus de la ligne seulement dans la zone d'air, y ≤ 0,92 ; vitesse croissante avec le rayon ; couche 30 : captures oui, rendu principal sans verre non) | PASS. 218 instances actives, 218 dans le rayon intérieur, 0 hors profil. Bulles libres 71/71 sous la ligne. Sites collés 150 : 0 hors profil, 87 sous la ligne, 60 au-dessus, tous dans la zone d'air. Vitesses moyennes par tiers de rayon : 0,039 / 0,050 / 0,059 m/s. Captures : 974 texels différents avec la couche 30 ; rendu principal sans verre identique (0 différence) ; témoin sur la couche 0 : 1 726 différences. |
| T42 (lint WGSL, scène « bouteille » avec bulles actives) | PASS, 0 signalement |

Critère de T55 : toutes les bulles, libres et collées, sous la ligne de remplissage (les sites du goulot, au-dessus
de la ligne, ont été retirés). Le fondu fait que, dans la vue
d'ensemble, la plupart des bulles sont sous 1,5 px et invisibles : l'effet se voit en gros plan.

## Ordonnanceur de frame et ombres (v2.4)

`src/render/FrameScheduler.ts` : des passes nommées, exécutées seulement si une entrée déclarée a changé
(traqueurs : lumière, matrices des objets, paramètres) ou tant qu'une accumulation n'a pas convergé.
Dans le lab : `ombres` (soleil, opaques), `gi-geometrie` (opaques → BVH), `gi` (jusqu'à `gi.converged`),
`caustiques` (soleil, verre, paramètres, opaques ; jusqu'à `caustics.converged`). Captures du verre et rendu
principal restent par frame (ils dépendent de la caméra). Réglage « Tout recalculer à chaque frame » pour le pire cas.

Ombres du soleil : shadow map natif 2048², mis à jour par l'ordonnanceur (`shadow.autoUpdate = false`), filtre
PCSS maison (`src/render/pcssShadow.ts`) : recherche de bloqueurs (16 taps Vogel + IGN, `textureLoad`), pénombre
= (dRécepteur − dBloqueur) · tan(θ), PCF 16 taps dans ce rayon (1 à 24 texels). θ est le demi-angle du soleil,
partagé avec les caustiques douces (0,27° = soleil réel). Le verre ne projette pas d'ombre : ombre et lumière
sous le verre viennent de la carte de caustiques (E < 1 / E > 1). Détail d'implémentation : une texture n'a
qu'un sampler en WGSL, choisi par le premier nœud rencontré ; le filtre émet une comparaison avant les lectures brutes.

| Test | Résultat |
|---|---|
| T24 régression : textures de remplacement distinctes (backdrop ≠ profondeur arrière) | PASS |
| T23 ordonnanceur : scène statique → 0 passe ; soleil tourné → ombres 1, caustiques ≥ 1, GI jusqu'à convergence ; verre déplacé → caustiques seules | PASS |
## Épaisseur mesurée (`thicknessMode: 'measured'`)

La passe arrière écrit en MRT, dans `backsideTarget.textures[1]`, la distance caméra → face arrière la plus proche
(r ; 0 = décor). Les faces avant lisent ce texel au même pixel (`textureLoad`, sans mips ni filtrage) : épaisseur =
max(d_arrière − d_fragment, 0), bornée à 4 × thickness × échelle, utilisée pour le rayon de volume ET Beer-Lambert.
Repli sur l'épaisseur uniforme sans passe arrière (`backside: false`) ou là où la cible arrière n'a pas de verre.
Vue de debug 5 = épaisseur effective (r) et indicateur « mesurée » (g). Comparaison (dragon, ambre ; gauche
uniforme, droite mesurée) : `shots/thickness-compare.png` (`node tools/thickness-shot.mjs`).

## Surface mouillée : buée et gouttes (v2.6, scène « Vitre »)

`src/surface/WetGlass.ts` simule, dans l'espace UV d'un verre, la buée (relaxation vers une cible :
condensation / évaporation), la coalescence en microgouttes, des gouttes qui naissent dans la buée, grossissent
et coulent par à-coups en zigzag en essuyant leur trajet, la pluie, et l'essuyage au pointeur. Le verre lit ces
cartes via `GlassMaterial.setSurface(wet.inputs)` : normale perturbée par la pente réelle de l'eau (reflets,
Fresnel, réfraction), effet loupe des gouttes, buée = flou du fond + reflets mats + léger voile diffus.

```ts
const wet = new WetGlass(renderer, glassMesh);               // le mesh doit avoir des UV
wet.params.fogTarget = 0.8; wet.params.nucleation = 3;       // buée et gouttes de condensation
(glassMesh.material as GlassMaterial).setSurface(wet.inputs);
// par frame : wet.update(dt) ; essuyage : wet.wipe(u, v, rayon_m)
```

Coût : deux passes plein écran en 1024² par frame tant que la surface évolue (arrêt automatique : `wet.idle`),
plus 5 lectures de texture par pixel de verre. Limites : voir le plan (phase 7).

| Test | Résultat |
|---|---|
| T38 couche sèche ≈ verre nu ; couche détachée ≡ verre nu au bit près | PASS, écart 2.4e-04 ; détachée 0 |
| T39 buée dense : contraste du fond divisé par ≥ 2, luminance plausible | PASS, écart-type 0.2105 → 0.0854, moyenne 0.3625 → 0.5208 (voile éclairé par le soleil) |
| T40 goutte : coule dans le sens de la gravité et essuie la buée | PASS, v 0.85 → 0.579, buée sur le trajet 0.03 contre 0.842 |

**Piège TSL rencontré (troisième fois)** : une sous-expression partagée est émise là où elle est utilisée la
première fois. Utilisée d'abord dans une boucle qui ne tourne pas (0 impact), elle valait 0 partout ailleurs.
Règle du projet : `.toVar()` sur toute valeur lue dans plusieurs branches ou boucles.

## Surface mouillée sur forme courbe (C12, scène « bouteille »)

Surface mouillée sur le verre plein de la bouteille (C9), avec le givre activable par le curseur « Givre »
(défaut 0 : surface absente, rendu et tests T44/T47/T48 inchangés).

- **Carte d'écoulement** (`buildFlow`, CPU) : 64×64 texels. Chaque triangle donne la gravité (0, −1, 0) projetée sur son
  plan, exprimée sur les tangentes dP/du et dP/dv ; rasterisée dans la grille, moyenne pondérée par l'aire. Intensité =
  norme (corps : 1 ; plus la surface est horizontale, plus elle baisse). Les gouttes la lisent par bilinéaire
  (`flowAt`) : vitesse ∝ intensité, seuil de décrochage ∝ 1/√intensité. Pour un solide fermé dont les UV se
  recouvrent (boîte, cube), seule la nappe de la face la plus grande est gardée par texel.
- **Longueur du parallèle** par ligne v (`metersLocal`) : la descente CPU utilise la longueur locale (2πr). Les passes
  GPU gardent une seule métrique, celle du plus grand parallèle (0,779 m, le corps) : la maille de Voronoï et les
  capsules sont donc comprimées en u au col (rayon 0,036 m contre 0,12 m). Limite connue.
- **Couture** (option `wrapU`, activée sur la bouteille) : positions et différences en u modulo 1, cellules de Voronoï
  en nombre entier sur la circonférence (`nU = round(C / cellule)`), textures à bouclage en u.
- **Givre** (`params.frost`) : buée cible = givre, voile laiteux (opacité de la buée 0,22 → 0,75 à givre 1 : le diffus éclairé du matériau remplace la transmission), couverture initiale de microgouttes 0,9 × givre (à la remise à
  zéro), cellules de 3,5 mm × échelle (givre 0) à 1,5 mm × échelle (givre 1), nucléation ×(1 + 9·givre)
  pour la couverture, ×(1 + 3·givre) pour les gouttes, relief des microgouttes ×(1 + givre), reflet ∝ givre. Perles de givre : 120 /m²·s × givre × buée (rayon 0,8–2,2 mm × échelle), posées en impacts immobiles (gouttes rondes à bord sombre). Gouttes de condensation lancées à 1,02–1,30 fois le seuil de décrochage : elles coulent et laissent une traînée claire.
- **Optique** (`src/glass/surface.ts`) : loupe proportionnelle à l'épaisseur d'eau (hauteur en m / 3 mm, borné à 2) ; normale perturbée et loupe éteintes en incidence rasante (contour net de la silhouette) ;
  bord sombre (teinte du matériau × (1 − 0,75·smoothstep(0,8 ; 1,5) de la pente)) ; reflet : lobe spéculaire (puissance 160)
  de la lumière principale, demi-vecteur décalé de 0,45 vers le bas de la goutte, masqué par l'épaisseur d'eau.
- **Traînées perlées** : une gouttelette (0,4 à 1 mm × échelle) posée à 2,5 rayons derrière la goutte, à intervalles de
  0,8 à 2,4 rayons (irréguliers), hors de la capsule de la frame suivante.
- **Fin de coulure** : `onDripEnd(cb)` émet l'abscisse u une fois par goutte sortie par v < 0,02 ; compteur `drips`.

Coût mesuré (Windows, GPU matériel `PW_GPU=1`, 1024², mise à jour complète CPU + 2 passes, moyenne sur 300 mises à jour ; modèle de GPU non relevé) :
0,17 ms sans givre (une goutte), 0,26 ms avec givre 0,6, 0,30 ms avec givre 0,6 et 8 gouttes. Budget de la feuille de route : 0,4 ms.

| Test | Résultat |
|---|---|
| T49 carte d'écoulement = pente analytique |dy/ds| du profil à ±0,05 en 6 hauteurs ; direction (0 ; −1) sur le corps ; épaule < corps − 0,08 | PASS, écart maximal 0,0039 (corps 0,9999 et 1,000 ; épaule milieu 0,8764 contre 0,8750 ; épaule haut 0,9653 contre 0,9692 ; goulot 0,9972 contre 1,000) ; épaule − corps = −0,124 |
| T50 couture : goutte à u = 0,995 ≡ goutte à u = 0,495 au même décalage, écart < 5 % | PASS, écart 0,08 % (33 échantillons ; couture hors test : 0). Sensibilité vérifiée : sans `wrapU`, écart 100 %. |
| T51 coulure : sur le corps, distance en 1 s supérieure à celle sur l'épaule (même rayon, 9 mm) | PASS, corps 0,0404 m, épaule 0,0355 m (rapport 1,14) |
| T42 lint WGSL (bouteille avec surface mouillée active) | PASS, 0 signalement ; 30 programmes sur la bouteille |

## Flaque et socle mouillé (C15, scène « bouteille »)

`src/studio/stage.ts` (`createStage(...).puddle`) : une flaque au pied de la bouteille, sur le socle noir. Son volume V
(en coulures) croît de 1 à chaque coulure qui sort par le bas du verre et décroît en e^(−t/100 s) (temps réel, dans la
boucle). Rayon nominal R(V) = 0,26 · (1 − e^(−V/3)) m ; V = 0 : aucune flaque, rendu inchangé. La zone d'effet s'arrête à
R + 0,12 m.

- **Bord** : R · (1 ± 12,5 %), bruit de la texture statique 512² (`PUDDLE_MASK_SIZE`, trois octaves). **Gouttelettes** :
  Voronoï 3 × 3 de cellules de 2 cm, calottes de 2 à 6 mm, présentes hors de la flaque (densité ∝ 1 − e^(−V/3)).
  **Ménisque** : bourrelet de 2 mm de haut sur 6 mm de large au bord (pente réelle, comme `src/glass/surface.ts`).
- **Socle mouillé** (face supérieure seulement) : rugosité 0,15 → 0,04, albédo ×0,6, normale perturbée par la pente de l'eau.
  Le clearcoat (rugosité 0) reste inchangé : la rugosité se voit peu sur le socle noir ; l'indice visible est le bord.
- **Lueur du rétroéclairage** : `puddle.glow` s'ajoute à l'émission du socle (`add(caustics.receiverNode(), glow)`) :
  couleur du disque (qui porte déjà l'intensité de `setIntensity`) × 0,1 × S, S = W × max(e^(−(r − 0,10)/0,05), ménisque)
  + 0,3 × gouttelettes. Justification : le disque est un matériau émissif, pas une source, et la SpotLight est sous le plan du
  socle ; sans terme dédié, rien ne lumineux ne quitte le pied. La lueur vient du pied (rayon 0,10 m) et se diffuse dans le
  film d'eau au bord de la flaque ; elle s'annule à rétroéclairage 0 et hors flaque.
- **Coulures jusqu'au bas** (`src/surface/WetGlass.ts`) : là où la gravité projetée est tombée (v < 0,12 et intensité < 0,5),
  une goutte ne décroche plus, ne fond plus et descend à 0,03 m/s jusqu'à v < 0,02, où elle émet `onDripEnd`. Ailleurs
  (plaque, vitre, reste du verre) le comportement est inchangé.
- **API de test** : `emitDrip(n)` (même chemin que `onDripEnd`), `setPuddle(v)`, `puddleStep(s)`, `readPuddle()` (masque
  512² : W, lueur S, |pente|, rugosité), `stage.puddle.volume` / `radius`. Curseur « Flaque (coulures) » dans « Studio ».
- **Tests** : T56 (rayon croissant après 10 coulures ; rugosité moyenne de la zone mouillée 0,040 < 0,1 ; hors de l'anneau
  r > R + 0,125 m : W = 0, S = 0, pente 0, rugosité 0,15 ; volume 0 : S = 0 ; lueur de l'anneau à rétroéclairage 2 / 0 :
  rapport ≥ 1,3 ; image : pixels changés dans l'anneau + 40 px, plus les pixels de la silhouette du verre) et T56b (givre
  0,6, 60 s simulées : coulures réelles émises par `onDripEnd`, volume de la flaque = coulures, rayon croissant).

Limites : le film d'eau n'est pas un milieu transparent (aucune transmission ni réfraction de la flaque) ; les gouttelettes sont
un Voronoï 2 cm, possiblement scintillantes sous TRAA ; le volume sature (R = 0,26 m au-delà de ~10 coulures) ; le coût GPU de
la flaque n'est pas mesuré.

## Caustiques (module séparé)

```ts
const caustics = new CausticsManager(renderer, { extent: 2.6, center: new Vector3(0, 0.5, 0), dispersion: true });
floorMat.emissiveNode = caustics.receiverNode();     // récepteurs : + (E − 1) × diffus direct
caustics.addSource(glassMesh);                       // GlassMaterial requis (ior, teinte, atténuation lus)
// par frame, avant manager.capture() :
caustics.update(scene, sunLight, objetsÀMasquer);
```

Principe : caméra orthographique de la lumière → cartes positions récepteurs, faces avant/arrière du verre
(position, normale, ior, teinte). Une grille de `gridSize²` rayons est réfractée à l'entrée, sort par point fixe
sur la carte des faces arrière (TIR → poids 0), atteint le récepteur par point fixe, et dépose
`T1·T2·absorption·teinte × aire_source/aire_arrivée` en additif. Dispersion : trois grilles (ior ± Δ, Khronos).
Le panneau du lab règle azimut, élévation, intensité, caustiques on/off et dispersion.

Splat : les rayons sont calculés en compute, un par sommet de grille (buffers partagés par les tracés
R, G, B, successifs) ; le splat dessine une instance par case et chaque sommet lit les trois rayons de son
triangle, d'où un rapport d'aires exact par triangle (plus de dérivées écran). Un triangle dont le plus grand côté
fait moins de 2 px de la carte dépose son énergie dans le pixel de son barycentre ; un triangle plus fin que 1 px
est épaissi à 1 px. Sans cela, au foyer, les triangles deviennent plus petits que le pas sous-pixel du
rasteriseur et disparaissent avec leur énergie. Le défaut n'apparaissait qu'avec des cartes de géométrie lues en
bilinéaire (GPU ou SwiftShader récents, `float32-filterable`) : lues au plus proche (SwiftShader de Chromium 141),
des paquets de sommets voisins lisent la même normale et se translatent sans rétrécir. Mesures (boule claire,
GPU) : énergie conservée du splat 0,899 → 0,9515, pour un maximum de 0,9525 (4,75 % des rayons, rasants au bord
de la boule, sortent de la zone `extent` ; le test T15 exige 0,95, marge faible) ; écart au bilan exact par
triangle 0,1 % (arrondi demi-flottant de la carte E). Coût en recalcul à chaque frame : environ +0,2 ms en RGB
(mesure headless bruitée) ; nul en scène statique avec l'ordonnanceur.

Soleil étendu et accumulation : `softness` (demi-angle en degrés, 0.25 = soleil) tire à chaque `update()` une direction d'incidence
dans le cône (disque uniforme, suite R2 indexée par l'âge) ; seule la réfraction du splat la voit, la caméra de lumière (donc la lecture
par `receiverNode()`) reste sur la direction nominale. Avec `accumulate`, deux cibles ping-pong calculent `E_acc = mix(E_frame, E_prev, h)`,
`h = min(0.95, n/(n+1))` (moyenne exacte puis lissage) ; `caustics.map` désigne la carte accumulée courante, `converged` devient vrai à l'âge 32.
L'âge repasse à 0 (`invalidate()`, `reset()`) si la direction ou la couleur de la lumière, `dispersion`, `softness`, la matrice monde ou les
paramètres d'un verre (ior, teinte, atténuation) changent ; un décor récepteur modifié n'est pas détecté. `softness: 0` ou `accumulate: false` : comportement d'une seule direction.

Limites : une lumière directionnelle ; deux interfaces (pas de verre-dans-verre) ; une couche de récepteurs
(la plus proche de la lumière) ; atténuation/dispersion globales lues sur la première source ; zone couverte
fixe (`extent`) ; ombre de contact du lab masquée quand les caustiques sont actives (l'ombre vient des caustiques).

## Illumination globale (DDGI, module séparé)

Choix : **DDGI** (Majercik et al. 2019) plutôt que SSGI ou radiance cascades. Le SSGI ne voit que l'écran : il fuit
en bord d'image et derrière les objets. Les radiance cascades 3D en espace monde restent du domaine de la recherche
(mémoire, fuites des niveaux grossiers). Le DDGI est la solution temps réel éprouvée hors écran.
WebGPU n'a pas de ray tracing matériel, donc les rayons parcourent un BVH logiciel en compute.

```ts
const gi = new DDGIVolume(renderer, { min, max, spacing: 0.5, rays: 96 });
gi.applyTo(floorMat);                    // irradiance IBL diffuse remplacée par la GI (+ occlusion spéculaire)
gi.setGeometry(opaqueMeshes);            // BVH + atlas d'albédo cuit depuis les matériaux (statique)
// par frame : gi.update(scene, sun);   // tracé + mise à jour des atlas, bascules par uniforms (0 recompilation)
```

Par frame, chaque sonde lance R rayons (spirale de Fibonacci tournée au hasard). Au point touché :
albédo × (soleil + rayon d'ombre + irradiance du volume à la frame précédente, ce qui donne des rebonds multiples
par rétroaction). Un rayon perdu lit l'environnement. Atlas octaédriques : irradiance 8×8, visibilité 16×16
(moments de distance, test de Chebyshev contre les fuites). Hystérésis 0,97 en rampe (moyenne exacte au départ),
âge ramené à 3 quand le soleil ou l'environnement change.

| Test | Résultat |
|---|---|
| T18 four blanc : sondes sans géométrie = π ; sol seul GI ≡ IBL | PASS, écart 0 ; rapports 1,000 |
| T19 atelier : occlusion de l'environnement au pied du socle et du panneau vs décor seul ; rebond orangé | PASS, −15 % et −22 % ; sol libre −1 % ; R/B 1,41 contre 1,21 en IBL |
| T20 temporel : bruit frame à frame ; 60 frames après rotation du soleil ≡ reconvergence à froid | PASS, variation 1,0 % ; écart 9,4 % contre 13,1 % entre deux reconvergences à froid (basse qualité, 48 rayons) |

Limites : un seul soleil directionnel ; le verre n'est pas dans le BVH (la lumière qui le traverse relève des
caustiques) ; géométrie statique (reconstruire le BVH après un déplacement) ; albédo diffus seulement au point
touché ; un mur `MeshBasic` (non éclairé) émet sa couleur dans la GI ; tests sur SwiftShader en basse qualité
(1 m, 48 rayons), sauf T19 en qualité nominale.

**Bug corrigé au passage (caustiques)** : `normalWorld`/`normalView` sont des variables partagées que TSL
initialise à leur premier usage. Lues pour la première fois dans une branche `select`, elles restaient nulles
dans l'autre branche, et les récepteurs devenaient noirs quand les caustiques étaient coupées. Le calcul est
maintenant fait hors de la branche.

## Montée three r186 : audit

Comparaison des sources 0.185.1 et 0.186.1 (226 fichiers modifiés) et mesures sur GPU.

- **Verre** : la branche transmission de `PhysicalLightingModel.start()` (lignes 544–574) a la même structure qu'en
  r185 ; `GlassLightingModel` reste valide. La composition de `LightsNode` (`mix(totalDiffuse, backdrop, backdropAlpha)`)
  est inchangée. Hérités par le verre comme par le natif : compensation multi-diffusion du spéculaire direct
  (Turquin, remplace `BRDF_GGX_Multiscatter`) et diffus direct × (1 − F) (glTF fresnel_mix). Le natif lit
  désormais sa transmission relativement au viewport de la caméra ; sans effet ici (viewport plein écran).
  Suite : 27/27, T3 et T3b sans biais custom − natif.
- **Sol −10 % en IBL** (T19) : vient du PMREM, pas du modèle d'éclairage (le chemin du diffus IBL est identique).
  r186 remplace le flou du PMREM par un flou gaussien sphérique ; l'irradiance diffuse, lue dans son niveau
  de rugosité 1, s'écarte davantage de la vraie irradiance cosinus (`tools/irradiance-check.mjs`,
  RoomEnvironment) :

  | Normale | r185 PMREM / vérité | r186 PMREM / vérité |
  |---|---|---|
  | haut (sol) | 0,964 | 0,881 |
  | bas | 1,135 | 1,139 |
  | x | 1,150 | 1,138 |
  | z | 1,105 | 1,104 |
  | oblique | 0,957 | 0,932 |

  Les deux versions sont des approximations (±15 %) ; r186 assombrit surtout l'éclairage zénithal. Natif et
  custom sont touchés de la même façon. Pour le studio (C11), une irradiance diffuse par harmoniques sphériques
  (`LightProbe`) serait plus juste que le PMREM.
- **T20** (GI basse qualité, variation inter-frame maximale) : 1,2–2,0 % en r185, 1,6–3,1 % en r186 sur quatre
  passages chacun (seuil 3 % : un échec sur quatre). Mesure à queue lourde (maximum sur les frames) ; aucune cause
  unique isolée (la rugosité de cuisson de l'environnement de la GI ne l'explique pas). Test à fiabiliser.
- **Inchangés** (commentaires mis à jour) : alignement des lignes de `readRenderTargetPixelsAsync`, effacement des
  attaches MRT secondaires à (0, 0, 0, 1) (r186 ajoute `mrt.setClearColor`), `Textures.getMipLevels` et
  génération des mips par passes de rendu, chaîne `swizzle` du descripteur de vue.

## Écarts au plan v2.1 (trouvés en implémentant)

1. **LOD de rugosité (§6.4)** : `log2(texW) × r'` n'est pas invariant à l'échelle de capture (le flou double à
   l'échelle 0.5). Remplacé par `r'·log2(W) + log2(texW/W)`, W = largeur du drawing buffer (≡ natif à l'échelle 1).
2. **Jitter** : rayon exprimé en pixels du drawing buffer, réduit sous un effet de loupe
   (`clamp(footprint, 0.2, 1)`), sinon la lentille agrandit le flou de 3 à 4×. [heuristique]
3. **Passe arrière** : elle partageait `internalBlur` → flou appliqué deux fois. Le matériau arrière est fixé à
   1 échantillon, sans jitter.
4. **Faces arrière** : matériau séparé échangé pendant la passe (alternative C5) plutôt que muter `side` et la
   texture lue. Aucune réaffectation par frame, uniforms partagés.
5. **`dispersionNode`** non utilisé : le graphe custom lit son propre uniform, la dispersion native n'est jamais
   construite.
6. **Hors-image** : fondu vers l'UV écran seulement (pas de repli environnement).
7. **MSAA des captures** : option ×4, désactivée par défaut (lisse les arêtes agrandies, mais ×~4 mémoire).
8. **`depthWrite`** laissé à la valeur native (true).

## Limites connues

- Épaisseur mesurée en option (`thicknessMode: 'measured'`, défaut `'uniform'`) : longueur de la corde le long du
  rayon de VUE, appliquée au rayon réfracté (pas d'intersection), et première sortie seulement (face arrière la
  plus proche : un dragon concave n'est mesuré que jusqu'à sa première paroi). En mode uniforme, l'épaisseur reste
  estimée, avec une frontière visible là où le rayon avant sort de la silhouette arrière (même classe d'artefact
  que la double passe native `DoubleSide`).
- Technique écran : premier plan capturé, contenu hors image absent.
- Un volume par groupe ; `BACKDROP_ONLY` global.
- Les branches de debug (`debugView`) restent dans le shader du lab ; à retirer d'un build de production.

## Environnement de test (contournements, pas dans le code livré)

- La présentation d'un canvas WebGPU perd le device dans ce Chromium headless : le harnais remplace
  `getContext('webgpu')` par une texture hors écran relue en PNG.
- Ce Chromium 141 connaît une ancienne forme de `GPUTextureViewDescriptor.swizzle` : le harnais retire le champ.
- `readRenderTargetPixelsAsync` (r185, r186) renvoie des lignes alignées sur 256 octets sauf la dernière : géré dans le lab.

## Performance mesurée (v2.2, RTX 40 Ada, Chrome 155, lots saturés)

Détail : `shots/bench-v22.md`. Méthode : N frames soumises d'affilée puis `onSubmittedWorkDone` (toutes passes,
copies et mips comprises). La première méthode (timestamp queries) est abandonnée : elle ignore copies et mips
et laisse le GPU baisser sa fréquence entre deux frames.

- G1 : +0.51 ms (1440p et 4K) — budget 2.5 ms tenu avec ~5× de marge sur ce GPU.
- Capture clean partagée : G4 +1.81 → +0.97 ms en 4K (−47 %), G2 +0.91 → +0.67 ms. Coût marginal par groupe ≈ 0.15 ms (4K).
- Plafond de mips (8) : gain non démontré, sous le bruit ; conservé (mémoire, pas de coût mesurable).
- Sans flou interne, 8 échantillons coûtent comme 1 (raccourci par branche uniform).
- Natif : moins cher en 1440p (+0.22 ms), à égalité en 4K ; le custom se justifie par ses fonctions, pas par la performance.
- Un seul GPU haut de gamme mesuré : à requalifier sur une carte milieu de gamme.

### v2.4 : ordonnanceur et ombres (détail : `shots/bench-v24.md`)

- Scène statique : GI + caustiques RGB convergées puis arrêtées → +0.00 ms (contre +0.97 ms en recalcul continu
  en 1440p, +0.92 ms en 4K). La pile complète coûte alors le prix du verre seul.
- Ombres PCSS 1° (2048², 16 + 16 taps) : +0.18 ms (1440p), +0.28 ms (4K), shadow map rendu à chaque frame (pire cas).

### v2.3 : caustiques et GI (détail : `shots/bench-v23.md`)

- Caustiques RGB, recalculées à chaque frame : +0.58 ms (1440p), +0.53 ms (4K) ; blanches : +0.42/+0.34 ms.
  En scène statique, ne recalculer que si la lumière ou un verre bouge ramène ce coût à zéro.
- GI DDGI (2040 sondes × 96 rayons) : +0.43 ms, identique en 1440p et en 4K (coût en compute, pas en pixels).
- Pile complète (verre G1 + caustiques RGB + GI) : +1.54 ms (1440p), +1.86 ms (4K) sur la référence sans verre.

## Pipeline d'image (C16, `src/render/pipeline.ts`, scène « bouteille »)

Chaîne : passe de scène en MRT (`output`, `normal`, `velocity`, `metalrough`) → réflexions d'écran sur les métaux
(`ssr`) → TRAA (`traa`) → profondeur de champ (`dof`) → bloom (`bloom`) → sortie `RenderPipeline` (tone mapping de
`renderer.toneMapping` : AgX, ACES ou Neutral). Coupé par défaut ; le rendu direct est inchangé. Mode « Comparer »
(split) : chemin direct, sans TRAA.

API three r186 (imports exacts) : `RenderPipeline` depuis `three/webgpu` ; `pass`, `mrt`, `output`, `velocity`,
`normalView`, `materialMetalness`, `materialRoughness`, `vec4`, `uniform`, `convertToTexture`, `renderGroup` depuis
`three/tsl` ; `traa` (`three/addons/tsl/display/TRAANode.js`), `bloom` (`BloomNode.js`), `dof`
(`DepthOfFieldNode.js`), `ssr` (`SSRNode.js`) ; `AgXToneMapping`, `NeutralToneMapping` depuis `three/webgpu`.

**Décalage TRAA et verre (option C, PLAN_v2.5 §3.2).** TRAA décale la projection de la caméra pendant
`pipeline.render()` (rappel `OnBeforeRenderPipeline`) ; la capture du décor (`BackdropManager.capture`, appelée avant)
reste non décalée. Décalage de la frame : `_jitterIndex` de `TRAANode` (champ interne, lu avant le rendu) et la
séquence de Halton (2, 3) à 32 termes, recalculée (identique à `computeHaltonOffsets`, dont le module n'est pas typé).
En UV (y vers le bas) : Δ = ((0,5 − jx)/W ; (0,5 − jy)/H), W × H le drawing buffer. Vérifié contre
`camera.setViewOffset` de three : écart nul sur quatre décalages et trois points. Les faces avant du verre soustraient
Δ à leurs lectures du décor (`projectUV`, repli `edgeFade`, lecture de profondeur arrière, vue de debug 1) : la passe
arrière et la capture n'ont pas de compensation. Uniform partagé `glassJitterUV` (`setGroup(renderGroup)`), écrit par
`ImagePipeline.render()`, à zéro en rendu direct et quand `jitter` est coupé.

**Graphe du verre inchangé à décalage nul.** Empreintes FNV des rendus linéaires `custom` (boule, bouteille, plaque,
ambre avec flou 8, bouteille avec et sans milieu), même machine : identiques à `master` (9/9), avant et après le
changement. T6, T14, T38, T44 : PASS. T57 : pipeline à étages coupés − rendu direct = 0 en linéaire, 0 en affichage 8 bits.

**Mise au point.** Par défaut, la distance de mise au point est la distance caméra → cible de l'orbite, mise à jour à
chaque rendu (`updateDofFocus`, uniform `renderGroup`) ; régler le curseur coupe ce mode. Ouverture par défaut 4
(disque de flou = ouverture × CoC × taille d'un texel).

**Compilation et frames noires.** Mesuré : après reconfiguration du pipeline (étage, tone mapping, sortie linéaire), les
frames rendues avant la fin de la compilation asynchrone sont noires (écart-type nul). Attendre la compilation
(`compileAsync` du quad de sortie, `ImagePipeline.prepare()`) ou laisser 400 ms supprime le transitoire ; une rafale
de rendus synchrones ne le supprime pas. Le lab rend en direct tant que `ready` est faux ; les tests et captures
attendent `prepareImage()`.

**MSAA.** Le renderer garde `antialias: true` par défaut (canevas). Le pipeline exige le MSAA coupé (la copie de
profondeur de TRAA échoue avec MSAA) : `?aa=off`. Sans `aa=off`, le panneau affiche « indisponible » et désactive
l'interrupteur ; `setImage({ on: true })` est ignoré.

Réglages (panneau « Image ») : disponibilité, pipeline on/off, TRAA, compensation du décalage dans le verre, réflexions
d'écran, profondeur de champ, mise au point automatique, mise au point, ouverture, bloom (seuil, intensité), tone mapping.
Changer un étage reconstruit le graphe (une compilation) ; les nombres sont des uniforms.

| Test | Résultat |
|---|---|
| T57 : pipeline à étages coupés (ACES) ≡ rendu direct | PASS, écart max 0 en linéaire ; affichage 8 bits 0 |
| T58 : décalage d'UV du verre ≡ projection décalée de three (`setViewOffset` avec les paramètres de TRAANode, Halton de TAAUtils), 5 index × 3 points | PASS, écart max 9e-14 px. Mesure d'alignement sous TRAA rapportée à titre d'information (compensation active ≈ 1,7–2,1 %, forcée à 0 ≈ 1,3–1,4 %) |
| T59 : bloom autour d'un émetteur isolé (luminance 40, pixel 520 ; 101) | PASS, anneau 4–7 px ×1,34 (3,13 → 4,20) ; anneau 9–13 px 0,061 → 0,349 |
| T42 : lint WGSL, sortie du pipeline ajoutée (SSR, DoF, bloom, TRAA en entrée) | PASS, 0 signalement |

**T58 : analyse (ce qui ne discrimine pas).** Trois mesures de la même zone (disque à 0,7 du rayon, scène « boule »,
TRAA convergée, 16 frames après 32) :
- Bruit de référence (sans verre, deux passages) : 0,63 %. Une image TRAA convergée n'est pas reproductible à mieux que
  cela d'un passage à l'autre.
- Sans TRAA (aucun décalage, donc aucune compensation nécessaire), verre contre référence : 1,05 %. Le verre à ior 1
  n'est donc pas transparent au pixel près : environ 1 % d'écart de shading, indépendant de l'alignement.
- Balayage du facteur de compensation f (f = 1 : compensation exacte) : f = −1 : 1,64 % ; −0,5 : 1,57 % ; 0 : 1,54 % ;
  0,5 : 1,46 % ; 1 : 1,58 % ; 2 : 1,85 %. Le minimum n'est pas en f = 1 : un décalage de ±½ pixel ne change pas
  l'erreur au-delà du bruit (0,6 %) et du plancher de shading (1 %).
Conclusion (critère révisé par Claude) : une mesure d'image ne peut pas établir l'alignement sur cette scène ; T58 vérifie donc la
formule de façon déterministe et ne garde la mesure d'image qu'à titre d'information. Elle donne la compensation légèrement
moins bonne, ce qui est cohérent : compensé, chaque frame lit la capture en bilinéaire à une position décalée, et ce flou
s'ajoute au moyennage de la TRAA, alors que la référence sans verre n'a que ce moyennage ; l'écart reste sous le plancher.
Ancienne conclusion : ce test ne peut pas établir l'alignement sur cette scène. Pour le faire, il faut réduire le plancher de
shading (verre sans lumière transmise altérée) ou comparer des contours nets au sous-pixel, pas des moyennes sur un disque.
Le contrôle mathématique du décalage (ci-dessus) reste la seule preuve directe de la compensation.

**Profondeur de champ (mesure, `dofcheck`).** Netteté locale (écart-type après retrait d'un flou 5 × 5), zone socle :
0,0060 (coupé) → 0,0021 (ouverture 4) → 0,0011 (ouverture 8). Zone bouteille (corps) : 0,0775 → 0,0606 (ouverture 8),
ce qui est **inattendu** : le corps devrait rester net. Cause non identifiée (le profil de profondeur des faces avant
du verre, ou le bruit de l'échantillonnage du bokeh). Le fond (mur lisse) n'est pas mesurable avec cette métrique.

**Points à connaître.**
- Transitoire : voir « Compilation et frames noires » ; cause identifiée (compilation asynchrone), corrigée par `prepare()`.
- SSR : `reflectNonMetals = false` (défaut de `SSRNode`) : seuls les métaux (metalness > 0) sont tracés ; le verre
  (diélectrique) est masqué, le socle aussi (pas de réflexion d'écran). La composition `couleur + reflet` est une
  approximation (le reflet de repli sur l'environnement s'ajoute à l'éclairage déjà présent, non validé physiquement).
  Le SSR ne compile pas avec le FXC du Chromium de Playwright sous Windows (le lab reste sur le chemin direct avec
  `npm test` si l'étage est demandé) ; Chrome (DXC) le compile.
- Normales en HalfFloat (format par défaut de `PassNode`), sans encodage RG16. Vignettage et grain non faits.
- AgX éclaircit et désature le liquide (capture) : le choix de tone mapping ne doit pas être figé par défaut sans
  comparaison à l'image de référence (ACES donne un liquide plus saturé).
- Mode « Comparer » : chemin direct (sans TRAA), décalage nul.
- Non vérifié : traînées TRAA en mouvement de caméra (T27 non fait).

**Captures** (`tools/pipeline-shot.mjs`, Chrome DXC, scène « bouteille », givre 0,6, CO₂ 0,4, rétroéclairage 1,5) :
`shots/pipeline-avant.png` (direct, ACES) et `shots/pipeline-apres.png` (TRAA, bloom, DoF auto, SSR, AgX). L'après :
capsule et goulot nets, socle plus flou, liquide plus pâle (AgX). Par rapport à l'image 1 de la planche, il manque le
rouge-brun saturé du liquide, le dégradé rose du fond et le givre texturé ; le halo des hautes lumières reste discret.
Les écarts de rendu sont à la charge des tickets C13 (étiquette), et du réglage du tone mapping, pas du pipeline.

**Banc** (`src/bench/bench.ts`, lignes « pipeline »), même exécution et `?aa=off`, une passe de 2 lots de 20 frames
(indicatif, bruit ≈ 0,1–0,2 ms, canevas 2560 × 1440) :

| Configuration | Exécution 1 | Exécution 2 (après rebase) |
|---|---|---|
| custom G1 v2.2 (référence) | 0,72 ms | 0,70 ms |
| + pipeline seul | 0,81 ms | 0,60 ms (sous la référence : bruit) |
| + TRAA | 0,82 ms | 0,67 ms |
| + bloom + DoF | 1,63 ms | 1,69 ms |
| + SSR | 1,60 ms | 1,96 ms |

Coût incrémental indicatif de TRAA + bloom + DoF + SSR : 0,9 à 1,3 ms ; budget de la feuille de route : 2,5 ms.
La mesure de référence est celle de Claude, dans Chrome.

## Étiquette imprimée (C13, scène « bouteille »)

Marque **inventée** : « MORVELA », slogan « Pétillante, sans histoire », mentions factices (texte explicitement fictif),
code-barres sans chiffres, pied « 330 ML · FICTIF ». Nom en police cursive système (repli : cursive générique). Aucun
logo, typographie ou mise en page déposés. Le nom est un mot inventé, mais une recherche de marque reste à faire avant
tout usage réel.

**Placement.** `src/studio/label.ts` : `createLabelTexture({ seed })` (CanvasTexture 2048 × 1024, alpha = couverture de
l'encre) et `labelLayout(profile, metersPerV, { centreU, widthM, heightM, yBottom })`. Étiquette de 30 × 15 cm, de 36 à
51 cm au-dessus de la base du verre (sous la ligne de remplissage à 66 cm, au-dessus de la ceinture basse). Elle est
centrée sur le point du corps qui regarde la caméra par défaut (u = 0,099). Le rectangle est replié modulo 1 en u
(`fract`) : une étiquette à cheval sur la couture est dessinée une seule fois.
*Écart avec le ticket :* u ∈ [0,30 ; 0,70] tombe sur la face arrière de la caméra par défaut ; le centre est donc calculé
depuis la caméra (u0 = −0,097, du = 0,391, pli sur la couture). Hauteur choisie hors des zones de mesure de T45/T46
(25–35 cm) et de T48 (4–16 cm), ce qui permet de la laisser visible par défaut.

**API.** `GlassMaterial.setDecal(texture | null, { layout, inkColor?, relief?, enabled? })` ; `null` retire le décalque.
`decalGraph` (variante de compilation sans nœud du décalque, tests) ; `debugTransmission` (sortie = transmission de la
couche, tests). Lab : interrupteur « Étiquette » (section « Étiquette », scène « bouteille ») ; `setDecal({ on, ink,
relief })`. Décalque absent quand l'interrupteur est coupé (graphe sans nœud du décalque).

**Composition des couches** (`src/glass/surface.ts` : `buildDecalNodes`, `buildLayerNodes` ; `GlassMaterial.composeLayers`,
une seule fonction pour l'eau, la buée et l'encre) :

| Couche | Formule |
|---|---|
| couverture de l'encre | alpha(uv) × fenêtre du rectangle × `enabled` |
| encre sous la buée | couverture × (1 − 0,15 × buée) |
| transmission | base × (1 − buée × opacité) × (1 − encre) |
| rugosité | max(base, buée × r_buée, encre × 0,45) |
| couleur diffuse | mélange du matériau (bord sombre des gouttes) vers l'encre (bord sombre appliqué aussi à l'encre) |
| normale | eau + relief d'encre : différence centrée de la couverture floutée (mip 3, ±1,5 mm) × 0,05 mm |
| émissif | reflet des gouttes (eau seule) |

La condensation passe au-dessus de l'encre (normale de l'eau partout, gouttes et givre la recouvrent). Décalque absent
et pas d'eau : tous les nœuds reviennent à `null`, donc le graphe est celui de v2.6. Décalque posé mais désactivé
(uniform) : sortie identique au bit près à l'absence (T52).

**Tests** (`tools/tests.mjs`) :

| Test | Résultat |
|---|---|
| T52 décalque absent ≡ v2.6 au bit près, même page : absent, présent désactivé, variante `decalGraph = false`, absent bis ; avec et sans givre 0,6 ; contrôle : actif ≠ absent | PASS. Empreintes FNV identiques (412992325 sans givre, 489526533 avec givre) ; actif : 1 587 px différents. Aucune empreinte comparée à une constante |
| T53 encre opaque : transmission sur la sonde d'encre (filet supérieur) < 0,1 ; luminance de l'encre > verre voisin (4 mm au-dessus de l'étiquette) | PASS. Transmission encre 0,03, verre 1,00 ; Y encre 0,150, Y verre 0,00025 (le voisin est dans le liquide, sombre) |
| T54 givre 0,8 (20 s simulées) : contraste encre/verre plus faible que sec, mais > 1,5 | PASS. Sec 605 (liquide sombre derrière le voisin), givre 0,8 : 2,19 ; transmission encre 0,07, verre 0,50 |
| T42 lint WGSL, étiquette active et givre 0,6 sur la bouteille | PASS, 0 signalement sur 6 scènes + pipeline |

T53 lit la sortie de test `debugTransmission` (variante de compilation), et non `debugView 3` : dans le lab, `debugView 3`
affiche la transmission du milieu (T), pas le facteur de transmission de la couche.

**Captures** (`tools/bouteille-etiquette-shot.mjs`, serveur lancé et arrêté par le script, caméra à 0,6 m, distance
minimale d'orbite 0,2 m) : `shots/bouteille-etiquette.png` (corps, face caméra, sec), `shots/bouteille-etiquette-givre.png`
(givre 0,6, 20 s simulées), `shots/bouteille-etiquette-ensemble.png` (vue d'ensemble, givre 0,6).

**Limites.** Le relief de l'encre (0,05 mm) ne donne qu'une pente d'environ 0,02 : le relief reste invisible à l'écran.
La pente de l'eau utilise la métrique du plus grand parallèle (0,779 m, C12) et celle de l'encre le rayon de l'étiquette
(0,754 m) : écart d'environ 3 % entre les deux. À distance normale le canevas 2048 px est sous-échantillonné (mip) et
le texte devient flou ; les petits caractères ne se lisent qu'en gros plan. La couleur de l'encre (lumière studio) est
grise (Y ≈ 0,15 linéaire) : le blanc de la référence est plus franc. Le repli de police change selon la machine (Segoe Script
sous Windows). Décalque limité à la scène « bouteille ».

## Banc Cornell Box 2026 (`src/cornell/`)

Scène de Jakub Boksanský (CC0, [article](https://boksajak.github.io/blog/CornellBox2026)) avec ses images de référence à 2 millions d'échantillons : un juge extérieur pour Mutracer et Three GPU. Page à part du Studio, dont les moteurs sont liés à la bouteille.

```bash
npm run fetch:cornell      # assets/cornell-box-2026/, hors dépôt (97 Mo)
npm run build:cornell      # dist/cornell.html
node tools/serve.mjs . 5370
```

Page : `http://localhost:5370/dist/cornell.html`, avec moteur, caméra, lampe et volet de comparaison à la référence. Paramètres d'URL : `moteur`, `camera`, `lampe`, `hauteur`, `spp`, `rebonds`, `tons`, `expo`, `coupe`, `reference`.

Comparaison chiffrée : `npm run compare:cornell` (GPU réel : `PW_GPU=1`, `PW_CHROMIUM`), puis `python tools/score-cornell.py 2048`, qui écrit `shots/cornell/scores.json` et les planches `compare-<caméra>.png`.

- L'environnement est vu en miroir dans les références, décalé de 11 texels : la page le recale.
- La courbe de tons des références n'est pas publiée : le score applique aux deux moteurs une même courbe ajustée. Il juge la structure de l'image, pas l'énergie absolue.
- Three GPU n'échantillonne pas le cube émissif : six sources rectangulaires le remplacent, à la même géométrie et à la même luminance.
- `filterGlossyFactor` de Three GPU vaut 0 ici : à sa valeur par défaut, les caustiques disparaissent.

## Page Studio (C18, `src/studio/`)

Page plein cadre de la bouteille givrée : décor, verre, liquide, givre, étiquette, bulles, flaque et pipeline d'image
(TRAA, profondeur de champ, bloom, réflexions d'écran). Panneau « LIVE STUDIO » : Givre, CO₂ et Rétroéclairage. La caméra
suit une chorégraphie de 30 s (8 plans, splines de Catmull-Rom) ; une interaction la suspend 10 s simulées.

- **Construire** : `node tools/build.mjs` produit `dist/studio.html` (three local) et `dist/studio-artifact.html` (CDN).
- **Ouvrir** : `dist/studio.html` servi par `node tools/serve.mjs . 5181` (puis `http://localhost:5181/dist/studio.html`).
  Ajouter `?noloop` pour figer la page (les tests et la capture avancent le temps simulé eux-mêmes).
- **Mesurer** : banc `dist/bench-local.html?aa=off`, configuration « studio complet (tout actif, scène animée) », en
  2560×1440 puis 3840×2160 (menu de résolution). `?aa=off` est requis : le pipeline exige le MSAA du canevas coupé.
- **Capturer** : `node tools/studio-demo-shot.mjs` (son propre serveur, port 5181 par défaut, arrêté à la fin) écrit
  `shots/dbg-studio-30s.webm` (30 s simulées à 30 i/s, non versionné) et `shots/studio-plans.png` (les 8 plans).
- **Tests** : `tools/tests.mjs`, S1–S5 (chargement sans erreur WebGPU, curseurs → uniforms, caméra à t = 0 et 15 s,
  suspension par interaction, cadrage dans le décor : fond de scène remplacé par du vert pur, compté sur toute la
  boucle, avec un contrôle au cyclorama de 16 m). Comparaisons dans la même page.
  S6 balaie toutes les scènes (modèles et objets lus dans la page, plus le décor « or » ; 22 aujourd'hui, environ
  3,5 min sur GPU) : simulation, chaque tiroir et volet, givre là où il existe, ambiances, préréglages de qualité, mode
  appareil photo, débouchage ; échec sur toute erreur de page ou une image plate ou noire. S7 vérifie le repli des
  réflexions d'écran (ci-dessous).

**FXC (GPU Windows sans Chrome installé).** Avec `PW_GPU=1` et sans `PW_CHROMIUM`, le harnais coupe DXC (dxil.dll absent du
Chromium de Playwright) et FXC refuse le shader SSR (« FXC compile failed … SSRNode »). `tools/harness.mjs` exporte alors
`FXC_FALLBACK` = vrai, et les tests S1–S5 ouvrent la page avec `?nossr` (réflexions d'écran coupées, le reste du pipeline
est actif). Avec Chrome 155 (DXC), la page garde les réflexions d'écran et aucun paramètre n'est ajouté.
Sans `?nossr`, la page se replie seule : au premier refus du shader SSR (erreur WebGPU non capturée qui le nomme), elle
coupe l'étage (et le reflet du socle), avertit une fois dans la console et continue ; les préréglages de qualité s'en
passent ensuite. Test S7.

**Chargement.** La page ne compile plus la scène pour le canevas (`renderer.compileAsync(scene, camera)`) : le pipeline
d'image n'en utilise pas les pipelines. `BottleScene.prepare` compile le quad de sortie, puis les captures du verre en
asynchrone dans leurs vrais contextes (`BackdropManager.compileAsync` : cible, MRT et calques de chaque passe, gardés
jusqu'à la fin de sa compilation, car three r186 construit les nœuds après ses attentes), préchauffe trois frames et
attend la fin du travail du GPU (`queue.onSubmittedWorkDone`) avant « prêt ». La passe de scène ne se précompile pas :
rendue à l'intérieur du graphe d'image, elle reçoit de three r186 un WGSL aux déclarations dans un autre ordre que celui
de `compileAsync`, même avec sa cible et son MRT (`PassNode.compileAsync`), donc d'autres pipelines (mesuré) ; les siens
se créent au préchauffage. Pendant une recompilation du pipeline (préréglage, étage), la frame d'avant reste à l'écran au
lieu d'un rendu direct (dont les pipelines ne sont plus compilés). Mesuré (Chrome 155, RTX 40, 1280×720, soda, 6
chargements à froid de chaque version, en alternance) : avant, « prêt » vers 3,1 s puis l'image restait figée ≈ 3,4 s
(trous de 1,0 s, 0,3 s et 1,8 s), fluide vers 6,5 à 7,4 s ; maintenant « prêt » vers 5,0 à 5,5 s (une fois 6,9 s) et
aucun trou de plus de 100 ms ensuite. Compiler la mousse du débouchage à la demande est abandonné : sans précompilation
de la passe de scène, elle se compilerait en synchrone au clic (image figée près d'une seconde, mesuré).

Réglages d'ensemble : `STUDIO_DEFAULTS` dans `src/studio/assemble.ts` (liquide `#6a2410` sur 0,4 m, voile de buée 0,05,
verre `#fff9f4`, mousse peu lumineuse, bloom 0,15 au seuil 1,2, bulles à CO₂ 0,8, encre à 1,35, flaque initiale 0 et lueur
× 0,35, cyclorama élargi à 60 m : à 16 m, les plans de biais voient au-delà de ses bords). Ils ne changent aucun défaut
du lab ni du graphe du verre (`createStage` garde 16 m par défaut).

Limites : la première image lue après le chargement était plate parce que deux rendus du pipeline dans le même tick
relisaient la passe de scène précédente (PassNode : une passe par frameId) ; `ImagePipeline.render` avance désormais la
frame (T72b). Les deux rendus de S1 avant lecture sont gardés ; les deux premières frames après une reconfiguration
du pipeline sont plates (mesuré), d'où le préchauffage de trois frames. Une profondeur de champ d'ouverture 4 (défaut du
lab) rendait l'image plate à 1 à 2 m de la cible : l'ouverture de la page est 1,5.

### Rendu Studio (C20 : gouttes, mousse vue de dessus)

Réglages de la page (`STUDIO_DEFAULTS`) : `wet` = `nucleation` 6 (2,5 avant), `scale` 3 (2,5), `lens` 0,4 (0,25),
`glint` 2,5 (nouveau : gain du reflet des gouttes, 1 = valeur de v2.6) ; `medium.foamTop*` (mousse vue de dessus).
**Variante « avant »** : `STUDIO_DEFAULTS_C18` (réglages de C18), utilisée par la page avec `?c18` (tests T76–T77 et
planche avant/après `shots/studio-c20-avant-apres.png`).

- **Gouttes et coulures** (T76, Givre 40 %, 20 s simulées) : 60 gouttes de rayon ≥ 1 mm au lieu de 25, 11 coulures au
  pied au lieu de 2 ; reflet plus marqué. Les gouttes restent moins nettes que sur la référence.
- **Mousse vue de dessus** (`src/glass/transmissionNodes.ts`, variante de compilation `foamTop`) : pondération par l'angle
  de vue (|v·y| de 0,35 à 0,85) et par `foamTopAmount`. Vue de dessus : couche opaque, surface mate beige clair
  (`foamTopColor` #eadcc0) éclairée d'en haut par la lumière principale et l'ambiant (`foamTopGain` 0,5), pas par le fond
  traversé ; diffusion du rétroéclairage masquée (`foamTopScatter` 0). Le disque orange lumineux du plan 5 devient une
  mousse beige (T77) ; de côté, la bande jaune-orangé est inchangée. (Avant : `foamTopGain` 0, disque noir.)
- **Mousse détaillée** (C25, variante de compilation `foamDetail`, active dans le Studio, coupée sous `?c18`) : de côté,
  bulles écrasées contre la paroi (bruit de Worley sur la position du verre ; taille `foamCellSize` 0,012, bornée à 12 %
  de l'épaisseur de la bande, plus fines en bas ; effacées sous ~2,5 px par bulle), bas de la bande ondulé (± 22 % de
  l'épaisseur) et fondu dans le liquide sur 30 %, éclairage par la lumière principale (`setFoamLight`, mis à jour à chaque
  image) et par le studio, lueur du rétroéclairage dans la mousse au quart. Avec le terme de vue de dessus, l'effet s'efface
  entre |v·y| 0,25 et 0,55 : vue d'en haut, le rendu ci-dessus est inchangé (T77).
- **Col de mousse en 3D** (C25, `src/studio/foamHead.ts`, verres à bière avec la mousse détaillée) : dôme posé sur le
  buvant (4 mm au centre, profil (1 − t²)^0,45, bosses nulles au bord), relief des bulles par perturbation de la normale
  (calottes de Worley de 2 mm par plaques et de 0,7 mm partout, effacées de loin), creux plus sombres, vernis léger pour
  les reflets mouillés, ombres portées et reçues. Il fait le dessus de la mousse : le verre à bière passe `foamTopAmount`
  à 0, et la bande vue à travers la paroi garde la mousse détaillée sous tous les angles.
- **Flaque** (reprise par Claude) : options d'aspect de `createStage({ puddle })`, défauts = constantes de C15 (lab et
  T56/T56b inchangés) : bord, rugosité, albédo, liseré, spéculaire (C20), et `meniscusWidth`/`meniscusHeight` (bourrelet),
  `coatNormal`, `maxRadius`. Le reflet net du socle vient de son **vernis** (clearcoat 1, rugosité 0) : sans `coatNormal`,
  la pente de l'eau ne perturbait que la couche de base (floue), et ni le ménisque ni les gouttelettes ne pouvaient
  accrocher un reflet net. L'essai de C20 (rugosité 0,02, spéculaire × 3) renvoyait un reflet net du mur rose uniforme :
  disque rose mat. La page, d'après la référence : mare compacte (`maxRadius` 0,17), ménisque 16 mm × 14 mm, vernis qui
  suit l'eau, liseré lumineux à 0,6. T78 : rayon 0,147 au lieu de 0,225 à volume égal, reflets nets locaux 230 au lieu de
  138 dans la bande du pied.
- **Reflet de la bouteille dans le socle** : étage `coatSSR` du pipeline (faux par défaut). La cible MRT `metalrough`
  porte le vernis (`materialClearcoat`, canal b) ; avec `coatSSR`, les réflexions d'écran tracent aussi les surfaces
  vernies (poids `coatReflect` 0,12, rugosité `coatRoughness` 0,03, demi-résolution : coût non mesurable, contre +0,6 à
  +6 ms en pleine résolution). Pas de `mrtNode` sur le socle : les captures du verre (BackdropManager) rendent la scène
  dans des cibles sans MRT, où un `mrtNode` remplacerait la couleur du socle. T80 : la zone sous le pied s'éclaircit du
  reflet (+5 en luminance) ; étage recoupé, la zone retrouve sa luminance (écart < 0,5). Sous FXC (SSR coupé), T80 n'est pas mesuré.
- **Reflets du verre** : la page ne réglait pas la rugosité du verre, qui gardait la valeur par défaut de three (1) ; les
  reflets du verre étaient flous au maximum, et la bouteille paraissait dépolie quel que soit le givre (le voile de la
  buée à 0 ne changeait presque rien). Le lab, lui, la règle à 0 dans ses préréglages. La page la met à 0,04
  (`STUDIO_DEFAULTS.glass.roughness`). Sur le corps cylindrique, les boîtes du décor ne se reflètent que près de la
  silhouette (boîte gauche à 136° de l'axe de l'étiquette) : `createStage({ envBoxes })` construit un second environnement
  (`stage.highlightEnvironment`) avec une boîte frontale gauche (à 90° de cet axe, 1,4 m × 1,8 m, luminance 6) et le socle
  noir, donné en `envMap` au verre seul. Le décor garde son environnement : une boîte dans l'environnement de la scène
  éclairait tout le cyclorama. Sans le socle dans cet environnement, le bas d'un verre lisse reflétait le sol rose.
  Défaut de `envBoxes` : absent, pas de second environnement (lab inchangé). T81 : la bande du reflet passe de 69 à 135 de
  luminance par rapport à la page `?noenvbox`. L'environnement d'un matériau est fixé à sa compilation : changer
  `glass.envMap` dans la page, même avec `needsUpdate`, ne fait rien (d'où la variante de page).
- **Liquide** : rouge plus franc (`#891f0d` au lieu de `#6a2410`), distance d'absorption 0,25 m (0,4), diffusion 0,8 (2,5).
  À 2,5, la diffusion rendait le liquide laiteux ; à 0,4 m avec le verre clair, il laissait passer le fond clair et virait
  au saumon. T77 mesure la mousse seule, avec le liquide de C18 dans les deux pages (le liquide plus rouge remontait la
  saturation du disque vu de dessus) ; T80 demande + 1,5 au lieu de + 3 (reflet d'une bouteille plus sombre : + 2,3).
- **Reflets larges et doux** (T82) : la bande nette de la boîte frontale devient une tache large et douce, sur un corps
  resté rouge, comme sur la référence. Mesures dans la page (profil de luminance en travers du corps, voile de la buée
  coupé ou non) : le voile blanc de la buée, éclairé par l'environnement du verre, grisait le corps (plus la boîte est
  grande ou lumineuse, plus le corps grisait), et le centre du verre reflétait le noir du devant de la scène. Trois
  changements :
  - boîtes à diffuseur (`EnvBox.soft` : luminance en cloche jusqu'aux bords) : une boîte gauche de 3 m × 3,2 m et une
    boîte de face, faible et large, derrière la caméra des plans ; flux proche de celui de l'ancienne boîte nette ;
  - `WetParams.fogSheen` : rugosité des reflets de la buée dense, distincte de `fogRoughness` (qui floute aussi la
    transmission) ; 0,6 dans la page, négatif par défaut (= `fogRoughness`, lab inchangé). Les gouttes, qui effacent la
    buée, gardent des reflets nets ;
  - `GlassMaterial.setVeilTint(couleur)` : sous la ligne de remplissage, le voile de la buée prend la couleur de la lumière
    qui sort du liquide (`#ff9080`) au lieu du blanc du verre ; au-dessus (air), il reste blanc. Absent par défaut
    (graphe inchangé).

  T82, page normale contre `?nette` (réglages d'avant) : saturation du corps 0,35 → 0,44 (référence 0,37), centre du
  corps 47 → 86 de luminance, plus forte marche du profil 78 → 55 ; saturation du voile du goulot sans hausse (0,33 →
  0,25). Vue de dessus (plan 5), l'épaule reflète la boîte de face : le disque passe du rose au beige (Y 112 → 143,
  S 0,72 → 0,21). T77, qui mesure la mousse seule, ouvre donc sa page « après » en `?nette`.
- Coût : aucun travail de plus par image (deux environnements PMREM, construits une fois ; rugosité, teinte et milieu
  sont des uniforms).
- **Givre fin** (T83) : en gros plan, le corps de la référence est givré (un grain dense de microgouttelettes qui
  blanchit et pique le rouge) ; le nôtre n'avait qu'un voile lisse entre les perles. Les cellules de la carte de
  microgouttes font 3 × (3,5 − 2 × givre) ≈ 8 mm au studio, et la carte de 1024² ne descend pas sous ~1 mm sur une
  bouteille d'environ 1 m (unités de la scène). D'où un semis procédural calculé au fragment (`buildLayerNodes`,
  option `WetGlass({ grain: true })`, paramètres `grain` et `grainCell`, 4 mm de cellule en unités de la scène) :
  Voronoï en mètres (nombre entier de cellules sur la circonférence, couture), rayons de 0,1 à 0,42 cellule, 85 % des
  cellules occupées. Chaque microgouttelette perturbe la normale (aspect 0,4 : bord sombre), amincit le voile de 20 %
  (fenêtre claire) et renvoie la lumière principale (reflet des gouttes). Le grain s'éteint là où la buée est essuyée,
  sur les gouttes, et quand une cellule couvre moins de ~2 px (il est plein au-delà de 4 px) : seuls les gros plans le
  montrent, sans crénelage aux plans larges. Variante `?nograin`. T83 : énergie de détail du gros plan 0,83 → 2,26,
  luminance 47,9 → 49,0 ; plan 3 inchangé (2,45). Coût dans le bruit de mesure (6,4 ms par image en 1280 × 720 avec ou
  sans grain). Sans l'option (lab, `?c18`), le graphe du verre est celui de T82. Lisser la rugosité des reflets dans
  les microgouttelettes (eau lisse) n'a rien changé de visible : pas retenu.
- **Modèles de bouteille** (T85, `createBottle({ model })`, `?modele=…`) : `studio` (défaut de la page) garde le corps
  de C9 mais prend une épaule plus courte, un goulot conique plus large et une bague de verre (bague de transfert, lèvre
  ronde) aux proportions d'une bague couronne de 26 mm, coiffée d'une capsule couronne : dessus plat légèrement bombé
  avec un anneau imprimé, jupe courte à 21 plis (pli `signe(c)·|c|^0,6`, crêtes larges, creux francs) qui s'évase vers
  le bas, bord roulé et festonné. L'ancienne capsule était un cylindre cannelé aussi haut que large. `c9` est la bouteille
  d'origine (lab, banc, page `?c18`). Quatre silhouettes viennent de « Wine Bottles 01 » (Poly Haven, CC0) :
  `tools/silhouettes.mjs` coupe chaque maillage en tranches horizontales (rayon extérieur maximal des intersections
  triangle-plan) et écrit `src/studio/silhouettes.ts` ; la page refait un tour (LatheGeometry, mêmes UV) avec un fond
  rentrant, et une capsule de surbouchage en feuille métallisée. Seules les silhouettes sont reprises : le verre, le
  liquide, l'étiquette, le givre et les bulles restent ceux du studio, l'étiquette descend sous l'épaule sur les
  bouteilles à corps court. `node tools/studio-models-shot.mjs` écrit `shots/studio-modeles.png`.
- **Options du panneau** (T84) : bouton « Réglages » de la bande LIVE STUDIO. Modèle (recharge la page), plaque, lumière
  (intensité du soleil et des boîtes, direction du soleil, teinte, ambiance = intensité de l'environnement), affichage de
  la buée et du givre, et des gouttes. Les deux interrupteurs sont des masques au fragment (`WetGlass({ show: true })`,
  entrée `show` de la surface) : la simulation continue, réafficher montre l'état courant. Plaques : laque noire
  (d'origine), laque blanche, marbre, bois, béton, acier brossé ; textures 1k de Poly Haven (CC0 : Marble 01, Wood
  Table 001, Concrete Floor Worn 001) dans `assets/plaques`, copiées dans `dist/plaques`, échangées sans recompilation
  (`createStage({ plate: true })`, `Stage.setPlate`) ; le reflet de la plaque dans le verre suit (second environnement
  rendu dans la même cible). Le relief des textures reste sous le vernis, à demi-force : à pleine force sur le vernis,
  les reflets d'écran faisaient des blocs. L'état du panneau est écrit dans l'adresse (`givre`, `co2`, `retro`, `lum`,
  `dir`, `teinte`, `amb`, `buee`, `gouttes`, `plaque`). La page `?c18` garde les graphes d'avant (pas de masque, plaque
  fixe).
- **Panneau Moteur** (T86) : bouton « Moteur » de la bande, volet à droite (`src/studio/engine.ts`, sur le mini-framework
  du banc `src/lab/ui.ts`). Sept sections : verre (IOR, dispersion, épaisseur, rugosité, reflets, teinte, atténuation,
  échantillons, passe arrière), liquide et mousse, diffusion, buée et gouttes (paramètres de `WetGlass`), lumière et
  caustiques (élévation du soleil, douceur de l'ombre PCSS, caustiques), décor et étiquette (fond, flaque, encre), image
  (étages du pipeline, profondeur de champ, bloom, exposition, tone mapping). Chaque contrôle lit sa valeur sur la scène :
  ouvrir le panneau ne change pas l'image. Tout est en uniforms, sauf les étages d'image, le tone mapping et les
  échantillons (recompilation, rendu direct en attendant). `Stage.setBackground` re-rend désormais les environnements dans
  leurs cibles (mêmes textures, pas de recompilation des matériaux qui les lisent) ; `setBacklight` ne touche plus que la
  source de la diffusion. Réglages de session (non gardés dans l'adresse) ; « Valeurs d'origine » recharge la page.
- **Neutralité** (T79) : à `foamTopAmount` 0, le graphe rend au bit près comme sans le terme ; `glint` vaut 1 par défaut
  (`WET_DEFAULTS`) ; les options de `createStage` ont pour défauts les constantes de C15. Le lab est inchangé.
- **Coût** (page, Chrome 155, mesures alternées) : +0,4 ms environ en 1440p et en 4K (4K : 2,0 à 2,6 ms contre 1,6 à
  2,2 ms). Les mesures 4K varient fortement quand le GPU est chargé par d'autres programmes (jusqu'à 10 à 20 ms) :
  mesurer GPU au repos et alterner les deux versions.
- Lecture d'image : la première image lue après `advance` était sombre (passe de scène relue dans le même tick, corrigé
  dans `ImagePipeline.render`, T72b) ; les tests et la planche gardent huit rendus espacés avant lecture.

### Objets du lab dans le studio (`src/studio/objects.ts`)

Tiroir « Réglages » → **Catégorie** : « Bouteilles » (les six modèles, `?modele=…`) ou « Objets du lab » : dragon de
Stanford, boule, cube et nœud (`?objet=dragon|boule|cube|noeud`). Changer de catégorie ou d'objet recharge la page,
comme pour les modèles de bouteille ; le reste des réglages est gardé dans l'adresse.

- L'objet remplace le verre de la bouteille dans la même scène (`buildBottleScene(..., { object })`) : décor,
  lumières, caustiques, givre et gouttes, pipeline d'image et mode caméra sont les mêmes. Verre plein : sans milieu
  composite (liquide, mousse), capsule, bulles, étiquette ni débouchage (créés mais cachés, l'interface de la scène ne
  change pas). La page cache le curseur CO₂ et les boutons « Étiquette » et « Déboucher ».
- Tailles à l'échelle de la bouteille (1 unité de haut) : dragon de 1,1 de long posé sur le socle, boule de 0,72, cube
  de 0,52, nœud qui flotte comme dans le lab.
- Surface mouillée : UV des géométries de three.js ; le dragon, qui n'en a pas, reçoit une projection cylindrique
  autour de Y (copie sans index, couture corrigée triangle par triangle).
- Chorégraphie : les plans de la bouteille visent goulot, étiquette et capsule ; pour un objet, balancement lent
  autour de lui (rayon 2,6, azimut −0,5 à 0,7 rad comme les plans de la bouteille, au-delà on voit le bord du
  cyclorama), cible à mi-hauteur.
- Dragon : mention de licence affichée en haut à droite (usage non commercial, crédit obligatoire) ; la version CDN
  (`studio-artifact.html`) le lit en base64 (`dragon.b64.txt`), comme le lab.

**Bières** (troisième catégorie, `?objet=biere-blonde|biere-blanche|biere-ambree|biere-rousse|biere-brune`) : le verre
tulipe à pied des cinq bières modélisées dans Blender (`tools/copa-cola-blender.py`, rendu `shots/copa-cola-bieres.png`,
fichiers `assets/copa-cola/copa-cola-bieres*.glb`), une bière à la fois.

- Le glb n'est pas chargé : verre, bière et mousse y sont des maillages imbriqués, que le moteur ne voit pas l'un à
  travers l'autre. Le verre est refait en volume plein (profil TULIP du script, Catmull-Rom, longueur d'arc constante,
  fermé au buvant par la surface de la mousse), à l'échelle du studio (18,5 cm → 0,74 unité), et son contenu passe
  par le milieu composite (C10) : bière du fond du bol (5,32 cm) au col de mousse de 2,4 cm sous le buvant.
- `liquidBottom` (nouveau, `GlassMedium`) : sous cette hauteur, le segment compte comme « air », réglé à l'ior (1,5) et
  à l'atténuation du verre : pied et jambe pleins restent du verre clair. Défaut −1e6 : rendu de la bouteille inchangé
  (soustraction de 0 exactement). La bande de mousse est bornée au liquide ; sans ce bornage, un segment entier sous
  le fond avait une longueur de mousse négative (mousse en exponentielle croissante : image saturée de violet).
- Couleurs : absorption du script Blender (σ = densité × (1 − couleur) par mètre), convertie en couleur après 5 cm
  (exp(−0,05 σ)) ; mousses du script ; mousse de la boisson « bière » (ambiant 0,12, σs 90 : avec le σs du soda, elle
  s'allumait en orange). Diffusion dans le liquide σs 1 (lueur du rétroéclairage), 6 pour la blanche (trouble).
- Le choix de boisson (soda, bière, champagne) ne s'applique pas au verre à bière : `setDrink` garde son contenu.
- Pas de bulles (le module des bulles suit le profil de la bouteille et naît au fond, ici dans la jambe) ; chorégraphie
  plus proche (rayon 2,0).

**Canettes** (quatrième catégorie, `?objet=canette-glacons|canette|canette-alu|canette-alu-glacons`, `src/studio/can.ts`) :
canette de 33 cl (Ø 66,2 mm, 115,8 mm → 0,46 unité) en tour (fond bombé, anneau d'appui, col rétreint, sertissage,
couvercle en cuvette), languette extrudée et rivet.

- **Matériaux** : « imprimée » (marque fictive KRYO) : deux toiles, teinte des encres et masque d'opacité ; encre
  transparente = aluminium teinté (métal 1), encre opaque = pigment mat (métal 0), vernis (clearcoat) sur la bande
  imprimée. « Brute » : aluminium à stries d'étirage verticales. Couvercle et bac : stries circulaires. Reflets anisotropes
  (`anisotropyNode`, tangente tirée des UV) perpendiculaires aux stries ; opercule, bourrelet et anneau du rivet en relief
  (normale par gradient de hauteur en espace écran).
- **Condensation** : la surface mouillée (`WetGlass`) est posée sur le corps métallique (`buildLayerNodes` sans
  `GlassMaterial`) : normale des gouttes (aussi celle du vernis), bord sombre, reflet des gouttes ; la buée devient un voile
  mat qui garde la teinte de l'encre. Sans bac, les coulures remplissent la flaque.
- **Bac à glaçons** : bac en inox brossé, glaçons (cubes arrondis irréguliers, 2,4 à 3,1 cm) placés par carte de hauteur
  (point le plus bas parmi 28 essais, tas borné à 0,11 unité), fusionnés en un seul maillage : le verre de la scène, à
  l'ior de la glace (1,31), flou interne 0,25. Le moteur ne voit pas un verre à travers un autre : derrière un glaçon, on
  voit la canette et le décor, pas les autres glaçons. Fond bleu froid (`StudioObject.background`).
- Sans bac, le verre de la scène est caché et les caustiques coupées.
- Placement : après rotation, chaque glaçon est relevé au-dessus du fond et écarté de la canette le long du rayon ;
  un glaçon qui sort alors du bac est abandonné (53 glaçons placés sur 90 essayés). Avant ce contrôle, les coins des
  glaçons inclinés passaient sous le fond et dans la canette (T87 : 1 012 sommets dans la canette).

| Test | Résultat (Windows, RTX 40, Chrome 155 DXC, `PW_GPU=1`) |
|---|---|
| T87 géométrie : corps fermé sur l'axe, 115,8 × Ø 66,2 mm, bande imprimée sur le corps, couvercle et languette sur le panneau ; ≥ 40 glaçons dans le bac, hors de la canette, tas sous 70 % de sa hauteur ; périmètre de la surface mouillée = 2πR | PASS, 115,75 × r 33,10 mm ; bande r ≥ 30,6 mm ; languette r ≤ 15,3 mm ; 53 glaçons, r ≤ 0,444, y ≥ 0,007, 0 sommet dans la canette |
| T88 quatre variantes sans erreur ; bac → glaçons, caustiques, fond bleu ; sans bac → verre caché, caustiques coupées ; imprimée → vernis, corps bleu (≥ 30 % de pixels B > 1,4 R) ; brute sans bac → pas bleue (≤ 5 %) ; anisotropie | PASS, bleu 0,81 / 0,75 (imprimées), 0 (brute), 0,51 (brute dans le bac : reflet du fond bleu, non contrôlé) |
| T89 condensation sur le métal (givre 0,6, 30 s) : image changée, buée et gouttes masquables puis rendues, coulures et flaque | PASS, \|ΔY\| mouillé 21,4 (bruit 3,4), sans buée 16,1, sans gouttes 10,9, retour 0,02 % ; 13 coulures, flaque 10,9 |
| T90 dans le bac : coulures émises, flaque vide | PASS, 15 coulures, flaque 0 |

### Fruits : diffusion sous la surface (`src/render/subsurface.ts`, `src/studio/fruits.ts`)

Catégorie « Fruits » (`?objet=fruit-nature-morte|fruit-raisin-blanc|fruit-raisin-noir|fruit-raisin-rose|fruit-framboises|fruit-groseilles|fruit-agrumes|fruit-physalis|fruit-maquereau|fruit-scans`).
Le point de départ est la note PRMan « Subsurface scattering » : diffusion de Jensen 2001, bake en nuage de points,
`ptfilter`, puis brick map. Ici, tout se calcule à chaque image avec les méthodes de production actuelles :

- **Profil** : diffusion normalisée de Burley (Christensen et Burley 2015) au lieu du dipôle. Paramètres : albédo et
  libre parcours moyen par canal, ceux de la note et d'OpenPBR (`FRUIT_PROFILES`). Pomme : Jensen 2001 (1/σtr =
  6,96 / 6,6 / 1,89 mm) ; autres fruits : valeurs estimées, réglées sur le lancer de rayons.
- **Diffusion en espace écran** (Golubev 2018, méthode de HDRP) : les matériaux `SubsurfaceMaterial` écrivent leur
  diffus (direct, indirect, transmis) dans une 5ᵉ cible de la passe de scène (`sss`, rgba16f, alpha = profil + hachage
  du grain). L'étage, placé avant la TRAA, rééchantillonne ce diffus en 21 points selon la CDF inverse du profil
  (disque de Fibonacci tourné à chaque image) et le remplace : `output + flou − diffus`. Un grain ne déborde pas sur
  son voisin (comparaison des hachages).
- **Texture après diffusion** (« post-scatter » de HDRP) : la cible `sss` garde l'éclairement (diffus ÷ couleur de la
  surface) ; l'étage floute l'éclairement puis le remultiplie par la couleur nette du pixel, transmise dans les canaux
  libres des cibles normale (a) et vitesse (zw). Le pigment est dans la peau : pores du citron, points de la pomme,
  bosses du litchi, pruine et stries restent nets ; seule la lumière s'étale. Avant, la pomme virait à l'orange et
  les scans perdaient leur grain dès que la diffusion s'activait. Sur les scans, la peau filtre aussi la lumière
  transmise (`filter`) : une pomme rouge reste rouge en contre-jour.
- **Pépins vus à travers la pulpe** : le rayon de vue, réfracté par la peau (n = 1,34), croise les pépins du grain ;
  la couleur s'assombrit en tache floue (groseilles, raisin blanc).
- **Transmission par l'épaisseur** (Jimenez 2010, forme fermée de HDRP, T(t) = A/4 (e^(−t/d) + 3 e^(−t/3d))) : `t` est
  lu sur des cartes de profondeur 2048² serrées autour des fruits, une par lumière (soleil et contre-jour), refaites
  seulement quand une lumière tourne. Au-delà de l'épaisseur du fruit, la distance ne compte qu'à 22 % (air entre les
  grains). Les pépins (deux par grain de raisin et de groseille, un par drupe) arrêtent la lumière sur ce rayon.
  L'ambiance traverse aussi le fruit, d'après son épaisseur précalculée.
- **Occlusion par sommet** : rayons contre les sphères des fruits et le plan de la planche, calculés au chargement
  (0,3 s par grappe, 2,4 s pour la nature morte, framboises surtout), avec un rebond coloré dans les creux.
- **Lancer de rayons** : Mutracer reçoit les mêmes profils (`subsurfaceWeight`, `subsurfaceRadius`, `subsurfaceRadiusScale`)
  et fait une vraie marche aléatoire dans le volume. C'est la référence (`SHOTS_PT=512 node tools/fruits-shot.mjs …`).

Fruits générés : grappes tassées autour de leur rafle, avec pédicelles, pruine en plaques (voile mat bleuté) et point
pistillaire ; framboises en drupes sur réceptacle creux, avec style et duvet ; groseilles à stries et calice ; feuilles
de vigne à cinq lobes (carte de nervures dessinée au chargement, paroi mince). Scans Poly Haven CC0 (pomme, poires,
citron, citron vert, litchi, planche) : `assets/fruits/CREDITS.md`.

Scènes faites pour la transmission (contre-jour derrière les fruits) :

- **Tranches d'agrumes** (orange, pamplemousse rose, citron, citron vert), debout face à la lumière ou à plat : carte
  des quartiers dessinée au chargement (membranes ondulées, vésicules de jus, albédo, pépins du citron), quartiers en
  léger relief, face coupée jamais lisse (vésicules ouvertes lues sur la carte, coupe inégale, grain fin) sous un film
  de jus avec gouttelettes ; un seul profil de pulpe presque claire, la carte colore la
  lumière transmise (`filter`).
- **Physalis** (Physalis peruviana) : le calice est une lanterne de cinq lobes de papier attachée au pédoncule ;
  ouvert, il s'évase depuis la queue et la baie repose dans la coupe. Pose, ouverture, longueur, courbure et
  froissement changent d'un fruit et d'un lobe à l'autre ; carte en mailles veinées, lue à un endroit différent par
  chaque lobe ; une baie sortie de son calice. Paroi mince : le papier s'allume en contre-jour.
- **Groseilles à maquereau** : grains ovales vert clair, veines d'un pôle à l'autre, pépins visibles à travers la pulpe,
  poils raides, calice sec et queue.
- **Raisins, d'après des photos en contre-jour** : le raisin blanc s'allume vert-citron (profil réglé pour que le vert
  passe mieux que le rouge sur deux centimètres de pulpe), ses faisceaux vasculaires descendent du pédicelle le long des
  méridiens en lignes sombres, ses pépins se voient à travers la pulpe. Nouveau **raisin rosé** (type Red Globe) : peau
  marbrée de rouge sur fond jaune-vert, ponctuations claires, pruine blanche épaisse.
- **Framboises, d'après des photos en macro** : duvet de microfibres blanches dans la matière (lignes de niveau zéro de
  deux bruits, fondues en voile satiné quand elles deviennent plus fines qu'un pixel), styles dorés de 2,4 à 5 mm
  couchés et bouclés sur le fruit, drupes vernies.

L'étage accepte 12 profils (identifiant en demi-flottant : sous 16, son pas reste plus fin que le seuil des hachages).
Mutracer ne texture pas la couleur de diffusion : les tranches lui donnent la couleur de leur pulpe, la carte passe
par la part diffuse.

Panneau « Diffusion sous la surface » : interrupteur (comparaison), rayon de diffusion, translucidité, contre-jour et
sa direction ; uniforms seulement, état dans l'adresse (`sss`, `sssr`, `ssst`, `cj`, `cja`). La cible `sss` demande
`maxColorAttachmentBytesPerSample` ≥ 40 : en dessous, la page garde tout sauf le flou d'écran.

- **Construire et tester** (page isolée, serveur `studio-fruits`, port 5380) : `node tools/build-fruits.mjs`, puis
  `node tools/tests-fruits.mjs` (F1–F7 : profil, dix scènes, interrupteur, curseurs, occlusion, Mutracer, détail des
  scans gardé sous le flou).
- **Capturer** : `node tools/fruits-shot.mjs <objet> <png> [cam=x,y,z,tx,ty,tz] [paramètres]` ; `PERF=1` mesure le coût ;
  `node tools/fruits-compare.mjs a.png b.png sortie.png` assemble la planche de comparaison et l'écart.

| Mesure (RTX 4080, Chrome, `PW_GPU=1`) | Résultat |
|---|---|
| F1–F7 | 16/16 PASS (dix scènes) |
| Coût de la diffusion et de la transmission, nature morte en 1920×1080 | 7,82 ms par image contre 7,25 ms coupée (+0,57 ms) ; après la texture post-diffusion : 7,78 contre 7,83 ms, écart dans le bruit |
| Détail des scans, avec/sans diffusion (écart entre pixels voisins sur les fruits) | 0,69 quand le flou portait la couleur, 0,83 après (F7 exige 0,77) |
| Groseilles en gros plan, temps réel et Mutracer 256 spp | rouge des grains 93 à 134 contre 68 à 147 ; transmission des groseilles réglée à 0,5 sur cette référence (`shots/fruits/v6-close.png`, `v4-gros-close-pt.png`) |
| Raisin blanc, avec/sans diffusion | 48 % des pixels changés, écart moyen 25 niveaux (`shots/fruits/ab-blanc.png`) |
| Temps réel et Mutracer 512 spp, raisin blanc | mêmes teintes ; la référence est plus claire (lumière d'un grain à l'autre, éclairage général du lancer de rayons) (`shots/fruits/rt-pt-blanc.png`) |
| Bouteille, Lady Million, canette, dragon sur la même page | chargés sans erreur, sans cible `sss` |

Limites : un seul hachage par grain, donc deux fruits qui se touchent dans le même profil ne mélangent jamais leur
lumière ; flou en plan d'écran (sur une face rasante, le rayon est surestimé) ; pruine et stries absentes du lancer de
rayons (couleur par sommet seulement) ; occlusion fixe, fruits non manipulables ; les textures du citron et des poires
sont photographiées ternes et corrigées par une teinte (`tint` des scans), pas mesurées.

### Lumière indirecte, ombres de contact, reflets des vernis (pipeline d'image)

Étages ajoutés au pipeline (`src/render/pipeline.ts`), coupés par défaut, actifs d'office sur les fruits ; réglables
dans le volet Graphismes (section « Image ») et par l'adresse (`?gi=0|1`, `?contact=0|1`, `?tm=aces|agx|neutral`).

- **Lumière indirecte en espace écran** (`gi`, SSGINode de three r187, d'après SSRT3) : un rebond diffus entre les
  objets visibles et leur occlusion. Le rebond revient multiplié par la couleur diffuse du pixel, que la passe de scène
  range dans les canaux libres de la normale (a) et de la vitesse (zw) : aucun octet de plus par échantillon. Le nœud
  SSGI s'évalue en sa texture d'occlusion (rouge) : rebond et occlusion se lisent chacun sur sa texture
  (`getGINode()`, `getAONode()`). Rayon en fraction de l'écran (`giRadius`), occlusion appliquée à 35 % (les fruits ont
  la leur, calculée au chargement).
- **Ombres de contact** (`contactShadows`, SSSNode de three, ombres en espace écran) : passe de profondeur à matière
  unique, court lancer de rayons vers le soleil (`contactLight`), multiplié dans l'ombre de cette seule lumière par le
  contexte d'ombre de three (`builtinShadowContext`) ; la carte d'ombre reste en place.
- **Reflets d'écran des vernis** (`coatSSR`, déjà présent) activés sur les fruits : jus des tranches, drupes, grains.
- **Compression des couleurs** : Khronos PBR Neutral sur les fruits ; ACES écrasait les rouges très saturés (canal vert
  à 0 sur les groseilles). Mutracer n'a pas Neutral : le banc compare en ACES des deux côtés.
- **Anticrénelage spéculaire** (`specularAA`, `src/studio/material-detail.ts`, Kaplanyan et Hoffman 2016) : la variance
  de la normale élargit le lobe ; appliqué à toutes les matières des fruits (rugosité et vernis).
- **Diffusion** : échantillons pris dans le plan tangent de la surface puis projetés (sur une face rasante, le disque ne
  déborde plus) ; carte d'épaisseur à deux couches (entrée et sortie du premier objet vu de la lumière), à la place de
  l'ancienne part fixe d'air (22 %) : la lumière traverse l'épaisseur réelle du premier grain, puis au plus celle du
  fruit, le reste ne compte qu'à 10 %.
- **Banc chiffré** : `node tools/fruits-bench.mjs [scène…]` rend chaque scène en temps réel et dans Mutracer (même
  caméra, ACES, profondeur de champ coupée), mesure sur les seuls pixels des fruits (masque : un troisième rendu, fruits
  seuls sur fond noir) et écrit `shots/fruits/bench/report.md` (PSNR, luminance moyenne, rapports par canal). `EVAL=…`
  dans `tools/fruits-shot.mjs` exécute un réglage dans la page avant la capture (essais).

| Mesure (RTX 4080, Chrome, 2026-11-08) | Résultat |
|---|---|
| Coût, nature morte en 1920×1080 | 5,6 à 5,7 ms par image avec ou sans `gi` et `contactShadows` : sous le bruit de mesure (< 0,5 ms) |
| Autres objets (Lady Million, dragon, bouteille) | chargés sans erreur ; `?gi=1&contact=1` y donne ombre de contact et léger rebond |
| Banc, 9 scènes, 256 spp | luminance des fruits à ±35 % de Mutracer ; PSNR 14 à 19 dB (bruit à 256 spp, détails de surface absents de Mutracer : pruine, stries, duvet) |
| Défaut trouvé par le banc | raisin rosé : Mutracer recevait une peau blanche (la marbrure n'existe qu'en temps réel) ; corrigé, 12,6 → 17,4 dB |

Écarts restants : le temps réel est 20 à 35 % plus clair sur les fruits très translucides (groseilles, agrumes,
physalis, groseilles à maquereau, raisin blanc) ; les scans sont plus sombres et plus jaunes qu'en lancer de rayons
(leur correction de teinte `tint` et le filtre de peau n'existent qu'en temps réel).

Nouveautés de three r188 (jalon en cours, sortie prévue le 25 novembre 2026) utiles ici, à reprendre à la migration :
ombres colorées à travers les matières transmissives (#35343, #35351, pour le verre), `compileAsync()` réécrit
(#35359, les premières images noires après une reconfiguration), débruiteur SVGF (#35318, pour la SSGI), correction
des silhouettes sombres de la SSGI à résolution réduite (#35361 : la SSGI tourne donc ici en pleine résolution),
radiosité par lancer de rayons pour les lightmaps (#35302, remplaçant de VXGI), TRAA sans copie d'historique (#35299).

### Objectifs photo (C21, `src/render/lens.ts`)

Bouton **« Caméra »** (en-tête du panneau) : active le mode caméra et ouvre son tiroir, avec sept objectifs plein format
réels, de 16 à 135 mm (50 mm proposé d'abord), une ouverture (par tiers de diaphragme, de la pleine ouverture à la
fermeture maximale de l'objectif), « Garder le cadrage » et la mise au point au clic. Le bouton reste plein tant que le
mode est actif ; un second clic (ou « Revenir à la vue par défaut ») rend la vue par défaut : orbite, caméra virtuelle,
net sur la cible, étage `lens` absent du pipeline (la page rend comme avant). Adresse : `cam=1`, `objectif`
(`ef16-35`, `ef24-70`, `sigma35`, `ef50`, `ef85`, `ef100macro`, `ef135` ; un lien avec `objectif` seul ouvre aussi en
mode caméra), `diaph` (diaphragmes fermés), `cadrage=0`.

- **Données** : base [Lensfun](https://github.com/lensfun/lensfun) (`data/db`, données sous CC BY-SA 3.0), calibrations
  plein format : distorsion ptlens, TCA poly3, vignetage pa interpolé en diaphragmes entre les ouvertures calibrées.
  Normalisations de Lensfun (`libs/lensfun/modifier.cpp`) : r = 1 à 12 mm du centre pour la distorsion et la TCA, au
  coin (21,6 mm) pour le vignetage. Lames : fiches des constructeurs (5 lames droites pour l'EF 50 mm f/1.8 II, d'où les
  pentagones). Œil de chat : estimé (Lensfun ne décrit pas le vignetage mécanique).
- **Focale et cadrage** : capteur 36 × 24 mm recadré au format de la fenêtre ; « Garder le cadrage » recule la caméra
  du rapport focale / focale équivalente au champ de la page (≈ 42 mm) : le 16 mm s'approche (perspective accentuée), le
  135 mm recule (plans écrasés). Le recul ne vaut que pour la simulation et le rendu, l'orbite garde sa pose.
- **Profondeur de champ** (avant la TRAA, remplace l'étage `dof`) : lentille mince, rayon du cercle de confusion
  ½ f²/(N (s − f)) · (z − s)/z sur le capteur, converti en pixels ; échelle réelle de la scène réglable (bouteille de
  25 cm par défaut, panneau Moteur). Collecte sur 96 points d'une spirale de Vogel déformée en polygone du diaphragme
  (arrondi à pleine ouverture), coupée par l'œil de chat au bord de l'image, lue dans les mips d'une copie de l'image
  (une source ponctuelle reste un disque plein au lieu d'un nuage de points) ; deux couches (fond borné au flou du pixel,
  avant-plan composé par-dessus). Rotation des échantillons à chaque frame, lissée par la TRAA. Rayon borné à 3 % de la
  hauteur (réglable).
- **Mise au point au clic** (mode caméra seulement ; dans la vue par défaut, le clic ne fait que tourner) : un clic sans glisser (le glisser fait tourner l'orbite) lance un rayon depuis le pixel
  redressé de la distorsion (`CameraLens.imageToNdc`) sur les maillages visibles de la scène (sans les bulles) ; hors
  de toute surface, l'infini. Le point touché devient le point net, suivi quand la caméra bouge (profondeur sur l'axe de
  visée, depuis la caméra reculée) ; double-clic : retour à la cible de l'orbite. La bague rejoint la nouvelle distance
  en dioptries (1/s), constante de temps 0,12 s du temps simulé (immédiate pour un pas nul : `seek`, tests). Un
  collimateur se resserre à l'endroit du clic. API (vaut aussi pour l'étage `dof` sans objectif) : `__studio.focusAt(x,
  y)` (0..1, y vers le bas), `clearFocus()`, `focusPoint`.
- **Distorsion, TCA, vignetage** (dernier étage, après le bloom) : chaque canal remonte la TCA puis la distorsion
  (Newton) jusqu'à l'image rendue, dont le champ est élargi (`overscan`, 1 à 6 %) pour que les coins distordus restent
  couverts. Gains réglables dans le panneau Moteur (la TCA mesurée reste sous le pixel : ×10 à ×30 pour la voir).
- Limites : pas de fisheye (une seule projection perspective ne couvre pas 180°), pas de bokeh anamorphique, ni de
  reflets internes (flare) ; le bokeh d'avant-plan déborde moins qu'un vrai flou sur un fond net (collecte, pas de
  dispersion).

## Typographie en cartes volantes (C19, `src/type/`)

Page `dist/type.html` (CDN : `dist/type-artifact.html`) : trois séquences en boucle, inspirées de la référence sans la
copier (textes, polices et couleurs inventés). A : inscription en capitales à empattements, cartes qui partent du centre.
B : grand nombre en chiffres gras, cartes qui partent de près de la caméra. C : mot blanc sur noir, cartes sur des arcs.
Chaque séquence : assemblage (2,6 s), tenue, dispersion sur la courbe inverse, fondu. Le texte est découpé en fenêtres à
coupes droites ; chaque fenêtre est une carte plane à 8 × 8 mailles. Peu de grands morceaux, comme la référence : 70, 28 et
48 cartes par défaut (A, B, C), flexion 1,6 à 3,0 ; au-delà de quelques centaines, le texte paraît déchiqueté.

- **Construction.** `glyphTexture.ts` rend le bloc dans un canevas 2D : la texture ne porte que la couverture (alpha), l'encre
  est un uniform (sinon le filtrage mêle du noir aux bords). `layout.ts` découpe (pur, graine déterministe). `sequences.ts`
  : textes, couleurs, départs, règles d'arrivée, paramètres de flexion. `TypeCards.ts` : un seul maillage instancié
  (`InstancedBufferGeometry`), test alpha, double face, sans `instanceMatrix`. `stage.ts` : scène, caméra fixe, pipeline.
- **Trajectoire** (dans `positionNode`) : Bézier cubique du départ à la position finale, tangente finale = axe x du plan.
  Flexion : chaque sommet lit la courbe à son propre paramètre `t − x·k` (borné à [0, 1]) ; roulis autour de la tangente ;
  à `t = 1`, mix avec la position finale : la carte est posée au bit près. `trajectory.ts` en est le miroir CPU (T73).
- **Vitesse (point dur, three r186).** `VelocityNode` compare `positionLocal` (déformée) à `positionPrevious` (géométrie
  brute). Comme `Instance.js` (ligne 229), `positionPrevious` est réaffecté avec la même trajectoire au temps précédent
  (uniform `prevTime`). Sans cette correction, la vitesse est fausse et énorme : T72 mesure les deux (`correct` = 0 la retire).
- **Pipeline.** Deux étages optionnels de `pipeline.ts`, faux par défaut : `motionBlur` (après la TRAA) et `chroma` (après la
  profondeur de champ). L'aberration décale R vers l'extérieur et B vers le centre, proportionnellement au CoC recalculé avec
  la formule et les uniforms de la profondeur de champ : nulle sur le net, forte sur les cartes hors plan. Le fond sans
  géométrie (profondeur 1) compte comme net : sinon il bordait de jaune et de cyan le texte posé. Chaque étage lit la sortie
  du précédent (le bloom part de l'image aberrée). Le flou de mouvement
  n'utilise pas `motionBlur` de three : cet étage échantillonne n + 1 fois puis divise par n (gain de (n + 1)/n sur toute
  l'image, +6 % à 16 échantillons, même sans mouvement) ; `motionBlurNode` moyenne exactement n échantillons.
- **Polices.** Cinzel (empattements) et Anton (gras), licence OFL, chargées depuis Google Fonts à l'exécution (balise `<link>`,
  `document.fonts.load`, délai 3 s). **Aucun fichier de police n'est ajouté au dépôt** : pas de dossier `assets/fonts/`.
  Si le chargement échoue ou dépasse 3 s, repli sur les familles génériques serif et sans-serif gras ; `?nofont` force ce
  repli (les tests ne dépendent pas du réseau).
- **Ouvrir.** `dist/type.html` servi par `node tools/serve.mjs . 5182`. `?noloop` fige la page, `?seq=0|1|2` et `?t=…`
  choisissent le départ, `?nopipe` rend sans pipeline d'image.
- **Mesurer.** Banc `dist/bench-local.html?aa=off`, configurations « typo : … » (séquence B en vol, cumulatives : cartes seules,
  + DoF et TRAA, + flou de mouvement, + aberration et bloom), 500 cartes, en 2560 × 1440 puis 3840 × 2160. Mesuré
  (Chrome 155, RTX 40) : 0,25 à 0,36 ms par image en 1440p, 0,26 à 0,47 ms en 4K.
- **Capturer.** `node tools/type-shot.mjs` écrit `shots/type-planche.png` (les trois séquences à 25, 60 et 100 % de
  l'assemblage, puis les vues de mise au point de la séquence B) et `shots/dbg-type-20s.webm` (20 s simulées, non versionné).
- **Tests.** `tools/tests-type.mjs`, appelé par `tools/tests.mjs` : T70 (découpage), T71 (texte assemblé ≡ plan unique),
  T72 (vitesse, avec et sans correction), T73 (flexion), T74 (aberration liée au flou : texte posé sur tous les pixels, cartes proches avec et sans bloom), T75 (étages coupés), T42b (lint WGSL).
- **Limites.** Pas de réflexions d'écran dans cette page (le texte n'a pas de métal, et FXC refuse le shader SSR). Pas d'ombres.
  Le texte est rendu une fois par séquence (4096 px au plus). Les vues de mise au point sont celles du panneau (couleur par
  carte, normales, fil de fer). Les tests T73 mesurent le miroir CPU de la trajectoire, pas les sommets lus sur le GPU.

Choix Temps réel / Reflets avancés et FPS mesurés : [moteurs de rendu](docs/RENDER-MODES-2026-11-01.md).
