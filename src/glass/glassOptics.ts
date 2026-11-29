// Optique du verre massif en temps réel : sortie du rayon par la face arrière et dispersion spectrale.
//
// Sortie exacte (`glassOptics.exit`) : la transmission historique (transmissionNodes.ts) décale le rayon réfracté à l'entrée
// d'une épaisseur, puis lit l'image des faces arrière, qui porte leur propre réfraction calculée comme une entrée.
// Sur un objet plein (boule, nœud, prisme, dragon), cela donne une loupe, jamais l'image renversée d'une lentille
// boule ni les reflets totaux des arêtes. Avec la sortie exacte, les faces avant :
//   1. réfractent le rayon de vue (air → verre, normale de la face avant) ;
//   2. cherchent où il ressort : la passe arrière écrit, par pixel, la distance de la face arrière et sa normale
//      (octaèdre, canaux b et a de son attache de profondeur) ; deux itérations de projection suffisent sur un objet convexe ;
//   3. réfractent à nouveau à la sortie (verre → air, normale de la face arrière), ou réfléchissent en totalité si l'angle
//      dépasse l'angle limite (réflexion totale interne) ; Fresnel diélectrique exact à cette interface ;
//   4. suivent le rayon sorti dans la capture du décor sans verre, en marchant contre ses distances (canal g), comme le
//      `lookThrough` de jeantimex/glass, au lieu d'une projection à épaisseur fixe.
// Réservée aux verres sans milieu composite (pas de liquide ni de mousse) : dans une bouteille creuse, la face arrière la
// plus proche est la paroi intérieure, et le rayon y entre dans le liquide, ce que le modèle du milieu traite déjà.
//
// Dispersion spectrale (`glassOptics.spectral`) : au lieu de trois indices fixes (rouge, vert, bleu), trois longueurs d'onde
// tirées par pixel et par image dans trois bandes (400–490, 490–580, 580–700 nm), indices de Cauchy pris au nombre d'Abbe
// du réglage, couleurs pondérées par CIE 1931 (ajustement de Wyman, Sloan et Shirley) ramené en sRGB linéaire et
// renormalisé par image (un fond uniforme reste exactement blanc). La TRAA accumule un arc-en-ciel continu au coût des
// trois lectures actuelles.
//
// Adresse : `?sortie=1` / `?sortie=0`, `?spectre=1` / `?spectre=0` (sinon le défaut de la page : le Studio active les deux,
// le banc de verre garde l'ancien modèle pour ses tests).
import type { Node } from 'three/webgpu';
import { abs, exp, float, max, min, normalize, select, sqrt, uniform, vec2, vec3 } from 'three/tsl';

const params = typeof location === 'undefined' ? null : new URLSearchParams(location.search);
const flag = (name: string): number | null => {
  const v = params?.get(name);
  return v === null || v === undefined ? null : v === '0' ? 0 : 1;
};

/** Réglages partagés par tous les verres de la page (uniforms : aucune recompilation). */
export const glassOptics = {
  exit: uniform(flag('sortie') ?? 0),
  spectral: uniform(flag('spectre') ?? 0),
};

/** Défaut de la page quand l'adresse ne dit rien (le Studio : tout actif). */
export function setGlassOpticsDefaults(d: { exit?: boolean; spectral?: boolean }): void {
  if (d.exit !== undefined && flag('sortie') === null) glassOptics.exit.value = d.exit ? 1 : 0;
  if (d.spectral !== undefined && flag('spectre') === null) glassOptics.spectral.value = d.spectral ? 1 : 0;
}

/** Normale unitaire → octaèdre [-1, 1]² (deux demi-flottants suffisent). */
export function octEncode(n: Node<'vec3'>): Node<'vec2'> {
  const p = n.xy.div(abs(n.x).add(abs(n.y)).add(abs(n.z)));
  const s = vec2(select(p.x.greaterThanEqual(0.0), float(1.0), float(-1.0)), select(p.y.greaterThanEqual(0.0), float(1.0), float(-1.0)));
  const folded = vec2(float(1.0).sub(abs(p.y)), float(1.0).sub(abs(p.x))).mul(s);
  return select(n.z.lessThan(0.0), folded, p);
}

/** Octaèdre → normale unitaire. */
export function octDecode(e: Node<'vec2'>): Node<'vec3'> {
  const nz = float(1.0).sub(abs(e.x)).sub(abs(e.y));
  const t = max(nz.negate(), 0.0);
  const x = e.x.add(select(e.x.greaterThanEqual(0.0), t.negate(), t));
  const y = e.y.add(select(e.y.greaterThanEqual(0.0), t.negate(), t));
  return normalize(vec3(x, y, nz));
}

/**
 * Fresnel diélectrique exact (non polarisé) d'une interface, `cosI` côté incident, `eta` = n_incident / n_transmis.
 * Vaut 1 en réflexion totale.
 */
export function fresnelDielectric(cosI: Node<'float'>, eta: Node<'float'>): Node<'float'> {
  const c = min(max(cosI, 0.0), 1.0);
  const sin2T = eta.mul(eta).mul(float(1.0).sub(c.mul(c)));
  const cosT = sqrt(max(float(1.0).sub(sin2T), 0.0));
  const rs = eta.mul(c).sub(cosT).div(eta.mul(c).add(cosT));
  const rp = c.sub(eta.mul(cosT)).div(c.add(eta.mul(cosT)));
  return select(sin2T.greaterThanEqual(1.0), float(1.0), rs.mul(rs).add(rp.mul(rp)).mul(0.5));
}

// Longueurs d'onde de Fraunhofer (µm) : d (587,6), F (486,1), C (656,3).
const LD = 0.5876, LF = 0.4861, LC = 0.6563;

/**
 * Indice de Cauchy n(λ) = A + B/λ² pour un indice `iorD` à 587,6 nm et un nombre d'Abbe V = (n_d − 1)/(n_F − n_C).
 * `dispersion` est le réglage Khronos (KHR_materials_dispersion : 20/V) ; λ en nm.
 */
export function cauchyIor(iorD: Node<'float'>, dispersion: Node<'float'>, lambdaNm: Node<'float'>): Node<'float'> {
  const dFC = iorD.sub(1.0).mul(dispersion).div(20.0); // n_F − n_C
  const B = dFC.div(1 / (LF * LF) - 1 / (LC * LC));
  const l = lambdaNm.div(1000.0);
  return max(iorD.add(B.mul(float(1.0).div(l.mul(l)).sub(1 / (LD * LD)))), 1.0);
}

const g = (l: Node<'float'>, mu: number, s1: number, s2: number): Node<'float'> => {
  const t = l.sub(mu).div(select(l.lessThan(mu), float(s1), float(s2)));
  return exp(t.mul(t).mul(-0.5));
};

/** Réponse CIE 1931 2° (Wyman, Sloan, Shirley 2013) en sRGB linéaire, bornée à ≥ 0 ; λ en nm. */
export function spectralRGB(l: Node<'float'>): Node<'vec3'> {
  const x = g(l, 599.8, 37.9, 31.0).mul(1.056).add(g(l, 442.0, 16.0, 26.7).mul(0.362)).sub(g(l, 501.1, 20.4, 26.2).mul(0.065));
  const y = g(l, 568.8, 46.9, 40.5).mul(0.821).add(g(l, 530.9, 16.3, 31.1).mul(0.286));
  const z = g(l, 437.0, 11.8, 36.0).mul(1.217).add(g(l, 459.0, 26.0, 13.8).mul(0.681));
  const r = x.mul(3.2406).sub(y.mul(1.5372)).sub(z.mul(0.4986));
  const gg = x.mul(-0.9689).add(y.mul(1.8758)).add(z.mul(0.0415));
  const b = x.mul(0.0557).sub(y.mul(0.204)).add(z.mul(1.057));
  return max(vec3(r, gg, b), vec3(0.0));
}

/** Bandes (nm) des trois tirages : rouge, vert, bleu. */
export const SPECTRAL_BANDS: readonly [number, number][] = [[580, 700], [490, 580], [400, 490]];
