# C4 — Choix du tone mapping et de l'exposition dans le lab

Branche : `codex/C4-tonemapping`. Prérequis : C1 fusionné.

## Pourquoi
La perception d'une teinte de verre (ambre, gel) dépend du tone mapping. Le lab est figé sur ACES Filmic.
three propose aussi AgX et Khronos PBR Neutral (fidèle aux couleurs de base sous éclairage neutre).

## Périmètre
`src/lab/main.ts` (état, panneau, API `window.__lab`), `src/lab/ui.ts` si besoin, `tools/tests.mjs`, `README.md`.

## À faire
1. État `toneMapping: 'aces' | 'agx' | 'neutral' | 'none'` (défaut `'aces'`, comportement actuel inchangé)
   et `exposure` (défaut 1). Paramètres d'URL `tm=aces|agx|neutral|none` et `exposure=`.
2. Correspondance : `ACESFilmicToneMapping`, `AgXToneMapping`, `NeutralToneMapping`, `NoToneMapping`
   (vérifie les noms exportés par `three/webgpu`). Appliquer à `renderer.toneMapping` et
   `renderer.toneMappingExposure`.
3. Panneau : dans la section d'en-tête ou une nouvelle section « Image », un contrôle segmenté
   « Tone mapping » et un curseur « Exposition » (0,25 à 4, échelle log si `ui.ts` le permet, sinon linéaire).
4. API de test : `window.__lab.setToneMapping(mode, exposure?)`.
5. Test T36 : scène 'boule' en mode custom ; pour chacun des 4 modes, `renderLinear` ne contient pas de NaN ;
   les captures canvas (sortie tone-mappée, via `window.__readCanvas` du harnais) diffèrent entre ACES, AgX et
   Neutral (écart moyen > 1/255) ; et changer de mode ne crée pas de nouveau pipeline pour les matériaux du
   verre (compte les pipelines comme T6 : `renderer._pipelines` ou le compteur utilisé dans T6).
   Si le changement de tone mapping recompile les matériaux, n'essaie pas de l'empêcher : rapporte-le et
   remplace ce critère par « aucune erreur de compilation ».

## Critères d'acceptation
- Défaut identique à aujourd'hui (les 23 tests existants passent sans changement).
- T36 PASS.
