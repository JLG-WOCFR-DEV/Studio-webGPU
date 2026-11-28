"""Compresse en WebP les textures téléchargées par le Studio, sans perte visible, et imprime les mesures.

  python tools/compress-textures.py            # textiles Stager puis scans de fruits
  python tools/compress-textures.py textiles   # ou fruits ; --all imprime tous les essais, pas seulement le retenu

Textiles (assets/textiles/stager-v1) : un .webp à côté de chaque PNG (les PNG restent, src/studio/stager-textiles.ts
s'en sert en repli). Fruits (assets/fruits/*) : textures/*.webp et un glTF *_2k.webp.gltf qui les déclare par
EXT_texture_webp, la source JPEG d'origine restant le repli prévu par l'extension.

Réglage par carte : le plus petit essai qui tient les seuils ci-dessous, mesurés contre la source décodée.
- normales : erreur angulaire après renormalisation, moyenne < 0,5° et 99,9e centile < 3° ;
- autres cartes : PSNR ≥ 45 dB sur chaque canal (couleur des fruits : 42 dB, ce que la source JPEG perd déjà) ;
- anisotropie : direction (RG) à < 0,5° en moyenne pondérée par l'intensité B, PSNR ≥ 40 dB et ±13 au pire par canal
  (les cartes Stager ont une direction constante et une intensité 152 ± 1,8 sur 255 : du bruit que le WebP lisse).
Fruits : une texture ne passe en WebP que si elle tient les seuils à 90 % au plus du poids du JPEG (sinon le JPEG
reste, sans extension) ; rien n'est écrit si l'ensemble ne gagne pas plus de 20 %.
"""
import io
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

root = Path(__file__).resolve().parents[1]
SHOW_ALL = '--all' in sys.argv
LOSSY = (80, 85, 90, 92, 95, 98, 100)


def encode(rgb: np.ndarray, lossless: bool, quality: int) -> bytes:
    buf = io.BytesIO()
    # Image neuve : aucune métadonnée (XMP Adobe, EXIF) recopiée dans le fichier.
    image = Image.fromarray(rgb, 'RGB')
    if lossless:
        image.save(buf, 'WEBP', lossless=True, quality=100, method=6)
    else:
        image.save(buf, 'WEBP', quality=quality, method=6)
    return buf.getvalue()


def decode(data: bytes) -> np.ndarray:
    with Image.open(io.BytesIO(data)) as image:
        return np.asarray(image.convert('RGB'))


def channel_stats(a: np.ndarray, b: np.ndarray) -> list[tuple[float, int]]:
    out = []
    for c in range(3):
        d = a[..., c].astype(np.int16) - b[..., c].astype(np.int16)
        mse = float(np.mean(d.astype(np.float64) ** 2))
        psnr = float('inf') if mse == 0 else 10 * np.log10(255 ** 2 / mse)
        out.append((psnr, int(np.abs(d).max())))
    return out


def unit(rgb: np.ndarray) -> np.ndarray:
    v = rgb.astype(np.float64) / 255 * 2 - 1
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-8)


def normal_error(a: np.ndarray, b: np.ndarray) -> tuple[float, float, float]:
    """Erreur angulaire (degrés) entre normales renormalisées : moyenne, 99,9e centile, max."""
    cos = np.clip(np.sum(unit(a) * unit(b), axis=-1), -1, 1)
    deg = np.degrees(np.arccos(cos))
    return float(deg.mean()), float(np.percentile(deg, 99.9)), float(deg.max())


def anisotropy_error(a: np.ndarray, b: np.ndarray) -> tuple[float, float]:
    """Direction RG signée (comme le shader : normalize(rg*2-1)), écart pondéré par l'intensité B : moyenne, 99,9e centile."""
    da = a[..., :2].astype(np.float64) / 255 * 2 - 1
    db = b[..., :2].astype(np.float64) / 255 * 2 - 1
    diff = np.angle(np.exp(1j * (np.arctan2(da[..., 1], da[..., 0]) - np.arctan2(db[..., 1], db[..., 0]))))
    deg = np.degrees(np.abs(diff))
    w = a[..., 2].astype(np.float64) / 255
    strong = deg[w > 0.25]
    return float(np.sum(deg * w) / max(np.sum(w), 1e-8)), float(np.percentile(strong, 99.9)) if strong.size else 0.0


def judge(kind: str, ref: np.ndarray, out: np.ndarray, psnr_floor: float) -> tuple[bool, str]:
    stats = channel_stats(ref, out)
    text = ' '.join(f'{"RGB"[c]} {"∞" if p == float("inf") else f"{p:.1f}"} dB/±{m}' for c, (p, m) in enumerate(stats))
    if kind == 'normal':
        mean, p999, worst = normal_error(ref, out)
        return mean < 0.5 and p999 < 3, f'{text} | angle moy {mean:.3f}° p99,9 {p999:.2f}° max {worst:.2f}°'
    ok = min(p for p, _ in stats) >= psnr_floor
    if kind == 'anisotropy':
        # Cartes Stager : direction constante (R 0, G 129) et intensité B 152 ± 1,8 (sur 255), un bruit que le WebP
        # avec perte lisse. Seuil propre : direction < 0,5°, intensité à ±5 % au pire et PSNR ≥ 40 dB par canal.
        mean, p999 = anisotropy_error(ref, out)
        ok = min(p for p, _ in stats) >= 40 and max(m for _, m in stats) <= 13 and mean < 0.5
        return ok, f'{text} | direction moy {mean:.3f}° p99,9 {p999:.2f}° (B > 0,25)'
    return ok, text


def best(kind: str, ref: np.ndarray, psnr_floor: float, lossless: bool = True) -> tuple[bytes, str, str] | None:
    """Le plus petit essai qui tient les seuils ; avec `lossless`, le sans-perte les tient toujours (repli garanti)."""
    tried = []
    for q in LOSSY:
        data = encode(ref, False, q)
        ok, text = judge(kind, ref, decode(data), psnr_floor)
        tried.append((len(data), ok, f'avec perte q{q}', text, data))
    if lossless:
        data = encode(ref, True, 100)
        tried.append((len(data), True, 'sans perte', judge(kind, ref, decode(data), psnr_floor)[1], data))
    if SHOW_ALL:
        for s, ok, lab, txt, _ in tried:
            print(f'      {"✓" if ok else "✗"} {lab:<16} {s / 2 ** 20:6.2f} Mo  {txt}')
    passing = [t for t in tried if t[1]]
    if not passing:
        return None
    size, _, label, text, data = min(passing, key=lambda t: t[0])
    return data, label, text


def mo(n: int) -> str:
    return f'{n / 2 ** 20:.2f} Mo'


def textiles() -> None:
    folder = root / 'assets/textiles/stager-v1'
    manifest_path = folder / 'manifest.json'
    manifest = json.loads(manifest_path.read_text(encoding='utf-8'))
    before = after = 0
    print('== Textiles Stager')
    for kind in ('satin', 'silk'):
        for channel in ('normal', 'surface', 'anisotropy'):
            src = folder / f'{kind}-{channel}.png'
            ref = np.asarray(Image.open(src).convert('RGB'))
            data, label, text = best(channel, ref, 45)
            dst = src.with_suffix('.webp')
            dst.write_bytes(data)
            before += src.stat().st_size
            after += len(data)
            print(f'  {src.name:<24} {mo(src.stat().st_size):>9} -> {mo(len(data)):>9} ({len(data) / src.stat().st_size:5.1%}) {label:<16} {text}')
            manifest[kind][channel]['webp'] = {'file': dst.name, 'bytes': len(data), 'encoding': label}
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding='utf-8')
    print(f'  total cartes PNG {mo(before)} -> WebP {mo(after)} ({1 - after / before:.1%} de gain)')


def fruits() -> None:
    print('== Scans de fruits (JPEG Poly Haven -> WebP, EXT_texture_webp)')
    plans = []
    before = after = 0
    for gltf_path in sorted((root / 'assets/fruits').glob('*/*_2k.gltf')):
        gltf = json.loads(gltf_path.read_text(encoding='utf-8'))
        # Normales et diffuse se reconnaissent par leur usage dans les matériaux.
        role = {}
        for m in gltf.get('materials', []):
            if 'normalTexture' in m:
                role[gltf['textures'][m['normalTexture']['index']]['source']] = 'normal'
            pbr = m.get('pbrMetallicRoughness', {})
            if 'baseColorTexture' in pbr:
                role[gltf['textures'][pbr['baseColorTexture']['index']]['source']] = 'color'
        encoded = {}
        for i, img in enumerate(gltf['images']):
            src = gltf_path.parent / img['uri']
            ref = np.asarray(Image.open(src).convert('RGB'))
            kind = role.get(i, 'data')
            size = src.stat().st_size
            before += size
            # Sans perte exclu : le WebP sans perte d'un JPEG décodé est toujours plus lourd que le JPEG.
            found = best(kind, ref, 42 if kind == 'color' else 45, lossless=False)
            # Les JPEG Poly Haven en qualité ~75 (pomme, citron vert, litchi) ne se battent pas à fidélité égale :
            # la texture garde alors son JPEG, sans extension.
            if found is None or len(found[0]) > 0.9 * size:
                after += size
                print(f'  {src.name:<36} {mo(size):>9}    JPEG conservé ({"aucun essai sous les seuils" if found is None else f"meilleur WebP {mo(len(found[0]))}, {found[1]}"})')
                continue
            data, label, text = found
            encoded[i] = (src.with_suffix('.webp'), data)
            after += len(data)
            print(f'  {src.name:<36} {mo(size):>9} -> {mo(len(data)):>9} ({len(data) / size:5.1%}) {label:<16} {text}')
        plans.append((gltf_path, gltf, encoded))
    gain = 1 - after / before
    print(f'  total textures {mo(before)} -> {mo(after)} ({gain:.1%} de gain)')
    if gain <= 0.20:
        print('  gain ≤ 20 % : conversion abandonnée, aucun fichier écrit')
        return
    for gltf_path, gltf, encoded in plans:
        # Écrit même sans texture convertie (litchi) : src/studio/fruits.ts charge *_2k.webp.gltf pour chaque scan.
        webp_index = {}
        for i, (dst, data) in encoded.items():
            dst.write_bytes(data)
            webp_index[i] = len(gltf['images'])
            gltf['images'].append({'mimeType': 'image/webp', 'name': gltf['images'][i].get('name', dst.stem),
                                   'uri': dst.relative_to(gltf_path.parent).as_posix()})
        for t in gltf['textures']:
            # La source JPEG reste celle du cœur glTF : repli des lecteurs sans WebP.
            if t['source'] in webp_index:
                t.setdefault('extensions', {})['EXT_texture_webp'] = {'source': webp_index[t['source']]}
        used = gltf.setdefault('extensionsUsed', [])
        if webp_index and 'EXT_texture_webp' not in used:
            used.append('EXT_texture_webp')
        out = gltf_path.with_name(gltf_path.name.replace('_2k.gltf', '_2k.webp.gltf'))
        out.write_text(json.dumps(gltf, indent=2), encoding='utf-8')
        print(f'  écrit {out.relative_to(root).as_posix()}')


which = [a for a in sys.argv[1:] if not a.startswith('--')] or ['textiles', 'fruits']
if 'textiles' in which:
    textiles()
if 'fruits' in which:
    fruits()
