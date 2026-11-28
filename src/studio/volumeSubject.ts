import { Box3, Triangle, Vector3, type Mesh, type Texture, type Object3D } from 'three/webgpu';
import { readStaticGLB } from './readStaticGLB.js';
import { readArtwork } from './foilStamp.js';

export interface VolumeSubject { name: string; voxels: Uint8Array }

const N = 64;
const span = .72;
const center = (i: number) => (i + .5) / N - .5;
const encode = (d: number) => Math.max(0, Math.min(255, Math.round(128 + 255 * d)));
const pause = () => new Promise<void>(resolve => setTimeout(resolve, 0));

// Separable squared Euclidean distance transform. Each scanline is the lower
// envelope of parabolas centred on the input samples (Felzenszwalb & Huttenlocher).
function distanceField(mask: Uint8Array, side: number, dimensions: number, seed: number) {
  const dist = Float32Array.from(mask, value => value === seed ? 0 : 1e8);
  const row = new Float32Array(side), sites = new Int32Array(side), breaks = new Float64Array(side + 1);
  for (let axis = 0; axis < dimensions; axis++) {
    const stride = side ** axis;
    for (let block = 0; block < dist.length; block += stride * side) for (let offset = 0; offset < stride; offset++) {
      const start = block + offset;
      for (let j = 0; j < side; j++) row[j] = dist[start + stride * j]!;
      let k = 0;
      sites[0] = 0; breaks[0] = -Infinity; breaks[1] = Infinity;
      for (let j = 1; j < side; j++) {
        let crossing: number;
        for (;;) {
          const i = sites[k]!;
          crossing = (row[j]! - row[i]! + (j - i) * (j + i)) / (2 * (j - i));
          if (crossing > breaks[k]!) break;
          k--;
        }
        ++k; sites[k] = j; breaks[k] = crossing; breaks[k + 1] = Infinity;
      }
      k = 0;
      for (let j = 0; j < side; j++) {
        while (breaks[k + 1]! < j) k++;
        const i = sites[k]!;
        dist[start + stride * j] = (j - i) ** 2 + row[i]!;
      }
    }
  }
  return dist;
}

function canvas(width: number, height = width) {
  const el = document.createElement('canvas');
  el.width = width; el.height = height;
  return el.getContext('2d', { willReadFrequently: true })!;
}

async function svgVolume(file: File) {
  const svg = new DOMParser().parseFromString(await file.text(), 'image/svg+xml').documentElement;
  if (svg.localName !== 'svg' || svg.namespaceURI !== 'http://www.w3.org/2000/svg') throw new Error('Document SVG invalide.');
  const vb = svg.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number);
  const svgSize = svg as unknown as SVGSVGElement;
  const width = vb?.[2] ?? svgSize.width.baseVal.value;
  const height = vb?.[3] ?? svgSize.height.baseVal.value;
  if (!(width > 0 && height > 0 && Number.isFinite(width / height))) throw new Error('Le SVG doit définir un viewBox ou des dimensions positives.');
  if (!vb) svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  // SVG-as-image is an isolated browser image document: external subresources
  // and scripts are disabled. Set intrinsic pixel dimensions even on %-sized SVGs.
  const raster = 512;
  const rw = Math.max(1, Math.round(raster * width / Math.max(width, height)));
  const rh = Math.max(1, Math.round(raster * height / Math.max(width, height)));
  svg.setAttribute('width', String(rw));
  svg.setAttribute('height', String(rh));
  // Integral raster dimensions round the chosen aspect ratio. Fitting the
  // viewBox exactly keeps a fully opaque page opaque up to its outer pixels.
  svg.setAttribute('preserveAspectRatio', 'none');
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' }));
  const src = canvas(rw, rh);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    src.drawImage(image, 0, 0);
  } finally { URL.revokeObjectURL(url); }
  const { alpha } = readArtwork(src, file.name);
  const silhouette = src.createImageData(rw, rh);
  let left = raster, right = -1, top = raster, bottom = -1;
  for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) {
    const opacity = alpha[x + rw * y]!;
    silhouette.data[4 * (x + rw * y) + 3] = opacity;
    if (opacity < 16) continue;
    left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
  }
  if (right < left) throw new Error('La silhouette SVG est vide ou transparente.');
  src.putImageData(silhouette, 0, 0);
  const side = 256, dest = canvas(side);
  const w = right - left + 1, h = bottom - top + 1, scale = side * span / Math.max(w, h);
  dest.drawImage(src.canvas, left, top, w, h, (side - w * scale) / 2, (side - h * scale) / 2, w * scale, h * scale);
  const pixels = dest.getImageData(0, 0, side, side).data;
  const mask = Uint8Array.from({ length: side ** 2 }, (_, i) => Number(pixels[i * 4 + 3]! >= 16));
  if (!mask.includes(1)) throw new Error('La silhouette est trop fine pour le volume.');
  const inside = distanceField(mask, side, 2, 1), outside = distanceField(mask, side, 2, 0);
  const sdf = (i: number) => mask[i] ? .5 - Math.sqrt(outside[i]!) : Math.sqrt(inside[i]!) - .5;
  const voxels = new Uint8Array(N ** 3);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = (4 * (N - 1 - y) + 1) * side + 4 * x + 1;
    const d = (sdf(i) + sdf(i + 1) + sdf(i + side) + sdf(i + side + 1)) / (4 * side);
    for (let z = 0; z < N; z++) {
      const cap = Math.abs(center(z)) - .06;
      const box = Math.hypot(Math.max(0, d), Math.max(0, cap)) + Math.min(0, Math.max(d, cap));
      voxels[x + N * (y + N * z)] = encode(Math.max(box, (d + cap + .012) * Math.SQRT1_2));
    }
  }
  return voxels;
}

// Intersect each triangle with the three orthogonal voxel-centre ray grids.
// Crossings keep their orientation so overlapping, consistently wound solids
// form a union and hollow shells keep their voids. Odd open rays abstain.
interface Crossing { depth: number; triangle: number }
function rasterTriangle(a: Vector3, b: Vector3, c: Vector3, axis: number, rays: Crossing[][], triangle: number) {
  const u = (axis + 1) % 3, v = (axis + 2) % 3;
  const ax = a.getComponent(u), ay = a.getComponent(v);
  const bx = b.getComponent(u), by = b.getComponent(v), cx = c.getComponent(u), cy = c.getComponent(v);
  const ux = bx - ax, uy = by - ay, vx = cx - ax, vy = cy - ay, det = ux * vy - uy * vx;
  if (Math.abs(det) < 1e-12) return;
  const amin = a.getComponent(axis), du = b.getComponent(axis) - amin, dv = c.getComponent(axis) - amin;
  const minX = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - .00017)), maxX = Math.min(N - 1, Math.floor(Math.max(ax, bx, cx)));
  const minY = Math.max(0, Math.ceil(Math.min(ay, by, cy) - .00031)), maxY = Math.min(N - 1, Math.floor(Math.max(ay, by, cy)));
  for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
    const dx = x + .00017 - ax, dy = y + .00031 - ay;
    const s = (dx * vy - dy * vx) / det, t = (ux * dy - uy * dx) / det;
    if (s < 0 || t < 0 || s + t > 1) continue;
    const depth = amin + s * du + t * dv;
    // Subject is padded, so depth is always positive.
    rays[x + N * y]!.push({ depth: depth * Math.sign(det), triangle });
  }
}

// Only crossings that enter or leave the union carry a surface patch. Measure
// to the source triangle near these witnesses, which removes voxel staircases
// without introducing false surfaces from faces buried inside another solid.
class BoundaryDistances {
  readonly squared = new Float32Array(N ** 3).fill(Infinity);
  private face = new Triangle();
  private point = new Vector3();
  private closest = new Vector3();
  private witness = new Vector3();

  constructor(private positions: Float32Array) {}

  refine(hit: Crossing, axis: number, u: number, v: number) {
    const i = hit.triangle * 9;
    this.face.a.fromArray(this.positions, i);
    this.face.b.fromArray(this.positions, i + 3);
    this.face.c.fromArray(this.positions, i + 6);
    const p = this.point, w = this.witness, q = this.closest;
    w.setComponent(axis, Math.abs(hit.depth));
    w.setComponent((axis + 1) % 3, u + .00017);
    w.setComponent((axis + 2) % 3, v + .00031);
    const x0 = Math.max(0, Math.ceil(w.x - 3)), x1 = Math.min(N - 1, Math.floor(w.x + 3));
    const y0 = Math.max(0, Math.ceil(w.y - 3)), y1 = Math.min(N - 1, Math.floor(w.y + 3));
    const z0 = Math.max(0, Math.ceil(w.z - 3)), z1 = Math.min(N - 1, Math.floor(w.z + 3));
    for (let z = z0; z <= z1; z++) for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const index = x + N * (y + N * z);
      p.set(x, y, z);
      this.face.closestPointToPoint(p, q);
      if (q.distanceToSquared(w) > 2.25) continue;
      this.squared[index] = Math.min(this.squared[index]!, p.distanceToSquared(q));
    }
  }
}

function disposeScene(scene: Object3D) {
  const textures = new Set<Texture>();
  scene.traverse(object => {
    const mesh = object as Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry.dispose();
    for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      for (const value of Object.values(material)) if (value?.isTexture) textures.add(value);
      material.dispose();
    }
  });
  for (const texture of textures) texture.dispose();
}

async function meshVolume(file: File) {
  const scene = await readStaticGLB(file);
  try {
    scene.updateMatrixWorld(true);
    const meshes: Mesh[] = [], box = new Box3(), point = new Vector3();
    scene.traverseVisible(object => {
      const mesh = object as Mesh;
      if (!mesh.isMesh) return;
      if (mesh.type === 'SkinnedMesh' || mesh.type === 'InstancedMesh' || mesh.morphTargetInfluences?.length)
        throw new Error('Choisissez un GLB statique sans squelette, instances GPU ni morph targets.');
      meshes.push(mesh);
    });
    let deadline = performance.now() + 14;
    for (const mesh of meshes) {
      const pos = mesh.geometry.getAttribute('position');
      for (let i = 0; i < pos.count; i++) {
        box.expandByPoint(point.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld));
        if ((i & 8191) === 0 && performance.now() > deadline) { await pause(); deadline = performance.now() + 14; }
      }
    }
    const size = box.getSize(point), extent = Math.max(size.x, size.y, size.z);
    if (!(extent > 0 && Number.isFinite(extent))) throw new Error('Le GLB ne contient pas de géométrie utilisable.');
    const origin = box.getCenter(new Vector3()), scale = span * N / extent;
    const votes = new Int8Array(N ** 3), surface = new Uint8Array(N ** 3);
    const a = new Vector3(), b = new Vector3(), c = new Vector3();
    const triangleCount = (mesh: Mesh) => Math.floor((mesh.geometry.index?.count ?? mesh.geometry.getAttribute('position').count) / 3);
    const positions = new Float32Array(meshes.reduce((n, mesh) => n + triangleCount(mesh), 0) * 9);
    let triangleEnd = 0;
    for (const mesh of meshes) {
      const pos = mesh.geometry.getAttribute('position'), idx = mesh.geometry.index;
      const determinant = mesh.matrixWorld.determinant();
      if (!determinant) continue;
      const count = triangleCount(mesh);
      for (let i = 0; i < count; i++) {
        for (let k = 0; k < 3; k++) {
          const corner = 3 * i + (determinant < 0 ? 2 - k : k);
          point.fromBufferAttribute(pos, idx ? idx.getX(corner) : corner).applyMatrix4(mesh.matrixWorld)
            .sub(origin).multiplyScalar(scale).addScalar((N - 1) / 2).toArray(positions, triangleEnd * 9 + 3 * k);
        }
        triangleEnd++;
        if ((i & 1023) === 0 && performance.now() > deadline) { await pause(); deadline = performance.now() + 14; }
      }
    }
    const boundary = new BoundaryDistances(positions);
    for (let axis = 0; axis < 3; axis++) {
      const rays = Array.from({ length: N * N }, (): Crossing[] => []);
      for (let i = 0; i < triangleEnd; i++) {
        rasterTriangle(a.fromArray(positions, 9 * i), b.fromArray(positions, 9 * i + 3), c.fromArray(positions, 9 * i + 6), axis, rays, i);
        if ((i & 31) === 0 && performance.now() > deadline) { await pause(); deadline = performance.now() + 14; }
      }
      const step = N ** axis, strideU = N ** ((axis + 1) % 3), strideV = N ** ((axis + 2) % 3);
      for (let v = 0; v < N; v++) for (let u = 0; u < N; u++) {
        const base = u * strideU + v * strideV, hits = rays[u + N * v]!;
        if (!hits.length) continue;
        hits.sort((l, r) => Math.abs(l.depth) - Math.abs(r.depth));
        let windingAtHit = 0;
        for (let h = 0; h < hits.length;) {
          const first = hits[h]!, before = windingAtHit;
          // A shared coincident interface is internal when the winding on both
          // sides is nonzero, even if two separate nodes supplied its faces.
          do { windingAtHit += Math.sign(hits[h++]!.depth); }
          while (h < hits.length && Math.abs(Math.abs(hits[h]!.depth) - Math.abs(first.depth)) < 1e-5);
          if (before === 0 || windingAtHit === 0) {
            surface[base + step * Math.round(Math.abs(first.depth))] = 1;
            if (before !== windingAtHit) boundary.refine(first, axis, u, v);
          }
        }
        if (performance.now() > deadline) { await pause(); deadline = performance.now() + 14; }
        if (hits.length % 2) continue;
        let j = 0, winding = 0;
        for (let depth = 0; depth < N; depth++) {
          while (j < hits.length && Math.abs(hits[j]!.depth) <= depth) winding += Math.sign(hits[j++]!.depth);
          const index = base + step * depth;
          votes[index] = votes[index]! + (winding ? 1 : -1);
        }
      }
    }
    const mask = Uint8Array.from(votes, (vote, i) => Number(vote > 0 || (vote === 0 && surface[i])));
    if (!mask.includes(1)) throw new Error('Le maillage est vide ou trop fin pour la grille de 64³.');
    await pause();
    const inside = distanceField(mask, N, 3, 1);
    await pause();
    const outside = distanceField(mask, N, 3, 0);
    return Uint8Array.from(mask, (solid, i) => {
      const coarse = Math.sqrt(solid ? outside[i]! : inside[i]!) - .5;
      const exact = Math.sqrt(boundary.squared[i]!);
      // Match the far-field transform gradually outside the two-voxel band.
      const blend = Math.min(1, Math.max(0, exact - 2));
      const magnitude = blend === 1 ? coarse : exact + (coarse - exact) * blend;
      return encode((solid ? -magnitude : magnitude) / N);
    });
  } finally { disposeScene(scene); }
}

export async function importVolumeSubject(file: File): Promise<VolumeSubject> {
  const ext = file.name.split('.').pop()?.toLowerCase();
  if (ext !== 'svg' && ext !== 'glb') throw new Error('Choisissez un fichier SVG ou GLB.');
  return { name: file.name, voxels: ext === 'svg' ? await svgVolume(file) : await meshVolume(file) };
}
