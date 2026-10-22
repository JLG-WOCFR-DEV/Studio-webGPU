# C18 — Page démo « Studio »

Branche : `codex/C18-studio`. Prérequis : M1 à M4 fusionnés. Périmètre : `src/studio/main.ts` (nouveau),
`src/studio/index.template.html` (nouveau), `tools/build.mjs` (nouvelle sortie `dist/studio*.html`),
`src/bench/bench.ts`, `README.md`.

## Pourquoi
Le lab sert à régler et à tester ; la démo doit montrer le rendu comme la référence : plein cadre, panneau
minimal, enchaînement de plans.

## À faire
1. Page plein écran : scène `bouteille` complète (studio, liquide, givre, étiquette, bulles, flaque, pipeline).
2. Panneau « LIVE STUDIO » en bas, discret (fond sombre translucide, typographie fine, accent rouge) : trois
   curseurs **Givre** (%), **CO₂** (%), **Rétroéclairage** (valeur), avec leurs valeurs à droite.
   Mise en page inspirée de la référence (image 1), pas copiée au pixel.
3. Chorégraphie de caméra : boucle de 30 s, 8 plans enchaînés par splines (plan large, descente le long du
   corps, étiquette, goulot et mousse, capsule en plongée, base et flaque, contre-plongée, retour au large) ;
   mise au point de la profondeur de champ qui suit la cible ; toute interaction (orbite, curseur) suspend la
   chorégraphie 10 s.
4. Démarrage : bouteille « sortie du frigo » (givre qui apparaît sur 3 s, puis premières coulures).
5. Build : `dist/studio.html` (local) et `dist/studio-artifact.html` (CDN), comme le lab.
6. Banc : configuration « studio complet » (tout actif, scène animée) en 1440p et 4K.

## Critères d'acceptation
60 i/s en 1440p sur la machine de référence (mesure par Claude) ; vidéo de 30 s capturée par toi pour
comparaison côte à côte avec la référence.
