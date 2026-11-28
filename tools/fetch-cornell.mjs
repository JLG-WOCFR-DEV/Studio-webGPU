// Télécharge la Cornell Box 2026 (Jakub Boksanský, CC0 : https://boksajak.github.io/blog/CornellBox2026) dans
// assets/cornell-box-2026/, hors dépôt : 97 Mo de glTF, l'environnement EXR et les quatre images de référence.
// Ne retélécharge pas un fichier déjà présent à la bonne taille.
import fs from 'node:fs';
import path from 'node:path';

const BASE = 'https://boksajak.github.io/files/cornell_box_2026/';
const OUT = 'assets/cornell-box-2026';
const FILES = [
  ['Cornell_Box_2026_Slatted_Pendant.gltf', 'Cornell_Box_2026_Slatted_Pendant.gltf'],
  ['Cornell_Striped_Studio_4K.exr', 'Cornell_Striped_Studio_4K.exr'],
  ...['render_front', 'render_front_crop', 'render_wide', 'render_detail', 'render_caustics'].map((n) => [`${n}.png`, `references/${n}.png`]),
];

fs.mkdirSync(path.join(OUT, 'references'), { recursive: true });
for (const [remote, local] of FILES) {
  const target = path.join(OUT, local), url = BASE + remote;
  const head = await fetch(url, { method: 'HEAD' });
  if (!head.ok) throw new Error(`${url} : ${head.status}`);
  const size = Number(head.headers.get('content-length'));
  if (fs.existsSync(target) && fs.statSync(target).size === size) { console.log('déjà là', local); continue; }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} : ${res.status}`);
  fs.writeFileSync(target, Buffer.from(await res.arrayBuffer()));
  console.log('téléchargé', local, (size / 1e6).toFixed(1), 'Mo');
}
