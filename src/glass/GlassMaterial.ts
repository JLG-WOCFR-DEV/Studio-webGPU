import {
  MeshPhysicalNodeMaterial, DataTexture, RGBAFormat, FrontSide, Vector2, Vector3, Color,
  type Node, type TextureNode, type MeshPhysicalNodeMaterialParameters, type Side, type Texture, type ColorRepresentation,
} from 'three/webgpu';
import {
  texture, uniform, mrt, vec4, vec3, float, length, positionView, max, mix, select, clamp, positionWorld, materialRoughness, materialColor,
  materialMetalness, normalWorldGeometry,
} from 'three/tsl';
import {
  buildDecalNodes, buildLayerNodes, type DecalFinishKinds, type DecalLayout, type DecalNodes, type GlassSurfaceInputs, type SurfaceNodes,
} from './surface.js';
import { GlassLightingModel, type FoilDirect } from './GlassLightingModel.js';
import { liquidCoordinate } from './liquidSurface.js';
import { buildGlassBackdrop, type BackdropInputs } from './transmissionNodes.js';
import { octEncode } from './glassOptics.js';
import { createGlassUniforms, GLASS_DEFAULTS, type GlassMedium, type GlassParams, type GlassUniforms } from './uniforms.js';

export const GLASS_SAMPLE_VARIANTS = [1, 4, 8, 16] as const;
export type GlassSamples = (typeof GLASS_SAMPLE_VARIANTS)[number];

export interface GlassMaterialOptions {
  physical?: MeshPhysicalNodeMaterialParameters;
  glass?: Partial<GlassParams>;
  samples?: GlassSamples;
  /** Interne : uniforms partagés (matériau de faces arrière créé par le manager). */
  shared?: GlassUniforms;
  /** Interne : épaisseur effective (backsideThickness pour la passe arrière). */
  thicknessNode?: Node<'float'>;
  /** A liquid with objects inside samples its clean capture at their submerged surface. */
  stopAtInterior?: boolean;
  interior?: BackdropInputs['interior'];
  side?: Side;
  /**
   * Interne : 'back' = matériau de la passe arrière. Il écrit la distance caméra → face arrière dans la
   * sortie MRT `glassDepth` et ne lit jamais d'épaisseur mesurée. Défaut 'front'.
   */
  role?: 'front' | 'back';
}

/** Nom de la 2e sortie MRT de la passe arrière (= nom de `backsideTarget.textures[1]`). */
export const GLASS_DEPTH_OUTPUT = 'glassDepth';

type ColorNode = NonNullable<MeshPhysicalNodeMaterial['colorNode']>;

/** Sortie de test (T53) : la transmission de la couche, en gris. */
function debugTransmissionOutput(t: Node): Node<'vec4'> {
  return vec4(vec3(t as Node<'float'>), 1.0);
}

/**
 * Options du décalque (C13) : `setDecal(texture, opts)`. `layout` : rectangle en UV et taille réelle
 * (src/studio/label.ts). `enabled` : bascule sans recompilation (graphe présent, rendu identique au décalque absent
 * au bit près : T52).
 */
export interface GlassDecalOptions {
  layout: DecalLayout;
  inkColor?: ColorRepresentation;
  /** Relief de l'encre (mm). Défaut 0,05. */
  relief?: number;
  enabled?: boolean;
  /**
   * Texture de finitions (src/glass/surface.ts, DecalNodeInputs.finishTex) : rugosité, métal, irisation et émission
   * de l'encre. Absente : encre mate (graphe d'avant les finitions).
   */
  finish?: Texture | null;
  finishCenters?: Texture | null;
  /** 'layer-style' stocke ID × 16, angle et échelle. Les textures historiques restent lisibles. */
  finishEncoding?: 'legacy' | 'layer-style';
  /** Finitions présentes dans la texture de finitions ; changer cet ensemble recompile (une fois par combinaison). */
  finishKinds?: DecalFinishKinds;
}

let placeholder: DataTexture | null = null;
let placeholderDepth: DataTexture | null = null;
function placeholderTexture(depth = false): DataTexture {
  if (depth) { placeholderDepth ??= placeholderTexture().clone(); placeholderDepth.needsUpdate = true; return placeholderDepth; }
  if (!placeholder) {
    placeholder = new DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1, RGBAFormat);
    placeholder.needsUpdate = true;
  }
  return placeholder;
}

/** Propriétés physiques recopiées du matériau avant vers le matériau de faces arrière. */
const SYNCED_PROPS = [
  'roughness', 'metalness', 'ior', 'specularIntensity', 'envMapIntensity', 'clearcoat',
  'clearcoatRoughness', 'iridescence', 'iridescenceIOR', 'sheen', 'sheenRoughness',
  'anisotropy', 'anisotropyRotation',
] as const;

function assertFinite(name: string, v: number, min: number, max = Number.POSITIVE_INFINITY): void {
  if (!Number.isFinite(v) || v < min || v > max) {
    throw new RangeError(`GlassMaterial.${name} = ${v} hors domaine [${min}, ${max}]`);
  }
}

/**
 * Matériau verre : MeshPhysicalNodeMaterial dont la transmission native est remplacée par une
 * lecture de cible de capture dédiée (BackdropManager).
 *
 * `transmissionNode` est toujours non nul (= uniform) : useTransmission est toujours vrai, donc
 * setupVariants initialise toujours les propriétés de transmission, le matériau est toujours trié
 * après les opaques, et 0 ↔ positif est un changement d'uniform (pas de recompilation).
 */
export class GlassMaterial extends MeshPhysicalNodeMaterial {
  readonly isGlassMaterial = true;
  readonly glass: GlassUniforms;
  readonly backdropTextureNode: TextureNode;
  readonly backdropSize = uniform(new Vector2(1, 1));
  readonly backdropMipCount = uniform(1);
  readonly backdropRefSize = uniform(new Vector2(1, 1));
  /** Faces avant : distance caméra → face arrière (r > 0 = verre), écrite par la passe arrière. */
  readonly backsideDepthNode: TextureNode;
  readonly backsideDepthSize = uniform(new Vector2(1, 1));
  /** 1 quand la passe arrière du groupe est active (sinon le mode measured retombe sur uniform). */
  readonly backsideDepthEnabled = uniform(0);
  /**
   * Faces avant, sortie exacte du rayon (glassOptics.ts) : distances (g) de la capture du décor sans verre, lues le long du
   * rayon sorti par la face arrière ; la couleur est lue par `backdropTextureNode`, alors branché sur cette capture.
   * Câblées par le BackdropManager (GlassGroup.bindTextures).
   */
  readonly cleanDepthNode: TextureNode;
  readonly cleanSize = uniform(new Vector2(1, 1));
  /** Face arrière la plus lointaine (verre à milieu, sortie exacte) : r = distance, b et a = normale ; farEnabled = 1 si rendue. */
  readonly farDepthNode: TextureNode;
  readonly farSize = uniform(new Vector2(1, 1));
  readonly farEnabled = uniform(0);
  readonly role: 'front' | 'back';
  private readonly thicknessInput: Node<'float'>;
  private readonly stopAtInterior: boolean;
  private readonly interior: BackdropInputs['interior'];
  private _samples: GlassSamples;
  private _mediumGraph = true;
  private _scatterGraph = true;
  private _foamTopGraph = false;
  private _foamDetailGraph = false;
  private surfaceIn: GlassSurfaceInputs | null = null;
  private surfaceNodes: SurfaceNodes | null = null;
  private _decalGraph = true;
  private decalIn: { texture: Texture; opts: GlassDecalOptions } | null = null;
  private decalTex: Texture | null = null;
  private decalFinishTex: Texture | null = null;
  private decalFinishKey = '';
  private decalFinishKinds: DecalFinishKinds | null = null;
  private decalNodes: DecalNodes | null = null;
  private foilDirect: FoilDirect | null = null;
  /** Incrémenté à chaque reconstruction des nœuds du décalque (identité de la texture). */
  private decalKey = 0;
  /** Structure des couches du graphe courant (voir composeLayers). */
  private composedKey = '--';
  /** Teinte du voile de buée sous la ligne de remplissage (setVeilTint) : absente, graphe inchangé. */
  private veilTintOn = false;
  private readonly veilTintU = uniform(new Color('#ffffff'));
  /** Uniforms du décalque (propres au matériau) : changer une valeur ne recompile pas. */
  readonly decalU = {
    u0: uniform(0), v0: uniform(0), du: uniform(0), dv: uniform(0), wm: uniform(1), hm: uniform(1),
    enabled: uniform(0), inkColor: uniform(new Color('#ffffff')), reliefMM: uniform(0.05),
  };
  private _debugTransmission = false;

  constructor(options: GlassMaterialOptions = {}) {
    super(options.physical);
    this.type = 'GlassMaterial';
    this.glass = options.shared ?? createGlassUniforms();
    this.thicknessInput = options.thicknessNode ?? this.glass.thickness;
    this.stopAtInterior = options.stopAtInterior ?? false;
    this.interior = options.interior;
    this.backdropTextureNode = texture(placeholderTexture());
    // Texture de remplacement DISTINCTE de celle du backdrop : deux TextureNode dont les valeurs ont le
    // même uuid fusionnent en un seul uniform à la construction du shader (getUniformHash = uuid), et le
    // backdrop lirait alors la carte de profondeur (sphère orange : ACES de (7, 0, 0)).
    this.backsideDepthNode = texture(placeholderTexture(true));
    // Remplaçants distincts eux aussi (même raison : fusion des uniforms de même uuid).
    this.cleanDepthNode = texture(placeholderTexture().clone());
    this.farDepthNode = texture(placeholderTexture().clone());
    this.role = options.role ?? 'front';
    if (this.role === 'back') {
      // Distance le long du rayon de vue (pas −z) : la différence avec celle du fragment avant, sur le même
      // pixel, est la longueur de la corde traversée. Fusionnée avec le MRT posé par le BackdropManager.
      // g : distance de la surface visible, comme le décor (BackdropManager, BACKSIDE_MRT).
      // b, a : normale de la face arrière (géométrique, vers l'extérieur du verre, non retournée), en octaèdre : la
      // sortie exacte du rayon y réfracte (glassOptics.ts). Le verre n'est pas mélangé (transparent faux), l'alpha
      // de cette attache n'est donc qu'une donnée ; seul r > 0 dit qu'il y a une face arrière.
      const nb = octEncode(normalWorldGeometry);
      this.mrtNode = mrt({ [GLASS_DEPTH_OUTPUT]: vec4(length(positionView), length(positionView), nb.x, nb.y) });
    }
    this._samples = options.samples ?? 8;
    this.transmissionNode = this.glass.transmission;
    this.side = options.side ?? FrontSide;
    // Empêche le double-pass natif (RenderList.needsDoublePass) même si l'utilisateur passe en DoubleSide.
    this.forceSinglePass = true;
    if (!options.shared) this.setGlassParams({ ...GLASS_DEFAULTS, ...options.glass });
  }

  get samples(): GlassSamples { return this._samples; }
  /** Variante de compilation : change le graphe (recompilation, à préchauffer via compileAsync). */
  set samples(n: GlassSamples) {
    if (!(GLASS_SAMPLE_VARIANTS as readonly number[]).includes(n)) throw new RangeError(`samples ∈ {1,4,8,16}, reçu ${n}`);
    if (n !== this._samples) { this._samples = n; this.needsUpdate = true; }
  }

  get mediumGraph(): boolean { return this._mediumGraph; }
  /**
   * Variante de compilation (tests) : false = aucun nœud du milieu composite dans le graphe (recompilation).
   * Le milieu coupé par uniform (`setMedium({ enabled: false })`) doit rendre au bit près comme cette variante.
   */
  set mediumGraph(on: boolean) {
    if (on !== this._mediumGraph) { this._mediumGraph = on; this.needsUpdate = true; }
  }

  get scatterGraph(): boolean { return this._scatterGraph; }
  /**
   * Variante de compilation (tests, C17) : false = aucun nœud de diffusion dans le graphe (recompilation). σs = 0
   * doit rendre au bit près comme cette variante (T60).
   */
  set scatterGraph(on: boolean) {
    if (on !== this._scatterGraph) { this._scatterGraph = on; this.needsUpdate = true; }
  }

  get foamTopGraph(): boolean { return this._foamTopGraph; }
  /**
   * Variante de compilation (C20, page Studio) : true = terme de mousse vue de dessus dans le graphe (recompilation).
   * Défaut false : graphe de v2.6 / C17 inchangé. Avec `foamTopAmount` = 0, le graphe rend au bit près comme sans ce
   * terme (T79).
   */
  set foamTopGraph(on: boolean) {
    if (on !== this._foamTopGraph) { this._foamTopGraph = on; this.needsUpdate = true; }
  }

  get foamDetailGraph(): boolean { return this._foamDetailGraph; }
  /**
   * Mousse détaillée (C25) dans le graphe : alvéoles, lumière principale, bas ondulé (`foamDetail`, `foamCellSize`,
   * `setFoamLight`). Défaut false : graphe inchangé. Recompile.
   */
  set foamDetailGraph(on: boolean) {
    if (on !== this._foamDetailGraph) { this._foamDetailGraph = on; this.needsUpdate = true; }
  }

  /**
   * Lumière ambiante de la scène (1 : réglage d'origine, 0 : aucune). La mousse diffuse la lumière venue de partout
   * (`foamAmbient`, et l'ambiant de la mousse détaillée) en proportion : sans lumière, elle ne brille plus d'elle-même.
   */
  setAmbientLight(v: number): void {
    assertFinite('ambientLight', v, 0);
    this.glass.medium.ambientLight.value = v;
  }

  /** Lumière vue par la mousse détaillée : direction vers la lumière (monde) et couleur × intensité relative. */
  setFoamLight(dir: { x: number; y: number; z: number }, color: { r: number; g: number; b: number }): void {
    const len = Math.hypot(dir.x, dir.y, dir.z) || 1;
    (this.glass.medium.foamLightDir.value as Vector3).set(dir.x / len, dir.y / len, dir.z / len);
    (this.glass.medium.foamLightColor.value as Vector3).set(color.r, color.g, color.b);
  }

  /** Affectation validée des paramètres verre (uniforms — aucune recompilation). */
  setGlassParams(p: Partial<GlassParams>): this {
    const u = this.glass;
    if (p.transmission !== undefined) { assertFinite('transmission', p.transmission, 0, 1); u.transmission.value = p.transmission; }
    if (p.thickness !== undefined) { assertFinite('thickness', p.thickness, 0); u.thickness.value = p.thickness; }
    if (p.thicknessMode !== undefined) {
      if (p.thicknessMode !== 'uniform' && p.thicknessMode !== 'measured') throw new RangeError(`GlassMaterial.thicknessMode = ${String(p.thicknessMode)} ∉ {uniform, measured}`);
      u.thicknessMode.value = p.thicknessMode === 'measured' ? 1 : 0;
    }
    if (p.dispersion !== undefined) { assertFinite('dispersion', p.dispersion, 0); u.dispersion.value = p.dispersion; }
    if (p.internalBlur !== undefined) { assertFinite('internalBlur', p.internalBlur, 0, 1); u.internalBlur.value = p.internalBlur; }
    if (p.attenuationColor !== undefined) {
      const c = p.attenuationColor;
      for (const k of ['r', 'g', 'b'] as const) assertFinite(`attenuationColor.${k}`, c[k], 0, 1);
      (u.attenuationColor.value as Color).copy(c);
    }
    if (p.attenuationDistance !== undefined) {
      const d = p.attenuationDistance;
      if (d === Number.POSITIVE_INFINITY) { u.attenuationEnabled.value = 0; }
      else { assertFinite('attenuationDistance', d, Number.MIN_VALUE); u.attenuationDistance.value = d; u.attenuationEnabled.value = 1; }
    }
    if (p.distortion !== undefined) { assertFinite('distortion', p.distortion, 0); u.distortion.value = p.distortion; }
    if (p.distortionScale !== undefined) { assertFinite('distortionScale', p.distortionScale, 0); u.distortionScale.value = p.distortionScale; }
    if (p.temporalDistortion !== undefined) { assertFinite('temporalDistortion', p.temporalDistortion, 0); u.temporalDistortion.value = p.temporalDistortion; }
    if (p.uvMargin !== undefined) { assertFinite('uvMargin', p.uvMargin, 0, 0.5); u.uvMargin.value = p.uvMargin; }
    if (p.jitterScale !== undefined) { assertFinite('jitterScale', p.jitterScale, 0); u.jitterScale.value = p.jitterScale; }
    if (p.medium !== undefined) this.setMedium(p.medium);
    return this;
  }

  /**
   * Milieu composite (C10) : liquide, mousse, air (voir GlassMedium). Uniforms seulement : aucune recompilation.
   * `enabled: false` (défaut) : le rendu est celui de v2.6 au bit près.
   */
  setMedium(m: Partial<GlassMedium>): this {
    const md = this.glass.medium;
    if (m.enabled !== undefined) md.enabled.value = m.enabled ? 1 : 0;
    if (m.fillHeight !== undefined) { assertFinite('medium.fillHeight', m.fillHeight, Number.NEGATIVE_INFINITY); md.fillHeight.value = m.fillHeight; }
    if (m.liquidBottom !== undefined) { assertFinite('medium.liquidBottom', m.liquidBottom, Number.NEGATIVE_INFINITY); md.liquidBottom.value = m.liquidBottom; }
    if (m.liquidBottomCurve !== undefined) { assertFinite('medium.liquidBottomCurve', m.liquidBottomCurve, 0); md.liquidBottomCurve.value = m.liquidBottomCurve; }
    if (m.foamThickness !== undefined) { assertFinite('medium.foamThickness', m.foamThickness, 0); md.foamThickness.value = m.foamThickness; }
    for (const [key, color] of [['liquidColor', md.liquidColor], ['airColor', md.airColor], ['foamColor', md.foamColor]] as const) {
      const c = m[key];
      if (c === undefined) continue;
      for (const k of ['r', 'g', 'b'] as const) assertFinite(`medium.${key}.${k}`, c[k], 0, 1);
      (color.value as Color).copy(c);
    }
    if (m.liquidDistance !== undefined) { assertFinite('medium.liquidDistance', m.liquidDistance, Number.MIN_VALUE); md.liquidDistance.value = m.liquidDistance; }
    if (m.airDistance !== undefined) { assertFinite('medium.airDistance', m.airDistance, Number.MIN_VALUE); md.airDistance.value = m.airDistance; }
    if (m.foamDensity !== undefined) { assertFinite('medium.foamDensity', m.foamDensity, 0); md.foamDensity.value = m.foamDensity; }
    if (m.foamAmbient !== undefined) { assertFinite('medium.foamAmbient', m.foamAmbient, 0); md.foamAmbient.value = m.foamAmbient; }
    if (m.foamTopColor !== undefined) {
      for (const k of ['r', 'g', 'b'] as const) assertFinite(`medium.foamTopColor.${k}`, m.foamTopColor[k], 0, 1);
      (md.foamTopColor.value as Color).copy(m.foamTopColor);
    }
    if (m.foamTopGain !== undefined) { assertFinite('medium.foamTopGain', m.foamTopGain, 0); md.foamTopGain.value = m.foamTopGain; }
    if (m.foamTopDensity !== undefined) { assertFinite('medium.foamTopDensity', m.foamTopDensity, 0); md.foamTopDensity.value = m.foamTopDensity; }
    if (m.foamTopScatter !== undefined) { assertFinite('medium.foamTopScatter', m.foamTopScatter, 0); md.foamTopScatter.value = m.foamTopScatter; }
    if (m.foamTopAmount !== undefined) { assertFinite('medium.foamTopAmount', m.foamTopAmount, 0, 1); md.foamTopAmount.value = m.foamTopAmount; }
    if (m.foamDetail !== undefined) { assertFinite('medium.foamDetail', m.foamDetail, 0, 1); md.foamDetail.value = m.foamDetail; }
    if (m.foamCellSize !== undefined) { assertFinite('medium.foamCellSize', m.foamCellSize, Number.MIN_VALUE); md.foamCellSize.value = m.foamCellSize; }
    if (m.iorLiquid !== undefined) { assertFinite('medium.iorLiquid', m.iorLiquid, 1, 2.333); md.iorLiquid.value = m.iorLiquid; }
    if (m.iorAir !== undefined) { assertFinite('medium.iorAir', m.iorAir, 1, 2.333); md.iorAir.value = m.iorAir; }
    return this;
  }

  /**
   * Couche de surface (eau, buée) ou null. Recompile le matériau (à faire hors de la boucle de rendu).
   * La buée réduit la transmission (le reste devient un diffus éclairé : voile blanc), augmente la
   * rugosité des reflets et du fond réfracté ; l'eau perturbe la normale (reflets, Fresnel, réfraction)
   * et ajoute l'effet loupe des gouttes. Sans couche, le graphe est exactement celui de v2.4.
   */
  setSurface(s: GlassSurfaceInputs | null): this {
    if (s === this.surfaceIn) return this;
    this.surfaceIn = s;
    this.composeLayers();
    this.needsUpdate = true;
    return this;
  }

  /**
   * Décalque (C13) : étiquette d'encre opaque, ou null (absente : graphe v2.6 si aucune couche d'eau non plus).
   * Une seule reconstruction des couches (`composeLayers`) ; la recompilation n'a lieu que si la présence du décalque
   * ou sa texture change. Valeurs, couleur, relief et `enabled` sont des uniforms.
   */
  setDecal(texture: Texture | null, opts: GlassDecalOptions | null = null): this {
    this.decalIn = texture && opts ? { texture, opts } : null;
    if (texture && opts) {
      const U = this.decalU, L = opts.layout;
      U.u0.value = L.u0; U.v0.value = L.v0; U.du.value = L.du; U.dv.value = L.dv;
      U.wm.value = L.widthM; U.hm.value = L.heightM;
      U.enabled.value = opts.enabled === false ? 0 : 1;
      (U.inkColor.value as Color).set(opts.inkColor ?? '#ffffff');
      U.reliefMM.value = opts.relief ?? 0.05;
      const finish = opts.finish ?? null;
      const fk = opts.finishKinds;
      const finishKey = finish ? [opts.finishEncoding ?? 'legacy', opts.finishCenters?.uuid ?? '',
        ...[fk?.metal, fk?.fluo, fk?.irid, fk?.holo, fk?.emboss, fk?.nebula, fk?.sparkle, fk?.shatter, fk?.vortex, fk?.volume].map(Number)].join('|') : '';
      if (texture !== this.decalTex || finish !== this.decalFinishTex || finishKey !== this.decalFinishKey) {
        this.decalTex = texture; this.decalFinishTex = finish; this.decalFinishKey = finishKey;
        this.decalFinishKinds = fk ?? null; this.decalNodes = null; this.decalKey++;
      }
    }
    if (this.composeLayers()) this.needsUpdate = true;
    return this;
  }

  /**
   * Teinte du voile de buée devant le liquide, ou null (voile de la couleur du matériau partout). La buée renvoie surtout
   * la lumière qui sort du liquide : sous la ligne de remplissage (milieu composite), le voile prend cette couleur au
   * lieu du blanc du matériau ; au-dessus (air), il garde la couleur du matériau. Transition sur l'épaisseur de mousse.
   * Changer la couleur ne recompile pas ; passer de null à une couleur, si.
   */
  setVeilTint(color: Color | null): this {
    if (color) (this.veilTintU.value as Color).copy(color);
    const on = color !== null;
    if (on !== this.veilTintOn) {
      this.veilTintOn = on;
      if (this.composeLayers()) this.needsUpdate = true;
    }
    return this;
  }

  /** Décalque posé (texture et options), ou null. */
  get decal(): { texture: Texture; opts: GlassDecalOptions } | null { return this.decalIn; }

  /**
   * Variante de compilation (tests) : false = aucun nœud du décalque dans le graphe, quel que soit le décalque posé.
   * Le décalque posé mais désactivé (`enabled: false`) doit rendre au bit près comme cette variante (T52).
   */
  get decalGraph(): boolean { return this._decalGraph; }
  set decalGraph(on: boolean) {
    if (on === this._decalGraph) return;
    this._decalGraph = on;
    if (this.composeLayers()) this.needsUpdate = true;
  }

  /**
   * Test (T53) : sortie = transmission de la couche (1 = verre transparent, 0 = encre opaque). Variante de
   * compilation : sortie remplacée par la transmission, recompilée à chaque bascule.
   */
  get debugTransmission(): boolean { return this._debugTransmission; }
  set debugTransmission(on: boolean) {
    if (on === this._debugTransmission) return;
    this._debugTransmission = on;
    this.outputNode = on ? debugTransmissionOutput(this.transmissionNode ?? this.glass.transmission) : null;
    this.needsUpdate = true;
  }

  /**
   * Compose, en une seule fonction, toutes les couches de la surface : buée, eau, relief et encre du décalque.
   * - transmission = base × (1 − buée × opacité) × (1 − encre) ; rugosité = max(base, buée × r_buée, encre × 0,45) ;
   * - couleur = matériau (bord sombre des gouttes) mélangé vers l'encre (bord sombre appliqué aussi à l'encre) ;
   * - normale = eau + relief d'encre ; reflet des gouttes en émissif (eau seule).
   * La condensation passe au-dessus de l'encre (normale d'eau partout) ; la buée voile l'encre (−15 % à buée 1).
   * Sans décalque ni eau : tous les nœuds reviennent à null (graphe v2.6 au bit près).
   */
  private composeLayers(): boolean {
    const front = this.role === 'front';
    const s = front ? this.surfaceIn : null;
    const wantDecal = front && this._decalGraph && this.decalIn !== null;
    if (wantDecal && !this.decalNodes && this.decalTex) {
      const U = this.decalU;
      this.decalNodes = buildDecalNodes({
        tex: this.decalTex, u0: U.u0, v0: U.v0, du: U.du, dv: U.dv, wm: U.wm, hm: U.hm,
        enabled: U.enabled, inkColor: U.inkColor, reliefMM: U.reliefMM, finishTex: this.decalFinishTex,
        finishKinds: this.decalFinishKinds ?? undefined,
        finishCenters: this.decalIn!.opts.finishCenters, layerStyle: this.decalIn!.opts.finishEncoding === 'layer-style',
      });
    }
    const dec = wantDecal ? this.decalNodes : null;
    // Structure du graphe : présence de l'eau, présence du décalque et identité de sa texture.
    const tint = s !== null && this.veilTintOn;
    const key = `${s ? 'w' : '-'}${dec ? `d${this.decalKey}` : '-'}${tint ? 't' : ''}`;
    const changed = key !== this.composedKey;
    this.composedKey = key;
    if (!s && !dec) {
      this.foilDirect = null;
      this.surfaceNodes = null;
      this.normalNode = null;
      this.roughnessNode = null;
      this.transmissionNode = this.glass.transmission;
      this.colorNode = null;
      this.emissiveNode = null;
      this.metalnessNode = null;
      this.iridescenceNode = null;
      this.iridescenceThicknessNode = null;
      this.outputNode = this._debugTransmission ? debugTransmissionOutput(this.glass.transmission) : null;
      return changed;
    }
    const ln = buildLayerNodes(s, dec);
    // Encre : couverture × (1 − 0,15 × buée) ; sans décalque, nœud absent (0).
    const fog = ln.fog;
    const ink = dec ? dec.cover.mul(float(1.0).sub(fog.mul(0.15))) : null;
    // Transmission : buée (surface), puis encre opaque.
    let tr: Node<'float'> = float(this.glass.transmission);
    if (s) {
      const veil: Node<'float'> = float(fog.mul(s.fogOpacity).oneMinus());
      tr = float(this.glass.transmission).mul(veil);
    }
    if (ink) tr = tr.mul(float(ink.oneMinus()));
    // Rugosité des reflets : buée (fogSheen si positif, sinon fogRoughness), puis encre.
    let rough: Node<'float'> | null = null;
    if (s) {
      const sheen = s.fogSheen ? select(float(s.fogSheen).lessThan(0), s.fogRoughness, s.fogSheen) : s.fogRoughness;
      rough = max(materialRoughness, fog.mul(sheen));
    }
    const F = dec?.finish ?? null;
    if (ink) rough = max(rough ?? materialRoughness, ink.mul(F ? F.rough : 0.45));
    // Couleur : bord sombre des gouttes (pente > ~45°), puis mélange vers l'encre (teinte d'encre assombrie aussi).
    let col: ColorNode | null = null;
    if (s) {
      let veilCol: ColorNode = materialColor;
      if (tint) {
        // Liquide sous fillHeight − mousse, air au-dessus de fillHeight (positions monde, comme le milieu composite).
        const md = this.glass.medium;
        const mediumY = select(md.motion.greaterThan(0.5), liquidCoordinate(md, md.inverseMotion.mul(vec4(positionWorld, 1)).xyz), positionWorld.y);
        const wLiq = clamp(md.fillHeight.sub(mediumY).div(max(md.foamThickness, 1e-4)), 0.0, 1.0);
        veilCol = mix(materialColor, vec3(this.veilTintU as unknown as Node<'vec3'>), wLiq);
      }
      col = veilCol.mul(ln.dark.mul(0.75).oneMinus());
    }
    if (dec && ink) {
      const base: ColorNode = col ?? materialColor;
      // Holographique : la teinte de diffraction remplace celle de l'encre (feuille métallique arc-en-ciel).
      const inkBase = F?.foil ? mix(vec3(dec.color), F.foil.base, F.foil.weight) : vec3(dec.color);
      const inkCol = inkBase.mul(ln.dark.mul(0.75).oneMinus());
      col = mix(base, inkCol, ink);
    }
    this.surfaceNodes = s ? ln : null;
    this.normalNode = ln.normalView;
    this.roughnessNode = rough;
    this.transmissionNode = tr;
    this.colorNode = col;
    // Finitions : métal (métal et holographique), couche irisée, lueur du fluo et reflets de diffraction.
    let emissive = s ? ln.glint : null;
    if (F?.fluo && ink) {
      const glow = vec3(dec!.color).mul(F.fluo.mul(0.8)).mul(ink);
      emissive = emissive ? emissive.add(glow) : glow;
    }
    this.emissiveNode = emissive;
    this.foilDirect = F?.foil && ink ? F.foil.lighting(ln.normalView, ln.tangent, ln.bitangent, ink) : null;
    const metal = F?.metal && F.foil ? F.metal.add(F.foil.weight) : F?.metal ?? F?.foil?.weight ?? null;
    this.metalnessNode = metal && ink ? mix(materialMetalness, float(1.0), ink.mul(metal)) : null;
    this.iridescenceNode = F?.irid && ink ? ink.mul(F.irid) : null;
    this.iridescenceThicknessNode = F?.irid && ink ? F.iridThickness : null;
    this.outputNode = this._debugTransmission ? debugTransmissionOutput(tr) : null;
    return changed;
  }

  get surface(): GlassSurfaceInputs | null { return this.surfaceIn; }

  /** IOR validé (propriété physique : sert au F0 ET à la réfraction). */
  setIOR(value: number): this { assertFinite('ior', value, 1, 2.333); this.ior = value; return this; }

  /** Recopie les propriétés de surface vers un autre GlassMaterial (faces arrière). */
  copySurfaceTo(target: GlassMaterial): void {
    for (const k of SYNCED_PROPS) (target as unknown as Record<string, number>)[k] = this[k];
    target.color.copy(this.color);
    target.specularColor.copy(this.specularColor);
    target.sheenColor.copy(this.sheenColor);
    target.iridescenceThicknessMinimum = this.iridescenceThicknessMinimum;
    target.iridescenceThicknessMaximum = this.iridescenceThicknessMaximum;
    target.envMap = this.envMap;
    // Volontairement PAS de recopie de `samples` : la passe arrière reste à 1 échantillon, sans jitter,
    // sinon internalBlur serait appliqué deux fois (passe arrière + faces avant).
  }

  override setupLightingModel(): GlassLightingModel {
    const samples = this._samples;
    return new GlassLightingModel(
      this.useClearcoat, this.useSheen, this.useIridescence, this.useAnisotropy,
      () => buildGlassBackdrop({
        u: this.glass,
        thicknessNode: this.thicknessInput,
        stopAtInterior: this.stopAtInterior,
        interior: this.interior,
        backdrop: this.backdropTextureNode,
        // Compensation TRAA : faces avant seulement (la passe arrière et la capture sont non décalées).
        jitterUV: this.role === 'front' ? this.glass.jitterUV : null,
        texSize: this.backdropSize,
        mipCount: this.backdropMipCount,
        refSize: this.backdropRefSize,
        // Faces avant : profondeur de la passe arrière (épaisseur mesurée, occultation). Faces arrière : distances de la
        // capture du décor (r = 0 partout : l'épaisseur reste uniforme ; g sert à l'occultation).
        backDepth: { texture: this.backsideDepthNode, size: this.backsideDepthSize, enabled: this.backsideDepthEnabled },
        clean: this.role === 'front'
          ? {
            depth: this.cleanDepthNode, size: this.cleanSize,
            far: { texture: this.farDepthNode, size: this.farSize, enabled: this.farEnabled },
          }
          : null,
        surface: this.surfaceNodes && this.surfaceIn
          ? { fog: this.surfaceNodes.fog, lens: this.surfaceNodes.lens, fogRoughness: this.surfaceIn.fogRoughness }
          : null,
        samples,
        medium: this.role === 'front' && this._mediumGraph,
        scatter: this.role === 'front' && this._scatterGraph,
        foamTop: this.role === 'front' && this._foamTopGraph,
        foamDetail: this.role === 'front' && this._foamDetailGraph,
      }),
      this.foilDirect,
    );
  }
}
