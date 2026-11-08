// Fruits de la démonstration de diffusion sous la surface (catégorie « Fruits » du Studio).
//
// Raisins, framboises, groseilles et feuilles de vigne sont générés ici : il n'existe pas de scan libre de ces fruits, et
// la génération donne ce qu'un scan ne donne pas, les pépins dans le grain et les fruits composés d'ellipsoïdes (une drupe
// de framboise, un grain de raisin), ce qui permet de calculer leur occlusion en quelques millisecondes.
// Pomme, poires, citron, citron vert, litchi et planche sont des scans Poly Haven (CC0, assets/fruits/).
//
// Échelle du studio : 1 unité = 250 mm. Les fruits sont dans le repère de `group`, dessus de la planche à y = 0.
import { BufferAttribute, BufferGeometry, CanvasTexture, CatmullRomCurve3, Color, DirectionalLight, DoubleSide, FrontSide, Group, Matrix4, Mesh, MeshPhysicalNodeMaterial, Quaternion, RepeatWrapping, SRGBColorSpace, Vector3, type Node, type Side, type Texture, type WebGPURenderer } from 'three/webgpu';
import { abs, attribute, cameraPosition, dot, float, length, max, mix, positionWorld, refract, mx_noise_float, normalWorld, pmremTexture, positionGeometry, smoothstep, step, uniform, uv, vec3 } from 'three/tsl';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import {
  SubsurfaceMaterial, SubsurfaceStage, ThicknessField, subsurfaceAlbedo, subsurfaceOutput, transmittedLight, type RGB, type SubsurfaceProfile,
} from '../render/subsurface.js';
import { filteredNoise, reliefNormal } from './material-detail.js';
import { SOCLE_TOP } from './stage.js';
import type { OpenPBR } from './pathtracer.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
type T = any;

/** Unités de scène par mm réel. */
const MM = 1 / 250;
const TAU = Math.PI * 2;

export type StudioFruitId = 'fruit-nature-morte' | 'fruit-raisin-noir' | 'fruit-raisin-blanc' | 'fruit-framboises' | 'fruit-groseilles' | 'fruit-scans';
export const FRUIT_OBJECTS: readonly { id: StudioFruitId; label: string }[] = [
  { id: 'fruit-nature-morte', label: 'Nature morte' },
  { id: 'fruit-raisin-blanc', label: 'Raisin blanc' },
  { id: 'fruit-raisin-noir', label: 'Raisin noir' },
  { id: 'fruit-framboises', label: 'Framboises' },
  { id: 'fruit-groseilles', label: 'Groseilles' },
  { id: 'fruit-scans', label: 'Scans (pomme, poires, agrumes, litchi)' },
];

/**
 * Profils de diffusion, en albédo et libre parcours (mm), les paramètres de la note PRMan et d'OpenPBR. La pomme
 * vient de Jensen 2001 (σa, σ′s → 1/σtr). Il n'existe pas de mesure publiée pour les autres : valeurs estimées, à
 * juger sur des photos et contre le lancer de rayons.
 */
export const FRUIT_PROFILES: readonly SubsurfaceProfile[] = [
  { name: 'raisin noir', albedo: [0.46, 0.05, 0.16], mfp: [2.6, 0.7, 1.0] },
  { name: 'raisin blanc', albedo: [0.62, 0.68, 0.22], mfp: [6.0, 5.2, 1.7] },
  { name: 'framboise', albedo: [0.66, 0.06, 0.12], mfp: [2.8, 0.5, 0.7] },
  { name: 'groseille', albedo: [0.86, 0.08, 0.12], mfp: [4.2, 0.6, 0.5] },
  { name: 'pomme', albedo: [0.82, 0.76, 0.4], mfp: [6.96, 6.6, 1.89] },
  { name: 'agrume, poire', albedo: [0.82, 0.72, 0.32], mfp: [3.2, 2.6, 1.2] },
  { name: 'végétal', albedo: [0.4, 0.68, 0.12], mfp: [0.9, 1.4, 0.45] },
];
const P = { black: 0, white: 1, raspberry: 2, currant: 3, apple: 4, peel: 5, plant: 6 } as const;

// ============================================================================ tirage
function mulberry(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ============================================================================ géométrie accumulée
/** Sphère vue par le calcul d'occlusion : un fruit, une drupe. `albedo` : couleur du rebond sur ce fruit. */
interface Blocker { c: Vector3; r: number; owner: number }

interface SkinOptions {
  /** Hachage de la surface : le flou d'écran ne traverse pas d'un grain à l'autre. */
  hash: number;
  color: Color | ((u: number, v: number) => Color);
  /** Pépins (repère de l'objet) : xyz, rayon ; 0 : aucun. */
  seedA?: readonly [number, number, number, number];
  seedB?: readonly [number, number, number, number];
  /** Épaisseur moyenne sous la surface (unités de scène). */
  thickness: number;
  /** Sphère de ce fruit, qui ne s'occulte pas elle-même. */
  owner?: number;
}

/** Une matière : sommets accumulés, attributs de diffusion. */
class Part {
  readonly pos: number[] = []; readonly nor: number[] = []; readonly tex: number[] = []; readonly col: number[] = [];
  /** x : hachage, y : occlusion, z : épaisseur, w : propriétaire. */
  readonly info: number[] = [];
  readonly seedA: number[] = []; readonly seedB: number[] = []; readonly idx: number[] = [];
  get count(): number { return this.pos.length / 3; }

  vertex(p: Vector3, n: Vector3, u: number, v: number, c: Color, o: SkinOptions): void {
    this.pos.push(p.x, p.y, p.z); this.nor.push(n.x, n.y, n.z); this.tex.push(u, v); this.col.push(c.r, c.g, c.b);
    this.info.push(o.hash, 1, o.thickness, o.owner ?? -1);
    this.seedA.push(...(o.seedA ?? [0, 0, 0, 0])); this.seedB.push(...(o.seedB ?? [0, 0, 0, 0]));
  }

  /** Surface paramétrée sur (u, v) ∈ [0, 1]², fermée en u. Normales par différences finies, `center` aux pôles. */
  grid(nu: number, nv: number, f: (u: number, v: number, out: Vector3) => void, center: Vector3 | null, o: SkinOptions): void {
    const base = this.count, a = new Vector3(), b = new Vector3(), p = new Vector3(), n = new Vector3(), e = 1e-3;
    const pick = typeof o.color === 'function' ? o.color : (): Color => o.color as Color;
    for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
      const u = i / nu, v = j / nv, vs = Math.min(0.999, Math.max(0.001, v));
      f(u, v, p);
      f(u + e, vs, a); f(u - e, vs, n); a.sub(n);
      f(u, vs + e, b); f(u, vs - e, n); b.sub(n);
      n.crossVectors(a, b);
      if (n.lengthSq() < 1e-24) n.set(0, 1, 0);
      n.normalize();
      if (center) {
        if (j === 0 || j === nv) n.copy(p).sub(center).normalize();
        else if (n.dot(a.copy(p).sub(center)) < 0) n.negate();
      }
      this.vertex(p, n, u, v, pick(u, v), o);
    }
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
      const s = base + j * (nu + 1) + i, t = s + nu + 1;
      this.idx.push(s, s + 1, t, s + 1, t + 1, t);
    }
  }

  /** Tube le long d'une courbe, fermé au bout. */
  tube(points: readonly Vector3[], radius: (t: number) => number, color: Color, hash: number, radial = 7, rings = 14): void {
    const curve = new CatmullRomCurve3([...points], false, 'centripetal');
    const { normals, binormals } = curve.computeFrenetFrames(rings, false);
    const c = new Vector3(), n = new Vector3(), o: SkinOptions = { hash, color, thickness: 2 * radius(0.5) };
    const base = this.count;
    for (let j = 0; j <= rings; j++) {
      const t = j / rings;
      curve.getPointAt(t, c);
      const r = radius(t);
      for (let i = 0; i <= radial; i++) {
        const a = (i / radial) * TAU;
        n.copy(normals[j]!).multiplyScalar(Math.cos(a)).addScaledVector(binormals[j]!, Math.sin(a));
        this.vertex(c.clone().addScaledVector(n, r), n, i / radial, t * 8, color, o);
      }
    }
    for (let j = 0; j < rings; j++) for (let i = 0; i < radial; i++) {
      const s = base + j * (radial + 1) + i, q = s + radial + 1;
      this.idx.push(s, q, s + 1, s + 1, q, q + 1);
    }
  }

  /** Maillage déjà construit (scan). */
  mesh(g: BufferGeometry, o: SkinOptions): void {
    const base = this.count, pa = g.attributes.position!, na = g.attributes.normal!, ua = g.attributes.uv!;
    const p = new Vector3(), n = new Vector3(), c = o.color as Color;
    for (let i = 0; i < pa.count; i++) {
      p.fromBufferAttribute(pa, i); n.fromBufferAttribute(na, i);
      this.vertex(p, n, ua.getX(i), ua.getY(i), c, o);
    }
    const ix = g.index;
    if (ix) for (let i = 0; i < ix.count; i++) this.idx.push(base + ix.getX(i));
    else for (let i = 0; i < pa.count; i++) this.idx.push(base + i);
  }

  geometry(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.nor), 3));
    g.setAttribute('uv', new BufferAttribute(new Float32Array(this.tex), 2));
    g.setAttribute('color', new BufferAttribute(new Float32Array(this.col), 3));
    g.setAttribute('aFruit', new BufferAttribute(new Float32Array(this.info), 4));
    g.setAttribute('aSeedA', new BufferAttribute(new Float32Array(this.seedA), 4));
    g.setAttribute('aSeedB', new BufferAttribute(new Float32Array(this.seedB), 4));
    g.setIndex(new BufferAttribute(new Uint32Array(this.idx), 1));
    return g;
  }
}

/**
 * Occlusion ambiante par sommet, par rayons contre les sphères voisines et le plan de la planche. Grille creuse de sphères :
 * une dizaine de candidats par rayon, quelques centaines de millisecondes pour toute la nature morte, sans BVH.
 */
function bakeOcclusion(parts: readonly Part[], blockers: readonly Blocker[], floor: number, reach = 0.09, rays = 14): void {
  const cell = 0.05, grid = new Map<string, Blocker[]>();
  const key = (x: number, y: number, z: number): string => `${x}|${y}|${z}`;
  for (const b of blockers) {
    const r = b.r + reach;
    const lo = b.c.clone().subScalar(r).divideScalar(cell).floor(), hi = b.c.clone().addScaledVector(new Vector3(1, 1, 1), r).divideScalar(cell).floor();
    for (let x = lo.x; x <= hi.x; x++) for (let y = lo.y; y <= hi.y; y++) for (let z = lo.z; z <= hi.z; z++) {
      const k = key(x, y, z);
      const list = grid.get(k);
      if (list) list.push(b); else grid.set(k, [b]);
    }
  }
  // Directions d'un hémisphère cosinus, fixes : l'occlusion ne bruite pas d'un sommet à l'autre.
  const dirs: Vector3[] = [];
  for (let i = 0; i < rays; i++) {
    const r = Math.sqrt((i + 0.5) / rays), a = i * 2.39996323;
    dirs.push(new Vector3(r * Math.cos(a), Math.sqrt(1 - r * r), r * Math.sin(a)));
  }
  const up = new Vector3(0, 1, 0), q = new Quaternion(), p = new Vector3(), n = new Vector3(), d = new Vector3(), oc = new Vector3();
  for (const part of parts) for (let v = 0; v < part.count; v++) {
    p.fromArray(part.pos, v * 3); n.fromArray(part.nor, v * 3);
    const owner = part.info[v * 4 + 3]!;
    const near = grid.get(key(Math.floor(p.x / cell), Math.floor(p.y / cell), Math.floor(p.z / cell)));
    q.setFromUnitVectors(up, n);
    let open = 0;
    for (const dir of dirs) {
      d.copy(dir).applyQuaternion(q);
      let hit = d.y < -1e-4 && p.y > floor && (p.y - floor) / -d.y < reach * 3;
      if (!hit && near) for (const b of near) {
        if (b.owner === owner) continue;
        oc.copy(p).sub(b.c);
        const bq = oc.dot(d), c = oc.lengthSq() - b.r * b.r, disc = bq * bq - c;
        // Sommet dans la sphère voisine (fruits qui se touchent), ou sphère devant lui à portée.
        if (c < 0 || (bq < 0 && disc > 0 && -bq - Math.sqrt(disc) < reach)) { hit = true; break; }
      }
      if (!hit) open++;
    }
    part.info[v * 4 + 1] = open / rays;
  }
}

// ============================================================================ fruits
const lift = (c: Color, k: number): Color => c.clone().multiplyScalar(k);

/** Couleur de peau tirée pour un grain : teinte et clarté légèrement différentes d'un grain à l'autre. */
const tinted = (base: Color, rng: () => number, spread: number): Color => {
  const k = 1 + (rng() - 0.5) * spread;
  return new Color(base.r * k * (1 + (rng() - 0.5) * spread * 0.6), base.g * k, base.b * k * (1 + (rng() - 0.5) * spread * 0.6));
};

interface BunchOptions {
  crown: Vector3; axis: Vector3; length: number; radius: number; count: number; berry: number; color: Color; part: Part; stems: Part;
  blockers: Blocker[]; rng: () => number; seeds: boolean;
}

/** Grappe couchée sur la planche : tassement des grains, puis rafle et pédicelles reliés à leurs positions. */
function grapeBunch(o: BunchOptions): void {
  const { crown, length: L, radius, count, berry, rng } = o;
  const axis = o.axis.clone().normalize();
  // Enveloppe conique : épaules près de la rafle, pointe au bout. Les pédicelles tiennent les grains dans ce volume.
  const envelope = (t: number): number => radius * Math.max(0.16, Math.sin(Math.PI * Math.min(1, t * 0.86 + 0.1) ** 0.58)) ** 0.8;
  const spine = crown.clone().add(new Vector3(0, radius * 0.92, 0));
  const side = new Vector3().crossVectors(axis, new Vector3(0, 1, 0)).normalize(), top = new Vector3().crossVectors(side, axis);
  const berries = Array.from({ length: count }, () => {
    const t = 0.03 + rng() * 0.97, a = rng() * TAU, r = Math.sqrt(rng()) * envelope(t);
    return {
      p: spine.clone().addScaledVector(axis, t * L).addScaledVector(side, r * Math.cos(a)).addScaledVector(top, r * Math.sin(a)),
      r: berry * (0.88 + rng() * 0.24),
    };
  });
  const closest = new Vector3(), delta = new Vector3();
  for (let it = 0; it < 500; it++) {
    for (let i = 0; i < count; i++) for (let j = i + 1; j < count; j++) {
      const a = berries[i]!, b = berries[j]!, min = (a.r + b.r) * 0.99;
      delta.copy(b.p).sub(a.p);
      const d = delta.length();
      if (d < min && d > 1e-6) { delta.multiplyScalar((min - d) / d / 2); a.p.sub(delta); b.p.add(delta); }
    }
    for (const b of berries) {
      const t = Math.max(0, Math.min(1, delta.copy(b.p).sub(spine).dot(axis) / L));
      closest.copy(spine).addScaledVector(axis, t * L);
      delta.copy(b.p).sub(closest);
      const r = delta.length(), lim = envelope(t);
      if (r > lim) b.p.addScaledVector(delta, -(r - lim) / r * 0.6);
      else if (r > 0.02) b.p.addScaledVector(delta, -0.006);
      b.p.y = Math.max(b.r * 1.02, b.p.y - 0.00012);
    }
  }
  // La grappe tassée repose sur la planche.
  const drop = Math.min(...berries.map((b) => b.p.y - b.r * 1.02));
  for (const b of berries) b.p.y -= drop;
  spine.y -= drop;
  // Rafle : axe de la grappe, légèrement courbe, puis pédoncule ligneux qui sort de la grappe.
  const stemColor = new Color(0.075, 0.06, 0.022);
  const rail = (t: number): Vector3 => spine.clone().addScaledVector(axis, t * L * 0.86).add(new Vector3(0, 0.012 * Math.sin(t * 7), 0));
  const rachis = Array.from({ length: 8 }, (_, i) => rail(i / 7));
  rachis.unshift(rail(0).addScaledVector(axis, -0.17).add(new Vector3(0.015, 0.075, 0.02)), rail(0).addScaledVector(axis, -0.09).add(new Vector3(0, 0.02, 0)));
  o.stems.tube(rachis, (t) => (0.0125 - 0.0085 * t) * (t < 0.03 ? 1.45 : 1), stemColor, 0.91, 9, 48);
  for (let i = 0; i < count; i++) {
    const b = berries[i]!;
    const t = Math.max(0, Math.min(1, delta.copy(b.p).sub(spine).dot(axis) / (L * 0.86)));
    const at = rail(t);
    // Le pôle du pédicelle regarde la rafle.
    const pole = at.clone().sub(b.p).normalize();
    const q = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), pole);
    const R = b.r, stemEnd = b.p.clone().addScaledVector(pole, R * 1.04);
    const mid = stemEnd.clone().lerp(at, 0.5).addScaledVector(axis, (rng() - 0.5) * 0.03);
    o.stems.tube([at, mid, stemEnd], (u) => 0.0026 + 0.0052 * smooth(0.72, 1, u), lift(stemColor, 1.5), 0.92 + i * 1e-3, 6, 8);
    // Deux pépins décalés de l'axe : leur ombre se voit en contre-jour dans un grain clair.
    const seedOff = new Vector3(0.28 * R, 0.05 * R, 0).applyQuaternion(q);
    const seedA = o.seeds ? [b.p.x + seedOff.x, b.p.y + seedOff.y, b.p.z + seedOff.z, 0.23 * R] as const : undefined;
    const seedB = o.seeds ? [b.p.x - seedOff.x, b.p.y - seedOff.y, b.p.z - seedOff.z, 0.21 * R] as const : undefined;
    const [a1, a2, p1, p2] = [rng() * 0.018, rng() * 0.012, rng() * TAU, rng() * TAU];
    const owner = o.blockers.length;
    o.blockers.push({ c: b.p.clone(), r: R * 1.0, owner });
    const skin = tinted(new Color(1, 1, 1), rng, 0.3);
    const local = new Vector3();
    o.part.grid(44, 32, (u, v, out) => {
      const th = v * Math.PI, ph = u * TAU, s = Math.sin(th);
      const wobble = 1 + a1 * Math.sin(2 * ph + p1) * s + a2 * Math.sin(3 * ph + p2) * s * s;
      const dimple = 1 - 0.05 * Math.exp(-((th / 0.2) ** 2));
      const rr = R * wobble * dimple;
      local.set(rr * s * Math.cos(ph) * 0.95, rr * Math.cos(th) * (1.12 + 0.04 * Math.cos(th)), rr * s * Math.sin(ph) * 0.95);
      out.copy(local).applyQuaternion(q).add(b.p);
    }, b.p, { hash: rng(), color: skin, thickness: 1.8 * R, owner, ...(seedA ? { seedA, seedB } : {}) });
  }
}

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Framboise : drupes sur une spirale de Fibonacci autour d'un réceptacle creux, poils, ouverture vers `dir`. */
function raspberry(part: Part, hairs: Part, blockers: Blocker[], rng: () => number, center: Vector3, dir: Vector3, scale: number): void {
  const axis = dir.clone().normalize(), q = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), axis);
  const H = 21 * MM * scale, W = 9.2 * MM * scale;
  /** Rayon du corps pour s ∈ [0, 1] (0 : sommet, 1 : ouverture). */
  const body = (s: number): number => W * Math.sin(Math.PI * (0.03 + 0.8 * s)) ** 0.62;
  const yOf = (s: number): number => H * (s - 0.5);
  const shell = new Color(0.34, 0.03, 0.06);
  const ownerCore = blockers.length;
  blockers.push({ c: center.clone(), r: W * 0.8, owner: ownerCore });
  const hash = rng(), local = new Vector3();
  // Réceptacle creux : le fond visible entre les drupes et la cavité laissée par la cueillette.
  part.grid(30, 26, (u, v, out) => {
    const ph = u * TAU;
    const inner = v > 0.5, s = inner ? 1.02 - (v - 0.5) * 1.5 : v * 2.04;
    const r = body(Math.min(1, s)) * (inner ? 0.42 : 0.74);
    local.set(r * Math.cos(ph), yOf(s), r * Math.sin(ph));
    out.copy(local).applyQuaternion(q).add(center);
  }, null, { hash, color: (_, v) => (v > 0.5 ? new Color(0.66, 0.34, 0.3) : shell), thickness: 3 * MM });
  const N = Math.round(82 * scale * scale);
  for (let i = 0; i < N; i++) {
    const s = Math.min(0.97, ((i + 0.5) / N) ** 0.92), a = i * 2.39996323 + rng() * 0.25;
    const rb = body(s);
    const R = (3.1 + rng() * 0.7) * MM * (0.72 + 0.4 * Math.min(1, rb / W)) * scale;
    const pos = new Vector3(rb * 0.94 * Math.cos(a), yOf(s), rb * 0.94 * Math.sin(a));
    const ds = 0.02;
    const slope = new Vector3(0, H * ds * 2, 0).add(new Vector3((body(s + ds) - body(s - ds)) * Math.cos(a), 0, (body(s + ds) - body(s - ds)) * Math.sin(a)));
    const tangent = new Vector3(-Math.sin(a), 0, Math.cos(a));
    const out = new Vector3().crossVectors(slope, tangent).normalize();
    if (out.dot(new Vector3(pos.x, 0, pos.z)) < 0 && s > 0.08) out.negate();
    if (s < 0.08) out.set(pos.x / W, -1, pos.z / W).normalize();
    const w = pos.clone().applyQuaternion(q).add(center), n = out.clone().applyQuaternion(q);
    const qd = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), n);
    const owner = blockers.length;
    blockers.push({ c: w.clone(), r: R, owner });
    const seed = [w.x - n.x * R * 0.3, w.y - n.y * R * 0.3, w.z - n.z * R * 0.3, R * 0.42] as const;
    const [p1, p2, wob] = [rng() * TAU, rng() * TAU, 0.05 + rng() * 0.05];
    const skin = tinted(new Color(1, 1, 1), rng, 0.34);
    part.grid(18, 12, (u, v, o) => {
      const th = v * Math.PI, ph = u * TAU, sn = Math.sin(th);
      const rr = R * (1 + wob * Math.sin(2 * ph + p1) * sn + 0.03 * Math.sin(3 * ph + p2) * sn);
      local.set(rr * sn * Math.cos(ph), rr * Math.cos(th) * 1.16, rr * sn * Math.sin(ph));
      o.copy(local).applyQuaternion(qd).add(w);
    }, w, { hash: rng(), color: skin, thickness: 1.8 * R, seedA: seed, owner });
    // Style desséché au sommet de la drupe, puis duvet fin.
    const tip = w.clone().addScaledVector(n, R * 1.14), bend = new Vector3(rng() - 0.5, rng() - 0.5, rng() - 0.5).multiplyScalar(0.7);
    const len = (0.9 + rng() * 1.1) * MM;
    hairs.tube([tip, tip.clone().addScaledVector(n, len * 0.5).addScaledVector(bend, len * 0.3), tip.clone().addScaledVector(n, len).addScaledVector(bend, len)],
      (t) => 0.00042 * (1 - t) + 0.00012, new Color(0.62, 0.42, 0.3), 0.97, 3, 4);
    if (i % 3 === 0) {
      const t2 = new Vector3(rng() - 0.5, rng() - 0.5, rng() - 0.5).normalize().multiplyScalar(0.7).add(n).normalize();
      const root = w.clone().addScaledVector(t2, R * 1.05);
      hairs.tube([root, root.clone().addScaledVector(t2, len * 0.3), root.clone().addScaledVector(t2, len * 0.55).addScaledVector(bend, len * 0.3)],
        () => 0.00013, new Color(0.8, 0.66, 0.62), 0.97, 3, 3);
    }
  }
}

/** Grappe de groseilles : tige fine, grains portés par de courts pédicelles, calice desséché à la pointe. */
function currants(part: Part, stems: Part, blockers: Blocker[], rng: () => number, from: Vector3, to: Vector3, count: number): void {
  // Grappe posée : les grains reposent sur la planche de part et d'autre de la rafle, qui passe au-dessus d'eux.
  const green = new Color(0.11, 0.1, 0.03);
  const along = to.clone().sub(from).setY(0), span = along.length();
  along.normalize();
  const side = new Vector3(-along.z, 0, along.x);
  const R0 = 5.2 * MM, height = R0 * 1.95;
  const rail = (t: number): Vector3 => from.clone().addScaledVector(along, t * span).addScaledVector(side, 0.012 * Math.sin(t * 5)).setY(height * (1 - 0.25 * t));
  const curve = new CatmullRomCurve3(Array.from({ length: 7 }, (_, i) => rail(i / 6)));
  const start = rail(0);
  stems.tube([start.clone().addScaledVector(along, -0.06).add(new Vector3(0, 0.025, 0)), start, ...Array.from({ length: 6 }, (_, i) => rail((i + 1) / 6))],
    (t) => 0.0028 - 0.0013 * t, green, 0.93, 6, 28);
  const placed: { p: Vector3; r: number }[] = [];
  for (let i = 0; i < count; i++) {
    const t = (i + 0.4) / count;
    const at = curve.getPointAt(t);
    const R = (4.6 + rng() * 1.1) * MM * (1.08 - 0.25 * t);
    const lateral = (i % 2 ? 1 : -1) * (R * 1.05 + rng() * 0.012);
    const c = at.clone().addScaledVector(side, lateral).addScaledVector(along, (rng() - 0.5) * 0.01).setY(R);
    for (let tries = 0; tries < 16; tries++) for (const q of placed) {
      const d = c.distanceTo(q.p), m = (R + q.r) * 1.03;
      if (d < m) c.addScaledVector(c.clone().sub(q.p).setY(0).normalize(), m - d);
    }
    placed.push({ p: c, r: R });
    // Le pédicelle tient le pôle supérieur, tourné vers la rafle ; le calice est à l'opposé, vers l'extérieur.
    // Le grain posé roule : la pointe (calice) regarde à l'opposé de la rafle, à peu près à l'horizontale.
    const toStem = at.clone().sub(c).normalize(), out = c.clone().sub(at).setY(0).normalize().add(new Vector3(0, 0.25, 0)).normalize();
    const q = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), toStem);
    const pole = c.clone().addScaledVector(toStem, R);
    stems.tube([at, at.clone().lerp(pole, 0.5).add(new Vector3(0, 0.003, 0)), pole], () => 0.0011, green, 0.94, 5, 6);
    const sideA = new Vector3(R * 0.3, 0.05 * R, 0).applyQuaternion(q), sideB = new Vector3(-R * 0.22, -0.18 * R, R * 0.2).applyQuaternion(q);
    const owner = blockers.length;
    blockers.push({ c: c.clone(), r: R, owner });
    const local = new Vector3(), skin = tinted(new Color(1, 1, 1), rng, 0.2);
    const seed = (o: Vector3, r: number) => [c.x + o.x, c.y + o.y, c.z + o.z, r] as const;
    part.grid(30, 22, (u, v, o) => {
      const th = v * Math.PI, ph = u * TAU, s = Math.sin(th);
      local.set(R * s * Math.cos(ph), R * Math.cos(th) * 0.98, R * s * Math.sin(ph));
      o.copy(local).applyQuaternion(q).add(c);
    }, c, { hash: rng(), color: skin, thickness: 1.8 * R, owner, seedA: seed(sideA, 0.3 * R), seedB: seed(sideB, 0.27 * R) });
    // Calice desséché : bouton brun-noir à peine saillant à la pointe, pas une tige.
    const tip = c.clone().addScaledVector(out, R * 0.9);
    stems.tube([tip, tip.clone().addScaledVector(out, 0.5 * MM), tip.clone().addScaledVector(out, 0.9 * MM)], (u) => 0.0022 - 0.0008 * u, new Color(0.03, 0.016, 0.008), 0.95, 6, 4);
  }
}

/** Feuille de vigne : cinq lobes dentés, surface ondulée. `tilt` : relève le bord pour que la lumière la traverse. */
function vineLeaf(part: Part, stems: Part, rng: () => number, center: Vector3, R: number, yaw: number, tilt: number): void {
  const lobes: readonly [number, number, number][] = [[0, 0.46, 1], [1.02, 0.42, 0.95], [-1.02, 0.42, 0.95], [2.02, 0.4, 0.78], [-2.02, 0.4, 0.78]];
  const edge = (a: number): number => {
    let r = 0.54;
    for (const [c, w, h] of lobes) r = Math.max(r, 0.54 + (h - 0.54) * Math.exp(-(((a - c) / w) ** 2)));
    return (r + 0.03 * Math.abs(((a * 8.5) % 1 + 1) % 1 - 0.5)) * (1 - 0.72 * Math.exp(-(((Math.abs(a) - Math.PI) / 0.2) ** 2)));
  };
  const q = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), yaw).multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), tilt));
  const phase = rng() * TAU, local = new Vector3();
  part.grid(144, 20, (u, v, out) => {
    const a = (u - 0.5) * TAU, r = v * edge(a) * R;
    const wave = 0.018 * R * Math.sin(3 * a + phase + 5 * v) * v + 0.05 * R * v * v + 0.012 * R * Math.sin(9 * v);
    local.set(r * Math.sin(a), wave, -r * Math.cos(a));
    out.copy(local).applyQuaternion(q).add(center);
  }, null, { hash: rng(), color: new Color(1, 1, 1), thickness: 0.4 * MM });
  // Les UV de la grille décrivent (angle, rayon) ; la carte est dessinée en projection plane.
  const start = part.count - 145 * 21;
  for (let j = 0; j <= 20; j++) for (let i = 0; i <= 144; i++) {
    const a = (i / 144 - 0.5) * TAU, r = (j / 20) * edge(a);
    part.tex[(start + j * 145 + i) * 2] = 0.5 + 0.5 * r * Math.sin(a);
    part.tex[(start + j * 145 + i) * 2 + 1] = 0.5 + 0.5 * r * Math.cos(a);
    // La feuille regarde vers le haut quelle que soit la paramétrisation.
    const k = (start + j * 145 + i) * 3;
    if (part.nor[k + 1]! < 0) { part.nor[k] = -part.nor[k]!; part.nor[k + 1] = -part.nor[k + 1]!; part.nor[k + 2] = -part.nor[k + 2]!; }
  }
  const base = center.clone(), dir = new Vector3(0, 0.05, 1).applyQuaternion(q);
  stems.tube([base, base.clone().addScaledVector(dir, R * 0.4), base.clone().addScaledVector(dir, R * 0.82).add(new Vector3(0.02, 0.03, 0))], (t) => 0.0052 - 0.002 * t, new Color(0.09, 0.09, 0.03), 0.96, 6, 12);
}

/** Carte de feuille : limbe vert, nervures claires. Le limbe, plus clair que le fond à contre-jour, est porté par la transmission. */
function leafTexture(): Texture {
  const S = 1024, canvas = document.createElement('canvas');
  canvas.width = canvas.height = S;
  const c = canvas.getContext('2d')!, rng = mulberry(77);
  c.fillStyle = '#34501b';
  c.fillRect(0, 0, S, S);
  for (let i = 0; i < 2600; i++) {
    const g = 60 + rng() * 60;
    c.fillStyle = `rgba(${g * 0.72 | 0},${g * 1.05 | 0},${g * 0.34 | 0},0.1)`;
    c.beginPath(); c.arc(rng() * S, rng() * S, 6 + rng() * 34, 0, TAU); c.fill();
  }
  const vein = (x0: number, y0: number, x1: number, y1: number, w: number, side: number): void => {
    c.strokeStyle = '#94a556'; c.lineWidth = w; c.lineCap = 'round';
    c.beginPath(); c.moveTo(x0, y0); c.quadraticCurveTo((x0 + x1) / 2 + side, (y0 + y1) / 2 + side, x1, y1); c.stroke();
  };
  const cx = S / 2, cy = S / 2;
  for (const [a, len] of [[0, 1], [0.98, 0.92], [-0.98, 0.92], [1.95, 0.72], [-1.95, 0.72]] as const) {
    const L = len * S * 0.5, ex = cx + Math.sin(a) * L, ey = cy - Math.cos(a) * L;
    vein(cx, cy, ex, ey, 7, 8);
    for (let i = 1; i <= 7; i++) {
      const t = i / 8, sx = cx + (ex - cx) * t, sy = cy + (ey - cy) * t, l = L * 0.34 * (1.1 - t);
      for (const sign of [-1, 1]) {
        const b = a + sign * 0.82;
        vein(sx, sy, sx + Math.sin(b) * l, sy - Math.cos(b) * l, 2.6, 0);
        for (let k = 1; k <= 3; k++) {
          const u = k / 4, px = sx + Math.sin(b) * l * u, py = sy - Math.cos(b) * l * u, g = b + sign * 0.9;
          vein(px, py, px + Math.sin(g) * l * 0.32, py - Math.cos(g) * l * 0.32, 1.2, 0);
        }
      }
    }
  }
  const t = new CanvasTexture(canvas);
  t.colorSpace = SRGBColorSpace; t.wrapS = t.wrapT = RepeatWrapping; t.anisotropy = 8; t.flipY = false;
  return t;
}

// ============================================================================ scans
/** `tint` : correction de la couleur photographiée (multiplie la texture, linéaire). */
interface ScanSpec { file: string; node?: string; at: readonly [number, number, number]; scale?: number; yaw?: number; pitch?: number; roll?: number; profile: number; tint: RGB }
interface LoadedScan { spec: ScanSpec; maps: { color: Texture | null; normal: Texture | null; rough: Texture | null; arm: boolean }; geometry: BufferGeometry }

async function loadScan(base: string, spec: ScanSpec): Promise<LoadedScan> {
  const gltf = await new GLTFLoader().loadAsync(`${base}${spec.file}/${spec.file}_2k.gltf`);
  let found: Mesh | null = null;
  gltf.scene.updateMatrixWorld(true);
  gltf.scene.traverse((o) => { const m = o as Mesh; if (m.isMesh && !found && (!spec.node || m.name === spec.node)) found = m; });
  const mesh = found as Mesh | null;
  if (!mesh) throw new Error(`Scan incomplet : ${spec.file}`);
  // Le tri des rotations est local : le scan tourne autour de son centre, puis se pose sur la planche.
  const g = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld);
  const scale = 4 * (spec.scale ?? 1);
  g.scale(scale, scale, scale);
  g.computeBoundingBox();
  const box = g.boundingBox!, mid = box.getCenter(new Vector3());
  g.translate(-mid.x, -mid.y, -mid.z);
  const m = new Matrix4().makeRotationY(spec.yaw ?? 0).multiply(new Matrix4().makeRotationX(spec.pitch ?? 0)).multiply(new Matrix4().makeRotationZ(spec.roll ?? 0));
  g.applyMatrix4(m);
  g.computeBoundingBox();
  g.translate(spec.at[0], spec.at[1] - g.boundingBox!.min.y, spec.at[2]);
  const mat = mesh.material as { map?: Texture | null; normalMap?: Texture | null; roughnessMap?: Texture | null; metalnessMap?: Texture | null };
  return { spec, geometry: g, maps: { color: mat.map ?? null, normal: mat.normalMap ?? null, rough: mat.roughnessMap ?? null, arm: mat.roughnessMap === mat.metalnessMap } };
}

// ============================================================================ matériaux
/** Réglages vivants des fruits (panneau) : uniforms, aucune recompilation. */
export interface FruitControls {
  /** Échelle du rayon de diffusion. */
  diffusion: number;
  /** Transmission par l'épaisseur. */
  translucency: number;
  /** Contre-jour : intensité relative et azimut (degrés). */
  backlight: number;
  backAzimuth: number;
  /** Diffusion active (comparaison avant/après). */
  enabled: boolean;
}
export const FRUIT_DEFAULTS: FruitControls = { diffusion: 1, translucency: 1, backlight: 3.2, backAzimuth: 160, enabled: true };

interface MaterialContext {
  env: T; envIntensity: T; amount: T; stage: SubsurfaceStage; field: ThicknessField; radius: T;
}

/** Part de lumière qui passe le pépin (ombre floue : le pépin est vu à travers la pulpe). Rayon `rd` vers l'intérieur. */
function seedLight(ro: T, rd: T, seed: T, blur: T, depth: T): T {
  const oc = seed.xyz.sub(ro);
  const along = dot(oc, rd).max(0);
  const miss = length(oc.sub(rd.mul(along)));
  // Sans pépin (rayon 0), rien n'est arrêté.
  const hit = smoothstep(seed.w.mul(blur.add(1)), seed.w.mul(float(1).sub(blur.mul(0.6))), miss).mul(step(1e-5, seed.w));
  return float(1).sub(hit.mul(depth));
}

function subsurfaceMaterial(C: MaterialContext, id: number, options: {
  roughness: number; ior?: number; coat?: number; coatRoughness?: number; sheen?: Color; sheenRoughness?: number; wrap?: number; pt: (m: OpenPBR, tex: (t: Texture, srgb: boolean) => unknown) => void;
  map?: Texture | null; normalMap?: Texture | null; roughnessMap?: Texture | null; side?: Side; seeds?: boolean; relief?: number;
  /** Part de la transmission (tiges presque opaques : 0,12). */
  through?: number;
  /** Intensité du reflet (peau de tige ou de feuille, mate). */
  specular?: number;
  /**
   * Couleur de la peau, multipliée par la variation de chaque grain (couleur des sommets). Absente : l'albédo du profil.
   * Le lancer de rayons reçoit la même (couleur de base) ; `ptSubsurface` : part de la diffusion sous la peau (1 par défaut).
   */
  skin?: RGB;
  ptSubsurface?: number;
  /** Couleur absolue par sommet (tiges, duvet, feuilles) : pas de peau. */
  plain?: boolean;
  /**
   * Pépins vus à travers la pulpe (0 à 1) : le rayon de vue, réfracté par la peau (n = 1,34), croise les pépins ;
   * la couleur s'assombrit en tache floue. Groseille et raisin blanc : on voit leurs pépins à contre-jour.
   */
  seen?: number;
  /**
   * Peau colorée par une texture (scans) : elle filtre la lumière transmise et le rebond, à transmission unité sur son
   * canal le plus clair. Une pomme rouge reste rouge en contre-jour au lieu de prendre la couleur crème de sa chair.
   */
  filter?: boolean;
}): SubsurfaceMaterial {
  const profile = FRUIT_PROFILES[id]!;
  const m = new SubsurfaceMaterial({
    color: 0xffffff, roughness: options.roughness, metalness: 0, ior: options.ior ?? 1.4, vertexColors: true,
    clearcoat: options.coat ?? 0, clearcoatRoughness: options.coatRoughness ?? 0.2,
    map: options.map ?? null, normalMap: options.normalMap ?? null, roughnessMap: options.roughnessMap ?? null,
    side: options.side ?? FrontSide, sheen: options.sheen ? 1 : 0, sheenRoughness: options.sheenRoughness ?? 0.6,
  });
  if (options.sheen) m.sheenColor = options.sheen;
  m.specularIntensity = options.specular ?? 1;
  const info = attribute('aFruit', 'vec4') as T, seedA = attribute('aSeedA', 'vec4') as T, seedB = attribute('aSeedB', 'vec4') as T;
  const ao = info.y;
  m.aoNode = ao;
  const skin = options.skin ?? profile.albedo;
  if (!options.plain) m.colorNode = (attribute('color', 'vec3') as T).mul(vec3(...skin)) as Node<'vec3'>;
  if (!options.plain && options.seen) {
    // Le groupe des fruits n'est que translaté : directions du monde et de la géométrie confondues.
    const view = refract(positionWorld.sub(cameraPosition).normalize(), normalWorld, float(1 / 1.34));
    const look = seedLight(positionGeometry, view, seedA, float(0.9), float(options.seen)).mul(seedLight(positionGeometry, view, seedB, float(0.9), float(options.seen)));
    m.colorNode = (m.colorNode as T).mul(look) as Node<'vec3'>;
  }
  const scale = C.stage.scale(id);
  const d = vec3(scale.x, scale.y, scale.z).mul(C.radius);
  const albedo = vec3(...profile.albedo);
  const seeds = options.seeds ? (dir: T): T => seedLight(positionGeometry, dir, seedA, float(0.55), float(0.7)).mul(seedLight(positionGeometry, dir, seedB, float(0.55), float(0.7))) : undefined;
  const surface = subsurfaceAlbedo();
  const filter = options.filter ? surface.div(max(surface.r, max(surface.g, surface.b))) as T : vec3(1);
  const amount = C.amount.mul(options.through ?? 1);
  const direct = transmittedLight(C.field.lights, d, albedo, amount, float(options.wrap ?? 0.3), float(0.6 * MM), info.z.mul(1.2), seeds).mul(filter);
  // Lumière d'ambiance venue de la face opposée, à travers le fruit (rayon `gather` de la note PRMan, version forme fermée).
  const t = info.z.div(d);
  const backEnv = pmremTexture(C.env, normalWorld.negate(), float(1)).rgb.mul(C.envIntensity);
  const through = (t.negate() as T).exp().add((t.div(-3) as T).exp().mul(3)).mul(0.25).mul(albedo).mul(filter).mul(backEnv).mul(ao).mul(amount);
  // Rebond coloré entre fruits serrés : là où le ciel est masqué, la lumière vient des fruits voisins.
  const bounce = (options.filter ? surface : albedo).mul(float(1).sub(ao)).mul(pmremTexture(C.env, normalWorld, float(1)).rgb).mul(C.envIntensity).mul(0.35);
  m.extraDiffuseNode = direct.add(through).add(bounce) as Node<'vec3'>;
  m.userData.sssOutput = subsurfaceOutput(id, info.x);
  if (options.relief) {
    const grain = filteredNoise(positionGeometry.mul(620).add(info.x.mul(91)));
    m.normalNode = reliefNormal(grain.mul(options.relief));
  }
  m.userData.subsurfaceLook = (o: OpenPBR, tex: (t: Texture, srgb: boolean) => unknown): void => {
    o.baseColor = options.plain ? [1, 1, 1] : [...skin];
    o.subsurfaceWeight = options.ptSubsurface ?? 1;
    o.subsurfaceColor = [...profile.albedo];
    const k = (C.radius.value as number) * MM, top = Math.max(...profile.mfp);
    o.subsurfaceRadius = top * k;
    o.subsurfaceRadiusScale = [profile.mfp[0] / top, profile.mfp[1] / top, profile.mfp[2] / top];
    o.specularRoughness = options.roughness;
    o.specularIor = options.ior ?? 1.4;
    options.pt(o, tex);
  };
  return m;
}

/** Peau de raisin : cire presque lisse, pruine en plaques (voile bleuté, fuzz), frottée par endroits. */
function grapeSkin(m: SubsurfaceMaterial, bloom: Color, amount: number): void {
  const info = attribute('aFruit', 'vec4') as T;
  const q = positionGeometry.mul(26).add(info.x.mul(53));
  const patches = smoothstep(-0.55, 0.12, mx_noise_float(q).add(mx_noise_float(q.mul(3.3)).mul(0.35)));
  const fine = mx_noise_float(positionGeometry.mul(240).add(info.x.mul(17))).mul(0.5).add(0.5);
  const dust = patches.mul(fine.mul(0.35).add(0.65)).mul(amount);
  m.sheenNode = vec3(bloom.r, bloom.g, bloom.b).mul(dust);
  m.roughnessNode = mix(float(m.roughness), float(0.62), dust);
  const end = smoothstep(0.985, 0.996, uv().y);
  const skin = mix(m.colorNode as T, vec3(bloom.r, bloom.g, bloom.b).mul(0.52), dust.mul(0.8));
  m.colorNode = mix(skin, vec3(0.06, 0.04, 0.02), end) as Node<'vec3'>;
}

/** Stries claires des méridiens d'une groseille. */
function currantSkin(m: SubsurfaceMaterial): void {
  const info = attribute('aFruit', 'vec4') as T, u = uv().x.mul(11).add(info.x.mul(3));
  const line = smoothstep(0.42, 0.5, abs(u.fract().sub(0.5)));
  m.colorNode = mix(m.colorNode as T, vec3(0.93, 0.48, 0.34), line.mul(0.2)) as Node<'vec3'>;
}

// ============================================================================ scène
const SCANS: Record<string, ScanSpec> = {
  apple: { file: 'food_apple_01', at: [0, 0, 0], profile: P.apple, tint: [1, 1, 1] },
  // Le scan du citron et ceux des poires sont photographiés ternes (moutarde, kaki) : on rend au citron son jaune.
  pearA: { file: 'food_pears_asian_01', node: 'food_pears_asian_01_c', at: [0, 0, 0], profile: P.peel, tint: [1.12, 1.08, 0.82], scale: 1.5 },
  pearB: { file: 'food_pears_asian_01', node: 'food_pears_asian_01_e', at: [0, 0, 0], profile: P.peel, tint: [1.12, 1.08, 0.82], scale: 1.5 },
  lemon: { file: 'lemon', at: [0, 0, 0], profile: P.peel, tint: [1.18, 1.14, 0.62], pitch: 1.3 },
  lime: { file: 'food_lime_01', at: [0, 0, 0], profile: P.peel, tint: [1, 1, 1], pitch: 1.5, scale: 0.92 },
  lychee: { file: 'food_lychee_01', at: [0, 0, 0], profile: P.peel, tint: [1, 1, 1] },
};

interface Layout {
  board: number;
  bunches: { crown: readonly [number, number, number]; axis: readonly [number, number, number]; length: number; radius: number; count: number; white: boolean }[];
  raspberries: { at: readonly [number, number, number]; dir: readonly [number, number, number]; scale: number }[];
  sprigs: { from: readonly [number, number, number]; to: readonly [number, number, number]; count: number }[];
  leaves: { at: readonly [number, number, number]; R: number; yaw: number; tilt: number }[];
  scans: { key: keyof typeof SCANS; at: readonly [number, number, number]; yaw?: number; pitch?: number; roll?: number; scale?: number }[];
  orbit: number; height: number; focus: number;
}

const BERRIES = [
  { at: [-0.015, 0.033, 0.02], dir: [0.3, 0.1, 1], scale: 1 }, { at: [0.09, 0.032, -0.04], dir: [-0.5, 0.1, 0.8], scale: 0.96 }, { at: [-0.11, 0.035, -0.05], dir: [0.4, -0.2, -0.8], scale: 1.05 },
  { at: [0.04, 0.042, 0.11], dir: [-0.2, 1, -0.2], scale: 0.92 }, { at: [-0.09, 0.033, 0.09], dir: [-0.8, 0.15, 0.5], scale: 1 }, { at: [0.15, 0.032, 0.07], dir: [0.9, 0.05, 0.3], scale: 0.95 },
  { at: [0.0, 0.1, 0.0], dir: [0.1, 0.6, 0.7], scale: 0.98 }, { at: [-0.05, 0.032, -0.15], dir: [-0.3, 0.05, -1], scale: 0.9 },
] as const;

const LAYOUTS: Record<StudioFruitId, Layout> = {
  'fruit-nature-morte': {
    board: 1.3, orbit: 3.4, height: 0.5, focus: 3.4,
    bunches: [
      { crown: [-1.0, 0, -0.32], axis: [1, 0, 0.22], length: 0.84, radius: 0.2, count: 78, white: false },
      { crown: [0.98, 0, -0.38], axis: [-1, 0, 0.3], length: 0.76, radius: 0.18, count: 64, white: true },
    ],
    raspberries: BERRIES.slice(0, 7).map((b) => ({ at: [b.at[0] - 0.1, b.at[1], b.at[2] + 0.34], dir: b.dir, scale: b.scale })),
    sprigs: [{ from: [0.22, 0.02, 0.32], to: [0.78, 0.02, 0.46], count: 12 }, { from: [0.32, 0.02, 0.5], to: [0.72, 0.02, 0.2], count: 10 }],
    leaves: [{ at: [-0.55, 0.01, -0.02], R: 0.5, yaw: 0.9, tilt: 0.04 }, { at: [0.2, 0.012, -0.34], R: 0.42, yaw: -1.2, tilt: 0.1 }],
    scans: [
      { key: 'apple', at: [-0.82, 0, 0.3], yaw: 0.8, pitch: 0.2 }, { key: 'pearA', at: [0.72, 0, 0.3], yaw: 2, pitch: 1.2 }, { key: 'lemon', at: [-0.42, 0, 0.5], yaw: 1 },
      { key: 'lychee', at: [0.13, 0, 0.14], yaw: 0.5 },
    ],
  },
  'fruit-raisin-blanc': {
    board: 1, orbit: 1.7, height: 0.34, focus: 1.7, raspberries: [], sprigs: [], scans: [], leaves: [{ at: [-0.05, 0.012, 0.05], R: 0.46, yaw: 0.4, tilt: 0.05 }],
    bunches: [{ crown: [-0.42, 0, -0.08], axis: [1, 0, 0.15], length: 0.84, radius: 0.2, count: 84, white: true }],
  },
  'fruit-raisin-noir': {
    board: 1, orbit: 1.7, height: 0.34, focus: 1.7, raspberries: [], sprigs: [], scans: [], leaves: [{ at: [-0.1, 0.012, 0.06], R: 0.46, yaw: 2.6, tilt: 0.05 }],
    bunches: [{ crown: [-0.42, 0, -0.08], axis: [1, 0, 0.15], length: 0.84, radius: 0.2, count: 84, white: false }],
  },
  'fruit-framboises': {
    board: 0.62, orbit: 0.92, height: 0.14, focus: 0.92, bunches: [], sprigs: [], scans: [], leaves: [],
    raspberries: BERRIES.map((b) => ({ at: [b.at[0], b.at[1], b.at[2]], dir: b.dir, scale: b.scale })),
  },
  'fruit-groseilles': {
    board: 0.62, orbit: 1.05, height: 0.1, focus: 1.05, bunches: [], raspberries: [], scans: [], leaves: [],
    sprigs: [{ from: [-0.3, 0.02, -0.08], to: [0.28, 0.02, 0.06], count: 15 }, { from: [-0.24, 0.02, 0.16], to: [0.3, 0.02, -0.14], count: 13 }],
  },
  'fruit-scans': {
    board: 0.9, orbit: 1.9, height: 0.26, focus: 1.9, bunches: [], raspberries: [], sprigs: [], leaves: [],
    scans: [
      { key: 'apple', at: [-0.24, 0, -0.08], yaw: 0.6 }, { key: 'pearA', at: [0.2, 0, -0.16], yaw: 2, pitch: 1.2 }, { key: 'pearB', at: [0.46, 0, 0.02], yaw: 4, pitch: 0.2 },
      { key: 'lemon', at: [-0.52, 0, 0.14], yaw: 1 }, { key: 'lime', at: [0.08, 0, 0.2], yaw: 1 }, { key: 'lychee', at: [-0.15, 0, 0.3], yaw: 0.5 },
    ],
  },
};

/** Scène de fruits prête à poser : `attach` crée les matériaux (l'environnement du studio est alors connu). */
export interface FruitScene {
  readonly id: StudioFruitId;
  readonly group: Group;
  readonly stage: SubsurfaceStage;
  readonly back: DirectionalLight;
  readonly controls: FruitControls;
  readonly orbit: number;
  readonly height: number;
  /** Hauteur du dessus de la planche (y du groupe au-dessus du socle). */
  readonly boardTop: number;
  /** Nombre de triangles et durée du calcul d'occlusion (ms), pour le bilan. */
  readonly stats: { triangles: number; bakeMs: number };
  attach(env: Texture, key: DirectionalLight, keyEnvIntensity: () => number): void;
  apply(): void;
  update(renderer: WebGPURenderer): void;
  dispose(): void;
}

export async function createFruitScene(id: StudioFruitId, base = 'fruits/'): Promise<FruitScene> {
  const L = LAYOUTS[id], rng = mulberry(id.length * 7919 + 13);
  const parts = {
    black: new Part(), white: new Part(), drupe: new Part(), currant: new Part(), stem: new Part(), hair: new Part(), leaf: new Part(),
  };
  const blockers: Blocker[] = [];
  const V = (a: readonly [number, number, number]): Vector3 => new Vector3(a[0], a[1], a[2]);
  for (const b of L.bunches) grapeBunch({
    crown: V(b.crown), axis: V(b.axis), length: b.length, radius: b.radius, count: b.count, berry: 9.6 * MM, part: b.white ? parts.white : parts.black, stems: parts.stem,
    color: b.white ? new Color(0.56, 0.58, 0.26) : new Color(0.05, 0.022, 0.07), blockers, rng, seeds: true,
  });
  for (const r of L.raspberries) raspberry(parts.drupe, parts.hair, blockers, rng, V(r.at), V(r.dir), r.scale);
  for (const s of L.sprigs) currants(parts.currant, parts.stem, blockers, rng, V(s.from), V(s.to), s.count);
  for (const l of L.leaves) vineLeaf(parts.leaf, parts.stem, rng, V(l.at), l.R, l.yaw, l.tilt);

  const boardScan = await loadScan(base, { file: 'wooden_cutting_board', at: [0, 0, 0], profile: P.plant, tint: [1, 1, 1], scale: L.board });
  boardScan.geometry.computeBoundingBox();
  const boardTop = boardScan.geometry.boundingBox!.max.y;
  const scans = await Promise.all(L.scans.map(async (s) => {
    const spec = SCANS[s.key]!;
    const full: ScanSpec = { ...spec, at: s.at, yaw: s.yaw ?? spec.yaw ?? 0, pitch: s.pitch ?? spec.pitch ?? 0, roll: s.roll ?? 0, scale: s.scale ?? spec.scale ?? 1 };
    return loadScan(base, full);
  }));
  const scanParts = scans.map((s) => {
    const part = new Part();
    s.geometry.computeBoundingSphere();
    s.geometry.computeBoundingBox();
    const size = s.geometry.boundingBox!.getSize(new Vector3()), R = (size.x + size.y + size.z) / 6;
    const owner = blockers.length;
    blockers.push({ c: s.geometry.boundingSphere!.center.clone(), r: R, owner });
    part.mesh(s.geometry, { hash: rng(), color: new Color(...s.spec.tint), thickness: 1.5 * R, owner });
    return part;
  });
  const t0 = performance.now();
  // Le duvet n'a pas d'ombre propre à cette échelle : le compter triplerait le calcul.
  bakeOcclusion([...Object.values(parts).filter((p) => p !== parts.hair), ...scanParts], blockers, 0);
  const bakeMs = performance.now() - t0;

  // Cadre des cartes d'épaisseur : sphère englobante des fruits, hors planche.
  const all = [...Object.values(parts), ...scanParts].filter((p) => p.count > 0);
  const bounds = new Vector3(), lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity), v = new Vector3();
  for (const p of all) for (let i = 0; i < p.count; i += 7) { v.fromArray(p.pos, i * 3); lo.min(v); hi.max(v); }
  bounds.copy(lo).add(hi).multiplyScalar(0.5);
  const radius = lo.distanceTo(hi) / 2 + 0.03;

  const group = new Group();
  group.name = 'fruits';
  group.position.y = SOCLE_TOP + boardTop;
  const stage = new SubsurfaceStage(FRUIT_PROFILES, MM);
  const field = new ThicknessField(bounds.clone().add(new Vector3(0, group.position.y, 0)), radius, 2);
  const back = new DirectionalLight(0xfff0dc, 1);
  back.name = 'fruits-contre-jour';
  back.castShadow = true;
  back.shadow.mapSize.set(2048, 2048);
  back.shadow.autoUpdate = false;
  back.shadow.camera.near = 1; back.shadow.camera.far = 14;
  const span = Math.max(1, radius * 1.3);
  back.shadow.camera.left = -span; back.shadow.camera.right = span; back.shadow.camera.top = span; back.shadow.camera.bottom = -span;
  back.shadow.bias = -0.0004; back.shadow.normalBias = 0.003;
  back.target.position.set(bounds.x, bounds.y + group.position.y, bounds.z);
  field.lights[1]!.light = back;

  const controls: FruitControls = { ...FRUIT_DEFAULTS };
  const amount = uniform(controls.translucency), radiusU = uniform(controls.diffusion), envIntensity = uniform(1);
  const materials: (SubsurfaceMaterial | MeshPhysicalNodeMaterial)[] = [];
  const geometries: BufferGeometry[] = [];
  const textures: Texture[] = [];
  const add = (part: Part, material: SubsurfaceMaterial | MeshPhysicalNodeMaterial, name: string, shadow = true): void => {
    if (!part.count) return;
    const g = part.geometry();
    geometries.push(g);
    materials.push(material);
    const mesh = new Mesh(g, material);
    mesh.name = name;
    mesh.castShadow = shadow; mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    group.add(mesh);
    if (shadow) field.add(g.clone().translate(0, group.position.y, 0));
  };

  let environmentLevel = (): number => 1;
  const scene: FruitScene = {
    id, group, stage, back, controls, orbit: L.orbit, height: L.height, boardTop,
    stats: { triangles: all.reduce((n, p) => n + p.idx.length / 3, 0), bakeMs },
    attach(env, key, keyEnvIntensity) {
      field.lights[0]!.light = key;
      const C: MaterialContext = { env, envIntensity, amount, stage, field, radius: radiusU };
      const grape = (profile: number, bloom: Color, dust: number, rough: number, skin?: RGB): SubsurfaceMaterial => {
        const m = subsurfaceMaterial(C, profile, {
          roughness: rough, coat: 0.1, coatRoughness: 0.4, sheen: bloom, sheenRoughness: 0.55, seeds: true, relief: 0.000012,
          // Peau noire opaque : pépins invisibles ; raisin blanc : visibles à travers la pulpe.
          seen: skin ? 0 : 0.4,
          ...(skin ? { skin, ptSubsurface: 0.55 } : {}),
          pt: (o) => { o.coatWeight = 0.1; o.coatRoughness = 0.4; o.fuzzWeight = dust; o.fuzzColor = [bloom.r, bloom.g, bloom.b]; o.fuzzRoughness = 0.55; },
        });
        grapeSkin(m, bloom, dust);
        return m;
      };
      // Raisin noir : peau d'anthocyanes presque noire sur une pulpe claire ; la lumière qui la traverse ressort rubis.
      add(parts.black, grape(P.black, new Color(0.3, 0.34, 0.5), 0.95, 0.3, [0.05, 0.022, 0.07]), 'raisin-noir');
      add(parts.white, grape(P.white, new Color(0.7, 0.7, 0.56), 0.4, 0.26), 'raisin-blanc');
      add(parts.drupe, subsurfaceMaterial(C, P.raspberry, {
        roughness: 0.42, coat: 0.15, coatRoughness: 0.35, sheen: new Color(0.6, 0.32, 0.34), sheenRoughness: 0.7, seeds: true, relief: 0.00002,
        pt: (o) => { o.coatWeight = 0.15; o.coatRoughness = 0.35; o.fuzzWeight = 0.5; o.fuzzColor = [0.6, 0.32, 0.34]; o.fuzzRoughness = 0.7; },
      }), 'framboises');
      const cur = subsurfaceMaterial(C, P.currant, {
        // Peau fine et presque transparente : peu de diffus en surface, la couleur vient de la pulpe éclairée.
        // through 0,5 : réglé sur Mutracer (gros plan, 256 spp) ; la forme fermée surestime la sortie d'un grain de 1 cm.
        roughness: 0.2, coat: 0.7, coatRoughness: 0.1, seeds: true, seen: 0.55, through: 0.5, skin: [0.4, 0.016, 0.022], ptSubsurface: 0.7, pt: (o) => { o.coatWeight = 0.7; o.coatRoughness = 0.1; },
      });
      currantSkin(cur);
      add(parts.currant, cur, 'groseilles');
      add(parts.stem, subsurfaceMaterial(C, P.plant, { roughness: 0.62, relief: 0.00004, through: 0.12, specular: 0.35, plain: true, ptSubsurface: 0.2, pt: () => {} }), 'tiges');
      add(parts.hair, subsurfaceMaterial(C, P.raspberry, { roughness: 0.5, plain: true, ptSubsurface: 0.3, pt: () => {} }), 'duvet', false);
      if (parts.leaf.count) {
        const map = leafTexture();
        textures.push(map);
        const m = subsurfaceMaterial(C, P.plant, {
          roughness: 0.58, wrap: 1, side: DoubleSide, map, specular: 0.5, plain: true, ptSubsurface: 0.45,
          // Feuille : paroi mince (OpenPBR thin-walled) : la diffusion devient une transmission diffuse des deux côtés.
          pt: (o, tex) => { o.map = tex(map, true) as never; o.doubleSided = true; o.geometryThinWalled = true; },
        });
        add(parts.leaf, m, 'feuilles');
      }
      for (const [i, s] of scans.entries()) {
        const { color, normal, rough } = s.maps;
        for (const t of [color, normal, rough]) if (t) textures.push(t);
        add(scanParts[i]!, subsurfaceMaterial(C, s.spec.profile, {
          roughness: 1, coat: 0.15, coatRoughness: 0.25, map: color, normalMap: normal, roughnessMap: rough, plain: true, ptSubsurface: 0.5, filter: true,
          pt: (o, tex) => {
            if (color) o.map = tex(color, true) as never;
            if (normal) o.normalMap = tex(normal, false) as never;
            if (rough) { o.roughnessMap = tex(rough, false) as never; o.specularRoughness = 1; }
            o.coatWeight = 0.15; o.coatRoughness = 0.25;
          },
        }), s.spec.file);
      }
      // Planche : matière ordinaire, posée sous le groupe des fruits (sans diffusion).
      const boardMat = new MeshPhysicalNodeMaterial({
        map: boardScan.maps.color, normalMap: boardScan.maps.normal, roughnessMap: boardScan.maps.rough, roughness: 1, metalness: 0, metalnessMap: null,
      });
      for (const t of Object.values(boardScan.maps)) if (t && typeof t === 'object') textures.push(t);
      boardMat.userData.subsurfaceLook = (o: OpenPBR, tex: (t: Texture, srgb: boolean) => unknown): void => {
        if (boardScan.maps.color) o.map = tex(boardScan.maps.color, true) as never;
        if (boardScan.maps.normal) o.normalMap = tex(boardScan.maps.normal, false) as never;
        if (boardScan.maps.rough) o.roughnessMap = tex(boardScan.maps.rough, false) as never;
        o.specularRoughness = 1;
      };
      const board = new Mesh(boardScan.geometry, boardMat);
      board.name = 'planche';
      board.position.y = -boardTop;
      board.castShadow = true; board.receiveShadow = true;
      group.add(board);
      materials.push(boardMat);
      geometries.push(boardScan.geometry);
      environmentLevel = keyEnvIntensity;
      scene.apply();
    },
    apply() {
      const c = controls;
      stage.enabled.value = c.enabled ? 1 : 0;
      stage.radius.value = c.diffusion;
      radiusU.value = c.diffusion;
      amount.value = c.enabled ? c.translucency : 0;
      back.intensity = c.backlight;
      const a = c.backAzimuth * Math.PI / 180, el = 0.34;
      back.position.set(Math.cos(el) * Math.sin(a), Math.sin(el), Math.cos(el) * Math.cos(a)).multiplyScalar(6).add(back.target.position);
      back.updateMatrixWorld();
      back.shadow.needsUpdate = true;
    },
    update(renderer) {
      envIntensity.value = environmentLevel();
      field.update(renderer);
    },
    dispose() {
      field.dispose();
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
      for (const t of textures) t.dispose();
    },
  };
  return scene;
}
