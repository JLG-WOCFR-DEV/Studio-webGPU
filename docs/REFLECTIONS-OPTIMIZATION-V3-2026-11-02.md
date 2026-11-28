# Reflets avancés : transmission partagée à 2560 × 1440

Studio et Lab réutilisent désormais le résultat de transmission du verre entre le dessin source des reflets et le dessin final. Le résultat reste en RGBA32F, à la résolution du canevas, et est recalculé à chaque image. Aucun paramètre de résolution, échantillonnage, débruitage, givre ou gouttes n’est diminué. Temps réel reste le moteur par défaut.

## Mesures finales

Scène humide animée, caméra en mouvement, givre 40 %, DOF, bloom, TRAA et SSR du vernis actifs. Chrome installé, WebGPU natif, canevas **2560 × 1440**, densité 1. Les autres activités GPU du poste ne sont pas isolées. Les lots mesurent le temps complet CPU/GPU avec attente de fin ; ce n’est pas un temps de shader seul.

| Série | Version | FPS moyens | Coût complet moyen |
|---|---|---:|---:|
| Six paires finales AB/BA | Avant (v2) | 66,0 | 15,20 ms |
| Six paires finales AB/BA | Après (v3) | 67,2 | 14,95 ms |
| Contrôle indépendant, deux passages inversés | Temps réel | 104,4 | 9,37 ms |
| Contrôle indépendant, deux passages inversés | Avant (v2) | 65,7 | 15,98 ms |
| Contrôle indépendant, deux passages inversés | Après (v3) | 64,7 | 14,54 ms |

Les six paires finales donnent **2,6 % de baisse médiane du coût** (quatre paires favorables sur six, dont une quasi neutre) et **1,8 % de hausse médiane des FPS** (cinq paires sur six). Les moyennes du tableau correspondent à −1,7 % de coût et +1,8 % de FPS. Le contrôle indépendant donne −9,0 % de coût, mais **−1,5 % de FPS**. Le bénéfice de fluidité est donc modeste et variable, et l’écart avec Temps réel reste important.

L’essai préliminaire sans le garde-fou global de transparence/identifiants donnait environ +9,3 % de FPS et −9,4 % de coût en médiane sur six paires. Il est conservé dans `reflections-v3-cache-paired.json` mais **n’est pas le résultat final annoncé**. Les variations de charge et la différence de version interdisent d’attribuer la différence au seul garde-fou. Les résultats v2 de la session précédente (environ 104 FPS à cette résolution) ne sont pas directement comparables : dans la session actuelle, la même référence v2 tourne autour de 66 FPS, et Temps réel autour de 104 FPS au lieu de 163.

## Principe et limites

Le profil initial à 2560 × 1440 attribuait environ 1,93 ms au dessin source et 2,24 ms au dessin final, contre 0,63 ms au traçage SSR avancé. Cela a orienté le travail vers les calculs répétés du verre. Ces durées servent à localiser le coût ; elles ne sont pas comparables directement aux mesures réalisées plus tard sous une autre charge.

`GlassLightingModel.start()` offre deux points facultatifs au contexte du rendu : écrire le résultat de transmission, ou résoudre celui-ci. Le rendu standard conserve le calcul original. Le dessin source avancé écrit ce résultat dans une pièce jointe MRT supplémentaire ; le dessin final le lit si l’identifiant de surface à ce pixel correspond. Sinon, il recalcule normalement. Les éclairages et reflets propres au dessin final restent évalués dans celui-ci.

Le contexte source neutralise explicitement le lecteur hérité du dessin final, afin de ne jamais lire la texture en cours d’écriture. Le contexte final neutralise le point d’écriture. Le cache est désactivé pour les matériaux GlassMaterial transparents ou à mélange personnalisé, ainsi qu’au-delà de 2048 identifiants de surface, limite entière exacte des guides half-float. Les instances de nombre nul ne rendent pas le cache inutilisable.

Le chemin demande `float32-blendable`, au moins 48 octets de pièces jointes couleur par échantillon et 26 textures échantillonnées par shader. Les appareils ne remplissant pas ces conditions gardent le moteur avancé précédent, avec sa limite de 24 textures. Le cache appartient à la cible source et est libéré avec elle.

Coût mémoire supplémentaire : **56,25 Mio (58 982 400 octets)** à 2560 × 1440. C’est un échange mémoire/calcul, sans perte de précision. Les mesures concernent ce poste, où les capacités nécessaires sont disponibles.

## Qualité et tests

La référence v2 est figée dans `../reflections-optimization-v3-2026-11-02/studio-reflections-v2.{html,js}`, servie depuis `dist/` sous les mêmes noms. Les cinq scènes humide, métal, mouvement, givre seul et sec ont été comparées à **2560 × 1440**, densité 1, avec le pipeline photographique actif. Elles sont **identiques au bit près en HDR et pixel par pixel en PNG décodé**, sans valeur non finie ni erreur GPU. La scène en mouvement anime la caméra et la condensation. Aucun seuil n’est assoupli.

Le test dédié vérifie sur le vrai GPU l’identité entre cache actif et calcul original, la précision Float32, les valeurs finies, la désactivation pour verre transparent et débordement des identifiants, ainsi que la destruction de la texture. Il répète le rendu avec une limite d’adaptateur simulée à 32 octets pour valider le repli sans cache. Studio (commandes, préréglages, recapture, redimensionnement, destruction, repli) et les six variantes custom/native du Lab passent également.

La suite générale complète passe **87/87**, sans erreur de page. T78 conserve **423 pixels nets contre 261**, au seuil original. TypeScript et build réussis. Résultats archivés dans `shots/reflections-v3-full-suite.log` et `../reflections-optimization-v3-2026-11-02/test-results.json`.

## Piste abandonnée

Une préinitialisation de la profondeur du dessin final avec celle du dessin source a été mesurée, puis retirée : les images restaient identiques, mais le gain médian à 2560 × 1440 était seulement d’environ 1,7 %, et la petite résolution régressait. Son prototype est archivé dans `../reflections-optimization-v3-2026-11-02/depth-priming-probe.js`, sans utilisation par le produit.

## Reproduction

Serveur sur 5193, Chrome installé, WebGPU natif. Exécuter successivement, sans autre test GPU concurrent :

```powershell
$env:PORT='5193'
$env:PW_GPU='1'
$env:PW_CHROMIUM='C:/Program Files/Google/Chrome/Application/chrome.exe'
node tools/tests-glass-transmission-cache.mjs
$env:PAIR_BEFORE='studio-reflections-v2'
$env:PAIR_WIDTH='2560'
$env:PAIR_HEIGHT='1440'
$env:PAIR_OUTPUT='shots/reflections-v3-final-paired.json'
node tools/bench-reflections-paired.mjs
$env:OPT_BEFORE_PAGE='studio-reflections-v2.html'
$env:OPT_WIDTH='2560'
$env:OPT_HEIGHT='1440'
$env:OPT_OUTPUT='shots/reflections-v3-quality-2560'
node tools/compare-reflections-optimization.mjs
```

Mesures brutes : `shots/reflections-v3-{cache-paired,final-paired,benchmark-2560,quality,cache-tests}.json`. Captures et buffers : `shots/reflections-v3-quality-2560/`. Le comparatif visible est `dist/reflections-comparison.html` ; les deux optimisations précédentes restent dans les sections historiques.
