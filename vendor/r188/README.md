# Addons r188 déjà fusionnés, utilisés avec le moteur r187

Licence MIT : voir `LICENSE`. Les fichiers restent séparés du paquet `three@0.187.0`.

| Fichier | PR | Source épinglée |
| --- | --- | --- |
| TRAANode.js | [#35299](https://github.com/mrdoob/three.js/pull/35299) | [2f606161d83780f36a0e3e233be6247e763f5f97](https://github.com/Mugen87/three.js/blob/2f606161d83780f36a0e3e233be6247e763f5f97/examples/jsm/tsl/display/TRAANode.js) |
| MotionBlur.js | [#35290](https://github.com/mrdoob/three.js/pull/35290) | [e640261f69841f7e20e9240f48be1d2f5193be49](https://github.com/spite/three.js/blob/e640261f69841f7e20e9240f48be1d2f5193be49/examples/jsm/tsl/display/MotionBlur.js) |

Seule adaptation du fichier TRAA : import relatif `../utils/TAAUtils.js` remplacé par `three/addons/tsl/utils/TAAUtils.js`.
Les déclarations `.d.ts` réexportent les interfaces compatibles de `@types/three@0.187.0`.

Les pages stables embarquent ces deux addons ; leur importmap reste entièrement épinglée à r187.
Après publication de r188, comparer les fichiers publiés et les tests avant de supprimer ces copies.
