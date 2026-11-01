import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { build } from 'esbuild';

// Cette variante possède son propre moteur. Aucun alias expérimental dans les pages r187.
export async function buildPreview() {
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
  await fs.writeFile('dist/preview.html', template.replace('<!--IMPORTMAP-->', `<script type="importmap">${JSON.stringify(map)}</script>`));
  console.log('preview : moteur isolé, 3 PR épinglées');
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve('tools/build-preview.mjs')) await buildPreview();
