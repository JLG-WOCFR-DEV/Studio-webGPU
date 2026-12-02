// Fruits de la démonstration de diffusion sous la surface (catégorie « Fruits » du Studio).
//
// Raisins, framboises, groseilles et feuilles de vigne sont générés ici : il n'existe pas de scan libre de ces fruits, et
// la génération donne ce qu'un scan ne donne pas, les pépins dans le grain et les fruits composés d'ellipsoïdes (une drupe
// de framboise, un grain de raisin), ce qui permet de calculer leur occlusion en quelques millisecondes.
// Pomme, poires, citron, citron vert, litchi et planche sont des scans Poly Haven (CC0, assets/fruits/).
//
// Échelle du studio : 1 unité = 250 mm. Les fruits sont dans le repère de `group`, dessus de la planche à y = 0.
import { BufferAttribute, BufferGeometry, CanvasTexture, CatmullRomCurve3, Color, DirectionalLight, DoubleSide, FrontSide, Group, Matrix4, Mesh, MeshPhysicalNodeMaterial, Quaternion, Raycaster, RepeatWrapping, SRGBColorSpace, Vector3, type Node, type Side, type Texture, type WebGPURenderer } from 'three/webgpu';
import { normalView, normalViewGeometry, abs, attribute, cameraPosition, dot, float, fwidth, length, materialColor, max, min, mix, mx_worley_noise_float, texture, positionWorld, refract, mx_noise_float, normalWorld, pmremTexture, positionGeometry, smoothstep, step, uniform, uv, vec3 } from 'three/tsl';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import {
  SubsurfaceMaterial, SubsurfaceStage, ThicknessField, subsurfaceAlbedo, subsurfaceOutput, transmittedLight, type RGB, type SubsurfaceProfile,
} from '../render/subsurface.js';
import { filteredNoise, reliefNormal, specularAA } from './material-detail.js';
import { SOCLE_TOP } from './stage.js';
import { wetSkin } from './fruitWet.js';
import type { OpenPBR } from './pathtracer.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
type T = any;

/** Unités de scène par mm réel. */
const MM = 1 / 250;
const TAU = Math.PI * 2;

export type StudioFruitId = 'fruit-nature-morte' | 'fruit-raisin-noir' | 'fruit-raisin-blanc' | 'fruit-framboises' | 'fruit-groseilles' | 'fruit-scans'
  | 'fruit-agrumes' | 'fruit-physalis' | 'fruit-maquereau' | 'fruit-raisin-rose' | 'fruit-orange';
export const FRUIT_OBJECTS: readonly { id: StudioFruitId; label: string }[] = [
  { id: 'fruit-nature-morte', label: 'Nature morte' },
  { id: 'fruit-raisin-blanc', label: 'Raisin blanc' },
  { id: 'fruit-raisin-noir', label: 'Raisin noir' },
  { id: 'fruit-raisin-rose', label: 'Raisin rosé' },
  { id: 'fruit-framboises', label: 'Framboises' },
  { id: 'fruit-groseilles', label: 'Groseilles' },
  { id: 'fruit-agrumes', label: 'Tranches d’agrumes' },
  { id: 'fruit-physalis', label: 'Physalis' },
  { id: 'fruit-maquereau', label: 'Groseilles à maquereau' },
  { id: 'fruit-scans', label: 'Scans (pomme, poires, agrumes, litchi)' },
  { id: 'fruit-orange', label: 'Orange à éplucher' },
];

/**
 * Profils de diffusion, en albédo et libre parcours (mm), les paramètres de la note PRMan et d'OpenPBR. La pomme
 * vient de Jensen 2001 (σa, σ′s → 1/σtr). Il n'existe pas de mesure publiée pour les autres : valeurs estimées, à
 * juger sur des photos et contre le lancer de rayons.
 */
export const FRUIT_PROFILES: readonly SubsurfaceProfile[] = [
  { name: 'raisin noir', albedo: [0.46, 0.05, 0.16], mfp: [2.6, 0.7, 1.0] },
  // Lueur vert-citron en contre-jour (photo) : le vert passe mieux que le rouge sur deux centimètres de pulpe.
  { name: 'raisin blanc', albedo: [0.64, 0.78, 0.3], mfp: [6.5, 7.5, 2.2] },
  { name: 'framboise', albedo: [0.66, 0.06, 0.12], mfp: [2.8, 0.5, 0.7] },
  { name: 'groseille', albedo: [0.86, 0.08, 0.12], mfp: [4.2, 0.6, 0.5] },
  { name: 'pomme', albedo: [0.82, 0.76, 0.4], mfp: [6.96, 6.6, 1.89] },
  { name: 'agrume, poire', albedo: [0.82, 0.72, 0.32], mfp: [3.2, 2.6, 1.2] },
  { name: 'végétal', albedo: [0.4, 0.68, 0.12], mfp: [0.9, 1.4, 0.45] },
  // Pulpe d'agrume : vésicules de jus presque claires, la couleur vient du pigment (filtre de la peau, `filter`).
  { name: 'pulpe d’agrume', albedo: [0.92, 0.84, 0.58], mfp: [7, 5.6, 2.6] },
  { name: 'groseille à maquereau', albedo: [0.62, 0.8, 0.34], mfp: [5.5, 6.2, 2] },
  { name: 'physalis', albedo: [0.9, 0.52, 0.1], mfp: [5, 2.4, 0.8] },
  // Calice du physalis : papier sec, paroi mince, nervures.
  { name: 'calice', albedo: [0.8, 0.5, 0.2], mfp: [1.2, 0.8, 0.4] },
  // Raisin rosé (type Red Globe) : pulpe claire rosée, peau marbrée de rouge sur fond jaune-vert.
  { name: 'raisin rosé', albedo: [0.78, 0.42, 0.38], mfp: [5.5, 3.4, 2.4] },
];
const P = { black: 0, white: 1, raspberry: 2, currant: 3, apple: 4, peel: 5, plant: 6, citrus: 7, gooseberry: 8, physalis: 9, husk: 10, rose: 11 } as const;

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
/** Plan de contact, exprimé par rapport au centre de la drupe. */
interface BerryContact { normal: Vector3; distance: number }
/** Volume vu par l'occlusion : sphère éventuellement tronquée par ses voisins. */
interface Blocker { c: Vector3; r: number; owner: number; contacts?: BerryContact[] }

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
  bentNormals: Float32Array | null = null;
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

  /** Fibre couchée, en ruban effilé à deux segments. */
  fibre(root: Vector3, bend: Vector3, tip: Vector3, side: Vector3, normal: Vector3, color: Color): void {
    const base = this.count, o = { hash: 0, color, thickness: 0 };
    this.vertex(root.clone().sub(side), normal, 0, 0, color, o);
    this.vertex(root.clone().add(side), normal, 1, 0, color, o);
    this.vertex(bend.clone().addScaledVector(side, -0.62), normal, 0, 0.55, color, o);
    this.vertex(bend.clone().addScaledVector(side, 0.62), normal, 1, 0.55, color, o);
    this.vertex(tip, normal, 0.5, 1, color, o);
    this.idx.push(base, base + 1, base + 2, base + 1, base + 3, base + 2, base + 2, base + 3, base + 4);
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
    if (this.bentNormals) g.setAttribute('aBentNormal', new BufferAttribute(this.bentNormals, 3));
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
  const mean = dirs.reduce((sum, dir) => sum.add(dir), new Vector3()).divideScalar(rays);
  const visibleDirections = new Vector3(), bent = new Vector3();
  for (const part of parts) for (let v = 0; v < part.count; v++) {
    p.fromArray(part.pos, v * 3); n.fromArray(part.nor, v * 3);
    const owner = part.info[v * 4 + 3]!;
    const near = grid.get(key(Math.floor(p.x / cell), Math.floor(p.y / cell), Math.floor(p.z / cell)));
    q.setFromUnitVectors(up, n);
    let open = 0;
    if (part.bentNormals) visibleDirections.set(0, 0, 0);
    for (const dir of dirs) {
      d.copy(dir).applyQuaternion(q);
      let hit = d.y < -1e-4 && p.y > floor && (p.y - floor) / -d.y < reach * 3;
      if (!hit && near) for (const b of near) {
        if (b.owner === owner) continue;
        oc.copy(p).sub(b.c);
        const bq = oc.dot(d), c = oc.lengthSq() - b.r * b.r, disc = bq * bq - c;
        if (disc <= 0 || (bq >= 0 && c >= 0)) continue;
        const root = Math.sqrt(disc);
        let start = Math.max(0, -bq - root), end = Math.min(reach, -bq + root);
        // Un rayon qui entre dans la sphère peut passer par une partie aplatie, hors de la drupe.
        if (b.contacts) for (const { normal, distance } of b.contacts) {
          if (start >= end) break;
          const offset = distance - normal.dot(oc), slope = normal.dot(d);
          if (slope > 1e-6) end = Math.min(end, offset / slope);
          else if (slope < -1e-6) start = Math.max(start, offset / slope);
          else if (offset < 0) end = -1;
        }
        if (end > start) { hit = true; break; }
      }
      if (!hit) {
        open++;
        if (part.bentNormals) visibleDirections.add(d);
      }
    }
    part.info[v * 4 + 1] = open / rays;
    if (part.bentNormals) {
      // Retire le biais de l'échantillonnage fini. Un sommet complètement dégagé garde sa normale.
      if (open > 0 && open < rays) {
        bent.copy(mean).applyQuaternion(q);
        visibleDirections.addScaledVector(bent, -open).addScaledVector(n, 2 * open / 3).normalize();
      } else visibleDirections.copy(n);
      visibleDirections.toArray(part.bentNormals, v * 3);
    }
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

interface RaspberryDetail {
  rounded: boolean;
  macro: boolean;
  microfibres?: Part;
  fineFuzz: boolean;
  grazingFuzz: boolean;
}

/** Framboise : drupes sur une spirale de Fibonacci autour d'un réceptacle creux, ouverture vers `dir`. */
function raspberry(part: Part, hairs: Part, blockers: Blocker[], rng: () => number, center: Vector3, dir: Vector3, scale: number,
  { rounded, macro, microfibres, fineFuzz, grazingFuzz }: RaspberryDetail): void {
  const axis = dir.clone().normalize(), q = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), axis);
  const H = 21 * MM * scale, W = 9.2 * MM * scale;
  /** Rayon du corps pour s ∈ [0, 1] (0 : sommet, 1 : ouverture). */
  const body = (s: number): number => W * Math.sin(Math.PI * (0.03 + 0.8 * s)) ** 0.62 * (rounded ? 1 + 0.17 * smooth(0.57, 1, s) : 1);
  const yOf = (s: number): number => H * (s - 0.5);
  const shell = new Color(0.34, 0.03, 0.06);
  const ownerCore = blockers.length;
  blockers.push(rounded
    ? { c: center.clone().addScaledVector(axis, -0.19 * H), r: W * 0.62, owner: ownerCore }
    : { c: center.clone(), r: W * 0.8, owner: ownerCore });
  const hash = rng(), local = new Vector3();
  // Un profil continu referme le fruit sous la cavité et arrondit la lèvre à l'ouverture.
  const profile = rounded ? new CatmullRomCurve3([
    [0, -0.57], [0.22, -0.55], [0.47, -0.42], [0.68, -0.20], [0.79, 0.09],
    [0.77, 0.29], [0.67, 0.36], [0.60, 0.39], [0.53, 0.36], [0.43, 0.23], [0.28, 0.05], [0.13, 0.00], [0, -0.01],
  ].map(([r, y]) => new Vector3(r! * W, y! * H, 0))) : null;
  const innerSkin = rounded ? new Color(0.52, 0.25, 0.22) : new Color(0.66, 0.34, 0.3);
  const rim = (a: number): number => 1 + 0.07 * Math.sin(a * 3 + hash * TAU) + 0.035 * Math.sin(a * 2 - hash * TAU);
  const profilePoint = new Vector3();
  part.grid(30, rounded ? 38 : 26, (u, v, out) => {
    // Le profil commence sous le fruit et remonte : inverser l'azimut oriente la paroi vers l'extérieur.
    const ph = (profile ? -u : u) * TAU;
    if (profile) {
      profile.getPoint(v, profilePoint);
      const lip = smooth(0.36, 0.59, v) * (1 - smooth(0.66, 0.92, v));
      const ridge = Math.cos(9 * ph + 0.8 * Math.sin(3 * ph + hash * TAU));
      const r = profilePoint.x * (rim(ph) + lip * 0.042 * ridge);
      const y = profilePoint.y + lip * 0.42 * MM * scale * (ridge + 0.6 * Math.sin(4 * ph - hash * TAU));
      local.set(r * Math.cos(ph), y, r * Math.sin(ph));
    } else {
      const inner = v > 0.5, s = inner ? 1.02 - (v - 0.5) * 1.5 : v * 2.04;
      const r = body(Math.min(1, s)) * (inner ? 0.42 : 0.74);
      local.set(r * Math.cos(ph), yOf(s), r * Math.sin(ph));
    }
    out.copy(local).applyQuaternion(q).add(center);
  }, null, { hash, color: (_, v) => (v > (rounded ? 0.64 : 0.5) ? innerSkin : shell), thickness: 3 * MM,
    ...(rounded ? { owner: ownerCore } : {}) });
  const N = Math.round(82 * scale * scale);
  const fibreRandom = mulberry(98231);
  const fibreColor = new Color(0.56, 0.35, 0.35);
  const drupes = Array.from({ length: N }, (_, i) => {
    const s = Math.min(0.97, ((i + 0.5) / N) ** 0.92), a = i * 2.39996323 + rng() * 0.25;
    const rb = body(s);
    const R = (3.1 + rng() * 0.7) * MM * (0.72 + 0.4 * Math.min(1, rb / W)) * scale;
    const radius = rb * 0.94 * (rounded ? rim(a) : 1);
    const y = yOf(s) + (rounded ? 0.8 * MM * scale * smooth(0.58, 1, s) * Math.sin(a * 3 - hash * TAU) : 0);
    const pos = new Vector3(radius * Math.cos(a), y, radius * Math.sin(a));
    const ds = 0.02;
    const slope = new Vector3(0, H * ds * 2, 0).add(new Vector3((body(s + ds) - body(s - ds)) * Math.cos(a), 0, (body(s + ds) - body(s - ds)) * Math.sin(a)));
    const tangent = new Vector3(-Math.sin(a), 0, Math.cos(a));
    const out = new Vector3().crossVectors(slope, tangent).normalize();
    if (out.dot(new Vector3(pos.x, 0, pos.z)) < 0 && s > 0.08) out.negate();
    if (s < 0.08) out.set(pos.x / W, -1, pos.z / W).normalize();
    const w = pos.clone().applyQuaternion(q).add(center), n = out.clone().applyQuaternion(q);
    const qd = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), n);
    const owner = blockers.length;
    const contacts: BerryContact[] = [];
    blockers.push({ c: w, r: rounded ? R * 1.26 : R, owner, ...(rounded ? { contacts } : {}) });
    const seed = [w.x - n.x * R * 0.3, w.y - n.y * R * 0.3, w.z - n.z * R * 0.3, R * 0.42] as const;
    const [p1, p2, wob] = [rng() * TAU, rng() * TAU, 0.05 + rng() * 0.05];
    const color = tinted(new Color(1, 1, 1), rng, 0.34);
    const skin = { hash: rng(), color, thickness: 1.8 * R, seedA: seed, owner };
    const style = rng() < 0.88 ? {
      tangent: new Vector3(rng() - 0.5, rng() - 0.5, rng() - 0.5).projectOnPlane(n).normalize(),
      length: (2.4 + rng() * 2.6) * MM, curl: (rng() - 0.5) * 1.6,
    } : null;
    return { w, n, qd, R, p1, p2, wob, skin, style, contacts };
  });
  if (rounded) for (let i = 0; i < drupes.length; i++) {
    const a = drupes[i]!;
    for (let j = i + 1; j < drupes.length; j++) {
      const b = drupes[j]!;
      const size = a.R + b.R, d2 = a.w.distanceToSquared(b.w);
      if (d2 >= (1.26 * size) ** 2) continue;
      const d = Math.sqrt(d2), normal = b.w.clone().sub(a.w).divideScalar(d);
      const gap = 0.035 * MM * scale;
      a.contacts.push({ normal, distance: d * a.R / size - gap });
      b.contacts.push({ normal: normal.clone().negate(), distance: d * b.R / size - gap });
    }
  }
  const direction = new Vector3();
  const rounding = 0.83 * MM * scale;
  for (const { w, n, qd, R, p1, p2, wob, skin, style, contacts } of drupes) {
    const surfaceAt = (u: number, v: number, o: Vector3): void => {
      const th = v * Math.PI, ph = u * TAU, sn = Math.sin(th);
      const rr = R * (1 + wob * Math.sin(2 * ph + p1) * sn + 0.03 * Math.sin(3 * ph + p2) * sn);
      o.set(rr * sn * Math.cos(ph), rr * Math.cos(th) * (rounded ? 1.10 : 1.16), rr * sn * Math.sin(ph)).applyQuaternion(qd);
      if (contacts.length) {
        let radius = o.length();
        direction.copy(o).divideScalar(radius);
        for (const { normal, distance } of contacts) {
          const cos = normal.dot(direction);
          if (cos <= 0) continue;
          const limit = distance / cos;
          // Garder une largeur comparable sur le plan quand le rayon approche le contact de biais.
          const width = rounding / Math.max(0.55, cos);
          const blend = Math.max(0, width - Math.abs(radius - limit));
          radius = Math.min(radius, limit) - blend * blend / (4 * width);
        }
        o.copy(direction).multiplyScalar(radius);
      }
      o.add(w);
    };
    part.grid(rounded ? (macro ? 38 : 22) : 18, rounded ? (macro ? 27 : 16) : 12, surfaceAt, w, skin);
    if (microfibres && fineFuzz) {
      const du = new Vector3(), dv = new Vector3(), side = new Vector3(), point = new Vector3();
      const count = grazingFuzz ? 192 : 128;
      for (let j = 0; j < count; j++) {
        const u = fibreRandom(), v = Math.acos(1 - 1.10 * fibreRandom()) / Math.PI;
        surfaceAt(u, v, point);
        surfaceAt(u + 0.001, v, du);
        surfaceAt(u - 0.001, v, local);
        du.sub(local);
        surfaceAt(u, v + 0.001, dv);
        surfaceAt(u, v - 0.001, local);
        dv.sub(local);
        const normal = du.cross(dv).normalize();
        const tilt = fibreRandom() * TAU;
        const tangent = dv.normalize().applyAxisAngle(normal, tilt);
        const lean = (0.10 + (grazingFuzz ? 0.29 : 0.22) * fibreRandom()) * MM;
        const rise = (0.10 + (grazingFuzz ? 0.28 : 0.14) * fibreRandom()) * MM;
        const root = point.clone().addScaledVector(normal, -0.052 * MM);
        const mid = point.clone().addScaledVector(normal, rise * 0.60).addScaledVector(tangent, lean * 0.32);
        const tip = point.clone().addScaledVector(normal, rise).addScaledVector(tangent, lean);
        // Faire tourner les rubans autour de l'axe du poil répartit leur visibilité avec l'angle de vue.
        const strand = tip.clone().sub(root).normalize();
        const roll = fibreRandom() * Math.PI;
        const width = (0.007 + (grazingFuzz ? 0.015 : 0.008) * fibreRandom()) * MM;
        side.crossVectors(normal, tangent).applyAxisAngle(strand, roll).multiplyScalar(width);
        microfibres.fibre(root, mid, tip, side, normal, fibreColor);
      }
    } else if (microfibres) {
      for (let j = 0; j < 36; j++) {
        surfaceAt(fibreRandom(), Math.acos(1 - 0.92 * fibreRandom()) / Math.PI, local);
        // Le vrai maillage est facetté. Enraciner la fibre sous sa surface analytique évite les fibres flottantes.
        const normal = local.clone().sub(w).normalize();
        const tangent = new Vector3(fibreRandom() - 0.5, fibreRandom() - 0.5, fibreRandom() - 0.5).projectOnPlane(normal).normalize();
        const lean = (0.09 + 0.21 * fibreRandom()) * MM;
        const rise = (0.16 + 0.20 * fibreRandom()) * MM;
        const root = local.clone().addScaledVector(normal, -0.09 * MM);
        const mid = local.clone().addScaledVector(normal, rise * 0.65).addScaledVector(tangent, lean * 0.35);
        const end = local.clone().addScaledVector(normal, rise).addScaledVector(tangent, lean);
        microfibres.tube([root, mid, end], (t) => 0.018 * MM * (1 - 0.78 * t), fibreColor, 0, 3, 2);
      }
    }
    // Style desséché : long poil doré très fin, parti du sommet de la drupe puis couché et bouclé sur le fruit
    // (photos : 3 à 5 mm, un par drupe ou presque). Le duvet blanc, lui, est dans la matière (raspberryFuzz).
    if (style) {
      const { tangent: t, length: len, curl } = style, b = new Vector3().crossVectors(n, t);
      const tip = w.clone();
      if (rounded) {
        surfaceAt(0, 0, tip);
        tip.addScaledVector(n, -0.055 * MM);
      } else tip.addScaledVector(n, R * 1.12);
      const at = (k: number, up: number, along: number, side: number): Vector3 =>
        tip.clone().addScaledVector(n, up * MM).addScaledVector(t, along * len).addScaledVector(b, side * curl * len * k);
      hairs.tube([tip, at(0.1, 0.5, 0.12, 0), at(0.4, 0.8, 0.42, 0.15), at(0.7, 0.75, 0.7, 0.35), at(1, 0.45, 0.92, 0.5)],
        (u) => 0.00032 * (1 - 0.5 * u), new Color(0.46, 0.32, 0.13), 0.97, 3, 10);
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

/**
 * Lobes de la feuille de vigne (angle, demi-largeur, longueur relative). Le contour (`leafEdge`) sert à la géométrie et à
 * la carte des nervures : les nervures principales finissent à la pointe de leur lobe, les secondaires dans les dents.
 */
const LOBES: readonly [number, number, number][] = [[0, 0.42, 1], [1.05, 0.38, 0.9], [-1.05, 0.38, 0.9], [2.05, 0.36, 0.7], [-2.05, 0.36, 0.7]];
const LEAF_TEETH = 58;
function leafEdge(a: number): number {
  let r = 0.42;
  for (const [c, w, h] of LOBES) r = Math.max(r, 0.42 + (h - 0.42) * Math.exp(-(((a - c) / w) ** 2)));
  // Dents en scie arrondie, pointe vers l'extérieur ; échancrure du pétiole à l'arrière (a = ±π).
  const f = (((a / TAU) * LEAF_TEETH) % 1 + 1) % 1;
  const sinus = 1 - 0.78 * Math.exp(-(((Math.abs(a) - Math.PI) / 0.24) ** 2));
  return r * (1 + 0.065 * (1 - f) ** 2.2 - 0.022) * sinus;
}
/** Échelle des UV de la feuille : le contour dépasse un peu 1 aux pointes. */
const LEAF_UV = 0.47;

/** Feuille de vigne : cinq lobes dentés, limbe gaufré entre les nervures, bords un peu retombés. */
function vineLeaf(part: Part, stems: Part, rng: () => number, center: Vector3, R: number, yaw: number, tilt: number): void {
  const q = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), yaw).multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), tilt));
  const phase = rng() * TAU, local = new Vector3();
  const NU = 360, NV = 24;
  part.grid(NU, NV, (u, v, out) => {
    const a = (u - 0.5) * TAU, r = v * leafEdge(a) * R;
    const wave = 0.018 * R * Math.sin(3 * a + phase + 5 * v) * v + 0.05 * R * v * v
      + 0.006 * R * Math.sin(16 * a + phase) * Math.sin(20 * v) * v - 0.035 * R * smooth(0.8, 1, v);
    local.set(r * Math.sin(a), wave, -r * Math.cos(a));
    out.copy(local).applyQuaternion(q).add(center);
  }, null, { hash: rng(), color: new Color(1, 1, 1), thickness: 0.4 * MM });
  // UV en projection plane (même repère que leafTexture) ; la feuille regarde vers le haut.
  const start = part.count - (NU + 1) * (NV + 1);
  for (let j = 0; j <= NV; j++) for (let i = 0; i <= NU; i++) {
    const k = start + j * (NU + 1) + i, a = (i / NU - 0.5) * TAU, r = (j / NV) * leafEdge(a);
    part.tex[k * 2] = 0.5 + LEAF_UV * r * Math.sin(a);
    part.tex[k * 2 + 1] = 0.5 + LEAF_UV * r * Math.cos(a);
    if (part.nor[k * 3 + 1]! < 0) { part.nor[k * 3] = -part.nor[k * 3]!; part.nor[k * 3 + 1] = -part.nor[k * 3 + 1]!; part.nor[k * 3 + 2] = -part.nor[k * 3 + 2]!; }
  }
  // Pétiole : part de l'échancrure, vers l'arrière de la feuille.
  const base = center.clone(), dir = new Vector3(0, 0.05, 1).applyQuaternion(q);
  stems.tube([base, base.clone().addScaledVector(dir, R * 0.4), base.clone().addScaledVector(dir, R * 0.82).add(new Vector3(0.02, 0.03, 0))], (t) => 0.0046 - 0.0018 * t, new Color(0.11, 0.1, 0.035), 0.96, 6, 12);
}

/**
 * Tranche d'agrume : deux faces coupées (carte des quartiers en projection plane) et l'écorce sur la tranche.
 * `facing` : normale de la face avant. Une tranche debout face au contre-jour est traversée sur toute son épaisseur.
 */
function citrusSlice(face: Part, rind: Part, rng: () => number, center: Vector3, facing: Vector3, R: number, thick: number, zest: Color, segments: number, rimNotch = false): void {
  const n = facing.clone().normalize();
  const a0 = Math.abs(n.y) < 0.9 ? new Vector3(0, 1, 0).cross(n).normalize() : new Vector3(1, 0, 0).cross(n).normalize();
  const b0 = new Vector3().crossVectors(n, a0);
  // Quartiers tournés au hasard dans le plan de la tranche.
  const spin = rimNotch ? 0 : rng() * TAU;
  const a = a0.clone().multiplyScalar(Math.cos(spin)).addScaledVector(b0, Math.sin(spin));
  const b = new Vector3().crossVectors(n, a);
  const [p1, p2] = [rng() * TAU, rng() * TAU];
  const outline = (ang: number): number => 1 + 0.012 * Math.sin(3 * ang + p1) + 0.008 * Math.sin(5 * ang + p2);
  const edge = (ang: number): number => {
    const r = R * outline(ang);
    if (!rimNotch) return r;
    // Slit centred on the lower edge so the slice straddles the glass wall.
    const fromSlit = Math.abs(Math.atan2(Math.cos(ang), -Math.sin(ang)));
    const cut = Math.max(0, Math.min(1, (0.19 - fromSlit) / 0.127));
    return r + (16 * MM - r) * cut;
  };
  const hash = rng();
  // Coupe : la pulpe de chaque quartier gonfle entre ses membranes (1 mm environ, un peu plus ou un peu moins d'un quartier
  // à l'autre), l'albédo reste à plat et le bord de l'écorce est chanfreiné : la face n'est plus un disque. Les reflets du
  // jus se brisent quartier par quartier. Mêmes angles que la carte (citrusTexture).
  const relief = (ang: number, v: number): number => {
    const turn = (((ang / TAU) * segments) % segments + segments) % segments, seg = turn % 1;
    const lift = 0.75 + 0.5 * ((Math.sin((Math.floor(turn) + 1) * 12.9898 + hash * 78.233) * 43758.5453) % 1 + 1) % 1;
    const across = Math.sin(Math.PI * seg) ** 0.5;
    const radial = v > 0.07 && v < 0.875 ? Math.sin(Math.PI * (v - 0.07) / 0.805) ** 0.6 : 0;
    const chamfer = v > 0.9 ? CITRUS_CHAMFER * ((v - 0.9) / 0.1) ** 2 : 0;
    return 1.0 * MM * lift * across * radial - chamfer;
  };
  for (const side of [1, -1]) {
    const start = face.count;
    // Angle parcouru à l'envers pour la face avant : l'enroulement des triangles suit la normale (matière simple face).
    face.grid(120, 24, (u, v, out) => {
      const ang = (side > 0 ? -u : u) * TAU, outer = R * outline(ang), radius = edge(ang);
      const r = v * radius;
      const pulp = relief(ang, radius === outer ? v : r / outer);
      const bevel = radius < outer ? Math.max(0, (v - 0.88) / 0.12) ** 2 : 0;
      const height = pulp * (1 - bevel) - CITRUS_CHAMFER * bevel;
      out.copy(center).addScaledVector(a, r * Math.cos(ang)).addScaledVector(b, r * Math.sin(ang)).addScaledVector(n, side * (thick / 2 + height));
    }, null, { hash, color: new Color(1, 1, 1), thickness: thick });
    for (let j = 0; j <= 24; j++) for (let i = 0; i <= 120; i++) {
      const k = start + j * 121 + i, ang = (side > 0 ? -i : i) / 120 * TAU, r = (j / 24) * edge(ang) / R;
      face.tex[k * 2] = 0.5 + 0.5 * r * Math.cos(ang);
      face.tex[k * 2 + 1] = 0.5 + 0.5 * r * Math.sin(ang);
      // Normales de la grille (relief des quartiers) ; au centre, dégénérées : celle de la face.
      const dot = face.nor[k * 3]! * n.x + face.nor[k * 3 + 1]! * n.y + face.nor[k * 3 + 2]! * n.z;
      if (j === 0) { face.nor[k * 3] = n.x * side; face.nor[k * 3 + 1] = n.y * side; face.nor[k * 3 + 2] = n.z * side; }
      else if (dot * side < 0) for (let q = 0; q < 3; q++) face.nor[k * 3 + q] = -face.nor[k * 3 + q]!;
    }
  }
  // Écorce : bande sur le pourtour, légèrement bombée.
  rind.grid(120, 6, (u, v, out) => {
    const ang = u * TAU, r = edge(ang) * (1 + 0.025 * Math.sin(Math.PI * v));
    out.copy(center).addScaledVector(a, r * Math.cos(ang)).addScaledVector(b, r * Math.sin(ang)).addScaledVector(n, (v - 0.5) * (thick - 2 * CITRUS_CHAMFER));
  }, center, { hash, color: zest, thickness: 2.5 * MM });
}
/** Chanfrein du bord coupé de l'écorce : la face rejoint la bande d'écorce en retrait de cette hauteur. */
const CITRUS_CHAMFER = 0.45 * MM;

/** Carte de la face coupée : écorce, albédo (ziste blanc), quartiers séparés par leurs membranes, vésicules de jus. */
interface CitrusLook { zest: string; pith: string; flesh: [number, number, number]; membrane: string; segments: number; seeds: number }
const CITRUS: Record<'orange' | 'lemon' | 'lime' | 'pink', CitrusLook> = {
  orange: { zest: '#e2700c', pith: '#f3e2c2', flesh: [243, 146, 28], membrane: '#f7dcaa', segments: 10, seeds: 0 },
  lemon: { zest: '#edcd16', pith: '#f6f1d6', flesh: [242, 222, 96], membrane: '#fbf4cc', segments: 9, seeds: 3 },
  lime: { zest: '#3b741a', pith: '#e3ebc6', flesh: [170, 200, 66], membrane: '#e6efc4', segments: 10, seeds: 0 },
  pink: { zest: '#ee9c36', pith: '#f6e4cc', flesh: [236, 84, 70], membrane: '#f7d2c2', segments: 12, seeds: 1 },
};

/**
 * Carte de couleur et carte de hauteur (gris, linéaire) de la face coupée. Hauteur : écorce, albédo et membranes à
 * mi-hauteur (0,5), fond des quartiers bas (0,22), chaque vésicule de jus en dôme (jusqu'à 1). Elle donne le relief de la
 * pulpe (juiceFilm) et, multipliée dans la couleur, l'ombre entre les vésicules.
 */
function citrusTexture(look: CitrusLook, seed: number): { map: Texture; height: Texture } {
  const S = 1024, canvas = document.createElement('canvas'), relief = document.createElement('canvas');
  canvas.width = canvas.height = relief.width = relief.height = S;
  const c = canvas.getContext('2d')!, h = relief.getContext('2d')!, rng = mulberry(seed), cx = S / 2, R = S / 2;
  const FLOOR = '#383838', MID = '#808080';
  c.fillStyle = look.zest; c.fillRect(0, 0, S, S);
  h.fillStyle = MID; h.fillRect(0, 0, S, S);
  c.fillStyle = look.pith; c.beginPath(); c.arc(cx, cx, R * 0.965, 0, TAU); c.fill();
  const [fr, fg, fb] = look.flesh, N = look.segments, inner = 0.07, outer = 0.875;
  const flesh = new Path2D();
  const bounds = (k: number): [number, number] => [(k / N) * TAU + 0.012 * N / 10, ((k + 1) / N) * TAU - 0.012 * N / 10];
  for (let k = 0; k < N; k++) {
    const [a0, a1] = bounds(k);
    // Fond du quartier, un peu plus sombre au centre.
    const g = c.createRadialGradient(cx, cx, R * inner, cx, cx, R * outer);
    g.addColorStop(0, `rgb(${fr * 0.8 | 0},${fg * 0.8 | 0},${fb * 0.8 | 0})`); g.addColorStop(1, `rgb(${fr},${fg},${fb})`);
    c.fillStyle = g;
    const wedge = new Path2D();
    wedge.moveTo(cx + Math.cos(a0) * R * inner, cx + Math.sin(a0) * R * inner);
    wedge.arc(cx, cx, R * outer, a0, a1); wedge.arc(cx, cx, R * inner, a1, a0, true); wedge.closePath();
    flesh.addPath(wedge);
    c.fill(wedge);
    c.save(); c.clip(wedge);
    h.save(); h.fillStyle = FLOOR; h.fill(wedge); h.clip(wedge); h.globalCompositeOperation = 'lighten';
    // Vésicules : gouttes allongées vers le centre, clarté variable (jus clair, reflets de cellules).
    // Vésicules : gouttes allongées vers le centre, serrées, de clarté variable ; leur contour plus clair est la paroi.
    for (let i = 0; i < 900; i++) {
      const t = Math.sqrt(rng()), r = R * (inner + (outer - inner) * t), ang = a0 + rng() * (a1 - a0);
      const k2 = 0.88 + rng() * 0.26, len = R * (0.025 + 0.04 * t) * (0.7 + rng() * 0.6), wid = len * (0.3 + rng() * 0.14);
      c.save(); c.translate(cx + Math.cos(ang) * r, cx + Math.sin(ang) * r); c.rotate(ang + (rng() - 0.5) * 0.3);
      c.fillStyle = `rgba(${Math.min(255, fr * k2) | 0},${Math.min(255, fg * k2) | 0},${Math.min(255, fb * k2) | 0},0.5)`;
      c.beginPath(); c.ellipse(0, 0, len, wid, 0, 0, TAU); c.fill();
      c.strokeStyle = `rgba(255,250,230,${0.06 + rng() * 0.1})`; c.lineWidth = 0.8; c.stroke();
      // Hauteur : dôme de la vésicule (les plus claires dépassent le plus), le plus haut l'emporte là où elles se chevauchent.
      const top = Math.round(255 * (0.55 + 0.45 * (k2 - 0.88) / 0.26)), mid = Math.round(top * 0.8);
      const dome = h.createRadialGradient(0, 0, 0, 0, 0, 1);
      dome.addColorStop(0, `rgb(${top},${top},${top})`); dome.addColorStop(0.4, `rgb(${mid},${mid},${mid})`); dome.addColorStop(1, FLOOR);
      h.setTransform(c.getTransform()); h.scale(len, wid);
      h.fillStyle = dome; h.beginPath(); h.arc(0, 0, 1, 0, TAU); h.fill();
      c.restore();
    }
    c.restore(); h.restore();
  }
  // Ombre entre les vésicules : la hauteur assombrit la pulpe (fond des quartiers × 0,69, sommets inchangés).
  c.save(); c.clip(flesh); c.globalCompositeOperation = 'multiply'; c.globalAlpha = 0.4; c.drawImage(relief, 0, 0); c.restore();
  for (let k = 0; k < N; k++) {
    const [a0] = bounds(k);
    // Membrane entre deux quartiers : fine, ondulée, à demi transparente ; à mi-hauteur, sous le sommet des vésicules.
    const line = new Path2D();
    for (let j = 0; j <= 16; j++) {
      const r = R * (inner + (outer - inner) * j / 16), wob = a0 - 0.012 + 0.012 * Math.sin(j * 1.3 + k * 2.1) * (j / 16);
      if (j === 0) line.moveTo(cx + Math.cos(wob) * r, cx + Math.sin(wob) * r); else line.lineTo(cx + Math.cos(wob) * r, cx + Math.sin(wob) * r);
    }
    const width = 2.6 + rng() * 1.6;
    c.strokeStyle = look.membrane; c.globalAlpha = 0.8; c.lineCap = 'round'; c.lineWidth = width; c.stroke(line); c.globalAlpha = 1;
    h.strokeStyle = '#6b6b6b'; h.lineCap = 'round'; h.lineWidth = width + 2; h.stroke(line);
  }
  // Albédo autour des quartiers et cœur blanc.
  c.strokeStyle = look.membrane; c.lineWidth = 6;
  c.beginPath(); c.arc(cx, cx, R * outer, 0, TAU); c.stroke();
  h.strokeStyle = MID; h.lineWidth = 8; h.beginPath(); h.arc(cx, cx, R * outer, 0, TAU); h.stroke();
  c.fillStyle = look.pith; c.beginPath(); c.arc(cx, cx, R * inner * 1.05, 0, TAU); c.fill();
  h.fillStyle = MID; h.beginPath(); h.arc(cx, cx, R * inner * 1.05, 0, TAU); h.fill();
  for (let i = 0; i < look.seeds; i++) {
    const ang = rng() * TAU, r = R * (0.22 + rng() * 0.12);
    c.save(); c.translate(cx + Math.cos(ang) * r, cx + Math.sin(ang) * r); c.rotate(ang);
    c.fillStyle = '#efe6c4'; c.beginPath(); c.ellipse(0, 0, R * 0.05, R * 0.024, 0, 0, TAU); c.fill();
    h.setTransform(c.getTransform()); h.fillStyle = '#d0d0d0'; h.beginPath(); h.ellipse(0, 0, R * 0.05, R * 0.024, 0, 0, TAU); h.fill(); h.setTransform(1, 0, 0, 1, 0, 0);
    c.restore();
  }
  const t = new CanvasTexture(canvas);
  t.colorSpace = SRGBColorSpace; t.anisotropy = 8; t.flipY = false;
  // Flou de 1,5 px : sans lui, le bord net des dômes donne des pentes raides, noires à contre-jour.
  const soft = document.createElement('canvas');
  soft.width = soft.height = S;
  const sc = soft.getContext('2d')!;
  sc.filter = 'blur(1.5px)'; sc.drawImage(relief, 0, 0);
  const height = new CanvasTexture(soft);
  height.anisotropy = 8; height.flipY = false;
  return { map: t, height };
}

// ============================================================================ agrume à éplucher
/** Épaisseur de l'écorce, et aplatissement de l'agrume aux pôles. */
const PEEL_THICK = 3.6 * MM, PEEL_SQUASH = 0.95;

/**
 * Agrume entier qui s'épluche (geste et physique : src/studio/fruitPeel.ts). Chaque morceau d'écorce et chaque quartier est
 * un maillage à part, sommets autour du centre du fruit ; `peelDirs` et `segmentDirs` : direction du milieu de chacun.
 */
export interface PeelableFruit {
  /** Centre dans le repère du groupe, rayon de l'écorce. */
  readonly center: Vector3;
  readonly radius: number;
  readonly peels: Mesh[];
  readonly peelDirs: Vector3[];
  readonly segments: Mesh[];
  readonly segmentDirs: Vector3[];
}

interface WholeCitrus { kind: keyof typeof CITRUS; center: Vector3; R: number; patches: Part[]; dirs: Vector3[]; segments: Part[]; out: Vector3[] }

/**
 * Agrume entier : écorce découpée en `count` morceaux (cellules de Voronoï sur la sphère, bords le long des triangles : une
 * déchirure en dents de 1 mm), chacun fermé (zeste, albédo blanc dessous, tranche), et quartiers en dessous. Tant que rien
 * n'est épluché, les morceaux partagent positions et normales à leurs bords : aucune couture ne se voit.
 * Couleur des sommets : zeste ou albédo ; uv.x = 1 sur le zeste (pores), 0 ailleurs.
 */
function wholeCitrus(kind: keyof typeof CITRUS, rng: () => number, center: Vector3, R: number, zest: Color, count: number): WholeCitrus {
  const look = CITRUS[kind], pith = new Color(look.pith);
  // Icosphère de niveau 5 : 10 242 sommets, arêtes de 1,3 mm sur une orange.
  const t = (1 + Math.sqrt(5)) / 2;
  const dirs: Vector3[] = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]]
    .map((p) => new Vector3(p[0], p[1], p[2]).normalize());
  let faces: number[] = [0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11, 1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8, 3, 9, 4, 3, 4, 2, 3, 2, 6, 3, 6, 8, 3, 8, 9, 4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1];
  for (let d = 0; d < 5; d++) {
    const mid = new Map<number, number>(), next: number[] = [];
    const m = (a: number, b: number): number => {
      const k = a < b ? a * 65536 + b : b * 65536 + a;
      let i = mid.get(k);
      if (i === undefined) { i = dirs.length; mid.set(k, i); dirs.push(dirs[a]!.clone().add(dirs[b]!).normalize()); }
      return i;
    };
    for (let k = 0; k < faces.length; k += 3) {
      const a = faces[k]!, b = faces[k + 1]!, c = faces[k + 2]!, ab = m(a, b), bc = m(b, c), ca = m(c, a);
      next.push(a, ab, ca, b, bc, ab, c, ca, bc, ab, bc, ca);
    }
    faces = next;
  }
  // Forme : sphère aplatie, creux du pédoncule en haut et de l'ombilic en bas, bosses larges et légères.
  const [p1, p2] = [rng() * TAU, rng() * TAU];
  const shape = (d: Vector3, r: number): Vector3 => {
    const pole = Math.acos(Math.max(-1, Math.min(1, d.y))), lon = Math.atan2(d.z, d.x);
    const k = 1 - 0.035 * Math.exp(-((pole / 0.16) ** 2)) - 0.018 * Math.exp(-(((Math.PI - pole) / 0.2) ** 2))
      + 0.01 * Math.sin(pole) * (Math.sin(3 * lon + p1) + 0.6 * Math.sin(5 * lon + 2 * pole + p2));
    return new Vector3(d.x, d.y * PEEL_SQUASH, d.z).multiplyScalar(r * k);
  };
  const outer = dirs.map((d) => shape(d, R)), inner = dirs.map((d) => shape(d, R - PEEL_THICK));
  const normals = dirs.map(() => new Vector3()), e1 = new Vector3(), e2 = new Vector3();
  for (let k = 0; k < faces.length; k += 3) {
    const a = faces[k]!, b = faces[k + 1]!, c = faces[k + 2]!;
    e1.subVectors(outer[b]!, outer[a]!); e2.subVectors(outer[c]!, outer[a]!); e1.cross(e2);
    normals[a]!.add(e1); normals[b]!.add(e1); normals[c]!.add(e1);
  }
  for (const n of normals) n.normalize();
  // Morceaux : graines réparties (spirale de Fibonacci) et dérangées ; chaque face va à la graine la plus proche.
  const seeds: Vector3[] = [];
  for (let i = 0; i < count; i++) {
    const y = 1 - (2 * (i + 0.5)) / count, r = Math.sqrt(1 - y * y), a = i * 2.39996323 + p1;
    seeds.push(new Vector3(r * Math.cos(a) + (rng() - 0.5) * 0.35, y + (rng() - 0.5) * 0.35, r * Math.sin(a) + (rng() - 0.5) * 0.35).normalize());
  }
  const owner = new Int32Array(faces.length / 3), mid = new Vector3();
  for (let f = 0; f < owner.length; f++) {
    mid.copy(dirs[faces[3 * f]!]!).add(dirs[faces[3 * f + 1]!]!).add(dirs[faces[3 * f + 2]!]!);
    let best = 0, score = -Infinity;
    for (let s = 0; s < count; s++) { const sc = mid.dot(seeds[s]!); if (sc > score) { score = sc; best = s; } }
    owner[f] = best;
  }
  // Arête orientée a → b d'une face : la face voisine la porte dans l'autre sens.
  const across = new Map<number, number>();
  for (let f = 0; f < owner.length; f++) for (let k = 0; k < 3; k++) across.set(faces[3 * f + k]! * 16384 + faces[3 * f + (k + 1) % 3]!, f);
  // Un seul hachage pour toute l'écorce : le flou de la diffusion passe d'un morceau à l'autre, sans couture.
  const stem = new Color(0.16, 0.13, 0.04), wall = new Vector3(), skin = rng();
  const patches = seeds.map(() => new Part()), centres: Vector3[] = [];
  for (let s = 0; s < count; s++) {
    const part = patches[s]!, o: SkinOptions = { hash: skin, color: zest, thickness: 1.2 * R };
    const ids: number[] = [], local = new Map<number, number>();
    const mine: number[] = [];
    for (let f = 0; f < owner.length; f++) if (owner[f] === s) {
      mine.push(f);
      for (let k = 0; k < 3; k++) { const v = faces[3 * f + k]!; if (!local.has(v)) { local.set(v, ids.length); ids.push(v); } }
    }
    const n = ids.length, sum = new Vector3();
    for (const v of ids) {
      // Attache du pédoncule : point brun-vert au pôle.
      const c = zest.clone().lerp(stem, Math.max(0, Math.min(1, (0.09 - Math.acos(Math.min(1, dirs[v]!.y))) / 0.05)));
      part.vertex(outer[v]!, normals[v]!, 1, 0, c, o);
      sum.add(dirs[v]!);
    }
    for (const v of ids) part.vertex(inner[v]!, normals[v]!.clone().negate(), 0, 0, pith, o);
    centres.push(sum.normalize());
    for (const f of mine) {
      const a = local.get(faces[3 * f]!)!, b = local.get(faces[3 * f + 1]!)!, c = local.get(faces[3 * f + 2]!)!;
      part.idx.push(a, b, c, n + a, n + c, n + b);
      // Tranche : là où la face voisine appartient à un autre morceau ; le zeste n'y est qu'un liseré.
      for (let k = 0; k < 3; k++) {
        const va = faces[3 * f + k]!, vb = faces[3 * f + (k + 1) % 3]!;
        if (owner[across.get(vb * 16384 + va)!] === s) continue;
        wall.subVectors(outer[vb]!, outer[va]!).cross(normals[va]!).normalize();
        const base = part.count;
        part.vertex(outer[va]!, wall, 0, 0, zest, o); part.vertex(inner[va]!, wall, 0, 0, pith, o);
        part.vertex(outer[vb]!, wall, 0, 0, zest, o); part.vertex(inner[vb]!, wall, 0, 0, pith, o);
        part.idx.push(base, base + 1, base + 2, base + 2, base + 1, base + 3);
      }
    }
  }
  // Quartiers : coins fermés du pôle à l'autre, bombés entre leurs membranes, sous l'écorce.
  const N = look.segments, Rs = R - PEEL_THICK - 1 * MM, segments: Part[] = [], out: Vector3[] = [];
  const turn = rng() * TAU;
  for (let k = 0; k < N; k++) {
    const a0 = turn + (k / N) * TAU, a1 = turn + ((k + 1) / N) * TAU, am = 0.5 * (a0 + a1), part = new Part();
    const lift = 0.96 + 0.04 * rng();
    part.grid(40, 24, (u, v, p) => {
      const beta = Math.PI * v, ring = Rs * Math.sin(beta) * lift, core = 0.03 * ring;
      let ang: number, r: number;
      if (u <= 0.5) { const s = u / 0.5; ang = a0 + s * (a1 - a0); r = ring * (0.9 + 0.1 * Math.max(0, Math.sin(Math.PI * s)) ** 0.35); }
      else if (u <= 0.7) { ang = a1; r = ring * 0.9 + (core - ring * 0.9) * (u - 0.5) / 0.2; }
      else if (u <= 0.8) { ang = a1 + (a0 - a1) * (u - 0.7) / 0.1; r = core; }
      else { ang = a0; r = core + (ring * 0.9 - core) * (u - 0.8) / 0.2; }
      p.set(r * Math.cos(ang), 0.97 * Rs * PEEL_SQUASH * Math.cos(beta), r * Math.sin(ang));
    }, new Vector3(0.55 * Rs * Math.cos(am), 0, 0.55 * Rs * Math.sin(am)), { hash: rng(), color: new Color(1, 1, 1), thickness: 16 * MM });
    segments.push(part); out.push(new Vector3(Math.cos(am), 0, Math.sin(am)));
  }
  // Ombre de contact : le dessous du fruit, près de la planche, reçoit moins de ciel.
  for (const part of [...patches, ...segments]) for (let i = 0; i < part.count; i++) {
    part.info[i * 4 + 1] = 0.5 + 0.5 * Math.max(0, Math.min(1, (part.pos[i * 3 + 1]! + R * PEEL_SQUASH) / (0.7 * R)));
  }
  return { kind, center: center.clone().add(new Vector3(0, R * PEEL_SQUASH, 0)), R, patches, dirs: centres, segments, out };
}

/** Groseille à maquereau : grain vert ovale, veines claires d'un pôle à l'autre, poils épars, calice sec et queue. */
function gooseberry(part: Part, stems: Part, hairs: Part, blockers: Blocker[], rng: () => number, c: Vector3, axis: Vector3, R: number): void {
  const ax = axis.clone().normalize(), q = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), ax);
  const owner = blockers.length;
  blockers.push({ c: c.clone(), r: R, owner });
  // Pépins groupés au cœur, le long de l'axe : deux masses floues qui se voient à contre-jour.
  const s1 = c.clone().addScaledVector(ax, 0.3 * R), s2 = c.clone().addScaledVector(ax, -0.25 * R);
  const [p1, w1] = [rng() * TAU, 0.02 + rng() * 0.02];
  const local = new Vector3();
  part.grid(44, 32, (u, v, out) => {
    const th = v * Math.PI, ph = u * TAU, s = Math.sin(th);
    const rr = R * (1 + w1 * Math.sin(2 * ph + p1) * s);
    local.set(rr * s * Math.cos(ph), R * 1.16 * Math.cos(th), rr * s * Math.sin(ph));
    out.copy(local).applyQuaternion(q).add(c);
  }, c, { hash: rng(), color: tinted(new Color(1, 1, 1), rng, 0.22), thickness: 1.8 * R, owner, seedA: [s1.x, s1.y, s1.z, 0.36 * R], seedB: [s2.x, s2.y, s2.z, 0.32 * R] });
  const brown = new Color(0.07, 0.04, 0.015);
  // Queue au pôle haut, calice desséché (petite houppe) au pôle opposé.
  const top = c.clone().addScaledVector(ax, R * 1.14), bend = new Vector3(rng() - 0.5, 0.6, rng() - 0.5).normalize();
  stems.tube([top, top.clone().addScaledVector(ax, 3 * MM), top.clone().addScaledVector(ax, 6 * MM).addScaledVector(bend, 4 * MM), top.clone().addScaledVector(ax, 8 * MM).addScaledVector(bend, 9 * MM)],
    (t) => 0.0034 - 0.0012 * t, new Color(0.12, 0.13, 0.04), 0.93, 6, 10);
  const tip = c.clone().addScaledVector(ax, -R * 1.12), side = new Vector3().crossVectors(ax, new Vector3(0, 1, 0)).normalize();
  for (let i = 0; i < 6; i++) {
    const d = side.clone().applyAxisAngle(ax, (i / 6) * TAU + rng()).multiplyScalar(0.8).addScaledVector(ax, -0.6).normalize();
    stems.tube([tip, tip.clone().addScaledVector(d, 1.4 * MM), tip.clone().addScaledVector(d, 2.6 * MM).addScaledVector(ax, -0.6 * MM)], (t) => 0.0014 * (1 - 0.6 * t), brown, 0.95, 4, 4);
  }
  // Poils raides, rares.
  for (let i = 0; i < 26; i++) {
    const th = Math.acos(1 - 2 * rng()), ph = rng() * TAU;
    const nrm = new Vector3(Math.sin(th) * Math.cos(ph), 1.16 * Math.cos(th), Math.sin(th) * Math.sin(ph)).applyQuaternion(q).normalize();
    const root = c.clone().addScaledVector(nrm, R * (1 + 0.1 * Math.abs(Math.cos(th))));
    const len = (1 + rng() * 1.2) * MM, lean = new Vector3(rng() - 0.5, rng() - 0.5, rng() - 0.5).multiplyScalar(0.5);
    hairs.tube([root, root.clone().addScaledVector(nrm, len * 0.5).addScaledVector(lean, len * 0.2), root.clone().addScaledVector(nrm, len).addScaledVector(lean, len * 0.5)],
      (t) => 0.00038 * (1 - t) + 0.0001, new Color(0.7, 0.72, 0.52), 0.97, 3, 4);
  }
}

/**
 * Physalis (Physalis peruviana) : baie orange dans son calice, une lanterne de cinq lobes de papier attachée au pédoncule.
 * Le calice part de la queue et enveloppe la baie jusqu'au-delà de son autre pôle ; ouvert (`open`), chaque lobe s'évase
 * depuis la queue : la baie repose dans une coupe de papier veiné. Pose, ouverture, longueur, courbure et froissement
 * changent d'un fruit et d'un lobe à l'autre. Paroi mince : en contre-jour le papier s'allume et ses mailles se dessinent.
 * `husk` faux : baie seule, sortie de son calice.
 */
function physalis(berry: Part, husk: Part, stems: Part, blockers: Blocker[], rng: () => number, base: Vector3, R: number, yaw: number, open: number, withHusk: boolean): void {
  // Axe de la queue (du centre vers le pédoncule) : vers le bas et de côté, incliné au hasard ; le calice s'ouvre vers le haut.
  const tilt = 0.45 + rng() * 0.75;
  const ax = new Vector3(Math.sin(tilt) * Math.sin(yaw), -Math.cos(tilt), -Math.sin(tilt) * Math.cos(yaw)).normalize();
  const z = ax.clone().negate();
  const ref = Math.abs(z.y) < 0.9 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0);
  const e1 = new Vector3().crossVectors(z, ref).normalize(), e2 = new Vector3().crossVectors(z, e1);
  const Rl = R * 1.35, L = R * 4.1, phi0 = rng() * TAU;
  const petals = Array.from({ length: withHusk ? 5 : 0 }, (_, k) => ({
    phi: phi0 + (k / 5) * TAU + (rng() - 0.5) * 0.2,
    // Les lobes montent le long de la baie (photos) : ouverture modérée, pointes un peu recourbées.
    open: open * 0.55 * (1 + (rng() - 0.5) * 0.7), curl: open * (0.1 + rng() * 0.5),
    len: 0.82 + rng() * 0.3, wid: 0.88 + rng() * 0.26, w1: rng() * TAU, w2: rng() * TAU, crumple: 0.5 + rng(),
  }));
  type Petal = typeof petals[number];
  const d = new Vector3(), t = new Vector3(), rel = new Vector3();
  // Point d'un lobe, relatif au centre de la baie : x ∈ [−1, 1] en travers, s ∈ [0, 1] de la queue à la pointe.
  const petal = (p: Petal, x: number, s: number, out: Vector3): Vector3 => {
    d.copy(e1).multiplyScalar(Math.cos(p.phi)).addScaledVector(e2, Math.sin(p.phi));
    t.copy(e1).multiplyScalar(-Math.sin(p.phi)).addScaledVector(e2, Math.cos(p.phi));
    // Lanterne fermée : renflement autour de la baie, pointe effilée ; la section du lobe suit le cercle de la lanterne.
    const rho = Rl * p.wid * Math.sin(Math.PI * Math.min(1, s * 0.96 + 0.02)) ** 0.7;
    // Lobes larges qui se chevauchent : la coupe de papier reste fermée sur les côtés.
    const beta = x * (Math.PI / 5) * 1.3 * (1 - 0.35 * s ** 3);
    rel.copy(z).multiplyScalar(s * L * p.len).addScaledVector(d, rho * Math.cos(beta)).addScaledVector(t, rho * Math.sin(beta));
    // Ouverture : le lobe pivote autour de sa base (axe t), davantage vers la pointe (courbure).
    rel.applyAxisAngle(t, p.open + p.curl * s * s);
    // Papier froissé : plis irréguliers, plus forts vers la pointe et sur les bords.
    const fold = 0.07 * R * p.crumple * (0.25 + s) * (Math.sin(9 * x + p.w1 + 7 * s) * Math.sin(6 * s + p.w2) + 0.5 * Math.sin(17 * x + 13 * s + p.w2) * x * x);
    rel.addScaledVector(d.clone().applyAxisAngle(t, p.open + p.curl * s * s), fold);
    return out.copy(ax).multiplyScalar(R * 1.02).add(rel);
  };
  // Poser l'ensemble : le point le plus bas (baie ou papier) touche la planche.
  let low = -R * 0.94;
  const probe = new Vector3();
  for (const p of petals) for (let j = 0; j <= 10; j++) for (let i = 0; i <= 6; i++) low = Math.min(low, petal(p, i / 3 - 1, j / 10, probe).y);
  const c = base.clone().add(new Vector3(0, -low - 0.2 * MM, 0));
  const owner = blockers.length;
  blockers.push({ c: c.clone(), r: R, owner });
  const s1 = c.clone().addScaledVector(e1, 0.2 * R), s2 = c.clone().addScaledVector(e2, -0.18 * R).addScaledVector(z, 0.1 * R);
  // Angle parcouru à l'envers : dans le repère (e1, e2, z), l'enroulement des triangles doit regarder dehors.
  berry.grid(40, 30, (u, v, out) => {
    const th = v * Math.PI, ph = -u * TAU, s = Math.sin(th);
    out.copy(e1).multiplyScalar(R * s * Math.cos(ph)).addScaledVector(e2, R * s * Math.sin(ph)).addScaledVector(z, R * 0.94 * Math.cos(th)).add(c);
  }, c, { hash: rng(), color: tinted(new Color(1, 1, 1), rng, 0.16), thickness: 1.8 * R, owner, seedA: [s1.x, s1.y, s1.z, 0.34 * R], seedB: [s2.x, s2.y, s2.z, 0.3 * R] });
  for (const p of petals) {
    const flip = rng() < 0.5, vShift = rng() < 0.5 ? 0 : 0.5;
    const start = husk.count;
    husk.grid(12, 28, (u, v, out) => petal(p, u * 2 - 1, v, out).add(c), null, { hash: rng(), color: tinted(new Color(1, 1, 1), rng, 0.18), thickness: 0.2 * MM });
    // Chaque lobe lit une autre partie de la carte : mailles différentes d'un lobe à l'autre.
    for (let k = start; k < husk.count; k++) {
      if (flip) husk.tex[k * 2] = 1 - husk.tex[k * 2]!;
      husk.tex[k * 2 + 1] = husk.tex[k * 2 + 1]! * 0.5 + vShift;
    }
  }
  // Pédoncule : sort du calice à la queue, puis se couche vers la planche.
  const B = c.clone().addScaledVector(ax, R * 1.02), out = ax.clone().setY(Math.max(ax.y, -0.15)).normalize();
  stems.tube([B, B.clone().addScaledVector(ax, 2.5 * MM), B.clone().addScaledVector(out, 7 * MM), B.clone().addScaledVector(out, 11 * MM).add(new Vector3(0, -1 * MM, 0))],
    (u) => 0.0028 - 0.001 * u, new Color(0.13, 0.1, 0.05), 0.94, 6, 10);
}

/**
 * Carte du calice : papier orangé pâle, plus doré à la base, nervure médiane et deux nervures latérales, réseau de mailles
 * polygonales (photos). Une carte deux fois plus haute que le lobe : chaque lobe en lit une moitié décalée.
 */
function huskTexture(): Texture {
  const W = 512, H = 2048, canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const c = canvas.getContext('2d')!, rng = mulberry(31);
  const g = c.createLinearGradient(0, 0, 0, H);
  for (const [at, col] of [[0, '#c98a45'], [0.12, '#e3b779'], [0.45, '#ecc890'], [0.5, '#c98a45'], [0.62, '#e3b779'], [0.95, '#ecc890'], [1, '#d9a564']] as const) g.addColorStop(at, col);
  c.fillStyle = g; c.fillRect(0, 0, W, H);
  for (let i = 0; i < 1400; i++) {
    const v = 190 + rng() * 50;
    c.fillStyle = `rgba(${v | 0},${v * 0.72 | 0},${v * 0.42 | 0},0.07)`;
    c.beginPath(); c.arc(rng() * W, rng() * H, 6 + rng() * 30, 0, TAU); c.fill();
  }
  c.lineCap = 'round'; c.lineJoin = 'round';
  // Mailles : chaque nœud relié à ses trois voisins les plus proches.
  const nodes = Array.from({ length: 1100 }, () => [rng() * W, rng() * H] as [number, number]);
  c.strokeStyle = 'rgba(176,98,40,0.42)'; c.lineWidth = 1.6;
  for (const [x, y] of nodes) {
    const near = nodes.map(([a, b]) => [Math.hypot(a - x, b - y), a, b] as const).filter((n) => n[0] > 0).sort((p, q) => p[0] - q[0]).slice(0, 3);
    for (const [, a, b] of near) { c.beginPath(); c.moveTo(x, y); c.quadraticCurveTo((x + a) / 2 + (rng() - 0.5) * 6, (y + b) / 2 + (rng() - 0.5) * 6, a, b); c.stroke(); }
  }
  // Nervures longitudinales : médiane et deux latérales, de la base à la pointe de chaque moitié.
  for (const half of [0, 0.5]) for (const [x0, w, a] of [[0.5, 4.5, 0.7], [0.22, 2.6, 0.5], [0.78, 2.6, 0.5]] as const) {
    c.strokeStyle = `rgba(160,84,32,${a})`; c.lineWidth = w; c.beginPath();
    for (let j = 0; j <= 30; j++) {
      const v = j / 30, x = W * (0.5 + (x0 - 0.5) * Math.sin(Math.PI * Math.min(1, v * 0.96 + 0.02)) ** 0.7) + (rng() - 0.5) * 3, y = H * (half + v * 0.5);
      if (j) c.lineTo(x, y); else c.moveTo(x, y);
    }
    c.stroke();
  }
  const t = new CanvasTexture(canvas);
  t.colorSpace = SRGBColorSpace; t.anisotropy = 8; t.flipY = false;
  return t;
}

/** Veines claires d'une groseille à maquereau, d'un pôle à l'autre. */
function gooseberrySkin(m: SubsurfaceMaterial): void {
  const info = attribute('aFruit', 'vec4') as T, u = uv().x.mul(14).add(info.x.mul(5));
  const line = smoothstep(0.36, 0.48, abs(u.fract().sub(0.5)));
  m.colorNode = mix(m.colorNode as T, vec3(0.56, 0.7, 0.3), line.mul(0.3)) as Node<'vec3'>;
}

/**
 * Carte de feuille : limbe vert sombre marbré, bords un peu plus jaunes, nervures palmées discrètes (principales,
 * secondaires jusqu'aux dents, tertiaires et réseau). Même projection que les UV de vineLeaf : x = ½ + k r sin a,
 * y = ½ + k r cos a (pas de retournement : flipY faux, la ligne 0 de l'image est v = 0).
 */
function leafTexture(): Texture {
  const S = 2048, canvas = document.createElement('canvas');
  canvas.width = canvas.height = S;
  const c = canvas.getContext('2d')!, rng = mulberry(77);
  const P = (a: number, r: number): [number, number] => [S * (0.5 + LEAF_UV * r * Math.sin(a)), S * (0.5 + LEAF_UV * r * Math.cos(a))];
  const polar = (x: number, y: number): [number, number] => {
    const dx = (x / S - 0.5) / LEAF_UV, dy = (y / S - 0.5) / LEAF_UV;
    return [Math.atan2(dx, dy), Math.hypot(dx, dy)];
  };
  c.fillStyle = '#2c4514'; c.fillRect(0, 0, S, S);
  // Contour : tout le dessin reste dans la feuille.
  c.beginPath();
  for (let i = 0; i <= 1440; i++) { const a = (i / 1440 - 0.5) * TAU, [x, y] = P(a, leafEdge(a)); if (i) c.lineTo(x, y); else c.moveTo(x, y); }
  c.closePath(); c.save(); c.clip();
  // Marbrures : vert plus ou moins profond, quelques zones jaunissantes.
  for (let i = 0; i < 1800; i++) {
    const g = 0.75 + rng() * 0.5, yellow = rng() < 0.12 ? 1.35 : 1;
    c.fillStyle = `rgba(${44 * g * yellow | 0},${70 * g | 0},${20 * g | 0},0.09)`;
    c.beginPath(); c.arc(rng() * S, rng() * S, 10 + rng() * 70, 0, TAU); c.fill();
  }
  // Bord légèrement plus clair et jaune.
  c.strokeStyle = 'rgba(120,130,40,0.18)'; c.lineWidth = 26; c.stroke();
  const vein = (pts: [number, number][], w0: number, w1: number, alpha: number): void => {
    c.lineCap = 'round'; c.lineJoin = 'round';
    for (let i = 1; i < pts.length; i++) {
      const t = i / (pts.length - 1);
      c.strokeStyle = `rgba(92,114,44,${alpha})`; c.lineWidth = w0 + (w1 - w0) * t;
      c.beginPath(); c.moveTo(...pts[i - 1]!); c.lineTo(...pts[i]!); c.stroke();
    }
  };
  // Nervure qui avance pas à pas en tournant doucement, jusqu'à près du bord.
  const walk = (x: number, y: number, dir: number, bend: number, maxLen: number): [number, number][] => {
    const pts: [number, number][] = [[x, y]];
    for (let s = 0; s < maxLen; s += 4) {
      dir += bend + (rng() - 0.5) * 0.03;
      x += Math.sin(dir) * 4; y += Math.cos(dir) * 4;
      const [a, r] = polar(x, y);
      if (r > leafEdge(a) * 0.95) break;
      pts.push([x, y]);
    }
    return pts;
  };
  const tertiary: [number, number, number][] = [];
  for (const [lobe, , len] of LOBES) {
    const main = walk(S / 2, S / 2, lobe, 0, S);
    vein(main, 8, 2, 0.55);
    // Secondaires alternées vers les dents, recourbées vers la pointe du lobe.
    const n = Math.round(9 * len);
    for (let i = 1; i <= n; i++) {
      const at = main[Math.min(main.length - 1, Math.floor((i / (n + 1.5)) * main.length))]!;
      for (const side of [-1, 1]) {
        if ((i + (side > 0 ? 1 : 0)) % 2 && i > 2) continue;
        const sec = walk(at[0], at[1], lobe + side * (0.85 + rng() * 0.15), -side * 0.006, S * 0.4);
        vein(sec, 3, 1, 0.4);
        for (let k = 6; k < sec.length; k += 7) tertiary.push([sec[k]![0], sec[k]![1], lobe + side * 0.85]);
      }
    }
  }
  for (const [x, y, d] of tertiary) for (const side of [-1, 1]) vein(walk(x, y, d + side * (1.2 + rng() * 0.3), 0, 40 + rng() * 60), 1.3, 0.6, 0.2);
  // Réseau de mailles, très léger.
  for (let i = 0; i < 4000; i++) {
    const x = rng() * S, y = rng() * S, a = rng() * TAU, l = 6 + rng() * 14;
    c.strokeStyle = 'rgba(92,114,44,0.07)'; c.lineWidth = 0.9;
    c.beginPath(); c.moveTo(x, y); c.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l); c.stroke();
  }
  c.restore();
  const t = new CanvasTexture(canvas);
  t.colorSpace = SRGBColorSpace; t.wrapS = t.wrapT = RepeatWrapping; t.anisotropy = 8; t.flipY = false;
  return t;
}

// ============================================================================ scans
/** `tint` : correction de la couleur photographiée (multiplie la texture, linéaire). */
interface ScanSpec { file: string; node?: string; at: readonly [number, number, number]; scale?: number; yaw?: number; pitch?: number; roll?: number; profile: number; tint: RGB }
interface LoadedScan { spec: ScanSpec; maps: { color: Texture | null; normal: Texture | null; rough: Texture | null; arm: boolean }; geometry: BufferGeometry }

async function loadScan(base: string, spec: ScanSpec): Promise<LoadedScan> {
  // *_2k.webp.gltf : textures en WebP (EXT_texture_webp, tools/compress-textures.py) là où elles pèsent moins à fidélité
  // égale, JPEG d'origine ailleurs et en repli dans le fichier ; *_2k.gltf reste le scan Poly Haven inchangé.
  const gltf = await new GLTFLoader().loadAsync(`${base}${spec.file}/${spec.file}_2k.webp.gltf`);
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
  // Lumière qui traverse et lumière reçue de face (ciel et soleil), pour les détails visibles seulement à contre-jour.
  const key = C.field.lights[0]!;
  m.userData.glow = direct.add(through);
  m.userData.front = pmremTexture(C.env, normalWorld, float(1)).rgb.mul(C.envIntensity)
    .add((key.color as T).mul(max(float(0), normalWorld.dot(key.dir as T))).div(Math.PI));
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

/**
 * Faisceaux vasculaires d'un grain clair (photo en contre-jour) : partis du pédicelle (pôle v = 0), ils descendent sous la
 * peau le long des méridiens en se ramifiant, et se lisent en lignes sombres sur la pulpe allumée. Portés par la couleur
 * de la surface : la texture post-diffusion les garde nets ; à la lumière directe, ils restent à peine visibles.
 */
function grapeVeins(m: SubsurfaceMaterial, strength: number): void {
  const info = attribute('aFruit', 'vec4') as T, u = uv().x as T, v = uv().y as T;
  const warp = mx_noise_float(vec3(u.mul(5), v.mul(2.5), info.x.mul(40))).mul(0.45);
  // Faisceaux sous la peau, dans la pulpe : larges et flous, jamais un trait net.
  const lineAt = (n: number, w: number, shift: T): T => smoothstep(0.5 - w, 0.5, abs(u.mul(n).add(warp).add(shift).fract().sub(0.5))).pow(2);
  const main = lineAt(9, 0.07, info.x.mul(3)).mul(smoothstep(0.02, 0.1, v)).mul(smoothstep(0.98, 0.6, v));
  const branch = lineAt(18, 0.05, v.mul(1.3).add(info.x.mul(7))).mul(smoothstep(0.35, 0.6, v)).mul(smoothstep(0.98, 0.75, v)).mul(0.6);
  const vein = max(main, branch) as T;
  // Visibles seulement là où la lumière traverse le grain plus qu'elle ne l'éclaire de face (contre-jour).
  const lum = (c: T): T => dot(c, vec3(0.2126, 0.7152, 0.0722));
  const g = lum(m.userData.glow as T), f = lum(m.userData.front as T);
  const backlit = smoothstep(0.6, 0.92, g.div(g.add(f).max(1e-5)));
  m.colorNode = (m.colorNode as T).mul(float(1).sub(vein.mul(strength).mul(backlit))) as Node<'vec3'>;
}

/** Peau de raisin rosé : fond jaune-vert, marbrures rouges en plaques, ponctuations claires. */
function roseSkin(m: SubsurfaceMaterial): void {
  const info = attribute('aFruit', 'vec4') as T, p = positionGeometry.add(info.x.mul(31)) as T;
  const blush = smoothstep(-0.45, 0.35, mx_noise_float(p.mul(70)).add(mx_noise_float(p.mul(210)).mul(0.35)).add(info.x.sub(0.5).mul(0.8)));
  const base = mix(vec3(0.62, 0.55, 0.24), vec3(0.56, 0.09, 0.1), blush);
  const dots = smoothstep(0.62, 0.7, mx_noise_float(p.mul(900)));
  m.colorNode = (attribute('color', 'vec3') as T).mul(mix(base, vec3(0.75, 0.6, 0.45), dots.mul(0.4))) as Node<'vec3'>;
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
  const end = smoothstep(0.988, 0.997, uv().y).mul(0.55);
  const skin = mix(m.colorNode as T, vec3(bloom.r, bloom.g, bloom.b).mul(0.52), dust.mul(0.8));
  m.colorNode = mix(skin, vec3(0.22, 0.17, 0.07), end) as Node<'vec3'>;
}

/**
 * Duvet de framboise : microfibres blanches couchées sur chaque drupe (photos en macro). Les fibres sont les lignes de
 * niveau zéro de deux bruits (traits courbes et fins, ~0,2 mm) ; plus fines qu'un pixel, elles se fondent en leur
 * couverture moyenne : le voile blanchâtre et satiné que la framboise montre à distance, plus fort en lumière rasante
 * (sheen). Les fibres éclaircissent la couleur et la rugosité, pas l'éclairement : la texture post-diffusion les garde nettes.
 */
function raspberryFuzz(m: SubsurfaceMaterial): void {
  const q = positionGeometry.mul(2200) as T;
  // Ligne anticrénelée par la dérivée du bruit : plus fine qu'un pixel, elle pâlit (couverture) au lieu de grossir
  // en point blanc.
  const fibre = (o: T, w: number): T => {
    const n = mx_noise_float(q.add(o)) as T, aa = fwidth(n).max(1e-4) as T;
    return smoothstep(aa.add(w), float(0), abs(n)).mul(min(float(1), float(w).div(aa)));
  };
  const cover = max(fibre(vec3(0), 0.05), fibre(vec3(17.3, 5.1, 9.7), 0.035).mul(0.8)) as T;
  m.sheenNode = vec3(0.85, 0.7, 0.72).mul(cover.mul(0.5).add(0.08)) as Node<'vec3'>;
  m.colorNode = mix(m.colorNode as T, vec3(0.92, 0.8, 0.82), cover.mul(0.22)) as Node<'vec3'>;
  m.roughnessNode = mix(float(m.roughness), float(0.55), cover.mul(0.6)) as Node<'float'>;
}

/** Peau cellulaire en volume : creux fins, relief plus doux sous le film brillant et rugosité variable. */
function raspberryPores(m: SubsurfaceMaterial): void {
  const hash = (attribute('aFruit', 'vec4') as T).x;
  const q = (positionGeometry as T).mul(250 / 0.108).add(hash.mul(37.1));
  const resolved = smoothstep(0.77, 0.18, length(fwidth(q)));
  const tissue = filteredNoise(q.mul(0.19).add(10.4));
  const pores = smoothstep(0.15, 0.60, mx_worley_noise_float(q)) as T;
  const height = pores.mul(0.000075).mul(tissue.mul(0.35).add(0.9)).mul(resolved)
    .add(filteredNoise(q.mul(2.15).add(6.0)).mul(0.000009)).toVar();
  m.normalNode = reliefNormal(height.mul(0.68));
  m.clearcoatNormalNode = reliefNormal(height);
  m.roughnessNode = (m.roughnessNode as T).add(tissue.mul(0.054)).add(pores.oneMinus().mul(resolved).mul(0.025));
  m.clearcoatRoughnessNode = mix(float(m.clearcoatRoughness), float(0.115), resolved).add(tissue.mul(0.04));
  m.colorNode = (m.colorNode as T).mul(tissue.mul(0.09).add(1)).mul(pores.oneMinus().mul(resolved).mul(-0.055).add(1));
}

/**
 * Face coupée : on a tranché dans la chair, rien n'y est plat. Relief (normale) en trois échelles : vésicules ouvertes
 * (les sacs de jus, plus clairs sur la carte, dépassent), coupe inégale de quelques millimètres, grain fin. Le film de
 * jus (vernis) suit ce relief en l'adoucissant et porte des gouttelettes d'un demi-millimètre qui accrochent les reflets.
 */
function juiceFilm(m: MeshPhysicalNodeMaterial, height: Texture): void {
  const p = positionGeometry as T;
  // Carte de hauteur des vésicules (citrusTexture) : 0,25 mm du fond d'un quartier au sommet d'une vésicule.
  const sacs = (texture(height, uv()) as T).r;
  const cut = mx_noise_float(p.mul(45)).mul(0.0006).add(mx_noise_float(p.mul(130)).mul(0.0002)) as T;
  const grain = filteredNoise(p.mul(900)).mul(0.00006);
  m.normalNode = reliefNormal(sacs.mul(0.001).add(cut).add(grain)) as Node<'vec3'>;
  const bead = smoothstep(0.5, 0.85, mx_noise_float(p.mul(160).add(3.1))) as T;
  m.clearcoatNormalNode = reliefNormal(cut.mul(0.8).add(sacs.mul(0.0005)).add(bead.sqrt().mul(0.00028))) as Node<'vec3'>;
}

/**
 * Écorce d'agrume : pores (glandes à essence) en creux, un par 1,15 mm environ, 0,18 mm de profondeur, plus sombres et
 * plus mats que le zeste lisse et brillant qui les entoure ; peau bosselée à l'échelle de quelques millimètres. Sous le
 * pixel, les pores se fondent (pas de fourmillement de loin).
 */
function citrusPeel(m: MeshPhysicalNodeMaterial): void {
  const p = positionGeometry as T, q = p.mul(250 / 1.15) as T;
  const seen = smoothstep(1.5, 0.3, length(fwidth(q)));
  const pit = float(1).sub(smoothstep(0.06, 0.42, mx_worley_noise_float(q))).mul(seen) as T;
  const pebble = mx_noise_float(p.mul(70)).mul(0.0006).add(filteredNoise(p.mul(300).add(5.3)).mul(0.00018)) as T;
  m.normalNode = reliefNormal(pit.mul(-0.0007).add(pebble)) as Node<'vec3'>;
  m.roughnessNode = mix(float(m.roughness), float(0.66), pit);
  const blotch = mx_noise_float(p.mul(38).add(11.7)).mul(0.06).add(1);
  m.colorNode = (materialColor as T).mul(float(1).sub(pit.mul(0.3))).mul(blotch) as Node<'vec3'>;
}

/** Reuse the fruit display's cut faces and zest in the cocktail lighting. */
export function createCitrusGarnish(kind: 'lemon' | 'lime'): Group {
  const lemon = kind === 'lemon';
  const look = CITRUS[kind], seed = kind.length * 31 + 7;
  const face = new Part(), rind = new Part();
  const radius = (lemon ? 24 : 17) * MM, thickness = (lemon ? 6.5 : 6) * MM;
  const zest = new Color(look.zest);
  citrusSlice(face, rind, mulberry(seed), new Vector3(), new Vector3(0, 0, 1), radius, thickness, zest, look.segments, lemon);
  const { map, height } = citrusTexture(look, seed);
  const pulp = new MeshPhysicalNodeMaterial({ map, roughness: 0.18, clearcoat: 0.75, clearcoatRoughness: 0.12 });
  juiceFilm(pulp, height);
  pulp.emissiveNode = (texture(map, uv()) as T).rgb.mul(0.16);
  const [r, g, b] = look.flesh;
  const flesh = new Color().setRGB(r / 255, g / 255, b / 255, SRGBColorSpace);
  pulp.userData.subsurfaceLook = (o: OpenPBR, tex: (t: Texture, srgb: boolean) => NonNullable<OpenPBR['map']>): void => {
    o.map = tex(map, true);
    o.subsurfaceWeight = 0.14;
    o.subsurfaceColor = [flesh.r, flesh.g, flesh.b];
    o.subsurfaceRadius = 0.5 * MM;
  };
  pulp.addEventListener('dispose', () => { map.dispose(); height.dispose(); });
  const skin = new MeshPhysicalNodeMaterial({ color: zest, roughness: 0.34, clearcoat: 0.2 });
  citrusPeel(skin);
  skin.emissive.copy(zest).multiplyScalar(0.08);

  const fruit = new Group();
  fruit.name = lemon ? 'Tranche de citron' : 'Tranche de citron vert';
  const cut = new Mesh(face.geometry(), pulp);
  cut.name = 'Pulpe';
  const peel = new Mesh(rind.geometry(), skin);
  peel.name = 'Écorce';
  fruit.add(cut, peel);
  return fruit;
}

/**
 * Écorce d'un agrume à éplucher : zeste à pores (uv.x = 1), albédo blanc, mat et fibreux ailleurs. Le motif est pris sur
 * la position de repos (`aRest`) : il ne glisse pas sur le morceau qui se courbe.
 */
function peelSkin(m: SubsurfaceMaterial): void {
  const p = attribute('aRest', 'vec3') as T, zest = uv().x as T, q = p.mul(250 / 1.15) as T;
  const seen = smoothstep(1.5, 0.3, length(fwidth(q)));
  const pit = float(1).sub(smoothstep(0.06, 0.42, mx_worley_noise_float(q))).mul(seen).mul(zest) as T;
  const pebble = mx_noise_float(p.mul(70)).mul(0.0006).add(filteredNoise(p.mul(300).add(5.3)).mul(0.00018)).mul(zest) as T;
  const fibre = filteredNoise(p.mul(420)).mul(0.00012).mul(float(1).sub(zest)) as T;
  m.normalNode = reliefNormal(pit.mul(-0.0007).add(pebble).add(fibre)) as Node<'vec3'>;
  m.roughnessNode = mix(float(0.85), mix(float(m.roughness), float(0.66), pit), zest);
  const blotch = mx_noise_float(p.mul(38).add(11.7)).mul(0.06).add(1);
  m.colorNode = (materialColor as T).mul(float(1).sub(pit.mul(0.3))).mul(blotch) as Node<'vec3'>;
}

/**
 * Quartier d'agrume sous l'écorce : pulpe vue à travers sa membrane laiteuse, sacs de jus devinés (cellules de 2,4 mm),
 * filaments d'albédo restés collés le long des méridiens.
 */
function segmentSkin(m: SubsurfaceMaterial, flesh: Color, membrane: Color): void {
  const p = positionGeometry as T, ring = length(p.xz).max(1e-5) as T;
  const q = vec3(p.x.div(ring).mul(7), p.z.div(ring).mul(7), p.y.mul(11)) as T;
  const strand = smoothstep(0.0, 0.6, mx_noise_float(q).add(mx_noise_float(q.mul(vec3(3.1, 3.1, 1.4)).add(4.2)).mul(0.5))) as T;
  const sac = mx_worley_noise_float(p.mul(250 / 2.4)) as T;
  const pulp = vec3(flesh.r, flesh.g, flesh.b).mul(sac.mul(0.4).add(0.72));
  m.colorNode = mix(pulp, vec3(membrane.r, membrane.g, membrane.b), strand.mul(0.6).add(0.16)) as Node<'vec3'>;
  m.normalNode = reliefNormal(sac.mul(0.0003).add(strand.mul(0.00035))) as Node<'vec3'>;
  m.roughnessNode = mix(float(m.roughness), float(0.72), strand);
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
  bunches: { crown: readonly [number, number, number]; axis: readonly [number, number, number]; length: number; radius: number; count: number; white: boolean; rose?: boolean }[];
  raspberries: { at: readonly [number, number, number]; dir: readonly [number, number, number]; scale: number }[];
  sprigs: { from: readonly [number, number, number]; to: readonly [number, number, number]; count: number }[];
  leaves: { at: readonly [number, number, number]; R: number; yaw: number; tilt: number }[];
  scans: { key: keyof typeof SCANS; at: readonly [number, number, number]; yaw?: number; pitch?: number; roll?: number; scale?: number }[];
  /** Tranches d'agrume : debout (face au contre-jour, `yaw` autour de la verticale) ou à plat. */
  slices?: { kind: keyof typeof CITRUS; at: readonly [number, number, number]; standing: boolean; yaw: number; lean?: number }[];
  /** Tas de groseilles à maquereau posées, tassées dans un disque. */
  gooseberries?: { at: readonly [number, number, number]; count: number; spread: number }[];
  /** Agrumes entiers à éplucher, posés sur la planche. */
  peelable?: { kind: keyof typeof CITRUS; at: readonly [number, number, number]; pieces: number }[];
  /** Physalis : `open` ouvre le calice (0 fermé, 1 ouvert). */
  physalis?: { at: readonly [number, number, number]; yaw: number; open: number; husk?: boolean }[];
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
  'fruit-raisin-rose': {
    board: 1, orbit: 1.7, height: 0.34, focus: 1.7, raspberries: [], sprigs: [], scans: [], leaves: [{ at: [-0.08, 0.012, 0.05], R: 0.46, yaw: 1.4, tilt: 0.05 }],
    bunches: [{ crown: [-0.42, 0, -0.08], axis: [1, 0, 0.15], length: 0.84, radius: 0.2, count: 84, white: false, rose: true }],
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
    board: 0.62, orbit: 1.0, height: 0.32, focus: 1.0, bunches: [], raspberries: [], scans: [], leaves: [],
    sprigs: [{ from: [-0.3, 0.02, -0.08], to: [0.28, 0.02, 0.06], count: 15 }, { from: [-0.24, 0.02, 0.16], to: [0.3, 0.02, -0.14], count: 13 }],
  },
  'fruit-agrumes': {
    board: 0.9, orbit: 1.6, height: 0.5, focus: 1.6, bunches: [], raspberries: [], sprigs: [], leaves: [], scans: [],
    slices: [
      { kind: 'pink', at: [-0.36, 0, -0.14], standing: true, yaw: 0.25, lean: 0.06 }, { kind: 'orange', at: [0.02, 0, -0.1], standing: true, yaw: -0.12, lean: 0.05 },
      { kind: 'lemon', at: [0.3, 0, -0.02], standing: true, yaw: 0.3, lean: 0.07 }, { kind: 'lime', at: [0.5, 0, 0.06], standing: true, yaw: -0.2, lean: 0.05 },
      { kind: 'orange', at: [-0.2, 0, 0.22], standing: false, yaw: 0 }, { kind: 'lemon', at: [0.12, 0, 0.24], standing: false, yaw: 0 },
      { kind: 'lime', at: [0.36, 0, 0.28], standing: false, yaw: 0 },
    ],
  },
  'fruit-physalis': {
    board: 0.62, orbit: 0.9, height: 0.42, focus: 0.9, bunches: [], raspberries: [], sprigs: [], leaves: [], scans: [],
    physalis: [
      { at: [-0.19, 0, -0.06], yaw: 0.4, open: 0.95 }, { at: [0.02, 0, -0.13], yaw: -0.6, open: 0.6 }, { at: [0.21, 0, -0.04], yaw: 2.3, open: 0.3 },
      { at: [-0.08, 0, 0.12], yaw: 1.3, open: 0.8 }, { at: [0.13, 0, 0.13], yaw: 0, open: 0, husk: false },
    ],
  },
  'fruit-maquereau': {
    board: 0.62, orbit: 0.85, height: 0.36, focus: 0.85, bunches: [], raspberries: [], sprigs: [], leaves: [], scans: [],
    gooseberries: [{ at: [0, 0, 0], count: 11, spread: 0.11 }],
  },
  'fruit-scans': {
    board: 0.9, orbit: 1.9, height: 0.26, focus: 1.9, bunches: [], raspberries: [], sprigs: [], leaves: [],
    scans: [
      { key: 'apple', at: [-0.24, 0, -0.08], yaw: 0.6 }, { key: 'pearA', at: [0.2, 0, -0.16], yaw: 2, pitch: 1.2 }, { key: 'pearB', at: [0.46, 0, 0.02], yaw: 4, pitch: 0.2 },
      { key: 'lemon', at: [-0.52, 0, 0.14], yaw: 1 }, { key: 'lime', at: [0.08, 0, 0.2], yaw: 1 }, { key: 'lychee', at: [-0.15, 0, 0.3], yaw: 0.5 },
    ],
  },
  'fruit-orange': {
    board: 0.62, orbit: 1.5, height: 0.3, focus: 1.5, bunches: [], raspberries: [], sprigs: [], leaves: [], scans: [],
    peelable: [{ kind: 'orange', at: [0, 0, 0], pieces: 14 }],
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
  /** Fruits scannés, un maillage chacun (remplis par `attach`) : ceux que src/studio/fruitSoft.ts rend mous. */
  readonly scanMeshes: Mesh[];
  /** Agrumes à éplucher (remplis par `attach`) : src/studio/fruitPeel.ts. */
  readonly peelable: PeelableFruit[];
  attach(env: Texture, key: DirectionalLight, keyEnvIntensity: () => number): void;
  apply(): void;
  /**
   * Part du contre-jour laissée par le rétroéclairage du volet Lumière (1 : son réglage d'origine, 0 : éteint). Sans ce
   * lien, la lumière qui traverse les fruits restait allumée quand toutes les lumières de la page étaient coupées.
   */
  setBackScale(k: number): void;
  /**
   * Fruits mouillés (src/studio/fruitWet.ts) : buée et perles d'eau, 0–1 chacune. Graphe compilé au chargement (pas de
   * saccade au premier usage) ; à sec, les perles ne sont pas calculées.
   */
  setWet(fog: number, drops: number): void;
  update(renderer: WebGPURenderer): void;
  dispose(): void;
}

export async function createFruitScene(id: StudioFruitId, base = 'fruits/'): Promise<FruitScene> {
  const experiment = id === 'fruit-framboises' ? new URLSearchParams(globalThis.location?.search).get('framboise') : null;
  const originalMacro = experiment === 'reference' || experiment === 'direction' || experiment === 'fibres';
  const grazingFuzz = experiment === 'detail';
  const fineFuzz = grazingFuzz || experiment === 'detail-v1';
  const macro = originalMacro || experiment === 'forme' || experiment === 'peau' || fineFuzz;
  const microrelief = !macro || experiment === 'peau' || fineFuzz;
  const rounded = !originalMacro;
  const stockLayout = LAYOUTS[id];
  const L: Layout = macro ? {
    ...stockLayout,
    orbit: 0.55, height: 0.12,
    raspberries: [{ at: [0, 0.047, 0], dir: [0, 1, 0.12], scale: 1 }],
  } : stockLayout;
  const rng = mulberry(id.length * 7919 + 13);
  const microfibres = macro && experiment !== 'reference' && experiment !== 'direction' ? new Part() : undefined;
  const parts = {
    black: new Part(), white: new Part(), drupe: new Part(), currant: new Part(), stem: new Part(), hair: new Part(), leaf: new Part(),
    rose: new Part(), orange: new Part(), lemon: new Part(), lime: new Part(), pink: new Part(), rind: new Part(), goose: new Part(), physalis: new Part(), husk: new Part(),
  };
  const blockers: Blocker[] = [];
  const V = (a: readonly [number, number, number]): Vector3 => new Vector3(a[0], a[1], a[2]);
  for (const b of L.bunches) grapeBunch({
    crown: V(b.crown), axis: V(b.axis), length: b.length, radius: b.radius, count: b.count, berry: 9.6 * MM, part: b.rose ? parts.rose : b.white ? parts.white : parts.black, stems: parts.stem,
    color: b.white ? new Color(0.56, 0.58, 0.26) : new Color(0.05, 0.022, 0.07), blockers, rng, seeds: true,
  });
  const berryBlockers = blockers.length;
  const raspberryDetail = { rounded, macro, microfibres, fineFuzz, grazingFuzz };
  for (const r of L.raspberries) raspberry(parts.drupe, parts.hair, blockers, rng, V(r.at), V(r.dir), r.scale, raspberryDetail);
  const berryBlockersEnd = blockers.length;
  for (const s of L.sprigs) currants(parts.currant, parts.stem, blockers, rng, V(s.from), V(s.to), s.count);
  for (const l of L.leaves) vineLeaf(parts.leaf, parts.stem, rng, V(l.at), l.R, l.yaw, l.tilt);
  // Tranches : rayon et épaisseur (mm), écorce.
  const CUT: Record<keyof typeof CITRUS, { R: number; t: number; zest: Color }> = {
    orange: { R: 38, t: 7, zest: new Color(0.78, 0.17, 0.008) }, lemon: { R: 29, t: 6.5, zest: new Color(0.84, 0.6, 0.012) },
    lime: { R: 25, t: 6, zest: new Color(0.045, 0.17, 0.012) }, pink: { R: 52, t: 8, zest: new Color(0.84, 0.33, 0.04) },
  };
  for (const s of L.slices ?? []) {
    const k = CUT[s.kind], R = k.R * MM, t = k.t * MM, lean = s.lean ?? 0;
    // Debout : la tranche repose sur son écorce, un peu penchée en arrière ; à plat : sur une face.
    const facing = s.standing ? new Vector3(Math.sin(s.yaw) * Math.cos(lean), Math.sin(lean), Math.cos(s.yaw) * Math.cos(lean)) : new Vector3(0.02, 1, -0.01);
    const up = s.standing ? 1.025 * R * Math.cos(lean) + 0.5 * t * Math.sin(lean) : 0.5 * t;
    citrusSlice(parts[s.kind], parts.rind, rng, V(s.at).add(new Vector3(0, up, 0)), facing, R, t, k.zest, CITRUS[s.kind].segments);
  }
  for (const g of L.gooseberries ?? []) {
    const pile = Array.from({ length: g.count }, () => {
      const r = Math.sqrt(rng()) * g.spread, a = rng() * TAU, R = (8.4 + rng() * 2.2) * MM;
      return { p: V(g.at).add(new Vector3(r * Math.cos(a), R, r * Math.sin(a))), R, yaw: rng() * TAU };
    });
    // Tassement à plat : les grains se touchent sans se traverser (grand axe couché, marge pour la longueur).
    for (let it = 0; it < 200; it++) for (let i = 0; i < pile.length; i++) for (let j = i + 1; j < pile.length; j++) {
      const a = pile[i]!, b = pile[j]!, d = new Vector3(b.p.x - a.p.x, 0, b.p.z - a.p.z), m = (a.R + b.R) * 1.12, l = d.length();
      if (l < m && l > 1e-6) { d.multiplyScalar((m - l) / l / 2); a.p.sub(d); b.p.add(d); }
    }
    for (const b of pile) gooseberry(parts.goose, parts.stem, parts.hair, blockers, rng, b.p, new Vector3(Math.cos(b.yaw), 0.12, Math.sin(b.yaw)), b.R);
  }
  const wholes = (L.peelable ?? []).map((f) => wholeCitrus(f.kind, rng, V(f.at), CUT[f.kind].R * MM, CUT[f.kind].zest, f.pieces));
  for (const f of L.physalis ?? []) physalis(parts.physalis, parts.husk, parts.stem, blockers, rng, V(f.at), (7.5 + rng() * 1.5) * MM, f.yaw, f.open, f.husk ?? true);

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
  // Posés sur la planche. La disposition met y = 0 au sommet de la boîte de la planche, que son rebord relève : la plupart
  // des fruits flottaient de ~0,02 au-dessus du bois. Chaque ensemble descend jusqu'à toucher la vraie surface (lancer de
  // rayon sous ses points les plus bas) : les pièces procédurales ensemble (les tiges vont des grappes aux groseilles et aux
  // feuilles), les framboises entre elles, chaque scan seul. Avant l'occlusion, qui suit les obstacles déplacés.
  {
    const board = new Mesh(boardScan.geometry); board.updateMatrixWorld(true);
    const rc = new Raycaster(), down = new Vector3(0, -1, 0), from = new Vector3();
    const gapOf = (ps: readonly Part[]): number => {
      let gap = Infinity;
      for (const p of ps) {
        if (!p.count) continue;
        let minY = Infinity;
        for (let i = 1; i < p.pos.length; i += 3) minY = Math.min(minY, p.pos[i]!);
        const low: number[] = [];
        for (let i = 0; i < p.count; i++) if (p.pos[i * 3 + 1]! < minY + 0.004) low.push(i);
        const step = Math.max(1, Math.floor(low.length / 64));
        for (let k = 0; k < low.length; k += step) {
          const i = low[k]! * 3;
          rc.set(from.set(p.pos[i]!, boardTop + 1, p.pos[i + 2]!), down);
          const hit = rc.intersectObject(board, false)[0];
          if (hit) gap = Math.min(gap, p.pos[i + 1]! - (hit.point.y - boardTop));
        }
      }
      return gap;
    };
    const drop = (ps: readonly Part[], owned: (b: Blocker) => boolean, extra?: Part): void => {
      const gap = gapOf(ps);
      if (!(gap > 0.0005 && gap < 0.1)) return;
      for (const p of extra ? [...ps, extra] : ps) for (let i = 1; i < p.pos.length; i += 3) p.pos[i] = p.pos[i]! - gap;
      for (const b of blockers) if (owned(b)) b.c.y -= gap;
    };
    const berries = L.raspberries.length && !L.gooseberries?.length ? [parts.drupe, parts.hair] : [parts.drupe];
    const isBerry = (b: Blocker): boolean => { const i = blockers.indexOf(b); return i >= berryBlockers && i < berryBlockersEnd; };
    const scanOwners = new Set<number>();
    for (let i = blockers.length - scanParts.length; i < blockers.length; i++) scanOwners.add(blockers[i]!.owner);
    drop(Object.values(parts).filter((p) => !berries.includes(p)), (b) => !isBerry(b) && !scanOwners.has(b.owner));
    drop(berries, isBerry, microfibres);
    scanParts.forEach((p, k) => { const owner = blockers[blockers.length - scanParts.length + k]!.owner; drop([p], (b) => b.owner === owner); });
    for (const f of wholes) {
      rc.set(from.set(f.center.x, boardTop + 1, f.center.z), down);
      const hit = rc.intersectObject(board, false)[0];
      if (hit) f.center.y += hit.point.y - boardTop;
    }
  }
  const t0 = performance.now();
  // Le duvet n'a pas d'ombre propre à cette échelle : le compter triplerait le calcul.
  if (macro && experiment !== 'reference') parts.drupe.bentNormals = new Float32Array(parts.drupe.count * 3);
  const surfaces = [...Object.values(parts).filter((p) => p !== parts.hair), ...scanParts];
  bakeOcclusion(surfaces, blockers, 0, 0.09, macro ? 64 : 14);
  const bakeMs = performance.now() - t0;

  // Cadre des cartes d'épaisseur : sphère englobante des fruits, hors planche.
  const all = [...Object.values(parts), ...scanParts].filter((p) => p.count > 0);
  const bounds = new Vector3(), lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity), v = new Vector3();
  for (const p of all) for (let i = 0; i < p.count; i += 7) { v.fromArray(p.pos, i * 3); lo.min(v); hi.max(v); }
  for (const f of wholes) { lo.min(v.copy(f.center).subScalar(f.R)); hi.max(v.copy(f.center).addScalar(f.R)); }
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
  const scanMeshes: Mesh[] = [];
  const peelable: PeelableFruit[] = [];
  const add = (part: Part, material: SubsurfaceMaterial | MeshPhysicalNodeMaterial, name: string, shadow = true): Mesh | null => {
    if (!part.count) return null;
    // Reflets stables sous les reliefs fins (vésicules, duvet, pores, nervures) : rugosité élargie par la normale.
    if (material instanceof SubsurfaceMaterial) {
      material.roughnessNode = specularAA((material.roughnessNode ?? float(material.roughness)) as Node<'float'>, (material.normalNode ?? normalView) as Node<'vec3'>);
      if (material.clearcoat > 0) material.clearcoatRoughnessNode = specularAA((material.clearcoatRoughnessNode ?? float(material.clearcoatRoughness)) as Node<'float'>, (material.clearcoatNormalNode ?? normalView) as Node<'vec3'>);
    }
    const g = part.geometry();
    geometries.push(g);
    materials.push(material);
    // Buée et perles d'eau (posées en fin d'attach), sauf sur le duvet (poils transparents).
    if (name !== 'duvet' && name !== 'microfibres') wettable.push(material);
    const mesh = new Mesh(g, material);
    mesh.name = name;
    mesh.castShadow = shadow; mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    group.add(mesh);
    if (shadow) field.add(g.clone().translate(0, group.position.y, 0));
    return mesh;
  };

  let environmentLevel = (): number => 1;
  let backScale = 1;
  const wetFog = uniform(0), wetDrops = uniform(0);
  const wettable: (SubsurfaceMaterial | MeshPhysicalNodeMaterial)[] = [];
  const scene: FruitScene = {
    id, group, stage, back, controls, orbit: L.orbit, height: L.height, boardTop,
    stats: { triangles: [...all, ...wholes.flatMap((f) => [...f.patches, ...f.segments])].reduce((n, p) => n + p.idx.length / 3, 0) + (microfibres?.idx.length ?? 0) / 3, bakeMs },
    scanMeshes, peelable,
    attach(env, key, keyEnvIntensity) {
      field.lights[0]!.light = key;
      const C: MaterialContext = { env, envIntensity, amount, stage, field, radius: radiusU };
      const grape = (profile: number, bloom: Color, dust: number, rough: number, skin?: RGB,
        o: { seen?: number; veins?: number; before?: (m: SubsurfaceMaterial) => void } = {}): SubsurfaceMaterial => {
        const m = subsurfaceMaterial(C, profile, {
          roughness: rough, coat: 0.1, coatRoughness: 0.4, sheen: bloom, sheenRoughness: 0.55, seeds: true, relief: 0.000012,
          // Peau noire opaque : pépins invisibles ; raisins clairs : visibles à travers la pulpe.
          seen: o.seen ?? (skin ? 0 : 0.5),
          ...(skin ? { skin, ptSubsurface: 0.55 } : {}),
          pt: (p) => { p.coatWeight = 0.1; p.coatRoughness = 0.4; p.fuzzWeight = dust; p.fuzzColor = [bloom.r, bloom.g, bloom.b]; p.fuzzRoughness = 0.55; },
        });
        o.before?.(m);
        if (o.veins) grapeVeins(m, o.veins);
        grapeSkin(m, bloom, dust);
        return m;
      };
      // Raisin noir : peau d'anthocyanes presque noire sur une pulpe claire ; la lumière qui la traverse ressort rubis.
      add(parts.black, grape(P.black, new Color(0.3, 0.34, 0.5), 0.95, 0.3, [0.05, 0.022, 0.07]), 'raisin-noir');
      // Raisin blanc : peau jaune-vert pâle ; la pulpe (profil) donne la lueur vert-citron du contre-jour.
      add(parts.white, grape(P.white, new Color(0.7, 0.7, 0.56), 0.4, 0.26, [0.5, 0.58, 0.25], { veins: 0.28, seen: 0.5 }), 'raisin-blanc');
      // Raisin rosé : marbrures rouges, pruine blanche épaisse (photos : grappe rose pastel en contre-jour).
      // Peau : la marbrure (roseSkin) remplace la couleur en temps réel ; Mutracer reçoit sa teinte moyenne (banc).
      add(parts.rose, grape(P.rose, new Color(0.86, 0.82, 0.86), 0.75, 0.26, [0.58, 0.3, 0.17], { seen: 0.35, veins: 0.25, before: roseSkin }), 'raisin-rose');
      const drupe = subsurfaceMaterial(C, P.raspberry, {
        roughness: 0.3, coat: 0.5, coatRoughness: 0.18, sheen: new Color(0.86, 0.72, 0.74), sheenRoughness: 0.55, seeds: true, relief: microrelief ? 0 : 0.00002,
        pt: (o) => { o.coatWeight = 0.5; o.coatRoughness = 0.18; o.fuzzWeight = 0.6; o.fuzzColor = [0.86, 0.72, 0.74]; o.fuzzRoughness = 0.6; },
      });
      raspberryFuzz(drupe);
      if (microrelief) raspberryPores(drupe);
      if (parts.drupe.bentNormals) {
        // Les fruits ne font que translater. La normale courbée oriente l'ambiance diffuse vers les directions ouvertes.
        // Le rapport conserve l'AO scalaire et l'énergie d'une ambiance uniforme. Ombres directes et reflets inchangés.
        const bent = (attribute('aBentNormal', 'vec3') as T).normalize();
        const geometric = (attribute('normal', 'vec3') as T).normalize();
        const bentWorld = normalWorld.add(bent.sub(geometric)).normalize();
        const neutral = pmremTexture(env, normalWorld, float(1)).rgb;
        const visible = pmremTexture(env, bentWorld, float(1)).rgb;
        drupe.indirectDiffuseScaleNode = visible.add(0.025).div(neutral.add(0.025)).clamp(0.25, 4) as Node<'vec3'>;
      }
      add(parts.drupe, drupe, 'framboises');
      const cur = subsurfaceMaterial(C, P.currant, {
        // Peau fine et presque transparente : peu de diffus en surface, la couleur vient de la pulpe éclairée.
        // through 0,5 : réglé sur Mutracer (gros plan, 256 spp) ; la forme fermée surestime la sortie d'un grain de 1 cm.
        roughness: 0.2, coat: 0.7, coatRoughness: 0.1, seeds: true, seen: 0.55, through: 0.5, skin: [0.4, 0.016, 0.022], ptSubsurface: 0.7, pt: (o) => { o.coatWeight = 0.7; o.coatRoughness = 0.1; },
      });
      currantSkin(cur);
      add(parts.currant, cur, 'groseilles');
      add(parts.stem, subsurfaceMaterial(C, P.plant, { roughness: 0.62, relief: 0.00004, through: 0.12, specular: 0.35, plain: true, ptSubsurface: 0.2, pt: () => {} }), 'tiges');
      if ((!macro || fineFuzz) && L.raspberries.length && !L.gooseberries?.length) {
        // Les longs styles sont secs. Leur extrémité brunit et ne transmet pas le rouge de la pulpe.
        const m = new MeshPhysicalNodeMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.67, specularIntensity: 0.35 });
        const tip = smoothstep(7.1, 8, uv().y);
        m.colorNode = mix(vec3(1, 0.96, 0.83), vec3(0.36, 0.27, 0.21), tip);
        add(parts.hair, m, 'duvet', false);
      } else add(parts.hair, subsurfaceMaterial(C, P.raspberry, { roughness: 0.5, plain: true, ptSubsurface: 0.3, pt: () => {} }), 'duvet', false);
      if (microfibres) {
        const m = new MeshPhysicalNodeMaterial({
          color: 0xffffff, vertexColors: true, roughness: fineFuzz ? 0.86 : 0.66, specularIntensity: fineFuzz ? 0.16 : 1, sheen: 0.55,
          sheenColor: new Color(0.92, 0.70, 0.70), sheenRoughness: 0.65, side: fineFuzz ? DoubleSide : FrontSide,
        });
        // La normale hérite de la peau au pied du poil, indépendamment du côté visible du ruban.
        if (fineFuzz) m.normalNode = normalViewGeometry;
        const view = (cameraPosition as T).sub(positionWorld).normalize();
        const nv = view.dot(normalWorld).abs();
        const rim = float(1).sub(smoothstep(0.10, 0.78, nv));
        const scattered = field.lights.reduce<T>((sum, light) => {
          const lightView = view.dot(light.dir);
          const alignment = lightView.negate().max(0).pow(3);
          if (!grazingFuzz) return sum.add((light.color as T).mul(alignment));
          // Les fibres dépassent de la peau et accrochent aussi une source latérale presque tangente.
          const nl = (normalWorld as T).dot(light.dir);
          const side = float(1).sub(smoothstep(0.09, 0.62, nl.abs())).mul(smoothstep(-0.43, -0.09, nl));
          const sideView = float(1).sub(smoothstep(0.24, 0.91, lightView).mul(0.86));
          const power = alignment.mul(rim.mul(0.48).add(0.62)).add(side.mul(sideView).mul(rim.mul(0.85).add(0.60)));
          return sum.add((light.color as T).mul(power));
        }, vec3(0));
        const grazing = fineFuzz && !grazingFuzz ? float(1).sub(nv).mul(0.72).add(0.28) : float(1);
        const direct = scattered.mul(grazing).mul(grazingFuzz ? vec3(0.185, 0.142, 0.12) : vec3(0.11, 0.068, 0.055));
        const ambient = pmremTexture(env, normalWorld, float(1)).rgb.mul(envIntensity).mul(vec3(0.12, 0.085, 0.075));
        m.emissiveNode = (fineFuzz ? direct.add(ambient) : direct) as Node<'vec3'>;
        add(microfibres, m, 'microfibres', false);
      }
      if (parts.leaf.count) {
        const map = leafTexture();
        textures.push(map);
        const m = subsurfaceMaterial(C, P.plant, {
          roughness: 0.48, wrap: 1, side: DoubleSide, map, specular: 0.45, plain: true, ptSubsurface: 0.45,
          // Feuille : paroi mince (OpenPBR thin-walled) : la diffusion devient une transmission diffuse des deux côtés.
          pt: (o, tex) => { o.map = tex(map, true) as never; o.doubleSided = true; o.geometryThinWalled = true; },
        });
        // Nervures en creux (plus claires sur la carte), limbe gaufré entre elles.
        m.normalNode = reliefNormal((texture(map, uv()) as T).g.mul(-0.00012).add(filteredNoise(positionGeometry.mul(240) as T).mul(0.00003))) as Node<'vec3'>;
        add(parts.leaf, m, 'feuilles');
      }
      for (const kind of Object.keys(CITRUS) as (keyof typeof CITRUS)[]) {
        if (!parts[kind].count) continue;
        const { map, height } = citrusTexture(CITRUS[kind], kind.length * 31 + 7);
        textures.push(map, height);
        // Face coupée : jus brillant, vésicules en relief ; la carte colore la lumière transmise (`filter`).
        const face = subsurfaceMaterial(C, P.citrus, {
          roughness: 0.14, coat: 1, coatRoughness: 0.03, map, plain: true, filter: true, ptSubsurface: 0.6,
          // Mutracer ne texture pas la couleur de diffusion : celle de la pulpe (linéaire), la carte passe par la part diffuse.
          pt: (o, tex) => { o.map = tex(map, true) as never; o.coatWeight = 1; o.coatRoughness = 0.03; const [r, g, b2] = CITRUS[kind].flesh; const lin = new Color().setRGB(r / 255, g / 255, b2 / 255, SRGBColorSpace); o.subsurfaceColor = [lin.r, lin.g, lin.b]; },
        });
        juiceFilm(face, height);
        add(parts[kind], face, `tranche-${kind}`);
      }
      const peel = subsurfaceMaterial(C, P.peel, { roughness: 0.34, plain: true, filter: true, ptSubsurface: 0.4, pt: () => {} });
      citrusPeel(peel);
      add(parts.rind, peel, 'ecorces');
      if (parts.goose.count) {
        const m = subsurfaceMaterial(C, P.gooseberry, {
          roughness: 0.3, coat: 0.35, coatRoughness: 0.2, seeds: true, seen: 0.5, skin: [0.36, 0.5, 0.12], sheen: new Color(0.45, 0.5, 0.35), sheenRoughness: 0.7,
          ptSubsurface: 0.65, pt: (o) => { o.coatWeight = 0.35; o.coatRoughness = 0.2; },
        });
        gooseberrySkin(m);
        add(parts.goose, m, 'groseilles-maquereau');
      }
      add(parts.physalis, subsurfaceMaterial(C, P.physalis, {
        roughness: 0.26, coat: 0.45, coatRoughness: 0.12, seeds: true, seen: 0.35, skin: [0.78, 0.3, 0.02], ptSubsurface: 0.6,
        pt: (o) => { o.coatWeight = 0.45; o.coatRoughness = 0.12; o.subsurfaceColor = [0.86, 0.4, 0.05]; },
      }), 'physalis');
      if (parts.husk.count) {
        const map = huskTexture();
        textures.push(map);
        add(parts.husk, subsurfaceMaterial(C, P.husk, {
          roughness: 0.78, wrap: 1, side: DoubleSide, map, specular: 0.3, plain: true, filter: true, ptSubsurface: 0.5,
          pt: (o, tex) => { o.map = tex(map, true) as never; o.doubleSided = true; o.geometryThinWalled = true; },
        }), 'calices');
      }
      for (const [i, s] of scans.entries()) {
        const { color, normal, rough } = s.maps;
        for (const t of [color, normal, rough]) if (t) textures.push(t);
        const scanMesh = add(scanParts[i]!, subsurfaceMaterial(C, s.spec.profile, {
          roughness: 1, coat: 0.15, coatRoughness: 0.25, map: color, normalMap: normal, roughnessMap: rough, plain: true, ptSubsurface: 0.5, filter: true,
          pt: (o, tex) => {
            if (color) o.map = tex(color, true) as never;
            if (normal) o.normalMap = tex(normal, false) as never;
            if (rough) { o.roughnessMap = tex(rough, false) as never; o.specularRoughness = 1; }
            o.coatWeight = 0.15; o.coatRoughness = 0.25;
          },
        }), s.spec.file);
        if (scanMesh) scanMeshes.push(scanMesh);
      }
      for (const f of wholes) {
        const look = CITRUS[f.kind], zest = CUT[f.kind].zest;
        const flesh = new Color().setRGB(look.flesh[0] / 255, look.flesh[1] / 255, look.flesh[2] / 255, SRGBColorSpace);
        const rind = subsurfaceMaterial(C, P.peel, { roughness: 0.34, plain: true, filter: true, ptSubsurface: 0.4, pt: (o) => { o.baseColor = [zest.r, zest.g, zest.b]; } });
        peelSkin(rind);
        const pulp = subsurfaceMaterial(C, P.citrus, {
          roughness: 0.42, coat: 0.2, coatRoughness: 0.35, plain: true, filter: true, ptSubsurface: 0.6,
          pt: (o) => { o.baseColor = [flesh.r, flesh.g, flesh.b]; o.subsurfaceColor = [flesh.r, flesh.g, flesh.b]; o.coatWeight = 0.2; o.coatRoughness = 0.35; },
        });
        segmentSkin(pulp, flesh, new Color(look.membrane));
        for (const m of [rind, pulp]) {
          m.roughnessNode = specularAA((m.roughnessNode ?? float(m.roughness)) as Node<'float'>, (m.normalNode ?? normalView) as Node<'vec3'>);
          if (m.clearcoat > 0) m.clearcoatRoughnessNode = specularAA(float(m.clearcoatRoughness) as Node<'float'>, normalView);
          materials.push(m); wettable.push(m);
        }
        // Un maillage par morceau, autour du centre du fruit : le geste les déplace et les déforme un à un.
        const piece = (part: Part, material: SubsurfaceMaterial, name: string, thick: boolean): Mesh => {
          const g = part.geometry();
          g.setAttribute('aRest', new BufferAttribute((g.getAttribute('position')!.array as Float32Array).slice(), 3));
          geometries.push(g);
          const mesh = new Mesh(g, material);
          mesh.name = name;
          mesh.castShadow = true; mesh.receiveShadow = true;
          mesh.frustumCulled = false;
          mesh.position.copy(f.center);
          group.add(mesh);
          // Cartes d'épaisseur : le fruit entier, vu par son écorce (elles ne suivent pas l'épluchage).
          if (thick) field.add(g.clone().translate(f.center.x, f.center.y + group.position.y, f.center.z));
          return mesh;
        };
        peelable.push({
          center: f.center.clone(), radius: f.R,
          peels: f.patches.map((p, i) => piece(p, rind, `ecorce-${i}`, true)), peelDirs: f.dirs,
          segments: f.segments.map((p, i) => piece(p, pulp, `quartier-${i}`, false)), segmentDirs: f.out,
        });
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
      // En dernier, sur les matériaux finis : après l'anti-crénelage des reflets, l'eau reste lisse.
      for (const m of wettable) wetSkin(m, wetFog, wetDrops);
      scene.apply();
    },
    apply() {
      const c = controls;
      stage.enabled.value = c.enabled ? 1 : 0;
      stage.radius.value = c.diffusion;
      radiusU.value = c.diffusion;
      amount.value = c.enabled ? c.translucency : 0;
      back.intensity = c.backlight * backScale;
      const a = c.backAzimuth * Math.PI / 180, el = 0.34;
      back.position.set(Math.cos(el) * Math.sin(a), Math.sin(el), Math.cos(el) * Math.cos(a)).multiplyScalar(6).add(back.target.position);
      back.updateMatrixWorld();
      back.shadow.needsUpdate = true;
    },
    setBackScale(k) { backScale = Math.max(0, k); scene.apply(); },
    setWet(fog, drops) {
      wetFog.value = Math.max(0, Math.min(1, fog)); wetDrops.value = Math.max(0, Math.min(1, drops));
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
