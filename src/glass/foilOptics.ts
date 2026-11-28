import type { Node } from 'three/webgpu';
import { foilSpectrum } from './foilSpectrum.js';
import { orderGain } from './foilBudget.js';
import {
  abs, atan, clamp, cos, cross, dFdx, dFdy, dot, exp, float, floor, fract, length,
  max, min, mix, positionView, positionViewDirection, select, sin, smoothstep, sqrt,
  vec2, vec3, vec4,
} from 'three/tsl';

export const FOIL_STYLES = ['prism', 'shatter', 'nebula', 'sparkle', 'vortex'] as const;
export type FoilStyle = typeof FOIL_STYLES[number];
type Scalar = Node<'float'>;
type Pair = Node<'vec2'>;
type RGB = Node<'vec3'>;
type Quad = Node<'vec4'>;

export interface FoilOpticsInputs {
  /** Normalized coordinates on the physical support; +U and +V orient the grating. */
  uv: Pair;
  /** Coordinates with the centre of a circular grating at (0.5, 0.5). */
  patternUV?: Pair;
  /** Prism grooves: 0 parallel (default), 1 concentric rings, 2 radial spokes. */
  prismPattern?: Scalar;
  sizeM: Pair;
  normalView: RGB;
  /** Integer index in FOIL_STYLES, sampled with nearest filtering. */
  style: Scalar;
  pitchNm: Scalar;
  /** Grating dispersion direction, measured from +U towards +V. */
  orientationRad: Scalar;
  featureSizeMM: Scalar;
  strength: Scalar;
  /** Known styles on the support. Omitted styles cost no shader instructions. */
  styles?: readonly FoilStyle[];
  /** Adjustable fabrication and optics (holographic card). Omitted values keep the calibrated label defaults. */
  params?: FoilParams;
}

/** Holo.spot-style settings, in shader units. Every field is optional. */
export interface FoilParams {
  /** Spread of diffracted light along the grooves (rad). */
  fan?: Scalar;
  /** Facet or flake tilt amplitude (rad). */
  tilt?: Scalar;
  /** Prism, shatter: share of the area carrying the grating. Nebula, sparkle: flake radius multiplier. */
  coverage?: Scalar;
  /** Shatter: pitches B/A and C/A. Nebula: largest/smallest pitch in x. */
  pitchSet?: Pair;
  /** Vortex: swirl length in feature units, handedness (+1 ccw, -1 cw), bands per turn, band contrast. */
  swirl?: Scalar;
  hand?: Scalar;
  bands?: Scalar;
  contrast?: Scalar;
  /** Nebula flake outline: 0 hexagon, 1 square, 2 round. */
  shape?: Scalar;
  /** Offsets every random cell. */
  seed?: Pair;
  /** Grating phase at 550 nm (foilBudget.ts): sets each order's efficiency, wavelength by wavelength. */
  phase?: Scalar;
  /** Colour and gain of the zeroth order: lacquer dye times what the orders leave to the mirror. */
  mirrorTint?: RGB;
  /** Lacquer dye: mode (0 clear, 1 long-pass, 2 short-pass), edge (nm), width (nm), floor. */
  tint?: Quad;
  /** Metal micro-roughness and groove direction error, as an angular spread of L+V (rad). */
  roughness?: Scalar;
  grooveSpread?: Scalar;
  /** Random relative pitch error (fraction). */
  pitchSpread?: Scalar;
  /** Glitter: the switch to the averaged response happens when a flake is this many times smaller than the pixel
   * (default 1). Larger values keep individual glints, as glitter shows them, at the cost of some shimmer. */
  resolve?: Scalar;
  /** Nebula: sparse large "star" flakes, size relative to the flake cell and share of star cells. */
  stars?: Pair;
}

const TAU = 2 * Math.PI;

function axis(angle: Scalar): Pair {
  return vec2(cos(angle), sin(angle));
}

function perpendicular(v: Pair): Pair {
  return vec2(v.y.negate(), v.x);
}

/** Cell hash without trigonometry; invariant under camera motion. */
function hashCell(id: Pair, seed: number): Scalar {
  const a = fract(id.add(seed).mul(vec2(0.1031, 0.11369))).toVar();
  const b = a.add(dot(a, a.yx.add(19.19))).toVar();
  return fract(b.x.mul(b.y));
}

function gaussian(x: Scalar): Scalar {
  return exp(x.mul(x).mul(-0.5));
}

interface Element {
  /** Angle offset (rad), relative pitch, transverse angular spread, diffracting area. */
  grating: Quad;
  /** Two facet slopes, isotropic mirror weight, unresolved fraction. */
  facets: Quad;
}

/** Millimetre-scale fabrication patterns. The nanometre-scale grooves are never sampled spatially. */
function makeElement(style: FoilStyle, p: Pair, pixel: Scalar, fromCentre: Pair, inputs: FoilOpticsInputs): Element {
  const P = inputs.params ?? {};
  const seed = P.seed;
  const randomCell = (id: Pair, n: number): Scalar => hashCell(seed ? id.add(seed) : id, n);
  if (style === 'prism') {
    const pattern = inputs.prismPattern;
    const fan = P.fan ?? float(0.15), area = P.coverage ?? float(1);
    if (!pattern) return { grating: vec4(0, 1, fan, area), facets: vec4(0, 0, 0.32, 0) };
    const circular = float(pattern.greaterThan(0.5));
    const radius = length(fromCentre);
    const radial = select(radius.greaterThan(1e-7), fromCentre, vec2(1, 0));
    // Dispersion is normal to the grooves. Rotating a set of ideal concentric
    // rings or spokes about its centre leaves that direction field unchanged.
    const angle = atan(radial.y, radial.x).add(float(pattern.greaterThan(1.5)).mul(Math.PI / 2));
    const offset = circular.mul(angle.sub(inputs.orientationRad));
    // The direction sweeps many azimuths inside the central pixel. Integrate
    // there with the smooth azimuth-averaged response shared by microfacets.
    const pixelsFromAxis = radius.div(max(pixel, 1e-7));
    const unresolved = smoothstep(float(0.75), float(2.5), pixelsFromAxis).oneMinus().mul(circular);
    return { grating: vec4(offset, 1, fan, area), facets: vec4(0, 0, 0.32, unresolved) };
  }
  if (style === 'vortex') {
    // A clockwise spiral is the mirror image of the counter-clockwise one about the U axis.
    const hand = P.hand ?? float(1);
    const centred = vec2(fromCentre.x, fromCentre.y.mul(hand));
    const radius = max(length(centred), 0.001).toVar();
    const theta = atan(centred.y, centred.x.add(1e-8)).toVar();
    // A spiral phase r + a*theta has a radial and an azimuthal gradient.
    const a = P.swirl ?? float(1.25);
    const chirp = a.div(radius);
    const relativePitch = float(1).div(sqrt(chirp.mul(chirp).add(1)));
    const angle = theta.add(atan(chirp)).mul(hand);
    const turns = P.bands ? P.bands.div(6) : float(4);
    const phase = theta.add(radius.div(a)).mul(turns);
    const blur = pixel.mul(turns).mul(float(1).div(a).add(float(1).div(radius)));
    const contrast = P.contrast ?? float(0.20);
    const band = contrast.oneMinus().add(cos(phase).mul(contrast).mul(gaussian(blur.mul(0.36))));
    return { grating: vec4(angle, relativePitch, P.fan ?? float(0.19), band), facets: vec4(0, 0, 0.42, 0) };
  }

  const unresolved = smoothstep(float(0.22), float(0.85), P.resolve ? pixel.div(P.resolve) : pixel);
  if (style === 'shatter') {
    // Skew rows, then split each parallelogram along one of its diagonals.
    const skew = vec2(p.x.add(p.y.mul(0.42)), p.y.mul(0.88));
    const row = floor(skew.y);
    const grid = vec2(skew.x.add(randomCell(vec2(row, 0), 4)), skew.y);
    const cell = floor(grid);
    const local = fract(grid);
    const diagonal = mix(local.x, local.x.oneMinus(), float(randomCell(cell, 6).greaterThan(0.5)));
    const shard = cell.mul(2).add(vec2(float(local.y.greaterThan(diagonal)), 0));
    const angle = randomCell(shard, 9).mul(Math.PI);
    const tilt = axis(randomCell(shard, 19).mul(TAU)).mul(P.tilt ?? float(0.13));
    const pick = randomCell(shard, 31);
    // Three dies of different pitch, one per shard.
    const pitch = P.pitchSet
      ? select(pick.lessThan(1 / 3), float(1), select(pick.lessThan(2 / 3), P.pitchSet.x, P.pitchSet.y))
      : pick.mul(0.30).add(0.85);
    const border = min(local, local.oneMinus());
    const edge = min(min(border.x, border.y), abs(local.y.sub(diagonal)).mul(Math.SQRT1_2));
    const boundary = smoothstep(float(0), max(pixel.mul(0.6), 1e-5), edge).oneMinus();
    return { grating: vec4(angle, pitch, P.fan ?? float(0.19), P.coverage ?? float(1)), facets: vec4(tilt, 0.55, max(unresolved, boundary)) };
  }

  const nebula = style === 'nebula';
  // Glints kept below the pixel (resolve > 1) would beat with the pixel grid on a regular lattice: shift each row.
  const lattice = P.resolve ? vec2(p.x.add(randomCell(vec2(floor(p.y), 0), 61)), p.y) : p;
  const cell = floor(lattice);
  const centre = vec2(randomCell(cell, 13), randomCell(cell, 23)).sub(0.5).mul(0.24);
  const local = fract(lattice).sub(0.5).sub(centre);
  const random = randomCell(cell, 7);
  const turn = randomCell(cell, 17).mul(TAU);
  const oriented = axis(turn);
  const flake = vec2(dot(local, oriented), dot(local, perpendicular(oriented))).abs();
  // Hexagonal pigment flakes in a dark binder versus small round metallised dots.
  const hexagon = max(flake.x, flake.x.mul(0.5).add(flake.y.mul(0.8660254)));
  const distance = !nebula ? length(flake) : P.shape
    ? select(P.shape.lessThan(0.5), hexagon, select(P.shape.lessThan(1.5), max(flake.x, flake.y), length(flake)))
    : hexagon;
  let radius: Scalar = nebula ? random.mul(0.11).add(0.23) : random.mul(0.09).add(0.14);
  if (P.coverage) radius = min(radius.mul(P.coverage), 0.49);
  const edge = clamp(pixel.mul(0.5), 0.001, 0.16);
  const coverage = smoothstep(radius.sub(edge), radius.add(edge), distance).oneMinus();
  const angle = nebula ? turn : random.sub(0.5).mul(0.42);
  const tilt = oriented.mul(P.tilt ?? float(nebula ? 0.24 : 0.10));
  const flakePitch = !nebula ? float(1) : P.pitchSet ? mix(float(1), P.pitchSet.x, random) : random.mul(0.38).add(0.84);
  let grating: Quad = vec4(angle, flakePitch, nebula ? float(0.28) : P.fan ?? float(0.12), coverage);
  let facets: Quad = vec4(tilt, coverage.mul(nebula ? 1.15 : 2.1), unresolved);
  if (nebula && P.stars) {
    // Sparse large flakes on their own lattice, laid over the fine glitter.
    const ratio = max(P.stars.x, 1);
    const q = p.div(ratio), starCell = floor(q);
    const present = float(randomCell(starCell, 41).lessThan(P.stars.y));
    const starLocal = fract(q).sub(0.5);
    const starRadius = randomCell(starCell, 43).mul(0.08).add(0.30);
    const starPixel = pixel.div(ratio);
    const starEdge = clamp(starPixel.mul(0.5), 0.001, 0.16);
    const star = smoothstep(starRadius.sub(starEdge), starRadius.add(starEdge), length(starLocal)).oneMinus().mul(present);
    const starTurn = randomCell(starCell, 47).mul(TAU);
    const starPitch = P.pitchSet ? mix(float(1), P.pitchSet.x, randomCell(starCell, 53)) : float(1);
    const starResolved = smoothstep(float(0.22), float(0.85), P.resolve ? starPixel.div(P.resolve) : starPixel);
    grating = mix(grating, vec4(starTurn, starPitch, 0.28, star), star);
    facets = mix(facets, vec4(axis(starTurn).mul(P.tilt ?? float(0.24)), star.mul(1.15), starResolved), star);
  }
  return { grating, facets };
}

/** Share of the support carried by the element at this fragment (flakes, dots, grating area). Lets a caller show
 * the binder between flakes in its own base material. */
export function foilElementCoverage(style: FoilStyle, inputs: FoilOpticsInputs): Scalar {
  const mm = inputs.sizeM.mul(1000);
  const feature = max(inputs.featureSizeMM, 0.02);
  const p = inputs.uv.mul(mm).div(feature);
  const fromCentre = (inputs.patternUV ?? inputs.uv).sub(0.5).mul(mm).div(feature);
  const pixel = max(length(dFdx(inputs.uv).mul(mm)), length(dFdy(inputs.uv).mul(mm))).div(feature);
  return makeElement(style, p, pixel, fromCentre, inputs).grating.w;
}

function surfaceFrame(uv: Pair, n: RGB) {
  const du = dFdx(uv), dv = dFdy(uv);
  const dx = dFdx(positionView), dy = dFdy(positionView);
  const determinant = du.x.mul(dv.y).sub(du.y.mul(dv.x));
  const hand = select(determinant.lessThan(0), float(-1), float(1));
  const u = dx.mul(dv.y).sub(dy.mul(du.y)).mul(hand);
  const v = dy.mul(du.x).sub(dx.mul(dv.x)).mul(hand);
  const tangent = u.sub(n.mul(dot(n, u)));
  const fallback = cross(select(abs(n.z).lessThan(0.8), vec3(0, 0, 1), vec3(0, 1, 0)), n);
  const t = select(dot(tangent, tangent).greaterThan(1e-24), tangent, fallback).normalize().toVar();
  const b = cross(n, t);
  const bitangent = b.mul(select(dot(b, v).lessThan(0), float(-1), float(1))).toVar();
  return { t, b: bitangent };
}

/**
 * Direct reflected radiance for one scene light, prior to tone mapping. Both directions
 * point away from the fragment. lightColor includes light attenuation, shadowing and,
 * for an area source, solid angle. sourceRadius is its apparent angular radius in radians.
 * The caller applies decal/ink coverage separately. A black light returns black.
 */
export function buildFoilOptics(
  inputs: FoilOpticsInputs, lightDirectionView: RGB, lightColor: RGB, sourceRadius: Scalar = float(0),
): RGB {
  const styles = inputs.styles ?? FOIL_STYLES;
  if (!styles.length) return vec3(0);
  const n = inputs.normalView;
  const { t, b } = surfaceFrame(inputs.uv, n);
  const mm = inputs.sizeM.mul(1000);
  const feature = max(inputs.featureSizeMM, 0.02);
  const p = inputs.uv.mul(mm).div(feature);
  const fromCentre = (inputs.patternUV ?? inputs.uv).sub(0.5).mul(mm).div(feature);
  // Differentiate the continuous support, never nearest-filtered material parameters.
  const pixel = max(length(dFdx(inputs.uv).mul(mm)), length(dFdy(inputs.uv).mul(mm))).div(feature);
  let grating: Quad = vec4(0), facets: Quad = vec4(0), meanArea: Scalar = float(0);
  for (const style of styles) {
    const element = makeElement(style, p, pixel, fromCentre, inputs);
    const mask = styles.length === 1 ? float(1) : float(inputs.style.equal(FOIL_STYLES.indexOf(style)));
    grating = grating.add(element.grating.mul(mask));
    facets = facets.add(element.facets.mul(mask));
    meanArea = meanArea.add(mask.mul(style === 'nebula' ? 0.30 : style === 'sparkle' ? 0.11 : 1));
  }

  const l = lightDirectionView;
  const v = positionViewDirection;
  const sum = l.add(v);
  const q = vec2(dot(sum, t), dot(sum, b)).toVar();
  const qz = dot(sum, n);
  const tilt = facets.xy.mul(facets.w.oneMinus());
  const facetQ = q.sub(tilt.mul(qz));
  const g = axis(inputs.orientationRad.add(grating.x));
  const pitch = clamp(inputs.pitchNm, 250, 4500).mul(grating.y);
  // Reflection grating equation: m*lambda = d*|(L+V) . G|, with the
  // perpendicular component suppressed by the finite azimuthal fan of each groove.
  const along = abs(dot(facetQ, g));
  const transverse = dot(facetQ, perpendicular(g));
  const P = inputs.params ?? {};
  const qPixel = max(length(dFdx(q)), length(dFdy(q))).mul(0.289);
  let spread = qPixel.mul(qPixel).add(sourceRadius.mul(sourceRadius).mul(0.25));
  if (P.roughness) spread = spread.add(P.roughness.mul(P.roughness));
  const angularSigma = min(sqrt(spread), 1);
  let fanSq = grating.z.mul(grating.z).add(angularSigma.mul(angularSigma)).add(1e-6);
  if (P.grooveSpread) fanSq = fanSq.add(P.grooveSpread.mul(P.grooveSpread));
  const fan = sqrt(fanSq);
  const envelope = gaussian(transverse.div(fan)).mul(grating.z.div(fan));
  const wavelength = along.mul(pitch);
  const widthNm = P.pitchSpread
    ? sqrt(angularSigma.mul(pitch).pow(2).add(wavelength.mul(P.pitchSpread).pow(2)))
    : angularSigma.mul(pitch);
  // Lacquer dye: smooth edge between a floor and full transmission, evaluated at each order's wavelength.
  const dye = (nm: Scalar): Scalar => {
    const tint = P.tint;
    if (!tint) return float(1);
    const pass = float(1).div(exp(nm.sub(tint.y).div(max(tint.z, 1)).mul(-4)).add(1));
    const shaped = select(tint.x.lessThan(1.5), pass, pass.oneMinus());
    return select(tint.x.lessThan(0.5), float(1), tint.w.add(tint.w.oneMinus().mul(shaped)));
  };
  const gain = (order: 1 | 2, nm: Scalar): Scalar => (P.phase ? orderGain(order, P.phase, nm) : float(order === 1 ? 1 : 0.28));
  const orders = foilSpectrum(wavelength, widthNm).mul(dye(wavelength).mul(gain(1, wavelength)))
    .add(foilSpectrum(wavelength.mul(0.5), widthNm.mul(0.5)).mul(dye(wavelength.mul(0.5)).mul(gain(2, wavelength.mul(0.5)))));
  const diffracted = orders.mul(envelope).mul(grating.w);
  const mirrorWidth = sqrt(angularSigma.mul(angularSigma).add(0.0144));
  const mirror = gaussian(length(facetQ).div(mirrorWidth)).mul(float(0.0144).div(mirrorWidth.mul(mirrorWidth)));
  const mirrorColor = P.mirrorTint ?? vec3(1);
  const resolved = diffracted.add(mirrorColor.mul(mirror.mul(facets.z)));
  // At distance, replace random facet identities by the angular response averaged over
  // their azimuth. Only smooth frame geometry and the nominal grating pitch survive.
  let reflectance = resolved;
  if (styles.some(style => style === 'shatter' || style === 'sparkle' || style === 'nebula'
    || (style === 'prism' && inputs.prismPattern !== undefined))) {
    const nominalPitch = clamp(inputs.pitchNm, 250, 4500);
    const radial = length(q);
    const meanOrders = foilSpectrum(radial.mul(nominalPitch), nominalPitch.mul(angularSigma.add(0.09)));
    let meanGrating = meanOrders.mul(float(0.19).div(radial.add(0.19))).mul(dye(radial.mul(nominalPitch)));
    // Same order gain and grating share as the resolved pattern: no rainbow at any distance without grooves.
    if (P.phase) meanGrating = meanGrating.mul(gain(1, radial.mul(nominalPitch)));
    if (P.coverage && styles.every(style => style === 'prism' || style === 'shatter')) meanGrating = meanGrating.mul(P.coverage);
    const mean = meanGrating.add(mirrorColor.mul(gaussian(radial.div(0.37)).mul(0.25)));
    reflectance = mix(resolved, mean.mul(meanArea), facets.w);
  }
  const incidence = max(dot(n, l), 0).mul(smoothstep(float(0), float(0.035), dot(n, v)));
  return lightColor.mul(incidence).mul(max(inputs.strength, 0)).mul(reflectance);
}
