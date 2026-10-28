// Bundle du lab (three externe via importmap) → dist/local.html (tests) et dist/artifact.html (CDN).
import { build } from 'esbuild';
import fs from 'node:fs';

const THREE = '0.186.1';
await build({
  entryPoints: ['src/lab/main.ts'],
  bundle: true, format: 'esm', target: 'es2022', outfile: 'dist/lab.js',
  external: ['three', 'three/webgpu', 'three/tsl', 'three/addons/*'],
  minify: process.argv.includes('--min'), legalComments: 'none', logLevel: 'warning',
});
const js = fs.readFileSync('dist/lab.js', 'utf8');
const tpl = fs.readFileSync('src/lab/index.template.html', 'utf8');
const map = (base) => `<script type="importmap">${JSON.stringify({ imports: {
  three: `${base}/build/three.webgpu.js`,
  'three/webgpu': `${base}/build/three.webgpu.js`,
  'three/tsl': `${base}/build/three.tsl.js`,
  'three/addons/': `${base}/examples/jsm/`,
} })}</script>`;
const page = (base) => tpl.replace('<!--IMPORTMAP-->', map(base)).replace('<!--SCRIPT-->', `<script type="module">\n${js}\n</script>`);
fs.writeFileSync('dist/local.html', `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"></head><body>\n${page('/node_modules/three')}\n</body></html>`);
fs.writeFileSync('dist/artifact.html', page(`https://cdn.jsdelivr.net/npm/three@${THREE}`).replace('<!--IMPORTMAP-->', '').replace(/^/, '<meta name="dragon-url" content="dragon.b64.txt">\n'));
fs.writeFileSync('dist/dragon.b64.txt', fs.readFileSync('assets/dragon.bin').toString('base64'));
fs.copyFileSync('assets/dragon.bin', 'dist/dragon.bin');
console.log('built', (js.length / 1024).toFixed(1), 'KiB');

// Banc de mesure GPU → dist/bench-local.html (headless) et dist/bench-artifact.html (CDN).
await build({
  entryPoints: ['src/bench/bench.ts'],
  bundle: true, format: 'esm', target: 'es2022', outfile: 'dist/bench.js',
  external: ['three', 'three/webgpu', 'three/tsl', 'three/addons/*'],
  minify: process.argv.includes('--min'), legalComments: 'none', logLevel: 'warning',
});
const bjs = fs.readFileSync('dist/bench.js', 'utf8');
const btpl = fs.readFileSync('src/bench/bench.template.html', 'utf8');
const bpage = (base) => btpl.replace('<!--IMPORTMAP-->', map(base)).replace('<!--SCRIPT-->', `<script type="module">\n${bjs}\n</script>`);
fs.writeFileSync('dist/bench-local.html', `<!doctype html><html><head><meta charset="utf-8"></head><body>${bpage('/node_modules/three')}</body></html>`);
fs.writeFileSync('dist/bench-artifact.html', bpage(`https://cdn.jsdelivr.net/npm/three@${THREE}`));
console.log('bench', (bjs.length / 1024).toFixed(1), 'KiB');

// Page Studio (C18) → dist/studio.html (three local, tests et captures) et dist/studio-artifact.html (CDN).
// Même bundle que le lab pour la partie three : externe, importmap ; la page est un document complet (son template).
await build({
  entryPoints: ['src/studio/main.ts'],
  bundle: true, format: 'esm', target: 'es2022', outfile: 'dist/studio.js',
  external: ['three', 'three/webgpu', 'three/tsl', 'three/addons/*'],
  minify: process.argv.includes('--min'), legalComments: 'none', logLevel: 'warning',
});
const sjs = fs.readFileSync('dist/studio.js', 'utf8');
const stpl = fs.readFileSync('src/studio/index.template.html', 'utf8');
const spage = (base) => stpl.replace('<!--IMPORTMAP-->', map(base)).replace('<!--SCRIPT-->', `<script type="module">\n${sjs}\n</script>`);
fs.writeFileSync('dist/studio.html', spage('/node_modules/three'));
fs.writeFileSync('dist/studio-artifact.html', spage(`https://cdn.jsdelivr.net/npm/three@${THREE}`));
console.log('studio', (sjs.length / 1024).toFixed(1), 'KiB');
// Textures de la plaque (Poly Haven, CC0) : chargées par la page Studio à la demande (src/studio/plates.ts).
fs.mkdirSync('dist/plaques', { recursive: true });
for (const f of fs.readdirSync('assets/plaques')) if (f.endsWith('.jpg')) fs.copyFileSync(`assets/plaques/${f}`, `dist/plaques/${f}`);

// Page typographie en cartes volantes (C19) → dist/type.html (three local, tests et captures) et dist/type-artifact.html (CDN).
// Polices Google chargées à l'exécution (balise <link> du modèle) : aucun fichier de police dans le dépôt.
await build({
  entryPoints: ['src/type/main.ts'],
  bundle: true, format: 'esm', target: 'es2022', outfile: 'dist/type.js',
  external: ['three', 'three/webgpu', 'three/tsl', 'three/addons/*'],
  minify: process.argv.includes('--min'), legalComments: 'none', logLevel: 'warning',
});
const tjs = fs.readFileSync('dist/type.js', 'utf8');
const ttpl = fs.readFileSync('src/type/index.template.html', 'utf8');
const tpage = (base) => ttpl.replace('<!--IMPORTMAP-->', map(base)).replace('<!--SCRIPT-->', `<script type="module">\n${tjs}\n</script>`);
fs.writeFileSync('dist/type.html', tpage('/node_modules/three'));
fs.writeFileSync('dist/type-artifact.html', tpage(`https://cdn.jsdelivr.net/npm/three@${THREE}`));
console.log('type', (tjs.length / 1024).toFixed(1), 'KiB');
