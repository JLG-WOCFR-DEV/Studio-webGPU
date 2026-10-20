# C0 — Harnais de test portable et scripts npm

Branche : `codex/C0-harnais`. Prérequis : aucun.

## Pourquoi
Les scripts de test lancent Chromium avec un chemin en dur (`/opt/pw-browsers/chromium-1194/chrome-linux/chrome`)
et forcent SwiftShader (`--use-webgpu-adapter=swiftshader`). Ils ne tournent donc que dans l'environnement
d'origine. Il faut qu'ils tournent aussi sur une machine Windows/macOS avec un vrai GPU.

## Périmètre
`tools/harness.mjs` et les scripts qui lancent Chromium : `tools/bench-local.mjs`, `tools/bench-shot.mjs`,
`tools/gi-smoke.mjs`, `tools/smoke.mjs`, `tools/gputest.mjs`, `tools/min.mjs`, `tools/raw.mjs`,
`tools/_bench-dbg.mjs` ; `package.json`.

## À faire
1. Dans `tools/harness.mjs`, exporter une fonction `launchOptions()` qui renvoie les options de
   `chromium.launch` :
   - `executablePath` : `process.env.PW_CHROMIUM` s'il est défini ; sinon, si le fichier
     `/opt/pw-browsers/chromium-1194/chrome-linux/chrome` existe, ce chemin ; sinon `undefined`
     (Chromium fourni par Playwright).
   - `args` : `['--enable-unsafe-webgpu']`, plus, si `process.env.PW_GPU !== '1'`,
     `['--enable-features=Vulkan', '--use-angle=swiftshader', '--use-webgpu-adapter=swiftshader']`.
   - `headless` : `process.env.PW_HEADFUL !== '1'`.
2. Remplacer tous les `chromium.launch({...})` des scripts listés par `chromium.launch(launchOptions())`
   (import depuis `./harness.mjs`).
3. `package.json` : scripts
   - `typecheck` : `tsc -p .`
   - `build` : `node tools/build.mjs`
   - `serve` : `node tools/serve.mjs . ${PORT:-5173}` (fais un petit script Node `tools/run-tests.mjs` si la
     syntaxe shell n'est pas portable sous Windows)
   - `test` : build, démarre le serveur sur `PORT` (défaut 5173), lance `tools/tests.mjs`, arrête le
     serveur, code de sortie ≠ 0 si un test échoue (`tools/tests.mjs` affiche `N/M PASS` en dernière ligne
     utile ; fais-le sortir avec `process.exitCode = 1` s'il y a des échecs).
   - `test:gi` : idem pour `tools/tests-gi.mjs` (argument `all`).
   Écris `tools/run-tests.mjs` en Node pur (pas de `&`, `kill` ni syntaxe bash) pour Windows.
4. README, section « Commandes » : documenter `PW_CHROMIUM`, `PW_GPU`, `PW_HEADFUL`, `PORT` et les scripts.

## Critères d'acceptation
- `npm run typecheck` et `npm run build` passent.
- `npm test` passe sur ta machine avec `PW_GPU=1` (23/23) ; indique le temps total.
- Aucun changement dans `src/`.
