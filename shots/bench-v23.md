# Banc v2.3 — caustiques et GI (NVIDIA Lovelace, Chrome, lots saturés, 4 tours entrelacés)

ms/frame médians. Δ = surcoût par rapport à la ligne de base indiquée.

| Configuration | 2560×1440 | 3840×2160 |
|---|---|---|
| référence sans verre | 0.332 | 0.782 |
| custom G1 v2.2 | 0.721 | 1.523 |
| custom G1 + caustiques blanches (Δ vs G1 v2.2) | 1.143 (+0.42) | 1.864 (+0.34) |
| custom G1 + caustiques RGB (Δ vs G1 v2.2) | 1.304 (+0.58) | 2.048 (+0.53) |
| custom G4 v2.2 | 1.440 | 2.038 |
| custom G4 + caustiques RGB (Δ vs G4 v2.2) | 2.075 (+0.64) | 2.758 (+0.72) |
| custom G1 + nœud opaque, sans GI (base GI) | 0.792 | 1.673 |
| custom G1 + GI DDGI (Δ vs base GI) | 1.218 (+0.43) | 2.107 (+0.43) |
| custom G1 + GI + caustiques RGB (Δ vs base GI) | 1.871 (+1.08) | 2.643 (+0.97) |

GI : 17×8×15 = 2040 sondes × 96 rayons = 196 k rayons/frame, BVH ~31 k triangles + décor ; coût indépendant
de la résolution (tracé et mise à jour des atlas en compute ; l'échantillonnage par pixel est négligeable).
Caustiques : cartes 1024², grille 384² (×3 en RGB), recalculées à chaque frame (pire cas).
