import assert from 'node:assert/strict';
import fs from 'node:fs';
import { build } from 'esbuild';
import { Mesh, MeshBasicMaterial, Raycaster, Vector3 } from 'three/webgpu';

await build({ entryPoints: ['src/studio/satin.ts'], bundle: true, platform: 'node', format: 'esm',
  outfile: 'shots/satin-check-bundle.mjs', external: ['three/webgpu', 'three/tsl'], logLevel: 'silent' });
const { satinGeometry, satinMaterial, provideSatinData } = await import('../shots/satin-check-bundle.mjs');
// Drapé hors du bundle (lu à la demande par la page) : fourni ici depuis le module généré.
const mesh = await import('../src/studio/satin-mesh.generated.ts');
provideSatinData({ reference: { cols: mesh.satinCols, rows: mesh.satinRows, vertices: mesh.satinVertices } });
const geometry = satinGeometry();
for (const name of ['position', 'normal', 'uv', 'tangent']) {
  const a = geometry.getAttribute(name);
  assert(a && a.count === geometry.getAttribute('position').count, name);
  assert(Array.from(a.array).every(Number.isFinite), `${name}: valeurs finies`);
}
const position = geometry.getAttribute('position'), normal = geometry.getAttribute('normal');
assert.equal(position.count, 51145);
for (let i = 0; i < normal.count; i++) assert(Math.abs(Math.hypot(normal.getX(i),normal.getY(i),normal.getZ(i))-1)<1e-4);
const indices = geometry.index.array;
assert.equal(indices.length, 101376 * 3);
assert(Array.from(indices).every(i => i < position.count));
const mesh = new Mesh(geometry, new MeshBasicMaterial());
mesh.rotation.x = -Math.PI/2; mesh.position.z = 4.25; mesh.updateMatrixWorld(true);
const contacts=[];
for (const [x,z] of [[0,0],[.12,0],[-.12,0],[0,.12],[0,-.12]]) {
  const ray = new Raycaster(new Vector3(x,2,z),new Vector3(0,-1,0));
  const hit=ray.intersectObject(mesh)[0];
  assert(hit, 'Surface sous la bouteille, face supérieure');
  assert(Math.abs(hit.point.y)<.003,'Support horizontal sous la bouteille');
  contacts.push(hit.point.toArray());
}
// Le fond et le sol doivent être reliés et le fond orienté vers la caméra.
const backgroundHit = new Raycaster(new Vector3(0,1.5,3),new Vector3(0,0,-1)).intersectObject(mesh)[0];
assert(backgroundHit,'Fond visible de face');
const m=satinMaterial(); assert.equal(m.metalness,0); assert.equal(m.clearcoat,0); assert(m.normalNode && m.anisotropyNode && m.roughnessNode);
const report={vertices:position.count,triangles:indices.length/3,bounds:geometry.boundingBox,contacts,background:backgroundHit.point.toArray(),material:'dielectric, tangent-space weave, filtered microstructure'};
fs.writeFileSync('shots/satin-validation.json',JSON.stringify(report,null,2));
console.log(JSON.stringify(report));
geometry.dispose(); mesh.material.dispose(); m.dispose();
