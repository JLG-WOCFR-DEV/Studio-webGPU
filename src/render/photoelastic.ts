// Photoélasticité du verre vue au filtre polarisant (option « Contraintes » du mode appareil photo).
//
// Le verre recuit garde des contraintes résiduelles (refroidissement inégal : goulot, épaule, talon, arêtes) qui le
// rendent biréfringent : la lumière qui le traverse prend un retard δ = C · Δσ · e entre ses deux polarisations
// (C ≈ 2,7 nm/cm/MPa pour le verre sodocalcique, Δσ la différence des contraintes principales, e l'épaisseur traversée).
// Entre un polariseur et un analyseur croisés (polariscope), seule la lumière déphasée passe :
//   plan        I/I₀ = sin²(2(θ − φ)) · sin²(π δ / λ)   θ : direction principale, φ : axe du filtre (isoclines sombres) ;
//   circulaire  I/I₀ = sin²(π δ / λ)                    (lames quart d'onde : plus d'isoclines, seules les franges).
// Intégré sur le spectre visible, sin²(π δ / λ) donne les teintes de Michel-Lévy : gris, blanc, jaune, rouge du premier
// ordre (δ ≈ 550 nm), bleu, vert, jaune du deuxième, puis teintes pâles vers le blanc d'ordre supérieur.
//
// Mise en scène : l'analyseur est le filtre polarisant de l'objectif (polarizer.ts, son orientation φ) ; le polariseur est
// supposé derrière le verre (rétroéclairage polarisé), croisé avec lui. Seule la lumière qui traverse le verre (le fond
// réfracté de transmissionNodes.ts, faces avant) est filtrée : le décor vu directement n'est pas éteint, et les reflets
// gardent le facteur du filtre. Le verre sans contrainte devient sombre, les zones contraintes se colorent.
//
// Carte de contraintes procédurale (pas de calcul mécanique) : fond résiduel faible, plus forte où la paroi s'incline
// (épaule, goulot, talon : |n.y| dans le repère de l'objet), aux arêtes (courbure d'écran de la normale), modulée par un
// bruit lent (trempe inégale) et proportionnelle à l'épaisseur traversée mesurée par la passe des faces arrière
// (rapportée à l'épaisseur nominale). Direction principale (isoclines du polariscope plan) : la normale projetée à
// l'écran, complétée par le méridien de l'objet.
//
// Compilé dans le verre sauf `?photoelastic=0`, derrière une branche sur uniform (aucun calcul tant que l'option ou le
// filtre est coupé) ; `?photoelastic=1` l'active au chargement (avec le filtre du mode appareil photo).
import { Vector3, type Node } from 'three/webgpu';
import {
  If, abs, cameraViewMatrix, clamp, dot, float, fwidth, length, max, mix, modelWorldMatrix, mx_fractal_noise_float, normalLocal, normalize,
  positionLocal, positionWorld, saturate, sin, smoothstep, uniform, vec3, vec4,
} from 'three/tsl';
import { polarizerAxis } from './polarizer.js';

const query = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('photoelastic');
/** Code compilé dans le verre (faux seulement avec `?photoelastic=0`). */
export const photoelasticCompiled = query !== '0';

/** Réglages : option active, retard de référence (nm, contrainte 1 à l'épaisseur nominale), polariscope plan (0 : circulaire). */
export const photoelastic = {
  on: uniform(query === '1' ? 1 : 0),
  retardNm: uniform(1100),
  plane: uniform(0),
};

/** Longueurs d'onde (nm) et poids RVB linéaires : CIE 1931 2° (ajustement de Wyman, Sloan et Shirley 2013) → sRGB. */
const LAMBDAS = Array.from({ length: 16 }, (_, i) => 400 + i * 20);
const WEIGHTS: Vector3[] = (() => {
  const g = (l: number, mu: number, s1: number, s2: number): number => Math.exp(-0.5 * ((l - mu) / (l < mu ? s1 : s2)) ** 2);
  const raw = LAMBDAS.map((l) => {
    const x = 1.056 * g(l, 599.8, 37.9, 31.0) + 0.362 * g(l, 442.0, 16.0, 26.7) - 0.065 * g(l, 501.1, 20.4, 26.2);
    const y = 0.821 * g(l, 568.8, 46.9, 40.5) + 0.286 * g(l, 530.9, 16.3, 31.1);
    const z = 1.217 * g(l, 437.0, 11.8, 36.0) + 0.681 * g(l, 459.0, 26.0, 13.8);
    return new Vector3(3.2406 * x - 1.5372 * y - 0.4986 * z, -0.9689 * x + 1.8758 * y + 0.0415 * z, 0.0557 * x - 0.204 * y + 1.057 * z);
  });
  // Blanc équiénergétique : chaque canal somme à 1 (sin² moyen ½ aux ordres élevés : blanc à demi-intensité).
  const sum = raw.reduce((a, w) => a.add(w), new Vector3());
  return raw.map((w) => new Vector3(w.x / sum.x, w.y / sum.y, w.z / sum.z));
})();

/** Teinte de Michel-Lévy (polariscope croisé, lumière blanche) pour un retard `delta` (nm). */
export function michelLevy(delta: Node<'float'>): Node<'vec3'> {
  let acc: Node<'vec3'> = vec3(0);
  for (let i = 0; i < LAMBDAS.length; i++) {
    const s = sin(delta.mul(Math.PI / LAMBDAS[i]!));
    acc = acc.add(vec3(WEIGHTS[i]!.x, WEIGHTS[i]!.y, WEIGHTS[i]!.z).mul(s.mul(s)));
  }
  return max(acc, vec3(0));
}

/**
 * Filtre la lumière transmise `out` (rgb : fond réfracté, a : alpha) du polariscope, en place, pour un fragment de face
 * avant : `thick` épaisseur traversée mesurée, `thickRef` épaisseur nominale, `n` normale monde, `v` vers la caméra.
 */
export function applyPhotoelastic(out: Node<'vec4'> & { assign(v: Node): void }, thick: Node<'float'>, thickRef: Node<'float'>,
  n: Node<'vec3'>, v: Node<'vec3'>): void {
  if (!photoelasticCompiled) return;
  const k = polarizerAxis.strength.mul(photoelastic.on);
  If(k.greaterThan(0.0), () => {
    // Contrainte relative : fond résiduel, pente de la paroi, arêtes, bruit lent de trempe.
    const nL = normalize(normalLocal);
    const slope = smoothstep(0.12, 0.65, abs(nL.y));
    const curv = length(fwidth(n)).div(max(length(fwidth(positionWorld)), 1e-5));
    const edge = smoothstep(6.0, 40.0, curv);
    // Trempe inégale : bruit fractal lent (3 octaves), de quoi faire défiler plusieurs franges sur une face plane.
    const temper = mx_fractal_noise_float(positionLocal.mul(1.7), 3, 2.0, 0.5);
    const stress = max(float(0.3).add(slope.mul(0.85)).add(edge.mul(0.7)).add(temper.mul(0.55)), 0.0);
    const ratio = clamp(thick.div(max(thickRef, 1e-4)), 0.3, 4.0);
    // Obliquité : le chemin dans la paroi s'allonge en 1/cos de l'angle de vue.
    const oblique = float(1).div(max(abs(dot(n, v)), 0.25));
    const delta = photoelastic.retardNm.mul(stress).mul(ratio).mul(oblique);
    // Isoclines (polariscope plan) : près d'une surface libre, les contraintes principales sont parallèle et
    // perpendiculaire au contour ; vue de l'appareil, cette direction suit la normale projetée à l'écran (nette aux bords,
    // faible de face), complétée par le méridien de l'objet (axe vertical local) là où la paroi fait face à l'objectif.
    const up = normalize(modelWorldMatrix.mul(vec4(0, 1, 0, 0)).xyz);
    const t = up.sub(n.mul(dot(n, up)));
    const d = cameraViewMatrix.mul(vec4(n, 0)).xy.add(cameraViewMatrix.mul(vec4(t, 0)).xy.mul(0.3));
    const r2 = max(dot(d, d), 1e-8);
    const c2t = d.x.mul(d.x).sub(d.y.mul(d.y)).div(r2), s2t = d.x.mul(d.y).mul(2).div(r2);
    const cosRel = c2t.mul(polarizerAxis.cos2).add(s2t.mul(polarizerAxis.sin2));
    const iso = mix(float(1), saturate(float(1).sub(cosRel.mul(cosRel))), photoelastic.plane);
    const filt = michelLevy(delta).mul(iso);
    out.assign(vec4(out.rgb.mul(mix(vec3(1), filt, k)), out.a));
  });
}

/** Option « Contraintes (photoélasticité) » : visible avec le filtre polarisant du mode appareil photo. */
export function setPhotoelastic(on: boolean): void { photoelastic.on.value = on ? 1 : 0; }
export function photoelasticOn(): boolean { return photoelasticCompiled && (photoelastic.on.value as number) > 0.5; }
