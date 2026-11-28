# Reflets avancés : moins de textures et de calculs du givre

Cette itération supprime deux textures d’albédo/métal inutilisées et évite les calculs du givre dont la contribution est nulle. Le cache de transmission reste en RGBA32F, avec les mêmes garde-fous. Résolution, précision des guides, échantillonnage SSR, reconstruction et débruitage restent identiques. Temps réel reste le moteur par défaut.

## Mémoire

À 2560 × 1440, la texture RGBA8 source supprimée représentait 14,0625 Mio, et celle des guides à demi-résolution 3,515625 Mio. Soit **17,578125 Mio (18 432 000 octets) de textures en moins**. Le calcul porte sur les formats et dimensions réellement alloués par WebGPU, hors alignements et gestion interne du pilote.

Le cache de transmission lui-même reste à 56,25 Mio. Le surcoût net de ces optimisations par rapport à v2, avant ce cache, descend donc de **56,25 à 38,671875 Mio**, soit **31,25 % de moins**. Ce chiffre n’est pas la mémoire totale de l’application.

Le module local `src/preview/reflection-guides.js` dérive du `ScreenSpaceGBufferNode` épinglé de Three, sous licence MIT. Seule la sortie matériau inutilisée est supprimée. L’ordre de sélection du texel le plus proche, les coordonnées source, la profondeur float32 et les normales/rugosités RGBA8 sont conservés. Aucun fichier du moteur épinglé n’est modifié.

## Calcul du givre

Le shader calcule toujours son empreinte et ses dérivées avant toute branche divergente. Il évite ensuite les neuf cellules si le LOD ou le masque vaut exactement zéro. Dans les autres pixels, il ne calcule une cellule que si son enveloppe peut atteindre le fragment : le centre est dans sa cellule, le rayon maximal est 0,42 fois la taille de cellule, et l’enveloppe utilise une marge plus grande de 0,5 cellule. Cette borne exclut uniquement des cellules qui ne peuvent pas contribuer.

Les cellules conservées utilisent les mêmes fonctions de bruit, paramètres et opérations. La sélection de la calotte la plus haute conserve le même ordre des neuf voisines et la même comparaison stricte. Les effets de gouttes, de buée, de givre et de loupe restent actifs.

## Performances : résultat limité

La série de six paires à 2560 × 1440, antérieure à la saturation du poste, donne **−7,2 % de coût complet par image en médiane** et **+2,0 % de FPS en médiane**. Les six paires sont favorables sur le coût ; quatre sur six le sont sur les FPS. C’est une indication sous activité GPU extérieure non isolée, pas la preuve d’un gain de FPS net et reproductible.

| Moyenne des six passages | Avant | Après |
|---|---:|---:|
| FPS | 125,9 | 127,7 |
| Temps complet par image, lots avec attente de fin GPU | 7,89 ms | 7,25 ms |

Le tableau donne des moyennes, soit +1,4 % de FPS et −8,0 % de coût ; les pourcentages précédents sont les médianes des gains par paire. Les valeurs absolues ne doivent pas être comparées aux sessions v3, réalisées sous une autre charge.

Les séries suivantes ont été interrompues : le GPU était saturé avec 14 941 Mio sur 16 376 Mio occupés et la référence elle-même ralentissait fortement. L’utilisateur a confirmé qu’un autre rendu tournait et demandé de terminer les validations disponibles. Ces séries ne servent pas à annoncer un gain. Un nouveau benchmark dans une charge stable reste nécessaire pour conclure sur les FPS. Le moteur par défaut n’est pas changé.

## Essais non retenus

- Guide RG32F avec profondeur et index de pixel : images identiques et 7,03 Mio supplémentaires économisés, mais première mesure légèrement plus lente. Prototype archivé, non livré.
- Table de bruit GPU RGBA32F de 289 × 289 : les premières images étaient identiques, mais son gain de FPS n’a pas été confirmé avant saturation. Son coût de 1,27 Mio et son code supplémentaire ne sont pas retenus.
- Suppression du cache de transmission avec cette table : images identiques, mais perte médiane d’environ 8,1 % de FPS sur six paires. Non retenue.

## Validation de la version retenue

Les neuf scènes humide, métal, mouvement, givre seul, sec, grain fin, grain grossier, couture UV et grain désactivé sont **identiques au bit près en HDR et pixel par pixel dans les PNG décodés**, à 2560 × 1440. Toutes les valeurs sont finies, sans erreur GPU. Aucun seuil n’est assoupli. La preuve est limitée aux scènes et paramètres testés.

Le test des guides compare directement profondeur/UV et normales/rugosité aux anciennes textures sur le vrai GPU. Il vérifie la taille paire 2560 × 1440, le redimensionnement impair 641 × 359, les formats effectivement alloués, l’économie de mémoire et la destruction des textures. Le cache de transmission valide son identité avec le calcul original, son repli sur matériel limité, les surfaces transparentes, le débordement d’identifiants et sa libération. Les commandes/préréglages/recaptures/export EXR/redimensionnement/destruction du Studio, ainsi que les six variantes du Lab, passent.

Résultats : `shots/reflections-v4-quality.json`, `shots/reflections-v4-validated-quality/`, `shots/reflections-v4-guides-tests.json` et `shots/reflections-v4-{cache,studio,lab}.log`. Les prototypes restent uniquement dans `../reflections-optimization-v4-2026-11-02/`.

### Suite générale et modifications simultanées

La suite générale sur l’application courante termine à **85/87**, sans erreur de page. Deux contrôles échouent sur les modèles Cedea ajoutés simultanément dans un autre travail :

- **T85** : le contrôle de zone d’étiquette impose un rayon minimal de 95 % du maximum. Les six modèles précédents passent ; les quatre nouveaux modèles Cedea donnent 80,15 % ou 78,65 %. Ce calcul porte sur leur profil géométrique, sans dépendre du shader des reflets.
- **S6** : le parcours de 31 scènes exige une émission de mousse au débouchage pour toute bouteille. Seules les deux variantes Cedea « naturale » échouent, avec zéro mousse émise ; leurs images sont non plates, non noires, et les contrôles du givre passent. Cette attente générale doit être revue dans le travail consacré à ces modèles d’eau plate.

Les seuils et les modèles Cedea n’ont pas été modifiés dans cette optimisation. Les contrôles de netteté de la flaque, des gouttes et du givre passent. Ces résultats ne permettent pas d’annoncer 87/87 sur l’arbre de travail partagé. Les sources de l’application ayant évolué pendant la suite, les comparaisons de qualité propres à cette optimisation utilisent les deux bundles figés décrits ci-dessous.

Le test du comparatif et de ses liens Studio/Lab passe également. Journaux : `shots/reflections-v4-full-suite.log`, `shots/reflections-v4-full-suite-results.json`, `shots/reflections-v4-report.log` ; capture : `shots/reflections-v4-report.png`.

## Références et reproduction

Une première comparaison avec le bundle figé de la session précédente utilisait une simulation différente (nombre de coulures différent). Elle est invalide pour attribuer des différences aux shaders. `tools/build-reflections-reference.mjs` construit désormais les deux variantes à partir d’un seul instantané partagé des sources environnantes, en remplaçant uniquement les modules de rendu modifiés dans la référence. Les entrées sont hachées dans `../reflections-optimization-v4-2026-11-02/paired-build-inputs.json`.

Les pages figées sont `dist/studio-reflections-v4-reference.html` et `dist/studio-reflections-v4-candidate.html`. Elles servent aux validations, sans ajouter de mode dans l’interface du produit.

```powershell
$env:PORT='5193'
$env:PW_GPU='1'
$env:PW_CHROMIUM='C:/Program Files/Google/Chrome/Application/chrome.exe'
node tools/build-reflections-reference.mjs
$env:OPT_BEFORE_PAGE='studio-reflections-v4-reference.html'
$env:OPT_AFTER_PAGE='studio-reflections-v4-candidate.html'
$env:OPT_WIDTH='2560'
$env:OPT_HEIGHT='1440'
$env:OPT_CASES='wet,metal,motion,no-drops,dry,grain-fine,grain-coarse,grain-seam,grain-disabled'
$env:OPT_OUTPUT='shots/reflections-v4-validated-quality'
node tools/compare-reflections-optimization.mjs
node tools/tests-reflection-guides.mjs
```

Pour un futur benchmark, une fois le rendu extérieur terminé : `PAIR_BEFORE=studio-reflections-v4-reference`, `PAIR_AFTER=studio-reflections-v4-candidate`, `PAIR_WIDTH=2560`, `PAIR_HEIGHT=1440`, puis `node tools/bench-reflections-paired.mjs`. Ne pas remplacer les mesures historiques ; définir un nouveau `PAIR_OUTPUT`.
