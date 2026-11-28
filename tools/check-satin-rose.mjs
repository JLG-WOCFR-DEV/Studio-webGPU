// Satin rose « pub parfum » (sources/satin-rose-v1) : maillages figés valides, assise plane sous l'objet, aucun pli
// dans le volume de l'objet, fond visible de face et posé sur le sol.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { build } from 'esbuild';
import { Mesh, MeshBasicMaterial, Raycaster, Vector3, DoubleSide } from 'three/webgpu';

await build({ entryPoints: ['src/studio/satin.ts'], bundle: true, platform: 'node', format: 'esm',
  outfile: 'shots/satin-rose-check-bundle.mjs', external: ['three/webgpu', 'three/tsl'], logLevel: 'silent' });
const { SATIN_ROSE, satinGeometry, satinMaterial, provideSatinData } = await import('../shots/satin-rose-check-bundle.mjs');
// Drapés hors du bundle (lus à la demande par la page) : fournis ici depuis le module généré.
const rose = await import('../src/studio/satin-rose-mesh.generated.ts');
provideSatinData({ rose: { floor: rose.satinRoseFloor, wall: rose.satinRoseWall } });
// Mêmes poses que createDecorSet (decor.ts) avec le dessus du socle à 0 : sol tourné en z = 4,25, fond en (0, 3,5, -0,75).
const WALL_Z = -0.75, material = new MeshBasicMaterial({ side: DoubleSide });
const pieces = {};
for (const [name, lattice] of Object.entries(SATIN_ROSE)) {
  const geometry = satinGeometry(lattice), position = geometry.getAttribute('position');
  for (const attr of ['position', 'normal', 'uv', 'tangent']) {
    const a = geometry.getAttribute(attr);
    assert(a && a.count === position.count, `${name}/${attr}`);
    assert(Array.from(a.array).every(Number.isFinite), `${name}/${attr} : valeurs finies`);
  }
  assert.equal(position.count, (lattice.cols + 1) * (lattice.rows + 1), `${name} : grille`);
  assert(position.count < 65536, `${name} : indices 16 bits`);
  assert(Array.from(geometry.index.array).every(i => i < position.count), `${name} : indices`);
  const mesh = new Mesh(geometry, material);
  if (name === 'floor') { mesh.rotation.x = -Math.PI / 2; mesh.position.z = WALL_Z + 5; } else mesh.position.set(0, 3.5, WALL_Z);
  mesh.updateMatrixWorld(true);
  pieces[name] = mesh;
}
const down = (x, z) => new Raycaster(new Vector3(x, 3, z), new Vector3(0, -1, 0)).intersectObjects([pieces.floor, pieces.wall])[0];
// Assise : le premier tissu sous l'objet est le sol, horizontal, au niveau du dessus du socle.
const contacts = [];
for (const [x, z] of [[0, 0], [.12, 0], [-.12, 0], [0, .12], [0, -.12]]) {
  const hit = down(x, z);
  assert(hit && hit.object === pieces.floor, 'Sol sous l\'objet');
  assert(Math.abs(hit.point.y) < .003, `Assise plane (${hit.point.y.toFixed(4)})`);
  contacts.push(hit.point.toArray());
}
// Volume de l'objet (rayon 0,15 u, hauteur 0,6 u) : aucun sommet de tissu ne s'y trouve.
const p = new Vector3();
for (const mesh of Object.values(pieces)) {
  const position = mesh.geometry.getAttribute('position');
  for (let i = 0; i < position.count; i++) {
    p.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld);
    assert(!(Math.hypot(p.x, p.z) < .15 && p.y > .01 && p.y < .6), `Tissu dans l'objet (${p.toArray()})`);
  }
}
// Fond : visible de face derrière l'objet, et son pied repose sur le sol (pas de jour entre les deux pièces).
const back = new Raycaster(new Vector3(0, 1.2, 3), new Vector3(0, 0, -1)).intersectObject(pieces.wall)[0];
assert(back, 'Fond visible de face');
const foot = down(0, -1);
assert(foot && foot.object === pieces.wall, 'Pied du fond étalé derrière l\'objet');
const under = new Raycaster(foot.point.clone().add(new Vector3(0, -.001, 0)), new Vector3(0, -1, 0)).intersectObject(pieces.floor)[0];
assert(under && foot.point.y - under.point.y < .06, `Fond posé sur le sol (écart ${under && (foot.point.y - under.point.y).toFixed(3)})`);
const m = satinMaterial(SATIN_ROSE.floor.size, '#f0c4ba');
assert.equal(m.metalness, 0); assert.equal(m.clearcoat, 0); assert(m.normalNode && m.anisotropyNode && m.roughnessNode);
const report = {
  floor: { vertices: pieces.floor.geometry.getAttribute('position').count, bounds: pieces.floor.geometry.boundingBox },
  wall: { vertices: pieces.wall.geometry.getAttribute('position').count, bounds: pieces.wall.geometry.boundingBox },
  contacts, background: back.point.toArray(), wallFootGap: foot.point.y - under.point.y,
};
fs.writeFileSync('shots/satin-rose-validation.json', JSON.stringify(report, null, 2));
console.log(JSON.stringify({ ...report, floor: report.floor.vertices, wall: report.wall.vertices }));
for (const mesh of Object.values(pieces)) mesh.geometry.dispose();
material.dispose(); m.dispose();
