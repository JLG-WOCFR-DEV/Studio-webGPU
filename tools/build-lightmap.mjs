import fs from 'node:fs/promises';
import { build } from 'esbuild';

export async function buildLightmap(version) {
  await build({ entryPoints: ['src/lightmap/main.js'], bundle: true, format: 'esm', target: 'es2022',
    outfile: 'dist/lightmap.js', external: ['three', 'three/webgpu', 'three/tsl', 'three/addons/*'], logLevel: 'warning' });
  const template = await fs.readFile('src/lightmap/index.template.html', 'utf8');
  const script = await fs.readFile('dist/lightmap.js', 'utf8');
  for (const [file, base] of [['lightmap.html', '/node_modules/three'], ['lightmap-artifact.html', `https://cdn.jsdelivr.net/npm/three@${version}`]]) {
    const imports = { three: `${base}/build/three.webgpu.js`, 'three/webgpu': `${base}/build/three.webgpu.js`,
      'three/tsl': `${base}/build/three.tsl.js`, 'three/addons/': `${base}/examples/jsm/` };
    await fs.writeFile(`dist/${file}`, template.replace('<!--IMPORTMAP-->', `<script type="importmap">${JSON.stringify({ imports })}</script>`)
      .replace('<!--SCRIPT-->', `<script type="module">${script}</script>`)
      .replace('href="studio.html"', `href="${file.includes('artifact') ? 'studio-artifact.html' : 'studio.html'}"`));
  }
  console.log('lightmap : banc VXGI + LightMapper, Three.js', version);
}
