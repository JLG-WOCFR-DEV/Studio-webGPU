# C6 — Banc : configurations VXGI et comparaison DDGI (phase 6, après les API de Claude)

Branche : `codex/C6-banc-gi`. Prérequis : phases 3 et 4 fusionnées. NE PAS lancer avant.

## Pourquoi
Comparer le coût des deux GI et des nouveaux effets sur la même scène de banc.

## Périmètre
`src/bench/bench.ts`, `src/bench/bench.template.html`, `shots/bench-v25.md`.

## À faire
Ajouter au banc les configurations suivantes, en réutilisant les API posées par Claude (lis
`src/render/`, `src/gi/`, le README à jour) ; nomme-les exactement ainsi :
- `custom G1 pipeline sans TRAA`, `custom G1 pipeline + TRAA`, `custom G1 pipeline + TRAA + SSR`
- `custom G1 + VXGI hors écran + reflets` (recalcul de la lumière chaque frame), et la même en scène statique
- `custom G1 + DDGI`, `custom G1 + VXGI diffus (post)`
- `custom G1 + volume opale 8 pas`, `custom G1 + volume opale 16 pas`
Mettre à jour le texte « Les N configurations » du gabarit.

## Critères d'acceptation
- Toutes les configurations tournent sans erreur en headless (2 lots courts : `__bench.run(noms, 1, undefined, 1, 2)`).
- `shots/bench-v25.md` : tableau vide prêt à remplir (les mesures GPU sont faites dans Chrome).
