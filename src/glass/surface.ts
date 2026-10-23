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
  /** Direction de la lumière principale (monde, unitaire, vers la lumière) : reflet décalé des gouttes (C12). */
  lightDir?: U;
  /** Intensité du reflet des gouttes (uniform ; 0 = aucun reflet). */
  glint?: U;
}

import * as TSLm from 'three/tsl';
const {
  Fn, uv, vec2, vec3, vec4, float, normalize, cross, dFdx, dFdy, positionView, normalViewGeometry, faceDirection,
  cameraViewMatrix, select, max, length, dot, pow, clamp, smoothstep,
} = TSLm as U;

export interface SurfaceNodes {
  /** Buée f ∈ [0, 1] au fragment (0 si la couche est inactive). */
  fog: U;
  /** Normale perturbée par l'eau, espace vue (normalNode du matériau). */
  normalView: U;
  /** Décalage monde du point de sortie dû à l'effet loupe des gouttes. */
  lens: U;
  /** Bord sombre [0, 1] : 0 à pente faible, 1 au-delà de ~56° (la lumière ressort ailleurs). */
  dark: U;
  /** Reflet des gouttes (vec3, émissif) : lobe spéculaire décalé vers le bas de la goutte. */
  glint: U;
}

/**
 * Nœuds de surface : normale perturbée par la hauteur d'eau (pentes réelles en m/m, repère cotangent
 * dérivé des dérivées écran de la position et des UV — pas d'attribut tangent nécessaire), buée, loupe.
 */
export function buildSurfaceNodes(s: GlassSurfaceInputs): SurfaceNodes {
  const p = uv();
  const fogTex = s.fogNode(), hTex = s.heightNode();
  const on = s.enabled.greaterThan(0.5);
  // Tout ce qui sert dans plusieurs expressions est déclaré ici (piège 1, _COMMUN.md).
  const fog = select(on, float(fogTex.sample(p).r), float(0.0)).toVar('surfFog');
  const e = s.texel;
  const h = (o: U): U => float(hTex.sample(p.add(o)).r);
  const hc = h(vec2(0.0, 0.0)).toVar('surfH');   // hauteur d'eau au texel (mm)
  // pentes (mm → m) par différences centrées, sur des mètres d'UV
  const su = h(vec2(e.x, 0.0)).sub(h(vec2(e.x.negate(), 0.0))).div(e.x.mul(2.0).mul(s.metersPerUV.x)).mul(0.001).toVar('surfSu');
  const sv = h(vec2(0.0, e.y)).sub(h(vec2(0.0, e.y.negate()))).div(e.y.mul(2.0).mul(s.metersPerUV.y)).mul(0.001).toVar('surfSv');
  const slope = length(vec2(su, sv)).toVar('surfSlope');
  // bord sombre (C12, D) : au-delà de ~45° la lumière ressort ailleurs, la transmission chute
  const dark = smoothstep(float(0.8), float(1.5), slope).toVar('surfDark');
  const N = normalize(normalViewGeometry).mul(faceDirection).toVar('surfN');
  // incidence rasante (C12, d) : la perturbation de normale s'éteint sur la silhouette (sinon contour dentelé)
  const att = smoothstep(float(0.15), float(0.6), clamp(dot(N, normalize(positionView.negate())), 0.0, 1.0)).toVar('surfAtt');
  const dp1 = dFdx(positionView), dp2 = dFdy(positionView);
  const duv1 = dFdx(p), duv2 = dFdy(p);
  const dp2perp = cross(dp2, N), dp1perp = cross(N, dp1);
  const Tn = normalize(dp2perp.mul(duv1.x).add(dp1perp.mul(duv2.x)));
  const Bn = normalize(dp2perp.mul(duv1.y).add(dp1perp.mul(duv2.y)));
  const nP = normalize(N.sub(Tn.mul(su.mul(att))).sub(Bn.mul(sv.mul(att)))).toVar('surfNP');
  const normalViewNode = select(on, nP, N).toVar('surfNormal');
  // loupe (C12, D) : décalage proportionnel à l'épaisseur locale d'eau (hauteur en m / 3 mm, borné à 2) et à la pente
  const thick = clamp(hc.mul(0.001).div(0.003), 0.0, 2.0).toVar('surfThick');
  const dView = normalViewNode.sub(N);
  const lens = vec4(dView, 0.0).mul(cameraViewMatrix).xyz.mul(s.lensDepth.negate()).mul(thick).mul(att).toVar('surfLens');
  // reflet (C12, D) : lobe spéculaire de la lumière principale, demi-vecteur décalé vers le bas de la goutte
  const lightW = s.lightDir ?? vec3(0.0, 1.0, 0.0);
  const Lv = normalize(vec4(lightW, 0.0).mul(cameraViewMatrix).xyz).toVar('surfLv');
  const Vv = normalize(positionView.negate());
  const Dn = normalize(vec4(0.0, -1.0, 0.0, 0.0).mul(cameraViewMatrix).xyz);
  const Hh = normalize(Lv.add(Vv).add(Dn.mul(0.45))).toVar('surfHalf');
  const lobe = pow(max(dot(nP, Hh), 0.0), float(160.0));
  const mask = smoothstep(float(0.05), float(0.5), hc).mul(select(on, float(1.0), float(0.0)));
  const glintK = s.glint ? float(s.glint) : float(0.0);
  const glint = vec3(lobe.mul(mask).mul(glintK)).toVar('surfGlint');
  void Fn; void max;
  return { fog, normalView: normalViewNode, lens, dark, glint };
}
