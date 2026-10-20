// Vérifie le BVH : parcours sans pile ≡ force brute sur 2000 rayons aléatoires.
import { build } from 'esbuild';
await build({ entryPoints: ['src/gi/bvh.ts'], bundle: true, format: 'esm', outfile: 'dist/bvh-test.mjs', external: ['three/webgpu'], logLevel: 'warning' });
const THREE = await import('three/webgpu');
const { gatherTriangles, buildBVH, traceCPU } = await import('../dist/bvh-test.mjs');
const meshes = [new THREE.Mesh(new THREE.TorusKnotGeometry(0.55, 0.2, 320, 48)), new THREE.Mesh(new THREE.CylinderGeometry(1.15, 1.2, 0.18, 96)), new THREE.Mesh(new THREE.PlaneGeometry(20, 20))];
meshes[2].rotation.x = -Math.PI / 2; meshes[0].position.y = 1.1;
const src = gatherTriangles(meshes);
const t0 = performance.now(); const bvh = buildBVH(src); const ms = performance.now() - t0;
const flat = { nodes: new Float32Array([0,0,0,-1, 0,0,0, 0 * 8 + 0]), tris: bvh.tris };
let bad = 0, steps = 0; const o = new THREE.Vector3(), d = new THREE.Vector3();
let rnd = 1; const R = () => (rnd = (rnd * 16807) % 2147483647) / 2147483647;
for (let k = 0; k < 2000; k++) {
  o.set(R() * 6 - 3, R() * 3, R() * 6 - 3); d.set(R() - 0.5, R() - 0.5, R() - 0.5).normalize();
  const a = traceCPU(bvh, o, d);
  // force brute : une feuille unique contenant tout, via un BVH à 1 nœud
  let best = 1e30; for (let i = 0; i < bvh.triCount; i++) { const one = { nodes: new Float32Array([-1e9,-1e9,-1e9,-1, 1e9,1e9,1e9, i * 8 + 1]), tris: bvh.tris }; const r = traceCPU(one, o, d); if (r.t < best) best = r.t; }
  if (Math.abs(Math.min(a.t, 1e30) - best) > 1e-4) bad++;
  steps += a.steps;
}
console.log(JSON.stringify({ tris: bvh.triCount, nodes: bvh.nodeCount, depth: bvh.depth, buildMs: +ms.toFixed(1), mismatches: bad, avgSteps: +(steps / 2000).toFixed(1) }));
