import fs from 'node:fs';
import path from 'node:path';

// Keep relative worker and asset URLs intact. The installed packages stay untouched.
export async function buildTracedFoil() {
  const wgsl = fs.readFileSync('src/glass/tracedFoil.wgsl', 'utf8');
  const { patchMutracerFoil } = await import('./patch-mutracer-foil.mjs');
  const { patchThreeGpuFoil } = await import('./patch-three-gpu-foil.mjs');
  const vendors = [
    ['@meimu/mutracer', 'mutracer', '0.4.0', ['lib', 'oidn', 'LICENSE', 'LICENSES', 'THIRD_PARTY_NOTICES.md'], patchMutracerFoil],
    ['three-gpu-pathtracer', 'three-gpu-pathtracer', '0.0.28', ['src', 'LICENSE'], patchThreeGpuFoil],
  ];
  for (const [name, nameOnDisk, testedVersion, entries, patch] of vendors) {
    const src = path.join('node_modules', name);
    const { version } = JSON.parse(fs.readFileSync(path.join(src, 'package.json'), 'utf8'));
    if (version !== testedVersion) throw new Error(`Adaptateur de diffraction ${name} validé en ${testedVersion}, version installée ${version}.`);
    const dst = path.resolve('dist/tracers', nameOnDisk);
    fs.mkdirSync(dst, { recursive: true });
    for (const entry of entries) {
      fs.cpSync(path.join(src, entry), path.join(dst, entry), {
        recursive: true,
        filter: file => !/\.map$|\.d\.ts$/.test(file),
      });
    }
    await patch(dst, wgsl);
  }
  fs.copyFileSync('vendor/LICENSE-Holospot.txt', 'dist/tracers/LICENSE-Holospot.txt');
}

export const tracedFoilImports = {
  '@meimu/mutracer': './tracers/mutracer/lib/main.js',
  '@meimu/mutracer/three': './tracers/mutracer/lib/three.js',
  '@meimu/mutracer/materialx': './tracers/mutracer/lib/materialx.js',
  'three-gpu-pathtracer/webgpu': './tracers/three-gpu-pathtracer/src/webgpu/index.js',
  'three-gpu-pathtracer/src/': './tracers/three-gpu-pathtracer/src/',
};
