# Score des captures du banc Cornell Box 2026 (tools/compare-cornell.mjs) contre les images de référence de la scène.
#
#   python tools/score-cornell.py [spp] [dossier]
#
# La courbe de tons des références n'est pas publiée, et aucun opérateur courant ne la reproduit sur les pixels de
# l'environnement (écart de 15 niveaux au mieux). D'où une courbe par canal, croissante, ajustée radiance → pixel sur la moyenne
# des deux moteurs : la même pour les deux, donc aucun moteur n'est avantagé. Elle absorbe un écart global de tons ou d'exposition,
# pas un écart local (ombre, caustique, reflet). Le PSNR dit donc la ressemblance de structure, pas la justesse absolue de l'énergie.
#
# Sorties : scores.json, et compare-<caméra>.png (référence, moteurs, écart ×4 de chaque moteur) à côté des captures.
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

SPP = sys.argv[1] if len(sys.argv) > 1 else '2048'
OUT = Path(sys.argv[2] if len(sys.argv) > 2 else 'shots/cornell')
REFS = Path('assets/cornell-box-2026/references')
ENGINES = ['mutracer', 'three-gpu']
CAMERAS = ['front', 'wide', 'caustics', 'detail']
EXPOSURE = 0.25  # exposition des captures (tools/compare-cornell.mjs)
# Vue de face : l'intérieur de la boîte seulement ; le reste de l'image est l'environnement, identique partout.
BOX = {'front': (40 / 720, 695 / 720, 305 / 1280, 975 / 1280)}
# Zones qui séparent les moteurs (haut, bas, gauche, droite, en pixels à 1280 × 720) : tôle irisée de face, sol des caustiques.
ZONES = {'front': {'tole': (315, 515, 680, 815)}, 'caustics': {'tole': (0, 370, 0, 300), 'sol': (400, 720, 100, 1000)}}


def to_linear(x):
    return np.where(x <= 0.04045, x / 12.92, ((x + 0.055) / 1.055) ** 2.4)


def load(path):
    return np.asarray(Image.open(path).convert('RGB'), dtype=np.float64) / 255


def isotonic(y, w):
    """Régression croissante (pool adjacent violators)."""
    blocks = []
    for v, n in zip(y, w):
        blocks.append([v * n, n, 1])
        while len(blocks) > 1 and blocks[-2][0] / blocks[-2][1] > blocks[-1][0] / blocks[-1][1]:
            s, m, c = blocks.pop()
            blocks[-1][0] += s
            blocks[-1][1] += m
            blocks[-1][2] += c
    out = []
    for s, m, c in blocks:
        out += [s / m] * c
    return np.array(out)


def fit_curve(x, y, mask):
    """Radiance (échelle log) → pixel de la référence, un canal."""
    lx = np.log2(np.maximum(x, 1e-5))
    edges = np.quantile(lx[mask], np.linspace(0, 1, 129))
    edges = np.unique(edges)
    idx = np.clip(np.searchsorted(edges, lx[mask]) - 1, 0, len(edges) - 2)
    n = np.bincount(idx, minlength=len(edges) - 1).astype(float)
    keep = n > 0
    sx = np.bincount(idx, lx[mask], minlength=len(edges) - 1)[keep] / n[keep]
    sy = np.bincount(idx, y[mask], minlength=len(edges) - 1)[keep] / n[keep]
    return sx, isotonic(sy, n[keep])


def psnr(a, b, mask):
    return float(-10 * np.log10(np.mean((a[mask] - b[mask]) ** 2)))


scores = []
for cam in CAMERAS:
    renders = {}
    for e in ENGINES:
        p = OUT / f'{e}-{cam}-{SPP}.png'
        if p.exists():
            renders[e] = to_linear(load(p)) / EXPOSURE
    if not renders:
        continue
    h, w = next(iter(renders.values())).shape[:2]
    ref = np.asarray(Image.open(REFS / f'render_{cam}.png').convert('RGB').resize((w, h), Image.LANCZOS), dtype=np.float64) / 255
    mask = np.ones((h, w), bool)
    if cam in BOX:
        t, b, l, r = BOX[cam]
        mask[:] = False
        mask[int(t * h):int(b * h), int(l * w):int(r * w)] = True
    # Pixels saturés de la référence : la courbe n'y dit rien.
    fit_mask = mask & (ref.max(axis=2) < 250 / 255)
    mean = sum(renders.values()) / len(renders)
    curves = [fit_curve(mean[..., c], ref[..., c], fit_mask) for c in range(3)]

    def tone(img):
        return np.stack([np.interp(np.log2(np.maximum(img[..., c], 1e-5)), *curves[c]) for c in range(3)], axis=-1)

    # Grain : comparaison après un léger flou (les deux images, 3 × 3), pour ne pas mesurer le bruit restant.
    def blur(a):
        k = np.ones(3) / 3
        for axis in (0, 1):
            a = np.apply_along_axis(lambda v: np.convolve(v, k, mode='same'), axis, a)
        return a

    row = {'camera': cam, 'pixels': int(mask.sum())}
    panels = [ref]
    toned = {}
    for e, img in renders.items():
        t = tone(img)
        toned[e] = t
        row[e] = {'psnr': round(psnr(t, ref, mask), 2), 'psnr_flou': round(psnr(blur(t), blur(ref), mask), 2),
                  'biais_niveaux': [round(float(np.mean((t - ref)[..., c][mask]) * 255), 2) for c in range(3)]}
        for zone, (top, bottom, left, right) in ZONES.get(cam, {}).items():
            z = np.zeros((h, w), bool)
            z[top * h // 720:bottom * h // 720, left * w // 1280:right * w // 1280] = True
            row[e][f'psnr_flou_{zone}'] = round(psnr(blur(t), blur(ref), z), 2)
        panels.append(t)
    if len(renders) == 2:
        a, b = list(renders.values())
        row['entre_moteurs'] = {'psnr': round(psnr(tone(a), tone(b), mask), 2),
                                'ratio_radiance': [round(float(np.mean(a[..., c][mask]) / np.mean(b[..., c][mask])), 4) for c in range(3)]}
    for e in renders:
        panels.append(np.clip(np.abs(toned[e] - ref) * 4, 0, 1))
    scores.append(row)
    columns = (len(panels) + 1) // 2
    rows = [np.concatenate(panels[i:i + columns] + [np.zeros_like(ref)] * (columns - len(panels[i:i + columns])), axis=1) for i in range(0, len(panels), columns)]
    sheet = (np.clip(np.concatenate(rows, axis=0), 0, 1) * 255 + 0.5).astype(np.uint8)
    Image.fromarray(sheet).resize((sheet.shape[1] // 2, sheet.shape[0] // 2), Image.LANCZOS).save(OUT / f'compare-{cam}.png')
    print(json.dumps(row, ensure_ascii=False))

(OUT / 'scores.json').write_text(json.dumps({'spp': SPP, 'scores': scores}, indent=2, ensure_ascii=False), encoding='utf8')
