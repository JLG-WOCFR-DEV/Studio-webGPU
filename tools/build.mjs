// Bundle du lab (three externe via importmap) → dist/local.html (tests) et dist/artifact.html (CDN).
import { build } from 'esbuild';
import fs from 'node:fs';
const thirdPartyBanner = { js: `/*! Three.js addons (MIT)\n${fs.readFileSync('vendor/r188/LICENSE', 'utf8')}*/` };

// Une seule version épinglée pour l'installation locale et les importmaps CDN.
const THREE = JSON.parse(fs.readFileSync('package.json', 'utf8')).dependencies.three;
// Lancer de rayons de la page Studio (src/studio/pathtracer.ts) : modules ESM servis tels quels (le BVH tourne dans un
// worker et les poids du débruiteur sont lus relativement au module), chargés à la demande. Versions installées.
// oidn-webgpu : son bundle autonome (lib/ importe sans extension, pour les bundlers seulement).
// three-gpu-pathtracer (src/studio/threeGpuTracer.ts) : sources ESM servies telles quelles ; clé finissant par « / » :
// préfixe de chemins (importmap).
const MUTRACER = { '@meimu/mutracer': 'lib/main.js', 'oidn-webgpu': 'dist/oidn.js', 'three-gpu-pathtracer/webgpu': 'src/webgpu/index.js',
  'three-gpu-pathtracer/src/': 'src/', 'three-mesh-bvh': 'src/index.js', 'three-mesh-bvh/webgpu': 'src/webgpu/index.js' };
const PT_EXTERNAL = ['three-gpu-pathtracer/*', 'three-mesh-bvh', 'three-mesh-bvh/*', 'oidn-webgpu'];
const version = (name) => JSON.parse(fs.readFileSync(`node_modules/${name}/package.json`, 'utf8')).version;
if (!/^\d+\.\d+\.\d+$/.test(THREE) || version('three') !== THREE) {
  throw new Error(`Three.js doit être épinglé et installé en ${THREE} ; exécuter npm ci avant le build.`);
}
const ptPackage = (name) => name.split('/').slice(0, name.startsWith('@') ? 2 : 1).join('/');
const ptImports = (local) => ({ ...Object.fromEntries(Object.entries(MUTRACER).map(([name, file]) => {
  const pkg = ptPackage(name);
  return [name, local ? `/node_modules/${pkg}/${file}` : `https://cdn.jsdelivr.net/npm/${pkg}@${version(pkg)}/${file}`];
})), 'three/examples/jsm/': local ? '/node_modules/three/examples/jsm/' : `https://cdn.jsdelivr.net/npm/three@${THREE}/examples/jsm/` });
await build({
  entryPoints: ['src/lab/main.ts'],
  banner: thirdPartyBanner,
  bundle: true, format: 'esm', target: 'es2022', outfile: 'dist/lab.js',
  external: ['three', 'three/webgpu', 'three/tsl', 'three/addons/*'],
  minify: process.argv.includes('--min'), legalComments: 'none', logLevel: 'warning',
});
const js = fs.readFileSync('dist/lab.js', 'utf8');
const tpl = fs.readFileSync('src/lab/index.template.html', 'utf8');
const map = (base, extra = {}) => `<script type="importmap">${JSON.stringify({ imports: {
  three: `${base}/build/three.webgpu.js`,
  'three/webgpu': `${base}/build/three.webgpu.js`,
  'three/tsl': `${base}/build/three.tsl.js`,
  'three/addons/': `${base}/examples/jsm/`,
  ...extra,
} })}</script>`;
// Barre « Lab | Studio » en haut des pages locales (pas des versions CDN, qui vivent seules) : lien vers l'autre page.
// Hors du canvas : les tests lisent l'image du canvas, la barre n'y change rien.
const nav = (here) => `<nav class="pages-nav" aria-label="Pages">${[['local.html', 'Lab', 'lab'], ['studio.html', 'Studio', 'studio'],
  ...(fs.existsSync('vendor/three-preview/sha256.json') ? [['preview.html', 'Expérimental', 'preview']] : [])]
  .map(([href, label, id]) => `<a href="${href}"${id === here ? ' aria-current="page"' : ''}>${label}</a>`).join('')}</nav>
<style>
  .pages-nav { position: fixed; z-index: 1; top: calc(12px + env(safe-area-inset-top, 0px)); left: 50%; transform: translateX(-50%); display: flex; gap: 2px; padding: 3px;
               background: rgba(12, 12, 14, .55); border: 1px solid rgba(255, 255, 255, .14); border-radius: 999px; -webkit-backdrop-filter: blur(10px); backdrop-filter: blur(10px); }
  .pages-nav a { display: block; padding: 8px 16px; border-radius: 999px; font: 500 11px/1 ui-monospace, "SF Mono", Menlo, Consolas, monospace; letter-spacing: .14em;
                 text-transform: uppercase; text-decoration: none; color: rgba(255, 255, 255, .72); transition: background .15s, color .15s; }
  .pages-nav a:hover { color: #fff; background: rgba(255, 255, 255, .1); }
  .pages-nav a[aria-current="page"] { color: #fff; background: var(--accent, #d8402c); }
  .pages-nav a:focus-visible { outline: 2px solid var(--accent, #d8402c); outline-offset: 2px; }
  @media (prefers-reduced-motion: reduce) { .pages-nav a { transition: none; } }
</style>`;
const page = (base) => tpl.replace('<!--IMPORTMAP-->', map(base)).replace('<!--SCRIPT-->', `<script type="module">\n${js}\n</script>`);
fs.writeFileSync('dist/local.html', `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"></head><body>\n${page('/node_modules/three')}\n${nav('lab')}\n</body></html>`);
fs.writeFileSync('dist/artifact.html', page(`https://cdn.jsdelivr.net/npm/three@${THREE}`).replace('<!--IMPORTMAP-->', '').replace(/^/, '<meta name="dragon-url" content="dragon.b64.txt">\n'));
fs.writeFileSync('dist/dragon.b64.txt', fs.readFileSync('assets/dragon.bin').toString('base64'));
fs.copyFileSync('assets/dragon.bin', 'dist/dragon.bin');
console.log('built', (js.length / 1024).toFixed(1), 'KiB');

// Banc de mesure GPU → dist/bench-local.html (headless) et dist/bench-artifact.html (CDN).
await build({
  entryPoints: ['src/bench/bench.ts'],
  banner: thirdPartyBanner,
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
  banner: thirdPartyBanner,
  bundle: true, format: 'esm', target: 'es2022', outfile: 'dist/studio.js',
  external: ['three', 'three/webgpu', 'three/tsl', 'three/addons/*', '@meimu/mutracer', ...PT_EXTERNAL],
  minify: process.argv.includes('--min'), legalComments: 'none', logLevel: 'warning',
});
const sjs = fs.readFileSync('dist/studio.js', 'utf8');
const stpl = fs.readFileSync('src/studio/index.template.html', 'utf8');
const spage = (base) => stpl.replace('<!--IMPORTMAP-->', map(base, ptImports(base.startsWith('/')))).replace('<!--SCRIPT-->', `<script type="module">\n${sjs}\n</script>`);
const previewLink = fs.existsSync('vendor/three-preview/sha256.json')
  ? '<section class="sec"><h3 class="sec-title">Essais de rendu</h3><a class="seg-btn" href="preview.html" style="text-decoration:none">Ouvrir les réflexions expérimentales</a><p class="note">SSR débruité, sonde locale et environnement en compute · WebGPU requis</p></section>' : '';
fs.writeFileSync('dist/studio.html', spage('/node_modules/three').replace('<div id="gfx-quick"></div>', `${previewLink}<div id="gfx-quick"></div>`)
  .replace('</body>', `${nav('studio')}\n</body>`));
// Objet « dragon » : la version CDN lit le dragon en base64 (même fichier que le lab).
fs.writeFileSync('dist/studio-artifact.html', spage(`https://cdn.jsdelivr.net/npm/three@${THREE}`).replace('<meta charset="utf-8">', '<meta charset="utf-8">\n<meta name="dragon-url" content="dragon.b64.txt">'));
// Le même banc Lightmap accompagne les variantes locale et CDN du Studio.
const { buildLightmap } = await import('./build-lightmap.mjs');
await buildLightmap(THREE);
console.log('studio', (sjs.length / 1024).toFixed(1), 'KiB');
// Textures de la plaque (Poly Haven, CC0) : chargées par la page Studio à la demande (src/studio/plates.ts).
fs.mkdirSync('dist/plaques', { recursive: true });
for (const f of fs.readdirSync('assets/plaques')) if (f.endsWith('.jpg')) fs.copyFileSync(`assets/plaques/${f}`, `dist/plaques/${f}`);
// Scans de fruits et planche (Poly Haven, CC0) : chargés seulement par la catégorie « Fruits » (src/studio/fruits.ts).
fs.cpSync('assets/fruits', 'dist/fruits', { recursive: true });

// Page typographie en cartes volantes (C19) → dist/type.html (three local, tests et captures) et dist/type-artifact.html (CDN).
// Polices Google chargées à l'exécution (balise <link> du modèle) : aucun fichier de police dans le dépôt.
await build({
  entryPoints: ['src/type/main.ts'],
  banner: thirdPartyBanner,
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
// Variante isolée, disponible lorsque les sources épinglées sont présentes dans le dépôt.
if (fs.existsSync('vendor/three-preview/sha256.json')) {
  const { buildPreview } = await import('./build-preview.mjs');
  await buildPreview();
}
