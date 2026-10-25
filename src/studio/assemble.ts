// Scène « bouteille » de la page Studio (C18) et du banc « studio complet » : décor, verre, liquide, givre, étiquette,
// bulles, flaque et pipeline d'image. Ce fichier relie les modules existants (src/studio, src/glass, src/surface,
// src/caustics, src/render) et fixe les réglages d'ensemble de la page (STUDIO_DEFAULTS). Il ne change aucun défaut
// des modules : le graphe du verre et le lab restent ceux de v2.6 (tests « absent ≡ inchangé »).
import {
  Color, Group, Mesh, Scene, Vector3, DirectionalLight, MeshPhysicalNodeMaterial,
  type WebGPURenderer, type PerspectiveCamera, type Texture,
} from 'three/webgpu';
import { add } from 'three/tsl';
import type { Node as TslNode } from 'three/webgpu';
import { GlassMaterial, BackdropManager, applyGlassScatter, type GlassGroup } from '../glass/index.js';
import { WetGlass } from '../surface/WetGlass.js';
import { CausticsManager } from '../caustics/CausticsManager.js';
import { FrameScheduler } from '../render/FrameScheduler.js';
import { ImagePipeline, type ImageFlags } from '../render/pipeline.js';
import { installPCSS } from '../render/pcssShadow.js';
import { createBottle, type Bottle } from './bottle.js';
import { createStage, type Stage } from './stage.js';
import { Bubbles } from './bubbles.js';
import { createLabelTexture, labelLayout, type LabelLayoutFull } from './label.js';

/**
 * Réglages d'ensemble de la page Studio. Ce sont des valeurs de la scène studio uniquement : le lab garde ses défauts.
 * Écarts visés (planche de référence, revue de C18) : liquide rouge-brun sombre et translucide, verre mouillé clair
 * (voile léger, gouttes nettes), mousse sans lueur forte, bulles denses, encre plus blanche, cadrages dans le décor.
 */
export const STUDIO_DEFAULTS = {
  /** Curseurs (0–1 pour le givre et le CO₂, multiplicateur pour le rétroéclairage). */
  frost: 0.4,
  co2: 0.8,
  backlight: 1,
  /** Fond du cyclorama (rose chaud, celui du lab). */
  background: '#b67971',
  /** Largeur du cyclorama (m) : à 16 m (lab), les plans de biais voient au-delà de ses bords (mesuré sur la boucle). */
  cycloramaWidth: 60,
  /**
   * Milieu : liquide rouge-brun sombre et translucide (distance d'absorption courte : la couleur vient du volume), air,
   * mousse. Lueur ambiante de la mousse basse : la ligne de remplissage est une bande jaune-orangé, pas un anneau.
   */
  medium: {
    liquid: '#6a2410', liquidDistance: 0.4, airColor: '#e6f2ea', airDistance: 2,
    foamColor: '#ffa124', foam: 12, foamThickness: 0.025, foamAmbient: 0.3,
  },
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
  /** Flaque : volume initial (coulures). 0 = aucune au démarrage ; les coulures la remplissent. */
  puddle: 0,
  /**
   * Verre (clair, comme le préréglage « clair » du lab). Teinte rosée : elle teinte aussi la lumière transmise à travers
   * le givre, qui devient rosé au lieu de blanc (la buée n'a pas d'autre couleur que la lumière qu'elle laisse passer).
   */
  glass: { ior: 1.5, thickness: 0.7, dispersion: 0.25, color: '#fff9f4', attenuationColor: '#e9f7f2', attenuationDistance: 3, samples: 4 as const },
  /** Diffusion dans le liquide (C17) : σs et couleurs. */
  scatter: { liquid: 2.5, foam: 600, g: 0.6 },
  /** Lumière du studio : boîte gauche (direction du soleil de la scène). */
  sun: { az: -101, el: 28, intensity: 1.0 },
  /** Surface mouillée : condensation et gouttes (valeurs du lab). */
  wet: { condensation: 0.5, evaporation: 0.15, rain: 0, nucleation: 2.5, lens: 0.25, scale: 2.5 },
  /** Pipeline d'image : étages actifs (TRAA, DoF, bloom, réflexions d'écran sur le capot métallique). */
  image: { ssr: true, traa: true, dof: true, bloom: true } satisfies ImageFlags,
  /** Profondeur de champ : ouverture (disque de flou) et distance de transition (m). */
  dof: { aperture: 1.5, focalLength: 1.0 },
};

/** Couleur (linéaire) du disque de rétroéclairage du studio (même valeur que src/studio/stage.ts). */
const BACKLIGHT_RGB = 0xffd7a0;
/** Capsule rouge métallisée (C9). */
const CAP_COLOR = 0xb3121b;

export interface BottleSceneOptions {
  /** Taille de la carte de givre (texels, carré). */
  wetSize?: number;
  /** Graine des gouttes (déterministe). */
  seed?: number;
  /** Réflexions d'écran (SSR) : false pour les compilateurs qui n'acceptent pas le shader SSR (FXC, voir README). */
  ssr?: boolean;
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
  // Décor : cyclorama, socle, flaque, disque de rétroéclairage, environnement PMREM des boîtes à lumière.
  const stage = createStage(renderer, { backlightRadius: 0.10, objectHeight: 1.0, background: STUDIO_DEFAULTS.background, cycloramaWidth: STUDIO_DEFAULTS.cycloramaWidth });
  scene.add(stage.group);
  stage.backlight.setIntensity(STUDIO_DEFAULTS.backlight);
  scene.environment = stage.environment;
  scene.environmentIntensity = 1;

  // Soleil du studio : direction de la boîte gauche (source des caustiques et des ombres).
  // Carte d'ombre active. L'avertissement « ShadowDepthTexture détruite » venait du premier rappel du ResizeObserver de la
  // page, qui recréait les cibles pendant la compilation (main.ts ignore désormais les redimensionnements de même taille).
  renderer.shadowMap.enabled = true;
  const key = new DirectionalLight(0xfff4e6, STUDIO_DEFAULTS.sun.intensity);
  const el = STUDIO_DEFAULTS.sun.el * Math.PI / 180, az = STUDIO_DEFAULTS.sun.az * Math.PI / 180;
  key.position.set(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)).multiplyScalar(8);
  key.castShadow = true;
  key.shadow.autoUpdate = false;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.camera.left = -3.2; key.shadow.camera.right = 3.2; key.shadow.camera.top = 3.2; key.shadow.camera.bottom = -3.2;
  key.shadow.camera.near = 1; key.shadow.camera.far = 20;
  key.shadow.bias = -0.0005; key.shadow.normalBias = 0.02;
  scene.add(key);
  installPCSS(key, { halfAngleDeg: 0.27 });
  key.shadow.needsUpdate = true;

  // Caustiques de la base et du cyclorama, lueur de la flaque dans l'eau (C15).
  const caustics = new CausticsManager(renderer, { extent: 2.6, center: new Vector3(0, 0.5, 0) });
  caustics.options.dispersion = true;
  caustics.options.softness = 0.27;
  caustics.options.accumulate = true;
  stage.materials.socle.emissiveNode = add(caustics.receiverNode() as TslNode<'vec3'>, stage.puddle.glow.mul(STUDIO_DEFAULTS.puddleGlow));
  stage.materials.cyclorama.emissiveNode = caustics.receiverNode();

  // Bouteille (C9), capsule, verre custom avec UV périodiques (couture) pour la surface mouillée (C12).
  const root = new Group();
  scene.add(root);
  const bottle = createBottle({ scale: 4 });
  const glass = new GlassMaterial({ samples: STUDIO_DEFAULTS.glass.samples });
  glass.color.set(STUDIO_DEFAULTS.glass.color);
  glass.setIOR(STUDIO_DEFAULTS.glass.ior);
  glass.setGlassParams({
    thickness: STUDIO_DEFAULTS.glass.thickness, thicknessMode: 'measured', dispersion: STUDIO_DEFAULTS.glass.dispersion,
    transmission: 1, internalBlur: 0, attenuationColor: new Color(STUDIO_DEFAULTS.glass.attenuationColor),
    attenuationDistance: STUDIO_DEFAULTS.glass.attenuationDistance, distortion: 0, distortionScale: 0.6, temporalDistortion: 0.2,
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

  const capMat = new MeshPhysicalNodeMaterial({ color: CAP_COLOR, metalness: 0.6, roughness: 0.28, clearcoat: 1, clearcoatRoughness: 0.05 });
  capMat.name = 'capsule';
  const cap = new Mesh(bottle.cap, capMat);
  cap.position.set(0, stage.socleTop, 0); cap.castShadow = true; cap.receiveShadow = true;
  root.add(cap);

  // Milieu composite (C10) : liquide sous la ligne de remplissage, mousse dorée, air dans le goulot.
  const M = STUDIO_DEFAULTS.medium;
  glass.setMedium({
    enabled: true, fillHeight: stage.socleTop + bottle.liquid.fillHeight, foamThickness: M.foamThickness,
    liquidColor: new Color(M.liquid), liquidDistance: M.liquidDistance,
    airColor: new Color(M.airColor), airDistance: M.airDistance,
    foamColor: new Color(M.foamColor), foamDensity: M.foam, foamAmbient: M.foamAmbient,
    iorLiquid: 1.34, iorAir: 1.02,
  });

  // Diffusion dans le liquide (C17) : la lumière du rétroéclairage entre par la base.
  const S = STUDIO_DEFAULTS.scatter;
  const applyScatterNow = (backlight: number): void => applyGlassScatter(glass.glass, {
    liquid: new Color('#ffffff').multiplyScalar(S.liquid),
    foam: new Color('#ffffff').multiplyScalar(S.foam),
    g: S.g,
    backlight: new Color(BACKLIGHT_RGB).multiplyScalar(backlight),
    baseY: stage.socleTop,
  });
  applyScatterNow(STUDIO_DEFAULTS.backlight);

  // Étiquette (C13) : marque inventée, face à l'azimut des plans de la chorégraphie.
  const decalTex: Texture = createLabelTexture();
  const labelU = (Math.atan2(0.95, 1.35) / (2 * Math.PI) + 1) % 1;
  const label = labelLayout(bottle.profile, bottle.metersPerV, { centreU: labelU, widthM: 0.3, heightM: 0.15, yBottom: 0.36 });
  glass.setDecal(decalTex, { layout: label, inkColor: new Color(...STUDIO_DEFAULTS.ink), relief: STUDIO_DEFAULTS.inkRelief, enabled: true });

  // Surface mouillée : givre et gouttes. Les coulures alimentent la flaque (C15).
  const wet = new WetGlass(renderer, glassMesh, { size: opts.wetSize ?? 1024, seed: opts.seed ?? 1234, wrapU: true });
  const W = STUDIO_DEFAULTS.wet;
  Object.assign(wet.params, {
    fogTarget: 0, frost: 0, condensation: W.condensation, evaporation: W.evaporation, rain: W.rain,
    nucleation: W.nucleation, lensDepth: W.lens, scale: W.scale,
    fogOpacity: STUDIO_DEFAULTS.fogOpacity, fogRoughness: STUDIO_DEFAULTS.fogRoughness,
  });
  wet.clear();
  wet.onDripEnd(() => stage.puddle.addDrip());
  glass.setSurface(wet.inputs);
  if (STUDIO_DEFAULTS.puddle > 0) stage.puddle.setVolume(STUDIO_DEFAULTS.puddle);

  // Bulles de CO₂ (C14) : repère de la bouteille, à sa base ; vues à travers le verre seulement.
  const bubbles = new Bubbles(bottle.profile, bottle.liquid.fillHeight, { scale: 4, environment: stage.environment });
  bubbles.mesh.position.set(0, stage.socleTop, 0);
  const box = stage.rectLights[0];
  if (box) bubbles.setLightDirection({ x: box.position.x, y: box.position.y - stage.socleTop, z: box.position.z });
  bubbles.setCO2(STUDIO_DEFAULTS.co2);
  root.add(bubbles.mesh);

  // Pipeline d'image (C16) : scène en MRT, réflexions d'écran, TRAA, profondeur de champ, bloom, AgX/ACES.
  const image = new ImagePipeline(renderer, scene, camera);
  image.configure({ ...STUDIO_DEFAULTS.image, ssr: opts.ssr ?? STUDIO_DEFAULTS.image.ssr });
  image.bloomStrength.value = STUDIO_DEFAULTS.bloom.strength;
  image.bloomThreshold.value = STUDIO_DEFAULTS.bloom.threshold;
  // Profondeur de champ : ouverture et transition modérées. À l'ouverture du lab (4) et à 1 à 2 m de la cible, le disque
  // de flou couvre toute l'image (mesuré : image plate).
  image.dofAperture.value = STUDIO_DEFAULTS.dof.aperture;
  image.dofFocalLength.value = STUDIO_DEFAULTS.dof.focalLength;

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
    stage, bottle, caustics, glass, glassMesh, wet, bubbles, key, image, scheduler, root, label, manager, group,
    setFrost(v) { wet.params.frost = Math.min(1, Math.max(0, v)); },
    setFog(v) { wet.params.fogTarget = Math.min(1, Math.max(0, v)); },
    setCO2(v) { bubbles.setCO2(v); },
    setBacklight(v) { stage.backlight.setIntensity(v); applyScatterNow(v); },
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
