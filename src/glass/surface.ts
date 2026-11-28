// Couche de surface optionnelle du verre (eau, buée…) : contrat entre GlassMaterial et un fournisseur
// (src/surface/WetGlass.ts). Tout est en espace UV du mesh.
//
// Décalque (C13) : une étiquette imprimée (encre opaque) sur la surface extérieure. Même repère UV, même repère
// cotangent que l'eau : la relief de l'encre s'ajoute à la hauteur d'eau pour la normale (buildLayerNodes).
import type { Texture, TextureNode } from 'three/webgpu';
import { buildFoilOptics, type FoilStyle } from './foilOptics.js';
import { buildFoilEmbossRelief, traceImportedHologram, traceVolumeHologram, shadeVolumeHologram } from './foilReliefVolume.js';
import type { FoilDirect } from './GlassLightingModel.js';
import { FINISH_ROUGHNESS } from './printFinish.js';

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
  /** Rugosité des reflets de la buée dense (négatif : `fogRoughness`). Absent : `fogRoughness`. */
  fogSheen?: U;
  /** 0/1 : couche active. */
  enabled: U;
  /** Direction de la lumière principale (monde, unitaire, vers la lumière) : reflet décalé des gouttes (C12). */
  lightDir?: U;
  /** Intensité du reflet des gouttes (uniform ; 0 = aucun reflet). */
  glint?: U;
  /**
   * Givre fin (vec2 uniform) : taille de cellule (m) et intensité [0, 1] d'un semis procédural de microgouttelettes,
   * plus fin que la carte de hauteur (calculé au fragment). Absent : pas de grain, graphe inchangé.
   */
  grain?: U;
  /** Affichage (vec2 uniform) : x = buée et givre, y = gouttes, de 0 (masqués) à 1. Absent : graphe inchangé. */
  show?: U;
}

/** Rectangle d'un décalque en UV : origine (u0, v0), taille (du, dv) ; largeur et hauteur réelles en mètres. */
export interface DecalLayout {
  u0: number;
  v0: number;
  du: number;
  dv: number;
  widthM: number;
  heightM: number;
}

/** Uniforms du décalque (propriété du matériau) et texture d'encre (alpha = couverture, RGB = couleur × inkColor). */
export interface DecalNodeInputs {
  tex: Texture;
  /** Rectangle en UV (float uniforms) et sa taille en mètres. */
  u0: U; v0: U; du: U; dv: U; wm: U; hm: U;
  /** 0/1 : décalque actif (lu à chaque frame : bascule sans recompilation). */
  enabled: U;
  /** Couleur de l'encre (vec3 uniform, linéaire). */
  inkColor: U;
  /** Relief de l'encre (float uniform, mm) ; le relief est la couverture floutée × ce nombre. */
  reliefMM: U;
  /**
   * Atlas au plus proche. Ancien format : rouge = ID × 40. Format calques : rouge = ID × 16 + variante,
   * vert = angle du motif, bleu = échelle logarithmique. L'encre conserve sa couverture dans sa propre texture.
   */
  finishTex?: Texture | null;
  finishCenters?: Texture | null;
  volumeAtlas?: Texture;
  layerStyle?: boolean;
  /** Finitions présentes dans la texture : seules celles-ci entrent dans le graphe (l'irisation coûte à chaque fragment). */
  finishKinds?: DecalFinishKinds;
}

/** Finitions à compiler, en plus de la rugosité par finition (mat, brillant). */
export interface DecalFinishKinds {
  metal: boolean;
  fluo: boolean;
  irid: boolean;
  holo: boolean;
  emboss?: boolean; nebula?: boolean; sparkle?: boolean; shatter?: boolean; vortex?: boolean; volume?: boolean;
}

/** Finitions de l'encre au fragment (poids 0/1 par finition, déduits de la texture de finitions). */
export interface DecalFinish {
  /** Rugosité de l'encre. */
  rough: U;
  /** Poids des finitions métal, fluo et irisé (null : finition absente du graphe). */
  metal: U | null; fluo: U | null; irid: U | null;
  /** Épaisseur de la couche irisée (nm), en bandes. */
  iridThickness: U | null;
  foil: { weight: U; base: U; lighting: (normal: U, tangent: U, bitangent: U, cover: U) => FoilDirect | null } | null;
  embossSlope?: U;
}

/** Nœuds du décalque : couverture (0 hors étiquette ou désactivée), couleur, pentes du relief (m/m). */
export interface DecalNodes {
  enabled: U;
  /** Couverture de l'encre [0, 1] au fragment. */
  cover: U;
  /** Couleur de l'encre (vec3). */
  color: U;
  /** Pentes du relief d'encre (m/m) dans les directions u et v. */
  slopeU: U;
  slopeV: U;
  /** Finitions (null sans texture de finitions). */
  finish: DecalFinish | null;
}

import * as TSLm from 'three/tsl';
const {
  Fn, If, uv, vec2, vec3, vec4, float, normalize, cross, dFdx, dFdy, positionView, normalViewGeometry, negateOnBackSide,
  cameraViewMatrix, select, max, length, dot, pow, clamp, smoothstep, fract, texture, floor, sin, sqrt, step, cos, mix,
} = TSLm as U;

/** Givre fin : part des cellules occupées, aspect des microgouttelettes (hauteur / rayon), amincissement du voile. */
const GRAIN_DENSITY = 0.85;
const GRAIN_ASPECT = 0.4;
const GRAIN_CLEAR = 0.2;

/**
 * Givre fin : microgouttelette la plus haute au fragment (Voronoï sur une grille en mètres, nombre entier de cellules
 * sur la circonférence pour la couture). Rend les pentes (m/m) et le cœur [0, 1] de la gouttelette, éteints quand une
 * cellule couvre moins de ~2 px (le voile de la buée en tient lieu).
 */
function grainNodes(p: U, metersPerUV: U, grain: U, mask: U): { su: U; sv: U; core: U } {
  const cell = grain.x;
  const hash = (c: U, k: number): U => fract(sin(dot(c, vec2(127.1 + k, 311.7 - k))).mul(43758.5453));
  const Nx = max(floor(metersPerUV.x.div(cell).add(0.5)), 4.0).toVar('grainNx');
  const sx = metersPerUV.x.div(Nx).toVar('grainSx');
  const g = vec2(p.x.mul(Nx), p.y.mul(metersPerUV.y).div(cell)).toVar('grainG');
  // empreinte : cellules par pixel ; grain plein au-delà de 4 px par cellule, nul en dessous de 2 px
  const fw = max(length(dFdx(g)), length(dFdy(g)));
  const lod = smoothstep(float(0.25), float(0.5), fw).oneMinus().mul(grain.y).toVar('grainLod');
  // Derivatives stay outside divergent control flow. Skip only an exactly zero
  // contribution; consider the same nine neighbors with conservative bounds.
  const packed = Fn(() => {
    const result = vec3(0).toVar();
    If(lod.greaterThan(0).and(mask.greaterThan(0)), () => {
      const gi = floor(g).toVar('grainGi');
      const best = float(0).toVar(), gsu = float(0).toVar(), gsv = float(0).toVar(), core = float(0).toVar();
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const c = gi.add(vec2(dx, dy));
        // Centers stay inside their cell; radius <= 0.42 * cell. This larger
        // rectangle (half a cell of padding) cannot exclude a contributing cap.
        // Nx >= 4 also keeps these immediate neighbors inside the seam's half period.
        const distance = g.sub(c.add(0.5)).abs();
        const near = distance.x.lessThanEqual(float(0.5).add(cell.mul(0.5).div(sx)))
          .and(distance.y.lessThanEqual(1.0));
        If(near, () => {
          const cw0 = vec2(c.x.sub(Nx.mul(floor(c.x.div(Nx)))), c.y);
          const cw = cw0.sub(floor(cw0.div(289.0)).mul(289.0));
          const center = c.add(vec2(hash(cw, 0), hash(cw, 7)).mul(0.7).add(0.15));
          const dgx = g.x.sub(center.x);
          const rel = vec2(dgx.sub(Nx.mul(floor(dgx.div(Nx).add(0.5)))).mul(sx), g.y.sub(center.y).mul(cell));
          const r = cell.mul(float(0.1).add(hash(cw, 13).mul(0.32)));
          const q = float(1.0).sub(dot(rel, rel).div(r.mul(r)));
          const present = step(hash(cw, 29), float(GRAIN_DENSITY)).mul(step(0.0, q));
          const sq = sqrt(max(q, 0.04));
          const h = r.mul(sqrt(max(q, 0.0))).mul(present);
          If(h.greaterThan(best), () => {
            gsu.assign(rel.x.div(r.mul(sq)).mul(-GRAIN_ASPECT));
            gsv.assign(rel.y.div(r.mul(sq)).mul(-GRAIN_ASPECT));
            core.assign(smoothstep(float(0.0), float(0.5), q));
            best.assign(h);
          });
        });
      }
      result.assign(vec3(gsu.mul(lod), gsv.mul(lod), core.mul(lod)));
    });
    return result;
  })().toVar('surfaceGrain');
  return { su: packed.x, sv: packed.y, core: packed.z };
}

/** Niveau de mip du relief : flou d'environ 8 texels (≈ 1,2 mm sur une étiquette de 30 cm, texture 2048 px). */
const RELIEF_BLUR_LEVEL = 3;
/** Demi-distance de la différence centrée du relief : 1,5 mm (en mètres). */
const RELIEF_HALF_M = 0.0015;

export interface SurfaceNodes {
  tangent: U;
  bitangent: U;
  /** Buée f ∈ [0, 1] au fragment (0 si la couche est inactive ou absente). */
  fog: U;
  /** Normale perturbée par l'eau et le relief d'encre, espace vue (normalNode du matériau). */
  normalView: U;
  /** Décalage monde du point de sortie dû à l'effet loupe des gouttes. */
  lens: U;
  /** Bord sombre [0, 1] : 0 à pente faible, 1 au-delà de ~56° (la lumière ressort ailleurs). */
  dark: U;
  /** Reflet des gouttes (vec3, émissif) : lobe spéculaire décalé vers le bas de la goutte. */
  glint: U;
}

/**
 * Nœuds du décalque (C13) : couverture de l'encre, couleur (texture × inkColor), pentes du relief. Le relief est la couverture floutée
 * (mip RELIEF_BLUR_LEVEL) × reliefMM, dérivée par différence centrée de ±1,5 mm.
 * Le rectangle est replié modulo 1 en u (fract) : une étiquette à cheval sur la couture n'est dessinée qu'une fois.
 */
export function buildDecalNodes(d: DecalNodeInputs): DecalNodes {
  const p = uv();
  const T = texture(d.tex);
  // Coordonnées locales de l'étiquette (lu : fraction de la largeur, lv : fraction de la hauteur, v vers le haut).
  const lu = fract(p.x.sub(d.u0)).toVar('decLu');
  const lv = p.y.sub(d.v0).div(d.dv).toVar('decLv');
  const inside = float(lu.lessThan(d.du)).mul(float(lv.greaterThanEqual(0.0))).mul(float(lv.lessThan(1.0))).toVar('decInside');
  const gate = inside.mul(d.enabled).toVar('decGate');
  // Canvas : y = 0 en haut, flipY : t = 1 en haut de l'étiquette.
  const tc = vec2(lu.div(max(d.du, 1e-8)), lv).toVar('decTc');
  const ink = T.sample(tc).toVar('decInk');
  const cover = ink.a.mul(gate).toVar('decCover');
  // Relief : couverture floutée, différence centrée sur ±1,5 mm (en fraction de l'étiquette : 1,5 mm / taille).
  const sx = float(RELIEF_HALF_M).div(d.wm).toVar('decSx');
  const sy = float(RELIEF_HALF_M).div(d.hm).toVar('decSy');
  const blur = (o: U): U => T.sample(tc.add(o)).level(float(RELIEF_BLUR_LEVEL)).a;
  // mm → m (×0,001) et 1 / (2 × 1,5 mm) : facteur relief / 3.
  const k = d.reliefMM.div(3.0).toVar('decK');
  const slopeU = blur(vec2(sx, 0.0)).sub(blur(vec2(sx.negate(), 0.0))).mul(k).mul(gate).toVar('decSlopeU');
  const slopeV = blur(vec2(0.0, sy)).sub(blur(vec2(0.0, sy.negate()))).mul(k).mul(gate).toVar('decSlopeV');
  const color = vec3(d.inkColor).mul(ink.rgb);
  const finish = d.finishTex ? buildFinish(d, tc, p, color) : null;
  const bevel = finish?.embossSlope?.mul(gate);
  return { enabled: d.enabled, cover, color, slopeU: bevel ? slopeU.add(bevel.x) : slopeU,
    slopeV: bevel ? slopeV.add(bevel.y) : slopeV, finish };
}

const NO_FINISH_KINDS: DecalFinishKinds = { metal: false, fluo: false, irid: false, holo: false };

/**
 * Finitions au fragment : identifiant lu au plus proche (pas de mélange entre deux codes), poids 0/1 par finition.
 * Le miroir, le relief et le film mince font partie du matériau PBR. La diffraction est évaluée par source.
 */
function buildFinish(d: DecalNodeInputs, tc: U, p: U, color: U): DecalFinish {
  const kinds = d.finishKinds ?? NO_FINISH_KINDS;
  const map = texture(d.finishTex);
  const pixel = map.sample(tc).toVar('decStyle');
  const decode = (r: U) => d.layerStyle ? floor(floor(r.mul(255).add(0.5)).div(16)) : floor(r.mul(255 / 40).add(0.5));
  const id = decode(pixel.r).toVar('decFinish');
  const variant = d.layerStyle ? floor(pixel.r.mul(255).add(0.5)).mod(16) : float(0);
  const is = (k: number): U => step(float(k - 0.5), id).mul(step(id, float(k + 0.5)));
  let rough: U = float(0.0);
  FINISH_ROUGHNESS.forEach((r, k) => { if (k < 6 || d.layerStyle) rough = rough.add(is(k).mul(r)); });
  const styles: FoilStyle[] = [];
  if (kinds.holo) styles.push('prism');
  if (kinds.shatter) styles.push('shatter');
  if (kinds.nebula) styles.push('nebula');
  if (kinds.sparkle) styles.push('sparkle');
  if (kinds.vortex) styles.push('vortex');
  let foil: DecalFinish['foil'] = null, embossSlope: U;
  if (styles.length || kinds.volume || kinds.emboss) {
    const sceneSize = vec2(d.wm, d.hm);
    // Le Studio agrandit une bouteille de 25 cm à une unité de hauteur.
    const sizeM = d.layerStyle ? sceneSize.mul(0.25) : sceneSize;
    const angle = d.layerStyle ? pixel.g.mul(255 * 2 * Math.PI / 256) : float(0);
    const scale = d.layerStyle ? TSLm.exp2(pixel.b.mul(255).sub(128).div(63)) : float(1);
    const emboss = kinds.emboss ? is(6) : float(0), volume = kinds.volume ? is(11) : float(0);
    const weight = step(4.5, id).toVar();
    const opticalWeight = weight.sub(emboss).sub(volume);
    const style = is(9).add(is(7).mul(2)).add(is(8).mul(3)).add(is(10).mul(4));
    const gold = is(9).add(is(10));
    let base = mix(vec3(0.46, 0.47, 0.48), vec3(0.58, 0.34, 0.09), gold);
    if (kinds.emboss) {
      base = mix(base, color, emboss);
      const ink = texture(d.tex);
      const maskAt = (at: U) => ink.sample(at).level(2).a.mul(decode(map.sample(at).level(0).r).equal(6));
      const height = select(variant.equal(1), float(-0.24), float(0.24));
      const bevel = buildFoilEmbossRelief(tc, maskAt, vec2(0.00032).div(sizeM), sizeM, height);
      embossSlope = vec2(bevel.slopeU, bevel.slopeV).mul(emboss);
    }
    if (kinds.volume) base = mix(base, vec3(0.018, 0.042, 0.054), volume);
    let patternUV = tc, windowUV = tc;
    if (d.volumeAtlas) {
      windowUV = tc.sub(.5).mul(sizeM).div(TSLm.min(sizeM.x, sizeM.y)).add(.5);
    } else if (d.finishCenters) {
      const packed = floor(texture(d.finishCenters).sample(tc).rgb.mul(255).add(0.5));
      const center = vec2(packed.r.mul(4).add(floor(packed.b.div(64))),
        packed.g.mul(4).add(floor(packed.b.div(16)).mod(4))).div(1023);
      const span = TSLm.exp2(packed.b.mod(16).mul(0.5)).mul(0.001);
      patternUV = tc.sub(center).add(0.5);
      windowUV = tc.sub(center).mul(sceneSize).div(span).add(0.5);
    }
    foil = { weight, base, lighting(normal, tangent, bitangent, cover) {
      if (!styles.length && !kinds.volume) return null; // La dorure gaufrée utilise le spéculaire PBR sur son relief.
      const c = cos(angle), s = sin(angle);
      const rotate = (v: U) => vec2(dot(v, vec2(c, s)), dot(v, vec2(s.negate(), c)));
      const toTS = (v: U) => normalize(vec3(rotate(vec2(dot(v, tangent), dot(v, bitangent))), dot(v, normal)));
      const viewTS = toTS(normalize(positionView.negate()));
      const subjectUV = rotate(windowUV.sub(.5)).div(scale).add(.5);
      const trace = d.volumeAtlas ? traceImportedHologram(subjectUV, viewTS, volume.mul(cover), variant, d.volumeAtlas)
        : kinds.volume ? traceVolumeHologram(subjectUV, viewTS, volume.mul(cover), float(1), variant) : null;
      const pitch = float(1000).add(is(9).mul(50)).sub(is(7).mul(298)).add(is(10).mul(250)).mul(scale);
      const feature = float(1).add(is(9).mul(1.5)).sub(is(7).mul(0.5)).sub(is(8).mul(0.18)).add(is(10).mul(11)).mul(scale);
      return (direction, radiance, radius) => {
        let reflected = styles.length ? buildFoilOptics({
          uv: tc, sizeM, normalView: normal, style, pitchNm: pitch, orientationRad: angle,
          featureSizeMM: feature, strength: float(1), patternUV, styles, prismPattern: variant,
        }, direction, radiance, radius).mul(opticalWeight) : vec3(0);
        if (trace) {
          const replay = shadeVolumeHologram(trace, viewTS, toTS(direction));
          reflected = reflected.add(replay.color.add(replay.sparkle).mul(radiance).mul(volume));
        }
        return reflected.mul(cover);
      };
    } };
  }
  return {
    rough: rough.toVar('decRough'), metal: kinds.metal ? is(3) : null, fluo: kinds.fluo ? is(2) : null,
    irid: kinds.irid ? is(4) : null, iridThickness: kinds.irid ? float(500.0).add(sin(p.x.mul(40.0).add(p.y.mul(90.0))).mul(200.0)) : null,
    foil, embossSlope,
  };
}

/**
 * Nœuds de la couche de surface : buée, normale (eau + relief d'encre), loupe, bord sombre, reflet.
 * `s` nul (décalque seul) : pas de buée, pas de loupe, pas de reflet ; la normale ne reçoit que le relief.
 * `dec` nul : graphe de la couche d'eau seule, opérations inchangées (T38).
 */
export function buildLayerNodes(s: GlassSurfaceInputs | null, dec: DecalNodes | null): SurfaceNodes {
  const p = uv();
  let fog: U = float(0.0), hc: U = float(0.0), su: U = float(0.0), sv: U = float(0.0), dark: U = float(0.0);
  let grainCore: U = null;
  const on = s ? s.enabled.greaterThan(0.5) : null;
  // Tout ce qui sert dans plusieurs expressions est déclaré ici (piège 1, _COMMUN.md).
  if (s) {
    const fogTex = s.fogNode(), hTex = s.heightNode();
    fog = select(on, float(fogTex.sample(p).r), float(0.0)).toVar('surfFog');
    const e = s.texel;
    const h = (o: U): U => float(hTex.sample(p.add(o)).r);
    hc = h(vec2(0.0, 0.0)).toVar('surfH');   // hauteur d'eau au texel (mm)
    // pentes (mm → m) par différences centrées, sur des mètres d'UV
    su = h(vec2(e.x, 0.0)).sub(h(vec2(e.x.negate(), 0.0))).div(e.x.mul(2.0).mul(s.metersPerUV.x)).mul(0.001).toVar('surfSu');
    sv = h(vec2(0.0, e.y)).sub(h(vec2(0.0, e.y.negate()))).div(e.y.mul(2.0).mul(s.metersPerUV.y)).mul(0.001).toVar('surfSv');
    if (s.show) {
      // masques d'affichage (la simulation continue) : buée et givre fin d'un côté, gouttes et traînées de l'autre.
      // Gouttes masquées : la buée montrée est celle que les gouttes n'ont pas essuyée (canal a de l'état), sans quoi
      // leurs traînées restaient creusées dans la buée et le givre.
      const fogDry = select(on, float(fogTex.sample(p).a), float(0.0));
      fog = mix(fogDry, float(fog), s.show.y).mul(s.show.x).toVar('surfFogS');
      hc = float(hc).mul(s.show.y).toVar('surfHS');
      su = float(su).mul(s.show.y).toVar('surfSuS');
      sv = float(sv).mul(s.show.y).toVar('surfSvS');
    }
    if (s.grain) {
      // givre fin : sur la buée dense, hors des gouttes et des traînées ; chaque gouttelette est une fenêtre claire
      // (voile aminci) à bord sombre (pente), qui renvoie la lumière principale (reflet)
      const gm = smoothstep(float(0.05), float(0.3), fog).mul(smoothstep(float(0.02), float(0.2), hc).oneMinus()).toVar('grainMask');
      const gr = grainNodes(p, s.metersPerUV, s.grain, gm);
      grainCore = gr.core.mul(gm).toVar('grainCoreM');
      su = float(su).add(gr.su.mul(gm)).toVar('surfSuG');
      sv = float(sv).add(gr.sv.mul(gm)).toVar('surfSvG');
      fog = float(fog).mul(float(1.0).sub(grainCore.mul(GRAIN_CLEAR))).toVar('surfFogG');
    }
    const slope = length(vec2(su, sv)).toVar('surfSlope');
    // bord sombre (C12, D) : au-delà de ~45° la lumière ressort ailleurs, la transmission chute
    dark = smoothstep(float(0.8), float(1.5), slope).toVar('surfDark');
  }
  // Normale non perturbée : exactement celle de three sans normalNode (MaterialNode NORMAL → normalView →
  // negateOnBackSide(normalViewGeometry), déjà normalisée). Une seconde normalisation change l'arrondi sous DXC
  // (Chrome 155 : 3 texels à 3e-5) et le décalque désactivé ne rendait plus au bit près comme l'absence (T52).
  const N = negateOnBackSide(normalViewGeometry).toVar('surfN');
  // incidence rasante (C12, d) : la perturbation de normale s'éteint sur la silhouette (sinon contour dentelé)
  const att = smoothstep(float(0.15), float(0.6), clamp(dot(N, normalize(positionView.negate())), 0.0, 1.0)).toVar('surfAtt');
  const dp1 = dFdx(positionView), dp2 = dFdy(positionView);
  const duv1 = dFdx(p), duv2 = dFdy(p);
  const dp2perp = cross(dp2, N), dp1perp = cross(N, dp1);
  const Tn = normalize(dp2perp.mul(duv1.x).add(dp1perp.mul(duv2.x)));
  const Bn = normalize(dp2perp.mul(duv1.y).add(dp1perp.mul(duv2.y)));
  // pentes totales : eau + relief d'encre (décalque)
  const suN = dec ? float(su).add(dec.slopeU).toVar('surfSuN') : su;
  const svN = dec ? float(sv).add(dec.slopeV).toVar('surfSvN') : sv;
  const nP = normalize(N.sub(Tn.mul(suN.mul(att))).sub(Bn.mul(svN.mul(att)))).toVar('surfNP');
  const gate = dec ? (s ? max(s.enabled, dec.enabled).greaterThan(0.5) : dec.enabled.greaterThan(0.5)) : on;
  const normalViewNode = select(gate, nP, N).toVar('surfNormal');
  let lens: U = vec3(0.0), glint: U = vec3(0.0);
  if (s) {
    // loupe (C12, D) : décalage proportionnel à l'épaisseur locale d'eau (hauteur en m / 3 mm, borné à 2) et à la pente
    const thick = clamp(hc.mul(0.001).div(0.003), 0.0, 2.0).toVar('surfThick');
    const dView = normalViewNode.sub(N);
    lens = vec4(dView, 0.0).mul(cameraViewMatrix).xyz.mul(s.lensDepth.negate()).mul(thick).mul(att).toVar('surfLens');
    // reflet (C12, D) : lobe spéculaire de la lumière principale, demi-vecteur décalé vers le bas de la goutte
    const lightW = s.lightDir ?? vec3(0.0, 1.0, 0.0);
    const Lv = normalize(vec4(lightW, 0.0).mul(cameraViewMatrix).xyz).toVar('surfLv');
    const Vv = normalize(positionView.negate());
    const Dn = normalize(vec4(0.0, -1.0, 0.0, 0.0).mul(cameraViewMatrix).xyz);
    const Hh = normalize(Lv.add(Vv).add(Dn.mul(0.45))).toVar('surfHalf');
    const lobe = pow(max(dot(nP, Hh), 0.0), float(160.0));
    const wet = smoothstep(float(0.05), float(0.5), hc);
    const mask = (grainCore ? max(wet, grainCore) : wet).mul(select(on, float(1.0), float(0.0)));
    const glintK = s.glint ? float(s.glint) : float(0.0);
    glint = vec3(lobe.mul(mask).mul(glintK)).toVar('surfGlint');
  }
  return { fog, normalView: normalViewNode, tangent: Tn, bitangent: Bn, lens, dark, glint };
}
