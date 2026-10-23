import { Color, Vector2 } from 'three/webgpu';
import { uniform, renderGroup } from 'three/tsl';

/**
 * Décalage de sous-pixel TRAA de la frame courante, en UV (C16, option C : PLAN_v2.5 §3.2). Partagé par tous les
 * verres : le pipeline l'écrit avant son rendu, les faces avant le soustraient à leurs UV de lecture du décor (le
 * décor capturé n'est pas décalé). Zéro hors pipeline : le graphe rend alors au bit près le même résultat.
 * setGroup(renderGroup) : la valeur change à chaque frame (piège 3, _COMMUN.md).
 */
export const glassJitterUV = uniform(new Vector2(0, 0)).setGroup(renderGroup);

/**
 * Source de l'épaisseur du volume.
 * - 'uniform'  : `thickness` constant (× échelle du modèle), comme KHR_materials_volume.
 * - 'measured' : distance caméra→face arrière (passe arrière du BackdropManager) − distance caméra→fragment,
 *   par pixel. Repli sur 'uniform' sans passe arrière ou là où la cible arrière n'a pas de verre.
 */
export type ThicknessMode = 'uniform' | 'measured';

/**
 * Milieu composite (C10) : un seul volume de verre dont le contenu dépend de la hauteur. Sous `fillHeight`, le
 * liquide absorbe (Beer-Lambert propre) et sa réfraction utilise `iorLiquid` ; dans la bande de mousse sous la
 * surface, de la lumière est diffusée ; au-dessus, l'air (`iorAir`, `airColor`). Désactivé (défaut), le graphe est
 * celui de v2.6 : aucune lecture ni calcul supplémentaire. Ne s'applique qu'aux faces avant (la passe arrière
 * ne voit pas le contenu, cf. transmissionNodes.ts).
 */
export interface GlassMedium {
  /** Vrai : le milieu remplace l'atténuation globale (`attenuation*`) et règle l'ior de réfraction. */
  enabled: boolean;
  /** Hauteur (y MONDE, m) de la surface du liquide. */
  fillHeight: number;
  /** Épaisseur (m) de la bande de mousse, sous la surface. */
  foamThickness: number;
  /** Couleur atteinte après `liquidDistance` dans le liquide (linéaire, [0,1]³). */
  liquidColor: Color;
  /** Distance > 0 finie du liquide. */
  liquidDistance: number;
  /** Couleur atteinte après `airDistance` dans l'air du goulot (verre vu à travers l'air). */
  airColor: Color;
  /** Distance > 0 finie de l'air. */
  airDistance: number;
  /** Couleur de diffusion de la mousse (linéaire). */
  foamColor: Color;
  /** Densité optique de la mousse (1/m) : opacité 1 − exp(−densité × longueur dans la bande). */
  foamDensity: number;
  /** Terme ambiant de la mousse (ajouté à la luminance du fond traversé). */
  foamAmbient: number;
  /** Indice du liquide, ≥ 1 (réfraction seulement ; le Fresnel garde l'ior du verre). */
  iorLiquid: number;
  /** Indice de l'air dans le goulot, ≥ 1. */
  iorAir: number;
}

export const GLASS_MEDIUM_DEFAULTS = {
  enabled: false,
  fillHeight: 0,
  foamThickness: 0.025,
  liquidDistance: 1,
  airDistance: 1,
  foamDensity: 0,
  foamAmbient: 0.15,
  iorLiquid: 1.34,
  iorAir: 1.02,
} as const;

/** Paramètres optiques propres au verre (le reste vient de MeshPhysicalNodeMaterial). */
export interface GlassParams {
  /** Milieu composite (C10) : absent = inchangé (graphe v2.6). Voir GlassMedium. */
  medium?: Partial<GlassMedium>;
  /** Coefficient de transmission, [0, 1]. */
  transmission: number;
  /** Épaisseur en espace local (multipliée par l'échelle du modèle). ≥ 0. */
  thickness: number;
  /** Épaisseur constante ou mesurée par pixel (voir ThicknessMode). Défaut 'uniform'. */
  thicknessMode: ThicknessMode;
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
  thicknessMode: 'uniform',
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
  /** r = épaisseur effective (unités monde), g = 1 si mesurée (verre trouvé dans la cible arrière). */
  Thickness: 5,
  /** Milieu (C10) : r = fraction du segment dans le liquide, g = fraction dans la bande de mousse. */
  Medium: 7,
} as const;

export function createGlassUniforms() {
  return {
    transmission: uniform(GLASS_DEFAULTS.transmission),
    thickness: uniform(GLASS_DEFAULTS.thickness),
    /** 0 = uniform, 1 = measured. */
    thicknessMode: uniform(0),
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
    /** Décalage TRAA de la frame (UV), partagé : voir glassJitterUV. Lu par les faces avant seulement. */
    jitterUV: glassJitterUV,
    /** Milieu composite (C10) : enabled 0/1 ; désactivé, aucun de ces uniforms n'est lu par le graphe. */
    medium: {
      enabled: uniform(0),
      fillHeight: uniform(GLASS_MEDIUM_DEFAULTS.fillHeight),
      foamThickness: uniform(GLASS_MEDIUM_DEFAULTS.foamThickness),
      liquidColor: uniform(new Color(1, 1, 1)),
      liquidDistance: uniform(GLASS_MEDIUM_DEFAULTS.liquidDistance),
      airColor: uniform(new Color(1, 1, 1)),
      airDistance: uniform(GLASS_MEDIUM_DEFAULTS.airDistance),
      foamColor: uniform(new Color(1.0, 0.77, 0.35)),
      foamDensity: uniform(GLASS_MEDIUM_DEFAULTS.foamDensity),
      foamAmbient: uniform(GLASS_MEDIUM_DEFAULTS.foamAmbient),
      iorLiquid: uniform(GLASS_MEDIUM_DEFAULTS.iorLiquid),
      iorAir: uniform(GLASS_MEDIUM_DEFAULTS.iorAir),
    },
    /** Lab : sélection de la vue de debug. */
    debugView: uniform(0),
    /** Lab : si ≥ 0, remplace la longueur optique L (test Beer-Lambert). */
    debugLength: uniform(-1),
  };
}

export type GlassUniforms = ReturnType<typeof createGlassUniforms>;
