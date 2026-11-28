# Bokeh, ondes d’argent

Dans **Studio → Scène → Décor**, choisir **Bokeh, ondes d’argent**.
Accès direct : `/dist/studio.html?decor=bokeh` (après `npm run build`).

Dans le panneau **Scène**, les six curseurs **Vagues et paillettes** agissent immédiatement :

- Vitesse des vagues : 0 à 3 × (0 met le relief en pause, sans retour à la phase initiale).
- Amplitude des vagues : 0 à 200 % (les coteaux et l'appui central restent en place).
- Densité des paillettes : 0 à 300 %, sans modifier la taille ni l'ancrage des grains.
- Taille des paillettes : 25 à 200 %, rayon des grains et halos, indépendamment de leur nombre et de leur brillance.
- Flou des paillettes : 0 à 300 %, douceur des contours à rayon constant ; 0 conserve uniquement l'antialiasing, 100 % retrouve le rendu d'origine. La profondeur de champ de l'appareil photo reste indépendante.
- Brillance des paillettes : 0 à 400 %, sans modifier l'éclairage de l'objet.

**D’origine** restaure les six valeurs à 1 × / 100 %. Les valeurs sont gardées dans les paramètres
`vagues-vitesse`, `vagues-amplitude`, `paillettes-densite`, `paillettes-taille`, `paillettes-flou`, `paillettes-brillance` de l'adresse, y compris après
rechargement ou changement d'objet. Les contrôles sont masqués pour les autres décors.

Décor inspiré visuellement de [Hexagonal Bokeh Blur, Robert Leitl](https://robert.leitl.dev/artifacts/hexagonal-bokeh-blur/) :
fond presque noir bleu pétrole, terrain vallonné, poussière lumineuse et halos hexagonaux de plusieurs tailles.
Le terrain est une géométrie continue de 240 × 240 cellules : vraies bosses et vallées, coteaux latéraux
et remontée progressive derrière l’objet. Le mur plan est masqué. Les normales sont calculées sur le relief réel.
Les paillettes sont petites, nombreuses et fixées au relief, avec des tailles et facettes irrégulières.
Leurs éclats blancs varient lentement avec le temps et la vue ; quelques petits halos restent diffus.
Un filtrage par empreinte pixel atténue les grains devenus trop petits à l’écran.
Trois vagues lentes croisées (périodes d’environ 30 à 57 secondes) déforment réellement le terrain.
Les normales analytiques sont recalculées avec les sommets avant les passes de rendu ; les paillettes restent attachées
à leurs coordonnées sur la surface. La zone centrale et l’avant-plan bas sont conservés.
Le mouvement suit le temps simulé du Studio et se fige lorsque sa simulation est arrêtée.
Aucune ressource externe n’est chargée.
Le vernis est supprimé, la rugosité augmentée et les contributions spéculaires/environnementales atténuées
pour éviter les grandes plages blanches. L’éclairage de l’objet reste celui du Studio.
Le choix de couleur du décor et son bouton de réinitialisation restent disponibles.

Il s’agit d’une interprétation pour le Studio : l’objet choisi reste au centre.
Les halos sont dessinés dans les matériaux du décor ; cet ajout ne remplace pas la profondeur de champ
de l’appareil photo par l’algorithme de flou hexagonal de la référence.
Une petite zone plane au pied de l’objet conserve son contact avec le sol, qui reçoit toujours les caustiques.

Sources : `src/studio/decor.ts` (matériaux et entrée de catalogue), `src/studio/main.ts` (vignette).
Sauvegarde avant modification : `../bokeh-decor-2026-11-01/before/`.
Version précédente, avant le relief géométrique : `../bokeh-decor-2026-11-01/before-relief/`.
Version avant l’affinage des paillettes : `../bokeh-decor-2026-11-01/before-paillettes/`.
Version avant l’animation du relief : `../bokeh-decor-2026-11-01/before-vagues/`.

Validation de l’animation : typecheck et build réussis, rendu Chrome/WebGPU vérifié à caméra fixe.
`shots/bokeh-animation-results.json` contrôle le déplacement, les coordonnées des paillettes inchangées,
l’appui central stable, les bornes et les normales (comparaison par différences finies).
Le chronométrage de ce fichier mesure uniquement la mise à jour CPU du décor sous Node, pas une image complète.
