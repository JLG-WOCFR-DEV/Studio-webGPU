import {
  MeshPhysicalNodeMaterial, DataTexture, RGBAFormat, FrontSide, Vector2, Color,
  type Node, type TextureNode, type MeshPhysicalNodeMaterialParameters, type Side,
} from 'three/webgpu';
import { texture, uniform } from 'three/tsl';
import { GlassLightingModel } from './GlassLightingModel.js';
import { buildGlassBackdrop } from './transmissionNodes.js';
import { createGlassUniforms, GLASS_DEFAULTS, type GlassParams, type GlassUniforms } from './uniforms.js';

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
}

let placeholder: DataTexture | null = null;
function placeholderTexture(): DataTexture {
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
  private readonly thicknessInput: Node<'float'>;
  private _samples: GlassSamples;

  constructor(options: GlassMaterialOptions = {}) {
    super(options.physical);
    this.type = 'GlassMaterial';
    this.glass = options.shared ?? createGlassUniforms();
    this.thicknessInput = options.thicknessNode ?? this.glass.thickness;
    this.backdropTextureNode = texture(placeholderTexture());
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

  /** Affectation validée des paramètres verre (uniforms — aucune recompilation). */
  setGlassParams(p: Partial<GlassParams>): this {
    const u = this.glass;
    if (p.transmission !== undefined) { assertFinite('transmission', p.transmission, 0, 1); u.transmission.value = p.transmission; }
    if (p.thickness !== undefined) { assertFinite('thickness', p.thickness, 0); u.thickness.value = p.thickness; }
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
    return this;
  }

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
        texSize: this.backdropSize,
        mipCount: this.backdropMipCount,
        refSize: this.backdropRefSize,
        samples,
      }),
    );
  }
}
