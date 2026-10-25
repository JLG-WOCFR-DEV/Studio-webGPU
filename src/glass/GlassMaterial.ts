import {
  MeshPhysicalNodeMaterial, DataTexture, RGBAFormat, FrontSide, Vector2, Color,
  type Node, type TextureNode, type MeshPhysicalNodeMaterialParameters, type Side,
} from 'three/webgpu';
import { texture, uniform, mrt, vec4, length, positionView, max, materialRoughness, materialColor } from 'three/tsl';
import { buildSurfaceNodes, type GlassSurfaceInputs, type SurfaceNodes } from './surface.js';
import { GlassLightingModel } from './GlassLightingModel.js';
import { buildGlassBackdrop } from './transmissionNodes.js';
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
  side?: Side;
  /**
   * Interne : 'back' = matériau de la passe arrière. Il écrit la distance caméra → face arrière dans la
   * sortie MRT `glassDepth` et ne lit jamais d'épaisseur mesurée. Défaut 'front'.
   */
  role?: 'front' | 'back';
}

/** Nom de la 2e sortie MRT de la passe arrière (= nom de `backsideTarget.textures[1]`). */
export const GLASS_DEPTH_OUTPUT = 'glassDepth';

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
  readonly role: 'front' | 'back';
  private readonly thicknessInput: Node<'float'>;
  private _samples: GlassSamples;
  private _mediumGraph = true;
  private _scatterGraph = true;
  private surfaceIn: GlassSurfaceInputs | null = null;
  private surfaceNodes: SurfaceNodes | null = null;

  constructor(options: GlassMaterialOptions = {}) {
    super(options.physical);
    this.type = 'GlassMaterial';
    this.glass = options.shared ?? createGlassUniforms();
    this.thicknessInput = options.thicknessNode ?? this.glass.thickness;
    this.backdropTextureNode = texture(placeholderTexture());
    // Texture de remplacement DISTINCTE de celle du backdrop : deux TextureNode dont les valeurs ont le
    // même uuid fusionnent en un seul uniform à la construction du shader (getUniformHash = uuid), et le
    // backdrop lirait alors la carte de profondeur (sphère orange : ACES de (7, 0, 0)).
    this.backsideDepthNode = texture(placeholderTexture(true));
    this.role = options.role ?? 'front';
    if (this.role === 'back') {
      // Distance le long du rayon de vue (pas −z) : la différence avec celle du fragment avant, sur le même
      // pixel, est la longueur de la corde traversée. Fusionnée avec le MRT posé par le BackdropManager.
      this.mrtNode = mrt({ [GLASS_DEPTH_OUTPUT]: vec4(length(positionView), 0.0, 0.0, 1.0) });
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
    if (s && this.role === 'front') {
      const sn = buildSurfaceNodes(s);
      this.surfaceNodes = sn;
      this.normalNode = sn.normalView;
      this.roughnessNode = max(materialRoughness, sn.fog.mul(s.fogRoughness));
      // buée : moins de transmission, donc plus du diffus éclairé du matériau (voile laiteux, C12) ;
      // bord sombre des gouttes (pente > ~45°) : teinte du matériau assombrie (la lumière ressort ailleurs)
      this.transmissionNode = this.glass.transmission.mul(sn.fog.mul(s.fogOpacity).oneMinus());
      this.colorNode = materialColor.mul(sn.dark.mul(0.75).oneMinus());
      this.emissiveNode = sn.glint;
    } else {
      this.surfaceNodes = null;
      this.normalNode = null;
      this.roughnessNode = null;
      this.transmissionNode = this.glass.transmission;
      this.colorNode = null;
      this.emissiveNode = null;
    }
    this.needsUpdate = true;
    return this;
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
    target.iridescenceThicknessRange[0] = this.iridescenceThicknessRange[0];
    target.iridescenceThicknessRange[1] = this.iridescenceThicknessRange[1];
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
        backdrop: this.backdropTextureNode,
        // Compensation TRAA : faces avant seulement (la passe arrière et la capture sont non décalées).
        jitterUV: this.role === 'front' ? this.glass.jitterUV : null,
        texSize: this.backdropSize,
        mipCount: this.backdropMipCount,
        refSize: this.backdropRefSize,
        backDepth: this.role === 'front'
          ? { texture: this.backsideDepthNode, size: this.backsideDepthSize, enabled: this.backsideDepthEnabled }
          : null,
        surface: this.surfaceNodes && this.surfaceIn
          ? { fog: this.surfaceNodes.fog, lens: this.surfaceNodes.lens, fogRoughness: this.surfaceIn.fogRoughness }
          : null,
        samples,
        medium: this.role === 'front' && this._mediumGraph,
        scatter: this.role === 'front' && this._scatterGraph,
      }),
    );
  }
}
