# Nouveautés r187 / r188 intégrées — 1 novembre 2026

Périmètre : `glass-lab`, avec les modifications locales déjà présentes conservées. Ni commit, ni publication.
L'ancienne copie `glass-lab-r187` reste distincte. Le moteur principal et ses types restent épinglés à `0.187.0`.

Suivi : les gouttes et le givre ont été rétablis dans l'atelier, et les nouveaux reflets sont disponibles dans
le **Studio complet en option**, via Graphismes → Reflets expérimentaux. La version stable reste le défaut.
[Comparaisons à réglages identiques et détails de l'intégration](REFLECTIONS-COMPARISON-2026-11-01.md).

## Dans l'application principale

| Ajout | Utilisation | Source |
| --- | --- | --- |
| Poussières d'objectif, texture générée déterministe | Studio → Graphismes → Image → Poussières sur l'objectif. Activer le bloom ; intensité réglable de 0 à 8. Désactivé par défaut ; changer la qualité conserve ce choix. | [`lensDirt`, r187](https://github.com/mrdoob/three.js/blob/r187/examples/jsm/tsl/display/lensDirt.js) |
| Export HDR EXR | Studio → Graphismes → Export HDR. Compression sans perte PIZ ou RLE, demi-précision flottante, résolution courante du rendu. | [EXRExporter r187](https://github.com/mrdoob/three.js/blob/r187/examples/jsm/exporters/EXRExporter.js) |
| Historique TRAA sans copie couleur à chaque frame | Actif dans tous les pipelines qui utilisent TRAA. Les cibles sont échangées ; la profondeur reste copiée. | [PR #35299, fusionnée](https://github.com/mrdoob/three.js/pull/35299) |
| Flou de mouvement officiel corrigé | Remplace notre fonction locale ; moyenne centrée sans surplus d'énergie, y compris avec un seul échantillon. | [PR #35290, fusionnée](https://github.com/mrdoob/three.js/pull/35290) |

L'EXR contient la **passe couleur HDR linéaire de la scène**, avant SSR et effets photographiques (TRAA, bloom,
objectif, etc.), sans exposition de sortie ni tone mapping. Ce n'est pas la capture finale du canevas ni l'export
Mutracer. L'export PNG Mutracer existant reste disponible. Le bouton EXR est masqué pendant le lancer de rayons ;
une lecture HDR bloque les doubles exports et suspend la boucle temps réel jusqu'à sa fin.

Les deux addons fusionnés sont dans `vendor/r188`, sous licence MIT, avec leurs SHA et déclarations de types.
Le build intègre la notice dans les bundles. Toutes les importmaps des pages principales restent en r187,
y compris les quatre variantes CDN. Aucune branche flottante n'est chargée.

## Variante expérimentale autorisée

Après `npm run build` et `npm run serve`, ouvrir `/dist/preview.html`, ou utiliser
**Studio → Graphismes → Essais de rendu → Ouvrir les réflexions expérimentales**.

Cette page réutilise `buildBottleScene`, le verre, la lumière et les captures de l'application. Deux sphères métalliques
servent de témoins. C'est un atelier de comparaison de la scène bouteille, pas une copie de tous les outils du Studio.

| Fonction | Intégration | Révision épinglée |
| --- | --- | --- |
| [SSR avec couverture, #35228](https://github.com/mrdoob/three.js/pull/35228) | Tracé stochastique en demi-résolution avec hiérarchie de profondeur en compute, débruitage spatial/temporel, rééchantillonnage guidé. Résolution de la lumière spéculaire : SSR → sonde locale → environnement global. Le lobe clearcoat ne reçoit pas arbitrairement le reflet de la base. | `3210e46f672ccf880f3ed8af53d623e8abc54264` |
| [Sondes locales, #35046](https://github.com/mrdoob/three.js/pull/35046) | Une sonde de 256 px par face dans une cube-array, correction de parallaxe activable, recapture manuelle. Le verre dépendant de captures écran et les sphères témoins sont exclus de la cubemap statique. | `d035669b18153c623a941e27f74cb28fe7bed6e4` |
| [PMREM en compute, #35130](https://github.com/mrdoob/three.js/pull/35130) | Filtre les environnements du Studio et les captures de sonde via les kernels GGX/intégration. Les tests observent l'exécution réelle du chemin compute. | `64248d0cc7b823d559abb3af6c6e8fca3c79a954` |

Ces PR étaient ouvertes lors de leur consultation. Leur inclusion et leur API dans r188 finale ne sont pas garanties.
L'atelier propose des interrupteurs SSR, débruitage, sonde et parallaxe, les vues Image/Couverture/Reflets seuls,
la rugosité des sphères, l'exposition et un bouton de recapture.
Les matériaux dotés d'un environnement explicite, notamment le verre avec sa boîte frontale, conservent cet
environnement à la place de la sonde locale. Les sphères métalliques et le décor permettent de comparer les sondes.

### Isolation et reproduction

- `vendor/preview-lock.json` fixe les trois commits et leurs ancêtres ; les 36 fichiers modifiés sont livrés dans
  `vendor/three-preview`, avec empreintes SHA-256 et licence MIT.
- `npm run prepare:preview` les régénère par fusion à trois voies avec les sources npm r187. Les addons de la branche
  SSR sont repris ensemble, pour conserver leur compatibilité. Aucun fichier de `node_modules` n'est modifié.
- `tools/preview-traa.mjs` applique explicitement l'échange des cibles et la profondeur séparée de #35299 au TRAA
  de la branche SSR : l'ancien échange de textures conservait des vues GPU détruites après un changement de taille.
  Cette correction conserve les nouveaux guides temporels de la branche SSR.
- `tools/build-preview.mjs` vérifie les empreintes, assemble les sources dans `.cache`, puis construit deux points
  d'entrée partageant les mêmes modules. Les addons sont servis sous `dist/three-preview`. Le build est hors réseau.
- La page expérimentale utilise uniquement cette importmap isolée. Les pages stables n'importent aucun de ces fichiers.

### Limites connues

- La combinaison verre + SSR + sondes requiert ici **WebGPU et 24 textures échantillonnées par shader**. La capacité
  est vérifiée avant le lancement. Un appareil insuffisant affiche une explication et le lien vers le Studio r187.
- La sonde est statique ; elle ne reflète pas les modifications dynamiques de la bouteille. Il n'y a qu'une sonde,
  ni mise à jour en continu, ni export de la variante expérimentale vers les artefacts CDN.
- Le SSR utilise la couleur de la frame courante comme source. La reprojection multirebond de la beauté précédente
  et les atlas FAST optionnels de la PR ne sont pas activés. Les défauts habituels des réflexions hors écran restent
  compensés par les sondes et l'environnement, pas reconstruits comme par le lancer de rayons.
- Aucun gain de temps de chargement ou d'images/s n'est annoncé. Les trois techniques ajoutent aussi des passes et
  de la mémoire ; la pertinence d'une généralisation aux autres objets doit se juger visuellement et par mesure.
- Validation locale sur Chrome/Windows et GPU de cette machine ; pas de validation physique mobile ou Safari.

## Validation

`npm run typecheck` et le build passent. Tests ciblés sur canevas WebGPU natif, sans faux contexte :

- `test:r187` : importmaps des quatre pages CDN, Lab/Studio/typographie, jitter réel de la caméra et du verre,
  démarrage/arrêt Mutracer ; passé après remplacement des deux addons.
- `test:features` : poussières d'objectif à intensité nulle exactement neutres sur une scène déterministe,
  alpha inchangé et lumière ajoutée à intensité positive ; export EXR PIZ **et** RLE relu sans aucune différence
  avec les pixels HDR de la passe source (800 × 500, pic ≈ 2,80, aucune valeur non finie) ; flou de mouvement à
  1 et 16 échantillons sans gain ; alternance des deux cibles TRAA sans copie couleur après initialisation ;
  téléchargement effectif depuis le bouton de l'interface.
- `test:preview` : rendu des trois PR ensemble, backend WebGPU, cube-array et sonde réellement créées,
  4 filtrages PMREM compute / 24 dispatches observés avant recapture après ajout de la capture du socle ; différences de pixels non nulles
  quand on active la sonde puis le SSR ; vues de diagnostic, recapture, redimensionnement et libération,
  aucune erreur GPU ni JavaScript. Les avertissements de préférence d'alimentation ignorée sous Windows sont consignés.

Rapports : `shots/features-results.json`, `shots/preview-results.json`, `shots/r187-smoke.json`.
Captures : `shots/features-r187-r188.png`, `shots/preview-image.png`, `shots/preview-coverage.png`,
`shots/preview-environment.png`, `shots/preview-resize.png`. EXR témoin : `shots/studio-lineaire-piz.exr`.

Validation initiale avant correction de la flaque : **86/87 réussis, 522 s**, aucune erreur de page. Le balayage S6 des **26 scènes** et les
nouveaux scénarios d'état E1–E10 passent. S6 utilise les attentes corrigées par l'audit déjà présent avant ces ajouts
(interrupteur du givre présent mais coupé sur les parfums) ; cette intégration n'en a pas changé les assertions.

Le seul écart initial était **T78**, comparaison de netteté de la flaque avec l'ancien C18. Résultat identique à la migration
r187 avant ces ajouts : 261 détails nets pour C18, 212 pour la flaque actuelle ; rayons 0,2248 et 0,147.
Le critère relatif ×1,4 n'était pas satisfait. Voir [l'historique de migration](THREE-R187-R188.md).

**Correction ultérieure : 87/87 réussis, 562 s, aucune erreur de page.** La capture d'environnement du socle est
maintenant à sa propre hauteur et le ménisque légèrement recalibré : **424 contre 261** détails nets, soit ×1,62.
Le seuil, la mesure et la référence C18 sont conservés. [Diagnostic, essais et validation](PUDDLE-SHARPNESS-2026-11-01.md).

Journaux et sauvegardes sélectives avant intervention : `../features-r187-r188-2026-11-01/`.
