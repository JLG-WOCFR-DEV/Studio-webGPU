# 80 Mo envoyés au GPU par image — 10 novembre 2026

Le Studio envoyait 80 Mo de sommets au GPU à chaque image, flaques vides comprises. Corrigé : l'image de la bouteille en
1280 × 720 passe de **44,6 ms à 4,2 ms**.

## Constat

En cherchant pourquoi baisser la résolution ne changeait pas la cadence, le profil processeur d'une image
(`tools/profile-frame.mjs`, profil d'échantillonnage de Chrome) a donné :

| Par image, 1280 × 720, givre 40 % | Avant | Après |
| --- | --- | --- |
| Image terminée (processeur + GPU) | 44,6 ms | 4,2 ms |
| Temps processeur de `render()` | 43,1 ms | 2,9 ms |
| dont appels WebGPU natifs | 37,0 ms | 1,1 ms |
| dont `queue.writeBuffer` | 26,9 ms | 0,06 ms |
| dont JavaScript de three | 5,8 ms | 1,7 ms |
| dont JavaScript de l'app | 0,17 ms | 0,07 ms |
| Octets passés à `writeBuffer` | 80,5 Mo en 158 appels | 6,4 Kio en 80 appels |
| Rendus par image (scène 5 fois, le reste en passes plein écran) | 37 | 37 |

Le JavaScript n'était pas en cause : le temps partait dans l'envoi de tampons.

## Cause

`Attributes.update()` du WebGPURenderer de three (r187 comme r188) :

```js
if ( data.version < attribute.version || attribute.usage === DynamicDrawUsage ) this.backend.updateAttribute( attribute );
```

Un attribut marqué `DynamicDrawUsage` est renvoyé **en entier, à chaque rendu de scène**, qu'il ait changé ou non, et
même si son maillage ne dessine rien (plage de dessin nulle). Le Studio fait cinq rendus de scène par image (la passe
principale, les captures du verre et les passes annexes), plus celui du miroir du socle.

Les deux grilles des flaques (`liquidSpill.ts`, 384² et 256² sommets, quatre attributs et un index chacune) étaient
marquées ainsi : 16 Mo par rendu, 80 Mo par image. Leurs plages de mise à jour partielles, posées avec soin, étaient
effacées après le premier envoi et ne servaient plus.

## Correction

`setUsage(DynamicDrawUsage)` retiré partout où le code pose déjà `needsUpdate` quand les données changent :

- `src/studio/liquidSpill.ts` : grilles des flaques, tubes des jets, épaisseur des gouttes ;
- `src/studio/liquidInterior.ts` : crêtes du liquide ;
- `src/studio/decor.ts` : nappe à vagues (décor encore non commité le 10 novembre : absent du commit de cette correction,
  la modification est dans l'arbre de travail).

Sous WebGPU, ce marquage ne change pas la façon dont le tampon est créé : il ne faisait que forcer ces envois.
**Règle pour la suite : pas de `DynamicDrawUsage` dans ce projet, `needsUpdate` (et `addUpdateRange`) suffisent.**

## Effet sur la cadence

`tools/bench-upscale.mjs`, bouteille givrée, préréglage « Élevé », image fixe, Chrome sans interface. Unreal Editor
occupait le GPU par intermittence : deux passes, l'une GPU presque libre, l'autre chargé.

| 3840 × 2160 | GPU presque libre | GPU chargé par Unreal |
| --- | --- | --- |
| 100 % | 10,3 ms (97 i/s) | 20,0 ms (50 i/s) |
| 67 % TAAU | 7,5 ms (133 i/s) | 13,3 ms (75 i/s) |
| 50 % TAAU | 7,3 ms (137 i/s) | 9,1 ms (110 i/s) |

Avant la correction, la même image prenait environ 32 ms quelle que soit la résolution, de 720p à 4K : le processeur
plafonnait tout, et le suréchantillonnage temporel ne pouvait rien gagner. Maintenant le GPU redevient la limite, et
l'échelle de rendu agit : sous charge, 67 % fait passer la 4K de 50 à 75 images par seconde.

Ces durées sont celles d'un rendu en rafale, sans attente de l'écran : dans la page, la cadence est plafonnée par le
rafraîchissement du moniteur. Une scène animée (versement, flaques qui s'étalent) coûte plus, puisque les grilles
changent alors réellement.

## Vérification

GPU matériel, Chrome installé, journaux dans `../tampons-2026-11-10/`. Toutes réussies après la correction :

- fluides : `tests-fluids`, `tests-fluid-effects`, `tests-fluid-dynamics`, `tests-manipulation`, `tests-gestes` (17/17,
  dont « aucun gel à la première goutte, au premier ballottement ni au premier débouchage ») ;
- décors et eau : `tests-hall-water` (Studio et Reflets avancés), `tests-cedea` (versement d'eau et remise à zéro) ;
- `tests-upscale` 7/7, `tests-r188`, suite générale **88/88**.

La capture `shots/gestes-posee-jet.png` de cette série montre les flaques dessinées sur le socle après un jet : les
grilles se mettent toujours à jour quand le liquide bouge.

Non mesuré : le coût d'une image pendant un versement, quand les grilles changent réellement, ni l'effet sur un
téléphone. Les durées viennent d'un Chrome sans interface, sur une machine partagée avec d'autres programmes.
