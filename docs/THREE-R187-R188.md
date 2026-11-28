# Three.js r187 et veille r188 — 1 novembre 2026

Périmètre : application principale `glass-lab` (Lab, Studio, typographie, banc GPU), avec ses modifications locales. `glass-lab-r187` est une ancienne expérimentation sur le commit de développement `83f6bd0` ; elle n'est pas la source du studio actuel.

**Suite intégrée après cette étude :** voir [Nouveautés r187 / r188](THREE-FEATURES-2026-11-01.md).
Les décisions et résultats ci-dessous décrivent la première étape, avant les ajouts et la variante expérimentale.

## Migration stable — première étape

Version cible : `three` et `@types/three` **0.187.0**, épinglés dans le manifeste et le lockfile. Les pages CDN doivent charger la même version que les pages locales. Aucune dépendance à une branche `dev` flottante.

Sources : [publication r187](https://github.com/mrdoob/three.js/releases/tag/r187), [guide de migration 186 → 187](https://github.com/mrdoob/three.js/wiki/Migration-Guide#186--187).

Points de contrôle propres à cette application :

- Le PMREM utilise désormais des cubemaps et sa distribution de rugosité change. Les reflets du verre, du métal et de la flaque peuvent donc changer, sans que les paramètres des matériaux aient changé.
- La promotion des types TSL impose une compilation des graphes du verre, des caustiques, du givre et de la GI sur GPU ; une compilation TypeScript seule ne suffit pas.
- Le verre dérive de `PhysicalLightingModel`, et le pipeline consulte des champs internes de Three.js. Vérifier la transmission native contre le verre personnalisé, les captures MRT et la compensation du décalage TRAA.
- Remplacer l'ancienne plage d'épaisseur d'iridescence par `iridescenceThicknessMinimum` et `iridescenceThicknessMaximum` lors de la copie des propriétés aux faces arrière.
- Conserver le flou de mouvement local : la correction native équivalente n'est pas dans r187.

Adaptations effectuées : types `CubeRenderTarget` pour les environnements réutilisés du studio ; copie des nouvelles propriétés d'iridescence ; compensation du verre nulle sur la frame de reconstruction du contexte TRAA, dont le callback de décalage n'est pas encore exécuté. Le build dérive les URL CDN de la version épinglée du manifeste et refuse une installation locale différente. Aucun addon de la branche `dev` n'est injecté.

## Nouveautés r187 utiles

| Sujet | Application concrète | Décision |
| --- | --- | --- |
| PMREM, réflexions SSR, ACES | Reflets du verre, canettes, bouchons métalliques, socle et flaque ; corrections héritées en mettant à jour la bibliothèque | Intégrer via la migration, vérifier les images ; aucun gain de vitesse présumé |
| Compilation parallèle et corrections de `compileAsync`, libération des textures et pipelines | Préchauffage du verre et changements de scènes/qualité | Bénéfice de maintenance immédiat ; mesurer avant de promettre un chargement plus court |
| `lensDirt` | Poussières et traces d'objectif révélées par les hautes lumières, pour un rendu publicitaire/cinéma | Bon ajout optionnel après le bloom ; une expérimentation existe dans l'ancienne copie r187, à reprendre séparément avec un réglage désactivé par défaut |
| Export EXR : compression RLE/PIZ et sélection d'une attache MRT | Export HDR linéaire pour retouche et compositing des rendus produit | Ajout à prioriser si l'export fait partie du parcours ; exige une action UI et une capture HDR, pas seulement un export PNG rebaptisé |
| Diffus rugueux EON | Papier, étiquettes mates, surfaces poudreuses | Essai ciblé ; l'éclairage direct `RectAreaLight` reste en Lambert, donc pas de transformation automatique du studio |
| `LightMapper`, `unwrapUVs`, améliorations `LightProbeGrid` | Cuisson d'un décor fixe pour une variante plus légère | À comparer à notre DDGI sur une scène statique ; pas un remplacement immédiat des objets/transmissions dynamiques |
| Meshlets et visibility buffer | Scènes avec beaucoup de géométrie opaque | Faible priorité pour notre studio dominé par le verre, les captures et les effets d'image |

Ces choix sont une analyse de notre code, pas des performances mesurées sur l'application.

## r188 : déjà fusionné après r187

État observé : `dev` au commit **3fd3e4ec0b454bcc171e5256fd5240251c92340b**, 10 commits après r187. Ce n'est pas une version finale r188. [Comparaison figée](https://github.com/mrdoob/three.js/compare/r187...3fd3e4ec0b454bcc171e5256fd5240251c92340b).

| Changement | Intérêt pour nous |
| --- | --- |
| [TRAA : échange des cibles d'historique, #35299](https://github.com/mrdoob/three.js/pull/35299) | Supprime la copie couleur d'historique par image ; candidat prioritaire pour le studio et la typographie. Le diff conserve une copie de profondeur : ce n'est pas la suppression de toutes les copies. Mesurer la mémoire, les redimensionnements et les images en mouvement. |
| [VelocityNode : historique conservé entre passes, #35236](https://github.com/mrdoob/three.js/pull/35236) | Pertinent pour les rendus avec plusieurs passes de vélocité. Ne remplace pas notre calcul de la déformation précédente des cartes typographiques. |
| [PassNode : profondeur précédente, #35235](https://github.com/mrdoob/three.js/pull/35235) | Prépare des effets temporels qui lisent explicitement la profondeur précédente ; notre pipeline actuel ne demande pas `getPreviousTextureNode('depth')`. |
| [MotionBlur : normalisation et centrage, #35290](https://github.com/mrdoob/three.js/pull/35290) | Corrige le surplus d'énergie et le centrage déjà traités dans `motionBlurNode`. À terme, remplacer notre fonction par l'addon après vérification des tests de neutralité et de mouvement. |
| [LineSegmentsGeometry, #35292](https://github.com/mrdoob/three.js/pull/35292) | Réutilise les buffers à nombre de segments constant ; faible intérêt immédiat, nous ne dépendons pas de cette géométrie. |

Les deux changements de l'exemple path tracer ne mettent pas à jour notre moteur `@meimu/mutracer` : ce sont des projets distincts.

## r188 : propositions encore ouvertes

Présentes dans les résultats de recherche du jalon r188 au moment de l'examen. Ni leur fusion ni leur présence dans la version finale ne sont garanties.

1. **[SSR avec couverture et débruitage spatiotemporel, #35228](https://github.com/mrdoob/three.js/pull/35228)** — priorité haute. Notre pipeline ajoute actuellement le SSR à la couleur déjà éclairée par l'environnement. La proposition résout un seul reflet indirect avec repli vers le PMREM, pour limiter la double contribution. Très pertinent pour les canettes et socles vernis ; il faudra adapter notre pondération du clearcoat et tester le verre séparément. Les chiffres de la PR ne sont pas des mesures de notre application.
2. **[PMREM en compute, #35130](https://github.com/mrdoob/three.js/pull/35130)** — priorité haute pour les changements d'ambiance/couleur du studio, qui reconstruisent des environnements. Le bénéfice attendu porte d'abord sur ces reconstructions ; un environnement fixe n'est pas recalculé à chaque frame chez nous.
3. **[Sondes de réflexion locales, #35046](https://github.com/mrdoob/three.js/pull/35046)** — utile pour refléter le décor à la bonne position autour des objets. Complète la GI diffuse. La proposition est WebGPU seulement et parcourt les sondes par pixel ; commencer avec peu de sondes et vérifier notre environnement spécifique au verre.
4. **[GTAO avec occlusion spéculaire directionnelle, #35052](https://github.com/mrdoob/three.js/pull/35052)** — intéressant pour les creux des capsules, canettes et modèles métalliques. Nouveau coût de passe et nouveaux buffers ; comparer aux ombres/GI déjà présentes.
5. **[RectAreaLight et tables LTC reconstruites, #34611](https://github.com/mrdoob/three.js/pull/34611)** — à surveiller de près : notre studio utilise directement ces lumières et initialise leurs tables. La proposition modifie imports et initialisation ; mesurer le compromis téléchargement/initialisation et les différences de rendu.
6. **[Garde de profondeur pour la réfraction native, #34481](https://github.com/mrdoob/three.js/pull/34481)** — pertinent pour les matériaux natifs ; notre `GlassMaterial` désactive précisément ce chemin natif et possède ses propres captures/contrôles de profondeur. Pas de bénéfice automatique à annoncer pour lui.
7. **[Repli WebGL chargé à la demande, #34334](https://github.com/mrdoob/three.js/pull/34334)** et **[flou gaussien à lectures bilinéaires, #34478](https://github.com/mrdoob/three.js/pull/34478)** — candidats de réduction du téléchargement et du coût des effets ; vérifier les importmaps et les appels réellement utilisés après fusion.

Recommandation : conserver r187 stable dans l'application ; expérimenter d'abord SSR/PMREM/sondes dans une copie dédiée lorsque leurs API seront stabilisées. Ne pas remplacer r187 par le contenu actuel de `dev` pour obtenir seulement ces propositions : elles n'y sont pas encore fusionnées.

## Validation locale

Les journaux et sauvegardes de cette migration sont dans `../upgrade-r187-2026-11-01/` à côté du projet. Aucun résultat de l'ancienne copie bêta n'est présenté comme une validation de la version stable.

- Référence r186.1 : **76/77**, Chrome installé, WebGPU matériel/DXC, 641 s. Échec S6 déjà présent : contrôle de givre visible sur cinq parfums alors que le scénario l'attend masqué. Aucun correctif de ce parcours n'est inclus dans la migration.
- Suite de comparaison r187 : **75/77**, 524 s, sans erreur de page. S6 échoue sur les mêmes cinq parfums ; le nouvel échec est T78, détaillé ci-dessous. Les seuils de la suite de comparaison sont conservés.
- `npm run typecheck` et `npm run build` : réussis sous r187 et types 0.187.0.
- `npm run test:r187` : importmaps des quatre pages CDN vérifiées, révision 187 et absence d'erreurs sur trois pages locales avec canevas WebGPU natif. Mesure du jitter pendant les rendus présentés (les passes de compilation sont exclues), après changements de transformation couleur. Mutracer : deux échantillons sans débruitage, puis arrêt et suppression du canevas ; cela valide l'intégration, pas la qualité d'un rendu convergé.
- Les captures du smoke test sont dans `shots/r187-*.png`, les mesures dans `shots/r187-smoke.json` et `shots/r187-jitter.json`. Les pages CDN sont contrôlées statiquement, pas exécutées à distance.
- GI : **T18, T20 et T19 réussis**, lancés séparément ; T19 utilise bien l'espacement 0,5 m et 96 rayons requis, pas le profil bas. Ces exécutions ne constituent pas une mesure de performance.
- Corrections concurrentes : des modifications de l'audit ont été enregistrées vers 18 h 38–18 h 40 dans `FrameScheduler`, le pipeline, le serveur, le studio et Mutracer pendant la suite de comparaison. Elles sont préservées. Après reconstruction de cet état plus récent : **typecheck réussi, smoke natif réussi, GI 3/3 et tests ciblés E1–E10 10/10** (`states-current-r187.log`). Le résultat complet 75/77 concerne le bundle construit avant ces corrections ; la suite complète enrichie n'a pas été relancée. Les empreintes des sources finales sont dans `final-source-hashes.json`.

Limites : pas de publication distante, de validation sur téléphone, de matrice WebGL/FXC, de débruitage Mutracer ni de benchmark au repos. Les différences de durée de suite ne sont pas un gain de performances du moteur.

Écart visuel T78 observé pendant la suite r187 : référence C18 **137 → 261** détails nets entre r186 et r187, flaque actuelle **239 → 212**, rayons inchangés (0,2248 et 0,147). Le critère « flaque actuelle ≥ 1,4 × référence C18 » n'est plus satisfait. Les changements de PMREM sont une explication plausible, non isolée par une expérience dédiée. Le seuil et les matériaux n'ont pas été modifiés pour faire passer ce test ; une recalibration visuelle reste à faire. Les tests T80 (reflet sur le socle) et T81 (reflets du verre) passent.

Suivi du 1 novembre : cet écart est désormais [corrigé dans le rendu](PUDDLE-SHARPNESS-2026-11-01.md), avec
424 contre 261 pixels nets et les mêmes assertions. La suite enrichie passe à **87/87**, sans erreur de page.
