import {
  BufferAttribute, BufferGeometry, Color, CustomBlending, DstColorFactor, DynamicDrawUsage, Float32BufferAttribute,
  InstancedBufferAttribute, InstancedMesh, Mesh, MeshBasicNodeMaterial, MeshPhysicalNodeMaterial, Object3D, OneFactor,
  Quaternion, SphereGeometry, SrcAlphaFactor, Vector3, ZeroFactor, type Material, type Scene, type Texture,
} from 'three/webgpu';
import {
  abs, attribute, cross, dFdx, dFdy, dot, exp, float, fwidth, length, max, mix, mx_noise_float, mx_worley_noise_vec2,
  normalize, normalView, positionView, positionViewDirection, positionWorld, sign, smoothstep, sqrt, step, uniform, vec3,
  clamp as clampNode, floor, fract, mx_cell_noise_float, vec2,
} from 'three/tsl';
import type { LiquidDynamics, LiquidPuddle } from './liquidDynamics.js';

/** Meniscus width (units): capillary length of water-like liquids, ~2.7 mm. */
const MENISCUS = 0.011;
/** Foam depth that turns a foam volume into covered area (units, ~6 mm). */
const FOAM_LAYER = 0.024;
/** Bubble sizes (units): ~2.5 mm in fresh foam, ~1 mm once drained. */
const BUBBLE_BIG = 0.01, BUBBLE_FINE = 0.004;
/** Isolated bubbles left on the liquid: at most one per cell of this size (units, ~1.5 mm). */
const BUBBLE_CELL = 0.006;
/** Height of the fresh foam heap at the impact (units, ~2 mm). */
const FOAM_HEAP = 0.008;
/** Support seen under a liquid film is darker: part of its diffuse light is trapped in the film. */
const WET = 0.8;
/** Light scattered back by a drop or the jet, tinted by its own transmittance. */
const GLOW = 0.12;
/** The sheet follows the pools at this rate (1/s): new deposits fill in, merges morph instead of jumping. */
const SHEET_RELAX = 8;
/** Smooth union of pool contours (units): a neck joins pools about to merge. */
const SHEET_BLEND = 0.02;
/** Sheet channels per vertex: meniscus profile P in [0, 1] (smooth maximum over the pools), weight E (summed position
 * across the meniscus, 1 on a flat top), E × (u², cover, fresh, seed), foam heap, distance to the contour, E × plateau
 * height. Overlapping pools level out at their weighted plateau height: thickness = P × (E h) / E. */
const CH = 9, EMPTY = -0.05;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const smoothstep01 = (x: number) => { const t = clamp(x, 0, 1); return t * t * (3 - 2 * t); };

/** dst × src: the liquid filters what lies behind it, colour by colour. Alpha untouched. */
function filtering(m: Material): void {
  m.transparent = true; m.depthWrite = false; m.blending = CustomBlending;
  m.blendSrc = DstColorFactor; m.blendDst = ZeroFactor; m.blendSrcAlpha = ZeroFactor; m.blendDstAlpha = OneFactor;
}
/** dst + src: reflections, foam and glow over the filtered background. */
function adding(m: Material): void {
  m.transparent = true; m.depthWrite = false; m.blending = CustomBlending;
  m.blendSrc = OneFactor; m.blendDst = OneFactor; m.blendSrcAlpha = ZeroFactor; m.blendDstAlpha = OneFactor;
}

/** Polynomial smooth maximum of two contour distances (k: blend width). */
function smax(a: number, b: number, k: number): number {
  const h = clamp(0.5 + 0.5 * (a - b) / k, 0, 1);
  return b + (a - b) * h + k * h * (1 - h);
}

/**
 * Liquid film on one support (plinth top or floor) as a heightfield: a grid of thickness, foam and contour channels,
 * splatted from the pools of that level and relaxed toward them. Touching pools form one sheet and their contours join
 * through a neck. The volume stays the pools' own (LiquidDynamics); a thin-film solver could later fill the same grid.
 * Only cells inside the wetted contour are drawn; the contour is the zero of an interpolated signed distance.
 */
class LiquidSheet {
  readonly geometry = new BufferGeometry();
  private readonly n1: number;
  private readonly cell: number;
  private readonly now: Float32Array;
  private readonly target: Float32Array;
  private readonly positions: Float32Array;
  private readonly normals: Float32Array;
  private readonly data: Float32Array;
  private readonly shape: Float32Array;
  private readonly index: Uint32Array;
  /** Vertices that may differ from a dry sheet since the last clear (grows only): every loop stays inside it. */
  private box = { i0: 0, i1: -1, j0: 0, j1: -1 };
  /** Largest channel change since the last upload: the grid is rebuilt once it is visible. */
  private drift = 0;
  private live = false;

  /** `border(r)`: signed distance (units) to the edge of the support at radius r, positive on it. */
  constructor(readonly y: number, private readonly half: number, private readonly n: number,
    private readonly border: (r: number) => number) {
    this.n1 = n + 1; this.cell = 2 * half / n;
    const vertices = this.n1 * this.n1;
    this.now = new Float32Array(vertices * CH); this.target = new Float32Array(vertices * CH);
    for (let k = 0; k < vertices; k++) this.now[k * CH + 7] = this.target[k * CH + 7] = EMPTY;
    this.positions = new Float32Array(vertices * 3); this.normals = new Float32Array(vertices * 3);
    this.data = new Float32Array(vertices * 4); this.shape = new Float32Array(vertices * 3);
    this.index = new Uint32Array(n * n * 6);
    for (const [name, array, size] of [['position', this.positions, 3], ['normal', this.normals, 3],
      ['spill', this.data, 4], ['spillShape', this.shape, 3]] as const)
      this.geometry.setAttribute(name, new BufferAttribute(array, size).setUsage(DynamicDrawUsage));
    this.geometry.setIndex(new BufferAttribute(this.index, 1).setUsage(DynamicDrawUsage));
    this.geometry.setDrawRange(0, 0);
  }

  clear(): void {
    this.reset(this.now); this.reset(this.target);
    this.box = { i0: 0, i1: -1, j0: 0, j1: -1 };
    this.live = false; this.drift = 0; this.geometry.setDrawRange(0, 0);
  }

  update(puddles: readonly LiquidPuddle[], dt: number): void {
    const mine = puddles.filter(p => Math.abs(p.p.y - this.y) < 0.002);
    if (!mine.length && !this.live) return;
    this.reset(this.target);
    for (const p of mine) this.splat(p);
    this.live = this.relax(dt) || mine.length > 0;
    if (this.drift > 2e-5) { this.build(); this.drift = 0; }
  }

  /** Dry values inside the box. */
  private reset(a: Float32Array): void {
    const { i0, i1, j0, j1 } = this.box;
    for (let j = j0; j <= j1; j++) {
      const from = (j * this.n1 + i0) * CH, to = (j * this.n1 + i1 + 1) * CH;
      a.fill(0, from, to);
      for (let k = from + 7; k < to; k += CH) a[k] = EMPTY;
    }
  }

  /** Flat-topped film of the pool's volume, quadratic meniscus to the contact line, irregular contour, foam heap. */
  private splat(p: LiquidPuddle): void {
    const t = this.target, { n1, cell, half } = this;
    // The meniscus spans at least 2.5 cells, or its wall would follow the grid in steps.
    const R0 = p.radius, w0 = Math.min(Math.max(MENISCUS, 2.5 * cell), R0 * 0.5);
    // Volume of the flat top minus the meniscus deficit (a third of its band).
    const h = p.volume / Math.max(1e-12, Math.PI * R0 * R0 - 2 * Math.PI / 3 * R0 * w0);
    const cover = 1 - Math.exp(-p.foam / (Math.PI * R0 * R0 * FOAM_LAYER)), fresh = p.foam > 0 ? p.fresh / p.foam : 0;
    // Small drops stay round; larger pools take an irregular outline (fixed per pool).
    const amp = 0.08 * clamp((R0 - 0.015) / 0.08, 0, 1), s = p.seed * 2 * Math.PI;
    const reach = R0 * (1 + amp) + Math.max(SHEET_BLEND, w0) + cell;
    const i0 = Math.max(0, Math.floor((p.p.x - reach + half) / cell)), i1 = Math.min(n1 - 1, Math.ceil((p.p.x + reach + half) / cell));
    const j0 = Math.max(0, Math.floor((p.p.z - reach + half) / cell)), j1 = Math.min(n1 - 1, Math.ceil((p.p.z + reach + half) / cell));
    const b = this.box;
    if (b.i1 < b.i0) this.box = { i0, i1, j0, j1 };
    else { b.i0 = Math.min(b.i0, i0); b.i1 = Math.max(b.i1, i1); b.j0 = Math.min(b.j0, j0); b.j1 = Math.max(b.j1, j1); }
    // Well inside the smallest contour the outline does not matter: flat top, saturated distance, no trigonometry.
    const inner = R0 * (1 - amp) - w0 - SHEET_BLEND - MENISCUS;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const x = i * cell - half, z = j * cell - half, dx = x - p.p.x, dz = z - p.p.z, d = Math.hypot(dx, dz);
      if (d > reach) continue;
      const k = (j * n1 + i) * CH;
      let R = R0;
      if (d >= inner) {
        const a = Math.atan2(dz, dx);
        R = R0 * (1 + amp * (0.55 * Math.sin(3 * a + 7 * s) + 0.3 * Math.sin(5 * a + 13 * s) + 0.15 * Math.sin(9 * a + 29 * s)));
      }
      const edge = this.border(Math.hypot(x, z)), sd = Math.min(R - d, edge);
      t[k + 7] = Math.min(smax(t[k + 7]!, sd, SHEET_BLEND), edge);
      // The meniscus continues below the support for one width past the contact line (masked there): triangles that
      // straddle the contour keep its slope, so the wet edge and its highlight do not follow the grid.
      const w = Math.min(w0, R * 0.5), e = Math.min(sd / w, 1);
      if (e <= -1) continue;
      const profile = 1 - (1 - e) ** 2, u2 = Math.min(1, (d / R0) ** 2), weight = Math.max(e, 0.02);
      t[k] = t[k + 1]! > 0 ? smax(t[k]!, profile, 0.25) : profile; t[k + 1] = t[k + 1]! + weight;
      t[k + 2] = t[k + 2]! + weight * u2; t[k + 3] = t[k + 3]! + weight * cover; t[k + 4] = t[k + 4]! + weight * fresh;
      t[k + 5] = t[k + 5]! + weight * p.seed; t[k + 8] = t[k + 8]! + weight * h;
      if (e > 0) t[k + 6] = t[k + 6]! + FOAM_HEAP * cover * fresh * Math.exp(-2.5 * u2);
    }
  }

  /** Moves the sheet toward the pools; false once everything is dry and settled. */
  private relax(dt: number): boolean {
    const a = 1 - Math.exp(-SHEET_RELAX * dt), now = this.now, t = this.target, { i0, i1, j0, j1 } = this.box;
    let wet = false, drift = this.drift;
    for (let j = j0; j <= j1; j++) for (let k = (j * this.n1 + i0) * CH, to = (j * this.n1 + i1 + 1) * CH; k < to; k++) {
      const delta = t[k]! - now[k]!;
      if (Math.abs(delta) < 1e-7) now[k] = t[k]!;
      else { now[k] = now[k]! + delta * a; drift = Math.max(drift, Math.abs(delta * a)); }
      if (k % CH === 7 && now[k]! > -this.cell) wet = true;
    }
    this.drift = drift;
    return wet;
  }

  private build(): void {
    const { n, n1, cell, half, now, positions, normals, data, shape } = this;
    const { i0, i1, j0, j1 } = this.box;
    const wet = (v: number) => now[v * CH + 7]! > 0;
    let count = 0, jMin = n1, jMax = -1;
    for (let j = j0; j < Math.min(j1, n); j++) for (let i = i0; i < Math.min(i1, n); i++) {
      const a = j * n1 + i;
      if (!wet(a) && !wet(a + 1) && !wet(a + n1) && !wet(a + n1 + 1)) continue;
      const idx = this.index;
      idx[count] = a; idx[count + 1] = a + n1; idx[count + 2] = a + 1;
      idx[count + 3] = a + 1; idx[count + 4] = a + n1; idx[count + 5] = a + n1 + 1; count += 6;
      jMin = Math.min(jMin, j); jMax = Math.max(jMax, j + 1);
    }
    const height = (i: number, j: number) => {
      const k = (clamp(j, 0, n) * n1 + clamp(i, 0, n)) * CH, E = now[k + 1]!;
      return (E > 1e-9 ? now[k]! * now[k + 8]! / E : 0) + now[k + 6]!;
    };
    for (let j = Math.max(jMin, 0); j <= jMax; j++) for (let i = i0; i <= i1; i++) {
      const v = j * n1 + i, k = v * CH, E = now[k + 1]!, sd = now[k + 7]!, inv = E > 1e-9 ? 1 / E : 0;
      // A neck between two pools carries at least a thin film. Below zero: the meniscus continued under the support.
      const film = Math.max(now[k]! * now[k + 8]! * inv, clamp(sd, 0, MENISCUS) * 0.6);
      const gx = (height(i + 1, j) - height(i - 1, j)) / (2 * cell), gz = (height(i, j + 1) - height(i, j - 1)) / (2 * cell);
      const slope = Math.hypot(gx, gz), l = Math.sqrt(slope * slope + 1);
      positions[v * 3] = i * cell - half; positions[v * 3 + 1] = this.y + 0.0004 + film + now[k + 6]!; positions[v * 3 + 2] = j * cell - half;
      normals[v * 3] = -gx / l; normals[v * 3 + 1] = 1 / l; normals[v * 3 + 2] = -gz / l;
      data[v * 4] = inv ? now[k + 2]! * inv : 1; data[v * 4 + 1] = Math.max(film, 0);
      data[v * 4 + 2] = now[k + 3]! * inv; data[v * 4 + 3] = now[k + 4]! * inv;
      // Flat top: 1; steep meniscus (slope ≳ 1.5): 0.
      shape[v * 3] = now[k + 5]! * inv; shape[v * 3 + 1] = 1 - smoothstep01((slope - 0.2) / 1.3); shape[v * 3 + 2] = sd;
    }
    if (jMax >= 0) for (const [name, size] of [['position', 3], ['normal', 3], ['spill', 4], ['spillShape', 3]] as const) {
      const attribute = this.geometry.getAttribute(name) as BufferAttribute;
      attribute.clearUpdateRanges(); attribute.addUpdateRange(jMin * n1 * size, (jMax - jMin + 1) * n1 * size);
      attribute.needsUpdate = true;
    }
    const index = this.geometry.getIndex()!;
    index.clearUpdateRanges(); index.addUpdateRange(0, Math.max(6, count)); index.needsUpdate = true;
    this.geometry.setDrawRange(0, count);
  }
}

/** One volume packet is drawn as either a connected jet segment or a free droplet, never both.
 * Pools are drawn as liquid sheets (one per support level) and persist until reset. Every liquid is drawn twice: a filtering pass
 * (Beer–Lambert transmittance over the actual path length, Fresnel) and an additive lit pass (reflections, foam). */
export class LiquidSpill {
  private drops: InstancedMesh;
  private dropsLit: InstancedMesh;
  private dropThickness = new InstancedBufferAttribute(new Float32Array(480), 1).setUsage(DynamicDrawUsage);
  private tubePositions = new Float32Array(480 * 24 * 3);
  private tubeNormals = new Float32Array(480 * 24 * 3);
  private tubeThickness = new Float32Array(480 * 24);
  private tubeGeometry = new BufferGeometry();
  private sheets: LiquidSheet[] = [];
  private poolFilter: Material;
  private poolLit: Material;
  private dummy = new Object3D();
  /** Absorption coefficient of the liquid (1/unit), from its colour after `liquidDistance`. */
  private sigma = uniform(new Vector3());
  private foamColor = uniform(new Color(1, 1, 1));
  constructor(private scene: Scene, envMap: Texture | null = null) {
    // Water: F0 = 0.02 and refraction n = 1.33 (cosine of the refracted ray, whose path sets the absorption).
    const cosV = abs(dot(normalView, positionViewDirection)).max(1e-3);
    const fresnel = cosV.oneMinus().pow(5).mul(0.98).add(0.02);
    const cosT = sqrt(cosV.mul(cosV).oneMinus().div(1.77).oneMinus());
    const transmit = (length: typeof cosV) => exp(this.sigma.negate().mul(length));

    // Drops and jet: chord through a sphere or cylinder of radius `thick`, refracted.
    const chord = transmit(attribute('thick', 'float').mul(2).mul(cosT));
    const jetFilter = new MeshBasicNodeMaterial();
    jetFilter.colorNode = chord.mul(fresnel.oneMinus().pow(2)); filtering(jetFilter);
    const jetLit = new MeshPhysicalNodeMaterial({ roughness: 0.05, ior: 1.33 });
    jetLit.colorNode = chord.mul(GLOW); adding(jetLit);

    // Pools: light crosses the film down to the support and back up to the eye.
    // spill: u² (radial position in the pool), film thickness, foam cover, fresh part; spillShape: seed, flatness (0 on the
    // steep meniscus), signed distance to the contour, whose zero gives an antialiased wet mask.
    const spill = attribute('spill', 'vec4'), shape = attribute('spillShape', 'vec3'), seed = shape.x, xz = positionWorld.xz;
    const u2 = spill.x, film = spill.y, cover = spill.z, fresh = spill.w;
    const mask = clampNode(shape.z.div(fwidth(shape.z).max(1e-6)).add(0.5), 0, 1);
    // Where foam stays as it drains: heaped at the impact while fresh, then pushed to the rim and broken into islands.
    // Both terms are ~uniform over the disk area (u² and 1 − u²; the noise, ~normal with σ ≈ 0.28 per octave as measured,
    // ≈ 0.21 for these two, through a logistic CDF). Their mean has a triangular law, remapped to uniform: the covered
    // fraction follows `cover`.
    const islands = mx_noise_float(vec3(xz.mul(14), seed.mul(17))).mul(0.65).add(mx_noise_float(vec3(xz.mul(43), seed.mul(11))).mul(0.35));
    const ragged = mx_noise_float(vec3(xz.mul(110), seed.mul(5)));
    const threshold = cover.oneMinus();
    const mean = mix(u2, u2.oneMinus(), fresh).add(float(1).div(exp(islands.mul(-8.2)).add(1))).mul(0.5);
    const priority = mix(mean.mul(mean).mul(2), mean.oneMinus().pow(2).mul(-2).add(1), step(0.5, mean)).add(ragged.mul(0.05));
    // Bubbles (Worley F1, F2): ~3 mm in fresh foam, ~1 mm once drained. Loose ones ahead of the front, a lace of bubble
    // walls at its edge. As for the foam head (foamHead.ts), detail fades once a bubble covers less than ~2.5 px.
    const p3 = vec3(xz.x, seed.mul(0.37), xz.y);
    const wB = mx_worley_noise_vec2(p3.div(BUBBLE_BIG)), wF = mx_worley_noise_vec2(p3.div(BUBBLE_FINE).add(vec3(13.7, 0, 5.1)));
    const foot = length(fwidth(positionWorld));
    const visB = smoothstep(0.18, 0.45, foot.div(BUBBLE_BIG)).oneMinus(), visF = smoothstep(0.18, 0.45, foot.div(BUBBLE_FINE)).oneMinus();
    // Walls between bubbles; once too small to resolve, their mean coverage (~0.35) keeps the fringe soft from afar.
    const wall = (w: typeof wB, vis: typeof visB) => mix(float(0.35), smoothstep(0, 0.2, w.y.sub(w.x)).oneMinus(), vis);
    const fringe = smoothstep(threshold.sub(0.3), threshold.add(0.02), priority).mul(smoothstep(0, 0.05, cover));
    const loose = mix(float(0.25), smoothstep(0.3, 0.38, wF.x).oneMinus(), visF).mul(fringe.pow(2)).mul(0.9);
    const lace = mix(wall(wF, visF), wall(wB, visB), fresh).mul(fringe).mul(0.85);
    // No foam on the steep part of the meniscus, where the pattern would stretch into streaks.
    const foam = max(max(smoothstep(threshold, threshold.add(0.12), priority), loose), lace).mul(smoothstep(0.15, 0.6, shape.y));
    const caps = mix(wF.x.mul(wF.x).oneMinus().mul(BUBBLE_FINE * 0.3).mul(visF), wB.x.mul(wB.x).oneMinus().mul(BUBBLE_BIG * 0.3).mul(visB), fresh);
    const gaps = mix(wall(wF, visF), wall(wB, visB), fresh);
    // Isolated bubbles on the open liquid once the foam breaks up. Each has its own threshold against the remaining foam,
    // so they pop one by one as it drains; a domed cap catches a highlight, its rim shows white.
    const q = xz.div(BUBBLE_CELL), id = floor(q), local = fract(q);
    const cellHash = (k: number) => mx_cell_noise_float(vec3(id, k));
    const radius = cellHash(3).pow(2).mul(0.32).add(0.08), d = local.sub(vec2(cellHash(1), cellHash(2)).mul(0.6).add(0.2)).length();
    // In clusters (the noise of the foam islands), where the foam has just broken up.
    const alive = step(cellHash(4), clampNode(cover.mul(3), 0, 1).mul(0.6).mul(smoothstep(-0.05, 0.3, islands))).mul(foam.oneMinus()).mul(mask)
      .mul(smoothstep(0.18, 0.45, foot.div(BUBBLE_CELL * 0.5)).oneMinus());
    const inside = smoothstep(radius.mul(0.85), radius, d).oneMinus().mul(alive);
    const rim = inside.mul(smoothstep(radius.mul(0.5), radius.mul(0.95), d));
    const dome = radius.mul(radius).sub(d.mul(d)).max(0).sqrt().mul(BUBBLE_CELL * 0.8).mul(inside);
    const cream = max(foam, rim.mul(0.7));
    const wet = mix(float(1), float(WET), smoothstep(0, 0.0015, film));
    const poolFilter = new MeshBasicNodeMaterial();
    poolFilter.colorNode = mix(vec3(1), transmit(film.mul(float(1).div(cosT).add(1.5))).mul(fresnel.oneMinus()).mul(wet)
      .mul(cream.oneMinus()), mask);
    filtering(poolFilter);
    const poolLit = new MeshPhysicalNodeMaterial({ ior: 1.33, envMap });
    poolLit.colorNode = this.foamColor.mul(mix(float(1), float(0.8), gaps)).mul(cream);
    poolLit.roughnessNode = mix(float(0.02), float(0.62), foam);
    // Wet bubble caps: bump from their height (Mikkelsen, screen derivatives), varnish and sheen on the foam only.
    const height = caps.mul(foam).add(dome), dpdx = dFdx(positionView), dpdy = dFdy(positionView);
    const r1 = cross(dpdy, normalView), r2 = cross(normalView, dpdx), det = dot(dpdx, r1);
    const bumped = normalize(abs(det).mul(normalView).sub(sign(det).mul(r1.mul(dFdx(height)).add(r2.mul(dFdy(height))))));
    poolLit.normalNode = bumped; poolLit.clearcoatNormalNode = bumped;
    poolLit.clearcoatNode = foam.mul(0.45); poolLit.clearcoatRoughnessNode = float(0.14);
    poolLit.sheenNode = this.foamColor.mul(foam); poolLit.sheenRoughnessNode = float(0.55);
    adding(poolLit); poolLit.blendSrc = SrcAlphaFactor; poolLit.opacityNode = mask;
    this.poolFilter = poolFilter; this.poolLit = poolLit;

    const sphere = new SphereGeometry(1, 12, 8); sphere.setAttribute('thick', this.dropThickness);
    this.drops = new InstancedMesh(sphere, jetFilter, 480);
    this.dropsLit = new InstancedMesh(sphere, jetLit, 480);
    this.dropsLit.instanceMatrix = this.drops.instanceMatrix;
    this.tubeGeometry.setAttribute('position', new Float32BufferAttribute(this.tubePositions, 3).setUsage(DynamicDrawUsage));
    this.tubeGeometry.setAttribute('normal', new Float32BufferAttribute(this.tubeNormals, 3).setUsage(DynamicDrawUsage));
    this.tubeGeometry.setAttribute('thick', new Float32BufferAttribute(this.tubeThickness, 1).setUsage(DynamicDrawUsage));
    const indices: number[] = [];
    for (let i = 0; i < 480; i++) for (let j = 0; j < 12; j++) {
      const a = i * 24 + j, b = i * 24 + (j + 1) % 12;
      indices.push(a, a + 12, b, b, a + 12, b + 12);
    }
    this.tubeGeometry.setIndex(indices); this.tubeGeometry.setDrawRange(0, 0);


    // Each filtering pass is created before its lit pass: same geometry, same depth, so it is drawn first.
    for (const mesh of [this.drops, this.dropsLit, new Mesh(this.tubeGeometry, jetFilter), new Mesh(this.tubeGeometry, jetLit)])
      this.add(mesh);
  }
  private add(mesh: Mesh): void {
    if (mesh instanceof InstancedMesh) mesh.count = 0;
    mesh.frustumCulled = false; mesh.name = 'liquid-spill'; this.scene.add(mesh);
  }
  /** Plinth top (~3 mm cells) and the floor around it (~2 cm cells), created with the first pool. */
  private makeSheets(fluid: LiquidDynamics): void {
    const rim = fluid.shape.plinthRadius;
    this.sheets = [new LiquidSheet(fluid.shape.floorY, rim, 256, r => rim - 0.002 - r), new LiquidSheet(0, rim + 2.5, 192, r => r - rim)];
    for (const sheet of this.sheets) { this.add(new Mesh(sheet.geometry, this.poolFilter)); this.add(new Mesh(sheet.geometry, this.poolLit)); }
  }
  clear(): void {
    this.drops.count = this.dropsLit.count = 0;
    this.tubeGeometry.setDrawRange(0, 0);
    for (const sheet of this.sheets) sheet.clear();
  }
  /** `color`: transmittance after `distance` (units) of liquid, as for the medium in the glass; `dt`: frame time (s). */
  update(fluid: LiquidDynamics, color: Color, distance: number, foamColor: Color, dt: number): void {
    this.sigma.value.set(-Math.log(Math.max(color.r, 1e-4)), -Math.log(Math.max(color.g, 1e-4)), -Math.log(Math.max(color.b, 1e-4)))
      .divideScalar(Math.max(distance, 1e-6));
    this.foamColor.value.copy(foamColor);
    let dropCount = 0, streamCount = 0;
    const up = new Vector3(0, 1, 0);
    const radii: number[] = [], connected: boolean[] = [];
    fluid.parcels.forEach((p, i) => {
      const newer = fluid.parcels[i + 1], tip = newer?.p ?? fluid.outlet, length = p.p.distanceTo(tip);
      const r = Math.sqrt(p.volume / (Math.PI * Math.max(length, 1e-8)));
      radii.push(r);
      // A falling stream stretches and thins (same volume over a longer segment) instead of breaking into large beads;
      // it breaks into drops once thinner than ~0.5 mm (capillary pinch-off) or after a long fall.
      connected.push(p.age < 0.6 && p.run >= 0 && (newer?.run === p.run || (!newer && fluid.flow > 0))
        && length > r * 0.3 && length < 0.5 && r <= fluid.shape.mouthRadius && r > 0.002);
    });
    const frame = new Quaternion(), normal = new Vector3();
    const ring = (index: number, centre: Vector3, tangent: Vector3, radius: number) => {
      frame.setFromUnitVectors(up, tangent.normalize());
      for (let j = 0; j < 12; j++) {
        normal.set(Math.cos(j * Math.PI / 6), 0, Math.sin(j * Math.PI / 6)).applyQuaternion(frame);
        const offset = (index * 12 + j) * 3;
        this.tubeNormals.set(normal.toArray(), offset);
        this.tubePositions.set([centre.x + normal.x * radius, centre.y + normal.y * radius, centre.z + normal.z * radius], offset);
        this.tubeThickness[index * 12 + j] = radius;
      }
    };
    fluid.parcels.forEach((p, i) => {
      const newer = fluid.parcels[i + 1];
      const tip = newer?.p ?? fluid.outlet;
      this.dummy.quaternion.identity();
      if (connected[i]) {
        const previous = connected[i - 1] ? fluid.parcels[i - 1]!.p : p.p;
        const next = connected[i + 1] ? fluid.parcels[i + 2]?.p ?? fluid.outlet : tip;
        const r0 = connected[i - 1] ? (radii[i - 1]! + radii[i]!) * 0.5 : radii[i]!;
        const r1 = connected[i + 1] ? (radii[i + 1]! + radii[i]!) * 0.5 : radii[i]!;
        ring(streamCount * 2, p.p, tip.clone().sub(previous), r0);
        ring(streamCount * 2 + 1, tip, next.clone().sub(p.p), r1);
        streamCount++;
      } else {
        const r = Math.cbrt(3 * p.volume / (4 * Math.PI));
        this.dummy.position.copy(p.p);
        // Mild elongation with unchanged ellipsoid volume.
        this.dummy.scale.set(r / Math.sqrt(1.4), r * 1.4, r / Math.sqrt(1.4));
        this.dummy.updateMatrix(); this.drops.setMatrixAt(dropCount, this.dummy.matrix);
        this.dropThickness.array[dropCount++] = r;
      }
    });
    // Splash droplets: round, a little flattened along their flight like the free drops.
    for (const p of fluid.splashes) {
      if (dropCount >= 480) break;
      const r = Math.cbrt(3 * p.volume / (4 * Math.PI));
      this.dummy.position.copy(p.p); this.dummy.quaternion.setFromUnitVectors(up, p.velocity.clone().normalize());
      this.dummy.scale.set(r / Math.sqrt(1.25), r * 1.25, r / Math.sqrt(1.25));
      this.dummy.updateMatrix(); this.drops.setMatrixAt(dropCount, this.dummy.matrix);
      this.dropThickness.array[dropCount++] = r;
    }
    this.drops.count = this.dropsLit.count = dropCount;
    this.tubeGeometry.setDrawRange(0, streamCount * 72);
    // Float32BufferAttribute owns a copy of the source arrays.
    for (const [name, array] of [['position', this.tubePositions], ['normal', this.tubeNormals], ['thick', this.tubeThickness]] as const) {
      const attribute = this.tubeGeometry.getAttribute(name);
      attribute.array.set(array); attribute.needsUpdate = true;
    }
    this.drops.instanceMatrix.needsUpdate = true;
    this.dropThickness.clearUpdateRanges(); this.dropThickness.addUpdateRange(0, Math.max(1, dropCount));
    this.dropThickness.needsUpdate = true;
    if (!this.sheets.length && fluid.puddles.length) this.makeSheets(fluid);
    for (const sheet of this.sheets) sheet.update(fluid.puddles, Math.min(dt, 0.1));
  }
}
