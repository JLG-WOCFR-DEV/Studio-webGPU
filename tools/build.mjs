// Bundle du lab (three externe via importmap) → dist/local.html (tests) et dist/artifact.html (CDN).
import { build } from 'esbuild';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { threeBases } from './three-version.mjs';
import { buildTracedFoil, tracedFoilImports } from './build-traced-foil.mjs';
const thirdPartyBanner = { js: `/*! Three.js addons (MIT)\n${fs.readFileSync('vendor/r188/LICENSE', 'utf8')}\nHolospot (spectral observer)\n${fs.readFileSync('vendor/LICENSE-Holospot.txt', 'utf8')}*/` };

// Une seule version épinglée pour l'installation locale et les importmaps CDN.
const THREE = JSON.parse(fs.readFileSync('package.json', 'utf8')).dependencies.three;
// Lancer de rayons de la page Studio (src/studio/pathtracer.ts) : modules ESM servis tels quels (le BVH tourne dans un
// worker et les poids du débruiteur sont lus relativement au module), chargés à la demande. Versions installées.
// oidn-webgpu : son bundle autonome (lib/ importe sans extension, pour les bundlers seulement).
// three-gpu-pathtracer (src/studio/threeGpuTracer.ts) : sources ESM servies telles quelles ; clé finissant par « / » :
// préfixe de chemins (importmap).
const PT_PACKAGES = { 'oidn-webgpu': 'dist/oidn.js', 'jolt-physics': 'dist/jolt-physics.wasm-compat.js',
  'three-mesh-bvh': 'src/index.js', 'three-mesh-bvh/webgpu': 'src/webgpu/index.js' };
// jolt-physics (src/studio/fruitSoft.ts) : variante wasm embarquée, chargée à la demande par les scènes de fruits scannés.
const PT_EXTERNAL = ['three-gpu-pathtracer/*', 'three-mesh-bvh', 'three-mesh-bvh/*', 'oidn-webgpu', 'jolt-physics'];
// Racines de three des importmaps : r188dev (vendor/three-r188) par défaut, r187 npm avec --stable.
const BASES = threeBases();
const version = (name) => JSON.parse(fs.readFileSync(`node_modules/${name}/package.json`, 'utf8')).version;
if (!/^\d+\.\d+\.\d+$/.test(THREE) || version('three') !== THREE) {
  throw new Error(`Three.js doit être épinglé et installé en ${THREE} ; exécuter npm ci avant le build.`);
}
const ptPackage = (name) => name.split('/').slice(0, name.startsWith('@') ? 2 : 1).join('/');
const ptImports = (local) => ({ ...Object.fromEntries(Object.entries(PT_PACKAGES).map(([name, file]) => {
  const pkg = ptPackage(name);
  return [name, local ? `/node_modules/${pkg}/${file}` : `https://cdn.jsdelivr.net/npm/${pkg}@${version(pkg)}/${file}`];
})), ...tracedFoilImports, 'three/examples/jsm/': `${local ? BASES.local : BASES.cdn}/examples/jsm/` });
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
export const nav = (here, advanced = false) => `<nav class="pages-nav pages-nav-${here}" aria-label="Pages">${[[advanced ? 'lab-advanced.html' : 'local.html', 'Lab', 'lab'], [advanced ? 'studio-advanced.html' : 'studio.html', 'Studio', 'studio']]
  .map(([href, label, id]) => `<a href="${href}"${id === here ? ' aria-current="page"' : ''}>${label}</a>`).join('')}</nav>
<style>
  .pages-nav { position: fixed; z-index: 1; top: calc(12px + env(safe-area-inset-top, 0px)); left: 50%; transform: translateX(-50%); display: flex; gap: 2px; padding: 3px;
               background: rgba(12, 12, 14, .55); border: 1px solid rgba(255, 255, 255, .14); border-radius: 999px; -webkit-backdrop-filter: blur(10px); backdrop-filter: blur(10px); }
  .pages-nav a { display: block; padding: 8px 16px; border-radius: 999px; font: 500 11px/1 ui-monospace, "SF Mono", Menlo, Consolas, monospace; letter-spacing: .14em;
                 text-transform: uppercase; text-decoration: none; color: rgba(255, 255, 255, .72); transition: background .15s, color .15s; }
  .pages-nav a:hover { color: #fff; background: rgba(255, 255, 255, .1); }
  .pages-nav a[aria-current="page"] { color: #fff; background: var(--accent, #d8402c); }
  .pages-nav a:focus-visible { outline: 2px solid var(--accent, #d8402c); outline-offset: 2px; }
  @media (min-width: 641px) and (max-width: 900px) { .pages-nav-studio { left: 12px; transform: none; } }
  @media (prefers-reduced-motion: reduce) { .pages-nav a { transition: none; } }
</style>`;
const page = (base) => tpl.replace('<!--IMPORTMAP-->', map(base)).replace('<!--SCRIPT-->', `<script type="module">\n${js}\n</script>`);
fs.writeFileSync('dist/local.html', `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"></head><body>\n${page(BASES.local)}\n${nav('lab')}\n</body></html>`);
fs.writeFileSync('dist/artifact.html', page(BASES.cdn).replace('<!--IMPORTMAP-->', '').replace(/^/, '<meta name="dragon-url" content="dragon.b64.txt">\n'));
fs.writeFileSync('dist/dragon.b64.txt', fs.readFileSync('assets/dragon.bin').toString('base64'));
fs.copyFileSync('assets/dragon.bin', 'dist/dragon.bin');
console.log('three', BASES.label);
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
fs.writeFileSync('dist/bench-local.html', `<!doctype html><html><head><meta charset="utf-8"></head><body>${bpage(BASES.local)}</body></html>`);
fs.writeFileSync('dist/bench-artifact.html', bpage(BASES.cdn));
console.log('bench', (bjs.length / 1024).toFixed(1), 'KiB');

// Page Studio (C18) → dist/studio.html (three local, tests et captures) et dist/studio-artifact.html (CDN).
// Même bundle que le lab pour la partie three : externe, importmap ; la page est un document complet (son template).
await buildTracedFoil();
await build({
  entryPoints: ['src/studio/main.ts'],
  banner: thirdPartyBanner,
  bundle: true, format: 'esm', target: 'es2022', outfile: 'dist/studio.js',
  external: ['three', 'three/webgpu', 'three/tsl', 'three/addons/*', '@meimu/mutracer', '@meimu/mutracer/three', '@meimu/mutracer/materialx', ...PT_EXTERNAL],
  minify: process.argv.includes('--min'), legalComments: 'none', logLevel: 'warning',
});
const sjs = fs.readFileSync('dist/studio.js', 'utf8');
const stpl = fs.readFileSync('src/studio/index.template.html', 'utf8');
const spage = (base, script) => stpl.replace('<!--IMPORTMAP-->', map(base, ptImports(base.startsWith('/')))).replace('<!--SCRIPT-->', () => script);
// Page locale : script externe (cache HTTP distinct de la page, analysé hors du flux du HTML), versionné par son
// empreinte pour qu'un rechargement ne reprenne jamais un ancien bundle.
const shash = createHash('sha256').update(sjs).digest('hex').slice(0, 12);
fs.writeFileSync('dist/studio.html', spage(BASES.local, `<script type="module" src="studio.js?v=${shash}"></script>`).replace('</body>', `${nav('studio')}\n</body>`));
// Version CDN (artefact) : page autonome, bundle minifié intégré. Objet « dragon » : lu en base64 (même fichier que le lab).
const smin = (await build({
  entryPoints: ['src/studio/main.ts'], banner: thirdPartyBanner, bundle: true, format: 'esm', target: 'es2022', write: false,
  external: ['three', 'three/webgpu', 'three/tsl', 'three/addons/*', '@meimu/mutracer', '@meimu/mutracer/three', '@meimu/mutracer/materialx', ...PT_EXTERNAL],
  minify: true, legalComments: 'none', logLevel: 'warning',
})).outputFiles[0].text;
fs.writeFileSync('dist/studio-artifact.html', spage(BASES.cdn, `<script type="module">\n${smin}\n</script>`).replace('<meta charset="utf-8">', '<meta charset="utf-8">\n<meta name="dragon-url" content="dragon.b64.txt">'));
// Données générées lourdes (drapés de satin, lettrages des lunettes) : JSON lus à la demande, hors du bundle. Source :
// les modules src/studio/*.generated.ts, importés ici grâce au retrait des types de Node (22.18 et plus).
fs.mkdirSync('dist/data', { recursive: true });
{
  const satin = await import('../src/studio/satin-mesh.generated.ts');
  const rose = await import('../src/studio/satin-rose-mesh.generated.ts');
  const marks = await import('../src/studio/eyewear-marks.generated.ts');
  fs.writeFileSync('dist/data/satin-mesh.json', JSON.stringify({ cols: satin.satinCols, rows: satin.satinRows, vertices: satin.satinVertices }));
  fs.writeFileSync('dist/data/satin-rose-mesh.json', JSON.stringify({ floor: rose.satinRoseFloor, wall: rose.satinRoseWall }));
  fs.writeFileSync('dist/data/eyewear-marks.json', JSON.stringify(marks.EYEWEAR_MARKS));
}
// Le même banc Lightmap accompagne les variantes locale et CDN du Studio.
const { buildLightmap } = await import('./build-lightmap.mjs');
await buildLightmap(BASES);
console.log('studio', (sjs.length / 1024).toFixed(1), 'KiB · artefact minifié', (smin.length / 1024).toFixed(1), 'KiB');
// Textures de la plaque (Poly Haven, CC0) : chargées par la page Studio à la demande (src/studio/plates.ts).
fs.mkdirSync('dist/plaques', { recursive: true });
for (const f of fs.readdirSync('assets/plaques')) if (f.endsWith('.jpg')) fs.copyFileSync(`assets/plaques/${f}`, `dist/plaques/${f}`);
// Vignettes des décors du tiroir Scène (rendus réels, tools/decor-thumbnails.mjs).
fs.mkdirSync('dist/decors', { recursive: true });
fs.mkdirSync('dist/type-fonts', { recursive: true });
for (const family of ['bricolage-grotesque', 'fraunces', 'oswald']) {
  const pkg = `node_modules/@fontsource-variable/${family}`;
  fs.copyFileSync(`${pkg}/files/${family}-latin-wght-normal.woff2`, `dist/type-fonts/${family}.woff2`);
  fs.copyFileSync(`${pkg}/LICENSE`, `dist/type-fonts/${family}-LICENSE.txt`);
}
// Polices de l'interface du Studio (Fontsource, OFL) : servies avec la page, plus de requête Google Fonts.
fs.mkdirSync('dist/ui-fonts', { recursive: true });
for (const [pkg, files] of [['@fontsource-variable/archivo', ['archivo-latin-wdth-normal', 'archivo-latin-ext-wdth-normal']],
  ['@fontsource/ibm-plex-mono', ['ibm-plex-mono-latin-400-normal', 'ibm-plex-mono-latin-500-normal', 'ibm-plex-mono-latin-ext-400-normal']]]) {
  for (const f of files) fs.copyFileSync(`node_modules/${pkg}/files/${f}.woff2`, `dist/ui-fonts/${f}.woff2`);
  fs.copyFileSync(`node_modules/${pkg}/LICENSE`, `dist/ui-fonts/${pkg.split('/')[1]}-LICENSE.txt`);
}
for (const f of fs.readdirSync('assets/decors')) if (f.endsWith('.webp')) fs.copyFileSync(`assets/decors/${f}`, `dist/decors/${f}`);
// Cartes de satin et de soie issues des projets Adobe Stager conservés dans sources/.
fs.cpSync('assets/textiles/stager-v1', 'dist/textiles/stager-v1', { recursive: true });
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
fs.writeFileSync('dist/type.html', tpage(BASES.local));
fs.writeFileSync('dist/type-artifact.html', tpage(BASES.cdn));
console.log('type', (tjs.length / 1024).toFixed(1), 'KiB');
// Variante isolée, disponible lorsque les sources épinglées sont présentes dans le dépôt.
if (fs.existsSync('vendor/three-preview/sha256.json')) {
  const { buildPreview } = await import('./build-preview.mjs');
  await buildPreview(nav);
}
