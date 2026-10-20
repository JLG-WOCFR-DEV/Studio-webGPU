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
