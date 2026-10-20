// BVH triangles en espace monde, construit sur CPU (SAH par bacs), parcouru sans pile sur GPU.
// Ordre DFS : l'enfant gauche d'un nœud interne est toujours i + 1 ; chaque nœud porte un lien « miss »
// (nœud suivant si la boîte est ratée ou la feuille traitée). Le parcours n'a donc besoin d'aucune pile,
// ce qui se code simplement en TSL.
import { Matrix3, Vector3, type BufferGeometry, type Mesh } from 'three/webgpu';

/** Nœud : 2 vec4 → [min.xyz, miss], [max.xyz, feuille] ; feuille = début × 8 + nombre (≤ 7), ou −1. */
export const NODE_VEC4 = 2;
/** Triangle : 4 vec4 → [v0.xyz, meshId], [e1.xyz, uv0.x], [e2.xyz, uv0.y], [uv1.xy, uv2.xy]. */
export const TRI_VEC4 = 4;
const LEAF_MAX = 4;
const BINS = 12;

export interface BVHData { nodes: Float32Array; tris: Float32Array; nodeCount: number; triCount: number; depth: number }

interface Build { min: Float32Array; max: Float32Array; cen: Float32Array; order: Uint32Array }

/** Extrait les triangles monde d'une liste de meshes ; meshId = indice dans la liste. */
export function gatherTriangles(meshes: readonly Mesh[]): { pos: Float32Array; uv: Float32Array; mesh: Uint32Array } {
  let total = 0;
  for (const m of meshes) total += triCount(m.geometry);
  const pos = new Float32Array(total * 9), uv = new Float32Array(total * 6), meshId = new Uint32Array(total);
  const v = new Vector3();
  let t = 0;
  meshes.forEach((m, id) => {
    m.updateWorldMatrix(true, false);
    const g = m.geometry, p = g.attributes.position!, u = g.attributes.uv, idx = g.index;
    const n = triCount(g);
    for (let k = 0; k < n; k++, t++) {
      for (let c = 0; c < 3; c++) {
        const i = idx ? idx.getX(k * 3 + c) : k * 3 + c;
        v.fromBufferAttribute(p, i).applyMatrix4(m.matrixWorld);
        pos[t * 9 + c * 3] = v.x; pos[t * 9 + c * 3 + 1] = v.y; pos[t * 9 + c * 3 + 2] = v.z;
        uv[t * 6 + c * 2] = u ? u.getX(i) : 0; uv[t * 6 + c * 2 + 1] = u ? u.getY(i) : 0;
      }
      meshId[t] = id;
    }
  });
  return { pos, uv, mesh: meshId };
}

function triCount(g: BufferGeometry): number {
  const n = g.index ? g.index.count : g.attributes.position!.count;
  const range = g.drawRange;
  return Math.floor(Math.min(n, range.count === Infinity ? n : range.count) / 3);
}

export function buildBVH(src: { pos: Float32Array; uv: Float32Array; mesh: Uint32Array }): BVHData {
  const n = src.mesh.length;
  const b: Build = { min: new Float32Array(n * 3), max: new Float32Array(n * 3), cen: new Float32Array(n * 3), order: new Uint32Array(n) };
  for (let t = 0; t < n; t++) {
    for (let a = 0; a < 3; a++) {
      const x0 = src.pos[t * 9 + a]!, x1 = src.pos[t * 9 + 3 + a]!, x2 = src.pos[t * 9 + 6 + a]!;
      b.min[t * 3 + a] = Math.min(x0, x1, x2); b.max[t * 3 + a] = Math.max(x0, x1, x2);
      b.cen[t * 3 + a] = (x0 + x1 + x2) / 3;
    }
    b.order[t] = t;
  }
  const nodes: number[] = [];
  const parentMissFix: Array<{ node: number; right: number }> = [];
  let depthMax = 0;

  const box = (s: number, e: number) => {
    const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (let i = s; i < e; i++) { const t = b.order[i]!; for (let a = 0; a < 3; a++) { mn[a] = Math.min(mn[a]!, b.min[t * 3 + a]!); mx[a] = Math.max(mx[a]!, b.max[t * 3 + a]!); } }
    return { mn, mx };
  };
  const area = (mn: number[], mx: number[]) => { const d = [mx[0]! - mn[0]!, mx[1]! - mn[1]!, mx[2]! - mn[2]!]; return d[0]! * d[1]! + d[1]! * d[2]! + d[2]! * d[0]!; };

  const rec = (s: number, e: number, depth: number): number => {
    depthMax = Math.max(depthMax, depth);
    const id = nodes.length / 8;
    const { mn, mx } = box(s, e);
    nodes.push(mn[0]!, mn[1]!, mn[2]!, -1, mx[0]!, mx[1]!, mx[2]!, -1);
    const count = e - s;
    const leaf = () => { nodes[id * 8 + 7] = s * 8 + count; return id; };
    if (count <= LEAF_MAX || depth > 48) return count <= 7 ? leaf() : splitMedian();
    // SAH par bacs sur l'axe le plus long des centroïdes
    let cmin = [Infinity, Infinity, Infinity], cmax = [-Infinity, -Infinity, -Infinity];
    for (let i = s; i < e; i++) { const t = b.order[i]!; for (let a = 0; a < 3; a++) { cmin[a] = Math.min(cmin[a]!, b.cen[t * 3 + a]!); cmax[a] = Math.max(cmax[a]!, b.cen[t * 3 + a]!); } }
    let best = Infinity, bestAxis = -1, bestSplit = 0;
    for (let a = 0; a < 3; a++) {
      const lo = cmin[a]!, ext = cmax[a]! - lo;
      if (ext < 1e-9) continue;
      const cnt = new Array(BINS).fill(0), bmn = Array.from({ length: BINS }, () => [Infinity, Infinity, Infinity]), bmx = Array.from({ length: BINS }, () => [-Infinity, -Infinity, -Infinity]);
      for (let i = s; i < e; i++) {
        const t = b.order[i]!;
        const k = Math.min(BINS - 1, Math.floor(((b.cen[t * 3 + a]! - lo) / ext) * BINS));
        cnt[k]++;
        for (let c = 0; c < 3; c++) { bmn[k]![c] = Math.min(bmn[k]![c]!, b.min[t * 3 + c]!); bmx[k]![c] = Math.max(bmx[k]![c]!, b.max[t * 3 + c]!); }
      }
      for (let sp = 1; sp < BINS; sp++) {
        let nl = 0, nr = 0; const lmn = [Infinity, Infinity, Infinity], lmx = [-Infinity, -Infinity, -Infinity], rmn = [Infinity, Infinity, Infinity], rmx = [-Infinity, -Infinity, -Infinity];
        for (let k = 0; k < BINS; k++) {
          if (!cnt[k]) continue;
          const [tmn, tmx] = k < sp ? [lmn, lmx] : [rmn, rmx];
          for (let c = 0; c < 3; c++) { tmn[c] = Math.min(tmn[c]!, bmn[k]![c]!); tmx[c] = Math.max(tmx[c]!, bmx[k]![c]!); }
          if (k < sp) nl += cnt[k]; else nr += cnt[k];
        }
        if (!nl || !nr) continue;
        const cost = nl * area(lmn, lmx) + nr * area(rmn, rmx);
        if (cost < best) { best = cost; bestAxis = a; bestSplit = lo + (ext * sp) / BINS; }
      }
    }
    if (bestAxis < 0) return count <= 7 ? leaf() : splitMedian();
    // partition en place
    let i = s, j = e - 1;
    while (i <= j) {
      if (b.cen[b.order[i]! * 3 + bestAxis]! < bestSplit) i++;
      else { const tmp = b.order[i]!; b.order[i] = b.order[j]!; b.order[j] = tmp; j--; }
    }
    if (i === s || i === e) return count <= 7 ? leaf() : splitMedian();
    return children(i);

    function splitMedian(): number { return children((s + e) >> 1); }
    function children(mid: number): number {
      rec(s, mid, depth + 1);
      const right = rec(mid, e, depth + 1);
      parentMissFix.push({ node: id, right });
      return id;
    }
  };
  if (n > 0) rec(0, n, 0);
  else nodes.push(1, 1, 1, -1, -1, -1, -1, -1); // boîte vide : jamais touchée

  // Liens miss : racine → −1 ; gauche → droite ; droite → miss du parent. Les nœuds sont créés en préordre,
  // donc on propage du parent vers les enfants dans l'ordre croissant des indices.
  const nodeCount = nodes.length / 8;
  const rightOf = new Int32Array(nodeCount).fill(-1);
  for (const f of parentMissFix) rightOf[f.node] = f.right;
  nodes[3] = -1;
  for (let id = 0; id < nodeCount; id++) {
    const r = rightOf[id]!;
    if (r < 0) continue;
    nodes[(id + 1) * 8 + 3] = r;                 // gauche → droite
    nodes[r * 8 + 3] = nodes[id * 8 + 3]!;       // droite → miss du parent
  }

  const tris = new Float32Array(Math.max(1, n) * TRI_VEC4 * 4);
  for (let k = 0; k < n; k++) {
    const t = b.order[k]!, P = src.pos, U = src.uv, o = k * 16;
    const v0 = [P[t * 9]!, P[t * 9 + 1]!, P[t * 9 + 2]!];
    tris.set([v0[0]!, v0[1]!, v0[2]!, src.mesh[t]!,
      P[t * 9 + 3]! - v0[0]!, P[t * 9 + 4]! - v0[1]!, P[t * 9 + 5]! - v0[2]!, U[t * 6]!,
      P[t * 9 + 6]! - v0[0]!, P[t * 9 + 7]! - v0[1]!, P[t * 9 + 8]! - v0[2]!, U[t * 6 + 1]!,
      U[t * 6 + 2]!, U[t * 6 + 3]!, U[t * 6 + 4]!, U[t * 6 + 5]!], o);
  }
  return { nodes: new Float32Array(nodes), tris, nodeCount, triCount: n, depth: depthMax };
}

/** Parcours de référence CPU (mêmes règles que le shader) : sert aux tests. */
export function traceCPU(bvh: BVHData, o: Vector3, d: Vector3, tMax = 1e30): { t: number; tri: number; steps: number } {
  const N = bvh.nodes, T = bvh.tris, inv = [1 / d.x, 1 / d.y, 1 / d.z], O = [o.x, o.y, o.z], D = [d.x, d.y, d.z];
  let idx = 0, best = tMax, hit = -1, steps = 0;
  while (idx >= 0 && steps < 100000) {
    steps++;
    const a = idx * 8;
    let tn = 0, tf = best;
    for (let c = 0; c < 3; c++) {
      const t0 = (N[a + c]! - O[c]!) * inv[c]!, t1 = (N[a + 4 + c]! - O[c]!) * inv[c]!;
      tn = Math.max(tn, Math.min(t0, t1)); tf = Math.min(tf, Math.max(t0, t1));
    }
    if (tn <= tf) {
      const leaf = N[a + 7]!;
      if (leaf >= 0) {
        const st = Math.floor(leaf / 8), cnt = leaf - st * 8;
        for (let k = st; k < st + cnt; k++) {
          const q = k * 16, e1 = [T[q + 4]!, T[q + 5]!, T[q + 6]!], e2 = [T[q + 8]!, T[q + 9]!, T[q + 10]!];
          const p = [D[1]! * e2[2]! - D[2]! * e2[1]!, D[2]! * e2[0]! - D[0]! * e2[2]!, D[0]! * e2[1]! - D[1]! * e2[0]!];
          const det = e1[0]! * p[0]! + e1[1]! * p[1]! + e1[2]! * p[2]!;
          if (Math.abs(det) < 1e-12) continue;
          const id = 1 / det, s = [O[0]! - T[q]!, O[1]! - T[q + 1]!, O[2]! - T[q + 2]!];
          const u = (s[0]! * p[0]! + s[1]! * p[1]! + s[2]! * p[2]!) * id;
          if (u < 0 || u > 1) continue;
          const qv = [s[1]! * e1[2]! - s[2]! * e1[1]!, s[2]! * e1[0]! - s[0]! * e1[2]!, s[0]! * e1[1]! - s[1]! * e1[0]!];
          const v = (D[0]! * qv[0]! + D[1]! * qv[1]! + D[2]! * qv[2]!) * id;
          if (v < 0 || u + v > 1) continue;
          const t = (e2[0]! * qv[0]! + e2[1]! * qv[1]! + e2[2]! * qv[2]!) * id;
          if (t > 1e-4 && t < best) { best = t; hit = k; }
        }
        idx = N[a + 3]!;
      } else idx++;
    } else idx = N[a + 3]!;
  }
  return { t: best, tri: hit, steps };
}

/** Rotation aléatoire uniforme (quaternion de Shoemake) pour faire tourner le motif de rayons à chaque frame. */
export function randomRotation(out: Matrix3, rnd: () => number = Math.random): Matrix3 {
  const u1 = rnd(), u2 = rnd() * Math.PI * 2, u3 = rnd() * Math.PI * 2;
  const a = Math.sqrt(1 - u1), c = Math.sqrt(u1);
  const x = a * Math.sin(u2), y = a * Math.cos(u2), z = c * Math.sin(u3), w = c * Math.cos(u3);
  return out.set(
    1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
    2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
    2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y));
}
