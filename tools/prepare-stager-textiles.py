"""Copie les cartes exportées par Stager en suivant les indices glTF, pas les noms ambigus."""
import json
import shutil
from pathlib import Path
from PIL import Image

root = Path(__file__).resolve().parents[1]
source = root / 'sources/stager-textiles-v1'
target = root / 'assets/textiles/stager-v1'
target.mkdir(parents=True, exist_ok=True)
report = {}
for kind, project in [('satin', 'Satin-4K'), ('silk', 'Silk-4K')]:
    gltf_path = source / f'{project}.gltf'
    if not gltf_path.exists():
        print(f'{kind}: export Stager encore absent')
        continue
    gltf = json.loads(gltf_path.read_text(encoding='utf-8'))
    material = gltf['materials'][0]
    pbr = material['pbrMetallicRoughness']
    assert pbr.get('metallicFactor', 1) == 0, 'Un tissu doit rester diélectrique'
    indices = {
        'color': pbr['baseColorTexture']['index'],
        'surface': pbr['metallicRoughnessTexture']['index'],
        'normal': material['normalTexture']['index'],
        'anisotropy': material['extensions']['KHR_materials_anisotropy']['anisotropyTexture']['index'],
    }
    report[kind] = {}
    for channel, index in indices.items():
        src = source / gltf['images'][gltf['textures'][index]['source']]['uri']
        dst = target / f'{kind}-{channel}{src.suffix}'
        shutil.copy2(src, dst)
        with Image.open(src) as image:
            report[kind][channel] = {'source': str(src.relative_to(root)), 'file': dst.name,
                                     'size': list(image.size), 'bytes': dst.stat().st_size}
    print(f'{kind}: quatre cartes Stager copiées sans réencodage')
(target / 'manifest.json').write_text(json.dumps(report, indent=2), encoding='utf-8')
