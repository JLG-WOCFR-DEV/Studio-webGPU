// Page isolée du comparatif des lancers de rayons (dist/studio-pt.html) : même source que dist/studio.html, sans
// écraser celle-ci quand d'autres sessions la testent. Même importmap que tools/build.mjs (local).
import { build } from 'esbuild';
import fs from 'node:fs';
import { threeBases } from './three-version.mjs';

const base = '/node_modules';
const three = threeBases().local;
await build({
  entryPoints: ['src/studio/main.ts'], bundle: true, format: 'esm', target: 'es2022', outfile: 'dist/studio-pt.js',
  external: ['three', 'three/webgpu', 'three/tsl', 'three/addons/*', '@meimu/mutracer', '@meimu/mutracer/three', 'oidn-webgpu', 'three-gpu-pathtracer/*', 'three-mesh-bvh', 'three-mesh-bvh/*'],
  legalComments: 'none', logLevel: 'warning',
});
const imports = {
  three: `${three}/build/three.webgpu.js`, 'three/webgpu': `${three}/build/three.webgpu.js`, 'three/tsl': `${three}/build/three.tsl.js`,
  'three/addons/': `${three}/examples/jsm/`, 'three/examples/jsm/': `${three}/examples/jsm/`,
  '@meimu/mutracer': `${base}/@meimu/mutracer/lib/main.js`, '@meimu/mutracer/three': `${base}/@meimu/mutracer/lib/three.js`, 'oidn-webgpu': `${base}/oidn-webgpu/dist/oidn.js`,
  'three-gpu-pathtracer/webgpu': `${base}/three-gpu-pathtracer/src/webgpu/index.js`, 'three-gpu-pathtracer/src/': `${base}/three-gpu-pathtracer/src/`,
  'three-mesh-bvh': `${base}/three-mesh-bvh/src/index.js`, 'three-mesh-bvh/webgpu': `${base}/three-mesh-bvh/src/webgpu/index.js`,
};
const tpl = fs.readFileSync('src/studio/index.template.html', 'utf8');
fs.writeFileSync('dist/studio-pt.html', tpl.replace('<!--IMPORTMAP-->', `<script type="importmap">${JSON.stringify({ imports })}</script>`)
  .replace('<!--SCRIPT-->', '<script type="module" src="studio-pt.js"></script>'));
console.log('dist/studio-pt.html', (fs.statSync('dist/studio-pt.js').size / 1024).toFixed(0), 'KiB');
