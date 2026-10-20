import { Color } from 'three/webgpu';
import { uniform } from 'three/tsl';

/** Paramètres optiques propres au verre (le reste vient de MeshPhysicalNodeMaterial). */
export interface GlassParams {
  /** Coefficient de transmission, [0, 1]. */
  transmission: number;
  /** Épaisseur en espace local (multipliée par l'échelle du modèle). ≥ 0. */
  thickness: number;
  /** Paramètre Khronos KHR_materials_dispersion. ≥ 0. */
  dispersion: number;
  /** Flou artistique (jitter) indépendant de la rugosité, [0, 1]. */
  internalBlur: number;
  /** Couleur atteinte après `attenuationDistance` (linéaire, [0,1]³). */
  attenuationColor: Color;
  /** Distance > 0 finie, ou `Infinity` = pas d'atténuation. */
  attenuationDistance: number;
  distortion: number;
  distortionScale: number;
  temporalDistortion: number;
  /** Largeur (en UV) du fondu vers l'UV écran quand le rayon sort de l'image. */
  uvMargin: number;
  /** Rayon du jitter (pixels du drawing buffer principal) pour internalBlur = 1. */
  jitterScale: number;
}

export const GLASS_DEFAULTS: Readonly<Omit<GlassParams, 'attenuationColor'>> = {
  transmission: 1,
  thickness: 1,
  dispersion: 0,
  internalBlur: 0,
  attenuationDistance: Number.POSITIVE_INFINITY,
  distortion: 0,
  distortionScale: 0.5,
  temporalDistortion: 0.2,
  uvMargin: 0.03,
  jitterScale: 16,
};

/** Vues de debug (lab uniquement). 0 = rendu normal. */
export const GlassDebugView = {
  None: 0,
  Displacement: 1,
  Lod: 2,
  Transmittance: 3,
  Backdrop: 4,
} as const;

export function createGlassUniforms() {
  return {
    transmission: uniform(GLASS_DEFAULTS.transmission),
    thickness: uniform(GLASS_DEFAULTS.thickness),
    dispersion: uniform(GLASS_DEFAULTS.dispersion),
    internalBlur: uniform(GLASS_DEFAULTS.internalBlur),
    attenuationColor: uniform(new Color(1, 1, 1)),
    attenuationDistance: uniform(1),
    attenuationEnabled: uniform(0),
    distortion: uniform(GLASS_DEFAULTS.distortion),
    distortionScale: uniform(GLASS_DEFAULTS.distortionScale),
    temporalDistortion: uniform(GLASS_DEFAULTS.temporalDistortion),
    uvMargin: uniform(GLASS_DEFAULTS.uvMargin),
    jitterScale: uniform(GLASS_DEFAULTS.jitterScale),
    /** Lab : sélection de la vue de debug. */
    debugView: uniform(0),
    /** Lab : si ≥ 0, remplace la longueur optique L (test Beer-Lambert). */
    debugLength: uniform(-1),
  };
}

export type GlassUniforms = ReturnType<typeof createGlassUniforms>;
