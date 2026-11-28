// Validation CPU des maillages / teintes / textures ; la compilation GPU est vérifiée dans le Studio.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { build } from 'esbuild';
import { vec3 } from 'three/tsl';

const dir = 'shots/materials-v2';
fs.mkdirSync(dir, { recursive: true });
await build({ entryPoints: ['src/studio/decor.ts', 'src/studio/plates.ts'], bundle: true,
  platform: 'node', format: 'esm', outdir: `${dir}/check`, outExtension: { '.js': '.mjs' },
  external: ['three/webgpu', 'three/tsl', 'three/addons/*'], logLevel: 'silent' });
const { DECORS, createDecorSet } = await import('../shots/materials-v2/check/decor.mjs');
const { PLATES, plateLook } = await import('../shots/materials-v2/check/plates.mjs');
const report = { decors: [], plates: [] };
for (const { id } of DECORS.filter(d => d.id !== 'studio')) {
  const decor = createDecorSet(id, 0.3, () => vec3(0));
  const colors = new Map();
  let vertices = 0;
  decor.group.traverse(mesh => {
    if (!mesh.isMesh) return;
    const g = mesh.geometry, p = g.getAttribute('position');
    vertices += p.count;
    for (const [name, a] of Object.entries(g.attributes)) {
      assert.equal(a.count, p.count, `${id}/${name}: taille`);
      assert(Array.from(a.array).every(Number.isFinite), `${id}/${name}: valeurs finies`);
    }
    if (g.index) assert(Array.from(g.index.array).every(i => i < p.count), `${id}: indices`);
    const m = mesh.material;
    if (m.color) colors.set(m, m.color.getHex());
    for (const key of ['roughness', 'metalness']) {
      if (key in m) assert(Number.isFinite(m[key]) && m[key] >= 0 && m[key] <= 1, `${id}/${key}`);
    }
  });
  decor.setColor('#324f65'); decor.setColor(null);
  for (const [m, hex] of colors) assert.equal(m.color.getHex(), hex, `${id}: restauration de teinte`);
  if (id === 'eau') { assert.equal(decor.floor.material.metalness, 0); assert.equal(decor.floor.material.ior, 1.333); }
  if (['soie', 'satinrose', 'soiefluide', 'velours'].includes(id)) {
    assert.equal(decor.floor.material.metalness, 0); assert.equal(decor.floor.material.clearcoat, 0);
  }
  report.decors.push({ id, vertices, finite: true, tintRestored: true });
  decor.dispose();
}
for (const [id, def] of Object.entries(PLATES)) {
  if (def.maps) {
    for (const suffix of ['diff', 'rough', 'nor_gl']) assert(fs.existsSync(`dist/plaques/${def.maps}_${suffix}_1k.jpg`));
  } else {
    const look = await plateLook(id);
    for (const map of Object.values(look.maps)) {
      assert.equal(map.image.width, 256); assert.equal(map.image.height, 256);
      assert.equal(map.image.data.length, 256 * 256 * 4); assert(map.generateMipmaps);
    }
  }
  report.plates.push({ id, textures: def.maps ? 'local scans present' : 'procedural mipmapped' });
}
fs.writeFileSync(`${dir}/geometry-results.json`, JSON.stringify(report, null, 2));
console.log(`${report.decors.length} décors : géométries et teintes valides ; ${report.plates.length} plaques : textures présentes.`);
