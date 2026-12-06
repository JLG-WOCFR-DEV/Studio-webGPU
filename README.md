<!-- readme-explicatif-fr -->

# Studio WebGPU · Comparer des matières et des moteurs de rendu

Mettre des objets 3D en scène, régler matières et lumière et confronter le résultat temps réel aux modes de rendu disponibles.

*Version documentée sur la branche `main`, révision `4decf608`.*

![Capture d’un aperçu de l’environnement](docs/readme/01-apercu.webp)

*Capture d’un aperçu de l’environnement* [Source](https://github.com/JLG-WOCFR-DEV/Studio-webGPU/blob/4decf608a56502d0b903ed9ddda1cfa7d97953f6/shots/preview-environment.png)

![Image d’un contrôle avec le réglage GI désactivé](docs/readme/02-apercu.webp)

*Image d’un contrôle avec le réglage GI désactivé* [Source](https://github.com/JLG-WOCFR-DEV/Studio-webGPU/blob/4decf608a56502d0b903ed9ddda1cfa7d97953f6/shots/gi2-off.png)

## L’idée centrale

Une même scène alimente plusieurs stratégies de rendu. Fixer la caméra, l’exposition et le matériau permet d’observer ce qui change avec les rebonds, les ombres, la réfraction ou le bruit de convergence.

## Suivre le code

- [`package.json`](https://github.com/JLG-WOCFR-DEV/Studio-webGPU/blob/4decf608a56502d0b903ed9ddda1cfa7d97953f6/package.json)
- [`src/render/pipeline.ts`](https://github.com/JLG-WOCFR-DEV/Studio-webGPU/blob/4decf608a56502d0b903ed9ddda1cfa7d97953f6/src/render/pipeline.ts)
- [`src/studio/liquidDynamics.ts`](https://github.com/JLG-WOCFR-DEV/Studio-webGPU/blob/4decf608a56502d0b903ed9ddda1cfa7d97953f6/src/studio/liquidDynamics.ts)
- [`src/studio/eyewear.ts`](https://github.com/JLG-WOCFR-DEV/Studio-webGPU/blob/4decf608a56502d0b903ed9ddda1cfa7d97953f6/src/studio/eyewear.ts)

## Stack technique

TypeScript, Three.js WebGPU et TSL, Mutracer et three-gpu-pathtracer, three-mesh-bvh, Jolt Physics et esbuild.

## Observer la lumière à scène constante

Le rendu temps réel compose des passes dont le budget doit tenir à chaque image. Un path tracer échantillonne des trajets de lumière et accumule plusieurs mesures par pixel. À cadrage fixe, la comparaison doit laisser le path tracing converger et conserver la même exposition.

Sur un matériau transmissif, l’indice de réfraction contrôle le changement de direction à l’interface. La rugosité élargit la distribution des directions. Une source petite et un fond à motifs permettent d’observer ces effets séparément. Pour les comparer, garder le fond, l’objet et la caméra au même endroit.

## Essayer

Charger une scène témoin, changer une matière à caméra constante et comparer le temps réel avec un mode de path tracing. Examiner le relief, les contacts et les hautes lumières.

## Pour aller plus loin

- [Guide d’origine](README-GUIDE.md)
- [Tutoriel Nodevember de yapitw, modèle éditorial](https://github.com/yapitw/nodevember/blob/main/2026/day02-furniture-v3-corner/tutorial/README.md)
- [Autre tutoriel Nodevember sur le sujet · Caustiques et verre](https://github.com/yapitw/nodevember/blob/main/2026/day17-caustics-v3-cut-glass/tutorial/README.md)
