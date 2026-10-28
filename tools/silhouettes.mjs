// Silhouettes de bouteilles extraites d'un modèle glTF (Wine Bottles 01, Poly Haven, CC0) → src/studio/silhouettes.ts.
// Usage : node tools/silhouettes.mjs <fichier .gltf>   (le .bin à côté ; les textures ne servent pas)
// Pour chaque nœud : primitive 0 = verre, 1 = capsule de surbouchage, 2 = vin. Profil extérieur = rayon maximal
// (√(x² + z²)) par tranche de hauteur, lissé, en fractions de la hauteur totale H (capsule comprise).
import fs from 'node:fs';
import path from 'node:path';

const file = process.argv[2];
if (!file) { console.error('Usage : node tools/silhouettes.mjs <fichier .gltf>'); process.exit(1); }
const g = JSON.parse(fs.readFileSync(file, 'utf8'));
const bin = fs.readFileSync(path.join(path.dirname(file), g.buffers[0].uri));

function positions(acc) {
  const a = g.accessors[acc], v = g.bufferViews[a.bufferView];
  const off = (v.byteOffset ?? 0) + (a.byteOffset ?? 0), stride = v.byteStride ?? 12;
  const out = [];
  for (let k = 0; k < a.count; k++) out.push([0, 1, 2].map((c) => bin.readFloatLE(off + k * stride + c * 4)));
  return out;
}

function indices(acc) {
  const a = g.accessors[acc], v = g.bufferViews[a.bufferView];
  const off = (v.byteOffset ?? 0) + (a.byteOffset ?? 0), size = a.componentType === 5125 ? 4 : 2;
  const out = [];
  for (let k = 0; k < a.count; k++) out.push(size === 4 ? bin.readUInt32LE(off + k * 4) : bin.readUInt16LE(off + k * 2));
  return out;
}

/**
 * Profil extérieur d'une primitive : n coupes horizontales entre y0 et y1 ; à chaque coupe, rayon maximal des points
 * d'intersection des triangles avec le plan (√(x² + z²)). Les sommets seuls ne suffisent pas : une tranche peut ne
 * contenir que des sommets de la paroi intérieure (fond rentrant). Lissage : moyenne glissante sur ±smooth coupes.
 */
function outer(prim, n, smooth) {
  const P = positions(prim.attributes.POSITION), I = indices(prim.indices);
  const ys = P.map((p) => p[1]), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const r = new Array(n).fill(0), at = (k) => y0 + ((k + 0.5) / n) * (y1 - y0);
  for (let t = 0; t < I.length; t += 3) {
    const tri = [P[I[t]], P[I[t + 1]], P[I[t + 2]]];
    const lo = Math.min(tri[0][1], tri[1][1], tri[2][1]), hi = Math.max(tri[0][1], tri[1][1], tri[2][1]);
    const k0 = Math.max(0, Math.ceil(((lo - y0) / (y1 - y0)) * n - 0.5)), k1 = Math.min(n - 1, Math.floor(((hi - y0) / (y1 - y0)) * n - 0.5));
    for (let k = k0; k <= k1; k++) {
      const y = at(k);
      for (let e = 0; e < 3; e++) {
        const a = tri[e], b = tri[(e + 1) % 3];
        if ((a[1] - y) * (b[1] - y) > 0 || a[1] === b[1]) continue;
        const f = (y - a[1]) / (b[1] - a[1]);
        r[k] = Math.max(r[k], Math.hypot(a[0] + (b[0] - a[0]) * f, a[2] + (b[2] - a[2]) * f));
      }
    }
  }
  const s = r.map((_, k) => {
    let a = 0, c = 0;
    for (let d = -smooth; d <= smooth; d++) { const j = k + d; if (j >= 0 && j < n) { a += r[j]; c++; } }
    return a / c;
  });
  return { y0, y1, pts: s.map((rr, k) => [rr, at(k)]) };
}

const NAMES = { bordeaux: 'bordelaise', alsace: 'alsacienne', burgundy: 'bourguignonne', champagne: 'champenoise' };
const out = [];
for (const node of g.nodes) {
  const key = Object.keys(NAMES).find((k) => node.name.includes(k));
  if (!key || node.mesh === undefined) continue;
  const prims = g.meshes[node.mesh].primitives;
  const glass = outer(prims[0], 200, 1), seal = outer(prims[1], 48, 1);
  const wine = positions(prims[2].attributes.POSITION);
  const gy0 = glass.y0, H = Math.max(glass.y1, seal.y1) - gy0;
  const fill = Math.max(...wine.map((p) => p[1])) - gy0;
  const norm = (pts) => pts.map(([r, y]) => [+(r / H).toFixed(5), +((y - gy0) / H).toFixed(5)]);
  out.push({
    id: NAMES[key], heightM: +H.toFixed(4),
    glass: norm(glass.pts),
    seal: norm(seal.pts),
    fill: +(fill / H).toFixed(4),
  });
}

const ts = `// Généré par tools/silhouettes.mjs depuis « Wine Bottles 01 » (Poly Haven, CC0 : https://polyhaven.com/a/wine_bottles_01).
// Seules les silhouettes (rayon extérieur par hauteur) sont reprises : verre et capsule de surbouchage, en fractions de la
// hauteur totale H (capsule comprise), du bas vers le haut ; fill = haut du vin / H. Ne pas modifier à la main.
export interface Silhouette {
  id: string;
  /** Hauteur réelle du modèle (m), capsule comprise. */
  heightM: number;
  /** Profil extérieur du verre : [rayon, hauteur] en fractions de H. */
  glass: [number, number][];
  /** Profil extérieur de la capsule de surbouchage. */
  seal: [number, number][];
  /** Haut du liquide (fraction de H). */
  fill: number;
}

export const SILHOUETTES: readonly Silhouette[] = ${JSON.stringify(out)};
`;
fs.writeFileSync('src/studio/silhouettes.ts', ts.replace(/\n/g, '\r\n'));
for (const s of out) console.log(s.id, s.heightM, 'm, verre', s.glass.length, 'pts, capsule', s.seal.length, 'pts, remplissage', s.fill);
