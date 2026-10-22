# C17 — Diffusion de la lumière dans le liquide (le liquide qui rougeoie)

Branche : `codex/C17-diffusion`. Prérequis : C10 (milieu composite), C11 (rétroéclairage), C16 fusionné. Périmètre :
`src/glass/transmissionNodes.ts`, `src/glass/uniforms.ts`, `src/lab/main.ts`, `tools/tests.mjs`,
`README.md`. **Pas en parallèle d'un autre ticket qui touche `transmissionNodes.ts`.**
Lis `docs/PLAN_v2.5.md` §5 (modèle de diffusion simple déjà conçu ; ici la source est le rétroéclairage).

## Pourquoi
Dans la référence, la lumière qui entre par le fond éclaire le liquide de l'intérieur : la base rougeoie,
la lueur décroît en montant, la bande de mousse s'allume. Le verre actuel ne fait que transmettre le fond.

## Modèle (diffusion simple, source sous la bouteille)
- Coefficients du liquide : σa (déjà : couleur/distance d'atténuation), σs (nouveau, couleur, faible),
  phase Henyey-Greenstein g = 0,6 (vers l'avant).
- Marche de N = 8 pas (décalage IGN) sur le segment réfracté entrée → sortie, limité à la partie sous
  `fillHeight` (calcul de C10).
- Lumière reçue au point x depuis le rétroéclairage (source sous le fond, direction ≈ verticale) :
  `L_bl · exp(−σt · (y(x) − y_fond))` — la distance au fond le long de la verticale remplace un rayon d'ombre
  (approximation documentée : source étendue sous le fond).
- Ajout : `Σ T(entrée→x) · σs · phase(cos θ) · L_reçue(x) · Δs`, θ entre la verticale et la direction de vue.
- Mousse : même calcul avec σs fort dans la bande de mousse.
- Branche uniforme : σs = 0 et mousse nulle → graphe C10 au bit près.

## Tests
- T60 : σs = 0 ≡ C10 au bit près.
- T61 : rétroéclairage 0 → 2 : luminance du bas du corps × ≥ 1,5 ; la luminance décroît avec la hauteur
  (bas > milieu > haut du corps).
- T62 : coût — N = 8 pas reste sous 0,8 ms en 1440p (banc, mesure par Claude).

## Critères d'acceptation
Capture `shots/bouteille-lueur.png`, rétroéclairage 1,5, à comparer aux images 3 et 6 de la planche.
