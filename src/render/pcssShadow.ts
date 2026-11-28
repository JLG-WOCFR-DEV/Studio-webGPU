// Ombres douces PCSS (Fernando 2005) pour une lumière directionnelle à caméra orthographique.
// La largeur de pénombre vient de la taille angulaire de la source : w = (dRécepteur − dBloqueur) · tan(θ).
// Même paramètre θ que les caustiques douces : une seule notion de « taille du soleil » dans le moteur.
//
// 1. Recherche des bloqueurs : N taps (disque de Vogel tourné par IGN) dans un rayon = pénombre maximale ;
//    profondeur moyenne des taps plus proches de la lumière que le récepteur.
// 2. Filtrage PCF : N taps compare() dans le rayon de pénombre estimé (≥ rayon min, ≤ rayon max).
// Les profondeurs d'une caméra orthographique sont linéaires dans [near, far] : la conversion en distance est
// une simple multiplication par (far − near).
import { Fn, float, vec2, ivec2, int, Loop, texture, textureLoad, reference, renderGroup, screenCoordinate, interleavedGradientNoise, uniform, If, max, min, tan, radians, select } from 'three/tsl';
import type { DirectionalLight, Node } from 'three/webgpu';

/* eslint-disable @typescript-eslint/no-explicit-any */
type T = any;

export interface PCSSOptions {
  /** Demi-angle angulaire de la source, en degrés (soleil : 0,27°). Uniform, modifiable à chaud. */
  halfAngleDeg: number;
  /** Taps de recherche et de filtrage. */
  taps: number;
  /** Rayon de filtrage maximal, en texels. */
  maxRadiusTexels: number;
  /** Rayon de filtrage minimal, en texels : en dessous, les marches de la carte restent visibles près des contacts. */
  minRadiusTexels: number;
}

const DEFAULTS: PCSSOptions = { halfAngleDeg: 0.27, taps: 16, maxRadiusTexels: 24, minRadiusTexels: 2 };

/** Disque de Vogel : point i de n, tourné de phi. */
const vogel = (i: T, n: T, phi: T): T => {
  const r = (i.add(0.5)).div(n).sqrt();
  const theta = i.mul(2.39996323).add(phi);
  return vec2(r.mul(theta.cos()), r.mul(theta.sin()));
};

export interface PCSSHandle { filter: T; halfAngle: ReturnType<typeof uniform> }

/** Construit le filtre et l'installe sur `light.shadow.filterNode`. Retourne l'uniform d'angle (degrés). */
export function installPCSS(light: DirectionalLight, opts: Partial<PCSSOptions> = {}): PCSSHandle {
  const o = { ...DEFAULTS, ...opts };
  const halfAngle = uniform(o.halfAngleDeg).setGroup(renderGroup);
  const filter = Fn(({ depthTexture, shadowCoord, shadow, depthLayer }: T) => {
    const mapSize = (reference('mapSize', 'vec2', shadow) as T).setGroup(renderGroup);
    const cam = shadow.camera as { right: number; left: number; far: number; near: number };
    // Largeur du frustum et profondeur en unités monde (caméra orthographique : constantes à la compilation
    // du filtre ; si la caméra change de taille, réinstaller le filtre).
    const worldPerUnitDepth = float(cam.far - cam.near);
    const worldPerTexelX = float(cam.right - cam.left).div(mapSize.x);
    const tanTheta = tan(radians(halfAngle));
    const texel = vec2(1).div(mapSize);
    const uv = shadowCoord.xy, z = shadowCoord.z;
    const phi = interleavedGradientNoise(screenCoordinate.xy).mul(6.28318530718);
    const n = float(o.taps);
    const rMax = float(o.maxRadiusTexels);

    // Lecture brute par textureLoad : la texture n'a qu'un sampler, et il est de comparaison (PCF).
    const sampleDepth = (p: T): T => {
      const px = ivec2(p.mul(mapSize).floor());
      const d = depthTexture.isArrayTexture ? textureLoad(depthTexture, px, int(0), depthLayer) : textureLoad(depthTexture, px);
      return d.x;
    };
    const compareAt = (p: T): T => {
      let d = texture(depthTexture, p);
      if (depthTexture.isArrayTexture) d = d.depth(depthLayer);
      return d.compare(z);
    };

    // Le sampler de la texture est choisi par le PREMIER nœud rencontré (une seule liaison par texture) :
    // on émet d'abord une comparaison pour obtenir un sampler de comparaison ; textureLoad n'en a pas besoin.
    const center = compareAt(uv).toVar();
    // 1. bloqueurs
    const searchR = rMax.mul(texel.x);
    const sum = float(0).toVar(), cnt = float(0).toVar();
    Loop({ start: int(0), end: int(o.taps), type: 'int', condition: '<' }, ({ i }: T) => {
      const d = sampleDepth(uv.add(vogel(float(i), n, phi).mul(searchR)));
      If(d.lessThan(z), () => { sum.addAssign(d); cnt.addAssign(1); });
    });
    const lit = float(1).toVar();
    If(cnt.greaterThan(0), () => {
      const dBlocker = sum.div(cnt);
      // pénombre en texels, bornée
      const penumbraWorld = z.sub(dBlocker).mul(worldPerUnitDepth).mul(tanTheta);
      const rTex = min(max(penumbraWorld.div(worldPerTexelX), o.minRadiusTexels), rMax);
      const r = rTex.mul(texel.x);
      // 2. PCF
      const acc = float(0).toVar();
      Loop({ start: int(0), end: int(o.taps), type: 'int', condition: '<' }, ({ i }: T) => {
        acc.addAssign(compareAt(uv.add(vogel(float(i), n, phi.add(1.0)).mul(r))));
      });
      lit.assign(acc.div(n));
    });
    return select(cnt.greaterThan(0), lit, center);
  });
  (light.shadow as unknown as { filterNode: Node | null }).filterNode = filter as unknown as Node;
  return { filter, halfAngle };
}
