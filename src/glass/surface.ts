// Couche de surface optionnelle du verre (eau, buée…) : contrat entre GlassMaterial et un fournisseur
// (src/surface/WetGlass.ts). Tout est en espace UV du mesh.
import type { TextureNode } from 'three/webgpu';

/* eslint-disable @typescript-eslint/no-explicit-any */
type U = any;

export interface GlassSurfaceInputs {
  /** Nouveau nœud texture : buée f ∈ [0,1] dans le canal r (le fournisseur tient sa valeur à jour). */
  fogNode(): TextureNode;
  /** Nouveau nœud texture : hauteur d'eau (mm) dans le canal r. */
  heightNode(): TextureNode;
  /** Mètres par unité d'UV (vec2). */
  metersPerUV: U;
  /** 1 / taille des cartes (vec2). */
  texel: U;
  /** Profondeur de l'effet loupe des gouttes (m). */
  lensDepth: U;
  /** Opacité de la buée dense [0, 1]. */
  fogOpacity: U;
  /** Rugosité équivalente de la buée dense. */
  fogRoughness: U;
  /** 0/1 : couche active. */
  enabled: U;
}

import * as TSLm from 'three/tsl';
const {
  Fn, uv, vec2, vec3, vec4, float, normalize, cross, dFdx, dFdy, positionView, normalViewGeometry, faceDirection,
  cameraViewMatrix, select, max,
} = TSLm as U;

export interface SurfaceNodes {
  /** Buée f ∈ [0, 1] au fragment (0 si la couche est inactive). */
  fog: U;
  /** Normale perturbée par l'eau, espace vue (normalNode du matériau). */
  normalView: U;
  /** Décalage monde du point de sortie dû à l'effet loupe des gouttes. */
  lens: U;
}

/**
 * Nœuds de surface : normale perturbée par la hauteur d'eau (pentes réelles en m/m, repère cotangent
 * dérivé des dérivées écran de la position et des UV — pas d'attribut tangent nécessaire), buée, loupe.
 */
export function buildSurfaceNodes(s: GlassSurfaceInputs): SurfaceNodes {
  const p = uv();
  const fogTex = s.fogNode(), hTex = s.heightNode();
  const on = s.enabled.greaterThan(0.5);
  const fog = select(on, float(fogTex.sample(p).r), float(0.0)).toVar('surfFog');
  const e = s.texel;
  const h = (o: U): U => float(hTex.sample(p.add(o)).r);
  // pentes (mm → m) par différences centrées, sur des mètres d'UV
  const su = h(vec2(e.x, 0.0)).sub(h(vec2(e.x.negate(), 0.0))).div(e.x.mul(2.0).mul(s.metersPerUV.x)).mul(0.001);
  const sv = h(vec2(0.0, e.y)).sub(h(vec2(0.0, e.y.negate()))).div(e.y.mul(2.0).mul(s.metersPerUV.y)).mul(0.001);
  const N = normalize(normalViewGeometry).mul(faceDirection).toVar('surfN');
  const dp1 = dFdx(positionView), dp2 = dFdy(positionView);
  const duv1 = dFdx(p), duv2 = dFdy(p);
  const dp2perp = cross(dp2, N), dp1perp = cross(N, dp1);
  const Tn = normalize(dp2perp.mul(duv1.x).add(dp1perp.mul(duv2.x)));
  const Bn = normalize(dp2perp.mul(duv1.y).add(dp1perp.mul(duv2.y)));
  const nP = normalize(N.sub(Tn.mul(su)).sub(Bn.mul(sv)));
  const normalViewNode = select(on, nP, N).toVar('surfNormal');
  // loupe : une calotte convexe dévie le rayon vers son axe → le décor vu au travers est renversé, agrandi
  const dView = normalViewNode.sub(N);
  const lens = vec4(dView, 0.0).mul(cameraViewMatrix).xyz.mul(s.lensDepth.negate()).toVar('surfLens');
  void Fn; void vec3; void max;
  return { fog, normalView: normalViewNode, lens };
}
