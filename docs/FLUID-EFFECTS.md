# Glouglou et crêtes déferlantes — 1 novembre 2026

Dans le Studio, cliquer sur la capsule, soulever la bouteille puis l’incliner suffisamment pour noyer le goulot.
Le bouton **Son : activé** autorise le son. Secouer latéralement le récipient détache les crêtes les plus fortes.
Relâcher amortit le mouvement ; Réinitialiser efface les effets et restitue le volume d’origine.

## Modèle

- Le débit intègre les 48 échantillons du goulot. Si presque toute l’ouverture est noyée dans une bouteille à col étroit,
  l’expansion de la poche d’air augmente une dépression exprimée en hauteur de liquide. Le débit diminue.
  Au seuil d’admission, une bulle entre, occupe brièvement le goulot et détend la poche d’air. Le jet reprend.
  Un goulot partiellement ventilé, un verre ouvert ou une bouteille fermée ne déclenchent pas cet oscillateur.
- Le mécanisme s’inspire de l’alternance pression / entrée d’air décrite par
  [Clanet et Searby, *On the glug-glug of ideal bottles*, JFM 2004](https://www.cambridge.org/core/journals/journal-of-fluid-mechanics/article/abs/on-the-glugglug-of-ideal-bottles/5A464C2AAC3343B091CF2B27D76E0E4C).
  Le seuil, l’obstruction et la durée des bulles sont des paramètres visuels, pas une calibration expérimentale.
- Trois modes amortis avec une seconde harmonique rendent les crêtes plus raides que les creux.
  Le CPU et le shader partagent la même formule. Une crête suffisamment raide et mobile cède un petit volume
  à sept paquets projetés en éventail, puis dissipe une partie de son énergie.
- Les paquets intérieurs suivent la gravité, l’inertie de translation et les forces du repère tournant.
  Ils heurtent un profil radial échantillonné, rebondissent avec amortissement, et rejoignent le réservoir en retombant.
  Seul le franchissement du disque d’une ouverture libre les transfère au système de gouttes extérieures.
- Bilan : réservoir + gouttes intérieures + gouttes extérieures + flaques = volume initial.
  Les bulles d’air et taches de mousse sont des marqueurs visuels et ne créent pas de liquide.
- Le son est synthétisé localement avec Web Audio, sans fichier distant ni boucle sonore.
  Chaque admission déclenche deux résonances amorties. Les événements rattrapés après une image lente sont regroupés.
  Fermer le récipient, réinitialiser, désactiver le son ou quitter le mode arrête les voix ; une fenêtre inactive reste silencieuse.

Il s’agit d’un modèle réduit : pas de solveur Navier–Stokes, de vague complète qui s’enroule sur elle-même,
de simulation volumique de mousse ni de réfraction résolue à chaque interface d’une bulle.
Les parois radiales approchent les flacons non circulaires. Les collisions extérieures restent limitées au socle et au sol.

## Vérification reproductible

- `npm run typecheck`
- `npm run test:fluids` : accord CPU/WebGPU, cadence, débit et flaques.
- `npm run test:fluid-effects` : entrée d’air intermittente, ventilation, crêtes, étanchéité, retour du liquide,
  sortie par le goulot, bilan de volume, cadences 15/30/60/144 Hz, synthèse audio mesurée hors ligne,
  activation par clic, instances WebGPU, arrêt des effets, réinitialisation et mise en page mobile.
- `npm run test:manipulation` : gestes réels souris/tactile et objets solides.

Résultats et captures de cette évolution : `shots/fluid-v3/`. Les captures sont réalisées avec le moteur WebGPU de Chrome.
Une mesure de signal audio valide la synthèse et sa décroissance ; elle ne constitue pas une écoute sur haut-parleurs.

Validation effectuée : typage TypeScript, les trois suites ciblées ci-dessus et les gestes tactiles simulés passent.
Le fichier `shots/fluid-v3/verification.json` rassemble les résultats et les empreintes des sources vérifiées.
Le test sonore mesure un pic de 0,068 et une fin de signal nulle ; fermer le récipient arrête les voix actives.
Les essais de secousse produisent des crêtes, puis des gouttes distinctes, sans perte de volume dans un récipient fermé.
Les résultats de téléphone physique et de la suite complète du moteur ne sont pas revendiqués pour cette évolution.
