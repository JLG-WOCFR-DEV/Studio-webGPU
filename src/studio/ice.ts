// Glaçons du bac (catégorie « Canettes ») : aspect givré et fonte.
//
// Glace de congélateur (recherches) : la surface porte une fine couche de givre (cristaux déposés par l'air humide du
// congélateur), qui la rend mate et blanche ; le cœur est laiteux (l'eau gèle de l'extérieur vers l'intérieur et chasse
// l'air dissous vers le centre, en bulles qui diffusent la lumière). En fondant, le givre devient un film d'eau : surface
// lisse et brillante, glace plus claire, perles d'eau, arêtes qui s'arrondissent, cubes qui rapetissent, eau de fonte
// au fond du bac.
//
// Rendu : les glaçons sont le verre de la scène (ior de la glace). Le givre passe par la couche de surface du verre
// (buée dense, givre fin en grain) avec des cartes fixes au lieu de la simulation de WetGlass : `fog` = givre par plaques,
// `height` = perles d'eau (mm), affichés selon la fonte (`show` : givre, eau). Le cœur laiteux est le flou interne de la
// transmission. La fonte déforme les glaçons sur le processeur (chaque glaçon rétrécit vers son point d'appui et
// s'arrondit), ce que voient aussi les passes des caustiques et des réflexions.
//
// Unités : celles du studio (repère du bac : fond extérieur en y = 0).
import {
  BufferAttribute, BufferGeometry, CircleGeometry, DataTexture, DataUtils, HalfFloatType, LinearFilter, Mesh,
  MeshPhysicalNodeMaterial, RGBAFormat, RepeatWrapping, Vector2, Vector3, type Texture,
} from 'three/webgpu';
import { renderGroup, texture, uniform } from 'three/tsl';
import type { GlassSurfaceInputs } from '../glass/surface.js';
import type { GlassMaterial } from '../glass/GlassMaterial.js';

/** Taille des cartes de givre et de perles (texels, carré, répétées). */
const MAP = 256;
/** Côté d'un glaçon (unités) : mètres par UV des faces de RoundedBoxGeometry (0..1 par face). */
const CUBE = 0.11;
/** Fonte complète : le glaçon garde 45 % de sa taille (≈ 9 % de son volume) et s'arrondit à 60 % vers une boule. */
const SHRINK = 0.55, ROUND = 0.6;
/** Hauteur de l'eau de fonte à fonte complète, au-dessus du fond intérieur (unités : 1,5 cm). */
const WATER = 0.06;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type U = any;
const ru = (v: unknown): U => uniform(v as never).setGroup(renderGroup);
const smooth = (a: number, b: number, x: number): number => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** Générateur déterministe (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Carte demi-flottante (canal r = valeur, répétée, filtrée) à partir de valeurs par texel. */
function halfMap(values: Float32Array, name: string): DataTexture {
  const data = new Uint16Array(MAP * MAP * 4);
  for (let i = 0; i < MAP * MAP; i++) {
    const h = DataUtils.toHalfFloat(values[i]!);
    data[4 * i] = h; data[4 * i + 1] = h; data[4 * i + 2] = h; data[4 * i + 3] = DataUtils.toHalfFloat(1);
  }
  const t = new DataTexture(data, MAP, MAP, RGBAFormat, HalfFloatType);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.minFilter = t.magFilter = LinearFilter;
  t.name = name;
  t.needsUpdate = true;
  return t;
}

/** Givre par plaques : bruit de valeurs périodique sur 3 octaves, de 0,6 (givre mince) à 0,95 (givre épais). */
function frostMap(rand: () => number): DataTexture {
  const v = new Float32Array(MAP * MAP);
  for (const [cells, w] of [[8, 0.55], [16, 0.3], [32, 0.15]] as const) {
    const g = Array.from({ length: cells * cells }, () => rand());
    const at = (i: number, j: number): number => g[((j + cells) % cells) * cells + ((i + cells) % cells)]!;
    for (let y = 0; y < MAP; y++) for (let x = 0; x < MAP; x++) {
      const fx = (x / MAP) * cells, fy = (y / MAP) * cells, i = Math.floor(fx), j = Math.floor(fy);
      const sx = smooth(0, 1, fx - i), sy = smooth(0, 1, fy - j);
      const a = at(i, j) + (at(i + 1, j) - at(i, j)) * sx, b = at(i, j + 1) + (at(i + 1, j + 1) - at(i, j + 1)) * sx;
      v[y * MAP + x]! += w * (a + (b - a) * sy);
    }
  }
  for (let i = 0; i < v.length; i++) v[i] = 0.6 + 0.35 * smooth(0.25, 0.8, v[i]!);
  return halfMap(v, 'glace.givre');
}

/** Perles d'eau de fonte : calottes de 0,3 à 0,9 mm de haut, réparties sur la carte (répétée, sans couture). */
function beadMap(rand: () => number): DataTexture {
  const v = new Float32Array(MAP * MAP);
  for (let n = 0; n < 70; n++) {
    const cx = rand() * MAP, cy = rand() * MAP, r = 3 + rand() * 9, h = 0.3 + rand() * 0.6;
    for (let dy = -Math.ceil(r); dy <= Math.ceil(r); dy++) for (let dx = -Math.ceil(r); dx <= Math.ceil(r); dx++) {
      const d2 = (dx * dx + dy * dy) / (r * r);
      if (d2 >= 1) continue;
      const x = (Math.floor(cx) + dx + MAP) % MAP, y = (Math.floor(cy) + dy + MAP) % MAP;
      v[y * MAP + x] = Math.max(v[y * MAP + x]!, h * Math.sqrt(1 - d2));
    }
  }
  return halfMap(v, 'glace.perles');
}

export interface IceLookOptions {
  /** Nombre de glaçons fusionnés dans la géométrie (tous de même nombre de sommets, RoundedBoxGeometry). */
  count: number;
  /** Fond intérieur du bac et son rayon intérieur à une hauteur (repère du bac). */
  floorY: number;
  trayInner: (y: number) => number;
  seed?: number;
}

/** Givre, cœur laiteux et fonte des glaçons ; `water` (eau de fonte) est à poser dans le repère du bac. */
export class IceLook {
  /** Couche de surface du verre des glaçons (GlassMaterial.setSurface). */
  readonly inputs: GlassSurfaceInputs;
  /** Eau de fonte au fond du bac (cachée sans fonte). */
  readonly water: Mesh;
  private readonly show = ru(new Vector2(1, 0));
  private readonly grain = ru(new Vector2(0.004, 1));
  private readonly lightDir = ru(new Vector3(0, 1, 0));
  private readonly maps: Texture[];
  private readonly base: Float32Array;
  private readonly baseN: Float32Array;
  /** Par sommet : centre de son glaçon, rayon moyen du glaçon, bas du glaçon. */
  private readonly centre: Float32Array;
  private readonly cube: { r: number; bottom: number }[] = [];
  private readonly perCube: number;
  private melt = 0;

  constructor(private readonly geometry: BufferGeometry, private readonly glass: GlassMaterial, private readonly opts: IceLookOptions) {
    const rand = rng(opts.seed ?? 11);
    const fog = frostMap(rand), beads = beadMap(rand);
    this.maps = [fog, beads];
    this.inputs = {
      fogNode: () => texture(fog),
      heightNode: () => texture(beads),
      metersPerUV: ru(new Vector2(CUBE, CUBE)), texel: ru(new Vector2(1 / MAP, 1 / MAP)),
      lensDepth: ru(0.3),
      // Givre : voile blanc translucide (la glace se devine dessous), reflets diffus ; grain de givre fin par-dessus. Plus
      // opaque (0,8), les glaçons devenaient des morceaux de sucre.
      fogOpacity: ru(0.5), fogRoughness: ru(0.6), fogSheen: ru(0.45), enabled: ru(1),
      lightDir: this.lightDir, glint: ru(1.5), grain: this.grain, show: this.show,
    };
    // Glaçons : sommets d'origine et appartenance (la fusion garde l'ordre : n sommets par glaçon).
    const pos = geometry.attributes.position as BufferAttribute, nrm = geometry.attributes.normal as BufferAttribute;
    const uvs = geometry.attributes.uv as BufferAttribute | undefined;
    this.base = Float32Array.from(pos.array as Float32Array);
    this.baseN = Float32Array.from(nrm.array as Float32Array);
    this.perCube = pos.count % opts.count === 0 ? pos.count / opts.count : 0;
    this.centre = new Float32Array(pos.count * 3);
    for (let c = 0; this.perCube && c < opts.count; c++) {
      const c0 = c * this.perCube, c1 = c0 + this.perCube;
      const m = new Vector3();
      let bottom = Infinity;
      for (let i = c0; i < c1; i++) { m.x += this.base[3 * i]!; m.y += this.base[3 * i + 1]!; m.z += this.base[3 * i + 2]!; bottom = Math.min(bottom, this.base[3 * i + 1]!); }
      m.divideScalar(this.perCube);
      let r = 0;
      for (let i = c0; i < c1; i++) {
        r += Math.hypot(this.base[3 * i]! - m.x, this.base[3 * i + 1]! - m.y, this.base[3 * i + 2]! - m.z);
        this.centre[3 * i] = m.x; this.centre[3 * i + 1] = m.y; this.centre[3 * i + 2] = m.z;
      }
      this.cube.push({ r: r / this.perCube, bottom });
      // UV de chaque face de 0 à 1 : décalage au hasard par glaçon, sinon toutes les faces montrent les mêmes plaques.
      if (uvs) {
        const ou = rand(), ov = rand();
        for (let i = c0; i < c1; i++) uvs.setXY(i, uvs.getX(i) + ou, uvs.getY(i) + ov);
      }
    }
    if (uvs) uvs.needsUpdate = true;
    const wm = new MeshPhysicalNodeMaterial({ color: '#dceff5', roughness: 0.04, metalness: 0, transparent: true, opacity: 0.35, clearcoat: 1, clearcoatRoughness: 0.02 });
    wm.name = 'eau de fonte';
    wm.depthWrite = false;
    this.water = new Mesh(new CircleGeometry(1, 96), wm);
    this.water.name = 'eau-de-fonte';
    this.water.rotation.x = -Math.PI / 2;
    this.water.receiveShadow = true;
    this.water.renderOrder = 1;
    this.setMelt(0);
  }

  /** Direction (monde, vers la lumière) du reflet des perles. */
  setLightDirection(d: Vector3): void { (this.lightDir.value as Vector3).copy(d).normalize(); }

  get value(): number { return this.melt; }

  /**
   * Fonte m ∈ [0, 1] : 0 = glace sortie du congélateur (givrée, laiteuse) ; 1 = glaçons petits, ronds, mouillés, clairs,
   * dans 1,5 cm d'eau. Le givre disparaît dès le début (film d'eau), les perles apparaissent, la glace s'éclaircit.
   */
  setMelt(m: number): void {
    this.melt = Math.min(1, Math.max(0, m));
    const k = this.melt;
    const wet = smooth(0.02, 0.3, k);
    (this.show.value as Vector2).set(1 - wet, smooth(0.05, 0.35, k) * (1 - 0.6 * smooth(0.7, 1, k)));
    (this.grain.value as Vector2).y = 1 - wet;
    // Givrée : surface rugueuse et cœur trouble ; mouillée : lisse et plus claire.
    this.glass.roughness = 0.18 + (0.035 - 0.18) * wet;
    this.glass.setGlassParams({ internalBlur: 0.55 + (0.28 - 0.55) * smooth(0, 1, k) });
    // Forme : chaque glaçon rétrécit vers son point d'appui et s'arrondit (normales mêlées à la direction radiale). Le tas
    // se tasse (hauteur des appuis au-dessus du fond × s, sinon les glaçons du dessus flottent en l'air) ; dans l'eau de
    // fonte, un glaçon flotte (90 % immergé) au lieu de couler.
    const level = this.opts.floorY + WATER * k;
    if (this.perCube) {
      const pos = this.geometry.attributes.position as BufferAttribute, nrm = this.geometry.attributes.normal as BufferAttribute;
      const P = pos.array as Float32Array, N = nrm.array as Float32Array, B = this.base, BN = this.baseN, C = this.centre;
      const s = 1 - SHRINK * k, round = ROUND * k, floor = this.opts.floorY;
      for (let i = 0; i < pos.count; i++) {
        const cube = this.cube[Math.floor(i / this.perCube)]!;
        const rx = B[3 * i]! - C[3 * i]!, ry = B[3 * i + 1]! - C[3 * i + 1]!, rz = B[3 * i + 2]! - C[3 * i + 2]!;
        const L = Math.hypot(rx, ry, rz) || 1, f = (1 + (cube.r / L - 1) * round) * s;
        const half = (C[3 * i + 1]! - cube.bottom) * s;
        const bottom = Math.max(floor + (cube.bottom - floor) * s, Math.min(level - 1.8 * half, cube.bottom));
        const cy = bottom + half;
        P[3 * i] = C[3 * i]! + rx * f; P[3 * i + 1] = cy + ry * f; P[3 * i + 2] = C[3 * i + 2]! + rz * f;
        const nx = BN[3 * i]! + (rx / L - BN[3 * i]!) * round, ny = BN[3 * i + 1]! + (ry / L - BN[3 * i + 1]!) * round;
        const nz = BN[3 * i + 2]! + (rz / L - BN[3 * i + 2]!) * round, nl = Math.hypot(nx, ny, nz) || 1;
        N[3 * i] = nx / nl; N[3 * i + 1] = ny / nl; N[3 * i + 2] = nz / nl;
      }
      pos.needsUpdate = true; nrm.needsUpdate = true;
      this.geometry.computeBoundingBox(); this.geometry.computeBoundingSphere();
    }
    // Eau de fonte : disque au niveau de l'eau, au rayon intérieur du bac.
    const r = this.opts.trayInner(level);
    this.water.position.y = level;
    this.water.scale.set(r, r, 1);
    this.water.visible = k > 0.02;
  }

  dispose(): void {
    for (const t of this.maps) t.dispose();
    this.water.geometry.dispose();
    (this.water.material as MeshPhysicalNodeMaterial).dispose();
  }
}
