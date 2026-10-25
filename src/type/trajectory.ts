// Miroir CPU de la trajectoire de TypeCards.ts (même formule, ligne à ligne). Sert aux tests qui ne peuvent pas lire les
// sommets sur le GPU (T73 : coplanarité) et à vérifier l'arrivée exacte. Toute modification de TypeCards.place doit être
// reportée ici ; T73 échoue si les deux divergent sur la flexion.
import { DISPERSE_AT_S, DISPERSE_DUR_S, type CardData } from './sequences.js';

type V3 = [number, number, number];

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (e0: number, e1: number, x: number): number => {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const len = (a: V3): number => Math.hypot(a[0], a[1], a[2]);
const norm = (a: V3): V3 => { const l = len(a) || 1; return mul(a, 1 / l); };
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const mix = (a: V3, b: V3, v: number): V3 => add(mul(a, 1 - v), mul(b, v));

function bez(s: number, P0: V3, P1: V3, P2: V3, P3: V3): V3 {
  const a = 1 - s;
  return add(add(mul(P0, a * a * a), mul(P1, 3 * a * a * s)), add(mul(P2, 3 * a * s * s), mul(P3, s * s * s)));
}
function dbez(s: number, P0: V3, P1: V3, P2: V3, P3: V3): V3 {
  const a = 1 - s;
  return add(add(mul(sub(P1, P0), 3 * a * a), mul(sub(P2, P1), 6 * a * s)), mul(sub(P3, P2), 3 * s * s));
}

/**
 * Position (x, y, z) du sommet de coordonnées du plan (xl, yl) ∈ [−½, ½]² de la carte `c`, au temps `time` (s, local à la
 * séquence), avec la flexion `flex` (échelle de k) et la dispersion `disp`.
 */
export function cardPoint(
  c: CardData, time: number, xl: number, yl: number, flex = 1,
  disp = { at: DISPERSE_AT_S, dur: DISPERSE_DUR_S },
): V3 {
  const [delay, dur, outDelay, kCard] = c.timing;
  const rawIn = clamp01((time - delay) / dur);
  const tIn = rawIn >= 1 ? 1 : 1 - Math.pow(2, -10 * rawIn);
  const rawOut = clamp01((time - disp.at - outDelay) / disp.dur);
  const t = tIn * (1 - rawOut * rawOut);
  const w = c.fin[2], h = c.fin[3];
  const P0: V3 = [c.p0[0], c.p0[1], c.p0[2]];
  const P1: V3 = [c.p1[0], c.p1[1], c.p1[2]];
  const P2: V3 = [c.p2[0], c.p2[1], c.p2[2]];
  const P3: V3 = [c.fin[0], c.fin[1], 0];
  const kEff = kCard * flex * (1 - smooth(0.6, 1, t));
  const s = clamp01(t - xl * kEff);
  const B = bez(s, P0, P1, P2, P3);
  const T = norm(dbez(s, P0, P1, P2, P3));
  const ref: V3 = Math.abs(T[2]) >= 0.9 ? [0, 1, 0] : [0, 0, 1];
  const N0 = norm(cross(ref, T));
  const roll = c.p0[3] * (1 - t);
  const N = add(mul(N0, Math.cos(roll)), mul(cross(T, N0), Math.sin(roll)));
  const curved = add(add(B, mul(T, xl * w)), mul(N, yl * h));
  const finalPos: V3 = [c.fin[0] + xl * w, c.fin[1] + yl * h, 0];
  const arrive = Math.max(smooth(0.85, 1, t), t >= 1 ? 1 : 0);
  const pos = mix(curved, finalPos, arrive);
  const vis = smooth(0, 0.03, tIn) * (rawOut >= 1 ? 0 : 1);
  const anchor = bez(t, P0, P1, P2, P3);
  return mix(anchor, pos, vis);
}
