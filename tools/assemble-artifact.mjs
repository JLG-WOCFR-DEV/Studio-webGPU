// Assemble le dossier de l'artefact claude.ai du Studio, après npm run build : node tools/assemble-artifact.mjs <dossier de sortie>
// - index.html : dist/studio-artifact.html, three pris à côté de la page (./three/) au lieu de jsDelivr /gh/ (refusé).
// - three/ : fermeture des imports de la page dans vendor/three-r188 (build et examples/jsm).
// - plaques/, decors/, fruits/, textiles/, dragon.b64.txt : ressources chargées en relatif.
// Publication en deux envois vers la même adresse (64 Mo au plus par envoi) : la page et tout sauf textiles/, puis textiles/.
import fs from 'node:fs';
import path from 'node:path';

const out = path.resolve(process.argv[2]);
const THREE_DIR = 'vendor/three-r188';
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

let html = fs.readFileSync('dist/studio-artifact.html', 'utf8');
const gh = /https:\/\/cdn\.jsdelivr\.net\/gh\/mrdoob\/three\.js@[0-9a-f]+\//g;
const hits = html.match(gh)?.length ?? 0;
html = html.replace(gh, './three/');
if (/cdn\.jsdelivr\.net\/gh\//.test(html)) throw new Error('il reste une adresse jsDelivr /gh/');
// Jolt (fruits mous, src/studio/fruitSoft.ts) : servi à côté de la page plutôt que par le CDN, pour ne pas dépendre de
// ce que l'hébergement laisse charger à la demande. Variante wasm embarquée : un seul fichier JavaScript.
const JOLT = 'jolt/jolt-physics.wasm-compat.js';
const joltUrl = /https:\/\/cdn\.jsdelivr\.net\/npm\/jolt-physics@[^/"]+\/dist\/jolt-physics\.wasm-compat\.js/g;
if (!joltUrl.test(html)) throw new Error('importmap sans entrée jolt-physics');
html = html.replace(joltUrl, `./${JOLT}`);
fs.mkdirSync(path.join(out, 'jolt'), { recursive: true });
// Le fichier porte le binaire wasm brut dans une chaîne (octets de contrôle, dont ESC) : l'hébergement le refuse tel
// quel. Chaque caractère de contrôle devient son échappement \xNN : même chaîne pour JavaScript, texte net pour l'envoi.
fs.writeFileSync(path.join(out, JOLT), fs.readFileSync('node_modules/jolt-physics/dist/jolt-physics.wasm-compat.js', 'utf8')
  .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, (c) => '\\x' + c.charCodeAt(0).toString(16).padStart(2, '0')));
// Scans glTF : leur tampon binaire est intégré en data: (l'hébergement ne sert pas les .bin). three les relit par
// fetch ; ce relais les décode sur place, sans dépendre de ce que la page a le droit de charger.
const shim = `<script>(() => { const f = window.fetch; window.fetch = (input, init) => { const u = typeof input === 'string' ? input : input && input.url; if (typeof u === 'string' && u.startsWith('data:')) { const i = u.indexOf(','), head = u.slice(5, i), body = u.slice(i + 1); const type = head.split(';')[0] || 'application/octet-stream'; const bytes = head.endsWith(';base64') ? Uint8Array.from(atob(body), (c) => c.charCodeAt(0)) : new TextEncoder().encode(decodeURIComponent(body)); return Promise.resolve(new Response(bytes, { status: 200, headers: { 'content-type': type } })); } return f(input, init); }; })();</script>`;
if (!html.includes('<meta charset="utf-8">')) throw new Error('balise charset introuvable');
html = html.replace('<meta charset="utf-8">', `<meta charset="utf-8">
${shim}`);
fs.writeFileSync(path.join(out, 'index.html'), html);

// Spécificateurs three de la page → fichiers du dépôt three.
const toFile = (spec) => {
  if (spec === 'three' || spec === 'three/webgpu') return 'build/three.webgpu.js';
  if (spec === 'three/tsl') return 'build/three.tsl.js';
  if (spec.startsWith('three/addons/')) return 'examples/jsm/' + spec.slice('three/addons/'.length);
  if (spec.startsWith('three/examples/jsm/')) return 'examples/jsm/' + spec.slice('three/examples/jsm/'.length);
  return null;
};
const specs = (code) => [...code.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map((m) => m[1]);
const todo = [], seen = new Set();
const push = (f) => { const k = path.posix.normalize(f); if (!seen.has(k)) { seen.add(k); todo.push(k); } };
for (const s of specs(html)) { const f = toFile(s); if (f) push(f); }
while (todo.length) {
  const f = todo.pop(), src = path.join(THREE_DIR, f);
  if (!fs.existsSync(src)) throw new Error(`fichier three introuvable : ${f}`);
  const code = fs.readFileSync(src, 'utf8');
  for (const s of specs(code)) {
    if (s.startsWith('.')) push(path.posix.join(path.posix.dirname(f), s));
    else { const t = toFile(s); if (t) push(t); }
  }
  const dst = path.join(out, 'three', f);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

const copyDir = (from, to, filter = () => true) => {
  let n = 0, bytes = 0;
  for (const e of fs.readdirSync(from, { withFileTypes: true, recursive: true })) {
    if (!e.isFile()) continue;
    const rel = path.relative(from, path.join(e.parentPath ?? e.path, e.name));
    if (!filter(rel)) continue;
    const dst = path.join(out, to, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(path.join(from, rel), dst);
    n++; bytes += fs.statSync(dst).size;
  }
  return `${to} : ${n} fichiers, ${(bytes / 2 ** 20).toFixed(1)} Mo`;
};
// Variantes WebP (tools/compress-textures.py) : la page charge *_2k.webp.gltf et les cartes .webp des textiles ; le
// glTF JPEG d'origine et les PNG ne servent que de repli local, inutiles en ligne.
const hasSibling = (from, rel, ext) => fs.existsSync(path.join(from, rel.replace(/\.[^.]+$/, ext)));
const report = [
  copyDir('dist/plaques', 'plaques'), copyDir('dist/decors', 'decors'),
  copyDir('dist/fruits', 'fruits', (rel) => !(rel.endsWith('_2k.gltf') && hasSibling('dist/fruits', rel, '.webp.gltf'))),
  copyDir('dist/textiles', 'textiles', (rel) => !(rel.endsWith('.png') && hasSibling('dist/textiles', rel, '.webp'))), copyDir('dist/tracers', 'tracers'), copyDir('dist/type-fonts', 'type-fonts'),
  copyDir('dist/data', 'data'), copyDir('dist/ui-fonts', 'ui-fonts'),
];
fs.copyFileSync('dist/dragon.b64.txt', path.join(out, 'dragon.b64.txt'));
let embedded = 0;
const bins = new Set();   // un .bin peut servir à plusieurs glTF : supprimé après la boucle
for (const e of fs.readdirSync(path.join(out, 'fruits'), { withFileTypes: true, recursive: true })) {
  if (!e.isFile() || !e.name.endsWith('.gltf')) continue;
  const dir = e.parentPath ?? e.path, file = path.join(dir, e.name), gltf = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const b of gltf.buffers ?? []) {
    if (!b.uri || b.uri.startsWith('data:')) continue;
    const bin = path.join(dir, decodeURIComponent(b.uri));
    b.uri = 'data:application/octet-stream;base64,' + fs.readFileSync(bin).toString('base64');
    bins.add(bin); embedded++;
  }
  fs.writeFileSync(file, JSON.stringify(gltf));
}
for (const bin of bins) fs.rmSync(bin);
console.log(`glTF : ${embedded} tampons intégrés`);

const all = fs.readdirSync(out, { withFileTypes: true, recursive: true }).filter((e) => e.isFile())
  .map((e) => path.relative(out, path.join(e.parentPath ?? e.path, e.name)).replaceAll('\\', '/'));
const size = (f) => fs.statSync(path.join(out, f)).size;
console.log(`importmap : ${hits} adresses réécrites`);
console.log(`three : ${[...seen].length} fichiers`);
for (const r of report) console.log(r);
console.log(`total : ${all.length} fichiers, ${(all.reduce((s, f) => s + size(f), 0) / 2 ** 20).toFixed(1)} Mo ; plus gros : ${all.map((f) => [size(f), f]).sort((a, b) => b[0] - a[0]).slice(0, 4).map(([s, f]) => `${f} ${(s / 2 ** 20).toFixed(1)} Mo`).join(', ')}`);
fs.writeFileSync(path.join(out, '..', path.basename(out) + '-fichiers.json'), JSON.stringify(all.filter((f) => f !== 'index.html'), null, 1));
