# Choix du moteur et mesures de fluidité

Mise à jour du 2 novembre : les Reflets avancés ont été optimisés à image conservée. Voir [les dernières mesures en animation et la validation](REFLECTIONS-OPTIMIZATION-V2-2026-11-02.md). Les tableaux ci-dessous décrivent la version antérieure à ces optimisations.

Le Studio et le Lab proposent **Temps réel** et **Reflets avancés** dans leur sélecteur de moteur. Le Studio conserve aussi Lightmap et Mutracer. La navigation ne contient que Lab et Studio ; le panneau expérimental a été retiré. Le changement de moteur de reflets recharge la page : cadrage, paramètres URL et étages d’image transférés dans le Studio ; état du panneau transféré dans le Lab. La simulation repart au chargement.

## Résultats sur ce poste

Chrome installé, WebGPU natif NVIDIA/Lovelace, densité 1. Deux passages par moteur, ordre AB puis BA, une seule page de test à la fois. Même caméra, matériaux et options dans chaque paire. Compilation puis 32 images terminées et 2 secondes de chauffe exclues ; 4 secondes de mesure rAF ; trois lots de 32 images suivis d’une attente de fin GPU. Givre 40 %, 64 gouttes et simulation figée pour le Studio ; SSR/TRAA/vernis actifs, DoF et bloom coupés. Le Lab utilise la bouteille, GI coupée pour ce benchmark. Le coût complet est un temps de lot CPU+GPU par image, pas un timestamp GPU isolé. Les FPS ne représentent pas la simulation dynamique complète.

| Vue | Canevas | Temps réel | Reflets avancés | Écart FPS | Coût complet (TR → avancé) |
|---|---|---:|---:|---:|---:|
| Studio, verre humide | 900 × 600 | 164.9 FPS | 163.8 FPS | -0.7 % | 2.71 → 4.28 ms |
| Studio, métal | 900 × 600 | 164.8 FPS | 163.5 FPS | -0.8 % | 2.36 → 3.62 ms |
| Lab, bouteille | 540 × 600 | 164.8 FPS | 164.7 FPS | -0.1 % | 2.35 → 1.97 ms |
| Studio, verre humide | 1440 × 900 | 162.5 FPS | 107.8 FPS | -33.7 % | 4.37 → 8.52 ms |
| Studio, métal | 1440 × 900 | 161.2 FPS | 92.5 FPS | -42.6 % | 3.43 → 9.15 ms |

À faible résolution, le plafond observé autour de 165 FPS masque le coût supplémentaire. À 1440 × 900, les reflets avancés sont nettement plus lents sur les deux vues. **Temps réel reste le moteur par défaut** : le critère « meilleur visuellement et plus fluide » n’est pas rempli. L’apparence des reflets métalliques peut être préférable selon la scène, les captures précédentes montrent des gouttes/givre conservés ; cela ne démontre pas une supériorité visuelle universelle.

Ces mesures sont locales et provisoires : activité GPU des autres applications non isolée, deux passages seulement. Le coût du Lab standard varie de 1,67 à 3,03 ms ; on ne conclut pas à un gain du moteur avancé à partir de cette moyenne. Les intervalles bruts, p95, paramètres, adaptateur et erreurs sont conservés dans `shots/render-modes-benchmark*.json`. Aucun score n’a été extrapolé à un autre appareil.

## Vérification et limites

- Le benchmark et `tests-render-modes.mjs` utilisent un vrai canevas WebGPU, sans émulation.
- Aller-retour des deux interfaces : cadrage conservé à 1e-12 près, pixels HDR finis/non noirs et aucune erreur GPU.
- Le mode Comparer natif/custom du Lab revient au moteur Temps réel (pas de double historique SSR temporel pour le scissor).
- Le changement de scène du Lab met à jour la texture d’environnement et invalide les sondes ; éclairage/opaques invalidés par l’ordonnanceur.
- Le choix Reflets avancés exige 24 textures par shader. Les exports CDN restent en r187.
- Le compteur FPS est disponible dans les deux interfaces. `dist/reflections-comparison.html` regroupe captures et mesures.

Reproduction : `npm run test:render-modes`, `npm run bench:render-modes` (avec PW_GPU=1 et PW_CHROMIUM vers Chrome). Pour le second format : BENCH_WIDTH=1440, BENCH_HEIGHT=900, BENCH_SURFACES=studio, BENCH_OUTPUT=shots/render-modes-benchmark-1440.json. Avec le serveur déjà lancé, lancer directement les scripts Node et renseigner PORT.

Validation finale de la suite générale : **87/87**, aucune erreur de page. T78 : **423 pixels nets contre 261** pour C18, seuils inchangés. Le Lab avancé passe six cas avec GI active (boule/bouteille/vitre × natif/custom), sans valeur HDR non finie ni erreur GPU. Les résultats dédiés se trouvent dans `shots/render-modes-results.json`, `shots/lab-advanced-results.json` et `../render-modes-2026-11-01/full-suite-results.json`.

Le Studio avancé valide aussi les commandes SSR et les trois préréglages, les sondes/parallaxe/débruitage via API, le redimensionnement, une recapture groupée du décor, la destruction unique des ressources et le retour au moteur standard sur un adaptateur insuffisant. Canette, bière blonde et parfum EDP passent sans erreur GPU. Build et vérification TypeScript réussis.
