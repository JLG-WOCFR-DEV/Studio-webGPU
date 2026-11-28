import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { build } from 'esbuild';
import { tracedFoilImports } from './build-traced-foil.mjs';

// Cette variante possède son propre moteur. Aucun alias expérimental dans les pages r187.
export async function buildPreview(nav = (here, advanced) => `<nav aria-label="Pages"><a href="${advanced ? 'lab-advanced' : 'local'}.html">Lab</a> <a href="${advanced ? 'studio-advanced' : 'studio'}.html">Studio</a></nav>`) {
  const overrides = 'vendor/three-preview';
  const hashes = JSON.parse(await fs.readFile(`${overrides}/sha256.json`, 'utf8'));
  for (const [file, hash] of Object.entries(hashes)) {
    const actual = createHash('sha256').update(await fs.readFile(`${overrides}/${file}`)).digest('hex');
    if (actual !== hash) throw new Error(`Source expérimentale modifiée sans mettre à jour la recette : ${file}`);
  }
  const source = '.cache/three-preview';
  await fs.mkdir(source, { recursive: true });
  await fs.cp('node_modules/three/src', `${source}/src`, { recursive: true });
  await fs.cp(`${overrides}/src`, `${source}/src`, { recursive: true });
  const output = 'dist/three-preview';
  await fs.mkdir(output, { recursive: true });
  await fs.cp('node_modules/three/examples/jsm', `${output}/examples/jsm`, { recursive: true });
  await fs.cp(`${overrides}/examples/jsm`, `${output}/examples/jsm`, { recursive: true });
  await fs.copyFile(`${overrides}/LICENSE`, `${output}/LICENSE`);
  await fs.copyFile('vendor/preview-lock.json', `${output}/preview-lock.json`);
  await build({ entryPoints: { 'three.webgpu': `${source}/src/Three.WebGPU.js`, 'three.tsl': `${source}/src/Three.TSL.js` },
    bundle: true, splitting: true, format: 'esm', target: 'es2022', outdir: `${output}/build`, logLevel: 'warning' });
  await build({ entryPoints: ['src/preview/main.js'], bundle: true, format: 'esm', target: 'es2022',
    outfile: 'dist/preview.js', external: ['three', 'three/webgpu', 'three/tsl', 'three/addons/*'], logLevel: 'warning' });
  const map = { imports: { three: './three-preview/build/three.webgpu.js', 'three/webgpu': './three-preview/build/three.webgpu.js',
    'three/tsl': './three-preview/build/three.tsl.js', 'three/addons/': './three-preview/examples/jsm/' } };
  const template = await fs.readFile('src/preview/index.template.html', 'utf8');
  await fs.copyFile('src/preview/comparison.template.html', 'dist/reflections-comparison.html');
  await fs.writeFile('dist/preview.html', template.replace('<!--IMPORTMAP-->', `<script type="importmap">${JSON.stringify(map)}</script>`));
  await build({ entryPoints: ['src/preview/studio.js'], bundle: true, format: 'esm', target: 'es2022',
    outfile: 'dist/studio-preview.js', external: ['three', 'three/webgpu', 'three/tsl', 'three/addons/*', '@meimu/mutracer', '@meimu/mutracer/three',
      'three-gpu-pathtracer/*', 'three-mesh-bvh', 'three-mesh-bvh/*', 'oidn-webgpu'], logLevel: 'warning' });
  const studioMap = { imports: { ...map.imports, ...tracedFoilImports,
    'oidn-webgpu': '/node_modules/oidn-webgpu/dist/oidn.js',
    'three-mesh-bvh': '/node_modules/three-mesh-bvh/src/index.js',
    'three-mesh-bvh/webgpu': '/node_modules/three-mesh-bvh/src/webgpu/index.js',
    'three/examples/jsm/': './three-preview/examples/jsm/' } };
  const studio = await fs.readFile('src/studio/index.template.html', 'utf8');
  const studioPage = studio
    .replace(/<title>.*?<\/title>/, '<title>Studio — Reflets avancés</title>')
    .replace('<!--IMPORTMAP-->', `<script type="importmap">${JSON.stringify(studioMap)}</script>`)
    .replace('<!--SCRIPT-->', '<script type="module" src="studio-preview.js"></script>')
    .replace('</body>', `${nav('studio', true)}</body>`);
  await fs.writeFile('dist/studio-advanced.html', studioPage);
  await fs.writeFile('dist/studio-preview.html', studioPage); // anciens liens partagés
  await build({ entryPoints: ['src/preview/lab.js'], bundle: true, format: 'esm', target: 'es2022',
    outfile: 'dist/lab-advanced.js', external: ['three', 'three/webgpu', 'three/tsl', 'three/addons/*'], logLevel: 'warning' });
  const lab = await fs.readFile('src/lab/index.template.html', 'utf8');
  await fs.writeFile('dist/lab-advanced.html', `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Lab — Reflets avancés</title></head><body>${lab
    .replace('<!--IMPORTMAP-->', `<script type="importmap">${JSON.stringify(map)}</script>`)
    .replace('<!--SCRIPT-->', '<script type="module" src="lab-advanced.js"></script>')}${nav('lab', true)}</body></html>`);
  console.log('preview : moteur isolé, 3 PR épinglées');
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve('tools/build-preview.mjs')) await buildPreview();
