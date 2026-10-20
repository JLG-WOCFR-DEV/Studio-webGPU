# Banc v2.4 — ordonnanceur, ombres PCSS, caustiques douces (NVIDIA Lovelace, Chrome, lots saturés, 4 tours)

ms/frame médians.

| Configuration | 2560×1440 | 3840×2160 |
|---|---|---|
| référence sans verre | 0.325 | 0.729 |
| custom G1 v2.2 | 0.655 | 1.446 |
| custom G1 + nœud opaque, sans GI (base) | 0.747 | 1.596 |
| custom G1 + GI DDGI (recalcul chaque frame) | 1.170 | 2.003 |
| custom G1 + GI + caustiques RGB (recalcul chaque frame) | 1.721 | 2.517 |
| **custom G1 + GI + caustiques RGB, scène statique (ordonnanceur)** | **0.749** | **1.597** |
| custom G1 + nœud + ombres PCSS 1° (Δ vs base) | 0.922 (+0.18) | 1.877 (+0.28) |

Scène statique : GI et caustiques convergées puis arrêtées par l'ordonnanceur → coût identique à la base
(+0.002 ms), soit −0.97 ms (1440p) et −0.92 ms (4K) par rapport au recalcul continu.
Ombres PCSS (2048², 16 + 16 taps, demi-angle 1°) : +0.18 / +0.28 ms, shadow map lui-même mis à jour
seulement sur changement (ici forcé chaque frame par le mode « non statique » du banc : pire cas).
Le bruit de mesure entre deux sessions est d'environ ±0.07 ms (custom G1 v2.2 : 0.721 → 0.655).
