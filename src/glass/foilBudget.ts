// Budget optique d'une feuille diffractante, partagé par le temps réel (foilOptics.ts) et les lanceurs de rayons
// (tracedFoil.wgsl, mêmes formules et mêmes bornes). Réseau sinusoïdal de profondeur h sous un vernis d'indice n :
// l'ordre m reçoit J_m(2π n h / λ)², les deux signes de m se confondant dans |q|. À profondeur nulle, J1 et J2 sont nuls :
// aucun arc-en-ciel, à aucune distance ; ce que les ordres gagnent, le miroir le perd, longueur d'onde par longueur d'onde.
import { CanvasTexture, Color, NearestFilter, type Node } from 'three/webgpu';
import { cos, float, max, select, sqrt } from 'three/tsl';

type Scalar = Node<'float'>;

/** Longueur d'onde où la phase est exprimée (nm) et feuille de référence des étiquettes (50 nm sous un indice 1,5). */
const REFERENCE_NM = 550, REFERENCE_PHASE = 2 * Math.PI * 1.5 * 50 / REFERENCE_NM;
/** Phase du réseau à 550 nm. */
export const gratingPhase = (depthNm: number, nc: number): number => 2 * Math.PI * nc * depthNm / REFERENCE_NM;

/** Fonction de Bessel de première espèce J_n (série entière, arguments < 10). */
export function bessel(n: number, x: number): number {
  let sum = 0, term = (x / 2) ** n;
  for (let k = 1; k <= n; k++) term /= k;
  for (let k = 0; k < 40; k++) { sum += term; term *= -(x * x / 4) / ((k + 1) * (k + 1 + n)); }
  return sum;
}
/** Échelles : la feuille de référence garde un premier ordre et un miroir de gain 1. */
export const ORDER_SCALE = 1 / bessel(1, REFERENCE_PHASE) ** 2, MIRROR_SCALE = 1 / bessel(0, REFERENCE_PHASE) ** 2;

const horner = (c: readonly number[], x: Scalar): Scalar => c.slice(0, -1).reduceRight<Scalar>((acc, k) => acc.mul(x).add(k), float(c[c.length - 1]!));
/** Abramowitz et Stegun 9.4.1 et 9.4.3. */
export const J0_LOW = [1, -2.2499997, 1.2656208, -0.3163866, 0.0444479, -0.0039444, 0.00021];
export const J0_AMP = [0.79788456, -0.00000077, -0.0055274, -0.00009512, 0.00137237, -0.00072805, 0.00013558];
export const J0_PHASE = [-0.78539816, -0.04166397, -0.00003954, 0.00262573, -0.00054125, -0.00029333, 0.00013558];
/** Abramowitz et Stegun 9.4.4 et 9.4.6. */
export const J1_LOW = [0.5, -0.56249985, 0.21093573, -0.03954289, 0.00443319, -0.00031761, 0.00001109];
export const J1_AMP = [0.79788456, 0.00000156, 0.01659667, 0.00017105, -0.00249511, 0.00113653, -0.00020033];
export const J1_PHASE = [-2.35619449, 0.12499612, 0.0000565, -0.00637879, 0.00074348, 0.00079824, -0.00029166];

function j0(x: Scalar): Scalar {
  const t = float(3).div(max(x, 3)), y = x.div(3).pow2();
  return select(x.lessThan(3), horner(J0_LOW, y), horner(J0_AMP, t).mul(cos(x.add(horner(J0_PHASE, t)))).div(sqrt(max(x, 3))));
}
function j1(x: Scalar): Scalar {
  const t = float(3).div(max(x, 3)), y = x.div(3).pow2();
  return select(x.lessThan(3), horner(J1_LOW, y).mul(x), horner(J1_AMP, t).mul(cos(x.add(horner(J1_PHASE, t)))).div(sqrt(max(x, 3))));
}
/** Gains des ordres 1 et 2 à la longueur d'onde `nm`, rapportés à la feuille de référence. */
export function orderGain(order: 1 | 2, phase: Scalar, nm: Scalar): Scalar {
  const x = phase.mul(REFERENCE_NM).div(max(nm, 300)).toVar();
  const value = order === 1 ? j1(x) : select(x.lessThan(0.05), x.mul(x).mul(0.125), j1(x).mul(2).div(max(x, 0.05)).sub(j0(x)));
  return value.mul(value).mul(ORDER_SCALE);
}

/** Observateur CIE 1931, ajustement à lobes gaussiens (Wyman, Sloan et Shirley, 2013). */
export function cie(nm: number): [number, number, number] {
  const g = (m: number, s1: number, s2: number) => Math.exp(-0.5 * ((nm - m) / (nm < m ? s1 : s2)) ** 2);
  return [
    1.056 * g(599.8, 37.9, 31.0) + 0.362 * g(442.0, 16.0, 26.7) - 0.065 * g(501.1, 20.4, 26.2),
    0.821 * g(568.8, 46.9, 40.5) + 0.286 * g(530.9, 16.3, 31.1),
    1.217 * g(437.0, 11.8, 36.0) + 0.681 * g(459.0, 26.0, 13.8),
  ];
}
/** Colorant du vernis : mode (0 incolore, 1 passe-haut, 2 passe-bas), bord et largeur (nm), plancher. */
export interface FoilDye { mode: number; edge: number; width: number; floor: number }
export function dyeAt(nm: number, d: FoilDye): number {
  if (d.mode === 0) return 1;
  const pass = 1 / (1 + Math.exp(-4 * (nm - d.edge) / Math.max(d.width, 1)));
  return d.floor + (1 - d.floor) * (d.mode === 1 ? pass : 1 - pass);
}
/** Couleur du miroir : spectre plat × colorant × ordre 0, rapporté à la feuille de référence incolore. */
export function mirrorColor(phase: number, d: FoilDye): Color {
  const rgb = (x: number, y: number, z: number) => [
    3.2406 * x - 1.5372 * y - 0.4986 * z, -0.9689 * x + 1.8758 * y + 0.0415 * z, 0.0557 * x - 0.2040 * y + 1.0570 * z];
  const f = [0, 0, 0], w = [0, 0, 0];
  for (let nm = 380; nm <= 730; nm += 5) {
    const k = dyeAt(nm, d) * bessel(0, phase * REFERENCE_NM / nm) ** 2 * MIRROR_SCALE;
    cie(nm).forEach((c, i) => { f[i]! += c * k; w[i]! += c; });
  }
  const a = rgb(f[0]!, f[1]!, f[2]!), b = rgb(w[0]!, w[1]!, w[2]!);
  return new Color(Math.max(0, a[0]! / b[0]!), Math.max(0, a[1]! / b[1]!), Math.max(0, a[2]! / b[2]!));
}

/**
 * Réglages d'une feuille pour les lanceurs de rayons : nom, borne basse et haute, dans l'ordre du noyau (glassFoilUnpack,
 * tracedFoil.wgsl). Chaque valeur tient sur 16 bits, dans deux canaux d'un texel.
 */
const FIELDS = [
  ['phase', 0, 4], ['fan', 0, 1], ['rough', 0, 0.2], ['pitch', 200, 2500],
  ['tintMode', 0, 2], ['tintEdge', 400, 700], ['tintWidth', 0, 200], ['tintFloor', 0, 1],
  ['coverage', 0, 2], ['feature', 0, 10], ['pitchSpread', 0, 0.1], ['grooveSpread', 0, 0.5],
  ['centreX', -0.5, 1.5], ['centreY', -0.5, 1.5], ['tilt', 0, 1], ['pitchSetX', 0, 4],
  ['pitchSetY', 0, 4], ['swirl', 0, 80], ['hand', -1, 1], ['bands', 0, 100],
  ['contrast', 0, 1], ['shape', 0, 2], ['seedX', 0, 1500], ['seedY', 0, 1500],
] as const;
export type FoilBudget = Record<typeof FIELDS[number][0], number>;

/** Texture de réglages (un texel par valeur), relue au plus proche. */
export function budgetTexture(values: FoilBudget, into?: CanvasTexture): CanvasTexture {
  const canvas = (into?.image as HTMLCanvasElement | undefined) ?? document.createElement('canvas');
  canvas.width = FIELDS.length; canvas.height = 1;
  const ctx = canvas.getContext('2d')!, img = ctx.createImageData(FIELDS.length, 1);
  FIELDS.forEach(([name, lo, hi], i) => {
    const bits = Math.round(Math.max(0, Math.min(1, (values[name] - lo) / (hi - lo))) * 65535);
    img.data.set([bits & 255, bits >> 8, 0, 255], i * 4);
  });
  ctx.putImageData(img, 0, 0);
  const t = into ?? new CanvasTexture(canvas);
  t.minFilter = t.magFilter = NearestFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}
/** Bornes pour le test d'accord avec le noyau WGSL. */
export const BUDGET_FIELDS = FIELDS;
