// Page Studio isolée de l'étage sdfgi (src/gi/sdfGI.ts) → dist/studio-sdfgi.html (three local). Sert aux tests et aux captures :
// dist/studio.html reste celle de `node tools/build.mjs`, que d'autres sessions peuvent tester au même moment.
import { build } from 'esbuild';
import fs from 'node:fs';
import { threeBases } from './three-version.mjs';

const version = (name) => JSON.parse(fs.readFileSync(`node_modules/${name}/package.json`, 'utf8')).version;
const PT = { '@meimu/mutracer': 'lib/main.js', '@meimu/mutracer/three': 'lib/three.js', 'oidn-webgpu': 'dist/oidn.js', 'jolt-physics': 'dist/jolt-physics.wasm-compat.js', 'three-gpu-pathtracer/webgpu': 'src/webgpu/index.js',
  'three-gpu-pathtracer/src/': 'src/', 'three-mesh-bvh': 'src/index.js', 'three-mesh-bvh/webgpu': 'src/webgpu/index.js' };
const pkg = (name) => name.split('/').slice(0, name.startsWith('@') ? 2 : 1).join('/');
const pt = Object.fromEntries(Object.entries(PT).map(([name, file]) => [name, `/node_modules/${pkg(name)}/${file}`]));
const bases = threeBases();
const base = bases.local;
const imports = { three: `${base}/build/three.webgpu.js`, 'three/webgpu': `${base}/build/three.webgpu.js`, 'three/tsl': `${base}/build/three.tsl.js`,
  'three/addons/': `${base}/examples/jsm/`, ...pt, 'three/examples/jsm/': `${base}/examples/jsm/` };

await build({
  entryPoints: ['src/studio/main.ts'], bundle: true, format: 'esm', target: 'es2022', outfile: 'dist/studio-sdfgi.js',
  external: ['three', 'three/webgpu', 'three/tsl', 'three/addons/*', '@meimu/mutracer', '@meimu/mutracer/three', 'three-gpu-pathtracer/*', 'three-mesh-bvh', 'three-mesh-bvh/*', 'oidn-webgpu'],
  legalComments: 'none', logLevel: 'warning',
});
const js = fs.readFileSync('dist/studio-sdfgi.js', 'utf8');
const page = fs.readFileSync('src/studio/index.template.html', 'utf8')
  .replace('<!--IMPORTMAP-->', () => `<script type="importmap">${JSON.stringify({ imports })}</script>`)
  .replace('<!--SCRIPT-->', () => `<script type="module">\n${js}\n</script>`);
fs.writeFileSync('dist/studio-sdfgi.html', page);
if (!fs.existsSync('dist/fruits')) fs.cpSync('assets/fruits', 'dist/fruits', { recursive: true });
console.log(`studio-sdfgi ${(js.length / 1024).toFixed(1)} KiB, three ${bases.label}`);
