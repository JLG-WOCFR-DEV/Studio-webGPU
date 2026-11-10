# Addon r187 retiré de r188, conservé pour le bake de lightmaps

Licence MIT : voir `LICENSE`.

| Fichier | Origine | Retiré par |
| --- | --- | --- |
| VXGIIrradiance.js | `three@0.187.0`, `examples/jsm/lighting/vxgi/VXGIIrradiance.js` | [PR #35302](https://github.com/mrdoob/three.js/pull/35302), fusionnée le 2026-11-02 (jalon r188) |

Seule adaptation : import relatif `./VXGIConeTracer.js` remplacé par `three/addons/lighting/vxgi/VXGIConeTracer.js`,
toujours présent dans r188 (`createConeTracer`, `gather`, inchangés).

Utilisé par `src/studio/lightmap.ts` et `src/lightmap/BakedGI.js`. Le remplaçant amont, `RayTracedRadiosity`,
ajoute `three-mesh-bvh`, ignore les textures et n'est pas progressif : essai dans `radiosite-proto-2026-11-04/BILAN.md`.
