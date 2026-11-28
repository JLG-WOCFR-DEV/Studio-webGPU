// Prépare les maillages du Studio pour Painter, sans changer les matériaux actifs.
import fs from 'node:fs';
import { build } from 'esbuild';
import { OBJExporter } from 'three/addons/exporters/OBJExporter.js';
import { Mesh, MeshStandardMaterial, PlaneGeometry } from 'three/webgpu';
import { vec3 } from 'three/tsl';

const root = 'sources/painter-textiles-v1';
fs.mkdirSync(root, { recursive: true });
await build({ entryPoints: ['src/studio/decor.ts'], bundle: true, platform: 'node', format: 'esm',
  outfile: `${root}/decor-export.mjs`, external: ['three/webgpu', 'three/tsl', 'three/addons/*'], logLevel: 'silent' });
const { createDecorSet } = await import('../sources/painter-textiles-v1/decor-export.mjs');
const exporter = new OBJExporter();
const manifest = { status: 'meshes-ready-awaiting-painter', worldUnitMeters: 0.25, swatchMeters: 0.064, files: [] };
for (const [name, id] of [['satin', 'soie'], ['silk', 'soiefluide']]) {
  const decor = createDecorSet(id, 0.3, () => vec3(0));
  // Exporter uniquement le tissu visible, avec ses UV d'origine et ses triangles.
  for (const mesh of [decor.wall, decor.floor]) {
    if (!mesh.visible) continue;
    const part = mesh === decor.wall ? 'wall' : 'floor';
    mesh.name = `${name}_${part}`;
    mesh.material.name = `${name}_${part}`;
  }
  if (!decor.wall.visible) decor.group.remove(decor.wall);
  decor.group.scale.setScalar(0.25);
  decor.group.updateMatrixWorld(true);
  const filename = `${name}-studio.obj`;
  fs.writeFileSync(`${root}/${filename}`, exporter.parse(decor.group));
  manifest.files.push(filename);
  decor.dispose();

  const swatch = new Mesh(new PlaneGeometry(0.064, 0.064), new MeshStandardMaterial());
  swatch.name = `${name}_swatch_64mm`; swatch.material.name = `${name}`;
  swatch.updateMatrixWorld(true);
  fs.writeFileSync(`${root}/${name}-swatch-64mm.obj`, exporter.parse(swatch));
  manifest.files.push(`${name}-swatch-64mm.obj`);
  swatch.geometry.dispose(); swatch.material.dispose();
}
fs.writeFileSync(`${root}/manifest.json`, JSON.stringify(manifest, null, 2));
console.log(manifest);
