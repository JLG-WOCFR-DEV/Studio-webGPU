// Scène « bouteille » de la page Studio (C18) et du banc « studio complet » : décor, verre, liquide, givre, étiquette,
// bulles, flaque et pipeline d'image. Ce fichier relie les modules existants (src/studio, src/glass, src/surface,
// src/caustics, src/render) et fixe les réglages d'ensemble de la page (STUDIO_DEFAULTS). Il ne change aucun défaut
// des modules : le graphe du verre et le lab restent ceux de v2.6 (tests « absent ≡ inchangé »).
import {
  Color, Group, Mesh, Scene, Vector3, DirectionalLight, MeshPhysicalNodeMaterial,
  type WebGPURenderer, type PerspectiveCamera, type Texture,
} from 'three/webgpu';
import { add, float, length, materialColor, mix, positionLocal, smoothstep, vec3 } from 'three/tsl';
import type { Node as TslNode } from 'three/webgpu';
import { GlassMaterial, BackdropManager, applyGlassScatter, type GlassGroup } from '../glass/index.js';
import { WetGlass } from '../surface/WetGlass.js';
import { CausticsManager } from '../caustics/CausticsManager.js';
import { FrameScheduler } from '../render/FrameScheduler.js';
import { ImagePipeline, type ImageFlags } from '../render/pipeline.js';
import { installPCSS, type PCSSHandle } from '../render/pcssShadow.js';
import { createBottle, type Bottle, type BottleModel } from './bottle.js';
import { createStage, type EnvBox, type PlateLook, type PuddleLook, type Stage } from './stage.js';
import { Bubbles } from './bubbles.js';
import { createLabelTexture, labelLayout, type LabelLayoutFull } from './label.js';

/**
 * Réglages d'ensemble de la page Studio. Ce sont des valeurs de la scène studio uniquement : le lab garde ses défauts.
 * Écarts visés (planche de référence, revue de C18) : liquide rouge-brun sombre et translucide, verre mouillé clair
 * (voile léger, gouttes nettes), mousse sans lueur forte, bulles denses, encre plus blanche, cadrages dans le décor.
 */
export const STUDIO_DEFAULTS = {
  /**
   * Modèle de bouteille (src/studio/bottle.ts) : `studio`, goulot à bague et capsule couronne à plis évasés ; `c9`, la
   * bouteille d'origine (page C18) ; quatre silhouettes de bouteilles de vin (Poly Haven, CC0).
   */
  model: 'studio' as BottleModel,
  /**
   * Options du panneau (page Studio) : masques d'affichage de la buée et des gouttes, plaque à matière interchangeable.
   * false : graphes du verre et du socle de T83 (page C18, tests).
   */
  liveOptions: true as boolean,
  /** Curseurs (0–1 pour le givre et le CO₂, multiplicateur pour le rétroéclairage). */
  frost: 0.4,
  co2: 0.8,
  backlight: 1,
  /** Fond du cyclorama (rose chaud, celui du lab). */
  background: '#b67971',
  /** Largeur du cyclorama (m) : à 16 m (lab), les plans de biais voient au-delà de ses bords (mesuré sur la boucle). */
  cycloramaWidth: 60,
  /**
   * Milieu : liquide rouge sombre et translucide (distance d'absorption courte : la couleur vient du volume), air,
   * mousse. Lueur ambiante de la mousse basse : la ligne de remplissage est une bande jaune-orangé, pas un anneau.
   * Rouge plus franc qu'en C18 (#6a2410, rouge-brun) : la référence est rouge cerise là où le verre est clair.
   */
  medium: {
    liquid: '#891f0d', liquidDistance: 0.25, airColor: '#e6f2ea', airDistance: 2,
    foamColor: '#ffa124', foam: 12, foamThickness: 0.025, foamAmbient: 0.3,
    /** Mousse vue de dessus (C20) : couleur, gain de la lueur et poids (voir GlassMedium). */
    foamTopColor: '#f2f0ed', foamTopGain: 0, foamTopDensity: 150, foamTopScatter: 0, foamTopAmount: 1,
  },
  /** Terme de mousse vue de dessus dans le graphe (C20). false : graphe de C17 (page « C18 », tests). */
  foamTop: true,
  /**
   * Aspect de la flaque (options de createStage), d'après la référence : petite mare qui épouse le pied, ménisque bombé
   * au reflet net (le vernis du socle suit la pente de l'eau), gouttelettes qui scintillent, lueur du rétroéclairage
   * modérée. L'essai de C20 (bord 0,024, rugosité 0,02, spéculaire 3) donnait un disque rose mat : reflet net d'un mur
   * uniforme, sans relief qui accroche les boîtes.
   */
  puddleLook: {
    edge: 0.01, meniscusWidth: 0.016, meniscusHeight: 0.014, coatNormal: true, maxRadius: 0.17, rimWidth: 0.012, rimGain: 0.6,
  } as PuddleLook,
  /**
   * Boîtes de l'environnement du verre seulement (le décor garde le sien), à diffuseur (luminance en cloche) : leurs
   * reflets sont des taches larges et douces, comme sur la référence. Gauche, à 75° de l'axe de l'étiquette : son reflet
   * tombe dans le tiers gauche du corps (les boîtes du décor, à 136° et 60°, ne se reflètent que près de la silhouette).
   * Face, faible et large, derrière la caméra des plans : sans elle, le centre du verre reflète le noir du devant de la
   * scène. Le flux total reste proche de celui de la boîte nette d'avant (6 × 1,4 × 1,8) : plus de lumière éclaire aussi
   * le voile de la buée, qui grisait le corps.
   */
  envBoxes: [
    { pos: [-1.3, 1.2, 1.5], w: 3, h: 3.2, intensity: 6, soft: 1 },
    { pos: [1.4, 1.0, 2.0], w: 4, h: 3, intensity: 3, soft: 1 },
  ] as readonly EnvBox[],
  /** Gain du cyclorama dans l'environnement du verre (1 = celui du décor). */
  envCyclorama: 1,
  /** Bloom de la page : intensité et seuil (une bande de mousse sous le seuil ne déborde pas en halo). */
  bloom: { strength: 0.15, threshold: 1.2 },
  /** Lueur du rétroéclairage dans l'eau de la flaque : facteur sur la lueur du module (1 = défaut du module). */
  puddleGlow: 0.35,
  /** Encre de l'étiquette : couleur linéaire (une valeur > 1 rend le blanc plus franc après tone mapping). */
  ink: [1.35, 1.35, 1.35] as const,
  /** Relief de l'encre (mm). */
  inkRelief: 0.05,
  /**
   * Givre : buée visée au départ (le givre la pilote aussi, buée ≥ givre). Le voile laiteux vient de l'opacité et de la
   * rugosité de la buée : voir `fogOpacity` et `fogRoughness` ci-dessous (verre translucide, gouttes nettes).
   */
  fog: 0.2,
  /** Buée : opacité de base (le voile croît avec le givre, formule du module) et rugosité (dépoli). */
  fogOpacity: 0.05,
  fogRoughness: 0.15,
  /**
   * Rugosité des reflets de la buée dense (négatif : celle de la transmission, `fogRoughness`). Plus rugueuse en reflet
   * qu'en transmission : la buée étale les boîtes en taches douces sans rendre le liquide laiteux ; les gouttes, qui
   * effacent la buée, gardent des reflets nets.
   */
  fogSheen: 0.6,
  /**
   * Teinte du voile de buée devant le liquide (null : couleur du verre partout). La buée renvoie surtout la lumière qui
   * sort du liquide : un voile blanc, éclairé par les boîtes, grisait le corps (saturation 0,35, référence 0,37 sur une
   * bouteille plus claire) ; teinté, le corps reste rouge. Au-dessus de la ligne de remplissage, le voile reste blanc.
   */
  veilTint: '#ff9080' as string | null,
  /** Flaque : volume initial (coulures). 0 = aucune au démarrage ; les coulures la remplissent. */
  puddle: 0,
  /**
   * Verre (clair, comme le préréglage « clair » du lab). Teinte rosée : elle teinte aussi la lumière transmise à travers
   * le givre, qui devient rosé au lieu de blanc (la buée n'a pas d'autre couleur que la lumière qu'elle laisse passer).
   * Rugosité du verre lisse : jusqu'à C20, la page gardait la valeur par défaut de three (1) et les reflets du verre étaient
   * flous au maximum (le lab la règle à 0 dans ses préréglages).
   */
  glass: { ior: 1.5, thickness: 0.7, dispersion: 0.25, color: '#fff9f4', attenuationColor: '#e9f7f2', attenuationDistance: 3, samples: 4 as const, roughness: 0.04 },
  /** Diffusion dans le liquide (C17) : σs et couleurs. Moins qu'en C18 (2,5), où le liquide devenait laiteux. */
  scatter: { liquid: 0.8, foam: 600, g: 0.6 },
  /** Lumière du studio : boîte gauche (direction du soleil de la scène). */
  sun: { az: -101, el: 28, intensity: 1.0 },
  /**
   * Surface mouillée : condensation et gouttes (valeurs du lab). Givre fin (`grain`, × givre) : microgouttelettes de
   * 0,15–0,3 mm de rayon sur la buée dense, à bord sombre et reflet ponctuel, visibles en gros plan (texture givrée de la
   * référence) ; 0 = sans grain (graphe du verre de T82).
   */
  wet: { condensation: 0.5, evaporation: 0.15, rain: 0, nucleation: 6, lens: 0.4, scale: 3, glint: 2.5, grain: 1 },
  /** Pipeline d'image : étages actifs (TRAA, DoF, bloom, réflexions d'écran sur la capsule et sur le socle verni). */
  image: { ssr: true, traa: true, dof: true, bloom: true, coatSSR: true as boolean } satisfies ImageFlags,
  /** Profondeur de champ : ouverture (disque de flou) et distance de transition (m). */
  dof: { aperture: 1.5, focalLength: 1.0 },
};

/** Forme des réglages de la page (STUDIO_DEFAULTS, ou une variante complète comme STUDIO_DEFAULTS_C18). */
export type StudioSettings = typeof STUDIO_DEFAULTS;

/**
 * Réglages de la page avant C20 (master 6b380fa, ticket C18). Servent aux tests (variante « avant ») et à la planche
 * avant/après, par `?c18` dans la page. Les valeurs nouvelles de C20 sont à leur neutre : mousse de dessus coupée,
 * flaque sans aspect (valeurs de C15), reflet des gouttes à 1. Le rendu est celui de master, au bit près.
 */
export const STUDIO_DEFAULTS_C18: StudioSettings = {
  model: 'c9',
  liveOptions: false,
  frost: 0.4,
  co2: 0.8,
  backlight: 1,
  background: '#b67971',
  cycloramaWidth: 60,
  medium: {
    liquid: '#6a2410', liquidDistance: 0.4, airColor: '#e6f2ea', airDistance: 2,
    foamColor: '#ffa124', foam: 12, foamThickness: 0.025, foamAmbient: 0.3,
    foamTopColor: '#ffffff', foamTopGain: 1, foamTopDensity: 1, foamTopScatter: 1, foamTopAmount: 0,
  },
  foamTop: false,
  puddleLook: { edge: 0.006, roughness: 0.04, albedo: 0.6, rimWidth: 0.012, rimGain: 1 },
  envBoxes: [],
  envCyclorama: 1,
  fog: 0.2,
  fogOpacity: 0.05,
  fogRoughness: 0.15,
  fogSheen: -1,
  veilTint: null,
  puddle: 0,
  glass: { ior: 1.5, thickness: 0.7, dispersion: 0.25, color: '#fff9f4', attenuationColor: '#e9f7f2', attenuationDistance: 3, samples: 4 as const, roughness: 1 },
  scatter: { liquid: 2.5, foam: 600, g: 0.6 },
  sun: { az: -101, el: 28, intensity: 1.0 },
  wet: { condensation: 0.5, evaporation: 0.15, rain: 0, nucleation: 2.5, lens: 0.25, scale: 2.5, glint: 1, grain: 0 },
  image: { ssr: true, traa: true, dof: true, bloom: true, coatSSR: false },
  dof: { aperture: 1.5, focalLength: 1.0 },
  bloom: { strength: 0.15, threshold: 1.2 },
  puddleGlow: 0.35,
  ink: [1.35, 1.35, 1.35] as const,
  inkRelief: 0.05,
};

/**
 * Reflets du verre d'avant les boîtes à diffuseur (master 2f9b7d7) : une boîte frontale nette, buée de même rugosité en
 * reflet qu'en transmission, voile blanc. Par `?nette` dans la page (variante « avant » de T82).
 */
export const STUDIO_REFLETS_NETS: Pick<StudioSettings, 'envBoxes' | 'fogSheen' | 'veilTint'> = {
  envBoxes: [{ pos: [-1.64, 1.2, 1.15], w: 1.4, h: 1.8, intensity: 6 }],
  fogSheen: -1,
  veilTint: null,
};

/** Couleur (linéaire) du disque de rétroéclairage du studio (même valeur que src/studio/stage.ts). */
const BACKLIGHT_RGB = 0xffd7a0;
/** Capsule rouge métallisée (C9). */
const CAP_COLOR = 0xb3121b;
/** Couleur du soleil du studio, et teintes extrêmes du réglage « teinte » (multipliées par la couleur de base). */
const KEY_COLOR = 0xfff4e6;
const WARM_TINT = 0xffb877;
const COOL_TINT = 0xb9d0ff;
/** Capsules de surbouchage des bouteilles de vin : couleur de la feuille (linéaire, métal). */
const SEAL_COLORS: Partial<Record<BottleModel, number>> = {
  bordelaise: 0x4a0710, alsacienne: 0xc9a24a, bourguignonne: 0x141414, champenoise: 0xd8b25a,
};

export interface BottleSceneOptions {
  /** Taille de la carte de givre (texels, carré). */
  wetSize?: number;
  /** Graine des gouttes (déterministe). */
  seed?: number;
  /** Réflexions d'écran (SSR) : false pour les compilateurs qui n'acceptent pas le shader SSR (FXC, voir README). */
  ssr?: boolean;
  /** Réglages (défaut : STUDIO_DEFAULTS ; STUDIO_DEFAULTS_C18 pour la variante « avant » des tests et de la planche). */
  settings?: StudioSettings;
}

export interface BottleScene {
  readonly stage: Stage;
  readonly bottle: Bottle;
  readonly caustics: CausticsManager;
  readonly glass: GlassMaterial;
  readonly glassMesh: Mesh;
  readonly wet: WetGlass;
  readonly bubbles: Bubbles;
  readonly key: DirectionalLight;
  readonly image: ImagePipeline;
  readonly scheduler: FrameScheduler;
  readonly root: Group;
  readonly label: LabelLayoutFull;
  readonly manager: BackdropManager;
  readonly group: GlassGroup;
  /** Givre (0–1) : pilote la buée cible et les microgouttes. */
  setFrost(v: number): void;
  /** Buée visée (0–1) : plancher de la buée avant le givre (la page s'en sert au démarrage). */
  setFog(v: number): void;
  /** CO₂ (0–1) : nombre et montée des bulles. */
  setCO2(v: number): void;
  /** Rétroéclairage (× référence) : disque, lumière de la base et diffusion dans le liquide. */
  setBacklight(v: number): void;
  /**
   * Lumière du studio : intensité (× réglage de la page) du soleil et des deux boîtes à lumière, azimut du soleil (degrés)
   * et teinte (−1 froide, 0 neutre, +1 chaude). Ombres et caustiques sont recalculées.
   */
  setLight(o: { intensity?: number; azimuth?: number; warmth?: number; elevation?: number }): void;
  /** Lumière du studio en cours (facteur d'intensité, azimut et élévation du soleil en degrés, teinte). */
  getLight(): { intensity: number; azimuth: number; warmth: number; elevation: number };
  /** Ombre douce du soleil (PCSS) : demi-angle de la source (degrés, uniform). */
  readonly pcss: PCSSHandle;
  /** Ambiance : intensité de l'environnement (reflets des boîtes, éclairage indirect), 1 = réglage de la page. */
  setAmbient(v: number): void;
  /** Affichage de la buée et du givre, et des gouttes (option liveOptions ; la simulation continue). */
  setShow(fog: boolean, drops: boolean): void;
  /** Matière de la plaque (option liveOptions). */
  setPlate(look: PlateLook): void;
  /** Pas de simulation : surface mouillée, flaque et bulles. dt = 0 : état inchangé. */
  simulate(dt: number, camera: PerspectiveCamera, drawingHeight: number): void;
  /** Rendu : capture du décor, puis pipeline (ou rendu direct tant que sa compilation n'est pas finie). */
  render(scene: Scene, camera: PerspectiveCamera): void;
  /** Compile le pipeline d'image (à attendre avant la première frame présentée). */
  prepare(): Promise<void>;
  dispose(): void;
}

/**
 * Construit la scène « bouteille » dans `scene` (le décor et les lumières y sont ajoutés). Le renderer doit être sans
 * MSAA du canevas (`antialias: false`) : le pipeline d'image (TRAA, copies de profondeur) l'exige.
 */
export function buildBottleScene(renderer: WebGPURenderer, scene: Scene, camera: PerspectiveCamera, opts: BottleSceneOptions = {}): BottleScene {
  const SET: StudioSettings = opts.settings ?? STUDIO_DEFAULTS;
  // Décor : cyclorama, socle, flaque, disque de rétroéclairage, environnement PMREM des boîtes à lumière.
  const stage = createStage(renderer, {
    backlightRadius: 0.10, objectHeight: 1.0, background: SET.background, cycloramaWidth: SET.cycloramaWidth, puddle: SET.puddleLook,
    envBoxes: SET.envBoxes, envCycloramaGain: SET.envCyclorama, plate: SET.liveOptions,
  });
  scene.add(stage.group);
  stage.backlight.setIntensity(SET.backlight);
  scene.environment = stage.environment;
  scene.environmentIntensity = 1;

  // Soleil du studio : direction de la boîte gauche (source des caustiques et des ombres).
  // Carte d'ombre active. L'avertissement « ShadowDepthTexture détruite » venait du premier rappel du ResizeObserver de la
  // page, qui recréait les cibles pendant la compilation (main.ts ignore désormais les redimensionnements de même taille).
  renderer.shadowMap.enabled = true;
  const key = new DirectionalLight(KEY_COLOR, SET.sun.intensity);
  const el = SET.sun.el * Math.PI / 180, az = SET.sun.az * Math.PI / 180;
  key.position.set(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)).multiplyScalar(8);
  key.castShadow = true;
  key.shadow.autoUpdate = false;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.camera.left = -3.2; key.shadow.camera.right = 3.2; key.shadow.camera.top = 3.2; key.shadow.camera.bottom = -3.2;
  key.shadow.camera.near = 1; key.shadow.camera.far = 20;
  key.shadow.bias = -0.0005; key.shadow.normalBias = 0.02;
  scene.add(key);
  const pcss = installPCSS(key, { halfAngleDeg: 0.27 });
  key.shadow.needsUpdate = true;
  // Réglages de lumière du panneau (setLight) : facteurs sur les valeurs de la page.
  const light = { intensity: 1, azimuth: SET.sun.az, warmth: 0, elevation: SET.sun.el };
  const rectBase = stage.rectLights.map((l) => l.intensity);

  // Caustiques de la base et du cyclorama, lueur de la flaque dans l'eau (C15).
  const caustics = new CausticsManager(renderer, { extent: 2.6, center: new Vector3(0, 0.5, 0) });
  caustics.options.dispersion = true;
  caustics.options.softness = 0.27;
  caustics.options.accumulate = true;
  stage.materials.socle.emissiveNode = add(caustics.receiverNode() as TslNode<'vec3'>, stage.puddle.glow.mul(SET.puddleGlow));
  stage.materials.cyclorama.emissiveNode = caustics.receiverNode();

  // Bouteille (C9), capsule, verre custom avec UV périodiques (couture) pour la surface mouillée (C12).
  const root = new Group();
  scene.add(root);
  const bottle = createBottle({ scale: 4, model: SET.model });
  const glass = new GlassMaterial({ samples: SET.glass.samples });
  glass.color.set(SET.glass.color);
  glass.roughness = SET.glass.roughness;
  // Reflets du verre : environnement de la scène plus la boîte frontale (envBoxes), le décor garde le sien.
  if (stage.highlightEnvironment) glass.envMap = stage.highlightEnvironment;
  glass.setIOR(SET.glass.ior);
  glass.setGlassParams({
    thickness: SET.glass.thickness, thicknessMode: 'measured', dispersion: SET.glass.dispersion,
    transmission: 1, internalBlur: 0, attenuationColor: new Color(SET.glass.attenuationColor),
    attenuationDistance: SET.glass.attenuationDistance, distortion: 0, distortionScale: 0.6, temporalDistortion: 0.2,
  });
  const glassMesh = new Mesh(bottle.glass, glass);
  glassMesh.name = 'glass';
  glassMesh.position.set(0, stage.socleTop, 0);
  glassMesh.userData.wrapU = true;
  root.add(glassMesh);
  const manager = new BackdropManager(renderer);
  const group = manager.addGroup(glassMesh, { captureSamples: 1 });
  manager.setGroupOptions(group, { backside: true, backsideThickness: 0.35, backdropResolutionScale: 0.75, backsideResolutionScale: 0.5 });
  caustics.addSource(glassMesh);

  const seal = bottle.capKind === 'surbouchage';
  const capMat = seal
    ? new MeshPhysicalNodeMaterial({ color: SEAL_COLORS[bottle.model] ?? CAP_COLOR, metalness: 0.85, roughness: 0.38, clearcoat: 0.3, clearcoatRoughness: 0.2 })
    : new MeshPhysicalNodeMaterial({ color: CAP_COLOR, metalness: 0.6, roughness: 0.28, clearcoat: 1, clearcoatRoughness: 0.05 });
  capMat.name = 'capsule';
  if (bottle.model === 'studio') {
    // Capsule couronne : anneau imprimé sur le dessus (rayon 0,041–0,044 H), plus clair, comme le cercle de la référence.
    const H = bottle.height, r = length(positionLocal.xz).div(H);
    const ring = smoothstep(float(0.0405), float(0.0412), r).mul(smoothstep(float(0.0436), float(0.0443), r).oneMinus());
    const top = smoothstep(float(0.9985 * H), float(0.9995 * H), positionLocal.y);
    capMat.colorNode = mix(materialColor, vec3(0.85, 0.62, 0.56), ring.mul(top));
  }
  const cap = new Mesh(bottle.cap, capMat);
  cap.position.set(0, stage.socleTop, 0); cap.castShadow = true; cap.receiveShadow = true;
  root.add(cap);

  // Milieu composite (C10) : liquide sous la ligne de remplissage, mousse dorée, air dans le goulot.
  const M = SET.medium;
  glass.setMedium({
    enabled: true, fillHeight: stage.socleTop + bottle.liquid.fillHeight, foamThickness: M.foamThickness,
    liquidColor: new Color(M.liquid), liquidDistance: M.liquidDistance,
    airColor: new Color(M.airColor), airDistance: M.airDistance,
    foamColor: new Color(M.foamColor), foamDensity: M.foam, foamAmbient: M.foamAmbient,
    foamTopColor: new Color(M.foamTopColor), foamTopGain: M.foamTopGain, foamTopDensity: M.foamTopDensity, foamTopScatter: M.foamTopScatter, foamTopAmount: M.foamTopAmount,
    iorLiquid: 1.34, iorAir: 1.02,
  });
  glass.foamTopGraph = SET.foamTop;

  // Diffusion dans le liquide (C17) : la lumière du rétroéclairage entre par la base.
  const S = SET.scatter;
  const applyScatterNow = (backlight: number): void => applyGlassScatter(glass.glass, {
    liquid: new Color('#ffffff').multiplyScalar(S.liquid),
    foam: new Color('#ffffff').multiplyScalar(S.foam),
    g: S.g,
    backlight: new Color(BACKLIGHT_RGB).multiplyScalar(backlight),
    baseY: stage.socleTop,
  });
  applyScatterNow(SET.backlight);

  // Étiquette (C13) : marque inventée, face à l'azimut des plans de la chorégraphie.
  const decalTex: Texture = createLabelTexture();
  const labelU = (Math.atan2(0.95, 1.35) / (2 * Math.PI) + 1) % 1;
  const label = labelLayout(bottle.profile, bottle.metersPerV, { centreU: labelU, widthM: 0.3, heightM: 0.15, yBottom: bottle.labelBottom });
  glass.setDecal(decalTex, { layout: label, inkColor: new Color(...SET.ink), relief: SET.inkRelief, enabled: true });

  // Surface mouillée : givre et gouttes. Les coulures alimentent la flaque (C15).
  const W = SET.wet;
  const wet = new WetGlass(renderer, glassMesh, { size: opts.wetSize ?? 1024, seed: opts.seed ?? 1234, wrapU: true, grain: W.grain > 0, show: SET.liveOptions });
  Object.assign(wet.params, {
    fogTarget: 0, frost: 0, condensation: W.condensation, evaporation: W.evaporation, rain: W.rain,
    nucleation: W.nucleation, lensDepth: W.lens, scale: W.scale,
    fogOpacity: SET.fogOpacity, fogRoughness: SET.fogRoughness, fogSheen: SET.fogSheen, glint: W.glint, grain: W.grain,
  });
  wet.clear();
  wet.onDripEnd(() => stage.puddle.addDrip());
  glass.setSurface(wet.inputs);
  glass.setVeilTint(SET.veilTint ? new Color(SET.veilTint) : null);
  if (SET.puddle > 0) stage.puddle.setVolume(SET.puddle);

  // Bulles de CO₂ (C14) : repère de la bouteille, à sa base ; vues à travers le verre seulement.
  const bubbles = new Bubbles(bottle.profile, bottle.liquid.fillHeight, { scale: 4, environment: stage.environment });
  bubbles.mesh.position.set(0, stage.socleTop, 0);
  const box = stage.rectLights[0];
  if (box) bubbles.setLightDirection({ x: box.position.x, y: box.position.y - stage.socleTop, z: box.position.z });
  bubbles.setCO2(SET.co2);
  root.add(bubbles.mesh);

  // Pipeline d'image (C16) : scène en MRT, réflexions d'écran, TRAA, profondeur de champ, bloom, AgX/ACES.
  const image = new ImagePipeline(renderer, scene, camera);
  image.configure({ ...SET.image, ssr: opts.ssr ?? SET.image.ssr });
  image.bloomStrength.value = SET.bloom.strength;
  image.bloomThreshold.value = SET.bloom.threshold;
  // Profondeur de champ : ouverture et transition modérées. À l'ouverture du lab (4) et à 1 à 2 m de la cible, le disque
  // de flou couvre toute l'image (mesuré : image plate).
  image.dofAperture.value = SET.dof.aperture;
  image.dofFocalLength.value = SET.dof.focalLength;

  // Ordonnanceur : ombres et caustiques ne sont recalculées que si la scène a changé (ou tant qu'elles convergent).
  const scheduler = new FrameScheduler();
  scheduler.trackLight('sun', () => key);
  scheduler.trackObjects('glass', () => [glassMesh]);
  scheduler.add('caustiques', {
    deps: ['sun', 'glass'], enabled: () => caustics.enabled,
    converged: () => caustics.converged, run: () => caustics.update(scene, key, [glassMesh]),
  });
  scheduler.invalidate();

  return {
    stage, bottle, caustics, glass, glassMesh, wet, bubbles, key, image, scheduler, root, label, manager, group, pcss,
    setFrost(v) { wet.params.frost = Math.min(1, Math.max(0, v)); },
    setFog(v) { wet.params.fogTarget = Math.min(1, Math.max(0, v)); },
    setCO2(v) { bubbles.setCO2(v); },
    // Seule la source de la diffusion suit le rétroéclairage : σs et g restent ceux du panneau Moteur.
    setBacklight(v) { stage.backlight.setIntensity(v); applyGlassScatter(glass.glass, { backlight: new Color(BACKLIGHT_RGB).multiplyScalar(v) }); },
    setLight(o) {
      if (o.intensity !== undefined) light.intensity = Math.max(0, o.intensity);
      if (o.azimuth !== undefined) light.azimuth = o.azimuth;
      if (o.warmth !== undefined) light.warmth = Math.min(1, Math.max(-1, o.warmth));
      if (o.elevation !== undefined) light.elevation = Math.min(89, Math.max(2, o.elevation));
      const tint = (base: number): Color => {
        const c = new Color(base), w = light.warmth;
        return w >= 0 ? c.lerp(new Color(WARM_TINT).multiply(c), w) : c.lerp(new Color(COOL_TINT).multiply(c), -w);
      };
      key.intensity = SET.sun.intensity * light.intensity;
      key.color.copy(tint(KEY_COLOR));
      const a = light.azimuth * Math.PI / 180, e = light.elevation * Math.PI / 180;
      key.position.set(Math.cos(e) * Math.sin(a), Math.sin(e), Math.cos(e) * Math.cos(a)).multiplyScalar(8);
      key.shadow.needsUpdate = true;
      stage.rectLights.forEach((l, i) => { l.intensity = rectBase[i]! * light.intensity; l.color.copy(tint(0xffffff)); });
    },
    getLight() { return { ...light }; },
    setAmbient(v) {
      scene.environmentIntensity = Math.max(0, v);
      glass.envMapIntensity = Math.max(0, v);
    },
    setShow(fog, drops) { wet.setShow(fog ? 1 : 0, drops ? 1 : 0); },
    setPlate(look) { stage.setPlate(look); },
    simulate(dt, camera, drawingHeight) {
      const pxPerMetre = drawingHeight / (2 * Math.tan((camera.fov * Math.PI) / 360));
      bubbles.setView(camera.position, pxPerMetre);
      if (dt <= 0) return;
      wet.setLight(key.position);
      if (!wet.idle) wet.update(dt);
      stage.puddle.update(dt);
      bubbles.update(dt);
    },
    render(sceneNow, cam) {
      scheduler.run();
      manager.capture(sceneNow, cam);
      if (image.ready) image.render(); else { image.reset(); renderer.render(sceneNow, cam); }
    },
    async prepare() {
      // Compilation, puis trois frames de préchauffage : après une (re)configuration du pipeline, les deux premières
      // frames sont sombres (les nœuds du graphe se compilent au premier rendu ; mesuré, voir README).
      // Le planificateur tourne aussi pendant le préchauffage : les caustiques se calculent avant la première frame présentée.
      await image.prepare();
      for (let k = 0; k < 3; k++) { scheduler.run(); manager.capture(scene, camera); image.render(); }
    },
    dispose() {
      image.dispose();
      wet.dispose();
      bubbles.dispose();
      decalTex.dispose();
      caustics.removeSource(glassMesh);
      manager.removeGroup(group);
      glass.dispose();
      capMat.dispose();
    },
  };
}
