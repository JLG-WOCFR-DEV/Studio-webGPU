# Reflets avancés : deuxième optimisation

La version livrée partage les données des sondes et le résultat du filtre dans les shaders, puis regroupe les soumissions GPU consécutives du pipeline d’image. Elle n’ajoute ni texture de reconstruction ni passe plein écran. Studio et Lab utilisent le même module ; Temps réel reste le moteur par défaut.

## Résultats

Scène humide animée et caméra en mouvement, givre 40 %, DOF, bloom, TRAA et SSR du vernis actifs. Chrome installé, WebGPU natif, densité 1. Les chiffres décrivent ce poste, avec activité GPU extérieure non isolée.

| Canevas | Version | FPS moyens | Coût complet moyen par image |
|---|---|---:|---:|
| 1440 × 900 | Reflets avancés, première optimisation | 158,9 | 5,03 ms |
| 1440 × 900 | Reflets avancés, deuxième optimisation | 163,3 | 4,48 ms |
| 2560 × 1440 | Temps réel | 163,1 | 5,34 ms |
| 2560 × 1440 | Reflets avancés, première optimisation | 101,5 | 9,44 ms |
| 2560 × 1440 | Reflets avancés, deuxième optimisation | 104,2 | 9,20 ms |

À 1440 × 900, six paires en ordre alterné donnent un gain médian de **9,5 %** sur le coût complet ; cinq paires sur six sont favorables. Les moyennes du tableau correspondent à une baisse de 11,0 % du coût et une hausse de 2,8 % des FPS. Le plafond d’affichage proche de 165 FPS limite la portée de ce dernier chiffre. À 2560 × 1440, deux passages inversés donnent +2,7 % de FPS et −2,6 % de coût. Le standard reste nettement plus rapide à cette résolution.

Les mesures des différentes sessions ne doivent pas être comparées directement : la charge du poste a changé depuis la première optimisation. Les essais préliminaires variaient fortement ; le filtre partagé seul ne donnait pas de gain robuste. Les paires finales, plutôt que les meilleurs lots isolés, servent au bilan.

## Travail supprimé

- Les requêtes d’éclairage d’une même position partagent le nœud de sonde et ses uniforms. Le profil instrumenté observe **12 → 2 mises à jour de sonde par image**. La direction et la rugosité restent propres à chaque requête, et les changements de capture restent visibles.
- Le résultat du filtre bilatéral à la coordonnée écran est une variable TSL partagée entre les lobes. Le calcul, les guides et leur précision restent identiques.
- Le prototype de regroupement des soumissions mesure **39 → 26 envois GPU par image** pour le pipeline photographique testé. Les commandes restent dans le même ordre. Une écriture de buffer/texture, une lecture, une attente de fin GPU ou une destruction de ressource Three constitue une barrière : les commandes antérieures sont envoyées d’abord.

`src/preview/submission-batch.js` intervient uniquement pendant le rendu synchrone du pipeline avancé. Les méthodes de l’instance de queue/backend sont restaurées au retour, y compris en cas d’exception ; aucun prototype WebGPU global n’est modifié par le produit. Si les méthodes ne sont pas modifiables, le rendu conserve les soumissions normales. Une instance partagée par backend traite les appels imbriqués. Ce chemin est lié au backend Three épinglé et doit être revérifié lors d’une mise à jour du moteur.

La reconstruction préalable dans une texture RGBA32F a été essayée puis abandonnée : elle conservait les images mais ajoutait de la mémoire et une passe sans bénéfice suffisamment établi. Le prototype est conservé uniquement dans `../reflections-optimization-v2-2026-11-02/reflections-rtt-probe.js`.

## Qualité et validation

La référence de cette itération est la première version optimisée, archivée sous `../reflections-optimization-v2-2026-11-02/` et servie par `dist/studio-reflections-v1.html`. À 1280 × 720, les cinq fixtures humide/métal/mouvement/givre seul/sec sont **identiques au bit près en HDR**, et **identiques pixel par pixel en PNG décodé**. Les seuils n’ont pas été assouplis. La fixture en mouvement anime la caméra et la condensation ; elle suit le passage au socle métallique. Cette preuve porte sur ces fixtures, pas sur toute scène imaginable.

Les tests de regroupement vérifient la lecture des anciennes valeurs avant réécriture d’un même buffer, les écritures de textures, la destruction, les lectures retour, les appels imbriqués, la restauration après erreur et le repli sur une queue non modifiable. Les tests Studio vérifient aussi le vrai GPU avec deux copies séparées par une réécriture du même buffer, ainsi que l’export EXR PIZ relu sans valeur non finie.

Résultats bruts :

- `shots/reflections-v2-final-paired.json` : six paires à 1440 × 900.
- `shots/reflections-v2-benchmark-2560.json` : comparaison avec Temps réel à 2560 × 1440.
- `shots/reflections-v2-final-quality/results.json` et `shots/reflections-v2-quality.json` : comparaisons HDR et PNG.
- `shots/reflections-v2-{studio,lab,wet,puddle}.log` : régressions ciblées.

## Reproduction

Définir `PORT=5193`, `PW_GPU=1`, `PW_CHROMIUM=C:/Program Files/Google/Chrome/Application/chrome.exe`. Le serveur local et les références archivées doivent être disponibles. Lancer les mesures de rendu successivement :

```powershell
node tools/tests-submission-batch.mjs
$env:PAIR_OUTPUT='shots/reflections-v2-final-paired.json'
node tools/bench-reflections-paired.mjs
$env:OPT_BENCH_BEFORE='studio-reflections-v1'
$env:OPT_BENCH_WIDTH='2560'; $env:OPT_BENCH_HEIGHT='1440'
$env:OPT_BENCH_OUTPUT='shots/reflections-v2-benchmark-2560.json'
node tools/bench-reflections-optimization.mjs
$env:OPT_BEFORE_PAGE='studio-reflections-v1.html'
$env:OPT_OUTPUT='shots/reflections-v2-final-quality'
node tools/compare-reflections-optimization.mjs
```

Le comparatif visible est `dist/reflections-comparison.html`. Les résultats de la première optimisation restent consultables dans une section historique.

Validation finale : build et TypeScript réussis ; tests de soumission réussis, Studio (dont copie GPU ordonnée 1/2 et EXR PIZ 700 × 500), six cas du Lab avec GI, condensation animée/pause, rapport et flaque réussis, sans erreur GPU. T78 conserve 423 pixels nets contre 261, seuil inchangé. La suite générale historique 87/87 n’a pas été relancée intégralement pour cette itération ; les tests ci-dessus couvrent les chemins modifiés.
