# Contexte commun à tous les tickets Codex (à lire en premier)

Projet `glass-lab` : module de verre WebGPU pour three.js (TSL), TypeScript strict, sans React.
Lis `README.md` (vue d'ensemble, tests, banc) et `docs/PLAN_v2.5.md` (le plan dont ce ticket fait partie).

Règles :
- Travaille sur une branche dédiée nommée dans le ticket. Un commit par ticket, message en français,
  terminé par la ligne `Co-Authored-By: Codex <noreply@openai.com>`.
- `three` est épinglé exactement (pas de `^`). Pas de nouvelle dépendance sauf mention du ticket.
- TypeScript strict avec `noUncheckedIndexedAccess` : pas de `any` ajouté pour faire taire une erreur,
  pas de `// @ts-ignore`. Si une erreur de type révèle un vrai problème, arrête-toi et décris-le.
- Ne modifie AUCUN seuil de test existant. Si un test existant casse, décris la cause ; ne le contourne pas.
- Ne touche pas aux fichiers hors du périmètre listé dans le ticket.
- Commandes : `npx tsc -p .` (0 erreur), `node tools/build.mjs`, puis la suite (voir C0 pour `npm test`).
  La suite tourne en Chromium headless : ~10 min sous SwiftShader (CPU), bien moins avec `PW_GPU=1`.
- Rapport final : fichiers modifiés, résultat de la suite (nombre de PASS, tests en échec avec leur détail),
  points douteux. Ne prétends pas qu'un test passe sans l'avoir lancé.

## Pièges connus du projet (three r185/r186, TSL) — à respecter dans tout ticket

1. **Émission paresseuse des nœuds TSL.** Une sous-expression partagée est émise dans le WGSL à l'endroit de
   son PREMIER usage. Si ce premier usage est dans un `If`, un `select` à branche, ou un `Loop` qui peut ne
   pas tourner, la variable vaut 0 ailleurs. Règle : toute valeur lue dans plusieurs branches ou dans et hors
   d'une boucle est forcée en variable avec `.toVar()` AVANT la branche/boucle. Cas déjà rencontrés :
   `normalWorld` lu d'abord dans un `select` (caustiques), `positionWorld × échelle` lu d'abord dans une boucle
   d'impacts (surface mouillée). Le détecteur C8 doit passer.
2. **Fusion des TextureNode par uuid.** Deux `texture(...)` dont les textures ont le même `uuid` deviennent UN
   seul uniform. Ne jamais partager une texture de remplacement entre deux rôles (T24).
3. **Uniforms rafraîchis.** Un `uniform()` ordinaire (groupe objet) n'est remis à jour que si l'objet change.
   Pour des valeurs changées à chaque frame dans des passes plein écran ou du compute, utiliser
   `.setGroup(renderGroup)` (voir `src/surface/WetGlass.ts`, `src/gi/DDGIVolume.ts`).
4. **Une seule liaison de sampler par texture en WGSL.** Une texture de profondeur lue à la fois en comparaison
   et en lecture brute : émettre la comparaison d'abord, lire le brut par `textureLoad` (voir
   `src/render/pcssShadow.ts`).
5. **Rien de partagé entre une passe et le verre sans passer par le BackdropManager.** Le verre lit le décor
   capturé SANS aucun verre ; ce qui doit être vu à travers le verre mais pas ailleurs va sur
   `BACKDROP_ONLY_LAYER` (couche 30).
6. **Graphe du verre inchangé par défaut.** Toute fonctionnalité ajoutée au verre est optionnelle ; désactivée,
   le rendu doit rester identique au bit près à l'existant (tests T6, T14, T38 en exemples).
7. **Pas de marque réelle.** Aucune reproduction de logo, d'étiquette ou de silhouette de produit existants :
   formes et marques inventées uniquement.
