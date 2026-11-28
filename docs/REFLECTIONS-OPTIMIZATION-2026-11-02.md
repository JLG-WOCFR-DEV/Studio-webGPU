# Optimisation des Reflets avancés

Une [deuxième optimisation](REFLECTIONS-OPTIMIZATION-V2-2026-11-02.md) ajoute le partage des sondes/du filtre et le regroupement des soumissions GPU. Ce document conserve les mesures de la première étape.

Les optimisations sont intégrées au module commun du Studio et du Lab, `src/preview/reflections.js`. Le moteur Temps réel reste le choix par défaut.

## Changements

- La passe de radiance source écrit aussi les normales/rugosité, l’albédo/métal et la vitesse/identité/réactivité dans ses sorties MRT. Cela supprime un dessin complet de la scène. Le diagnostic `geometry` désigne cette même passe ; la destruction ne la libère qu’une fois.
- Le shader évite le filtre de reconstruction lorsque le masque existant donne une contribution strictement nulle. Il conserve les tests de normale, direction et rugosité et le fondu existants. La borne conservatrice 0,9 exclut notamment la requête diffuse de rugosité 1 : celle-ci ne peut correspondre à un pixel dont le fondu SSR est non nul (rugosité inférieure à 0,8, tolérance 0,01).

Aucune réduction de résolution, précision des guides, nombre d’échantillons, portée, fréquence de simulation ou qualité du débruitage. Les sondes, captures, gouttes, givre et le SSR du vernis gardent leur comportement.

## Qualité

La version précédente a été archivée avant modification dans `../reflections-optimization-2026-11-01/` (source et bundle), puis servie par `dist/studio-reflections-before.html`. Les deux pages utilisent le même moteur Three épinglé. Un double passage initial de référence a confirmé la reproductibilité exacte.

À 1280 × 720, cinq comparaisons déterministes donnent **zéro différence** sur les quatre canaux HDR demi-flottants et sur les captures finales PNG décodées : verre humide, socle métallique, caméra/simulation en mouvement, givre seul et surface sèche. Le mouvement est testé après le changement vers le socle métallique. Le givre vaut 0,4 et la scène humide contient 64 gouttes ; la capture en mouvement contient 63 gouttes. DOF, bloom, TRAA, SSR et SSR du vernis actifs. Aucune valeur HDR non finie.

Résultats : `shots/reflections-optimization-quality.json`. Références et captures optimisées : `shots/reflections-optimization-baseline/` et `shots/reflections-optimization-branches/`. Le script `tools/compare-reflections-optimization.mjs` refuse désormais toute différence binaire HDR entre avant et après. La comparaison exacte concerne ces fixtures ; elle ne constitue pas une preuve sur toutes les scènes possibles.

## Performance

Chrome installé, WebGPU natif, 1440 × 900, densité 1, réglages photographiques complets. Simulation humide active et mouvement de caméra. Pages précompilées, une seule boucle de rendu de test active, ordre standard/avant/après puis après/avant/standard. Pour chaque passage : chauffe, 6 secondes de mesure rAF, puis cinq lots de 32 images avec attente de fin GPU. Moyenne des deux passages ; coût complet = médiane de chaque série de lots, puis moyenne des deux médianes.

| Version | FPS affichés moyens | Coût complet par image |
|---|---:|---:|
| Temps réel | 148,2 | 5,23 ms |
| Reflets avancés avant | 114,9 | 8,15 ms |
| Reflets avancés optimisé | 119,3 | 7,14 ms |

**−12,4 % de coût par image ; +3,8 % de FPS affichés.** L’écart moyen avec Temps réel passe de 33,2 à 28,8 FPS. Les p95 des intervalles des reflets avancés restent proches de 12,3 ms : on ne revendique pas un gain de régularité à partir de ces mesures.

L’activité GPU des autres applications n’est pas isolée. Le standard varie de 138,4 à 157,9 FPS et l’optimisé de 116,3 à 122,4 ; ce sont des résultats locaux, pas une promesse sur d’autres postes. Les premiers lots statiques à 1280 × 720 étaient plus favorables ; ils ne sont pas utilisés comme chiffre principal. Le profil GPU séparé passe de 6,50 à 5,79 ms, mais il n’est pas une mesure appariée du benchmark animé.

Mesures brutes, paramètres et intervalles : `shots/reflections-optimization-benchmark.json`. Comparatif consultable dans `dist/reflections-comparison.html`, avec les mesures anciennes explicitement distinguées.

## Reproduction

Avec le serveur existant sur 5193, définir `PORT=5193`, `PW_GPU=1` et `PW_CHROMIUM=C:/Program Files/Google/Chrome/Application/chrome.exe`, puis lancer `node tools/bench-reflections-optimization.mjs`. La référence archivée doit être disponible sous `dist/studio-reflections-before.{html,js}` ; elle est un artefact de comparaison de cette version, pas un troisième moteur du produit.

Pour les comparaisons exactes : `node tools/compare-reflections-optimization.mjs`. Pour les coûts GPU par passe : `node tools/profile-advanced-reflections.mjs`. Ne pas lancer ces scripts simultanément avec d’autres tests de rendu.

## Validation finale

- Build et TypeScript : réussis.
- Studio : SSR et préréglages, réactivité des surfaces humides, recapture, redimensionnement, destruction unique de la passe partagée, repli matériel ; canette, bière blonde et parfum sans erreur GPU.
- Lab : six cas boule/bouteille/vitre × natif/custom, GI active, HDR fini et sans erreur GPU ; retour au mode Comparer standard vérifié.
- Gouttes/givre : contribution visible mesurée, 64 gouttes après 20 secondes simulées, animation et pause vérifiées, aucune erreur.
- Flaque T78 : 423 pixels nets contre 261 pour C18, seuil inchangé ; cycle de vie des captures validé.
- Rapport : mesures et bilan qualité chargés, navigation Studio/Lab conservée, aucune erreur de page.

Les journaux dédiés sont `shots/reflections-optimization-{studio,lab,wet,puddle,build}.log`. Cette passe de validation est ciblée sur le changement ; elle ne remplace pas le résultat historique de la suite générale 87/87 documenté précédemment.
