import { Color, Matrix4, Vector2, Vector3 } from 'three/webgpu';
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
  /**
   * Fond du liquide (y MONDE, m) : dessous, le segment compte comme `air` (pied et jambe pleins d'un verre à pied, avec
   * `iorAir` et `airColor` du verre). Défaut −1e6 : aucun effet (le liquide descend jusqu'au fond du volume).
   */
  liquidBottom: number;
  /**
   * Fond arrondi en cuvette (flacon) : le fond du liquide remonte de `liquidBottomCurve` × r² (r : distance à l'axe
   * vertical x = z = 0 du monde, au milieu du segment). Défaut 0 : fond plat, rendu inchangé au bit près.
   */
  liquidBottomCurve: number;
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
  /**
   * Mousse vue de dessus (C20) : couleur de diffusion (linéaire) et gain de la lueur, pondérés par l'angle de vue
   * (|v·y| de 0,35 à 0,85) et par `foamTopAmount` ∈ [0, 1]. Effet seulement si le graphe est demandé (`foamTopGraph`
   * de GlassMaterial) ; amount 0 ≡ graphe sans ce terme, au bit près (T79).
   */
  foamTopColor: Color;
  /**
   * Intensité de la mousse vue de dessus : surface mate éclairée d'en haut (lumière principale de `setFoamLight` et
   * `foamAmbient`), indépendante du fond traversé. Sans effet tant que `foamTopAmount` vaut 0.
   */
  foamTopGain: number;
  /** Multiplicateur de la densité optique de la mousse vue de dessus (1 : pas d'effet). */
  foamTopDensity: number;
  /** Multiplicateur de la diffusion du rétroéclairage (C17) vue de dessus (1 : pas d'effet ; 0 : couche opaque masque). */
  foamTopScatter: number;
  /** Poids de la mousse vue de dessus [0, 1] (0 : pas d'effet). */
  foamTopAmount: number;
  /**
   * Mousse détaillée (C25) : alvéoles contre la paroi (bruit de Worley), lumière principale, bas de la bande ondulé et
   * fondu dans le liquide. Effet seulement si le graphe est demandé (`foamDetailGraph` de GlassMaterial) ; 0 : rendu
   * de la bande d'origine (mélange à poids nul).
   */
  foamDetail: number;
  /** Taille moyenne d'une bulle de la mousse contre la paroi (unités de scène) ; plus fines en bas, plus grosses en haut. */
  foamCellSize: number;
  /** Indice du liquide, ≥ 1 (réfraction seulement ; le Fresnel garde l'ior du verre). */
  iorLiquid: number;
  /** Indice de l'air dans le goulot, ≥ 1. */
  iorAir: number;
}

export const GLASS_MEDIUM_DEFAULTS = {
  enabled: false,
  fillHeight: 0,
  liquidBottom: -1e6,
  liquidBottomCurve: 0,
  foamThickness: 0.025,
  liquidDistance: 1,
  airDistance: 1,
  foamDensity: 0,
  foamAmbient: 0.15,
  foamTopGain: 1,
  foamTopDensity: 1,
  foamTopScatter: 1,
  foamTopAmount: 0,
  foamDetail: 0,
  foamCellSize: 0.012,
  iorLiquid: 1.34,
  iorAir: 1.02,
} as const;

/**
 * Diffusion de la lumière dans le liquide (C17) : σs (1/m, par canal) du liquide et de la bande de mousse, phase de
 * Henyey-Greenstein g, et le rétroéclairage qui éclaire le liquide par le bas. N'agit que dans le milieu composite
 * (C10), sur les faces avant. σs = 0 (défaut) : la marche n'ajoute rien (T60).
 */
export interface GlassScatter {
  /** σs du liquide (1/m, ≥ 0 par canal). */
  liquid: Color;
  /** σs de la bande de mousse (1/m, ≥ 0 par canal). */
  foam: Color;
  /** Phase de Henyey-Greenstein, g ∈ (−1, 1) : 0 isotrope, > 0 vers l'avant. */
  g: number;
  /** Radiance linéaire du rétroéclairage (disque du studio × intensité), 0 hors scène « bouteille ». */
  backlight: Color;
  /** Hauteur monde de la face inférieure du verre (la lumière du fond y entre) : `stage.socleTop`. */
  baseY: number;
}

/** Nombre de pas de la marche de diffusion (C17), sur la portion liquide du segment réfracté. */
export const SCATTER_STEPS = 8;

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
      // Manipulation : monde courant → repère de repos ; plan libre dans ce repère.
      motion: uniform(0),
      inverseMotion: uniform(new Matrix4()),
      surfaceNormal: uniform(new Vector3(0, 1, 0)),
      waveOrigin: uniform(new Vector3()),
      waveBasisX: uniform(new Vector3(1, 0, 0)),
      waveBasisZ: uniform(new Vector3(0, 0, 1)),
      waveNumbers: uniform(new Vector3()),
      waveAmplitudes: uniform(new Vector3()),
      fillHeight: uniform(GLASS_MEDIUM_DEFAULTS.fillHeight),
      liquidBottom: uniform(GLASS_MEDIUM_DEFAULTS.liquidBottom),
      liquidBottomCurve: uniform(GLASS_MEDIUM_DEFAULTS.liquidBottomCurve),
      foamThickness: uniform(GLASS_MEDIUM_DEFAULTS.foamThickness),
      liquidColor: uniform(new Color(1, 1, 1)),
      liquidDistance: uniform(GLASS_MEDIUM_DEFAULTS.liquidDistance),
      airColor: uniform(new Color(1, 1, 1)),
      airDistance: uniform(GLASS_MEDIUM_DEFAULTS.airDistance),
      foamColor: uniform(new Color(1.0, 0.77, 0.35)),
      foamDensity: uniform(GLASS_MEDIUM_DEFAULTS.foamDensity),
      foamAmbient: uniform(GLASS_MEDIUM_DEFAULTS.foamAmbient),
      /** Lumière ambiante de la scène (setAmbientLight) : multiplie la lueur propre de la mousse, éteinte dans le noir. */
      ambientLight: uniform(1),
      foamTopColor: uniform(new Color(1.0, 1.0, 1.0)),
      foamTopGain: uniform(GLASS_MEDIUM_DEFAULTS.foamTopGain),
      foamTopDensity: uniform(GLASS_MEDIUM_DEFAULTS.foamTopDensity),
      foamTopScatter: uniform(GLASS_MEDIUM_DEFAULTS.foamTopScatter),
      foamTopAmount: uniform(GLASS_MEDIUM_DEFAULTS.foamTopAmount),
      foamDetail: uniform(GLASS_MEDIUM_DEFAULTS.foamDetail),
      foamCellSize: uniform(GLASS_MEDIUM_DEFAULTS.foamCellSize),
      /** Mousse détaillée : direction vers la lumière principale (monde) et sa couleur × intensité relative (setFoamLight). */
      foamLightDir: uniform(new Vector3(0, 1, 0)),
      foamLightColor: uniform(new Vector3(1, 1, 1)),
      iorLiquid: uniform(GLASS_MEDIUM_DEFAULTS.iorLiquid),
      iorAir: uniform(GLASS_MEDIUM_DEFAULTS.iorAir),
    },
    /** Diffusion (C17) : σs à zéro et rétroéclairage à zéro par défaut ; la marche n'ajoute alors rien (branche uniforme). */
    scatter: {
      liquid: uniform(new Vector3(0, 0, 0)),
      foam: uniform(new Vector3(0, 0, 0)),
      g: uniform(0.6),
      backlight: uniform(new Vector3(0, 0, 0)),
      baseY: uniform(0),
    },
    /** Lab : sélection de la vue de debug. */
    debugView: uniform(0),
    /** Lab : si ≥ 0, remplace la longueur optique L (test Beer-Lambert). */
    debugLength: uniform(-1),
  };
}

export type GlassUniforms = ReturnType<typeof createGlassUniforms>;

/**
 * Règle les paramètres de diffusion (C17) sur les uniforms d'un verre : aucune recompilation. Les valeurs hors domaine
 * lèvent une erreur (même convention que GlassMaterial.setGlassParams).
 */
export function applyGlassScatter(u: GlassUniforms, s: Partial<GlassScatter>): void {
  const checkColor = (name: string, c: Color): void => {
    for (const k of ['r', 'g', 'b'] as const) {
      if (!Number.isFinite(c[k]) || c[k] < 0) throw new RangeError(`scatter.${name}.${k} = ${c[k]} hors domaine [0, ∞)`);
    }
  };
  if (s.liquid !== undefined) { checkColor('liquid', s.liquid); (u.scatter.liquid.value as Vector3).set(s.liquid.r, s.liquid.g, s.liquid.b); }
  if (s.foam !== undefined) { checkColor('foam', s.foam); (u.scatter.foam.value as Vector3).set(s.foam.r, s.foam.g, s.foam.b); }
  if (s.g !== undefined) {
    if (!(Number.isFinite(s.g) && s.g > -1 && s.g < 1)) throw new RangeError(`scatter.g = ${s.g} hors domaine (-1, 1)`);
    u.scatter.g.value = s.g;
  }
  if (s.backlight !== undefined) { checkColor('backlight', s.backlight); (u.scatter.backlight.value as Vector3).set(s.backlight.r, s.backlight.g, s.backlight.b); }
  if (s.baseY !== undefined) {
    if (!Number.isFinite(s.baseY)) throw new RangeError(`scatter.baseY = ${s.baseY} non fini`);
    u.scatter.baseY.value = s.baseY;
  }
}
