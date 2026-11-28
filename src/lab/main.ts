import {
  WebGPURenderer, Scene, PerspectiveCamera, OrthographicCamera, Color, Mesh, Group, PMREMGenerator,
  MeshBasicNodeMaterial, MeshStandardNodeMaterial, MeshPhysicalNodeMaterial, SphereGeometry, BoxGeometry,
  TorusKnotGeometry, PlaneGeometry, CylinderGeometry, IcosahedronGeometry, DirectionalLight, AmbientLight,
  DoubleSide, FrontSide, BackSide, RenderTarget, HalfFloatType, DataUtils, Vector3, ACESFilmicToneMapping, AgXToneMapping, NeutralToneMapping,
  DataTexture, RGBAFormat, Vector2, type BufferGeometry, type Texture, type Object3D, type Camera, type Node,
} from 'three/webgpu';
import { GpuFrameTime, timestampOptions } from '../render/gpuFrameTime.js';
import {
  Fn, add, uv, vec2, vec3, vec4, float, floor, fract, mod, mix, step, smoothstep, length, max, normalize, uniform,
  texture, normalViewGeometry, faceDirection, mx_noise_vec3, positionWorld, time, sin,
} from 'three/tsl';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { GlassMaterial, BackdropManager, BACKDROP_ONLY_LAYER, applyGlassScatter, type GlassGroup, type GlassSamples } from '../glass/index.js';
import { Panel, type Control } from './ui.js';
import { DDGIVolume } from '../gi/DDGIVolume.js';
import { loadDragon, DRAGON_CREDIT } from './dragon.js';
import { FrameScheduler } from '../render/FrameScheduler.js';
import { createFreeCamera, FREE_CAMERA_HELP } from '../render/freeCamera.js';
import { installPCSS } from '../render/pcssShadow.js';
import { WetGlass } from '../surface/WetGlass.js';
import { Raycaster, Vector2 as V2 } from 'three/webgpu';
import { CausticsManager } from '../caustics/CausticsManager.js';
import { createBottle, type Bottle } from '../studio/bottle.js';
import { createStage, PUDDLE_MASK_SIZE } from '../studio/stage.js';
import { Bubbles } from '../studio/bubbles.js';
import { createLabelTexture, labelLayout, type LabelLayoutFull } from '../studio/label.js';
import { studioReflectionsFactory, studioReflectionsLimits } from '../render/scene-reflections.js';
import { advancedRendering, localRenderModes, changeRenderMode, takeRenderSnapshot } from '../render/render-mode.js';
import { ImagePipeline, IMAGE_FLAGS_OFF, type ImageFlags } from '../render/pipeline.js';

// ============================================================================ paramètres
type Mode = 'native' | 'split' | 'custom';
type SceneName = 'boule' | 'cube' | 'noeud' | 'plaque' | 'deux' | 'revelateur' | 'atelier' | 'dragon' | 'vitre' | 'bouteille';
type PresetName = 'clair' | 'demo' | 'depoli' | 'gel' | 'ambre';

interface Params {
  ior: number; thickness: number; dispersion: number; transmission: number; color: string;
  attenuationColor: string; attenuationDistance: number; attenuationInfinite: boolean;
  roughness: number; metalness: number; clearcoat: number; clearcoatRoughness: number;
  iridescence: number; iridescenceIOR: number; envMapIntensity: number; specularIntensity: number;
  internalBlur: number; samples: GlassSamples; distortion: number; distortionScale: number; temporalDistortion: number;
  backside: boolean; backsideThickness: number; backdropScale: number; backsideScale: number;
  nativeDoubleSide: boolean;
  captureMSAA: boolean;
  /** Absent = 'uniform' (les préréglages ne le fixent pas). */
  thicknessMode?: 'uniform' | 'measured';
}

const PRESETS: Record<PresetName, Params> = {
  clair: {
    ior: 1.5, thickness: 0.7, dispersion: 0.25, transmission: 1, color: '#ffffff',
    attenuationColor: '#e9f7f2', attenuationDistance: 3, attenuationInfinite: false,
    roughness: 0, metalness: 0, clearcoat: 0, clearcoatRoughness: 0, iridescence: 0, iridescenceIOR: 1.3,
    envMapIntensity: 1, specularIntensity: 1, internalBlur: 0, samples: 4, distortion: 0, distortionScale: 0.6,
    temporalDistortion: 0.2, backside: true, backsideThickness: 0.35, backdropScale: 0.75, backsideScale: 0.5,
    nativeDoubleSide: false, captureMSAA: false,
  },
  demo: {
    ior: 1.25, thickness: 2.2, dispersion: 6.5, transmission: 1, color: '#c9ffa1',
    attenuationColor: '#ffffff', attenuationDistance: 0.5, attenuationInfinite: true,
    roughness: 0, metalness: 0, clearcoat: 0.2, clearcoatRoughness: 0, iridescence: 0.45, iridescenceIOR: 1.14,
    envMapIntensity: 0.85, specularIntensity: 1, internalBlur: 0.47, samples: 8, distortion: 0, distortionScale: 0.3,
    temporalDistortion: 0.2, backside: true, backsideThickness: 1.5, backdropScale: 0.75, backsideScale: 0.5,
    nativeDoubleSide: false, captureMSAA: false,
  },
  depoli: {
    ior: 1.5, thickness: 0.8, dispersion: 0.4, transmission: 1, color: '#ffffff',
    attenuationColor: '#dde7f7', attenuationDistance: 3, attenuationInfinite: false,
    roughness: 0.35, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.04, iridescence: 0, iridescenceIOR: 1.3,
    envMapIntensity: 1, specularIntensity: 1, internalBlur: 0.12, samples: 8, distortion: 0, distortionScale: 0.6,
    temporalDistortion: 0.2, backside: true, backsideThickness: 0.4, backdropScale: 0.75, backsideScale: 0.5,
    nativeDoubleSide: false, captureMSAA: false,
  },
  // Ambre : la teinte vient du volume (Beer-Lambert), pas de la surface — les griffes fines restent claires.
  ambre: {
    ior: 1.5, thickness: 0.6, dispersion: 0.4, transmission: 1, color: '#ffffff',
    attenuationColor: '#f2a530', attenuationDistance: 0.45, attenuationInfinite: false,
    roughness: 0, metalness: 0, clearcoat: 0, clearcoatRoughness: 0, iridescence: 0, iridescenceIOR: 1.3,
    envMapIntensity: 1, specularIntensity: 1, internalBlur: 0, samples: 4, distortion: 0, distortionScale: 0.6,
    temporalDistortion: 0.2, backside: true, backsideThickness: 0.3, backdropScale: 0.75, backsideScale: 0.5,
    nativeDoubleSide: false, captureMSAA: false,
  },
  gel: {
    ior: 1.33, thickness: 1.4, dispersion: 1.5, transmission: 1, color: '#c4f1ff',
    attenuationColor: '#7cc8e6', attenuationDistance: 2.4, attenuationInfinite: false,
    roughness: 0.04, metalness: 0, clearcoat: 0.3, clearcoatRoughness: 0.1, iridescence: 0.15, iridescenceIOR: 1.3,
    envMapIntensity: 1, specularIntensity: 1, internalBlur: 0.15, samples: 8, distortion: 0.18, distortionScale: 1.2,
    temporalDistortion: 0.25, backside: true, backsideThickness: 0.8, backdropScale: 0.75, backsideScale: 0.5,
    nativeDoubleSide: false, captureMSAA: false,
  },
};

const SCENES: readonly { value: SceneName; label: string }[] = [
  { value: 'boule', label: 'Boule' }, { value: 'cube', label: 'Cube' }, { value: 'noeud', label: 'Nœud' },
  { value: 'plaque', label: 'Plaque' }, { value: 'deux', label: 'Deux volumes' }, { value: 'revelateur', label: 'Révélateur' },
  { value: 'atelier', label: 'Atelier (GI)' }, { value: 'dragon', label: 'Dragon' }, { value: 'vitre', label: 'Vitre (buée)' },
  { value: 'bouteille', label: 'Bouteille (studio)' },
];

const qs0 = new URLSearchParams(location.search);
const state = {
  mode: (qs0.get('mode') as Mode | null) ?? 'split',
  scene: 'boule' as SceneName,
  preset: 'clair' as PresetName,
  split: 0.5,
  autoRotate: false,
  thumbs: false,
  caustics: true,
  causticsDispersion: true,
  causticsSoftness: 0.27,
  causticsAccumulate: true,
  gi: qs0.get('gi') !== 'off',
  shadows: qs0.get('shadows') !== 'off',
  // Surface mouillée (buée, gouttes) : objets avec UV seulement.
  // frost : givre (C12), 0 = surface absente sur la bouteille comme ailleurs (graphe et rendu inchangés).
  wet: { on: qs0.get('wet') === '1', fog: 0.75, condensation: 0.5, evaporation: 0.15, rain: 0, nucleation: 2.5, lens: 0.25, scale: 2.5, wipeMode: false, auto: true, frost: 0 },
  sunAngle: 0.27,
  forceAll: false,
  giBounce: true,
  giSpecOcc: true,
  lightAz: -37,
  lightEl: 50,
  /** Décor « studio » : intensité de l'environnement (boîtes), rétroéclairage (× référence), couleur du cyclorama. */
  studio: { env: 1, backlight: 1, background: '#b67971' },
  /**
   * Milieu composite de la bouteille (C10), actif dans la scène « bouteille ». fill : hauteur du liquide au-dessus de
   * la base du verre (m) ; null = hauteur de C9 (`bottle.liquid.fillHeight`, 0,66 m, dans l'épaule).
   */
  // Valeurs : liquide #3a0a06 sur 0,45 m. Le ticket donne 0,06 m, qui rend le corps noir (couleur linéaire) ; 0,8 m
  // donne un centre/bord de 0,60 en T46 (seuil 0,5) ; 0,45 m donne 0,43. Mousse #ffa124 : #ffc45a, en linéaire puis
  // tone mapping ACES, donne une bande crème plutôt que dorée. Densité 12 /m, lueur ambiante 0,8.
  medium: { on: true, fill: null as number | null, liquid: '#3a0a06', liquidDistance: 0.45, airColor: '#e6f2ea', airDistance: 2, foamColor: '#ffa124', foam: 12, foamThickness: 0.025, foamAmbient: 0.8 },
  /**
   * Diffusion dans le liquide (C17), scène « bouteille » avec le milieu : σs (1/m) du liquide et de la bande de mousse,
   * couleurs, phase de Henyey-Greenstein g. La source est le rétroéclairage du studio (0 hors scène « bouteille »).
   */
  scatter: { liquid: 2.5, liquidColor: '#ffffff', foam: 2000, foamColor: '#ffffff', g: 0.6 },
  /** Bulles de CO₂ (C14), scène « bouteille » : 0 = aucune bulle (défaut, rendu inchangé). */
  bubbles: { co2: 0 },
  /**
   * Étiquette (C13), scène « bouteille » : marque inventée imprimée sur le corps, encre opaque, sous la condensation.
   * relief : relief de l'encre (mm). Décalque absent quand `on` est faux (graphe sans nœud du décalque).
   */
  decal: { on: true, ink: '#ffffff', relief: 0.05 },
  /**
   * Pipeline d'image (C16) : coupé par défaut (rendu direct, graphe inchangé). Étages : SSR (métaux), TRAA, profondeur
   * de champ, bloom ; tone mapping appliqué au rendu direct et au pipeline. jitter : compensation du décalage TRAA
   * dans le verre (false = décalage forcé à 0, pour la mesure de T58).
   */
  image: {
    on: false, ssr: false, traa: true, jitter: true, dof: false, bloom: false,
    bloomStrength: 0.35, bloomThreshold: 0.9, dofAuto: true, dofFocus: 5, dofAperture: 4, tone: 'aces' as 'aces' | 'agx' | 'neutral',
  },
  debugView: 0,
  P: structuredClone(PRESETS.clair),
};

// ============================================================================ renderer
const viewport = document.getElementById('viewport') as HTMLElement;
const canvasHost = document.getElementById('canvas-host') as HTMLElement;
const status = document.getElementById('status') as HTMLElement;

function fail(msg: string): never {
  status.hidden = false;
  status.textContent = msg;
  throw new Error(msg);
}

if (!('gpu' in navigator)) fail('WebGPU n’est pas disponible dans ce navigateur. Ce banc vise WebGPU uniquement (pas de repli WebGL) : ouvrez-le dans Chrome, Edge ou Safari récent.');

const query = new URLSearchParams(location.search);
const renderSnapshot = takeRenderSnapshot();
if (renderSnapshot?.state) Object.assign(state, renderSnapshot.state);
if (advancedRendering) { state.image.on = true; state.image.ssr = true; if (state.mode === 'split') state.mode = 'custom'; }
// antialias : MSAA du canvas (défaut). ?aa=off : canvas sans MSAA (le pipeline d'image n'en a pas besoin : sa passe
// de scène est une cible sans MSAA ; le MSAA du canvas ne sert qu'au dernier quad).
const aaOn = !advancedRendering && query.get('aa') !== 'off';
const renderer = new WebGPURenderer({ antialias: aaOn, ...timestampOptions(!query.has('nots')),
  requiredLimits: advancedRendering ? studioReflectionsLimits : undefined });
try { await renderer.init(); } catch (e) { fail(`Initialisation WebGPU impossible : ${(e as Error).message}`); }
if (!(renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend) fail('Le renderer est retombé sur WebGL. Ce banc exige le backend WebGPU.');
renderer.toneMapping = ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
canvasHost.append(renderer.domElement);

const scene = new Scene();
scene.background = new Color(0x1d1f24);
const camera = new PerspectiveCamera(30, 1, 0.1, 100);
camera.position.set(2.5, 1.75, 4.3);
const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 1.05, 0);
controls.enableDamping = true;
controls.minDistance = 2.5; controls.maxDistance = 14;
controls.maxPolarAngle = Math.PI * 0.49;
controls.update();
// Caméra libre (src/render/freeCamera.ts, ?vue=libre) : en mode essuyage, le glisser essuie au lieu d'orienter le regard.
const free = createFreeCamera({ camera, controls, canLook: () => !state.wet.wipeMode });
free.active = query.get('vue') === 'libre';
/** Orbite active : ni caméra libre, ni essuyage. */
const orbitOn = (): boolean => !free.active && !state.wet.wipeMode;

const pmrem = new PMREMGenerator(renderer);
const studioEnv = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environment = studioEnv;
scene.environmentIntensity = 0.6;

const key = new DirectionalLight(0xfff4e6, 3.4); // soleil légèrement chaud, dominant face à l'environnement
key.position.set(-3, 6, 4);
scene.add(key);
// Ombres du soleil : shadow map natif, mis à jour par l'ordonnanceur (pas à chaque frame). Le verre ne projette
// pas d'ombre : son ombre et sa lumière viennent de la carte de caustiques (E < 1 = ombre, E > 1 = caustique).
renderer.shadowMap.enabled = true;
key.castShadow = true;
key.shadow.autoUpdate = false;
key.shadow.mapSize.set(2048, 2048);
key.shadow.camera.left = -3.2; key.shadow.camera.right = 3.2; key.shadow.camera.top = 3.2; key.shadow.camera.bottom = -3.2;
key.shadow.camera.near = 1; key.shadow.camera.far = 20;
key.shadow.bias = -0.0005; key.shadow.normalBias = 0.02;
// Ombres douces : pénombre dérivée de la taille angulaire du soleil (partagée avec les caustiques douces).
const pcss = installPCSS(key, { halfAngleDeg: 0.27 });
const ambient = new AmbientLight(0xffffff, 0.0); // toujours présent : garantit hasLights même en scène de test
scene.add(ambient);

const manager = new BackdropManager(renderer);
// Pipeline d'image (C16) : passe de scène MRT, SSR, TRAA, DoF, bloom, tone mapping (voir src/render/pipeline.ts).
const image = new ImagePipeline(renderer, scene, camera);
/** Étages demandés par le panneau (ou l'API de test). */
function imageFlags(): ImageFlags {
  const f = state.image;
  return { ...IMAGE_FLAGS_OFF, ssr: f.ssr, traa: f.traa, dof: f.dof, bloom: f.bloom };
}
/**
 * Pipeline demandé et possible. Le pipeline exige le MSAA du canevas coupé (TRAA, copies de profondeur) : avec le
 * MSAA (défaut), l'interrupteur est désactivé dans le panneau et le rendu reste direct.
 */
function imageWanted(): boolean { return state.image.on && !aaOn; }
/** Tone mapping du renderer : pour le rendu direct comme pour le pipeline (lu à la construction du pipeline). */
function applyTone(): void {
  renderer.toneMapping = state.image.tone === 'agx' ? AgXToneMapping : state.image.tone === 'neutral' ? NeutralToneMapping : ACESFilmicToneMapping;
}
/** Mise au point : distance caméra → cible de l'orbite (auto), ou valeur réglée. Appelée avant chaque rendu pipeline. */
function updateDofFocus(): void {
  if (state.image.dofAuto) state.image.dofFocus = camera.position.distanceTo(controls.target);
  image.dofFocus.value = state.image.dofFocus;
}
/** Paramètres numériques du pipeline (uniforms : aucune recompilation). */
function applyImageParams(): void {
  image.bloomStrength.value = state.image.bloomStrength;
  image.bloomThreshold.value = state.image.bloomThreshold;
  image.dofFocus.value = state.image.dofFocus;
  image.dofAperture.value = state.image.dofAperture;
  image.jitter = state.image.jitter;
}
const caustics =new CausticsManager(renderer, { extent: 2.6, center: new Vector3(0, 0.5, 0) });
// GI : volume de sondes sur la zone utile du décor (le mur du fond et le sol au-delà restent couverts par le bord).
const gi = new DDGIVolume(renderer, {
  ...(query.get('gi') === 'low' ? { spacing: 1.0, rays: 48 } : {}),
  ...(query.has('gis') ? { spacing: Number(query.get('gis')) } : {}),
  ...(query.has('gir') ? { rays: Number(query.get('gir')) } : {}),
});

/** Meshes opaques tracés par la GI : tout sauf le verre, les ombres factices et les calques hors vue principale. */
function giMeshes(): Mesh[] {
  const glass = new Set<Object3D>(objects.flatMap((o) => [o.native, o.custom]));
  const out: Mesh[] = [];
  // traverseVisible : le décor « studio » (caché hors de sa scène) ne doit pas entrer dans le BVH des autres scènes.
  scene.traverseVisible((o) => {
    const m = o as Mesh;
    if (!m.isMesh || glass.has(m) || m.userData.contactShadow || m.userData.noGI || !m.layers.isEnabled(0)) return;
    out.push(m);
  });
  return out;
}

/** GI active : préférence du panneau, sauf dans le décor studio (scène « bouteille ») où elle est coupée. */
function giActive(): boolean { return state.gi && !studioShown; }

function updateGI(): void {
  gi.enabled = giActive();
  gi.enabledU.value = giActive() ? 1 : 0;
  gi.bounceU.value = state.giBounce ? 1 : 0;
  gi.specOccU.value = state.giSpecOcc ? 1 : 0;
  if (giActive()) gi.update(scene, key);
}

/** Lumière principale en coordonnées sphériques (azimut, élévation en degrés). */
function applyLight(): void {
  const el = state.lightEl * Math.PI / 180, az = state.lightAz * Math.PI / 180;
  key.position.set(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)).multiplyScalar(8);
}

/**
 * Scène « studio » : le soleil du lab est remplacé par une DirectionalLight faible alignée sur la boîte de gauche
 * (elle sert aussi de source aux caustiques). Restaure le soleil du lab à la sortie.
 */
// Direction de la boîte gauche (centre (−2 ; 1,1 ; −0,4)) depuis le centre de la bouteille : az = atan2(x, z), el = atan(y / d).
const STUDIO_KEY = { az: -101, el: 28, intensity: 1.0 };
let sunBeforeStudio: { az: number; el: number; intensity: number } | null = null;
/** Vrai quand le décor « studio » est affiché (décor du lab masqué, environnement studio). */
let studioShown = false;
/** Environnement de la scène courante : celui du studio dans le décor studio, sinon celui du lab. */
function labEnvironment(): Texture { return studioShown ? stage.environment : studioEnv; }
function setStudioLighting(on: boolean): void {
  if (on && !sunBeforeStudio) {
    sunBeforeStudio = { az: state.lightAz, el: state.lightEl, intensity: key.intensity };
    state.lightAz = STUDIO_KEY.az; state.lightEl = STUDIO_KEY.el; applyLight();
    key.intensity = STUDIO_KEY.intensity;
  } else if (!on && sunBeforeStudio) {
    state.lightAz = sunBeforeStudio.az; state.lightEl = sunBeforeStudio.el; applyLight();
    key.intensity = sunBeforeStudio.intensity;
    sunBeforeStudio = null;
  }
}

function updateCaustics(): void {
  caustics.enabled = state.caustics;
  caustics.options.dispersion = state.causticsDispersion;
  caustics.options.softness = state.causticsSoftness;
  caustics.options.accumulate = state.causticsAccumulate;
  caustics.update(scene, key, objects.flatMap((o) => [o.native, o.custom]));
}

// ============================================================================ studio (scène « bouteille », caché ailleurs)
const stage = createStage(renderer, { backlightRadius: 0.10, objectHeight: 1.0, background: state.studio.background });
stage.group.visible = false;
stage.backlight.setIntensity(state.studio.backlight);
// Caustiques + lueur de la flaque (C15). Le nœud récepteur est un vec3 : (E − 1) × diffus direct.
stage.materials.socle.emissiveNode = add(caustics.receiverNode() as Node<'vec3'>, stage.puddle.glow);
stage.materials.cyclorama.emissiveNode = caustics.receiverNode();
gi.applyTo(stage.materials.socle);
gi.applyTo(stage.materials.cyclorama);

// ============================================================================ décor (asymétrique)
const decor = new Group();
scene.add(decor);
// Après le décor : certains tests cherchent « le premier groupe à plusieurs enfants » parmi les enfants de la scène.
scene.add(stage.group);
{
  // Mur : damier + grille fine + repères colorés distincts (gauche rouge, droite bleu, haut jaune, bas vert)
  const wallMat = new MeshBasicNodeMaterial();
  wallMat.colorNode = Fn(() => {
    const p = uv().mul(vec2(20.0, 10.0));
    const c = mod(floor(p.x).add(floor(p.y)), 2.0);
    const base = mix(vec3(0.62, 0.6, 0.56), vec3(0.11, 0.115, 0.13), c).toVar();
    const f = fract(p.mul(4.0));
    const line = step(0.92, max(f.x, f.y));
    base.assign(mix(base, base.mul(0.55), line.mul(0.6)));
    const u = uv();
    base.assign(mix(base, vec3(0.75, 0.08, 0.05), step(u.x, 0.1)));
    base.assign(mix(base, vec3(0.03, 0.18, 0.8), step(0.9, u.x)));
    base.assign(mix(base, vec3(0.9, 0.62, 0.05), step(0.88, u.y).mul(step(0.3, u.x)).mul(step(u.x, 0.7))));
    const disk = smoothstep(0.075, 0.07, length(u.sub(vec2(0.62, 0.3)).mul(vec2(1.75, 1.0))));
    base.assign(mix(base, vec3(0.05, 0.55, 0.18), disk));
    // Bande de texte fictive (traits fins) pour juger la netteté de la réfraction
    const t = uv().mul(vec2(140.0, 8.0));
    const glyph = step(0.55, fract(t.x.mul(0.37).add(sin(floor(t.x).mul(12.9898)).mul(43758.5)))).mul(step(0.45, fract(t.y)).mul(step(fract(t.y), 0.62)));
    const band = step(0.42, u.y).mul(step(u.y, 0.5)).mul(step(0.18, u.x)).mul(step(u.x, 0.82));
    base.assign(mix(base, vec3(0.92, 0.92, 0.9), glyph.mul(band)));
    return base;
  })();
  const wall = new Mesh(new PlaneGeometry(20, 10), wallMat);
  wall.position.set(0, 4.2, -3.4);
  decor.add(wall);

  const floorMat = new MeshStandardNodeMaterial({ roughness: 0.85, metalness: 0 });
  floorMat.emissiveNode = caustics.receiverNode();
  gi.applyTo(floorMat);
  floorMat.colorNode = Fn(() => {
    const p = uv().mul(20.0);
    const c = mod(floor(p.x).add(floor(p.y)), 2.0);
    return mix(vec3(0.34, 0.33, 0.31), vec3(0.17, 0.17, 0.18), c);
  })();
  const floorMesh = new Mesh(new PlaneGeometry(20, 20), floorMat);
  floorMesh.receiveShadow = true;
  floorMesh.rotation.x = -Math.PI / 2;
  decor.add(floorMesh);
}

// Ombre de contact (décor, donc présente dans les captures)
function contactShadow(radius: number, x = 0, z = 0): Mesh {
  const m = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
  m.colorNode = vec3(0.0);
  m.opacityNode = smoothstep(0.5, 0.0, length(uv().sub(0.5))).pow(1.6).mul(0.75);
  const s = new Mesh(new PlaneGeometry(radius * 2, radius * 2), m);
  s.rotation.x = -Math.PI / 2; s.position.set(x, 0.003, z);
  s.userData.contactShadow = true;
  return s;
}

// ============================================================================ matériaux
const nativeDistortion = uniform(0);
const nativeDistScale = uniform(0.6);
const nativeDistSpeed = uniform(0.2);

function makeNativeMaterial(): MeshPhysicalNodeMaterial {
  const m = new MeshPhysicalNodeMaterial({ transmission: 1 });
  m.name = 'natif';
  // Distorsion native via normalNode (espace vue), pour l'étape 0 : perturbe aussi les réflexions.
  m.normalNode = Fn(() => {
    const p = positionWorld.mul(nativeDistScale).add(vec3(0.0, time.mul(nativeDistSpeed), 0.0));
    return normalize(normalViewGeometry.mul(faceDirection).add(mx_noise_vec3(p).mul(nativeDistortion)));
  })();
  return m;
}

interface GlassObj { native: Mesh; custom: Mesh; group: GlassGroup; tint: string | null; wet: WetGlass | null }
const objRoot = new Group();
scene.add(objRoot);
let objects: GlassObj[] = [];
const disposables: { dispose(): void }[] = [];

function applyParams(): void {
  const P = state.P;
  for (const o of objects) {
    const n = o.native.material as MeshPhysicalNodeMaterial;
    const g = o.custom.material as GlassMaterial;
    const tint = o.tint ?? P.color;
    for (const m of [n, g]) {
      m.color.set(tint);
      m.roughness = P.roughness; m.metalness = P.metalness;
      m.clearcoat = P.clearcoat; m.clearcoatRoughness = P.clearcoatRoughness;
      m.iridescence = P.iridescence; m.iridescenceIOR = P.iridescenceIOR;
      m.envMapIntensity = P.envMapIntensity; m.specularIntensity = P.specularIntensity;
    }
    n.ior = P.ior; n.thickness = P.thickness; n.dispersion = P.dispersion; n.transmission = P.transmission;
    n.attenuationColor.set(P.attenuationColor);
    n.attenuationDistance = P.attenuationInfinite ? Infinity : P.attenuationDistance;
    const side = P.nativeDoubleSide ? DoubleSide : FrontSide;
    if (n.side !== side) { n.side = side; n.needsUpdate = true; }

    g.setIOR(P.ior);
    g.setGlassParams({
      thickness: P.thickness, thicknessMode: P.thicknessMode ?? 'uniform', dispersion: P.dispersion, transmission: P.transmission, internalBlur: P.internalBlur,
      attenuationColor: new Color(P.attenuationColor),
      attenuationDistance: P.attenuationInfinite ? Infinity : P.attenuationDistance,
      distortion: P.distortion, distortionScale: P.distortionScale, temporalDistortion: P.temporalDistortion,
    });
    g.samples = P.samples;
    manager.setGroupOptions(o.group, {
      backside: P.backside, backsideThickness: P.backsideThickness,
      backdropResolutionScale: P.backdropScale, backsideResolutionScale: P.backsideScale,
    });
    g.glass.debugView.value = state.debugView;
  }
  nativeDistortion.value = P.distortion; nativeDistScale.value = P.distortionScale; nativeDistSpeed.value = P.temporalDistortion;
}

function addGlass(geo: BufferGeometry, place: (o: Object3D) => void, tint: string | null = null): GlassObj {
  const native = new Mesh(geo, makeNativeMaterial());
  const custom = new Mesh(geo, new GlassMaterial({ samples: state.P.samples }));
  custom.name = 'glass';
  native.name = 'native';
  place(native); place(custom);
  objRoot.add(native, custom);
  const group = manager.addGroup(custom, { captureSamples: state.P.captureMSAA ? 4 : 1 });
  caustics.addSource(custom);
  const o: GlassObj = { native, custom, group, tint, wet: null };
  objects.push(o);
  return o;
}

function clearScene(): void {
  for (const o of objects) {
    manager.removeGroup(o.group);
    caustics.removeSource(o.custom);
    (o.native.material as MeshPhysicalNodeMaterial).dispose();
    (o.custom.material as GlassMaterial).dispose();
    o.wet?.dispose();
  }
  objects = [];
  for (const d of disposables) d.dispose();
  disposables.length = 0;
  bubbles?.dispose();
  bubbles = null;
  decalTex = null;
  decalLayout = null;
  objRoot.clear();
}

function pedestal(r = 1.15, h = 0.18): void {
  const geo = new CylinderGeometry(r, r * 1.04, h, 96);
  const mat = new MeshStandardNodeMaterial({ color: 0x9a968e, roughness: 0.6, metalness: 0.0 }); // pierre claire : reçoit les caustiques
  mat.emissiveNode = caustics.receiverNode();
  gi.applyTo(mat);
  const m = new Mesh(geo, mat); m.position.y = h / 2; m.castShadow = true; m.receiveShadow = true;
  objRoot.add(m); disposables.push(geo, mat);
}

// Dragon : chargé à la demande (2 Mo), géométrie gardée en cache (jamais libérée avec la scène).
const DRAGON_URL = (document.querySelector('meta[name="dragon-url"]') as HTMLMetaElement | null)?.content ?? 'dragon.bin';
let dragonGeo: BufferGeometry | null = null;
let dragonError: string | null = null;

const footEl = document.querySelector('.panel-foot') as HTMLElement | null;
const footDefault = footEl?.textContent ?? '';

/** Crée/attache (ou détache) la surface mouillée des verres qui ont des UV. Recompile le verre si l'état change. */
/** Surface active : « Surface mouillée » ou givre non nul (C12). */
function wetActive(): boolean { return state.wet.on || state.wet.frost > 0; }

function applyWet(): void {
  const W = state.wet;
  for (const o of objects) {
    const mat = o.custom.material as GlassMaterial;
    if (wetActive() && o.custom.geometry.attributes.uv) {
      const fresh = !o.wet;
      o.wet ??= new WetGlass(renderer, o.custom, { size: query.has('noloop') ? 512 : 1024, seed: 1234 + objects.indexOf(o), wrapU: o.custom.userData.wrapU === true });
      Object.assign(o.wet.params, { fogTarget: W.fog, condensation: W.condensation, evaporation: W.evaporation, rain: W.rain, nucleation: W.nucleation, lensDepth: W.lens, scale: W.scale, frost: W.frost });
      if (fresh) o.wet.clear();   // état initial (givre : couverture de 0,9 × givre)
      // Flaque (C15) : chaque coulure qui sort par le bas du verre alimente la flaque du socle (bouteille seulement).
      if (fresh && o.custom.userData.wrapU === true) o.wet.onDripEnd(() => dripToPuddle());
      mat.setSurface(o.wet.inputs);
    } else mat.setSurface(null);
  }
}

let wetClock = performance.now();
function updateWet(): void {
  const now = performance.now(), dt = Math.min((now - wetClock) / 1000, 1 / 20);
  wetClock = now;
  if (!wetActive() || !state.wet.auto) return;
  for (const o of objects) if (o.wet && !o.wet.idle) { o.wet.setLight(key.position); o.wet.update(dt); }
}

/** Une coulure est arrivée en bas du verre : même chemin pour l'abonnement `onDripEnd` et pour l'API de test (C15). */
function dripToPuddle(): void { stage.puddle.addDrip(); }

let puddleClock = performance.now();
/** Flaque (C15) : séchage par temps réel (dt borné), dans la boucle seulement (les rendus de test restent déterministes). */
function updatePuddle(): void {
  const now = performance.now(), dt = Math.min((now - puddleClock) / 1000, 1 / 20);
  puddleClock = now;
  stage.puddle.update(dt);
}

let bubblesClock = performance.now();
/** Bulles de CO₂ (C14) : avance par temps réel (dt borné). Sans effet à CO₂ = 0. */
function updateBubbles(): void {
  const now = performance.now(), dt = Math.min((now - bubblesClock) / 1000, 1 / 20);
  bubblesClock = now;
  if (!bubbles) return;
  if (bubbles.environment !== stage.environment) bubbles.setEnvironment(stage.environment);
  // Fondu par taille apparente : pixels par mètre à distance 1, d'après la hauteur réelle du tampon.
  const buf = renderer.getDrawingBufferSize(new Vector2());
  bubbles.setView(camera.position, buf.y / (2 * Math.tan((camera.fov * Math.PI) / 360)));
  bubbles.update(dt);
}

/** Bouteille de la scène « bouteille » (géométrie et paramètres, pour les tests). */
let bottle: Bottle | null = null;
/** Bulles de CO₂ de la scène « bouteille » (C14) : null ailleurs. */
let bubbles: Bubbles | null = null;
/** Étiquette de la scène « bouteille » (C13) : texture d'encre et rectangle en UV ; null ailleurs. */
let decalTex: Texture | null = null;
let decalLayout: LabelLayoutFull | null = null;

/**
 * Étiquette (C13) sur le verre de la scène « bouteille ». Posée (graphe avec décalque) quand `state.decal.on` ;
 * retirée sinon (graphe sans nœud du décalque, rendu v2.6). Ailleurs : null.
 */
function applyDecal(): void {
  const on = state.decal.on && bottle !== null && decalTex !== null && decalLayout !== null;
  for (const o of objects) {
    const mat = o.custom.material as GlassMaterial;
    mat.setDecal(on ? decalTex! : null, on ? { layout: decalLayout!, inkColor: state.decal.ink, relief: state.decal.relief, enabled: true } : null);
  }
}
/** Épaisseur choisie avant la scène « bouteille » (forcée en mesurée là-bas, restaurée en en sortant). */
let thicknessBeforeBottle: { value: Params['thicknessMode'] } | null = null;

/**
 * Milieu composite (C10) appliqué à tous les verres. Actif seulement quand la bouteille existe (scène « bouteille »,
 * réglage « on ») ; ailleurs `enabled: false` : le rendu est celui de v2.6. Hauteur du liquide : y MONDE, donc
 * décalée de la base du verre (socleTop).
 */
function applyMedium(): void {
  const M = state.medium;
  const fill = M.fill ?? bottle?.liquid.fillHeight ?? 0;
  for (const o of objects) {
    (o.custom.material as GlassMaterial).setMedium({
      enabled: M.on && bottle !== null,
      fillHeight: stage.socleTop + fill,
      foamThickness: M.foamThickness,
      liquidColor: new Color(M.liquid), liquidDistance: M.liquidDistance,
      airColor: new Color(M.airColor), airDistance: M.airDistance,
      foamColor: new Color(M.foamColor), foamDensity: M.foam, foamAmbient: M.foamAmbient,
      iorLiquid: 1.34, iorAir: 1.02,
    });
  }
  // Niveau du liquide en repère de la bouteille (les bulles n'ont pas le décalage du socle).
  bubbles?.setFillHeight(fill);
  applyScatter();
}

/** Radiance du disque de rétroéclairage du studio : même couleur que `BACKLIGHT_COLOR` de src/studio/stage.ts (#ffd7a0). */
const BACKLIGHT_RGB = 0xffd7a0;

/**
 * Diffusion (C17) : la lumière du rétroéclairage entre par la base du verre et diffuse dans le liquide, la mousse s'allume.
 * Source = intensité du rétroéclairage du studio (`stage.backlight`) ; 0 hors scène « bouteille » (`bottle` null).
 */
function applyScatter(): void {
  const S = state.scatter;
  const backlight = new Color(BACKLIGHT_RGB).multiplyScalar(bottle ? stage.backlight.intensity : 0);
  for (const o of objects) {
    applyGlassScatter((o.custom.material as GlassMaterial).glass, {
      liquid: new Color(S.liquidColor).multiplyScalar(S.liquid),
      foam: new Color(S.foamColor).multiplyScalar(S.foam),
      g: S.g,
      backlight,
      baseY: stage.socleTop,
    });
  }
}

function buildScene(name: SceneName): void {
  if (footEl) footEl.textContent = name === 'dragon' ? DRAGON_CREDIT : footDefault;
  clearScene();
  bottle = null;
  if (thicknessBeforeBottle) { state.P.thicknessMode = thicknessBeforeBottle.value; thicknessBeforeBottle = null; }
  // Décor et environnement ne changent qu'à l'entrée/sortie de la scène « bouteille » (studio) : sinon l'état posé
  // par les outils de debug (p. ex. debugScene) serait écrasé à chaque changement de scène.
  const inStudio = name === 'bouteille';
  if (inStudio !== studioShown) {
    studioShown = inStudio;
    decor.visible = !inStudio;
    stage.group.visible = inStudio;
    scene.environment = inStudio ? stage.environment : studioEnv;
    scene.environmentIntensity = inStudio ? state.studio.env : 0.6;
  }
  setStudioLighting(inStudio);
  const keep = (g: BufferGeometry) => { disposables.push(g); return g; };
  switch (name) {
    case 'boule': {
      pedestal();
      addGlass(keep(new SphereGeometry(0.85, 128, 96)), (o) => o.position.set(0, 1.03, 0));
      break;
    }
    case 'cube': {
      pedestal();
      addGlass(keep(new RoundedBoxGeometry(1.3, 1.3, 1.3, 8, 0.12)), (o) => { o.position.set(0, 1.05, 0); o.rotation.set(0.35, 0.65, 0.1); });
      break;
    }
    case 'noeud': {
      pedestal();
      addGlass(keep(new TorusKnotGeometry(0.55, 0.2, 320, 48)), (o) => { o.position.set(0, 1.12, 0); o.rotation.set(0.2, 0.3, 0); });
      break;
    }
    case 'plaque': {
      objRoot.add(contactShadow(1.4, 0, 0.2));
      addGlass(keep(new RoundedBoxGeometry(2.2, 1.5, 0.14, 4, 0.04)), (o) => { o.position.set(0, 0.76, 0.2); o.rotation.set(0, -0.35, 0); });
      break;
    }
    case 'vitre': {
      // Vitre face à la caméra : buée, gouttes de condensation qui coulent, essuyage à la souris.
      objRoot.add(contactShadow(1.3, 0, 0.3));
      addGlass(keep(new RoundedBoxGeometry(2.0, 1.5, 0.06, 4, 0.02)), (o) => { o.position.set(0, 0.76, 0.3); o.rotation.set(0, 0.52, 0); });
      camera.position.set(1.2, 1.0, 2.6); controls.target.set(0, 0.8, 0.3); controls.update();
      break;
    }
    case 'deux': {
      objRoot.add(contactShadow(0.9, -0.9, 0), contactShadow(0.9, 0.9, 0));
      const geo = keep(new SphereGeometry(0.62, 96, 64));
      addGlass(geo, (o) => o.position.set(-0.9, 0.64, 0), '#ffc46b');
      addGlass(geo, (o) => o.position.set(0.9, 0.64, 0), '#7fe0ff');
      break;
    }
    case 'atelier': {
      // Coin d'atelier : panneau orangé à droite (face intérieure au soleil) et panneau blanc au fond.
      // Lumière qui rebondit (sol → socle, orange → sol) : ce que la GI ajoute à l'IBL.
      pedestal();
      const panelBox = (w: number, h2: number, d: number, color: number, x: number, y: number, z: number, ry: number) => {
        const geo = keep(new BoxGeometry(w, h2, d));
        const mat = new MeshStandardNodeMaterial({ color, roughness: 0.85, metalness: 0 });
        mat.emissiveNode = caustics.receiverNode();
        gi.applyTo(mat);
        disposables.push(mat);
        const m = new Mesh(geo, mat); m.position.set(x, y, z); m.rotation.y = ry; m.castShadow = true; m.receiveShadow = true;
        objRoot.add(m);
      };
      panelBox(0.08, 1.7, 2.6, 0xe0662a, 1.75, 0.85, -0.2, 0.25);
      panelBox(3.4, 2.0, 0.08, 0xdedad2, -0.2, 1.0, -1.55, 0);
      addGlass(keep(new TorusKnotGeometry(0.55, 0.2, 320, 48)), (o) => { o.position.set(0, 1.12, 0); o.rotation.set(0.2, 0.3, 0); });
      break;
    }
    case 'dragon': {
      pedestal();
      if (dragonGeo) {
        addGlass(dragonGeo, (o) => { o.position.set(0, 0.18, 0); o.rotation.set(0, 0.42, 0); });
      } else if (!dragonError) {
        loadDragon(DRAGON_URL).then((g) => { dragonGeo = g; if (state.scene === 'dragon') buildScene('dragon'); })
          .catch((e: Error) => { dragonError = e.message; status.hidden = false; status.textContent = `Dragon indisponible : ${e.message}`; });
      }
      break;
    }
    case 'bouteille': {
      // Bouteille (C9) posée sur le socle du studio (base à socleTop, hauteur 1 m). Volume plein : épaisseur mesurée.
      stage.puddle.clear();   // flaque (C15) : repart de zéro à chaque construction de la scène
      thicknessBeforeBottle = { value: state.P.thicknessMode };
      state.P.thicknessMode = 'measured';
      const b = createBottle({ scale: 4 });
      bottle = b;
      const glassObj = addGlass(keep(b.glass), (o) => o.position.set(0, stage.socleTop, 0));
      glassObj.custom.userData.wrapU = true;   // couture en u : surface mouillée périodique (C12)
      const capMat = new MeshPhysicalNodeMaterial({ color: 0xb3121b, metalness: 0.6, roughness: 0.28, clearcoat: 1, clearcoatRoughness: 0.05 });
      capMat.name = 'capsule';
      disposables.push(capMat);
      const cap = new Mesh(keep(b.cap), capMat);
      cap.position.set(0, stage.socleTop, 0); cap.castShadow = true; cap.receiveShadow = true;
      objRoot.add(cap);
      // Bulles de CO₂ (C14) : repère de la bouteille, posées à sa base. Couche BACKDROP_ONLY : vues à travers le verre seulement.
      bubbles = new Bubbles(b.profile, b.liquid.fillHeight, { scale: 4, environment: stage.environment });
      bubbles.mesh.position.set(0, stage.socleTop, 0);
      // Point spéculaire : direction de la boîte de gauche (source principale du studio), depuis le centre de la bouteille.
      const boxLight = stage.rectLights[0];
      if (boxLight) bubbles.setLightDirection({ x: boxLight.position.x, y: boxLight.position.y - stage.socleTop, z: boxLight.position.z });
      bubbles.setCO2(state.bubbles.co2);
      objRoot.add(bubbles.mesh);
      // Cadrage : bouteille entière, socle au premier plan. Position choisie pour que le reflet de la boîte de gauche
      // tombe sur le socle (géométrie du miroir : image de la boîte par rapport au plan y = socleTop).
      camera.position.set(1.5, 1.1, 2.1); controls.target.set(0, 0.5, 0); controls.update();
      // Étiquette (C13) : 30 × 15 cm sur le corps, de 36 à 51 cm au-dessus de la base du verre (sous la ligne de
      // remplissage, au-dessus de la ceinture basse). Centre sur le point du verre qui regarde la caméra par défaut.
      const labelU = (Math.atan2(camera.position.x, camera.position.z) / (2 * Math.PI) + 1) % 1;
      decalTex = createLabelTexture();
      disposables.push(decalTex);
      decalLayout = labelLayout(b.profile, b.metersPerV, { centreU: labelU, widthM: 0.3, heightM: 0.15, yBottom: 0.36 });
      break;
    }
    case 'revelateur': {
      objRoot.add(contactShadow(1.4, 0, 0.6));
      addGlass(keep(new RoundedBoxGeometry(2.0, 1.4, 0.3, 4, 0.08)), (o) => { o.position.set(0, 0.72, 0.6); });
      // Contenu BACKDROP_ONLY : visible uniquement à travers le verre custom (impossible en natif)
      const hiddenGeo = keep(new IcosahedronGeometry(0.42, 0));
      const hiddenMats = [0xff6a1a, 0x1f4dff, 0xe8173c].map((c) => new MeshStandardNodeMaterial({ color: c, roughness: 0.45, metalness: 0.0, flatShading: true }));
      disposables.push(...hiddenMats);
      for (const [k, [x, y, s]] of ([[-0.45, 0.8, 1], [0.35, 0.62, 0.7], [0.15, 1.12, 0.45]] as const).entries()) {
        const hm = new Mesh(hiddenGeo, hiddenMats[k]!);
        hm.position.set(x, y, -0.6); hm.scale.setScalar(s); hm.rotation.set(x * 2, y * 3, 0.4);
        hm.layers.set(BACKDROP_ONLY_LAYER);
        objRoot.add(hm);
      }
      break;
    }
  }
  applyParams();
  applyMedium();
  applyDecal();
  applyModeVisibility();
  if (name === 'vitre' && !state.wet.on) state.wet.on = true;
  applyWet();
  scheduler.invalidate();
}

// ============================================================================ modes
function showNative(): void { for (const o of objects) { o.native.visible = true; o.custom.visible = false; } }
function showCustom(): void { for (const o of objects) { o.native.visible = false; o.custom.visible = true; } }
function applyModeVisibility(): void { if (state.mode === 'native') showNative(); else showCustom(); }

// ============================================================================ vignettes de capture
const thumbScene = new Scene();
const thumbCam = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
const thumbPlaceholder = new DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1, RGBAFormat);
thumbPlaceholder.needsUpdate = true;
const thumbTex = texture(thumbPlaceholder);
const thumbMat = new MeshBasicNodeMaterial();
thumbMat.colorNode = thumbTex.sample(vec2(uv().x, uv().y.oneMinus())).rgb;
const thumbQuad = new Mesh(new PlaneGeometry(2, 2), thumbMat);
thumbScene.add(thumbQuad);

function drawThumb(tex: Texture, x: number, y: number, w: number, hgt: number): void {
  thumbTex.value = tex;
  renderer.setViewport(x, y, w, hgt);
  renderer.render(thumbScene, thumbCam);
}

// ============================================================================ boucle
const size = { w: 1, h: 1 };
let gpuMs: number | null = null;
let gpuTime: GpuFrameTime | null = null;
let frameCount = 0, fpsFrames = 0, fpsStart = performance.now(), measuredFPS: number | null = null;

function resize(): void {
  const r = viewport.getBoundingClientRect();
  size.w = Math.max(1, Math.floor(r.width)); size.h = Math.max(1, Math.floor(r.height));
  renderer.setSize(size.w, size.h, true);
  camera.aspect = size.w / size.h;
  // Écran portrait : on garde le champ horizontal d'un 16:10 (borné à 55° vertical) pour voir l'objet entier.
  const hHalf = Math.atan(Math.tan((30 * Math.PI / 180) / 2) * 1.5);
  camera.fov = Math.min(55, Math.max(30, 2 * Math.atan(Math.tan(hHalf) / camera.aspect) * 180 / Math.PI));
  camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(viewport);
resize();

// ---------------------------------------------------------------------------- ordonnanceur
// Passes conditionnelles : ombres (soleil ou opaques changés), caustiques (soleil, verre, paramètres, opaques),
// GI (tant que non convergée ; le volume s'invalide lui-même sur changement de soleil/environnement).
const scheduler = new FrameScheduler();
const opaques = (): Object3D[] => giMeshes();
const glassMeshes = (): Object3D[] => objects.flatMap((o) => [o.native, o.custom]);
scheduler.trackLight('sun', () => key);
scheduler.trackObjects('opaques', opaques);
scheduler.trackObjects('glass', glassMeshes);
scheduler.track('glassParams', () => {
  const P = state.P, c = new Color(P.color), a = new Color(P.attenuationColor);
  return [P.ior, P.thickness, P.dispersion, P.transmission, c.r, c.g, c.b, a.r, a.g, a.b, P.attenuationInfinite ? -1 : P.attenuationDistance,
    state.caustics ? 1 : 0, state.causticsDispersion ? 1 : 0, state.causticsSoftness, state.causticsAccumulate ? 1 : 0, ...objects.map((o) => { const t = new Color(o.tint ?? P.color); return t.r + 2 * t.g + 4 * t.b; })];
});
scheduler.track('env', () => [scene.environment ? 1 : 0, scene.environmentIntensity, giActive() ? 1 : 0, state.giBounce ? 1 : 0, state.giSpecOcc ? 1 : 0]);
scheduler.add('reflets', { deps: ['sun', 'opaques', 'env'], enabled: () => !!image.reflections, run: () => image.reflections?.invalidate() });
scheduler.add('ombres', { deps: ['sun', 'opaques'], enabled: () => state.shadows, run: () => { key.shadow.needsUpdate = true; } });
scheduler.add('gi-geometrie', { deps: ['opaques'], enabled: () => giActive(), run: () => { gi.setGeometry(giMeshes()); gi.reset(); } });
scheduler.add('gi', { deps: ['sun', 'env'], enabled: () => giActive(), converged: () => gi.converged, run: () => updateGI() });
scheduler.add('caustiques', { deps: ['sun', 'glass', 'glassParams', 'opaques'], enabled: () => state.caustics, converged: () => (caustics as unknown as { converged?: boolean }).converged ?? true, run: () => updateCaustics() });
let sunShadowOn = true;

function renderFrame(): void {
  scheduler.forceAll = state.forceAll;
  if (sunShadowOn !== state.shadows) { sunShadowOn = state.shadows; key.castShadow = state.shadows; for (const o of scene.children) o.traverse((c) => { const m = (c as Mesh).material as { needsUpdate?: boolean } | undefined; if (m) m.needsUpdate = true; }); }
  gi.enabledU.value = giActive() ? 1 : 0;
  objRoot.traverse((o) => { if (o.userData.contactShadow) o.visible = !state.caustics; });
  scheduler.run();
  updateWet();
  updateBubbles();
  image.jitter = state.image.jitter;
  updateDofFocus();
  if (state.mode === 'split') {
    // Comparaison : chemin direct, sans TRAA (décalage nul).
    image.reset();
    const x = Math.round(state.split * size.w);
    renderer.setScissorTest(true);
    showNative();
    renderer.setScissor(0, 0, x, size.h);
    renderer.render(scene, camera);
    showCustom();
    manager.capture(scene, camera);
    renderer.autoClear = false;
    renderer.setScissor(x, 0, size.w - x, size.h);
    renderer.render(scene, camera);
    renderer.autoClear = true;
    renderer.setScissorTest(false);
  } else {
    // Pipeline d'image : captures (non décalées) puis rendu du pipeline (scène décalée par TRAA, verre compensé).
    // Tant que le graphe n'est pas compilé, la frame est rendue en direct (pas de frame noire).
    let piped = false;
    if (imageWanted()) {
      image.configure(imageFlags());
      if (image.ready) piped = true;
      else image.prepare().catch((e: unknown) => console.error('pipeline : compilation impossible', e));
    }
    if (!piped) image.reset();
    applyModeVisibility();
    if (state.mode === 'custom') manager.capture(scene, camera);
    if (piped) image.render(); else renderer.render(scene, camera);
  }
  if (state.thumbs && state.mode !== 'native' && objects[0]) {
    const g = objects[0].group;
    const tw = Math.round(Math.min(220, size.w * 0.28)), th = Math.round(tw * size.h / size.w);
    renderer.autoClear = false;
    const ty = size.h - th - 40;
    drawThumb(g.clean.texture, 12, ty, tw, th);
    if (g.options.backside) drawThumb(g.backsideTarget.texture, 24 + tw, ty, tw, th);
    if (state.caustics) drawThumb(caustics.map.texture, 36 + 2 * tw, ty, th, th);
    if (state.gi) { const t = gi.textures.irradiance as Texture & { image: { width: number; height: number } }; const gw = Math.min(size.w - 24, Math.round(tw * 2.4)); drawThumb(t, 12, ty - Math.round(gw * t.image.height / t.image.width) - 12, gw, Math.round(gw * t.image.height / t.image.width)); }
    renderer.autoClear = true;
    renderer.setViewport(0, 0, size.w, size.h);
  }
}

let lastFrame = performance.now();
function loop(): void {
  const now = performance.now(), dt = Math.min((now - lastFrame) / 1000, 1 / 20);
  lastFrame = now;
  if (free.active) { free.step(dt); camera.lookAt(controls.target); } else {
    controls.autoRotate = state.autoRotate;
    controls.update();
  }
  updatePuddle();
  gpuTime ??= new GpuFrameTime(renderer, !query.has('nots'));
  gpuTime.begin();
  renderFrame();
  gpuTime.end();
  const measured = gpuTime.take();
  if (measured !== null) gpuMs = gpuMs === null ? measured : gpuMs * 0.9 + measured * 0.1;
  frameCount++; fpsFrames++;
  if (now - fpsStart >= 750) { measuredFPS = fpsFrames * 1000 / (now - fpsStart); fpsStart = now; fpsFrames = 0; fpsReadout.refresh(); }
  if (frameCount % 15 === 0) { gpuReadout.refresh(); schedReadout.refresh(); }
}

// ============================================================================ panneau
const panel = new Panel(document.getElementById('panel-body') as HTMLElement);
const P = () => state.P;
const set = <K extends keyof Params>(k: K) => (v: Params[K]) => { state.P[k] = v; applyParams(); };

const head = panel.section('Vue', advancedRendering
  ? 'Le changement de moteur conserve la scène et le cadrage. Comparer natif/custom ouvre le moteur Temps réel.'
  : 'Le changement de moteur conserve la scène et le cadrage.');
function selectRenderMode(advanced: boolean): void {
  changeRenderMode('lab', advanced, { position: camera.position.toArray(), target: controls.target.toArray(), fov: camera.fov, state });
}
if (localRenderModes) panel.segmented(head, 'Moteur de rendu', [{ value: 'standard', label: 'Temps réel' }, { value: 'advanced', label: 'Reflets avancés' }],
  () => advancedRendering ? 'advanced' : 'standard', value => { if ((value === 'advanced') !== advancedRendering) selectRenderMode(value === 'advanced'); });
panel.segmented(head, '', [{ value: 'native', label: 'Natif' }, { value: 'split', label: 'Comparer' }, { value: 'custom', label: 'Custom' }] as const,
  () => state.mode, (v) => { state.mode = v; if (advancedRendering && v === 'split') { selectRenderMode(false); return; } applyModeVisibility(); updateVisibilityOfSections(); updateSplitUI(); });
const fpsReadout = panel.readout(head, 'FPS', () => measuredFPS === null ? 'n/d' : `${measuredFPS.toFixed(1)} · ${ (1000 / measuredFPS).toFixed(1)} ms`);
const gpuReadout = panel.readout(head, 'GPU / frame', () => gpuMs === null ? 'n/d' : `${gpuMs.toFixed(2)} ms`);
panel.toggle(head, 'Rotation auto', () => state.autoRotate, (v) => { state.autoRotate = v; });
panel.segmented(head, 'Caméra', [{ value: 'orbite', label: 'Orbite' }, { value: 'libre', label: 'Libre' }] as const,
  () => (free.active ? 'libre' : 'orbite'), (v) => { free.active = v === 'libre'; controls.enabled = orbitOn(); });
panel.readout(head, 'Commandes', () => (free.active ? FREE_CAMERA_HELP.free : FREE_CAMERA_HELP.orbit));

const scn = panel.section('Scène');
panel.segmented(scn, '', SCENES, () => state.scene, (v) => { state.scene = v; buildScene(v); panel.refreshAll(); });
const presets = panel.section('Préréglage', 'clair = juge de réalisme · démo = parité référence');
panel.segmented(presets, '', [{ value: 'clair', label: 'Verre clair' }, { value: 'demo', label: 'Démo' }, { value: 'depoli', label: 'Dépoli' }, { value: 'gel', label: 'Gel' }, { value: 'ambre', label: 'Ambre' }] as const,
  () => state.preset, (v) => { state.preset = v; state.P = structuredClone(PRESETS[v]); applyParams(); });

const opt = panel.section('Optique', 'communs aux deux matériaux');
const fmtN = (n: number) => n.toFixed(4);
panel.slider(opt, 'IOR (n)', 1, 2.333, 0.001, () => P().ior, set('ior'), (v) => v.toFixed(3), () => {
  const p = P(); const hh = 0.025 * (p.ior - 1) * p.dispersion;
  return `n_R ${fmtN(Math.max(p.ior - hh, 1))} · n_G ${fmtN(p.ior)} · n_B ${fmtN(p.ior + hh)}`;
});
panel.slider(opt, 'Dispersion', 0, 10, 0.01, () => P().dispersion, set('dispersion'), (v) => v.toFixed(2),
  () => P().dispersion > 0 ? `nombre d’Abbe V_d ≈ ${(20 / P().dispersion).toFixed(1)}` : 'V_d = ∞ (aucune dispersion)');
panel.slider(opt, 'Épaisseur (local)', 0, 4, 0.01, () => P().thickness, set('thickness'));
panel.segmented(opt, 'Épaisseur', [{ value: 'uniform', label: 'Uniforme' }, { value: 'measured', label: 'Mesurée' }] as const,
  () => P().thicknessMode ?? 'uniform', (v) => { state.P.thicknessMode = v; applyParams(); });
panel.slider(opt, 'Transmission', 0, 1, 0.01, () => P().transmission, set('transmission'));
panel.color(opt, 'Teinte', () => P().color, set('color'));
panel.color(opt, 'Couleur d’atténuation', () => P().attenuationColor, set('attenuationColor'));
const attDist = panel.slider(opt, 'Distance d’atténuation', 0.05, 10, 0.01, () => P().attenuationDistance, set('attenuationDistance'));
panel.toggle(opt, 'Pas d’atténuation (D = ∞)', () => P().attenuationInfinite, (v) => { state.P.attenuationInfinite = v; applyParams(); });

const surf = panel.section('Surface');
panel.slider(surf, 'Rugosité', 0, 1, 0.01, () => P().roughness, set('roughness'));
panel.slider(surf, 'Clearcoat', 0, 1, 0.01, () => P().clearcoat, set('clearcoat'));
panel.slider(surf, 'Iridescence', 0, 1, 0.01, () => P().iridescence, set('iridescence'));
panel.slider(surf, 'IOR film mince', 1, 2.333, 0.01, () => P().iridescenceIOR, set('iridescenceIOR'));
panel.slider(surf, 'Intensité env.', 0, 3, 0.01, () => P().envMapIntensity, set('envMapIntensity'));

const cust = panel.section('Custom uniquement');
panel.slider(cust, 'Flou interne', 0, 1, 0.01, () => P().internalBlur, set('internalBlur'));
panel.segmented(cust, 'Échantillons', [{ value: 1, label: '1' }, { value: 4, label: '4' }, { value: 8, label: '8' }, { value: 16, label: '16' }] as const,
  () => P().samples, (v) => { state.P.samples = v; applyParams(); });
panel.toggle(cust, 'Passe faces arrière', () => P().backside, (v) => { state.P.backside = v; applyParams(); });
panel.slider(cust, 'Épaisseur arrière', 0, 3, 0.01, () => P().backsideThickness, set('backsideThickness'));
panel.slider(cust, 'Résolution capture', 0.25, 1, 0.05, () => P().backdropScale, set('backdropScale'), (v) => `×${v.toFixed(2)}`);
panel.slider(cust, 'Résolution arrière', 0.25, 1, 0.05, () => P().backsideScale, set('backsideScale'), (v) => `×${v.toFixed(2)}`);
panel.toggle(cust, 'MSAA ×4 des captures', () => state.P.captureMSAA, (v) => { state.P.captureMSAA = v; buildScene(state.scene); });
panel.toggle(cust, 'Vignettes (clean · arrière)', () => state.thumbs, (v) => { state.thumbs = v; });
panel.segmented(cust, 'Debug', [{ value: 0, label: 'Rendu' }, { value: 1, label: 'Dépl.' }, { value: 2, label: 'LOD' }, { value: 3, label: 'T(L)' }, { value: 4, label: 'Capture' }, { value: 5, label: 'Ép.' }, { value: 7, label: 'Milieu' }] as const,
  () => state.debugView, (v) => { state.debugView = v; applyParams(); });

const caus = panel.section('Lumière et caustiques', 'carte depuis la lumière · sol et socle récepteurs');
panel.toggle(caus, 'Caustiques', () => state.caustics, (v) => { state.caustics = v; });
panel.toggle(caus, 'Dispersion des caustiques', () => state.causticsDispersion, (v) => { state.causticsDispersion = v; });
panel.toggle(caus, 'Accumulation des caustiques', () => state.causticsAccumulate, (v) => { state.causticsAccumulate = v; });
panel.slider(caus, 'Azimut du soleil', -180, 180, 1, () => state.lightAz, (v) => { state.lightAz = v; applyLight(); }, (v) => `${v.toFixed(0)}°`);
panel.slider(caus, 'Élévation du soleil', 8, 89, 1, () => state.lightEl, (v) => { state.lightEl = v; applyLight(); }, (v) => `${v.toFixed(0)}°`);
panel.slider(caus, 'Intensité du soleil', 0, 6, 0.05, () => key.intensity, (v) => { key.intensity = v; });

const studioSec = panel.section('Studio', 'scène « studio » : cyclorama, boîtes à lumière, socle, rétroéclairage');
panel.slider(studioSec, 'Environnement (boîtes)', 0, 3, 0.01, () => state.studio.env, (v) => {
  state.studio.env = v; if (state.scene === 'bouteille') scene.environmentIntensity = v;
}, (v) => `×${v.toFixed(2)}`);
panel.slider(studioSec, 'Rétroéclairage', 0, 2, 0.01, () => state.studio.backlight, (v) => {
  state.studio.backlight = v; stage.backlight.setIntensity(v); applyScatter();
}, (v) => `×${v.toFixed(2)}`);
panel.color(studioSec, 'Couleur du fond', () => state.studio.background, (v) => {
  state.studio.background = v; stage.setBackground(v);
  if (state.scene === 'bouteille') scene.environment = stage.environment;
  scheduler.invalidate();
});
panel.slider(studioSec, 'Flaque (coulures)', 0, 12, 0.1, () => stage.puddle.volume, (v) => { stage.puddle.setVolume(v); }, (v) => v.toFixed(1));

const medSec = panel.section('Milieu de la bouteille', 'liquide sous la ligne de remplissage · mousse dorée · air dans le goulot');
panel.toggle(medSec, 'Milieu composite actif', () => state.medium.on, (v) => { state.medium.on = v; applyMedium(); });
panel.slider(medSec, 'Niveau du liquide', 0.05, 0.95, 0.01, () => state.medium.fill ?? bottle?.liquid.fillHeight ?? 0,
  (v) => { state.medium.fill = v; applyMedium(); }, (v) => `${v.toFixed(2)} m`);
panel.color(medSec, 'Couleur du liquide', () => state.medium.liquid, (v) => { state.medium.liquid = v; applyMedium(); });
panel.slider(medSec, 'Densité de la mousse', 0, 20, 0.1, () => state.medium.foam, (v) => { state.medium.foam = v; applyMedium(); }, (v) => `${v.toFixed(1)} /m`);
panel.slider(medSec, 'Épaisseur de la mousse', 0, 0.1, 0.001, () => state.medium.foamThickness, (v) => { state.medium.foamThickness = v; applyMedium(); }, (v) => `${(v * 100).toFixed(1)} cm`);
panel.slider(medSec, 'Lueur ambiante de la mousse', 0, 1, 0.01, () => state.medium.foamAmbient, (v) => { state.medium.foamAmbient = v; applyMedium(); });

const scatSec = panel.section('Diffusion dans le liquide', 'la lumière du rétroéclairage entre par la base et diffuse dans le liquide ; la mousse s’allume');
panel.slider(scatSec, 'Diffusion du liquide (σs)', 0, 4, 0.01, () => state.scatter.liquid, (v) => { state.scatter.liquid = v; applyScatter(); }, (v) => `${v.toFixed(2)} /m`);
panel.color(scatSec, 'Couleur de la diffusion', () => state.scatter.liquidColor, (v) => { state.scatter.liquidColor = v; applyScatter(); });
panel.slider(scatSec, 'Diffusion de la mousse (σs)', 0, 4000, 10, () => state.scatter.foam, (v) => { state.scatter.foam = v; applyScatter(); }, (v) => `${v.toFixed(0)} /m`);
panel.color(scatSec, 'Couleur de la mousse diffusante', () => state.scatter.foamColor, (v) => { state.scatter.foamColor = v; applyScatter(); });
panel.slider(scatSec, 'Phase g (vers l’avant)', 0, 0.9, 0.01, () => state.scatter.g, (v) => { state.scatter.g = v; applyScatter(); });

const bubSec = panel.section('Bulles de CO₂', 'montent dans le liquide · collées à la paroi, plus nombreuses au goulot et sous la ligne');
panel.slider(bubSec, 'CO₂', 0, 1, 0.01, () => state.bubbles.co2, (v) => { state.bubbles.co2 = v; bubbles?.setCO2(v); }, (v) => `${Math.round(v * 100)} %`);

const decSec = panel.section('Étiquette', 'marque « La Breizh », encre opaque imprimée sur le verre, sous la condensation');
panel.toggle(decSec, 'Étiquette', () => state.decal.on, (v) => { state.decal.on = v; applyDecal(); });

const imgSec = panel.section('Image', 'pipeline : scène en MRT → réflexions d’écran (métaux) → TRAA → profondeur de champ → bloom → tone mapping');
panel.readout(imgSec, 'Disponibilité', () => aaOn ? 'indisponible : le canevas a le MSAA (ouvrir avec ?aa=off)'
  : !state.image.on ? 'coupé' : image.ready ? 'actif' : 'compilation…');
panel.toggle(imgSec, 'Pipeline d’image', () => state.image.on, (v) => { state.image.on = v && !aaOn; }, () => aaOn);
panel.toggle(imgSec, 'Mise au point sur la cible (auto)', () => state.image.dofAuto, (v) => { state.image.dofAuto = v; });
panel.toggle(imgSec, 'Anticrénelage temporel (TRAA)', () => state.image.traa, (v) => { state.image.traa = v; });
panel.toggle(imgSec, 'Compensation du décalage dans le verre', () => state.image.jitter, (v) => { state.image.jitter = v; applyImageParams(); });
panel.toggle(imgSec, 'Réflexions d’écran (métaux)', () => state.image.ssr, (v) => { state.image.ssr = v; });
panel.toggle(imgSec, 'Profondeur de champ', () => state.image.dof, (v) => { state.image.dof = v; });
panel.slider(imgSec, 'Mise au point', 0.5, 12, 0.05, () => state.image.dofFocus, (v) => { state.image.dofFocus = v; state.image.dofAuto = false; applyImageParams(); }, (v) => `${v.toFixed(2)} m`);
panel.slider(imgSec, 'Ouverture (disque de flou)', 0, 16, 0.1, () => state.image.dofAperture, (v) => { state.image.dofAperture = v; applyImageParams(); }, (v) => `×${v.toFixed(2)}`);
panel.toggle(imgSec, 'Bloom', () => state.image.bloom, (v) => { state.image.bloom = v; });
panel.slider(imgSec, 'Seuil du bloom', 0, 4, 0.01, () => state.image.bloomThreshold, (v) => { state.image.bloomThreshold = v; applyImageParams(); });
panel.slider(imgSec, 'Intensité du bloom', 0, 2, 0.01, () => state.image.bloomStrength, (v) => { state.image.bloomStrength = v; applyImageParams(); });
panel.segmented(imgSec, 'Tone mapping', [{ value: 'agx', label: 'AgX' }, { value: 'aces', label: 'ACES' }, { value: 'neutral', label: 'Neutral' }] as const,
  () => state.image.tone, (v) => { state.image.tone = v; applyTone(); });

const wets = panel.section('Surface : buée et eau', 'carte en espace UV · verres avec UV (plaque, vitre, boule, cube)');
const wetSet = (k: keyof typeof state.wet) => (v: number | boolean) => { (state.wet as Record<string, number | boolean>)[k] = v; applyWet(); };
panel.toggle(wets, 'Surface mouillée', () => state.wet.on, (v) => wetSet('on')(v));
// Givre (C12) : buée mate, microgouttes denses et relief ; au premier passage de 0 à > 0, le verre part « sorti du froid ».
panel.slider(wets, 'Givre', 0, 1, 0.01, () => state.wet.frost, (v) => {
  const was = state.wet.frost; wetSet('frost')(v);
  if (was === 0 && v > 0) for (const o of objects) o.wet?.clear();
}, (v) => `${(v * 100).toFixed(0)} %`);
panel.slider(wets, 'Buée (cible)', 0, 1, 0.01, () => state.wet.fog, (v) => wetSet('fog')(v));
panel.slider(wets, 'Condensation', 0.05, 3, 0.05, () => state.wet.condensation, (v) => wetSet('condensation')(v), (v) => `${v.toFixed(2)} /s`);
panel.slider(wets, 'Gouttes de condensation', 0, 10, 0.1, () => state.wet.nucleation, (v) => wetSet('nucleation')(v), (v) => `${v.toFixed(1)} /s·m²`);
panel.slider(wets, 'Pluie', 0, 300, 1, () => state.wet.rain, (v) => wetSet('rain')(v), (v) => `${v.toFixed(0)} /s·m²`);
panel.slider(wets, 'Effet loupe des gouttes', 0, 1, 0.01, () => state.wet.lens, (v) => wetSet('lens')(v), (v) => `${v.toFixed(2)} m`);
panel.slider(wets, 'Échelle des gouttes', 1, 5, 0.1, () => state.wet.scale, (v) => wetSet('scale')(v), (v) => `×${v.toFixed(1)}`);
panel.toggle(wets, 'Essuyer à la souris (orbite suspendue)', () => state.wet.wipeMode, (v) => { state.wet.wipeMode = v; controls.enabled = orbitOn(); });
panel.toggle(wets, 'Sécher le verre (remise à zéro)', () => false, () => { for (const o of objects) o.wet?.clear(); panel.refreshAll(); });

const sched = panel.section('Ordonnanceur', 'passes exécutées seulement si une entrée a changé ou tant qu’une accumulation converge');
panel.toggle(sched, 'Ombres du soleil', () => state.shadows, (v) => { state.shadows = v; });
panel.slider(sched, 'Demi-angle du soleil (ombres et caustiques douces)', 0, 4, 0.01, () => state.sunAngle, (v) => { state.sunAngle = v; state.causticsSoftness = v; pcss.halfAngle.value = v; }, (v) => `${v.toFixed(2)}°`);
panel.toggle(sched, 'Tout recalculer à chaque frame', () => state.forceAll, (v) => { state.forceAll = v; });
const schedReadout = panel.readout(sched, 'Cette frame', () => scheduler.status.filter((p) => p.name !== 'gi-geometrie').map((p) => `${p.name} ${p.ran ? '●' : '○'}${p.converged === false ? '…' : ' '}`).join('  ')); // espace insécable : longueur constante, pas de saut de mise en page

const gis = panel.section('Illumination globale', 'DDGI : sondes tracées en compute · rebonds multiples');
panel.toggle(gis, 'GI (sinon IBL seul)', () => state.gi, (v) => { state.gi = v; if (v) gi.reset(); });
panel.toggle(gis, 'Rebonds multiples', () => state.giBounce, (v) => { state.giBounce = v; });
panel.toggle(gis, 'Occlusion spéculaire', () => state.giSpecOcc, (v) => { state.giSpecOcc = v; });
panel.readout(gis, 'Sondes · rayons', () => { const s = gi.stats; return `${s.counts.join('×')} · ${(s.rays / 1000).toFixed(0)} k/frame · ${s.tris} tri.`; });

const dist = panel.section('Distorsion', 'custom : réfraction seule · natif : normalNode');
panel.slider(dist, 'Intensité', 0, 1, 0.01, () => P().distortion, set('distortion'));
panel.slider(dist, 'Échelle', 0, 3, 0.01, () => P().distortionScale, set('distortionScale'));
panel.slider(dist, 'Vitesse', 0, 1, 0.01, () => P().temporalDistortion, set('temporalDistortion'));

const nat = panel.section('Natif uniquement');
panel.toggle(nat, 'DoubleSide (double passe native)', () => P().nativeDoubleSide, (v) => { state.P.nativeDoubleSide = v; applyParams(); });

const sectionEls = { cust, nat };
function updateVisibilityOfSections(): void {
  sectionEls.cust.hidden = state.mode === 'native';
  sectionEls.nat.hidden = state.mode === 'custom';
}
const attDistControl: Control = attDist;
const origRefresh = panel.refreshAll.bind(panel);
panel.refreshAll = () => { origRefresh(); attDistControl.setVisible(!state.P.attenuationInfinite); studioSec.hidden = state.scene !== 'bouteille'; medSec.hidden = state.scene !== 'bouteille'; scatSec.hidden = state.scene !== 'bouteille'; bubSec.hidden = state.scene !== 'bouteille'; decSec.hidden = state.scene !== 'bouteille'; };

// ---------------------------------------------------------------- séparateur du mode Comparer
const divider = document.getElementById('divider') as HTMLElement;
const tagL = document.getElementById('tag-left') as HTMLElement;
const tagR = document.getElementById('tag-right') as HTMLElement;
function updateSplitUI(): void {
  const on = state.mode === 'split';
  divider.hidden = !on;
  tagL.textContent = state.mode === 'custom' ? 'Custom' : 'Natif';
  tagR.hidden = !on;
  divider.style.left = `${state.split * 100}%`;
}
let dragging = false;
divider.addEventListener('pointerdown', (e) => { dragging = true; divider.setPointerCapture(e.pointerId); controls.enabled = false; });
divider.addEventListener('pointermove', (e) => {
  if (!dragging) return;
  const r = viewport.getBoundingClientRect();
  state.split = Math.min(0.95, Math.max(0.05, (e.clientX - r.left) / r.width));
  updateSplitUI();
});
divider.addEventListener('pointerup', () => { dragging = false; controls.enabled = orbitOn(); });

// Essuyage de la buée à la souris (mode dédié : l'orbite est suspendue pendant ce mode).
const wipeRay = new Raycaster(), wipeNdc = new V2();
let wiping = false;
function wipeAt(e: PointerEvent): void {
  const rc = renderer.domElement.getBoundingClientRect();
  wipeNdc.set(((e.clientX - rc.left) / rc.width) * 2 - 1, -((e.clientY - rc.top) / rc.height) * 2 + 1);
  wipeRay.setFromCamera(wipeNdc, camera);
  const targets = objects.filter((o) => o.wet).map((o) => o.custom);
  const hit = wipeRay.intersectObjects(targets, false)[0];
  if (!hit?.uv) return;
  const o = objects.find((x) => x.custom === hit.object);
  o?.wet?.wipe(hit.uv.x, hit.uv.y, 0.025 * state.wet.scale, 1);
}
renderer.domElement.addEventListener('pointerdown', (e) => { if (!state.wet.wipeMode) return; wiping = true; renderer.domElement.setPointerCapture(e.pointerId); wipeAt(e); });
renderer.domElement.addEventListener('pointermove', (e) => { if (wiping) wipeAt(e); });
renderer.domElement.addEventListener('pointerup', () => { wiping = false; });
divider.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowLeft') state.split = Math.max(0.05, state.split - 0.02);
  if (e.key === 'ArrowRight') state.split = Math.min(0.95, state.split + 0.02);
  updateSplitUI();
});

// ---------------------------------------------------------------- tiroir mobile
const panelEl = document.getElementById('panel') as HTMLElement;
(document.getElementById('panel-toggle') as HTMLButtonElement).addEventListener('click', () => {
  const open = panelEl.classList.toggle('open');
  (document.getElementById('panel-toggle') as HTMLButtonElement).setAttribute('aria-expanded', String(open));
});

// ============================================================================ démarrage
applyLight();
applyTone();
applyImageParams();
buildScene(state.scene);
image.reflections = studioReflectionsFactory?.({ renderer, scene, camera, scenePass: image.scenePass, exclude: [objRoot] }) ?? null;
if (renderSnapshot) {
  camera.position.fromArray(renderSnapshot.position); controls.target.fromArray(renderSnapshot.target); camera.fov = renderSnapshot.fov;
  camera.updateProjectionMatrix(); controls.update();
}
if (imageWanted()) { image.configure(imageFlags()); await image.prepare(); }
updateVisibilityOfSections();
updateSplitUI();
panel.refreshAll();
status.textContent = 'Compilation des shaders…';
status.hidden = false;
await renderer.compileAsync(scene, camera);
status.hidden = true;
if (!query.has('noloop')) renderer.setAnimationLoop(loop);

// ============================================================================ API de test (lab)
async function readTargetFloats(rt: RenderTarget): Promise<Float32Array> {
  const w = rt.width, h = rt.height;
  const raw = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, w, h) as Uint16Array | Float32Array;
  // r185/r186 renvoient les lignes alignées (bytesPerRow multiple de 256) sauf la dernière : on retire le remplissage.
  const stride = h > 1 ? (raw.length - w * 4) / (h - 1) : w * 4;
  const out = new Float32Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w * 4; x++) {
    const v = raw[y * stride + x]!;
    out[y * w * 4 + x] = raw instanceof Float32Array ? v : DataUtils.fromHalfFloat(v);
  }
  return out;
}

const linearRT = new RenderTarget(1, 1, { type: HalfFloatType, format: RGBAFormat, depthBuffer: true });
/** Lecture du masque de la flaque (C15) : taille du masque, sans profondeur. */
const puddleRT = new RenderTarget(PUDDLE_MASK_SIZE, PUDDLE_MASK_SIZE, { type: HalfFloatType, format: RGBAFormat, depthBuffer: false });

/** Émetteur de test (setTestEmitter), null quand absent. */
let testEmitter: Mesh | null = null;

const lab = {
  state, renderer, scene, camera, manager, PRESETS,
  get objects() { return objects; },
  stop() { renderer.setAnimationLoop(null); },
  start() { renderer.setAnimationLoop(loop); },
  setMode(m: Mode) { state.mode = m; applyModeVisibility(); updateVisibilityOfSections(); updateSplitUI(); panel.refreshAll(); },
  setScene(s: SceneName) { state.scene = s; buildScene(s); panel.refreshAll(); },
  applyPreset(p: PresetName) { state.preset = p; state.P = structuredClone(PRESETS[p]); applyParams(); panel.refreshAll(); },
  set(patch: Partial<Params>) { Object.assign(state.P, patch); applyParams(); panel.refreshAll(); },
  setDebugView(v: number) { state.debugView = v; applyParams(); },
  /** Scène « studio » : intensité de l'environnement, rétroéclairage (× référence 1), couleur du cyclorama. */
  setStudio(o: { env?: number; backlight?: number; background?: string }) {
    if (o.env !== undefined) { state.studio.env = o.env; if (state.scene === 'bouteille') scene.environmentIntensity = o.env; }
    if (o.backlight !== undefined) { state.studio.backlight = o.backlight; stage.backlight.setIntensity(o.backlight); applyScatter(); }
    if (o.background !== undefined) { state.studio.background = o.background; stage.setBackground(o.background); if (state.scene === 'bouteille') scene.environment = stage.environment; }
    scheduler.invalidate();
    panel.refreshAll();
  },
  /** Flaque (C15) : `n` coulures arrivées en bas du verre, par le chemin de l'abonnement `onDripEnd` (tests). */
  emitDrip(n = 1) { for (let k = 0; k < n; k++) dripToPuddle(); },
  /** Flaque : fixe le volume (coulures) ; 0 = pas de flaque. */
  setPuddle(v: number) { stage.puddle.setVolume(v); },
  /** Flaque : séchage simulé de `seconds` secondes, par pas `dt` (tests : indépendant du temps réel). */
  puddleStep(seconds: number, dt = 1 / 60) { for (let t = 0; t < seconds - 1e-9; t += dt) stage.puddle.update(dt); },
  /** Flaque : masque (W, rugosité, albédo ×, |pente|) sur l'espace UV du socle, HalfFloat 512², lu sur le GPU. */
  async readPuddle(): Promise<{ w: number; h: number; data: Float32Array }> {
    renderer.setRenderTarget(puddleRT);
    stage.puddle.debugQuad.render(renderer);
    renderer.setRenderTarget(null);
    return { w: puddleRT.width, h: puddleRT.height, data: await readTargetFloats(puddleRT) };
  },
  /** Milieu composite de la bouteille (C10) : on, fill (m au-dessus de la base, null = C9), liquid, foam, … */
  setMedium(o: Partial<typeof state.medium>) { Object.assign(state.medium, o); applyMedium(); panel.refreshAll(); },
  /** Diffusion dans le liquide (C17) : σs liquide et mousse (1/m), couleurs, phase g. Sans effet hors milieu actif. */
  setScatter(o: Partial<typeof state.scatter>) { Object.assign(state.scatter, o); applyScatter(); panel.refreshAll(); },
  /** Bulles de CO₂ (C14) : niveau de 0 à 1 ; à 0, aucune instance. */
  setBubbles(o: { co2?: number }) { if (o.co2 !== undefined) { state.bubbles.co2 = o.co2; bubbles?.setCO2(o.co2); } panel.refreshAll(); },
  /** Étiquette (C13) : on (interrupteur, retire le décalque du graphe si faux), ink (couleur), relief (mm). */
  setDecal(o: { on?: boolean; ink?: string; relief?: number }) { Object.assign(state.decal, o); applyDecal(); panel.refreshAll(); },
  /** Étiquette posée : rectangle en UV (layout, sondes de test : encre et verre voisin) et texture ; null hors bouteille. */
  get decal(): { layout: LabelLayoutFull; texture: Texture; on: boolean } | null {
    return decalLayout && decalTex ? { layout: decalLayout, texture: decalTex, on: state.decal.on } : null;
  },
  /** Avance les bulles de `seconds` secondes simulées, par pas `dt` (tests : indépendant du temps réel). */
  stepBubbles(seconds: number, dt = 1 / 60) { if (!bubbles) return; for (let t = 0; t < seconds - 1e-9; t += dt) bubbles.update(dt); },
  get bubbles(): Bubbles | null { return bubbles; },
  /** Rendu principal seul (sans capture du verre), HalfFloat linéaire : vérifie que la couche BACKDROP_ONLY n'y apparaît pas. */
  async renderMainLinear(): Promise<{ w: number; h: number; data: Float32Array }> {
    const s = renderer.getDrawingBufferSize(new Vector2());
    if (linearRT.width !== s.x || linearRT.height !== s.y) linearRT.setSize(s.x, s.y);
    renderer.setRenderTarget(linearRT);
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    return { w: linearRT.width, h: linearRT.height, data: await readTargetFloats(linearRT) };
  },
  stage,
  /** minDistance optionnel : gros plan (la distance minimale de l'orbite est sinon 2,5 m). */
  setCamera(pos: [number, number, number], target: [number, number, number], minDistance?: number) {
    if (minDistance !== undefined) controls.minDistance = minDistance;
    camera.position.set(...pos); controls.target.set(...target); camera.lookAt(new Vector3(...target)); controls.update();
  },
  /** Fond + environnement blancs (radiance linéaire 1), décor et lumière directe masqués. */
  energyScene(on: boolean) {
    // Décor du lab hors scène « bouteille » ; décor studio (cyclorama, socle, boîtes) dans la scène « bouteille ».
    decor.visible = !on && !studioShown; stage.group.visible = studioShown && !on; key.visible = !on;
    for (const c of objRoot.children) if (!objects.some((o) => o.native === c || o.custom === c)) c.visible = !on;
    if (on) {
      const white = new Scene(); white.background = new Color(1, 1, 1);
      const sph = new Mesh(new SphereGeometry(10, 16, 8), new MeshBasicNodeMaterial({ color: 0xffffff, side: BackSide }));
      white.add(sph);
      scene.environment = pmrem.fromScene(white, 0).texture;
      scene.environmentIntensity = 1; scene.background = new Color(1, 1, 1);
    } else { scene.environment = labEnvironment(); scene.environmentIntensity = studioShown ? state.studio.env : 0.6; scene.background = new Color(0x1d1f24); }
  },
  /** Sans environnement ni lumière directe : la sortie = backdrop (vues de debug lisibles). */
  debugScene(on: boolean) {
    key.visible = !on;
    scene.environment = on ? null : labEnvironment();
  },
  /** Rend la vue courante (mode natif ou custom) dans une cible HalfFloat, AVANT tone mapping. */
  async renderLinear(mode: 'native' | 'custom' | 'pipeline'): Promise<{ w: number; h: number; data: Float32Array }> {
    const s = renderer.getDrawingBufferSize(new Vector2());
    if (linearRT.width !== s.x || linearRT.height !== s.y) linearRT.setSize(s.x, s.y);
    key.shadow.needsUpdate = true;
    updateCaustics();
    if (mode === 'native') { image.reset(); showNative(); } else { showCustom(); manager.capture(scene, camera); }
    if (mode === 'pipeline') {
      // Pipeline avec les étages de l'état (sans tone mapping : sortie linéaire comparable au rendu direct).
      // Compilation attendue avant le rendu : sinon frames noires (voir ImagePipeline.configure).
      image.configure(imageFlags()); image.jitter = state.image.jitter;
      updateDofFocus();
      image.setOutputTransform(false);
      await image.prepare();
      renderer.setRenderTarget(linearRT);
      image.render();
      renderer.setRenderTarget(null);
      image.setOutputTransform(true);
    } else {
      renderer.setRenderTarget(linearRT);
      image.reset();
      renderer.render(scene, camera);
    }
    renderer.setRenderTarget(null);
    applyModeVisibility();
    return { w: linearRT.width, h: linearRT.height, data: await readTargetFloats(linearRT) };
  },
  caustics, gi, scheduler, image,
  /**
   * Tests (T59) : petit émetteur ponctuel de luminance k, en (x, y, z) monde, ajouté à la scène ou retiré. Sert de
   * pixel très lumineux isolé pour mesurer le bloom (le rétroéclairage est trop sombre après le verre).
   */
  setTestEmitter(on: boolean, k = 40, pos: [number, number, number] = [-1.2, 2.4, -0.4]): void {
    testEmitter?.removeFromParent();
    testEmitter = null;
    if (!on) return;
    testEmitter = new Mesh(new SphereGeometry(0.01, 12, 8), new MeshBasicNodeMaterial({ color: new Color(k, k, k) }));
    testEmitter.position.set(...pos);
    scene.add(testEmitter);
  },
  /** Pipeline d'image (C16) : étages et paramètres (applique le tone mapping et les uniforms). */
  /** Construit le graphe des étages courants et attend sa compilation (avant tout rendu « pipeline » présenté). */
  async prepareImage(): Promise<void> { image.configure(imageFlags()); image.jitter = state.image.jitter; updateDofFocus(); await image.prepare(); },
  setImage(o: Partial<typeof state.image>) { Object.assign(state.image, o); state.image.on = state.image.on && !aaOn; applyTone(); applyImageParams(); panel.refreshAll(); },
  /** Bouteille de la scène « bouteille » (null ailleurs) : profil, métrique UV, dimensions. */
  get bottle(): Bottle | null { return bottle; },
  /** Surface mouillée : options (fusionnées) et application ; auto = mise à jour par la boucle. */
  setWet(o: Partial<typeof state.wet>) { Object.assign(state.wet, o); applyWet(); panel.refreshAll(); },
  wet(i = 0) { return objects[i]?.wet ?? null; },
  /** Classe WetGlass (tests : instances indépendantes sur le maillage d'un verre). */
  WetGlass,
  wetStep(n: number, dt = 1 / 30, i = 0) { const w = objects[i]?.wet; if (w) for (let k = 0; k < n; k++) w.update(dt); },
  async readWet(i = 0, which: 'state' | 'height' = 'state') { const w = objects[i]!.wet!; const rt = which === 'state' ? w.stateTarget : w.height; return { w: rt.width, h: rt.height, data: await readTargetFloats(rt) }; },
  /** Lecture des cartes d'une instance WetGlass quelconque (tests). */
  async readWetOf(w: WetGlass, which: 'state' | 'height' = 'height') { const rt = which === 'state' ? w.stateTarget : w.height; return { w: rt.width, h: rt.height, data: await readTargetFloats(rt) }; },
  /** Maillage du verre i (pour construire une instance WetGlass de test). */
  glassMesh(i = 0): Mesh { return objects[i]!.custom; },
  setShadows(on: boolean, halfAngleDeg?: number) { state.shadows = on; if (halfAngleDeg !== undefined) { state.sunAngle = halfAngleDeg; state.causticsSoftness = halfAngleDeg; pcss.halfAngle.value = halfAngleDeg; } panel.refreshAll(); },
  setForceAll(on: boolean) { state.forceAll = on; },
  /** Géométrie GI explicite (tests) : 'scene' = défaut, 'none' = BVH vide, 'floor' = sol seul. */
  giGeometry(kind: 'scene' | 'none' | 'floor' | 'decor') {
    const floorMesh = decor.children.find((c) => (c as Mesh).geometry?.type === 'PlaneGeometry' && c.rotation.x !== 0) as Mesh;
    gi.setGeometry(kind === 'scene' ? giMeshes() : kind === 'floor' ? [floorMesh] : kind === 'decor' ? decor.children.filter((c) => (c as Mesh).isMesh) as Mesh[] : []);
  },
  /** Décor visible ou non (sans toucher l'environnement). */
  showDecor(floorOnly: boolean) { for (const c of decor.children) c.visible = !floorOnly || (c as Mesh).geometry?.type === 'PlaneGeometry' && c.rotation.x !== 0; },
  setGI(on: boolean, opts: { bounce?: boolean; specOcc?: boolean } = {}) { state.gi = on; if (opts.bounce !== undefined) state.giBounce = opts.bounce; if (opts.specOcc !== undefined) state.giSpecOcc = opts.specOcc; updateGI(); panel.refreshAll(); },
  /** Fait converger la GI (n frames de tracé sans rendu). */
  async convergeGI(n: number) { state.gi = true; if (!gi.bvh) gi.setGeometry(giMeshes()); updateGI(); gi.reset(); gi.update(scene, key, n); gi.restartAverage(); gi.update(scene, key, n); await (renderer.backend as unknown as { device: { queue: { onSubmittedWorkDone(): Promise<void> } } }).device.queue.onSubmittedWorkDone(); },
  setCaustics(on: boolean, dispersion = state.causticsDispersion) { state.caustics = on; state.causticsDispersion = dispersion; panel.refreshAll(); },
  /** Tests : réglage des options douces (softness en degrés, accumulate). */
  setCausticsOptions(o: { softness?: number; accumulate?: boolean }) { if (o.softness !== undefined) state.causticsSoftness = o.softness; if (o.accumulate !== undefined) state.causticsAccumulate = o.accumulate; panel.refreshAll(); },
  /** Tests : n mises à jour des caustiques (n frames d'accumulation, sans rendu de scène). */
  causticsUpdates(n: number) { for (let i = 0; i < n; i++) updateCaustics(); },
  setLight(az: number, el: number) { state.lightAz = az; state.lightEl = el; applyLight(); panel.refreshAll(); },
  async readCausticMap(update = true) { if (update) updateCaustics(); return { w: caustics.map.width, h: caustics.map.height, data: await readTargetFloats(caustics.map) }; },
  async readGroupTarget(i: number, which: 'clean' | 'backside') {
    const g = objects[i]!.group; const rt = which === 'clean' ? g.clean : g.backsideTarget;
    return { w: rt.width, h: rt.height, data: await readTargetFloats(rt) };
  },
  async shader(i: number, which: 'native' | 'custom') {
    const o = objects[i]!; const mesh = which === 'native' ? o.native : o.custom;
    if (which === 'native') showNative(); else showCustom();
    const s = await renderer.debug.getShaderAsync(scene, camera, mesh);
    applyModeVisibility();
    return s;
  },
  /** Passes plein écran (QuadMesh) et maillages du splat des caustiques, passes de la surface mouillée : chacun avec sa caméra de rendu (lint WGSL). */
  debugMeshes(): { name: string; mesh: Mesh; camera: Camera }[] {
    const out: { name: string; mesh: Mesh; camera: Camera }[] = [];
    caustics.debugQuads.forEach((q, i) => out.push({ name: `caustiques.accumulation${i}`, mesh: q, camera: q.camera }));
    caustics.debugSplatMeshes.forEach((m, i) => out.push({ name: `caustiques.splat${i}`, mesh: m, camera }));
    objects.forEach((o, i) => o.wet?.debugQuads.forEach((q, k) => out.push({ name: `surface${i}.passe${k}`, mesh: q, camera: q.camera })));
    // Quad de sortie du pipeline d'image (son WGSL contient le SSR, le DoF et le bloom en entrée de sortie).
    if (state.image.on) {
      const q = (image.pipeline as unknown as { _quadMesh: Mesh & { camera: Camera } })._quadMesh;
      out.push({ name: 'image.sortie', mesh: q, camera: q.camera });
    }
    return out;
  },
  /** WGSL des nœuds de calcul des caustiques : lu dans le cache de nœuds du renderer (API interne, non publique). */
  computeShaders(): { name: string; code: string }[] {
    const nodes = (renderer as unknown as { _nodes: { getForCompute(n: unknown): { computeShader: string } } })._nodes;
    return caustics.debugComputes.map((c, i) => ({ name: `caustiques.trace${i}`, code: nodes.getForCompute(c).computeShader }));
  },
  reverseGroups() {
    for (const o of objects) manager.removeGroup(o.group);
    for (const o of [...objects].reverse()) o.group = manager.addGroup(o.custom, { captureSamples: state.P.captureMSAA ? 4 : 1 });
    applyParams();
  },
  renderOnce() { renderFrame(); },
  dbSize(): [number, number] { const v = renderer.getDrawingBufferSize(new Vector2()); return [v.x, v.y]; },
};
(window as unknown as { __lab: typeof lab }).__lab = lab;
document.documentElement.dataset.ready = '1';
