# Banc des fruits : temps réel contre Mutracer (256 spp, 912×528, ACES, pixels des fruits seulement)

| Scène | Part de l’image | PSNR (dB) | Luminance temps réel | Luminance Mutracer | Rapport | Rapports R, V, B |
|---|---|---|---|---|---|---|
| fruit-raisin-blanc | 0.151 | 16.51 | 107 | 89.9 | 1.191 | 1.113, 1.233, 0.784 |
| fruit-raisin-noir | 0.132 | 19.12 | 43.5 | 46.9 | 0.927 | 0.806, 0.974, 0.844 |
| fruit-raisin-rose | 0.153 | 17.43 | 68.3 | 81.5 | 0.839 | 1.007, 0.785, 0.717 |
| fruit-framboises | 0.107 | 15.4 | 46.6 | 46.8 | 0.997 | 1.351, 0.748, 0.779 |
| fruit-groseilles | 0.06 | 15.36 | 53.7 | 40.2 | 1.335 | 1.316, 1.368, 1.222 |
| fruit-agrumes | 0.255 | 15.14 | 130.1 | 99.6 | 1.307 | 1.329, 1.312, 1.008 |
| fruit-physalis | 0.115 | 14.26 | 117.7 | 94.4 | 1.247 | 1.325, 1.22, 1.104 |
| fruit-maquereau | 0.098 | 15.55 | 140 | 109.9 | 1.273 | 1.253, 1.301, 0.897 |
| fruit-scans | 0.16 | 14.93 | 51.9 | 77 | 0.674 | 0.896, 0.611, 0.395 |

Rapport : luminance moyenne du temps réel ÷ celle de Mutracer (1 = même énergie). Mesuré le 2026-11-08 ; raisin rosé remesuré après correction de sa couleur dans Mutracer.
