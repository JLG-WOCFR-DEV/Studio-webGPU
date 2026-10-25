# C20 — Rendu Studio : gouttes et coulures, surface du liquide vue de dessus, flaque en film d'eau

Branche : `codex/C20-rendu-studio`. Prérequis : master à jour (C18, C19 et les correctifs T52/harnais fusionnés).
Périmètre : `src/studio/assemble.ts` (réglages `STUDIO_DEFAULTS`), `src/studio/stage.ts` (flaque),
`src/surface/WetGlass.ts` et `src/glass/surface.ts` (gouttes, seulement si un réglage manque),
`src/glass/transmissionNodes.ts` (mousse vue de dessus, seulement si un réglage manque), `tools/tests.mjs`,
`tools/studio-demo-shot.mjs`, `README.md`.
Références : `docs/ref/planche-reference.jpg` (vignettes 2, 3 et 6 pour les gouttes, 4 et 5 pour le goulot et la mousse,
1 pour la flaque) ; état actuel : `shots/studio-plans.png`.

## Pourquoi
La page Studio (C18) tient très largement les 60 i/s (0,9 à 2,1 ms par image), mais trois écarts restent visibles face à la
référence (revue C18 dans `docs/ROADMAP_studio.md`) :
1. **Gouttes et coulures** : sur la référence, le corps est couvert de grosses gouttes nettes et brillantes, de tailles
   variées, avec de longues coulures sombres qui descendent jusqu'au pied (vignettes 2, 3 et 6). Chez nous, au curseur
   Givre 40 %, les gouttes sont petites et rares et les coulures peu visibles.
2. **Surface du liquide vue de dessus** : au plan 5 (capsule en plongée) et au plan 4 (goulot), la surface du liquide
   apparaît comme un disque orange lumineux. Le rayon de vue traverse la bande de mousse sur une grande longueur, donc
   la mousse devient opaque et sa lueur (`foamColor × (fond + foamAmbient)`) domine. Une mousse réelle vue de dessus est
   beige clair, mate, bullée, sans lueur propre ; la bande jaune-orangé de la référence ne se voit que de côté et en
   contre-jour.
3. **Flaque** : un anneau doré net au pied (plans 5, 7 et 8). La référence montre un film d'eau qui reflète le socle et les
   boîtes à lumière, au bord doux et irrégulier, qui attrape un peu le rétroéclairage.

## Règles
- `docs/codex/_COMMUN.md` s'applique en entier, en particulier le piège 6 : tout nouveau réglage d'un module partagé
  (WetGlass, surface, transmissionNodes, stage) est **neutre par défaut**. Le lab et les tests existants rendent au bit
  près comme avant ; seule la page Studio (et le banc « studio complet ») active les nouvelles valeurs.
- Préfère d'abord les réglages existants (`STUDIO_DEFAULTS` : `wet.nucleation`, `wet.scale`, `lensDepth`, `glint`,
  `fogOpacity`, `medium.*`, `puddleGlow`…). N'ajoute un paramètre au module que si aucun réglage ne permet d'atteindre
  le résultat, et dis pourquoi dans le rapport.

## À faire
1. **Gouttes et coulures** (au curseur Givre 40 %, après 20 s simulées depuis le démarrage « sortie du frigo ») :
   - gouttes plus grosses et plus nombreuses, de tailles variées (quelques gouttes de 2 à 4 mm à l'échelle de la
     bouteille parmi la population fine), nettes, avec reflet (glint) et effet loupe visibles ;
   - coulures plus fréquentes et plus longues, qui atteignent le pied (elles alimentent déjà la flaque, C15) ;
   - garde un voile léger : le liquide rouge-brun doit rester lisible à travers le verre (pas de retour au verre dépoli).
2. **Surface du liquide vue de dessus** :
   - de côté, garde la bande de mousse jaune-orangé (vignettes 4 et 5 de la référence) ;
   - vu de dessus (plans 4 et 5), la surface doit être une mousse beige clair mate, sans disque lumineux. Si les réglages
     de `medium` ne suffisent pas, ajoute au milieu composite un paramètre optionnel (par exemple une lueur de mousse
     atténuée selon la longueur traversée ou l'angle de vue, ou une couleur de mousse en surface), neutre par défaut ;
   - la luminance moyenne et la saturation du disque au plan 5 doivent baisser nettement (mesure ci-dessous).
3. **Flaque en film d'eau** :
   - bord doux et irrégulier au lieu de l'anneau net (largeur de transition plus grande, bruit déjà présent) ;
   - reflet du socle et des boîtes à lumière plus présent dans la flaque (rugosité plus faible du film, ou contribution
     spéculaire du film) ; lueur dorée du rétroéclairage gardée, mais diffuse dans le film plutôt qu'au liseré ;
   - les constantes `PUDDLE_*` de `stage.ts` qui changent l'aspect deviennent des options de `createStage` (défauts =
     valeurs actuelles : le lab et T56/T56b inchangés).
4. **Captures** : refais `shots/studio-plans.png` et la vidéo `shots/dbg-studio-30s.webm`, plus
   `shots/studio-c20-avant-apres.png` : pour les plans 3 (étiquette), 5 (capsule en plongée) et 6 (base et flaque),
   l'image avant (master) et après, côte à côte.
5. **README** : section Page Studio mise à jour (réglages, nouveaux paramètres et leur neutralité par défaut).

## Tests (numéros réservés T76 à T79, comparaisons dans la même page)
- **T76** (gouttes) : page Studio, Givre 40 %, 20 s simulées. Dans la cible de hauteur de la surface mouillée, nombre de
  gouttes de rayon ≥ 1 mm et nombre de coulures arrivées au pied : tous deux au moins × 2 par rapport aux réglages de
  master (variante des anciens réglages construite dans la même page, ou relue depuis un objet `STUDIO_DEFAULTS_C18`
  conservé pour le test). Rapporte les deux paires de valeurs.
- **T77** (mousse vue de dessus) : plan 5 à mi-plan. Sur le disque de la surface du liquide (masque : pixels du goulot
  sous la capsule), luminance moyenne et saturation moyenne : baisse d'au moins 30 % chacune par rapport aux anciens
  réglages ; de côté (plan 4 à mi-plan, bande de mousse), la teinte reste dans le jaune-orangé (contrôle).
- **T78** (flaque) : plan 6. Profil radial de la luminance de la flaque : la largeur de transition du bord (10 % → 90 %)
  au moins × 3 par rapport aux anciens réglages ; variance de luminance à l'intérieur de la flaque plus forte qu'avant
  (reflet des boîtes visible). Rapporte les profils.
- **T79** (neutralité) : tout nouveau paramètre ajouté à un module partagé, à sa valeur par défaut, rend au bit près comme
  la variante de compilation sans ce paramètre (même méthode que T44/T52/T60) ; le lab est inchangé.
- La suite complète reste verte dans les trois configurations (`PW_GPU=1` seul ; `PW_GPU=1` + `PW_CHROMIUM` Chrome 155 ;
  `npm test` sans variable, SwiftShader via le Chrome installé).

## Coûts (mesure par Claude, Chrome 155, banc « studio complet » et page en 1440p)
La frame complète de la page reste ≤ 3 ms en 1440p et ≤ 4 ms en 4K (aujourd'hui 0,9 à 2,1 ms). Rapporte le surcoût
mesuré de chaque point (gouttes, mousse, flaque).

## Critères d'acceptation
T76–T79 PASS, suite verte dans les trois configurations, `npx tsc -p .` sans erreur, détecteur C8 vert ; planche
avant/après jugée par Claude contre la référence (vignettes citées) ; coûts tenus.
