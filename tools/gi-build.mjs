import { build } from 'esbuild'; import fs from 'node:fs';
await build({ entryPoints: ['src/gi-test/main.ts'], bundle: true, format: 'esm', target: 'es2022', outfile: 'dist/gi-test.js', external: ['three', 'three/webgpu', 'three/tsl', 'three/addons/*'], logLevel: 'warning' });
const map = `<script type="importmap">${JSON.stringify({ imports: { three: '/node_modules/three/build/three.webgpu.js', 'three/webgpu': '/node_modules/three/build/three.webgpu.js', 'three/tsl': '/node_modules/three/build/three.tsl.js', 'three/addons/': '/node_modules/three/examples/jsm/' } })}</script>`;
fs.writeFileSync('dist/gi-test.html', `<!doctype html><html><head><meta charset="utf-8">${map}</head><body><script type="module" src="/dist/gi-test.js"></script></body></html>`);
