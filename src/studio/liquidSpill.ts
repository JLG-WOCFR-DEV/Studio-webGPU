import {
  BufferAttribute, BufferGeometry, Color, CustomBlending, DstColorFactor, Float32BufferAttribute,
  InstancedBufferAttribute, InstancedMesh, Mesh, MeshBasicNodeMaterial, MeshPhysicalNodeMaterial, Object3D, OneFactor,
  Quaternion, SphereGeometry, SrcAlphaFactor, Vector3, ZeroFactor, type Material, type Scene, type Texture,
} from 'three/webgpu';
import {
  abs, attribute, cross, dFdx, dFdy, dot, exp, float, fwidth, length, max, mix, mx_noise_float, mx_worley_noise_vec2,
  normalize, normalView, positionView, positionViewDirection, positionWorld, sign, smoothstep, sqrt, step, uniform, vec3,
  clamp as clampNode, floor, fract, mx_cell_noise_float, vec2,
} from 'three/tsl';
import type { LiquidDynamics } from './liquidDynamics.js';
import type { LiquidFilm } from './liquidFilm.js';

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
/** A dry support where the liquid has left, while the trace lasts. */
const WET_TRACE = 0.9;
/** Depth (units, 0.2 mm) of the refined film at its contour. */
const CONTOUR = 0.0008;
/** Contour distance of vertices far from any liquid (units). */
const EMPTY = -0.05;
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

/** Cubic B-spline weights at phase t (non-negative, smoothing: no overshoot below a dry cell). */
function bspline(t: number): [number, number, number, number] {
  const t2 = t * t, t3 = t2 * t;
  return [(1 - t) ** 3 / 6, (3 * t3 - 6 * t2 + 4) / 6, (-3 * t3 + 3 * t2 + 3 * t + 1) / 6, t3 / 6];
}

/** Channels interpolated from the film: depth, local plateau (3 × 3 maximum of the depth), foam, fresh foam, wetness. */
const CH = 5;

/**
 * Drawn surface of one LiquidFilm: the film's cells refined `S` times with a cubic B-spline (smooth contours, no grid
 * steps). The contour is a level of the depth; across the meniscus the thickness rises from the contact line to the local
 * plateau within a capillary length, from an estimate of the distance to the contour (level / gradient), whose zero also
 * gives the antialiased wet mask. Only vertices near cells that changed are refined again.
 */
class LiquidSheet {
  readonly geometry = new BufferGeometry();
  private readonly m: number;
  private readonly step: number;
  private readonly positions: Float32Array;
  private readonly normals: Float32Array;
  private readonly data: Float32Array;
  private readonly shape: Float32Array;
  private readonly index: Uint32Array;
  /** Per vertex: interpolated channels; then contour distance and drawn height. */
  private readonly values: Float32Array;
  private readonly sd: Float32Array;
  private readonly top: Float32Array;
  /** Distance of each vertex to the support's boundary (positive on it): nothing is drawn past it. */
  private readonly border: Float32Array;
  /** Film rows refined along x only (n rows × m columns × CH). */
  private readonly rows: Float32Array;
  private readonly plateau: Float32Array;
  /** First film cell of the 4 B-spline taps of each vertex column (or row), and their weights. */
  private readonly first: Int32Array;
  private readonly weights: Float32Array;
  private built = -1;

  constructor(readonly film: LiquidFilm, private readonly S: number, private readonly seed: number) {
    const n = film.n, m = n * S;
    this.m = m; this.step = film.cell / S;
    this.positions = new Float32Array(m * m * 3); this.normals = new Float32Array(m * m * 3);
    this.data = new Float32Array(m * m * 4); this.shape = new Float32Array(m * m * 3);
    this.index = new Uint32Array((m - 1) * (m - 1) * 6);
    this.values = new Float32Array(m * m * CH); this.sd = new Float32Array(m * m); this.top = new Float32Array(m * m);
    this.border = new Float32Array(m * m);
    this.rows = new Float32Array(n * m * CH); this.plateau = new Float32Array(n * n);
    // Vertex a sits at cell coordinate (a + 0.5) / S − 0.5.
    this.first = new Int32Array(m); this.weights = new Float32Array(m * 4);
    for (let a = 0; a < m; a++) {
      const c = (a + 0.5) / S - 0.5;
      this.first[a] = Math.floor(c) - 1; this.weights.set(bspline(c - Math.floor(c)), a * 4);
    }
    this.sd.fill(EMPTY);
    for (let b = 0; b < m; b++) for (let a = 0; a < m; a++) {
      const v = b * m + a;
      this.positions[v * 3] = (a + 0.5) * this.step - film.half; this.positions[v * 3 + 1] = film.y; this.positions[v * 3 + 2] = (b + 0.5) * this.step - film.half;
      this.normals[v * 3 + 1] = 1; this.shape[v * 3] = seed; this.shape[v * 3 + 2] = EMPTY;
      this.border[v] = film.edge(this.positions[v * 3]!, this.positions[v * 3 + 2]!);
    }
    for (const [name, array, size] of [['position', this.positions, 3], ['normal', this.normals, 3],
      ['spill', this.data, 4], ['spillShape', this.shape, 3]] as const)
      this.geometry.setAttribute(name, new BufferAttribute(array, size));
    // Pas de DynamicDrawUsage : le WebGPURenderer de three renvoie alors l'attribut entier au GPU à chaque rendu de scène,
    // modifié ou non (mesuré : 80 Mo par image pour les deux grilles, flaques vides). needsUpdate suffit, avec ses plages.
    this.geometry.setIndex(new BufferAttribute(this.index, 1));
    this.geometry.setDrawRange(0, 0);
  }

  clear(): void {
    this.sd.fill(EMPTY); this.top.fill(0); this.values.fill(0); this.data.fill(0);
    this.built = -1; this.update();
  }

  update(): void {
    if (this.built === this.film.version) return;
    this.built = this.film.version;
    this.build();
  }

  private build(): void {
    const { film, m, S, step, values, rows, plateau, sd, top, positions, normals, data, shape, first, weights, border } = this;
    const n = film.n, { h, foam, fresh, wet } = film, area = film.area, box = film.box, dirty = film.takeDirty();
    let count = 0;
    if (box.i1 < box.i0) { this.geometry.setDrawRange(0, 0); return; }
    if (dirty.i1 >= dirty.i0) {
      // A cell reaches the vertices within 2 cells (B-spline) and, through the plateau, 3: refine those again.
      const e0 = Math.max(0, dirty.i0 - 3), e1 = Math.min(n - 1, dirty.i1 + 3), f0 = Math.max(0, dirty.j0 - 3), f1 = Math.min(n - 1, dirty.j1 + 3);
      const a0 = e0 * S, a1 = (e1 + 1) * S - 1, b0 = f0 * S, b1 = (f1 + 1) * S - 1;
      const ci0 = Math.max(0, e0 - 2), ci1 = Math.min(n - 1, e1 + 2), cj0 = Math.max(0, f0 - 2), cj1 = Math.min(n - 1, f1 + 2);
      for (let j = cj0; j <= cj1; j++) for (let i = ci0; i <= ci1; i++) {
        let p = 0;
        for (let y = Math.max(0, j - 1); y <= Math.min(n - 1, j + 1); y++)
          for (let x = Math.max(0, i - 1), k = y * n + x; x <= Math.min(n - 1, i + 1); x++, k++) if (h[k]! > p) p = h[k]!;
        plateau[j * n + i] = p;
      }
      // Refine along x, then along z.
      for (let j = cj0; j <= cj1; j++) for (let a = a0; a <= a1; a++) {
        const o = (j * m + a) * CH;
        let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0;
        for (let t = 0, i = first[a]!; t < 4; t++, i++) {
          if (i < 0 || i >= n) continue;
          const k = j * n + i, wt = weights[a * 4 + t]!;
          s0 += wt * h[k]!; s1 += wt * plateau[k]!; s2 += wt * foam[k]!; s3 += wt * fresh[k]!; s4 += wt * wet[k]!;
        }
        rows[o] = s0; rows[o + 1] = s1; rows[o + 2] = s2; rows[o + 3] = s3; rows[o + 4] = s4;
      }
      for (let b = b0; b <= b1; b++) for (let a = a0; a <= a1; a++) {
        const o = (b * m + a) * CH;
        let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0;
        for (let t = 0, j = first[b]!; t < 4; t++, j++) {
          if (j < 0 || j >= n) continue;
          const r = (j * m + a) * CH, wt = weights[b * 4 + t]!;
          s0 += wt * rows[r]!; s1 += wt * rows[r + 1]!; s2 += wt * rows[r + 2]!; s3 += wt * rows[r + 3]!; s4 += wt * rows[r + 4]!;
        }
        values[o] = s0; values[o + 1] = s1; values[o + 2] = s2; values[o + 3] = s3; values[o + 4] = s4;
      }
      // Distance to the contour, to first order: level over gradient. Thickness rises over a capillary length from the
      // contact line to the local plateau (the deepest neighbouring cell), so a pool keeps a sharp rounded edge.
      // The meniscus spans at least two vertices, or its wall would follow the grid in steps.
      const dx = CH, dz = m * CH, meniscus = Math.max(MENISCUS, 2 * step);
      for (let b = b0; b <= b1; b++) for (let a = a0; a <= a1; a++) {
        const v = b * m + a, o = v * CH, level = values[o]! - CONTOUR;
        const gx = ((a < m - 1 ? values[o + dx]! : values[o]!) - (a > 0 ? values[o - dx]! : values[o]!)) / (2 * step);
        const gz = ((b < m - 1 ? values[o + dz]! : values[o]!) - (b > 0 ? values[o - dz]! : values[o]!)) / (2 * step);
        // Nothing is drawn past the support's boundary. Liquid rounds off over an edge it runs over; against a wall (the
        // plinth's foot, seen from the floor) it keeps its depth.
        const free = clamp(level / Math.max(Math.sqrt(gx * gx + gz * gz), 0.02), -0.05, 0.05), d = Math.min(free, border[v]!);
        const e = clamp((film.spills ? d : free) / meniscus, 0, 1), cover = 1 - Math.exp(-values[o + 2]! / area / FOAM_LAYER);
        const ratio = values[o + 2]! > 1e-14 ? clamp(values[o + 3]! / values[o + 2]!, 0, 1) : 0;
        const liquid = Math.max(values[o + 1]!, values[o]!) * (1 - (1 - e) * (1 - e));
        sd[v] = d; top[v] = liquid + FOAM_HEAP * cover * ratio * e;
        data[v * 4] = border[v]! > 0 ? values[o + 4]! : 0; data[v * 4 + 1] = liquid; data[v * 4 + 2] = cover; data[v * 4 + 3] = ratio;
      }
      // Normals one vertex further: their neighbours' heights changed.
      const p0 = Math.max(0, a0 - 1), p1 = Math.min(m - 1, a1 + 1), q0 = Math.max(0, b0 - 1), q1 = Math.min(m - 1, b1 + 1);
      for (let b = q0; b <= q1; b++) for (let a = p0; a <= p1; a++) {
        const v = b * m + a;
        const gx = ((a < m - 1 ? top[v + 1]! : top[v]!) - (a > 0 ? top[v - 1]! : top[v]!)) / (2 * step);
        const gz = ((b < m - 1 ? top[v + m]! : top[v]!) - (b > 0 ? top[v - m]! : top[v]!)) / (2 * step);
        const slope = Math.sqrt(gx * gx + gz * gz), l = Math.sqrt(slope * slope + 1);
        // Past the support's boundary the surface dives under it (hidden), so nothing hangs over its edge.
        positions[v * 3 + 1] = border[v]! > 0 ? film.y + 0.0004 + top[v]! : film.y - 0.003;
        normals[v * 3] = -gx / l; normals[v * 3 + 1] = 1 / l; normals[v * 3 + 2] = -gz / l;
        // Flat top: 1; steep meniscus (slope ≳ 1.5): 0.
        shape[v * 3 + 1] = 1 - smoothstep01((slope - 0.2) / 1.3); shape[v * 3 + 2] = sd[v]!;
      }
      // Upload the rows (or, when narrow, the row segments) refined now.
      const width = p1 - p0 + 1;
      for (const [name, size] of [['position', 3], ['normal', 3], ['spill', 4], ['spillShape', 3]] as const) {
        const attribute = this.geometry.getAttribute(name) as BufferAttribute;
        attribute.clearUpdateRanges();
        if (width > m * 0.6) attribute.addUpdateRange(q0 * m * size, (q1 - q0 + 1) * m * size);
        else for (let b = q0; b <= q1; b++) attribute.addUpdateRange((b * m + p0) * size, width * size);
        attribute.needsUpdate = true;
      }
    }
    // Triangles over everything wet or drawn in the box.
    const a0 = Math.max(0, (box.i0 - 2) * S), a1 = Math.min(m - 1, (box.i1 + 3) * S - 1);
    const b0 = Math.max(0, (box.j0 - 2) * S), b1 = Math.min(m - 1, (box.j1 + 3) * S - 1);
    const idx = this.index;
    for (let b = b0; b < b1; b++) for (let a = a0, v = b * m + a0; a < a1; a++, v++) {
      if (sd[v]! <= 0 && sd[v + 1]! <= 0 && sd[v + m]! <= 0 && sd[v + m + 1]! <= 0 && data[v * 4]! <= 0.02 && data[v * 4 + 4]! <= 0.02
        && data[(v + m) * 4]! <= 0.02 && data[(v + m) * 4 + 4]! <= 0.02) continue;
      idx[count] = v; idx[count + 1] = v + m; idx[count + 2] = v + 1;
      idx[count + 3] = v + 1; idx[count + 4] = v + m; idx[count + 5] = v + m + 1; count += 6;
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
  private dropThickness = new InstancedBufferAttribute(new Float32Array(480), 1);
  private tubePositions = new Float32Array(480 * 24 * 3);
  private tubeNormals = new Float32Array(480 * 24 * 3);
  private tubeThickness = new Float32Array(480 * 24);
  private tubeGeometry = new BufferGeometry();
  private sheets: LiquidSheet[] = [];
  private meshes: Mesh[] = [];
  private poolFilter: Material;
  private poolLit: Material;
  private dummy = new Object3D();
  /** Absorption coefficient of the liquid (1/unit), from its colour after `liquidDistance`. */
  private sigma = uniform(new Vector3());
  private foamColor = uniform(new Color(1, 1, 1));
  constructor(private scene: Scene, envMap: Texture | null = null, bodyColor?: Color) {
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
    // Coconut pulp scatters light over a few millimetres. A deep stream looks
    // creamy while a very thin film still shows the wood beneath it.
    const pulp = bodyColor ? uniform(bodyColor) : null;
    if (pulp) {
      const through = exp(attribute('thick', 'float').mul(2).mul(cosT).mul(-135));
      jetFilter.colorNode = jetFilter.colorNode.mul(through);
      jetLit.colorNode = mix(pulp, jetLit.colorNode, through);
      jetLit.roughness = 0.22;
    }

    // Pools: light crosses the film down to the support and back up to the eye.
    // spill: wetness of the support, film thickness, foam cover, fresh part; spillShape: seed, flatness (0 on the steep
    // meniscus), signed distance to the contour, whose zero gives an antialiased wet mask.
    const spill = attribute('spill', 'vec4'), shape = attribute('spillShape', 'vec3'), seed = shape.x, xz = positionWorld.xz;
    const wetness = spill.x, film = spill.y, cover = spill.z, fresh = spill.w;
    const mask = clampNode(shape.z.div(fwidth(shape.z).max(1e-6)).add(0.5), 0, 1);
    // Where foam stays as it drains (the film carries it; here, its pattern): islands. The noise, ~normal with σ ≈ 0.28 per
    // octave as measured (≈ 0.21 for these two), through a logistic CDF is ~uniform: the covered fraction follows `cover`.
    const islands = mx_noise_float(vec3(xz.mul(14), seed.mul(17))).mul(0.65).add(mx_noise_float(vec3(xz.mul(43), seed.mul(11))).mul(0.35));
    const ragged = mx_noise_float(vec3(xz.mul(110), seed.mul(5)));
    const threshold = cover.oneMinus();
    const priority = float(1).div(exp(islands.mul(-8.2)).add(1)).add(ragged.mul(0.05));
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
    poolFilter.colorNode = mix(vec3(mix(float(1), float(WET_TRACE), wetness)),
      transmit(film.mul(float(1).div(cosT).add(1.5))).mul(fresnel.oneMinus()).mul(wet).mul(cream.oneMinus()), mask);
    filtering(poolFilter);
    const poolLit = new MeshPhysicalNodeMaterial({ ior: 1.33, envMap });
    poolLit.colorNode = this.foamColor.mul(mix(float(1), float(0.8), gaps)).mul(cream);
    if (pulp) {
      const through = exp(film.mul(float(1).div(cosT).add(1.5)).mul(-135));
      poolFilter.colorNode = poolFilter.colorNode.mul(mix(float(1), through, mask));
      poolLit.colorNode = poolLit.colorNode.add(pulp.mul(through.oneMinus()).mul(cream.oneMinus()));
    }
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
    this.tubeGeometry.setAttribute('position', new Float32BufferAttribute(this.tubePositions, 3));
    this.tubeGeometry.setAttribute('normal', new Float32BufferAttribute(this.tubeNormals, 3));
    this.tubeGeometry.setAttribute('thick', new Float32BufferAttribute(this.tubeThickness, 1));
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
    mesh.visible = false;
    this.meshes.push(mesh);
    mesh.frustumCulled = false; mesh.name = 'liquid-spill'; this.scene.add(mesh);
  }
  /** Mutracer can see the preallocated triangles even when the raster draw range is empty. */
  private updateVisibility(): void {
    for (const mesh of this.meshes) mesh.visible = mesh instanceof InstancedMesh ? mesh.count > 0 : mesh.geometry.drawRange.count > 0;
  }
  /** Plinth top and the floor around it, refined twice, created with the first pool. */
  private makeSheets(fluid: LiquidDynamics): void {
    this.sheets = fluid.films.map((film, i) => new LiquidSheet(film, 2, i ? 0.73 : 0.31));
    for (const sheet of this.sheets) { this.add(new Mesh(sheet.geometry, this.poolFilter)); this.add(new Mesh(sheet.geometry, this.poolLit)); }
  }
  clear(): void {
    this.drops.count = this.dropsLit.count = 0;
    this.tubeGeometry.setDrawRange(0, 0);
    for (const sheet of this.sheets) sheet.clear();
    this.updateVisibility();
  }
  /** `color`: transmittance after `distance` (units) of liquid, as for the medium in the glass. */
  update(fluid: LiquidDynamics, color: Color, distance: number, foamColor: Color): void {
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
    if (!this.sheets.length && fluid.films.some(f => f.active)) this.makeSheets(fluid);
    for (const sheet of this.sheets) sheet.update();
    this.updateVisibility();
  }
}
