import { mountSceneTools } from './sceneTools.js';
import { advancedRendering, localRenderModes, changeRenderMode, takeRenderSnapshot } from '../render/render-mode.js';
import { studioReflectionsFactory, studioReflectionsLimits } from '../render/scene-reflections.js';
// Page Studio (C18) : la bouteille givrée en plein écran, un panneau « LIVE STUDIO » (givre, CO₂, rétroéclairage) et une
// chorégraphie de caméra en boucle de 30 s. Tout le rendu vient de src/studio/assemble.ts (scène partagée avec le banc).
// Temps simulé : la page avance sur `simT` (secondes simulées). En direct, simT suit le temps réel (dt borné) ; les
// tests et la capture vidéo appellent `advance` (pas fixes, sans horloge murale), ce qui rend les résultats reproductibles.
import {
  WebGPURenderer, Scene, PerspectiveCamera, Color, Vector2, Vector3, Quaternion, Raycaster, Plane, ACESFilmicToneMapping, AgXToneMapping, NeutralToneMapping, type ToneMapping, MeshBasicNodeMaterial, type Object3D,
} from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  buildBottleScene, shadowCausticsMemory, STUDIO_DEFAULTS, STUDIO_DEFAULTS_C18, STUDIO_REFLETS_NETS, type BottleScene, type StudioSettings,
} from './assemble.js';
import { BOTTLE_MODELS, createBottle, type BottleModel } from './bottle.js';
import { CEDEA_LABELS, isCedea, isSparkling, prepareCedeaLogos } from './cedea.js';
import { mountLightPainter } from './lightPainter.js';
import { mountCedeaSoftbox } from './cedeaSoftbox.js';
import { PLATES, plateLook, type PlateId } from './plates.js';
import { prepareStagerTextile } from './stager-textiles.js';
import { prepareSatin } from './satin.js';
import { RenderSleep } from './idle.js';
import { toast } from './toast.js';
import { SettingsHistory, labelOf, storedLooks, storeLooks, parseLook, lookFile, encodeLook, decodeLook, type HistoryEntry, type Look } from './history.js';
import { CommandPalette, ShortcutHelp, type Command } from './palette.js';
import { CompareCurtain } from './compare.js';
import { detectGpuTier, type AdapterInfoLike } from '../render/gpuTier.js';
import type { GlassSamples } from '../glass/index.js';
import { setGlassOpticsDefaults } from '../glass/glassOptics.js';
import { bindClothDrag } from './clothDrag.js';
import { TYPE_FACES, type Face } from './liquidType.js';
import { TEXTILE_DEFAULTS, TEXTILE_MIN, TEXTILE_MAX, type TextileSettings } from './textile-controls.js';
import { mountEnginePanel, mountLensPanel } from './engine.js';
import { GOBOS, type GoboId } from './shafts.js';
import { createPathTracer, PT_STATUS_LABEL, type PathTracer } from './pathtracer.js';
import { createThreeGpuTracer } from './threeGpuTracer.js';
import { Panel } from '../lab/ui.js';
import { applyReference, listReferences, loadReference, mountReferencePanel, referenceBottle, referenceCamera, referenceSettings } from './reference.js';
import { DRINKS, DRINK_IDS, type Drink } from './foam.js';
import {
  FONTS, PATTERN_SCALE_RANGE, layerId, newLayer, registerFont, sanitizeLayer, wrapDeg, type Finish, type Layer, type LayerKind,
} from './layers.js';
import { LENSES } from '../render/lens.js';
import { createFreeCamera, FREE_CAMERA_HELP } from '../render/freeCamera.js';
import { STUDIO_OBJECTS, createStudioObject, type StudioObject, type StudioObjectId } from './objects.js';
import { BAR_STRIP_LIGHTS } from './barware.js';
import { FRUIT_DEFAULTS } from './fruits.js';
import { createFruitSoftness, type FruitSoftness } from './fruitSoft.js';
import { createFruitPeeling, type FruitPeeling } from './fruitPeel.js';
import { burleyCdf, burleyInverseCdf, burleyProfile, burleyTransmittance } from '../render/subsurface.js';
import { BOKEH_DEFAULTS, BOKEH_MIN, BOKEH_MAX, DECORS, decorDef, type BokehSettings, type DecorId } from './decor.js';
import { HALL_WATER_DEFAULTS, HALL_WATER_MIN, HALL_WATER_MAX, type HallWaterSettings } from './hall-water-controls.js';
import { exportSceneEXR, downloadEXR, type EXRCompression } from '../render/exportEXR.js';
import { DynamicResolution } from '../render/dynamicResolution.js';
import { ObjectManipulation } from './manipulation.js';
import { StudioLightmap, LIGHTMAP_QUALITY, type LightmapQuality } from './lightmap.js';
import { mountImportedObjects } from './importedObjectControls.js';
import { Polarizer } from '../render/polarizer.js';
import { GpuFrameTime, timestampOptions } from '../render/gpuFrameTime.js';
import { interiorColors, type InteriorMode } from './glassInterior.js';
import { createPrismEnvironment, PRISM_BOXES } from './prismStudio.js';
import { ImportedSkin } from './importedSkin.js';
import { PRISM_DEFAULT_GLASS, PRISM_GLASSES, PRISM_HAZE, TILT_RANGE, minimumDeviationTilt, type PrismTrace } from './prismBeam.js';

// ============================================================================ chorégraphie
/** Boucle de la chorégraphie (s) et durée d'un plan (8 plans). */
const LOOP_S = 30;
const SHOT_S = LOOP_S / 8;
/** Une interaction (orbite, molette, curseur) suspend la chorégraphie pendant ce temps (s simulées). */
const SUSPEND_S = 10;
/** Fondu entre la pose de l'utilisateur et la chorégraphie à la reprise (s). */
const BLEND_S = 1.5;
/** Apparition du givre à la sortie du frigo (s simulées). */
const FROST_RAMP_S = 3;
/**
 * Débouchage (C22) : plan large sur le goulot (le jet monte d'environ 2 m), pris au clic. Le bouchon saute quand la caméra
 * y est (POP_LEAD_S), le plan dure POP_HOLD_S après, puis la chorégraphie reprend (fondu).
 */
const POP_SHOT = { p: new Vector3(3.3, 1.35, 4.6), tg: new Vector3(0, 0.95, 0) };
const POP_LEAD_S = 1.2;
const POP_HOLD_S = 9;

/** Poses de caméra des 8 plans : position et cible (m). L'axe des plans de face est celui de l'étiquette (atan2(x, z) ≈ 0,61 rad). */
const SHOTS: readonly { p: readonly [number, number, number]; t: readonly [number, number, number] }[] = [
  { p: [1.95, 1.2, 2.75], t: [0, 0.5, 0] },     // 1 plan d'ouverture : l'objet remplit le cadre
  { p: [1.15, 1.05, 1.55], t: [0, 0.62, 0] },   // 2 descente le long du corps
  { p: [0.95, 0.62, 1.35], t: [0, 0.52, 0] },   // 3 étiquette
  { p: [0.6, 1.25, 0.95], t: [0, 0.92, 0] },    // 4 goulot et mousse
  { p: [0.95, 2.05, 1.3], t: [0, 1.0, 0] },     // 5 capsule en plongée
  { p: [1.0, 0.24, 1.15], t: [0, 0.12, 0] },    // 6 base et flaque
  { p: [-1.0, 0.14, 1.55], t: [0, 0.8, 0] },    // 7 contre-plongée
  { p: [-1.7, 1.6, 3.2], t: [0, 0.5, 0] },      // 8 retour au large
];

/**
 * Objet du lab ou bière (?objet=…) : les plans de la bouteille visent son goulot et son étiquette ; à la place, un
 * balancement lent autour de l'objet en LOOP_S (rayon `radius`, 2,6 par défaut ; hauteur qui ondule), cible à
 * mi-hauteur. Azimut borné à celui des plans de la bouteille (−0,5 à 0,7 rad) : au-delà, on voit le bord du cyclorama.
 */
function objectPoseAt(t: number, height: number, radius: number): { p: Vector3; tg: Vector3 } {
  const a = 0.1 + 0.6 * Math.sin((2 * Math.PI * t) / LOOP_S);
  const y = (0.95 + 0.35 * Math.sin((4 * Math.PI * t) / LOOP_S)) * radius / 2.6;
  return { p: new Vector3(radius * Math.sin(a), y, radius * Math.cos(a)), tg: new Vector3(0, 0.45 * height, 0) };
}

/** Spline de Catmull-Rom cyclique à travers les poses (une par plan) : position et cible, à l'instant `t` (s). */
function poseAt(t: number): { p: Vector3; tg: Vector3 } {
  if (bs.object?.lettering && !bs.clothCorners) {
    // Cadre les deux étages du socle (plateau bas plus large que l'inscription) et le godet au-dessus des lettres.
    const distance = Math.max(2.0, 1.12 / (Math.tan(baseFov * Math.PI / 360) * camera.aspect));
    return { p: new Vector3(0.18, 0.66, distance), tg: new Vector3(0, bs.stage.socleTop + 0.33, 0) };
  }
  if (bs.clothCorners) {
    // Garder les deux coins dans le cadre, y compris avec le champ vertical plafonné sur téléphone.
    const halfWidth = Math.tan(baseFov * Math.PI / 360) * camera.aspect;
    const distance = Math.max(3.55, 1.45 / halfWidth);
    return { p: new Vector3(0.42, 1.13, distance), tg: new Vector3(-0.15, 0.57, -0.16) };
  }
  if (bs.object) {
    // Wide frames need more distance once the portrait vertical FOV reaches its 55° cap.
    const portrait = bs.object.eyewear ? Math.max(1, .75 / camera.aspect) : 1;
    return objectPoseAt(t, objectHeight, (bs.object.orbit ?? 2.6) * portrait);
  }
  const s = ((((t % LOOP_S) + LOOP_S) % LOOP_S) / SHOT_S);
  const i = Math.floor(s), f = s - i;
  const at = (k: number) => SHOTS[((k % 8) + 8) % 8]!;
  const cr = (a: number, b: number, c: number, d: number): number =>
    0.5 * (2 * b + (-a + c) * f + (2 * a - 5 * b + 4 * c - d) * f * f + (-a + 3 * b - 3 * c + d) * f * f * f);
  const out = (key: 'p' | 't'): Vector3 => {
    const q0 = at(i - 1)[key], q1 = at(i)[key], q2 = at(i + 1)[key], q3 = at(i + 2)[key];
    return new Vector3(cr(q0[0], q1[0], q2[0], q3[0]), cr(q0[1], q1[1], q2[1], q3[1]), cr(q0[2], q1[2], q2[2], q3[2]));
  };
  return { p: out('p'), tg: out('t') };
}

// ============================================================================ page
const host = document.getElementById('canvas-host') as HTMLElement;
const qs = new URLSearchParams(location.search);
const renderSnapshot = takeRenderSnapshot();

/** Garde-fou du démarrage : script classique de index.template.html, actif avant ce module. */
const boot = (window as unknown as { __studioBoot: {
  noWebGPU: string; fail(code: string, message: string): void; remember(message: string): void;
  setGPU(gpu: string): void; step(label: string): void; ready(): void; deviceLost(info: { reason?: string; message?: string }): void;
} }).__studioBoot;

function fail(msg: string): never {
  boot.fail('R01', msg);
  throw new Error(msg);
}

if (!('gpu' in navigator)) fail(boot.noWebGPU);

// Pas de MSAA du canevas : le pipeline d'image (TRAA, copies de profondeur) l'exige.
// Fruits, Newton SSR et cumul RectAreaLightShadow + XeGTAO : relever les limites WebGPU si l'adaptateur les supporte.
const adapter = await navigator.gpu?.requestAdapter();
const adapterLimits = adapter?.limits;
// GPU modeste (mobile, intégré, logiciel) : départ en Équilibré et résolution automatique (voir plus bas, « démarrage »).
const gpuTier = detectGpuTier((adapter as unknown as { info?: AdapterInfoLike } | null | undefined)?.info);
// Verre plein et bouteilles remplies : sortie exacte du rayon et dispersion spectrale (glassOptics.ts, banc
// tools/bench-refraction.mjs contre Mutracer). Sortie exacte : +0 à 0,3 ms en 1080p sur RTX 4080, coupée sur un GPU
// modeste (rétablissable dans le volet Moteur) ; le spectral garde les trois lectures. `?sortie=`, `?spectre=` (0 ou 1).
setGlassOpticsDefaults({ exit: gpuTier.tier !== 'modeste', spectral: true });
const deviceLimits: Record<string, number> = {};
const maxBytes = adapterLimits?.maxColorAttachmentBytesPerSample ?? 0;
if (maxBytes >= 64) deviceLimits.maxColorAttachmentBytesPerSample = 64;
else if (maxBytes >= 48) deviceLimits.maxColorAttachmentBytesPerSample = 48;
else if (maxBytes >= 40) deviceLimits.maxColorAttachmentBytesPerSample = 40;
if ((adapterLimits?.maxSampledTexturesPerShaderStage ?? 0) >= 24) {
  deviceLimits.maxSampledTexturesPerShaderStage = 24;
}
if ((adapterLimits?.maxSamplersPerShaderStage ?? 0) >= 24) {
  deviceLimits.maxSamplersPerShaderStage = 24;
}
const mergedLimits = { ...(studioReflectionsFactory ? studioReflectionsLimits : {}), ...deviceLimits };
const renderer = new WebGPURenderer({ antialias: false, ...timestampOptions(!qs.has('nots')),
  requiredLimits: Object.keys(mergedLimits).length > 0 ? mergedLimits : undefined });
try { await renderer.init(); } catch (e) { fail(`Initialisation WebGPU impossible : ${(e as Error).message}`); }
if (!(renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend) fail('Ce navigateur n’a pas pu activer WebGPU sur cet appareil. Vérifiez qu’il est à jour et que l’accélération matérielle est activée.');
{
  // Types WebGPU absents du projet : forme minimale.
  const device = (renderer.backend as unknown as { device: EventTarget & { adapterInfo?: { vendor?: string; architecture?: string; description?: string } } }).device;
  const gpu = device.adapterInfo;
  boot.setGPU([gpu?.vendor, gpu?.architecture, gpu?.description].filter(Boolean).join(' '));
  device.addEventListener('uncapturederror', (ev) => boot.remember((ev as Event & { error: { message: string } }).error.message));
  const owner = renderer as unknown as { onDeviceLost(info: { reason?: string; message?: string }): void };
  const logDeviceLoss = owner.onDeviceLost;
  owner.onDeviceLost = (info) => { logDeviceLoss.call(renderer, info); boot.deviceLost(info); };
}
boot.step('Préparation de la scène…');
// Fruits : Khronos PBR Neutral garde la teinte des couleurs très saturées (groseille, orange) là où ACES les écrase
// (canal vert à 0) ; ?tm=aces|agx|neutral pour toute page.
const TONE_PARAM: Record<string, ToneMapping> = { aces: ACESFilmicToneMapping, agx: AgXToneMapping, neutral: NeutralToneMapping };
renderer.toneMapping = TONE_PARAM[qs.get('tm') ?? ''] ?? (qs.get('objet')?.startsWith('fruit-') ? NeutralToneMapping : ACESFilmicToneMapping);
renderer.toneMappingExposure = 1.0;
host.append(renderer.domElement);

const scene = new Scene();
/** Filtre polarisant de l'objectif : branché sur les matériaux à sa première mise en place. */
const polarizer = new Polarizer();
scene.background = new Color(0x1d1f24);
const camera = new PerspectiveCamera(30, 1, 0.1, 100);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
/** Distances de l'orbite (sans le recul de l'objectif). */
const ORBIT_MIN = 0.5, ORBIT_MAX = 9;
controls.minDistance = ORBIT_MIN;
controls.maxDistance = ORBIT_MAX;
controls.maxPolarAngle = Math.PI * 0.49;
controls.target.set(0, 0.5, 0);

// ?nossr : réflexions d'écran coupées (compilateurs qui refusent le shader SSR, voir README : FXC sous Windows).
// ?c18 : réglages d'avant C20 (tests et planche avant/après ; le rendu est celui de master).
// ?noenvbox : sans les boîtes du verre (envBoxes vide : le verre reflète l'environnement de la scène ; test T81).
// ?nette : reflets d'avant les boîtes à diffuseur (boîte frontale nette, buée de même rugosité, voile blanc ; test T82).
const base: StudioSettings = qs.has('c18') ? STUDIO_DEFAULTS_C18 : STUDIO_DEFAULTS;
const base1: StudioSettings = qs.has('nette') ? { ...base, ...STUDIO_REFLETS_NETS } : base;
const base2: StudioSettings = qs.has('noenvbox') ? { ...base1, envBoxes: [] } : base1;
// ?nograin : sans le givre fin (graphe du verre de T82 ; test T83).
const base3: StudioSettings = qs.has('nograin') ? { ...base2, wet: { ...base2.wet, grain: 0 } } : base2;
// ?modele=… : modèle de bouteille (src/studio/bottle.ts) ; les autres réglages du panneau sont lus plus bas.
const qModel = qs.get('modele') as BottleModel | null;
const base4: StudioSettings = qModel && BOTTLE_MODELS.includes(qModel)
  ? { ...base3, model: qModel, ...(isCedea(qModel) ? { co2: isSparkling(qModel) ? 0.35 : 0, frost: 0 } : {}) } : base3;
// ?decor=… : décor (src/studio/decor.ts) ; chacun (sauf « studio ») apporte son soleil, bas et de devant (caustiques sur le mur).
const qDecor = qs.get('decor');
const decor: DecorId = DECORS.some((d) => d.id === qDecor) ? (qDecor as DecorId) : 'studio';
if (decor === 'bokeh') scene.background = new Color('#020607');
// ?ombres=haute : ombres et caustiques en haute définition (volet Graphismes) ; tailles des cartes fixées à la construction.
const SHADOWS_HQ = qs.get('ombres') === 'haute';
const decorSun = decorDef(decor).sun;
// ?objet=… : objet du lab à la place de la bouteille (catégorie « Objets du lab », src/studio/objects.ts).
const qObject = qs.get('objet') as StudioObjectId | null;
const DRAGON_URL = (document.querySelector('meta[name="dragon-url"]') as HTMLMetaElement | null)?.content ?? 'dragon.bin';
let object: StudioObject | null = null;
if (qObject && STUDIO_OBJECTS.some((o) => o.id === qObject)) {
  try { object = await createStudioObject(qObject, DRAGON_URL); } catch (e) { console.warn(`Objet « ${qObject} » indisponible : ${(e as Error).message}`); }
}
const settings: StudioSettings = {
  ...base4,
  sun: decorSun ?? base4.sun,
  envBoxes: object?.barContents && base4.envBoxes.length ? [...base4.envBoxes, ...BAR_STRIP_LIGHTS] : base4.envBoxes,
};
// Lampe à pétrole : fumée sur des grilles de moitié sur un GPU modeste (oilLamp.ts).
if (object?.lamp) object.lamp.modest = gpuTier.tier === 'modeste';
// ?reference=… : référence réelle (C23, src/studio/reference.ts ; fiches et photos dans assets/references/, hors dépôt) :
// bouteille relevée sur la photo, étiquette, boisson, fond et prise de vue, photo à côté du rendu.
const reference = qs.has('reference') && !object ? await loadReference(qs.get('reference')!) : null;
if (isCedea(settings.model) && !object) await prepareCedeaLogos();
await Promise.all([prepareStagerTextile(decor), prepareSatin(decor)]);
// ?rayons=1 / 0 : rayons de lumière, poussière et cache du soleil (actifs d'office avec le décor « atelier ») ;
// ?cache=… : motif du cache (src/studio/shafts.ts).
const qCache = qs.get('cache') as GoboId | null;
const bs: BottleScene = buildBottleScene(renderer, scene, camera, {
  ssr: !qs.has('nossr'), pedestalMirror: qs.get('miroir') !== '0', settings: reference ? referenceSettings(settings, reference) : settings, object, decor,
  godrays: qs.has('rayons') ? qs.get('rayons') !== '0' : decorDef(decor).godrays ?? false,
  // ?gi=1 / 0 : lumière indirecte en espace écran ; ?contact=1 / 0 : ombres de contact du soleil ; ?ao=1 / 0 : XeGTAO ; ?rectshadows=1 / 0 : ombres des boîtes à lumière.
  ...(qs.has('gi') ? { gi: qs.get('gi') !== '0' } : {}), ...(qs.has('contact') ? { contactShadows: qs.get('contact') !== '0' } : {}),
  ...(qs.has('ao') ? { ao: qs.get('ao') !== '0' } : {}), ...(qs.has('rectshadows') ? { rectShadows: qs.get('rectshadows') !== '0' } : {}),
  shafts: qCache && GOBOS.some((g) => g.id === qCache) ? { gobo: qCache } : undefined,
  highQuality: SHADOWS_HQ,
  modest: gpuTier.tier === 'modeste',
  bottle: reference ? referenceBottle(reference) ?? undefined : undefined,
});
/** Diffusion sous la surface des GLB (peau, cire), branchée au premier objet qui en porte. */
const skin = new ImportedSkin(renderer, bs.image, bs.key);
// Construct before asynchronous panel setup: the existing pop-button timer can run during asset loading.
const manipulation = new ObjectManipulation(bs, scene, camera, renderer.domElement, controls, suspend,
  () => !object?.fruit && !object?.cake && !object?.lettering && !object?.prism && !object?.aim && !object?.inflatable && !pt.active && !exrBusy && !S.free && !S.camera && !!(document.getElementById('label-opts') as HTMLElement).hidden,
  () => setHandling(true));
/** Fruits scannés mous sous le pointeur (src/studio/fruitSoft.ts) ; null hors des scènes qui en contiennent. */
let fruitSoft: FruitSoftness | null = null;
let loupeHeld = false;
/** Agrume à éplucher (src/studio/fruitPeel.ts) ; null hors de sa scène. */
let fruitPeel: FruitPeeling | null = null;
/** Haut de l'objet au-dessus du socle, capot compris (tour de la chorégraphie). */
const objectHeight = object
  ? object.height ?? Math.max(...[object.geometry, object.cap?.geometry].filter((g) => !!g).map((g) => (g!.computeBoundingBox(), g!.boundingBox!.max.y))) + object.y
  : 1;
/**
 * Parfum et objet du lab : à température ambiante, ni buée ni givre tant que l'interrupteur du givre est coupé (sans
 * buée, ni gouttes ni coulures, donc pas de flaque au pied). L'objet du lab n'a pas d'interrupteur : toujours sec.
 */
const ROOM_TEMP = ['parfums', 'objets', 'lunettes', 'fruits'].includes(STUDIO_OBJECTS.find((o) => o.id === object?.id)?.category ?? '');

// ?spectre=fixe : caustiques à trois indices fixes (le Studio est en spectre continu) ; ?etalement=… : facteur sur leur
// écart d'indice (franges exagérées).
if (qs.has('spectre')) bs.caustics.options.spectrum = qs.get('spectre') !== 'fixe';
bs.caustics.options.dispersionScale = Number.isFinite(Number(qs.get('etalement'))) && qs.has('etalement') ? Math.min(40, Math.max(0, Number(qs.get('etalement')))) : 1;

// ---------------------------------------------------------------- réglages en direct
// État du panneau, lu dans l'adresse (givre, co2, retro, lum, dir, teinte, amb, buee, gouttes, plaque) et réécrit à
// chaque changement : un rechargement (changement de modèle) ou un lien partagé retrouve la même scène.
const num = (k: string, d: number, lo: number, hi: number): number => {
  const v = Number(qs.get(k));
  return qs.has(k) && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d;
};
const qPlate = qs.get('plaque') as PlateId | null;
/** Plaque sans `plaque` dans l'adresse : celle de l'objet (loupe : laque blanche), sinon la laque noire. */
const defaultPlate: PlateId = object?.plate ?? 'laque';
/** Objectif proposé à la première activation du mode caméra : le 50 mm, focale « normale » du plein format. */
const DEFAULT_LENS = 'ef50';
/**
 * Givre à l'ouverture : coupé (l'interrupteur de la bande le rétablit), sauf une bière, servie fraîche : buée et gouttes
 * dès l'ouverture ; ?c18 garde le givre de master (avant/après).
 */
const FROST_DEFAULT = object?.barContents ? 0.6 : qs.has('c18') || object?.id.startsWith('biere-') ? settings.frost : 0;
const CO2_DEFAULT = object?.barContents?.bubbles ? 0.58 : settings.co2;
/** Vitesse maximale du plateau tournant (tr/min), celle des curseurs `c-turn` et `c-live-turn` du gabarit. */
const TURN_MAX = 10;
/** Résolution de rendu : part de la résolution native (densité de l'écran bornée à 2, ou 1 sur GPU modeste). */
const NATIVE_DPR = Math.min(window.devicePixelRatio, gpuTier.tier === 'modeste' ? 1 : 2);
const rakingFromURL = qs.get('eclairage') === 'rasant';
/** Ambiance de départ : celle du décor (atelier sombre), sinon 1. */
// Fruits : ambiance et soleil baissés, le contre-jour et la lumière qui traverse les fruits portent l'image.
const AMBIENT_DEFAULT = object?.fruit ? 0.55 : decorDef(decor).ambient ?? 1;
const S = {
  bokeh: {
    speed: num('vagues-vitesse', BOKEH_DEFAULTS.speed, 0, BOKEH_MAX.speed),
    amplitude: num('vagues-amplitude', BOKEH_DEFAULTS.amplitude, 0, BOKEH_MAX.amplitude),
    density: num('paillettes-densite', BOKEH_DEFAULTS.density, 0, BOKEH_MAX.density),
    size: num('paillettes-taille', BOKEH_DEFAULTS.size, BOKEH_MIN.size, BOKEH_MAX.size),
    blur: num('paillettes-flou', BOKEH_DEFAULTS.blur, BOKEH_MIN.blur, BOKEH_MAX.blur),
    brightness: num('paillettes-brillance', BOKEH_DEFAULTS.brightness, 0, BOKEH_MAX.brightness),
  },
  raking: rakingFromURL,
  frost: num('givre', FROST_DEFAULT, 0, 1), res: num('res', gpuTier.tier === 'modeste' ? 0 : 1, 0, 1), co2: num('co2', CO2_DEFAULT, 0, 1), backlight: num('retro', settings.backlight, 0, 2),
  light: num('lum', object?.fruit ? 0.6 : 1, 0, 2), azimuth: num('dir', settings.sun.az, -180, 180), warmth: num('teinte', 0, -1, 1), ambient: num('amb', AMBIENT_DEFAULT, 0, 2),
  fog: qs.get('buee') !== '0',
  // Fruits : secs par défaut (les perles d'eau sont un choix de prise de vue).
  drops: qs.has('gouttes') ? qs.get('gouttes') !== '0' : !object?.fruit,
  /** Taille des gouttes (échelle `scale` de la surface mouillée) : curseur de la bande et du panneau Moteur. */
  dropScale: num('gouttes-taille', settings.wet.scale, 0.5, 6),
  /** Plateau tournant : socle et objet tournent autour de l'axe vertical (tours par minute, 0 = arrêté). */
  turn: num('tournant', 0, 0, TURN_MAX),
  plate: (qPlate && qPlate in PLATES ? qPlate : defaultPlate) as PlateId,
  /**
   * Mode caméra (bouton « Caméra », facultatif) : objectif simulé et mise au point au clic. Par défaut, vue d'orbite
   * (caméra virtuelle, net sur la cible). Un ancien lien avec ?objectif=… ouvre en mode caméra.
   */
  camera: qs.get('cam') === '1' || qs.has('objectif'),
  /** Caméra libre (?vue=libre) : ZQSD, W et C, regard au glisser ; sinon, orbite autour de la cible. */
  free: qs.get('vue') === 'libre',
  /** Objectif du mode caméra (identifiant de lens.ts) et diaphragmes fermés depuis la pleine ouverture. */
  lens: LENSES.some((l) => l.id === qs.get('objectif')) ? qs.get('objectif')! : DEFAULT_LENS,
  stops: num('diaph', 0, 0, 8), keepFraming: qs.get('cadrage') !== '0',
  /** Filtre polarisant du mode caméra (?polariseur=<orientation en degrés>) et orientation de son axe. */
  polar: qs.has('polariseur'), polarAngle: num('polariseur', 0, 0, 180),
  /** Fonte des glaçons du bac (canettes), 0 = sortis du congélateur ; au fil du temps (interrupteur du curseur). */
  melt: num('fonte', 0, 0, 1), meltAuto: qs.get('fondre') === '1',
  /** Affichage en fil de fer (menu du compteur d'images). */
  wire: qs.get('filaire') === '1',
};
if (rakingFromURL) {
  if (!qs.has('lum')) S.light = 1.5;
  if (!qs.has('dir')) S.azimuth = -65;
  if (!qs.has('amb')) S.ambient = 0.04;
  if (!qs.has('retro')) S.backlight = 0;
}
// Étiquette en calques (src/studio/layers.ts) : gardée dans ce navigateur (calques, images, polices importées), trop
// lourde pour l'adresse. ?marque=… remplace le texte du calque « marque » de l'étiquette d'origine.
const LABEL_KEY = 'studio.etiquette.calques' + (isCedea(settings.model) ? '.' + settings.model : '');
const IMAGE_KEY = 'studio.etiquette.image.';
const FONT_KEY = 'studio.etiquette.police.';
function storeGet(k: string): string | null { try { return localStorage.getItem(k); } catch { return null; } }
function storeSet(k: string, v: string | null): boolean {
  try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); return true; } catch { return false; }
}
function storedLayers(): Layer[] | null {
  try {
    const o = JSON.parse(storeGet(LABEL_KEY) ?? 'null') as { layers?: unknown[] } | null;
    return Array.isArray(o?.layers) ? o.layers.map(sanitizeLayer).filter((l): l is Layer => l !== null) : null;
  } catch { return null; }
}
// Référence : son étiquette remplace celle de la page (posée au démarrage, jamais enregistrée dans le navigateur).
let layers: Layer[] = reference ? [] : (storedLayers() ?? bs.classicLayers());
const qBrand = qs.get('marque');
if (qBrand) { const m = layers.find((l) => l.id === 'marque'); if (m) m.text = qBrand.slice(0, 60); }
/** Clés de l'adresse et valeur par défaut (une valeur égale au défaut n'est pas écrite). */
const URL_KEYS: [string, () => string, string][] = [
  ['vagues-vitesse', () => String(S.bokeh.speed), String(BOKEH_DEFAULTS.speed)],
  ['vagues-amplitude', () => String(S.bokeh.amplitude), String(BOKEH_DEFAULTS.amplitude)],
  ['paillettes-densite', () => String(S.bokeh.density), String(BOKEH_DEFAULTS.density)],
  ['paillettes-taille', () => String(S.bokeh.size), String(BOKEH_DEFAULTS.size)],
  ['paillettes-flou', () => String(S.bokeh.blur), String(BOKEH_DEFAULTS.blur)],
  ['paillettes-brillance', () => String(S.bokeh.brightness), String(BOKEH_DEFAULTS.brightness)],
  ['eclairage', () => S.raking ? 'rasant' : '', ''],
  ['givre', () => String(S.frost), String(FROST_DEFAULT)], ['res', () => String(S.res), gpuTier.tier === 'modeste' ? '0' : '1'], ['co2', () => String(S.co2), String(CO2_DEFAULT)],
  ['retro', () => String(S.backlight), String(settings.backlight)], ['lum', () => String(S.light), '1'],
  ['dir', () => String(S.azimuth), String(settings.sun.az)], ['teinte', () => String(S.warmth), '0'], ['amb', () => String(S.ambient), String(AMBIENT_DEFAULT)],
  ['buee', () => (S.fog ? '1' : '0'), '1'], ['gouttes', () => (S.drops ? '1' : '0'), object?.fruit ? '0' : '1'],
  ['gouttes-taille', () => String(S.dropScale), String(settings.wet.scale)], ['tournant', () => String(S.turn), '0'], ['plaque', () => S.plate, defaultPlate],
  ['cam', () => (S.camera ? '1' : ''), ''], ['vue', () => (S.free ? 'libre' : ''), ''], ['objectif', () => S.lens, DEFAULT_LENS],
  ['diaph', () => String(S.stops), '0'], ['cadrage', () => (S.keepFraming ? '1' : '0'), '1'],
  ['polariseur', () => (S.polar ? String(S.polarAngle) : ''), ''],
  ['fonte', () => String(Math.round(S.melt * 1000) / 1000), '0'], ['fondre', () => (S.meltAuto ? '1' : '0'), '0'],
  ['filaire', () => (S.wire ? '1' : '0'), '0'],
];
function saveState(): void {
  const q = new URLSearchParams(location.search);
  for (const [k, get, def] of URL_KEYS) {
    const v = get();
    if (v === def && !(S.raking && ['lum', 'dir', 'amb', 'retro'].includes(k))) q.delete(k); else q.set(k, v);
  }
  const str = q.toString();
  history.replaceState(null, '', str ? '?' + str : location.pathname);
}
// ---------------------------------------------------------------- résolution de rendu
// S.res : part de la taille du canevas rendue par la scène, sur chaque axe ; 0 = automatique (résolution dynamique).
// Avec l'anticrénelage temporel, une résolution réduite passe par le suréchantillonnage temporel (TAAU, pipeline.ts) :
// le canevas garde sa taille, seule la scène est rendue plus petite, puis reconstruite. Sans lui, c'est le canevas
// entier qui rétrécit, comme avant.
const dynRes = new DynamicResolution();
const resAuto = (): boolean => S.res < 0.25;
function syncPixelRatio(): void {
  const ratio = NATIVE_DPR * (bs.image.upscalingActive ? 1 : resAuto() ? dynRes.scale : S.res);
  if (renderer.getPixelRatio() !== ratio) renderer.setPixelRatio(ratio);
}
/** Applique S.res. Peut reconstruire le graphe d'image : l'appelant attend `bs.image.prepare()` avant de s'y fier. */
function applyResolution(): void {
  bs.image.setUpscaling(S.res < 1, qs.get('taau') === 'mouvement');
  if (resAuto()) dynRes.reset();
  bs.image.setRenderScale(resAuto() ? dynRes.scale : S.res);
  syncPixelRatio();
}
applyResolution();
bs.setBokehSettings(S.bokeh);
bs.setCO2(S.co2);
if (object?.barContents?.bubbles) bs.bubbles.update(3);
bs.wet.params.scale = S.dropScale;
bs.setIceMelt(S.melt);
bs.setBacklight(S.backlight);
bs.setLight({ intensity: S.light, azimuth: S.azimuth, warmth: S.warmth });
bs.setAmbient(S.ambient);
if (S.raking) bs.setLight({ elevation: 12 });
/** Remplissage réduit sur le décor, reflets du verre conservés. */
function applyRakingFill(): void {
  if (!S.raking) return;
  bs.stage.rectLights.forEach(light => { light.intensity = 0; });
  bs.glass.envMapIntensity = 1;
}
applyRakingFill();
if (settings.liveOptions) bs.setShow(S.fog, S.drops);
bs.setLabelLayers(layers);
/** Plaque : textures chargées à la demande (la dernière demande gagne). */
let plateReq = 0;
async function applyPlate(id: PlateId): Promise<void> {
  if (!settings.liveOptions) return;
  const req = ++plateReq;
  try {
    const look = await plateLook(id);
    if (req === plateReq) bs.setPlate(look);
  } catch (e) { console.warn('Plaque « ' + id + ' » indisponible : ' + (e as Error).message); }
}
const platePending = applyPlate(S.plate);
let simT = 0;
/** Fin de la suspension de la chorégraphie (s simulées) ; −1 = jamais suspendue. */
let suspendedUntil = -1;
let wasSuspended = false;
let blend: { t0: number; p: Vector3; tg: Vector3 } | null = null;
/** Débouchage : début du plan (s simulées, −1 = aucun), instant prévu du saut du bouchon (−1 = rien en attente). */
let popShotAt = -1;
let popDueAt = -1;
let inPopShot = false;

/** Suspend la chorégraphie : orbite, molette, glisser d'un curseur. */
function suspend(): void { suspendedUntil = simT + SUSPEND_S; }
const hasCedeaSoftbox = !object && isCedea(bs.bottle.model);
const editingSoftbox = (): boolean => hasCedeaSoftbox && !nativeOptions.hidden && !objectOptions.hidden;
controls.addEventListener('start', suspend);

/** Enveloppe de l'apparition du givre (0 → 1 en FROST_RAMP_S, lissée). */
function rampK(): number {
  const k = Math.min(1, Math.max(0, simT / FROST_RAMP_S));
  return k * k * (3 - 2 * k);
}

/** Pose de la chorégraphie, ou pose de l'utilisateur pendant une suspension (fondu à la reprise). */
function followCamera(): void {
  if (bs.importedRoot.children.length) return;
  if (simT < suspendedUntil) { wasSuspended = true; return; }
  // Plan du débouchage : fondu à l'entrée et à la sortie, comme à la reprise après une suspension.
  const popShot = popShotAt >= 0 && simT - popShotAt < POP_LEAD_S + POP_HOLD_S;
  if (popShot !== inPopShot) { inPopShot = popShot; wasSuspended = true; }
  const pose = popShot ? POP_SHOT : poseAt(simT);
  if (wasSuspended) { wasSuspended = false; blend = { t0: simT, p: camera.position.clone(), tg: controls.target.clone() }; }
  let p = pose.p, tg = pose.tg;
  if (blend) {
    const k = (simT - blend.t0) / BLEND_S;
    if (k >= 1) blend = null;
    else { const e = k * k * (3 - 2 * k); p = blend.p.clone().lerp(pose.p, e); tg = blend.tg.clone().lerp(pose.tg, e); }
  }
  camera.position.copy(p);
  controls.target.copy(tg);
}

/**
 * Recul de l'objectif en place (1 = aucun). Le recul (« garder le cadrage ») n'est appliqué que pour la simulation et le
 * rendu, puis défait au pas suivant (division de la distance à la cible), sinon il se composerait d'un pas à l'autre.
 * Entre deux pas, OrbitControls agit sur la caméra reculée (la molette et le glisser appellent `update()` aussitôt) : la
 * division garde ces gestes, et les bornes de distance sont reculées d'autant pendant ce temps.
 */
let dollied = 1;
/** Point net choisi d'un clic (scène), suivi par la mise au point ; null = cible de l'orbite. */
let focusPoint: Vector3 | null = null;

/** Objectif : champ de la caméra et uniforms, puis recul le long de l'axe cible → caméra. Sans objectif, champ de base. */
function applyLens(dt: number): void {
  if (!(bs.image.currentFlags?.lens ?? false)) {
    if (camera.fov !== baseFov) { camera.fov = baseFov; camera.updateProjectionMatrix(); }
    return;
  }
  const d = renderer.getDrawingBufferSize(new Vector2());
  const dolly = bs.image.lens.frame(camera, {
    baseFov, target: controls.target, focusPoint, dt, drawingWidth: d.x, drawingHeight: d.y,
  });
  if (dolly === 1) return;
  camera.position.sub(controls.target).multiplyScalar(dolly).add(controls.target);
  controls.minDistance = ORBIT_MIN * dolly;
  controls.maxDistance = ORBIT_MAX * dolly;
  dollied = dolly;
}

/** Défait le recul de l'objectif : pose et bornes de l'orbite. */
function undoDolly(): void {
  if (dollied === 1) return;
  camera.position.sub(controls.target).divideScalar(dollied).add(controls.target);
  controls.minDistance = ORBIT_MIN;
  controls.maxDistance = ORBIT_MAX;
  dollied = 1;
}

/**
 * Givre affiché : suit S.frost. Après l'interrupteur, il y arrive en FROST_EASE_S (le givre prend ou fond, au lieu d'apparaître
 * d'un coup) ; au curseur, tout de suite (le glisser ne traîne pas derrière la main).
 */
const FROST_EASE_S = 1;
let frostShown = S.frost;
let frostEase: { from: number; t: number } | null = null;
function frostNow(dt: number): number {
  if (frostEase) {
    frostEase.t += dt;
    const k = Math.min(1, frostEase.t / FROST_EASE_S), s = k * k * (3 - 2 * k);
    frostShown = frostEase.from + (S.frost - frostEase.from) * s;
    if (k >= 1) frostEase = null;
  } else frostShown = S.frost;
  return frostShown;
}

/** Un pas de temps simulé : givre, caméra, objectif, surface mouillée, flaque, bulles, mise au point. */
function step(dt: number, liquidDt = dt): void {
  simT += dt;
  sceneTools.tick(dt, S.ambient * 0.46 + S.light * 0.24);
  // TAAU « mouvement net » : réglages du repos seulement si rien ne tourne ni n'est tenu sous la caméra (pipeline.ts).
  bs.image.stillScene = S.turn === 0 && !manipulation.enabled && !clothDrag?.held && !loupeHeld && !bs.object?.inflatable?.held;
  // Tiroir de l'étiquette ouvert : la chorégraphie reste suspendue (la bouteille ne tourne pas sous le pointeur).
  // Caméra libre : de même, la chorégraphie ne reprend la main qu'au retour à l'orbite (premier pas : pose de départ).
  if (!labelOpts.hidden || editingSoftbox() || painter.active || sceneTools.placingLight || (S.free && simT > 0) || manipulation.enabled || clothDrag?.held || loupeHeld || bs.object?.inflatable?.held || compare.active) suspend();
  if (popDueAt >= 0 && simT >= popDueAt) { popDueAt = -1; bs.pop(); }
  if (autoPopAt >= 0 && simT >= autoPopAt) { autoPopAt = -1; requestPop(); }
  const e = rampK(), frost = frostNow(dt);
  bs.setFrost(frost * e);
  // Fruits : le givre devient la buée de la peau, les gouttes ses perles d'eau (src/studio/fruitWet.ts).
  bs.object?.fruit?.setWet(frost * e, S.drops ? 1 - Math.exp(-S.dropScale / 1.5) : 0);
  // Flacon à température ambiante : sa buée ne vient qu'avec le givre, et part avec lui au même rythme.
  bs.setFog(ROOM_TEMP ? settings.fog * e * Math.min(1, frost / Math.max(S.frost, frostEase?.from ?? 0, 1e-3)) : settings.fog * e);
  meltStep(dt);
  undoDolly();
  followCamera();
  // Caméra libre : OrbitControls bornerait la distance et l'angle (sous la cible, la caméra sauterait).
  if (S.free) camera.lookAt(controls.target); else controls.update();
  applyLens(dt);
  // La saisie et les projections écran peuvent précéder le prochain rendu.
  camera.updateMatrixWorld();
  bs.simulate(dt, camera, renderer.domElement.height);
  manipulation.update(liquidDt);
  fruitSoft?.update(dt);
  fruitPeel?.update(dt);
  if (manipulation.enabled) paintHandlingState();
  // Plateau tournant : objet et socle autour de l'axe vertical (vélocité par objet : flou de mouvement, TRAA). La
  // carte d'ombre suit ; caustiques et captures du verre suivent par leurs traqueurs. Arrêté pendant la manipulation.
  if (S.turn > 0 && !manipulation.enabled && !loupeHeld && !bs.object?.cake?.gripping) {
    const da = (S.turn * 2 * Math.PI / 60) * dt;
    bs.root.rotation.y += da;
    bs.stage.socle.rotation.y += da;
    bs.key.shadow.needsUpdate = true;
  }
  // Mise au point de l'étage `dof` : profondeur du point cliqué, sinon distance caméra → cible de l'orbite (suit la
  // chorégraphie et l'orbite de l'utilisateur).
  const depth = focusPoint ? focusPoint.clone().sub(camera.position).dot(camera.getWorldDirection(new Vector3())) : 0;
  bs.image.dofFocus.value = depth > camera.near ? depth : camera.position.distanceTo(controls.target);
  // Caméra libre sans le mode appareil photo : aucun flou (la cible n'est qu'un point devant la caméra, pas un sujet). Le
  // flou de l'étage `dof` revient à l'orbite ou avec l'appareil photo (son objectif fait alors la mise au point au clic).
  const sharp = S.free && !S.camera;
  if (sharp && freeDofAperture === null) { freeDofAperture = bs.image.dofAperture.value as number; bs.image.dofAperture.value = 0; }
  else if (!sharp && freeDofAperture !== null) { bs.image.dofAperture.value = freeDofAperture; freeDofAperture = null; }
}
/** Ouverture du flou de l'étage `dof` mise de côté pendant la caméra libre sans appareil photo (null : flou actif). */
let freeDofAperture: number | null = null;

function draw(): void {
  syncPixelRatio(); applyRakingFill(); lightmap.tick(); polarizer.patch(scene); skin.update();
  if (S.wire) drawWire(); else bs.render(scene, camera);
  drawOutline();
}

/**
 * Fil de fer : toute la scène visible (décor compris) en arêtes de triangles, traits clairs sur fond sombre, rendue
 * directement sur le canevas (sans pipeline d'image : ni reflets, ni caustiques, ni tone mapping). Le compteur d'images
 * mesure alors ce rendu.
 */
const WIRE_MAT = new MeshBasicNodeMaterial({ color: '#e8e2da', wireframe: true });
const WIRE_BG = new Color('#14110f');
function drawWire(): void {
  const bg = scene.background, ov = scene.overrideMaterial;
  scene.background = WIRE_BG; scene.overrideMaterial = WIRE_MAT;
  try {
    renderer.setRenderTarget(null);
    renderer.render(scene, camera);
  } finally { scene.background = bg; scene.overrideMaterial = ov; }
}

// ---------------------------------------------------------------- débouchage (C22)
// Bouton « Déboucher » : la caméra va sur le goulot, puis le bouchon saute. Pendant une orbite de l'utilisateur (chorégraphie
// suspendue), il saute tout de suite, dans le cadrage de l'utilisateur. « Reboucher » remet la bouteille d'avant.
// ?debouche=t : débouchage automatique à t secondes simulées (captures).
const popBtn = document.getElementById('pop-btn') as HTMLButtonElement;
let autoPopAt = qs.has('debouche') ? Math.max(0, Number(qs.get('debouche')) || 0) : -1;
// Ce bouton ne sert qu'à remettre la scène d'origine, et n'apparaît que lorsqu'il y a quelque chose à remettre. Déboucher :
// clic sur la capsule, ou bouton « Déboucher » du menu (uncorkBtn, plus bas).
function paintPop(): void {
  popBtn.hidden = !manipulation.enabled && !bs.foam.isPopped && popDueAt < 0;
  popBtn.disabled = popDueAt >= 0;
  if (popBtn.hidden && !popWarn.hidden) warnPop(false);
}
function requestPop(immediate = false): void {
  if (isCedea(bs.bottle.model)) { setHandling(true); manipulation.toggleOpen(); paintPop(); return; }
  if (bs.foam.isPopped || popDueAt >= 0) return;
  const userCam = simT < suspendedUntil;
  if (!userCam) popShotAt = simT;
  if (immediate || userCam) bs.pop(); else popDueAt = simT + POP_LEAD_S;
  paintPop();
}
function recork(): void {
  popDueAt = -1; popShotAt = -1;
  bs.recork();
  paintPop();
}
// Remise à zéro en deux temps : le bouton ouvre un avertissement, qui la confirme ou l'annule (Échap, clic ailleurs).
const popWarn = document.getElementById('pop-warn') as HTMLElement;
const warnPop = (on: boolean): void => { popWarn.hidden = !on; popBtn.setAttribute('aria-expanded', String(on)); };
popBtn.addEventListener('click', () => { warnPop(!!popWarn.hidden); if (!popWarn.hidden) (document.getElementById('pop-yes') as HTMLButtonElement).focus(); });
document.getElementById('pop-yes')!.addEventListener('click', () => {
  warnPop(false);
  if (manipulation.enabled) setHandling(false); else recork();
  if (bs.object?.barContents) {
    setFillFraction(1);
    bs.object.barContents.resetPieces();
    document.getElementById('c-fill')!.dispatchEvent(new Event('paint'));
  }
});
document.getElementById('pop-no')!.addEventListener('click', () => { warnPop(false); popBtn.focus(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !popWarn.hidden) { warnPop(false); popBtn.focus(); } });
document.addEventListener('pointerdown', (e) => { if (!popWarn.hidden && !popWarn.contains(e.target as Node) && !popBtn.contains(e.target as Node)) warnPop(false); });
// Le bouton suit l'état (le saut du bouchon arrive après le clic).
setInterval(paintPop, 250);

// ---------------------------------------------------------------- dimensionnement
const size = { w: 1, h: 1 };
/** Champ vertical du cadrage de la page (degrés) : celui de la caméra sans objectif, référence du recul avec objectif. */
let baseFov = 30;
/** Champ imposé par une référence réelle (prise de vue au téléobjectif de sa photo) ; null : champ de la page. */
let refFov: number | null = null;
function resize(): void {
  const r = host.getBoundingClientRect();
  const w = Math.max(1, Math.floor(r.width)), h = Math.max(1, Math.floor(r.height));
  // Même taille : rien à faire. Le premier rappel du ResizeObserver arrive après la compilation et recréerait les cibles.
  if (w === size.w && h === size.h) return;
  size.w = w; size.h = h;
  renderer.setSize(size.w, size.h, true);
  camera.aspect = size.w / size.h;
  // Champ horizontal d'un 16:10 (borné à 55° vertical) : l'objet reste entier en portrait.
  const hHalf = Math.atan(Math.tan((30 * Math.PI / 180) / 2) * 1.5);
  baseFov = refFov ?? Math.min(55, Math.max(30, 2 * Math.atan(Math.tan(hHalf) / camera.aspect) * 180 / Math.PI));
  camera.fov = baseFov;
  camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(host);
resize();

// ---------------------------------------------------------------- panneau LIVE STUDIO
type Slider = { id: string; value: () => number; set: (v: number) => void; fmt: (v: number) => string };
const frostSw = document.getElementById('t-frost') as HTMLInputElement;
/** Dernier givre non nul : celui que l'interrupteur rallume. */
let frostLast = S.frost > 0 ? S.frost : STUDIO_DEFAULTS.frost;
// Remplissage (panneau du bas). Bouteilles : part de la hauteur intérieure, de 4 % de H au-dessus du fond à 3 % de H sous
// le haut du verre. Objet à contenu liquide (bière, parfum) : du fond du liquide à son niveau d'origine. Même chemin que
// « Niveau du liquide » du volet Graphismes ; en manipulation, le liquide prend le niveau sur place, en direct.
const FILL_AT_START = (bs.glass.glass.medium.fillHeight.value as number) - bs.stage.socleTop;
/** Objet : écart d'origine entre le niveau du liquide et celui des bulles (elles s'arrêtent sous le col de mousse d'une bière). */
const BUBBLES_BELOW = bs.object ? FILL_AT_START - bs.bubbles.fillHeight : 0;
function fillRange(): [number, number] {
  if (bs.object) return [(bs.glass.glass.medium.liquidBottom.value as number) - bs.stage.socleTop, FILL_AT_START];
  const b = bs.bottle, top = Math.max(...b.profile.map((p) => p.y));
  return [0.04 * b.height, top - 0.03 * b.height];
}
function fillFraction(): number {
  const [lo, hi] = fillRange(), h = (bs.glass.glass.medium.fillHeight.value as number) - bs.stage.socleTop;
  return Math.min(1, Math.max(0, (h - lo) / (hi - lo)));
}
function setFillFraction(t: number): void { applyFill(t); }
function applyFill(t: number): void {
  const [lo, hi] = fillRange(), h = lo + t * (hi - lo);
  if (!manipulation.setFill(bs.stage.socleTop + h)) bs.glass.glass.medium.fillHeight.value = bs.stage.socleTop + h;
  bs.bubbles.setFillHeight(h - BUBBLES_BELOW);
}
const sliders: Slider[] = [
  { id: 'frost', value: () => S.frost, set: (v) => { S.frost = v; if (v > 0) frostLast = v; paintFrostSwitch(); },
    fmt: (v) => (v > 0 ? `${Math.round(v * 100)} %` : 'coupé') },
  { id: 'co2', value: () => S.co2, set: (v) => { S.co2 = v; bs.setCO2(v); }, fmt: (v) => `${Math.round(v * 100)} %` },
  { id: 'drops', value: () => S.dropScale, set: (v) => { S.dropScale = v; bs.wet.params.scale = v; if (bs.wet.idle) bs.wet.update(0); },
    fmt: (v) => `×${v.toFixed(2)}` },
  { id: 'turn', value: () => S.turn, set: (v) => { S.turn = v; }, fmt: (v) => (v > 0 ? `${v.toFixed(1).replace('.', ',')} tr/min` : 'arrêté') },
  { id: 'fill', value: () => fillFraction(), set: (v) => setFillFraction(v), fmt: (v) => `${Math.round(v * 100)} %` },
  { id: 'melt', value: () => S.melt, set: (v) => { S.melt = v; meltShown = v; bs.setIceMelt(v); },
    fmt: (v) => (v < 0.01 ? 'givrés' : `${Math.round(v * 100)} %`) },
  { id: 'backlight', value: () => S.backlight, set: (v) => { S.backlight = v; bs.setBacklight(v); }, fmt: (v) => v.toFixed(2) },
  { id: 'light', value: () => S.light, set: (v) => { S.light = v; bs.setLight({ intensity: v }); }, fmt: (v) => v.toFixed(2) },
  { id: 'azimuth', value: () => S.azimuth, set: (v) => { S.azimuth = v; bs.setLight({ azimuth: v }); }, fmt: (v) => (Math.round(v) + '°').replace('-', '−') },
  { id: 'warmth', value: () => S.warmth, set: (v) => { S.warmth = v; bs.setLight({ warmth: v }); },
    fmt: (v) => (Math.abs(v) < 0.02 ? 'neutre' : v > 0 ? 'chaude ' + Math.round(v * 100) + ' %' : 'froide ' + Math.round(-v * 100) + ' %') },
  { id: 'ambient', value: () => S.ambient, set: (v) => { S.ambient = v; bs.setAmbient(v); }, fmt: (v) => v.toFixed(2) },
  { id: 'fstop', value: () => S.stops, set: (v) => { S.stops = v; applyAperture(); }, fmt: () => `f/${fmtF(LENS.fNumber)}` },
];

// ---------------------------------------------------------------- objectif
const LENS = bs.image.lens;
/** Nombre f affiché comme sur une bague (une décimale sous f/10). */
const fmtF = (n: number): string => (n < 10 ? n.toFixed(1) : Math.round(n).toString());
const fstopInput = document.getElementById('c-fstop') as HTMLInputElement;
/** Plage du curseur d'ouverture : de la pleine ouverture à la fermeture maximale de l'objectif, par tiers de diaphragme. */
function fstopRange(): void {
  fstopInput.max = String(Math.round(2 * Math.log2(LENS.profile.fMax / LENS.profile.fMin) * 3) / 3);
  S.stops = Math.min(S.stops, Number(fstopInput.max));
}
function applyAperture(): void { LENS.fNumber = LENS.profile.fMin * Math.pow(2, S.stops / 2); }
/**
 * Objectif choisi : profil, et étage `lens` du pipeline présent en mode caméra seulement (une compilation ; la page rend
 * en direct en attendant). Hors du mode caméra, la mise au point revient sur la cible de l'orbite.
 */
function selectLens(): void {
  LENS.setProfile(S.lens);
  fstopRange();
  applyAperture();
  LENS.keepFraming = S.keepFraming;
  if (!S.camera) focusPoint = null;
  const f = bs.image.currentFlags;
  if (f && f.lens !== S.camera) { bs.image.configure({ ...f, lens: S.camera }); void bs.image.prepare(); }
}
selectLens();

for (const sl of sliders) {
  const input = document.getElementById(`c-${sl.id}`) as HTMLInputElement;
  const out = document.getElementById(`v-${sl.id}`) as HTMLOutputElement;
  const paint = (): void => {
    out.textContent = sl.fmt(sl.value());
    const lo = Number(input.min), hi = Number(input.max);
    input.style.setProperty('--t', String((Number(input.value) - lo) / (hi - lo)));
  };
  input.value = String(sl.value());
  paint();
  // Repeint demandé par la page (curseur d'ouverture après un changement d'objectif).
  input.addEventListener('paint', () => { input.value = String(sl.value()); paint(); });
  input.addEventListener('input', () => { sl.set(Number(input.value)); paint(); suspend(); saveState(); if (!engineEl.hidden) engine.refresh(); });
}
/** Curseur `id` placé à `v` par la page (interrupteur du givre, ambiances de lumière) : valeur, scène et affichage. */
function setSlider(id: string, v: number): void {
  sliders.find((s) => s.id === id)!.set(v);
  document.getElementById(`c-${id}`)!.dispatchEvent(new Event('paint'));
}

/**
 * Copie d'un curseur dans le panneau du bas (plateau tournant, lumière) : la copie pilote l'original (même état, même
 * adresse) et suit ce qu'il affiche, qu'il bouge à la main, par une ambiance ou au rechargement.
 */
function mirrorSlider(id: string): void {
  const src = document.getElementById(`c-${id}`) as HTMLInputElement, srcOut = document.getElementById(`v-${id}`) as HTMLOutputElement;
  const dst = document.getElementById(`c-live-${id}`) as HTMLInputElement, dstOut = document.getElementById(`v-live-${id}`) as HTMLOutputElement;
  const sync = (): void => { dst.value = src.value; dstOut.textContent = srcOut.textContent; dst.style.setProperty('--t', src.style.getPropertyValue('--t')); };
  dst.addEventListener('input', () => { src.value = dst.value; src.dispatchEvent(new Event('input')); sync(); });
  src.addEventListener('input', sync);
  src.addEventListener('paint', sync);
  sync();
}
for (const id of ['turn', 'light', 'backlight']) mirrorSlider(id);

// Interrupteur du givre : coupé, le curseur est à 0 ; rallumé, il reprend la dernière valeur réglée (40 % sans réglage).
function paintFrostSwitch(): void {
  frostSw.checked = S.frost > 0;
  frostSw.closest('.ctl')!.classList.toggle('off', S.frost <= 0);
}
frostSw.addEventListener('change', () => { frostEase = { from: frostShown, t: 0 }; setSlider('frost', frostSw.checked ? frostLast : 0); saveState(); });
paintFrostSwitch();

// Fonte au fil du temps (interrupteur du curseur « Fonte des glaçons ») : de givrés à fondus en MELT_S secondes
// simulées. La forme des glaçons n'est refaite que par pas de MELT_STEP (chaque refonte relance les caustiques et l'ombre) ;
// rallumé une fois fondus, les glaçons repartent du congélateur.
const MELT_S = 180, MELT_STEP = 0.004;
const meltSw = document.getElementById('t-melt') as HTMLInputElement;
/** Fonte montrée par la scène (la valeur du curseur avance plus finement). */
let meltShown = S.melt;
function meltStep(dt: number): void {
  if (!S.meltAuto || !bs.hasIce || S.melt >= 1) return;
  S.melt = Math.min(1, S.melt + dt / MELT_S);
  if (S.melt - meltShown < MELT_STEP && S.melt < 1) return;
  meltShown = S.melt;
  bs.setIceMelt(S.melt);
  document.getElementById('c-melt')!.dispatchEvent(new Event('paint'));
  saveState();
}
meltSw.checked = S.meltAuto;
meltSw.addEventListener('change', () => {
  S.meltAuto = meltSw.checked;
  if (S.meltAuto && S.melt >= 1) setSlider('melt', 0);
  meltShown = S.melt;
  saveState();
});

// ---------------------------------------------------------------- mise au point au clic
// Mode caméra seulement (par défaut, vue d'orbite : le clic ne fait que tourner).
// Un clic (sans glisser : le glisser fait tourner l'orbite) vise le point de la scène sous le curseur ; le rayon part du
// pixel non distordu (l'objectif redresse la distorsion de l'image). Hors de toute surface : l'infini. Double-clic : la
// cible de l'orbite. Sans étage de flou (ni objectif ni `dof`), le clic ne fait rien.
const ray = new Raycaster();
const afEl = document.getElementById('af') as HTMLElement;
/** Surfaces visées : maillages visibles, sans les bulles (instances, dans le verre). */
const visible = (o: Object3D | null): boolean => { for (; o; o = o.parent) if (!o.visible) return false; return true; };
function focusAt(x: number, y: number): boolean {
  const f = bs.image.currentFlags;
  if (!f?.lens && !f?.dof) return false;
  const ndc = f.lens ? LENS.imageToNdc(x, y) : new Vector2(2 * x - 1, 1 - 2 * y);
  camera.updateMatrixWorld();
  ray.setFromCamera(ndc, camera);
  const hit = ray.intersectObject(scene, true).find((h) => {
    const o = h.object as Object3D & { isMesh?: boolean; isInstancedMesh?: boolean };
    return o.isMesh && !o.isInstancedMesh && visible(o);
  });
  focusPoint = hit ? hit.point.clone() : ray.ray.at(1e4, new Vector3());
  showAf(x, y);
  return !!hit;
}
function showAf(x: number, y: number): void {
  afEl.hidden = false;
  afEl.style.left = `${x * 100}%`; afEl.style.top = `${y * 100}%`;
  // Relance l'animation à chaque clic.
  afEl.style.animation = 'none'; void afEl.offsetWidth; afEl.style.animation = '';
}
const press = { x: 0, y: 0, t: 0 };
renderer.domElement.addEventListener('pointerdown', (e) => { press.x = e.clientX; press.y = e.clientY; press.t = performance.now(); });
renderer.domElement.addEventListener('pointerup', (e) => {
  if (!S.camera || e.button !== 0 || Math.hypot(e.clientX - press.x, e.clientY - press.y) > 5 || performance.now() - press.t > 500) return;
  const r = renderer.domElement.getBoundingClientRect();
  focusAt((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
});
renderer.domElement.addEventListener('dblclick', () => {
  if (!S.camera || !focusPoint) return;
  focusPoint = null;
  showAf(0.5, 0.5);
});

// ---------------------------------------------------------------- tiroir des réglages (modèle, plaque, lumière, surface)
const MODEL_LABELS: Record<BottleModel, string> = {
  ...CEDEA_LABELS,
  studio: 'Soda, capsule couronne', c9: 'Soda d’origine (C9)', bordelaise: 'Bordelaise', alsacienne: 'Alsacienne',
  bourguignonne: 'Bourguignonne', champenoise: 'Champenoise',
};
const more = document.getElementById('more') as HTMLButtonElement;
const opts = document.getElementById('opts') as HTMLElement;
const objectOptions = document.getElementById('object-options')!;
const nativeOptions = document.getElementById('native-options')!;
const objectToolsBtn = document.getElementById('object-tools-btn') as HTMLButtonElement;
/** Bouton « Réglages » de la barre du bas : caché quand l'objet n'a aucun réglage propre. */
const objectTools = objectToolsBtn;
const assetStatus = document.getElementById('asset-status')!;
const assetPicker = assetStatus.parentElement!;
function refreshObjectTools(): void {
  const available = Array.from(nativeOptions.querySelectorAll<HTMLElement>(':scope > [data-summary]:not([hidden])'));
  const summary = nativeOptions.hidden ? 'Pièces et finitions' : available.map(el => el.dataset.summary).join(' · ');
  objectTools.hidden = !summary;
  // Un seul groupe : le bouton dit ce qu'il règle (« Flamme et fumée ») ; plusieurs : « Réglages », le détail en infobulle.
  document.getElementById('object-options-summary')!.textContent = nativeOptions.hidden || available.length === 1 ? summary : 'Réglages';
  objectToolsBtn.title = summary ? `Réglages de l’objet : ${summary.toLowerCase()}` : '';
  if (!summary && !objectOptions.hidden) openDrawer(null);
}
const labelBtn = document.getElementById('label-btn') as HTMLButtonElement;
const labelOpts = document.getElementById('label-opts') as HTMLElement;
// Les tiroirs (volet de gauche) s'arrêtent au-dessus de la bande : sa hauteur réelle dépend de la largeur d'écran.
const liveEl = document.querySelector('.live') as HTMLElement;
new ResizeObserver(() => document.body.style.setProperty('--live-h', `${liveEl.offsetHeight}px`)).observe(liveEl);
const camBtn = document.getElementById('cam-btn') as HTMLButtonElement;
const camOpts = document.getElementById('cam-opts') as HTMLElement;
const sceneBtn = document.getElementById('scene-btn') as HTMLButtonElement;
const sceneOpts = document.getElementById('scene-opts') as HTMLElement;
/**
 * Le sélecteur, les tiroirs de vue et les réglages propres à l’objet partagent la navigation au clavier.
 */
const DRAWERS: [HTMLButtonElement, HTMLElement][] = [[more, opts], [labelBtn, labelOpts], [camBtn, camOpts], [sceneBtn, sceneOpts], [objectToolsBtn, objectOptions]];
/** Ouvre le tiroir `el` et ferme les autres (null : tous fermés). */
function openDrawer(el: HTMLElement | null): void {
  (el === objectOptions && nativeOptions.hidden ? objectOptions : assetPicker).append(assetStatus);
  for (const [b, d] of DRAWERS) { d.hidden = d !== el; b.setAttribute('aria-expanded', String(d === el)); }
}
for (const [btn, el] of DRAWERS) if (btn !== camBtn) btn.addEventListener('click', () => openDrawer(el.hidden ? el : null));

/**
 * Choix en boutons (cartes, pastilles) branchés sur un <select> caché, qui reste la source de l'état (adresse, tests) :
 * un clic change le select et émet `change` ; un changement du select (par la page ou un test) repeint les boutons.
 */
function picker(sel: HTMLSelectElement, hostId: string, deco?: (value: string) => Node | null, srText = false): () => void {
  const root = document.getElementById(hostId)!;
  const btns = [...sel.options].map((o) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.value = o.value;
    const d = deco?.(o.value);
    if (d) b.append(d);
    const t = document.createElement('span');
    t.className = srText ? 'sr' : 't';
    t.textContent = o.text;
    if (srText) b.title = o.text;
    b.append(t);
    b.addEventListener('click', () => {
      if (sel.disabled || sel.value === o.value) return;
      sel.value = o.value;
      sel.dispatchEvent(new Event('change'));
    });
    root.append(b);
    return b;
  });
  const sync = (): void => { for (const b of btns) { b.setAttribute('aria-pressed', String(b.dataset.value === sel.value)); b.disabled = sel.disabled; } };
  sel.addEventListener('change', sync);
  sync();
  return sync;
}
/** Pictogramme de la feuille de symboles (index.template.html). */
function icon(id: string): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'ico');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${id}`);
  svg.append(use);
  return svg;
}
/** Silhouette d'un modèle de bouteille (profil de bottle.ts, rayon et hauteur) pour sa carte. */
function silhouette(m: BottleModel): SVGSVGElement {
  const b = createBottle({ scale: 4, model: m });
  const prof = b.profile, H = Math.max(...prof.map((p) => p.y));
  b.glass.dispose(); b.cap.dispose();
  const pts = prof.map((p) => [p.x / H * 100, 100 - p.y / H * 100] as const);
  const d = 'M' + [...pts.map(([x, y]) => `${(50 + x).toFixed(1)} ${y.toFixed(1)}`), ...[...pts].reverse().map(([x, y]) => `${(50 - x).toFixed(1)} ${y.toFixed(1)}`)].join('L') + 'Z';
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '25 -2 50 104');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('class', 'sil');
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
}
const glyph = (child: Node): HTMLElement => { const s = document.createElement('span'); s.className = 'glyph'; s.append(child); return s; };

// ---------------------------------------------------------------- volets de droite (Lumière, Graphismes)
// Un seul à la fois : ils occupent la même colonne, sous la barre du haut.
const lightBtn = document.getElementById('light-btn') as HTMLButtonElement;
const lightOpts = document.getElementById('light-opts') as HTMLElement;
function showLight(open: boolean): void {
  if (open) showEngine(false);
  lightOpts.hidden = !open;
  lightBtn.setAttribute('aria-expanded', String(open));
}
lightBtn.addEventListener('click', () => showLight(!!lightOpts.hidden));
/** Ambiances : réglages complets de la lumière, la première étant celle de la page (décor compris). */
const MOODS: { id: string; label: string; v: { light: number; azimuth: number; warmth: number; ambient: number; backlight: number } }[] = [
  { id: 'studio', label: 'Studio', v: { light: 1, azimuth: settings.sun.az, warmth: 0, ambient: AMBIENT_DEFAULT, backlight: settings.backlight } },
  { id: 'rasant', label: 'Lumière rasante', v: { light: 1.5, azimuth: -65, warmth: 0, ambient: 0.04, backlight: 0 } },
  { id: 'contre-jour', label: 'Contre-jour', v: { light: 0.55, azimuth: -145, warmth: 0.1, ambient: 0.55, backlight: 2 } },
  { id: 'doree', label: 'Heure dorée', v: { light: 1.35, azimuth: -60, warmth: 0.85, ambient: 0.7, backlight: 0.8 } },
  { id: 'jour', label: 'Plein jour', v: { light: 1.7, azimuth: 30, warmth: 0.1, ambient: 1.4, backlight: 0.6 } },
  { id: 'nuit', label: 'Nuit froide', v: { light: 0.6, azimuth: 120, warmth: -0.75, ambient: 0.45, backlight: 1.5 } },
];
const moodEl = document.getElementById('p-mood') as HTMLElement;
const moodBtns = MOODS.map((m) => {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = m.label;
  b.addEventListener('click', () => {
    S.raking = m.id === 'rasant';
    for (const [k, v] of Object.entries(m.v)) setSlider(k, v);
    bs.setLight({ elevation: S.raking ? 12 : settings.sun.el });
    applyRakingFill(); suspend();
    saveState(); paintMoods();
    if (!engineEl.hidden) engine.refresh();
  });
  moodEl.append(b);
  return b;
});
/** L'ambiance dont tous les réglages sont ceux en cours est marquée. */
function paintMoods(): void {
  MOODS.forEach((m, i) => {
    const on = S.raking === (m.id === 'rasant') && Math.abs(bs.getLight().elevation - (S.raking ? 12 : settings.sun.el)) < 1e-3 && Object.entries(m.v).every(([k, v]) => Math.abs((S as unknown as Record<string, number>)[k]! - v) < 1e-3);
    moodBtns[i]!.setAttribute('aria-pressed', String(on));
  });
}
for (const id of ['light', 'azimuth', 'warmth', 'ambient', 'backlight']) document.getElementById(`c-${id}`)!.addEventListener('input', paintMoods);
paintMoods();
/**
 * Mode appareil photo (interrupteur du tiroir « Caméra ») : objectif, mise au point au clic et réglages fins de l'objectif,
 * montrés seulement quand il est actif ; sinon, vue par défaut (orbite, caméra virtuelle).
 */
const camSw = document.getElementById('o-cammode') as HTMLInputElement;
const camBody = document.getElementById('cam-body') as HTMLElement;
const lensPanel = mountLensPanel(document.getElementById('lens-adv') as HTMLElement, { bs, onChange: suspend });
// Filtre polarisant (src/render/polarizer.ts) : actif en mode appareil photo seulement, comme un filtre vissé sur l'objectif.
const polarSw = document.getElementById('o-polar') as HTMLInputElement;
const polarInput = document.getElementById('c-polar') as HTMLInputElement;
const polarOut = document.getElementById('v-polar') as HTMLOutputElement;
function applyPolarizer(): void {
  polarizer.set(S.camera && S.polar, S.polarAngle);
  polarSw.checked = S.polar;
  polarInput.disabled = !S.polar;
  polarInput.value = String(S.polarAngle);
  polarInput.style.setProperty('--t', String(S.polarAngle / 180));
  polarOut.textContent = `${Math.round(S.polarAngle)}°`;
}
polarSw.addEventListener('change', () => { S.polar = polarSw.checked; applyPolarizer(); suspend(); saveState(); });
polarInput.addEventListener('input', () => { S.polarAngle = polarInput.valueAsNumber; applyPolarizer(); suspend(); saveState(); });
applyPolarizer();
function paintCameraMode(): void {
  camSw.checked = S.camera;
  camBody.hidden = !S.camera;
  camBtn.setAttribute('aria-pressed', String(S.camera));
  if (S.camera) lensPanel.refresh();
}
function setCameraMode(on: boolean): void {
  S.camera = on;
  selectLens(); repaintFstop(); applyPolarizer(); saveState();
  paintCameraMode();
  if (!engineEl.hidden) engine.refresh();
}
paintCameraMode();
// « Caméra » ouvre et ferme son tiroir comme les autres ; le bouton reste plein tant que le mode est actif.
camBtn.addEventListener('click', () => openDrawer(camOpts.hidden ? camOpts : null));
camSw.addEventListener('change', () => setCameraMode(camSw.checked));
// Relevés de l'objectif (champ, mise au point, flou) : rafraîchis pendant que le tiroir est ouvert en mode appareil photo.
setInterval(() => { if (S.camera && !camOpts.hidden) lensPanel.refresh(); }, 250);

// ---------------------------------------------------------------- caméra libre
// Menu de la barre de vue : caméra orbitale, ou caméra libre au clavier (src/render/freeCamera.ts). Les commandes du mode
// choisi s'affichent quelques secondes sous la barre (et au survol du menu).
const free = createFreeCamera({ camera, controls, onMove: suspend });
const navNote = document.getElementById('nav-note') as HTMLElement;
const navSel = document.getElementById('v-nav') as HTMLSelectElement;
let navHintTimer = 0;
function showNavHint(ms: number): void {
  navNote.textContent = S.free ? FREE_CAMERA_HELP.free : FREE_CAMERA_HELP.orbit;
  navNote.hidden = false;
  clearTimeout(navHintTimer);
  navHintTimer = window.setTimeout(() => { navNote.hidden = true; }, ms);
}
function paintNav(): void {
  navSel.value = S.free ? 'libre' : 'orbite';
  navSel.title = S.free ? FREE_CAMERA_HELP.free : FREE_CAMERA_HELP.orbit;
}
function setFree(on: boolean): void {
  if (on === S.free) return;
  S.free = free.active = on;
  suspend();
  saveState();
  paintNav();
  showNavHint(6000);
}
navSel.addEventListener('change', () => setFree(navSel.value === 'libre'));
navSel.addEventListener('pointerenter', () => showNavHint(4000));
free.active = S.free;
paintNav();
if (S.free) showNavHint(6000);
// Catégorie (bouteilles, objets du lab, bières, canettes) et modèle de la catégorie. Nouvelle géométrie : la scène entière est
// reconstruite (rechargement, l'état reste dans l'adresse ; ?objet=… choisit un objet ou une bière, son absence une
// bouteille).
const category = STUDIO_OBJECTS.find((o) => o.id === bs.object?.id)?.category ?? 'bouteilles';
const pourButton = document.getElementById('type-pour') as HTMLButtonElement;
if (object?.lettering) {
  const lettering = object.lettering;
  const panel = document.getElementById('type-controls')!;
  const word = document.getElementById('type-word') as HTMLInputElement;
  const face = document.getElementById('type-face') as HTMLSelectElement;
  const weight = document.getElementById('type-weight') as HTMLInputElement;
  const status = document.getElementById('type-status')!;
  for (const [id, name] of Object.entries(TYPE_FACES)) face.add(new Option(name, id));
  const savedFace = qs.get('police') ?? '';
  if (Object.hasOwn(TYPE_FACES, savedFace)) face.value = savedFace;
  word.value = (qs.get('inscription') ?? 'SILLAGE').slice(0, 32);
  weight.value = qs.get('graisse') ?? '600';
  panel.hidden = pourButton.hidden = false;
  async function rebuildType() {
    const settings = { text: word.value.trim(), face: face.value as Face, weight: Number(weight.value) };
    document.getElementById('type-value')!.textContent = weight.value;
    try {
      if (!await lettering.set(settings)) return;
      const url = new URL(location.href);
      url.searchParams.set('inscription', settings.text); url.searchParams.set('police', settings.face);
      url.searchParams.set('graisse', String(settings.weight)); history.replaceState(null, '', url);
      status.hidden = true; pourButton.disabled = !settings.text;
      bs.key.shadow.needsUpdate = true;
    } catch {
      status.textContent = 'Chargement de la police impossible. Choisissez une autre famille pour réessayer.';
      status.hidden = false;
    }
  }
  let timer = 0;
  for (const input of [word, face, weight]) input.addEventListener('input', () => {
    document.getElementById('type-value')!.textContent = weight.value;
    clearTimeout(timer); timer = window.setTimeout(() => void rebuildType(), 110);
  });
  const presetList = document.getElementById('type-presets')!;
  const builtinPresets = presetList.querySelectorAll<HTMLButtonElement>('button');
  const viscosity = document.getElementById('type-viscosity') as HTMLInputElement;
  const flow = document.getElementById('type-flow') as HTMLInputElement;
  const liquidControls = ([
    [viscosity, 'viscosite', (v: number) => lettering.setViscosity(v)],
    [flow, 'debit', (v: number) => lettering.setFlow(v)],
  ] as const).map(([input, param, apply]) => {
    const output = document.getElementById(input.id + '-value')!;
    const saved = qs.get(param);
    if (saved?.trim() && Number.isFinite(Number(saved))) input.valueAsNumber = Number(saved);
    const sync = () => {
      const fraction = input.valueAsNumber / 100;
      apply(fraction);
      input.style.setProperty('--t', String(fraction));
      output.textContent = input.value + ' %';
      input.setAttribute('aria-valuetext', output.textContent);
    };
    return { input, param, sync };
  });
  let managedPreset: HTMLButtonElement | undefined;
  let activePreset: HTMLButtonElement | undefined;
  const matchesLiquid = (button: HTMLButtonElement) =>
    liquidControls.every(({ input, param }) => input.value === button.dataset[param]);
  const syncLiquid = () => {
    for (const control of liquidControls) control.sync();
    const presets = Array.from(presetList.querySelectorAll<HTMLButtonElement>('button'));
    if (!activePreset || !matchesLiquid(activePreset)) {
      activePreset = managedPreset && matchesLiquid(managedPreset) ? managedPreset : presets.find(matchesLiquid);
    }
    for (const button of presets) {
      button.setAttribute('aria-pressed', String(button === activePreset));
    }
  };
  const saveLiquid = () => {
    const url = new URL(location.href);
    for (const { input, param } of liquidControls) url.searchParams.set(param, input.value);
    history.replaceState(null, '', url);
  };
  type LiquidPreset = { name: string; viscosite: string; debit: string };
  const presetPrefix = 'studio.typographie.prereglage.';
  const normalizeName = (name: string) => name.trim().normalize('NFC').toLocaleLowerCase('fr');
  const makePresetKey = () => presetPrefix + crypto.getRandomValues(new Uint32Array(4)).join('-');
  const reservedNames = new Set(Array.from(builtinPresets, button => normalizeName(button.textContent!)));
  const writePresetChip = (button: HTMLButtonElement, { name, viscosite, debit }: LiquidPreset) => {
    button.textContent = name;
    button.dataset.viscosite = viscosite;
    button.dataset.debit = debit;
  };
  const appendPreset = (key: string, preset: LiquidPreset) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.presetKey = key;
    writePresetChip(button, preset);
    presetList.append(button);
    return button;
  };
  const presetToggle = document.getElementById('type-save-preset') as HTMLButtonElement;
  const presetForm = document.getElementById('type-preset-form') as HTMLFormElement;
  const presetName = document.getElementById('type-preset-name') as HTMLInputElement;
  const presetError = document.getElementById('type-preset-error')!;
  const presetStatus = document.getElementById('type-preset-status')!;
  const presetActions = document.getElementById('type-preset-actions')!;
  const presetTarget = document.getElementById('type-preset-target')!;
  const renamePreset = document.getElementById('type-preset-rename') as HTMLButtonElement;
  const updatePreset = document.getElementById('type-preset-update') as HTMLButtonElement;
  const deletePreset = document.getElementById('type-preset-delete') as HTMLButtonElement;
  const confirmDelete = document.getElementById('type-preset-confirm')!;
  const cancelDelete = document.getElementById('type-preset-delete-no')!;
  const parsePreset = (value: unknown): LiquidPreset | null => {
    if (!value || typeof value !== 'object') return null;
    const { name, viscosite, debit } = value as Partial<Record<keyof LiquidPreset, unknown>>;
    if (typeof name !== 'string' || !name.trim() || name.length > presetName.maxLength) return null;
    const percentage = (raw: unknown) => {
      if (typeof raw === 'string' && /^(?:100|[1-9]?[0-9])$/.test(raw)) return raw;
      if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw <= 100) return String(raw);
      return null;
    };
    const viscosity = percentage(viscosite), flow = percentage(debit);
    return viscosity !== null && flow !== null ? { name, viscosite: viscosity, debit: flow } : null;
  };
  const readPreset = (key: string): LiquidPreset | null => {
    try { return parsePreset(JSON.parse(storeGet(key) ?? 'null')); }
    catch { return null; }
  };
  const savedPresets = () => {
    let keys: string[];
    try { keys = Object.keys(localStorage).filter(key => key.startsWith(presetPrefix)); }
    catch { return []; }
    return keys.flatMap(key => {
      const preset = readPreset(key);
      return preset ? [{ key, preset }] : [];
    });
  };
  for (const { key, preset } of savedPresets()) appendPreset(key, preset);
  const showPresetActions = () => {
    presetActions.hidden = !managedPreset;
    presetTarget.textContent = managedPreset ? `Préréglage personnel « ${managedPreset.textContent} »` : '';
    updatePreset.disabled = !managedPreset || matchesLiquid(managedPreset);
  };
  const showPresetMessage = (message: string, error = false) => {
    const output = error ? presetError : presetStatus;
    output.textContent = message;
    output.hidden = false;
  };
  let formTrigger: HTMLButtonElement | undefined;
  const closePresetEditors = (restoreFocus = false) => {
    const trigger = formTrigger ?? (confirmDelete.hidden ? undefined : deletePreset);
    formTrigger = undefined;
    presetForm.hidden = confirmDelete.hidden = presetStatus.hidden = presetError.hidden = true;
    trigger?.setAttribute('aria-expanded', 'false');
    presetForm.reset();
    presetName.setCustomValidity('');
    if (restoreFocus) trigger?.focus();
  };
  const openNameForm = (trigger: HTMLButtonElement, name = '') => {
    const alreadyOpen = formTrigger === trigger;
    closePresetEditors(alreadyOpen);
    if (alreadyOpen) return;
    formTrigger = trigger;
    trigger.setAttribute('aria-expanded', 'true');
    document.getElementById('type-preset-submit')!.textContent = trigger === renamePreset ? 'Enregistrer le nom' : 'Enregistrer';
    presetForm.hidden = false;
    presetName.value = name;
    presetName.focus();
    presetName.select();
  };
  for (const { input } of liquidControls) {
    input.addEventListener('input', () => { syncLiquid(); showPresetActions(); });
    input.addEventListener('change', saveLiquid);
  }
  presetList.addEventListener('click', event => {
    const button = (event.target as HTMLElement).closest('button');
    if (!button) return;
    closePresetEditors();
    managedPreset = button.dataset.presetKey ? button : undefined;
    activePreset = button;
    for (const { input, param } of liquidControls) input.value = button.dataset[param]!;
    syncLiquid();
    showPresetActions();
    saveLiquid();
  });
  presetToggle.addEventListener('click', () => openNameForm(presetToggle));
  renamePreset.addEventListener('click', () => openNameForm(renamePreset, managedPreset?.textContent ?? ''));
  document.getElementById('type-preset-cancel')!.addEventListener('click', () => closePresetEditors(true));
  cancelDelete.addEventListener('click', () => closePresetEditors(true));
  for (const editor of [presetForm, confirmDelete]) {
    editor.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      closePresetEditors(true);
    });
  }
  const currentPreset = (button: HTMLButtonElement) => {
    const preset = readPreset(button.dataset.presetKey!);
    if (preset && preset.name === button.textContent &&
        preset.viscosite === button.dataset.viscosite && preset.debit === button.dataset.debit) return preset;
    showPresetMessage('Ce préréglage a changé. Rechargez le studio pour actualiser la liste.', true);
    return null;
  };
  const persistPreset = (key: string, preset: LiquidPreset | null) => {
    const saved = storeSet(key, preset ? JSON.stringify(preset) : null);
    if (!saved) showPresetMessage('Impossible de modifier les préréglages dans ce navigateur.', true);
    return saved;
  };
  presetName.addEventListener('input', () => { presetName.setCustomValidity(''); presetError.hidden = true; });
  presetForm.addEventListener('submit', event => {
    event.preventDefault();
    const editing = formTrigger === renamePreset ? managedPreset : undefined;
    const stored = editing ? currentPreset(editing) : null;
    if (editing && !stored) return;
    const name = presetName.value.trim();
    const normalized = normalizeName(name);
    // Les anciennes clés par nom restent valables. Le nom affiché peut changer sans déplacer la valeur.
    const key = editing?.dataset.presetKey ?? makePresetKey();
    const duplicate = reservedNames.has(normalized) || savedPresets().some(entry =>
      entry.key !== key && normalizeName(entry.preset.name) === normalized);
    if (!name || duplicate) {
      presetName.setCustomValidity(name ? 'Ce nom est déjà utilisé.' : 'Saisissez un nom pour ce préréglage.');
      presetName.reportValidity();
      return;
    }
    const preset = { name, viscosite: stored?.viscosite ?? viscosity.value, debit: stored?.debit ?? flow.value };
    if (!persistPreset(key, preset)) return;
    if (editing) writePresetChip(editing, preset);
    else {
      managedPreset = activePreset = appendPreset(key, preset);
      saveLiquid();
    }
    closePresetEditors();
    syncLiquid();
    showPresetActions();
    managedPreset?.focus();
  });
  updatePreset.addEventListener('click', () => {
    if (!managedPreset) return;
    closePresetEditors();
    const stored = currentPreset(managedPreset);
    if (!stored) return;
    const preset = { ...stored, viscosite: viscosity.value, debit: flow.value };
    if (!persistPreset(managedPreset.dataset.presetKey!, preset)) return;
    writePresetChip(managedPreset, preset);
    activePreset = managedPreset;
    syncLiquid();
    showPresetActions();
    managedPreset.focus();
    showPresetMessage(`Préréglage « ${preset.name} » mis à jour.`);
  });
  deletePreset.addEventListener('click', () => {
    if (!managedPreset) return;
    const alreadyOpen = !confirmDelete.hidden;
    closePresetEditors(alreadyOpen);
    if (alreadyOpen) return;
    document.getElementById('type-preset-confirm-label')!.textContent = `Supprimer « ${managedPreset.textContent} » ?`;
    confirmDelete.hidden = false;
    deletePreset.setAttribute('aria-expanded', 'true');
    cancelDelete.focus();
  });
  document.getElementById('type-preset-delete-yes')!.addEventListener('click', () => {
    if (!managedPreset) return;
    const stored = currentPreset(managedPreset);
    if (!stored || !persistPreset(managedPreset.dataset.presetKey!, null)) return;
    closePresetEditors();
    managedPreset.remove();
    if (activePreset === managedPreset) activePreset = undefined;
    managedPreset = undefined;
    syncLiquid();
    showPresetActions();
    presetToggle.focus();
    showPresetMessage(`Préréglage « ${stored.name} » supprimé.`);
  });
  const transferFormat = 'studio-typographie-liquide';
  document.getElementById('type-preset-export')!.addEventListener('click', () => {
    presetStatus.hidden = presetError.hidden = true;
    const presets = savedPresets().map(({ preset }) =>
      ({ name: preset.name, viscosite: Number(preset.viscosite), debit: Number(preset.debit) }));
    if (!presets.length) {
      showPresetMessage('Aucun préréglage personnel à exporter.');
      return;
    }
    const json = JSON.stringify({ format: transferFormat, version: 1, presets }, null, 2);
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    link.download = 'prereglages-typographie-liquide.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  });
  const importInput = document.getElementById('type-preset-import') as HTMLInputElement;
  importInput.addEventListener('change', async () => {
    const file = importInput.files?.[0];
    importInput.value = '';
    if (!file) return;
    presetStatus.hidden = presetError.hidden = true;
    const incoming: LiquidPreset[] = [];
    try {
      const data = JSON.parse(await file.text()) as { format?: unknown; version?: unknown; presets?: unknown } | null;
      if (data?.format !== transferFormat || data.version !== 1 || !Array.isArray(data.presets)) throw new Error('format');
      for (const [index, value] of data.presets.entries()) {
        const preset = parsePreset(value);
        if (!preset) {
          showPresetMessage(`Préréglage n° ${index + 1} invalide. Vérifiez le nom et les valeurs de 0 à 100.`, true);
          return;
        }
        incoming.push({ ...preset, name: preset.name.trim() });
      }
    } catch {
      showPresetMessage('Choisissez un fichier JSON exporté depuis Typographie liquide.', true);
      return;
    }
    const names = new Map<string, LiquidPreset | null>();
    for (const name of reservedNames) names.set(name, null);
    for (const { preset } of savedPresets()) names.set(normalizeName(preset.name), preset);
    let added = 0, renamed = 0, skipped = 0;
    for (const preset of incoming) {
      let name = preset.name, suffixNumber = 2;
      while (names.has(normalizeName(name))) {
        const saved = names.get(normalizeName(name));
        if (saved?.viscosite === preset.viscosite && saved.debit === preset.debit) break;
        const suffix = ` (${suffixNumber++})`;
        const stem = preset.name.slice(0, presetName.maxLength - suffix.length).replace(/[\uD800-\uDBFF]$/, '').trimEnd();
        name = stem + suffix;
      }
      if (names.has(normalizeName(name))) {
        skipped++;
        continue;
      }
      const key = makePresetKey();
      const imported = { ...preset, name };
      if (!persistPreset(key, imported)) break;
      names.set(normalizeName(name), imported);
      appendPreset(key, imported);
      added++;
      if (name !== preset.name) renamed++;
    }
    syncLiquid();
    const summary = `Importés : ${added} sur ${incoming.length}.`
      + (renamed ? ` Renommés pour éviter un conflit : ${renamed}.` : '')
      + (skipped ? ` Déjà présents : ${skipped}.` : '');
    showPresetMessage(summary);
  });
  syncLiquid();
  if (activePreset?.dataset.presetKey) managedPreset = activePreset;
  showPresetActions();
  pourButton.onclick = () => {
    if (objectOptions.hidden) openDrawer(null);
    lettering.pour();
  };
  document.getElementById('type-clear')!.onclick = () => lettering.clear();
  await rebuildType();
}
const catSel = document.getElementById('o-cat') as HTMLSelectElement;
const CATEGORIES = [['bouteilles', 'Bouteilles'], ['bieres', 'Bières'], ['bar', 'Whisky et cocktails'], ['canettes', 'Canettes'], ['parfums', 'Parfums'], ['lunettes', 'Lunettes'], ['fruits', 'Fruits'], ['gateaux', 'Gâteaux'], ['objets', 'Objets du lab']] as const;
for (const [id, label] of CATEGORIES) catSel.add(new Option(label, id, false, id === category));
const modelSel = document.getElementById('o-model') as HTMLSelectElement;
if (bs.object) for (const o of STUDIO_OBJECTS.filter((x) => x.category === category)) modelSel.add(new Option(o.label, o.id, false, o.id === bs.object.id));
else for (const m of BOTTLE_MODELS) modelSel.add(new Option(MODEL_LABELS[m], m, false, m === settings.model));
// Cartes : catégories (pictogramme), modèles (silhouette du profil pour les bouteilles), décors (vignette).
picker(catSel, 'p-cat', (id) => icon(id));
picker(modelSel, 'p-model', (id) => glyph(bs.object ? icon(category) : silhouette(id as BottleModel)));
(document.getElementById('model-count') as HTMLElement).textContent = `${modelSel.options.length} au choix`;
// Bouton de la scène dans la bande : catégorie et modèle en cours.
(document.getElementById('scene-ico') as unknown as SVGUseElement).setAttribute('href', `#i-${category}`);
(document.getElementById('scene-cat') as HTMLElement).textContent = CATEGORIES.find(([id]) => id === category)![1];
(document.getElementById('scene-name') as HTMLElement).textContent = modelSel.selectedOptions[0]?.text ?? '';
function reloadWith(objet: string | null, modele: string | null): void {
  saveState();
  const q = new URLSearchParams(location.search);
  if (objet) q.set('objet', objet); else q.delete('objet');
  if (modele) q.set('modele', modele);
  if (objet !== 'cube' && objet !== 'boule') {
    for (const key of ['interieur', 'interieur-fige', 'pression-neon', 'lumiere-orbe', 'densite-orbe']) q.delete(key);
    for (const mode of Object.keys(interiorColors)) q.delete('couleur-' + mode);
  }
  if (objet !== 'prisme') {
    for (const key of ['verre-prisme', 'source-prisme', 'inclinaison', 'orientation', 'brume', 'onde',
      'largeur-faisceau', 'puissance-prisme', 'projection']) q.delete(key);
  }
  if (modele && isCedea(modele)) { q.delete('boisson'); q.delete('co2'); }
  location.search = q.toString();
}
catSel.addEventListener('change', () => reloadWith(STUDIO_OBJECTS.find((o) => o.category === catSel.value)?.id ?? null, null));
modelSel.addEventListener('change', () => (bs.object ? reloadWith(modelSel.value, null) : reloadWith(null, modelSel.value)));
if (bs.object) {
  // Objet ou verre à bière : ni débouchage, ni étiquette. CO₂ : seulement pour un contenu à bulles (bière).
  if (!bs.object.medium?.bubbles && !bs.object.barContents?.bubbles) (document.getElementById('c-co2') as HTMLElement).closest<HTMLElement>('.ctl')!.style.display = 'none';
  labelBtn.hidden = true;
}
// Remplissage : bouteilles, et objets à contenu liquide visible (bière, parfum).
if (!bs.object || (manipulation.hasLiquid && (category === 'bieres' || category === 'parfums' || category === 'bar'))) document.getElementById('g-fill')!.hidden = false;
// Glaçons (canette dans le bac) : curseur de fonte, à la place du CO₂.
if (bs.hasIce) document.getElementById('g-melt')!.hidden = false;
// Givre et gouttes : sur ce qui sort du frigo (bouteilles, bières, canettes) et sur la peau des fruits. Un flacon de parfum
// n'en sort pas : ni givre, ni gouttes, donc jamais d'eau à son pied. Objet du lab, lunettes : ni givre ni CO₂. La bande
// ne montre que les curseurs qui agissent sur l'objet.
if (category === 'parfums') {
  S.frost = 0;
  for (const id of ['c-frost', 'c-drops']) (document.getElementById(id) as HTMLElement).closest<HTMLElement>('.ctl')!.style.display = 'none';
}
if (category === 'objets' || category === 'lunettes' || category === 'fruits' || category === 'gateaux') {
  if (category !== 'fruits' || !qs.has('givre')) S.frost = 0;
  // Ni CO₂ ni (sauf les fruits : buée et perles d'eau sur la peau) givre et gouttes : le panneau garde le plateau tournant
  // et prend la lumière et le rétroéclairage (sinon ils ne sont qu'au fond du tiroir Scène et du volet Lumière).
  for (const id of category === 'fruits' ? ['c-co2'] : ['c-frost', 'c-drops', 'c-co2']) (document.getElementById(id) as HTMLElement).closest<HTMLElement>('.ctl')!.style.display = 'none';
  for (const id of ['g-live-light', 'g-live-backlight']) (document.getElementById(id) as HTMLElement).style.display = '';
}
const creditEl = document.getElementById('credit') as HTMLElement;
creditEl.textContent = bs.object?.credit ?? '';
creditEl.hidden = !bs.object?.credit;
const plateSel = document.getElementById('o-plate') as HTMLSelectElement;
for (const [id, def] of Object.entries(PLATES)) plateSel.add(new Option(def.label, id, false, id === S.plate));
const plateName = document.getElementById('plate-name') as HTMLElement;
const paintPlateName = (): void => { plateName.textContent = plateSel.disabled ? 'cachée par le décor' : PLATES[plateSel.value as PlateId].label; };
plateSel.addEventListener('change', () => { S.plate = plateSel.value as PlateId; void applyPlate(S.plate); saveState(); paintPlateName(); });
plateSel.disabled = decor !== 'studio';   // la plaque habille le socle, caché par les autres décors
// Décor : scène reconstruite (rechargement). La direction du soleil est celle du nouveau décor (?dir= oublié).
const decorSel = document.getElementById('o-decor') as HTMLSelectElement;
for (const d of DECORS) decorSel.add(new Option(d.label, d.id, false, d.id === decor));
/** Vignettes des décors : rendu réel (decors/<id>.webp, tools/decor-thumbnails.mjs) posé sur ce dégradé, qui reste
 *  visible quand le fichier manque (variante CDN studio-artifact.html, sans fichiers locaux). */
const DECOR_THUMB: Record<DecorId, string> = {
  studio: 'linear-gradient(#c88d84, #93605a 62%, #0c0c0e 62%, #26262a)',
  or: 'linear-gradient(100deg, #f0cf83, #a97c35 55%, #5d4219), linear-gradient(#000, #000)',
  chaux: 'radial-gradient(ellipse at 30% 30%, #f1e8d9, #d3c3a8 55%, #ad9a7a)',
  metal: 'repeating-linear-gradient(0deg, rgba(255,255,255,.12) 0 1px, transparent 1px 3px), linear-gradient(100deg, #e0dbd2, #a39d92 55%, #6d685f)',
  velours: 'linear-gradient(90deg, #0c1438, #2d4290 22%, #0c1438 45%, #354b9e 70%, #0c1438)',
  marbre: 'linear-gradient(128deg, #121214 38%, #d9d2c4 40%, #3b3a38 43%, #121214 47%, #19191b)',
  feuille: 'linear-gradient(120deg, #f2d27f, #b98a35 45%, #f0cd76 70%, #8d6524)',
  nuit: 'radial-gradient(circle at 50% 38%, #6b4a22, #1a1108 55%, #070605)',
  soie: 'linear-gradient(115deg, #b89a6e, #f3e2c4 25%, #c5a87c 45%, #f6e8cf 65%, #a88a60)',
  satinrose: 'linear-gradient(100deg, #c98f86, #f7dcd5 22%, #d9a59c 40%, #fbe7e1 58%, #c4887f 80%, #ecc4bb)',
  soiefluide: 'repeating-linear-gradient(95deg, #cdb3a8 0 6%, #f6e9e2 10%, #d9c1b6 15%)',
  damier: 'repeating-conic-gradient(#2833a8 0 25%, #eee8dc 0 50%) center / 22px 22px',
  travertin: 'repeating-linear-gradient(0deg, rgba(110,90,64,.18) 0 2px, transparent 2px 7px), linear-gradient(#e2d2b4, #c9b48f)',
  eau: 'linear-gradient(#1b2226, #3c3428 45%, #05080a 55%, #1c2023)',
  salle: 'radial-gradient(ellipse 22% 30% at 50% 32%, #ffd89a, transparent 70%), linear-gradient(transparent 58%, #2a1c0b 58%, #120c05), linear-gradient(90deg, #6e4e22, #c99a48 20%, #efe7d8 24%, #b8893f 28%, #6e4e22 50%, #b8893f 72%, #efe7d8 76%, #c99a48 80%, #6e4e22)',
  bokeh: 'radial-gradient(circle at 26% 36%, #9ab8bb 0 1%, transparent 4%), radial-gradient(ellipse at 30% 100%, #263a3b, transparent 65%), radial-gradient(ellipse at 90% 80%, #1b2b2c, #020607 75%)',
  petale: 'radial-gradient(ellipse 30% 60% at 45% 50%, #f3eee6 60%, #e3b45a 64%, transparent 68%), radial-gradient(circle at 50% 40%, #6b4a22, #070605 70%)',
  floral: 'radial-gradient(circle at 28% 34%, #f5ebe1 0 10%, transparent 11%), radial-gradient(circle at 72% 26%, #dc7790 0 8%, transparent 9%), radial-gradient(circle at 64% 72%, #9c1f36 0 6%, transparent 7%), radial-gradient(circle at 22% 78%, #f0c9c5 0 7%, transparent 8%), radial-gradient(ellipse at 50% 42%, #f6dcd7, #d4a39d 78%)',
  atelier: 'linear-gradient(118deg, transparent 30%, rgba(255,226,170,.35) 34%, transparent 40%, transparent 46%, rgba(255,226,170,.28) 50%, transparent 56%), linear-gradient(#3a332b 60%, #5a4129 60%, #2b1e12)',
};
const decorBackground = (id: string) => `url(decors/${id}.webp) center / cover, ${DECOR_THUMB[id as DecorId]}`;
picker(decorSel, 'p-decor', id => { const s = document.createElement('span'); s.className = 'thumb'; s.style.background = decorBackground(id); return s; });
document.getElementById('cloth-note')!.hidden = !bs.clothCorners;
decorSel.addEventListener('change', () => {
  saveState();
  const q = new URLSearchParams(location.search);
  if (decorSel.value === 'studio') q.delete('decor'); else q.set('decor', decorSel.value);
  q.delete('dir');
  q.delete('couleur');   // la couleur choisie appartient au décor quitté
  location.search = q.toString();
});
// Couleur du décor (tissus, murs, socles ; fond du cyclorama en « studio ») : ?couleur=rrggbb, appliquée en direct.
const decorColorGrp = document.getElementById('g-decor-color') as HTMLElement;
const decorColorIn = document.getElementById('o-decor-color') as HTMLInputElement;
const decorColorReset = document.getElementById('o-decor-color-reset') as HTMLButtonElement;
decorColorGrp.hidden = !bs.decorDefaultColor;
if (bs.decorDefaultColor) {
  const qColor = qs.get('couleur');
  const valid = qColor && /^[0-9a-f]{6}$/i.test(qColor) ? '#' + qColor.toLowerCase() : null;
  decorColorIn.value = valid ?? bs.decorDefaultColor;
  if (valid) bs.setDecorColor(valid);
  const setColorParam = (hex: string | null): void => {
    const q = new URLSearchParams(location.search);
    if (hex) q.set('couleur', hex.slice(1)); else q.delete('couleur');
    const str = q.toString();
    history.replaceState(null, '', str ? '?' + str : location.pathname);
  };
  decorColorIn.addEventListener('input', () => { bs.setDecorColor(decorColorIn.value); setColorParam(decorColorIn.value); });
  decorColorReset.addEventListener('click', () => {
    bs.setDecorColor(null); decorColorIn.value = bs.decorDefaultColor!; setColorParam(null);
  });
}
// Réglages des tissus : uniforms seulement, conservés séparément pour le satin et la soie.
const textileGrp = document.getElementById('g-textile') as HTMLElement;
textileGrp.hidden = !bs.getTextileSettings();
if (!textileGrp.hidden) {
  const satin = decor === 'soie' || decor === 'satinrose';
  const prefix = satin ? 'satin' : 'soie';
  const keys = Object.keys(TEXTILE_DEFAULTS) as (keyof TextileSettings)[];
  const suffix: Record<keyof TextileSettings, string> = { fineness: 'trame', relief: 'relief', brightness: 'brillance' };
  document.getElementById('h-textile')!.textContent = satin ? 'Matière du satin' : 'Matière de la soie';
  const initial = { ...TEXTILE_DEFAULTS };
  for (const key of keys) initial[key] = num(`${prefix}-${suffix[key]}`, TEXTILE_DEFAULTS[key], TEXTILE_MIN[key], TEXTILE_MAX[key]);
  bs.setTextileSettings(initial);
  const paintTextile = (): void => {
    const values = bs.getTextileSettings()!;
    for (const key of keys) {
      const input = document.getElementById(`c-textile-${key}`) as HTMLInputElement;
      const output = document.getElementById(`v-textile-${key}`) as HTMLOutputElement;
      const value = values[key];
      input.min = String(TEXTILE_MIN[key]); input.max = String(TEXTILE_MAX[key]); input.value = String(value);
      input.style.setProperty('--t', String((value - TEXTILE_MIN[key]) / (TEXTILE_MAX[key] - TEXTILE_MIN[key])));
      const label = key === 'fineness' ? `${value.toFixed(2).replace('.', ',')} ×` : `${Math.round(value * 100)} %`;
      output.textContent = label; input.setAttribute('aria-valuetext', label);
    }
  };
  const saveTextile = (): void => {
    const q = new URLSearchParams(location.search), values = bs.getTextileSettings()!;
    for (const key of keys) {
      const param = `${prefix}-${suffix[key]}`;
      if (values[key] === TEXTILE_DEFAULTS[key]) q.delete(param); else q.set(param, String(values[key]));
    }
    history.replaceState(null, '', q.size ? '?' + q.toString() : location.pathname);
  };
  for (const key of keys) document.getElementById(`c-textile-${key}`)!.addEventListener('input', event => {
    bs.setTextileSettings({ [key]: Number((event.target as HTMLInputElement).value) });
    paintTextile(); saveTextile(); suspend();
  });
  document.getElementById('textile-reset')!.addEventListener('click', () => {
    bs.setTextileSettings(TEXTILE_DEFAULTS); paintTextile(); saveTextile(); suspend();
  });
  paintTextile();
}
// Eau de la salle dorée : réglages locaux, conservés dans les liens partagés.
// Fruits : diffusion, translucidité et contre-jour, sans recompilation (uniforms). État dans l'adresse.
const fruitGrp = document.getElementById('g-fruit') as HTMLElement;
const fruit = bs.object?.fruit ?? null;
fruitGrp.hidden = !fruit;
{
  // Fruits mous : appui au pointeur sur les fruits scannés. ?mou=0 : coupé (le pointeur ne fait qu'orbiter).
  const softRow = document.getElementById('fruit-soft') as HTMLElement, softBox = document.getElementById('c-fruit-soft') as HTMLInputElement;
  softRow.hidden = !fruit || fruit.scanMeshes.length === 0;
  if (fruit && fruit.scanMeshes.length) {
    let orbitWas = true;
    const soft = createFruitSoftness({
      group: fruit.group, meshes: fruit.scanMeshes, camera, canvas: renderer.domElement,
      onGesture: suspend,
      setOrbit: (on) => { if (on) controls.enabled = orbitWas; else { orbitWas = controls.enabled; controls.enabled = false; } },
      onDeform: () => { fruit.back.shadow.needsUpdate = true; },
    });
    fruitSoft = soft;
    soft.enabled = softBox.checked = qs.get('mou') !== '0';
    softBox.addEventListener('change', () => {
      soft.enabled = softBox.checked;
      const u = new URL(location.href);
      if (softBox.checked) u.searchParams.delete('mou'); else u.searchParams.set('mou', '0');
      history.replaceState(null, '', u);
    });
    // Gestes : enfoncer (?appui=0 le coupe) et porter (?porter=0).
    for (const [id, key, param] of [['c-fruit-press', 'allowPress', 'appui'], ['c-fruit-carry', 'allowCarry', 'porter']] as const) {
      const box = document.getElementById(id) as HTMLInputElement;
      soft[key] = box.checked = qs.get(param) !== '0';
      box.addEventListener('change', () => {
        soft[key] = box.checked;
        const u = new URL(location.href);
        if (box.checked) u.searchParams.delete(param); else u.searchParams.set(param, '0');
        history.replaceState(null, '', u);
      });
    }
    // Jolt et les cages sont préparés après le chargement, hors du premier appui (pas d'attente sous le doigt).
    if (soft.enabled) setTimeout(() => { void soft.prepare().catch((e: unknown) => console.error('fruits mous :', e)); }, 1500);
  }
  // Agrume à éplucher : écorce arrachée par morceaux, quartiers détachés. ?eplucher=0 : coupé.
  const peelRow = document.getElementById('fruit-peel') as HTMLElement, peelBox = document.getElementById('c-fruit-peel') as HTMLInputElement;
  peelRow.hidden = !fruit || fruit.peelable.length === 0;
  if (fruit && fruit.peelable.length) {
    let orbitWas = true;
    const peel = createFruitPeeling({
      group: fruit.group, fruits: fruit.peelable, camera, canvas: renderer.domElement,
      onGesture: suspend,
      setOrbit: (on) => { if (on) controls.enabled = orbitWas; else { orbitWas = controls.enabled; controls.enabled = false; } },
      onChange: () => { fruit.back.shadow.needsUpdate = true; },
    });
    fruitPeel = peel;
    peel.enabled = peelBox.checked = qs.get('eplucher') !== '0';
    peelBox.addEventListener('change', () => {
      peel.enabled = peelBox.checked;
      const u = new URL(location.href);
      if (peelBox.checked) u.searchParams.delete('eplucher'); else u.searchParams.set('eplucher', '0');
      history.replaceState(null, '', u);
    });
    if (peel.enabled) setTimeout(() => { void peel.prepare().catch((e: unknown) => console.error('agrume à éplucher :', e)); }, 1500);
  }
}
if (fruit) {
  const C = fruit.controls;
  const sliders = [
    ['diffusion', 'sssr', 0, 3, (v: number) => `${v.toFixed(2).replace('.', ',')} ×`],
    ['translucency', 'ssst', 0, 3, (v: number) => `${v.toFixed(2).replace('.', ',')} ×`],
    ['backlight', 'cj', 0, 8, (v: number) => v.toFixed(1).replace('.', ',')],
    ['backAzimuth', 'cja', -180, 180, (v: number) => `${Math.round(v)}°`],
  ] as const;
  const url = (): void => {
    const u = new URL(location.href);
    for (const [key, param] of sliders) { if (C[key] === FRUIT_DEFAULTS[key]) u.searchParams.delete(param); else u.searchParams.set(param, String(C[key])); }
    if (C.enabled) u.searchParams.delete('sss'); else u.searchParams.set('sss', '0');
    history.replaceState(null, '', u);
  };
  const paint = (key: typeof sliders[number][0], fmt: (v: number) => string): void => {
    (document.getElementById(`c-fruit-${key}`) as HTMLInputElement).value = String(C[key]);
    (document.getElementById(`v-fruit-${key}`) as HTMLOutputElement).textContent = fmt(C[key]);
  };
  for (const [key, param, lo, hi, fmt] of sliders) {
    C[key] = num(param, FRUIT_DEFAULTS[key], lo, hi);
    paint(key, fmt);
    document.getElementById(`c-fruit-${key}`)!.addEventListener('input', (e) => {
      C[key] = Number((e.target as HTMLInputElement).value);
      paint(key, fmt); fruit.apply(); url(); suspend();
    });
  }
  const sw = document.getElementById('c-fruit-enabled') as HTMLInputElement;
  C.enabled = qs.get('sss') !== '0';
  sw.checked = C.enabled;
  sw.addEventListener('change', () => { C.enabled = sw.checked; fruit.apply(); url(); suspend(); });
  fruit.apply();
}
const hallWaterGrp = document.getElementById('g-hall-water') as HTMLElement;
hallWaterGrp.hidden = !bs.getHallWaterSettings();
if (!hallWaterGrp.hidden) {
  const keys = Object.keys(HALL_WATER_DEFAULTS) as (keyof HallWaterSettings)[];
  const suffix: Record<keyof HallWaterSettings, string> = { intensity: 'reflets', sharpness: 'nettete', waves: 'ondes' };
  const initial = { ...HALL_WATER_DEFAULTS };
  for (const key of keys) initial[key] = num(`eau-${suffix[key]}`, initial[key], HALL_WATER_MIN[key], HALL_WATER_MAX[key]);
  bs.setHallWaterSettings(initial);
  const paintWater = (): void => {
    const values = bs.getHallWaterSettings()!;
    for (const key of keys) {
      const input = document.getElementById(`c-hall-water-${key}`) as HTMLInputElement;
      const output = document.getElementById(`v-hall-water-${key}`) as HTMLOutputElement;
      const value = values[key], label = `${Math.round(value * 100)} %`;
      input.min = String(HALL_WATER_MIN[key]); input.max = String(HALL_WATER_MAX[key]); input.value = String(value);
      input.style.setProperty('--t', String((value - HALL_WATER_MIN[key]) / (HALL_WATER_MAX[key] - HALL_WATER_MIN[key])));
      output.textContent = label; input.setAttribute('aria-valuetext', label);
    }
  };
  const saveWater = (): void => {
    const q = new URLSearchParams(location.search), values = bs.getHallWaterSettings()!;
    for (const key of keys) {
      const param = `eau-${suffix[key]}`;
      if (values[key] === HALL_WATER_DEFAULTS[key]) q.delete(param); else q.set(param, String(values[key]));
    }
    history.replaceState(null, '', q.size ? '?' + q.toString() : location.pathname);
  };
  for (const key of keys) document.getElementById(`c-hall-water-${key}`)!.addEventListener('input', event => {
    bs.setHallWaterSettings({ [key]: Number((event.target as HTMLInputElement).value) });
    paintWater(); saveWater(); suspend();
  });
  document.getElementById('hall-water-reset')!.addEventListener('click', () => {
    bs.setHallWaterSettings(HALL_WATER_DEFAULTS); paintWater(); saveWater(); suspend();
  });
  paintWater();
}
// Réglages du décor bokeh, appliqués sans rechargement ni recompilation des matériaux.
const bokehGrp = document.getElementById('g-bokeh') as HTMLElement;
bokehGrp.hidden = decor !== 'bokeh';
if (decor === 'bokeh') {
  const keys = Object.keys(BOKEH_DEFAULTS) as (keyof BokehSettings)[];
  const paintBokeh = (): void => {
    for (const key of keys) {
      const input = document.getElementById(`c-bokeh-${key}`) as HTMLInputElement;
      const output = document.getElementById(`v-bokeh-${key}`) as HTMLOutputElement;
      const value = S.bokeh[key];
      input.min = String(BOKEH_MIN[key]);
      input.max = String(BOKEH_MAX[key]);
      input.value = String(value);
      input.style.setProperty('--t', String((value - BOKEH_MIN[key]) / (BOKEH_MAX[key] - BOKEH_MIN[key])));
      const label = key === 'speed' ? (value === 0 ? 'Pause' : `${value.toFixed(2).replace('.', ',')} ×`) : `${Math.round(value * 100)} %`;
      output.textContent = label;
      input.setAttribute('aria-valuetext', label);
    }
  };
  for (const key of keys) {
    document.getElementById(`c-bokeh-${key}`)!.addEventListener('input', (event) => {
      bs.setBokehSettings({ [key]: Number((event.target as HTMLInputElement).value) });
      Object.assign(S.bokeh, bs.getBokehSettings());
      paintBokeh(); suspend(); saveState();
    });
  }
  document.getElementById('bokeh-reset')!.addEventListener('click', () => {
    bs.setBokehSettings(BOKEH_DEFAULTS);
    Object.assign(S.bokeh, BOKEH_DEFAULTS);
    paintBokeh(); suspend(); saveState();
  });
  paintBokeh();
}
// Marque gravée sur le bouchon (flacons) : ?marque=…, « rabanne » par défaut ; redessinée à la frappe.
const brandGrp = document.getElementById('g-brand') as HTMLElement;
const brandIn = document.getElementById('o-brand') as HTMLInputElement;
brandGrp.hidden = !bs.hasCapBrand;
if (bs.hasCapBrand) {
  brandIn.value = qBrand?.slice(0, 24) ?? bs.object?.cap?.brand ?? '';
  bs.setCapBrand(brandIn.value);
  brandIn.addEventListener('input', () => {
    bs.setCapBrand(brandIn.value);
    const q = new URLSearchParams(location.search);
    if (brandIn.value && brandIn.value !== bs.object?.cap?.brand) q.set('marque', brandIn.value); else q.delete('marque');
    const str = q.toString();
    history.replaceState(null, '', str ? '?' + str : location.pathname);
  });
}
// Boisson (C22b) : profil du débouchage et couleurs du liquide, gardée dans l'adresse (?boisson=…). Changer de boisson
// rebouche la bouteille.
const drinkSel = document.getElementById('o-drink') as HTMLSelectElement;
for (const d of DRINK_IDS) drinkSel.add(new Option(DRINKS[d].label, d));
const qDrink = qs.get('boisson') as Drink | null;
if (qDrink && DRINK_IDS.includes(qDrink)) bs.setDrink(qDrink);
drinkSel.value = bs.drink;
drinkSel.disabled = !!bs.object;
function selectDrink(d: Drink): void {
  popDueAt = -1; popShotAt = -1;
  bs.setDrink(d);
  drinkSel.value = d;
  paintPop();
  const q = new URLSearchParams(location.search);
  q.set('boisson', d);
  history.replaceState(null, '', '?' + q.toString());
  if (!engineEl.hidden) engine.refresh();
}
drinkSel.addEventListener('change', () => selectDrink(drinkSel.value as Drink));
const fogChk = document.getElementById('o-fog') as HTMLInputElement, dropsChk = document.getElementById('o-drops') as HTMLInputElement;
fogChk.checked = S.fog; dropsChk.checked = S.drops;
// Interrupteur des gouttes de la bande : même état que la case du tiroir d'options.
const dropsSw = document.getElementById('t-drops') as HTMLInputElement;
const paintDropsSwitch = (): void => { dropsSw.checked = S.drops; dropsSw.closest('.ctl')!.classList.toggle('off', !S.drops); };
const onShow = (): void => { S.fog = fogChk.checked; S.drops = dropsChk.checked; bs.setShow(S.fog, S.drops); paintDropsSwitch(); saveState(); };
fogChk.addEventListener('change', onShow);
dropsChk.addEventListener('change', onShow);
dropsSw.addEventListener('change', () => { dropsChk.checked = dropsSw.checked; onShow(); });
paintDropsSwitch();
const lensSel = document.getElementById('o-lens') as HTMLSelectElement;
for (const l of LENSES) lensSel.add(new Option(l.label, l.id, false, l.id === S.lens));
const frameChk = document.getElementById('o-frame') as HTMLInputElement;
frameChk.checked = S.keepFraming;
const repaintFstop = (): void => { fstopInput.dispatchEvent(new Event('paint')); };
lensSel.addEventListener('change', () => {
  S.lens = lensSel.value; selectLens(); repaintFstop(); saveState(); suspend(); if (!engineEl.hidden) engine.refresh();
});
frameChk.addEventListener('change', () => { S.keepFraming = frameChk.checked; LENS.keepFraming = S.keepFraming; saveState(); });
if (!settings.liveOptions) {
  // Page C18 : graphes d'avant les options ; plaque et surface ne sont pas réglables.
  plateSel.disabled = true; fogChk.disabled = true; dropsChk.disabled = true;
}
// Plaques en pastilles (texture ou teinte de la matière), boissons en pastilles de texte ; sans bouteille, pas de boisson.
picker(plateSel, 'p-plate', undefined, true);
for (const b of document.querySelectorAll<HTMLButtonElement>('#p-plate button')) {
  const def = PLATES[b.dataset.value as PlateId];
  b.style.setProperty('--sw', def.maps ? `url(plaques/${def.maps}_diff_1k.jpg)` : '#' + def.look.color.toString(16).padStart(6, '0'));
}
paintPlateName();
picker(drinkSel, 'p-drink');
(document.getElementById('g-drink') as HTMLElement).hidden = !!bs.object;

// ---------------------------------------------------------------- étiquette en calques (tiroir, glisser sur la bouteille)
// Tiroir ouvert : un calque se prend et se fait glisser directement sur le verre (il suit la surface), Maj + molette
// change sa taille, Alt + molette son angle ; ailleurs, le glisser fait tourner l'orbite. La chorégraphie est suspendue.
const LL = bs.labelLayers;
/** Échelle de la bouteille du studio (createBottle({ scale: 4 }), assemble.ts) : tailles affichées en cm réels. */
const REAL_SCALE = 4;
const KIND_LABEL: Record<LayerKind, string> = { text: 'Texte', image: 'Image', rule: 'Filet', barcode: 'Code-barres' };
const METAL_COLORS = { gold: '#d9ad3c', silver: '#cfd3d8' } as const;
/** Finitions du menu : finition de l'encre et, pour les métaux, teinte imposée. */
const FINISH_MENU: { value: string; label: string; finish: Finish; color?: string }[] = [
  { value: 'mat', label: 'Mat', finish: 'mat' }, { value: 'brillant', label: 'Brillant', finish: 'brillant' },
  { value: 'fluo', label: 'Fluo', finish: 'fluo' },
  { value: 'or', label: 'Dorure or', finish: 'metal', color: METAL_COLORS.gold }, { value: 'argent', label: 'Dorure argent', finish: 'metal', color: METAL_COLORS.silver },
  { value: 'cuivre', label: 'Dorure cuivre', finish: 'metal', color: '#c97a4b' }, { value: 'metal', label: 'Métal (couleur libre)', finish: 'metal' },
  { value: 'irise', label: 'Irisé', finish: 'irise' }, { value: 'holo', label: 'Prisme arc-en-ciel', finish: 'holo' },
  { value: 'emboss', label: 'Dorure gaufrée', finish: 'emboss', color: METAL_COLORS.gold },
  { value: 'nebula', label: 'Paillettes nébuleuses', finish: 'nebula' },
  { value: 'sparkle', label: 'Scintillement prismatique', finish: 'sparkle' },
  { value: 'shatter', label: 'Métal facetté', finish: 'shatter' },
  { value: 'vortex', label: 'Spirale dorée', finish: 'vortex' },
  { value: 'volume', label: 'Hologramme en volume', finish: 'volume' },
];
const PATTERN_FINISHES: ReadonlySet<Finish> = new Set(['holo', 'nebula', 'sparkle', 'shatter', 'vortex', 'volume']);
const cmReal = (m: number): string => { const c = (m / REAL_SCALE) * 100; return c < 1 ? `${(c * 10).toFixed(1)} mm` : `${c.toFixed(c < 10 ? 2 : 1)} cm`; };
const deg = (v: number): string => ((v > 0 ? '+' : '') + Math.round(v) + '°').replace('-', '−');

const listEl = document.getElementById('l-list') as HTMLOListElement;
const editEl = document.getElementById('l-edit') as HTMLElement;
const titleEl = document.getElementById('l-title') as HTMLElement;
const textIn = document.getElementById('l-text') as HTMLTextAreaElement;
const fontSel = document.getElementById('l-font') as HTMLSelectElement;
const weightSel = document.getElementById('l-weight') as HTMLSelectElement;
const alignSel = document.getElementById('l-align') as HTMLSelectElement;
const italicChk = document.getElementById('l-italic') as HTMLInputElement;
const finishSel = document.getElementById('l-finish') as HTMLSelectElement;
const patternEl = document.getElementById('l-pattern')!;
const prismPatternSel = document.getElementById('l-prism-pattern') as HTMLSelectElement;
const embossOptions = document.getElementById('l-emboss-options')!;
const embossModeSel = document.getElementById('l-emboss-mode') as HTMLSelectElement;
const embossMetalSel = document.getElementById('l-emboss-metal') as HTMLSelectElement;
const volumeOptions = document.getElementById('l-volume-options')!;
const volumeModeSel = document.getElementById('l-volume-mode') as HTMLSelectElement;
const volumeSubjectSel = document.getElementById('l-volume-subject') as HTMLSelectElement;
const colorWrap = document.getElementById('l-color-wrap')!;
const colorIn = document.getElementById('l-color') as HTMLInputElement;
const statusEl = document.getElementById('l-status') as HTMLElement;
const outlineEl = document.getElementById('l-outline') as unknown as SVGPolygonElement;
const overlayEl = document.getElementById('l-overlay') as unknown as SVGSVGElement;
for (const f of FINISH_MENU) finishSel.add(new Option(f.label, f.value));

let selected: string | null = null;
const current = (): Layer | null => layers.find((l) => l.id === selected) ?? null;

/** Calques enregistrés dans ce navigateur, un peu après la dernière modification. */
let saveTimer = 0;
function saveLayers(): void {
  if (reference) return;
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    if (!storeSet(LABEL_KEY, JSON.stringify({ version: 1, layers }))) statusEl.textContent = 'Stockage du navigateur plein : l’étiquette ne sera pas gardée au rechargement.';
  }, 300);
}
/** Calques → scène (textures et rectangle), puis enregistrement. */
function commit(): void { bs.setLabelLayers(layers); saveLayers(); recordLayers(); }

/** Menu des polices, par famille (les polices importées à la fin). */
function fillFonts(): void {
  const keep = fontSel.value;
  fontSel.replaceChildren();
  const groups = new Map<string, HTMLOptGroupElement>();
  for (const [id, f] of Object.entries(FONTS)) {
    let g = groups.get(f.group);
    if (!g) { g = document.createElement('optgroup'); g.label = f.group; groups.set(f.group, g); fontSel.append(g); }
    g.append(new Option(f.label, id));
  }
  fontSel.value = keep;
}

// Curseurs du calque choisi : apparence (selon le type) et position sur la bouteille.
interface LayerSlider {
  id: string; label: string; min: number; max: number; step: number; kinds: LayerKind[]; host: 'l-look' | 'l-place' | 'l-pattern-sliders';
  get: (l: Layer) => number; set: (l: Layer, v: number) => void; fmt: (l: Layer) => string;
}
const ALL: LayerKind[] = ['text', 'image', 'rule', 'barcode'];
const LAYER_SLIDERS: LayerSlider[] = [
  { id: 'l-size', label: 'Taille', min: Math.log10(0.002), max: Math.log10(0.6), step: 0.005, kinds: ALL, host: 'l-look',
    get: (l) => Math.log10(l.size), set: (l, v) => { l.size = 10 ** v; }, fmt: (l) => cmReal(l.size) },
  { id: 'l-width', label: 'Largeur', min: Math.log10(0.005), max: Math.log10(1.5), step: 0.005, kinds: ['rule', 'barcode'], host: 'l-look',
    get: (l) => Math.log10(Math.max(l.width, 0.005)), set: (l, v) => { l.width = 10 ** v; }, fmt: (l) => cmReal(l.width) },
  { id: 'l-spacing', label: 'Interlettrage', min: -0.1, max: 0.6, step: 0.01, kinds: ['text'], host: 'l-look',
    get: (l) => l.spacing, set: (l, v) => { l.spacing = v; }, fmt: (l) => `${l.spacing.toFixed(2)} em` },
  { id: 'l-arc', label: 'Courbure', min: -270, max: 270, step: 1, kinds: ['text'], host: 'l-look',
    get: (l) => l.arc, set: (l, v) => { l.arc = Math.abs(v) < 2 ? 0 : v; }, fmt: (l) => (l.arc ? deg(l.arc) : 'droit') },
  { id: 'l-outline', label: 'Contour', min: 0, max: 0.15, step: 0.005, kinds: ['text'], host: 'l-look',
    get: (l) => l.outline, set: (l, v) => { l.outline = v; }, fmt: (l) => (l.outline ? `${Math.round(l.outline * 100)} %` : 'plein') },
  { id: 'l-pattern-angle', label: 'Orientation', min: -180, max: 180, step: 1, kinds: ALL, host: 'l-pattern-sliders',
    get: (l) => l.patternAngle, set: (l, v) => { l.patternAngle = v; }, fmt: (l) => deg(l.patternAngle) },
  { id: 'l-pattern-scale', label: 'Échelle', min: Math.log2(PATTERN_SCALE_RANGE.min), max: Math.log2(PATTERN_SCALE_RANGE.max),
    step: 0.01, kinds: ALL, host: 'l-pattern-sliders',
    get: (l) => Math.log2(l.patternScale), set: (l, v) => { l.patternScale = 2 ** v; },
    fmt: (l) => `× ${l.patternScale.toLocaleString('fr-FR', { maximumFractionDigits: 2 })}` },
  { id: 'l-turn', label: 'Autour', min: -180, max: 180, step: 1, kinds: ALL, host: 'l-place',
    get: (l) => l.turn, set: (l, v) => { l.turn = v; }, fmt: (l) => deg(l.turn) },
  { id: 'l-y', label: 'Hauteur', min: 0, max: LL.top, step: 0.001, kinds: ALL, host: 'l-place',
    get: (l) => l.y, set: (l, v) => { l.y = v; }, fmt: (l) => cmReal(l.y) },
  { id: 'l-rot', label: 'Angle', min: -180, max: 180, step: 1, kinds: ALL, host: 'l-place',
    get: (l) => l.rot, set: (l, v) => { l.rot = v; }, fmt: (l) => deg(l.rot) },
];
for (const s of LAYER_SLIDERS) {
  const wrap = document.createElement('div');
  wrap.className = 'ctl';
  wrap.dataset.kinds = s.kinds.join(' ');
  wrap.innerHTML = `<div class="ctl-top"><label for="${s.id}">${s.label}</label><output id="v-${s.id}" for="${s.id}"></output></div>`
    + `<input class="rng" id="${s.id}" type="range" min="${s.min}" max="${s.max}" step="${s.step}">`;
  document.getElementById(s.host)!.append(wrap);
  const input = wrap.querySelector('input')!;
  input.addEventListener('input', () => {
    const l = current();
    if (!l) return;
    s.set(l, Number(input.value));
    paintLayerSlider(s, l);
    commit();
    if (s.id === 'l-size' || s.id === 'l-width') renderList();
  });
}
function paintLayerSlider(s: LayerSlider, l: Layer): void {
  const input = document.getElementById(s.id) as HTMLInputElement;
  const v = s.get(l);
  input.value = String(v);
  input.style.setProperty('--t', String(Math.min(1, Math.max(0, (v - s.min) / (s.max - s.min)))));
  (document.getElementById(`v-${s.id}`) as HTMLOutputElement).textContent = s.fmt(l);
}

/** Liste des calques, le plus haut en premier : choix, visibilité. */
function renderList(): void {
  listEl.replaceChildren();
  for (const l of [...layers].reverse()) {
    const li = document.createElement('li');
    li.classList.toggle('off', l.hidden);
    const sel = document.createElement('button');
    sel.type = 'button';
    sel.className = 'sel';
    sel.setAttribute('aria-current', String(l.id === selected));
    const k = document.createElement('span');
    k.className = 'k';
    k.textContent = KIND_LABEL[l.kind];
    sel.append(k, document.createTextNode(l.kind === 'text' ? (l.text.split('\n')[0] ?? '').slice(0, 40) || '(vide)' : cmReal(l.kind === 'image' ? l.size : l.width)));
    sel.addEventListener('click', () => selectLayer(l.id === selected ? null : l.id));
    const eye = document.createElement('button');
    eye.type = 'button';
    eye.className = 'eye';
    eye.textContent = l.hidden ? '○' : '●';
    eye.setAttribute('aria-pressed', String(!l.hidden));
    eye.setAttribute('aria-label', `${l.hidden ? 'Afficher' : 'Masquer'} le calque`);
    eye.addEventListener('click', () => { l.hidden = !l.hidden; commit(); renderList(); });
    li.append(sel, eye);
    listEl.append(li);
  }
}

function syncFinishOptions(l: Layer): void {
  patternEl.hidden = !PATTERN_FINISHES.has(l.finish);
  prismPatternSel.hidden = l.finish !== 'holo';
  embossOptions.hidden = l.finish !== 'emboss';
  volumeOptions.hidden = l.finish !== 'volume';
  colorWrap.hidden = l.kind === 'image' && l.finish !== 'emboss';
  prismPatternSel.value = l.prismPattern;
  embossModeSel.value = l.embossMode;
  volumeModeSel.value = l.volumeMode;
  volumeSubjectSel.value = l.volumeSubject;
  embossMetalSel.value = l.color === METAL_COLORS.gold ? 'gold' : l.color === METAL_COLORS.silver ? 'silver' : 'custom';
}

/** Champs du calque choisi ; les champs sans objet pour son type sont masqués. */
function syncEditor(): void {
  const l = current();
  editEl.hidden = !l;
  if (!l) return;
  titleEl.textContent = KIND_LABEL[l.kind];
  for (const el of editEl.querySelectorAll<HTMLElement>('[data-kinds]')) el.hidden = !el.dataset.kinds!.split(' ').includes(l.kind);
  textIn.value = l.text;
  if (!(l.font in FONTS)) l.font = 'segoe-ui';
  fontSel.value = l.font;
  weightSel.value = String(Math.round(l.weight / 100) * 100);
  alignSel.value = l.align;
  italicChk.checked = l.italic;
  colorIn.value = l.color;
  finishSel.value = FINISH_MENU.find((f) => f.finish === l.finish && f.color === l.color)?.value
    ?? (l.finish === 'metal' ? 'metal' : l.finish);
  syncFinishOptions(l);
  for (const s of LAYER_SLIDERS) paintLayerSlider(s, l);
}
function selectLayer(id: string | null): void { selected = id; renderList(); syncEditor(); }

/** Modification du calque choisi par un champ. */
function editLayer(fn: (l: Layer) => void, list = false): void {
  const l = current();
  if (!l) return;
  fn(l);
  commit();
  if (list) renderList();
}
textIn.addEventListener('input', () => editLayer((l) => { l.text = textIn.value.slice(0, 400); }, true));
fontSel.addEventListener('change', () => editLayer((l) => { l.font = fontSel.value; }));
weightSel.addEventListener('change', () => editLayer((l) => { l.weight = Number(weightSel.value); }));
alignSel.addEventListener('change', () => editLayer((l) => { l.align = alignSel.value as Layer['align']; }));
italicChk.addEventListener('change', () => editLayer((l) => { l.italic = italicChk.checked; }));
colorIn.addEventListener('input', () => editLayer((l) => {
  l.color = colorIn.value;
  if (l.finish === 'metal') finishSel.value = FINISH_MENU.find((f) => f.finish === l.finish && f.color === l.color)?.value ?? 'metal';
  if (l.finish === 'emboss') syncFinishOptions(l);
}));
finishSel.addEventListener('change', () => editLayer((l) => {
  const f = FINISH_MENU.find((x) => x.value === finishSel.value)!;
  l.finish = f.finish;
  if (f.color) l.color = f.color;
  // Fluo sur une encre blanche : vert fluo par défaut (le blanc ne peut pas être fluorescent).
  if (f.finish === 'fluo' && l.color === '#ffffff') l.color = '#5bff3c';
  colorIn.value = l.color;
  syncFinishOptions(l);
}));
prismPatternSel.addEventListener('change', () => editLayer((l) => { l.prismPattern = prismPatternSel.value as Layer['prismPattern']; }));
embossModeSel.addEventListener('change', () => editLayer((l) => { l.embossMode = embossModeSel.value as Layer['embossMode']; }));
volumeModeSel.addEventListener('change', () => editLayer((l) => { l.volumeMode = volumeModeSel.value as Layer['volumeMode']; }));
volumeSubjectSel.addEventListener('change', () => editLayer((l) => { l.volumeSubject = volumeSubjectSel.value as Layer['volumeSubject']; }));
embossMetalSel.addEventListener('change', () => {
  const metal = embossMetalSel.value;
  if (metal === 'gold' || metal === 'silver') editLayer((l) => { l.color = METAL_COLORS[metal]; colorIn.value = l.color; });
  else colorIn.focus();
});

// Ordre, duplication, suppression.
function move(delta: number): void {
  const i = layers.findIndex((l) => l.id === selected), j = i + delta;
  if (i < 0 || j < 0 || j >= layers.length) return;
  [layers[i], layers[j]] = [layers[j]!, layers[i]!];
  commit(); renderList();
}
(document.getElementById('l-up') as HTMLButtonElement).addEventListener('click', () => move(1));
(document.getElementById('l-down') as HTMLButtonElement).addEventListener('click', () => move(-1));
(document.getElementById('l-dup') as HTMLButtonElement).addEventListener('click', () => {
  const l = current();
  if (!l) return;
  const copy = { ...l, id: layerId(), turn: wrapDeg(l.turn + 8) };
  layers.splice(layers.indexOf(l) + 1, 0, copy);
  commit(); selectLayer(copy.id);
});
(document.getElementById('l-del') as HTMLButtonElement).addEventListener('click', () => {
  const l = current();
  if (!l) return;
  layers = layers.filter((x) => x !== l);
  if (l.kind === 'image' && !layers.some((x) => x.image === l.image)) { storeSet(IMAGE_KEY + l.image, null); LL.forgetImage(l.image); }
  commit(); selectLayer(null);
});

/** Point de la surface du verre sous un point de l'écran (u, v), ou null. Avec objectif : pixel non distordu. */
function surfaceAt(clientX: number, clientY: number): { u: number; v: number } | null {
  const r = renderer.domElement.getBoundingClientRect();
  const x = (clientX - r.left) / r.width, y = (clientY - r.top) / r.height;
  const ndc = bs.image.currentFlags?.lens ? LENS.imageToNdc(x, y) : new Vector2(2 * x - 1, 1 - 2 * y);
  camera.updateMatrixWorld();
  ray.setFromCamera(ndc, camera);
  const hit = ray.intersectObject(bs.glassMesh, false)[0];
  return hit?.uv ? { u: hit.uv.x, v: hit.uv.y } : null;
}
/** Position d'un nouveau calque : le point du verre au centre de l'image, sinon la face de l'étiquette d'origine. */
function newPlace(): { turn: number; y: number } {
  const r = renderer.domElement.getBoundingClientRect();
  const p = surfaceAt(r.left + r.width / 2, r.top + r.height / 2);
  return p ? LL.surfaceOf(p.u, p.v) : { turn: 0, y: bs.bottle.labelBottom + 0.075 };
}
function addLayer(l: Layer): void { layers.push(l); commit(); selectLayer(l.id); }
(document.getElementById('l-add-text') as HTMLButtonElement).addEventListener('click', () => addLayer(newLayer('text', { ...newPlace(), font: 'montserrat', text: 'Texte' })));
(document.getElementById('l-add-rule') as HTMLButtonElement).addEventListener('click', () => addLayer(newLayer('rule', newPlace())));
(document.getElementById('l-add-barcode') as HTMLButtonElement).addEventListener('click', () => addLayer(newLayer('barcode', newPlace())));

// Images : réduites à 2048 px au plus (WebP, transparence gardée), gardées dans ce navigateur.
function loadImage(src: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.src = src;
  return img.decode().then(() => img);
}
async function shrinkImage(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    const k = Math.min(1, 2048 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * k));
    c.height = Math.max(1, Math.round(img.naturalHeight * k));
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/webp', 0.92);
  } finally { URL.revokeObjectURL(url); }
}
/** Installe une image déjà décodée sous `id` (mémoire et sauvegarde) ; faux si elle est trop lourde pour être gardée. */
function setImage(id: string, src: string, img: HTMLImageElement): boolean {
  LL.forgetImage(id);
  LL.images.set(id, img);
  return storeSet(IMAGE_KEY + id, src);
}
async function putImage(id: string, src: string): Promise<boolean> {
  // Décodée avant de remplacer quoi que ce soit : une image illisible laisse l'ancienne en place.
  return setImage(id, src, await loadImage(src));
}
(document.getElementById('l-add-image') as HTMLInputElement).addEventListener('change', async (e) => {
  const input = e.target as HTMLInputElement, file = input.files?.[0];
  input.value = '';
  if (!file) return;
  try {
    const id = layerId();
    const kept = await putImage(id, await shrinkImage(file));
    statusEl.textContent = kept ? '' : `${file.name} : trop lourde pour être gardée au rechargement.`;
    addLayer(newLayer('image', { ...newPlace(), image: id, size: 0.08 }));
  } catch { statusEl.textContent = 'Image illisible : choisissez un PNG, un JPEG, un WebP ou un SVG.'; }
});

// Polices importées : ajoutées à document.fonts et gardées dans ce navigateur (base64).
const importedFonts = new Map<string, { label: string; family: string; data: string }>();
function toBase64(buf: ArrayBuffer): string {
  const b = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromBase64(b64: string): ArrayBuffer {
  const s = atob(b64), b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
  return b.buffer;
}
type LoadedFont = { id: string; label: string; family: string; data: string; face: FontFace };
/** Police décodée, pas encore installée (l'import vérifie tout avant d'installer). */
async function loadFont(label: string, data: string): Promise<LoadedFont> {
  const id = 'imp-' + label.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40);
  const family = `Etiquette ${id}`;
  const face = new FontFace(family, fromBase64(data));
  await face.load();
  return { id, label, family, data, face };
}
function installFont(f: LoadedFont): string {
  document.fonts.add(f.face);
  registerFont(f.id, f.label, f.family);
  importedFonts.set(f.id, { label: f.label, family: f.family, data: f.data });
  return f.id;
}
async function addFont(label: string, data: string): Promise<string> {
  return installFont(await loadFont(label, data));
}
(document.getElementById('l-font-file') as HTMLInputElement).addEventListener('change', async (e) => {
  const input = e.target as HTMLInputElement, file = input.files?.[0];
  input.value = '';
  if (!file) return;
  try {
    const data = toBase64(await file.arrayBuffer());
    const id = await addFont(file.name.replace(/\.[^.]+$/, ''), data);
    const kept = storeSet(FONT_KEY + id, JSON.stringify(importedFonts.get(id)));
    statusEl.textContent = kept ? '' : `${file.name} : trop lourde pour être gardée au rechargement.`;
    fillFonts();
    editLayer((l) => { if (l.kind === 'text') l.font = id; });
    syncEditor();
  } catch { statusEl.textContent = 'Police illisible : choisissez un fichier TTF, OTF, WOFF ou WOFF2.'; }
});

// Export et import : calques, images et polices importées dans un seul fichier JSON.
(document.getElementById('l-export') as HTMLButtonElement).addEventListener('click', () => {
  const images: Record<string, string> = {};
  for (const l of layers) if (l.kind === 'image') { const src = storeGet(IMAGE_KEY + l.image) ?? (LL.images.get(l.image) as HTMLImageElement | undefined)?.src; if (src) images[l.image] = src; }
  const fonts: Record<string, { label: string; data: string }> = {};
  for (const l of layers) { const f = importedFonts.get(l.font); if (f) fonts[l.font] = { label: f.label, data: f.data }; }
  const blob = new Blob([JSON.stringify({ format: 'studio-etiquette', version: 1, layers, images, fonts })], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'etiquette.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});
(document.getElementById('l-import') as HTMLInputElement).addEventListener('change', async (e) => {
  const input = e.target as HTMLInputElement, file = input.files?.[0];
  input.value = '';
  if (!file) return;
  // Deux temps : tout est lu et décodé (calques, polices, images) sans rien toucher, puis appliqué d'un bloc. Un fichier
  // refusé laisse calques, images, polices et sauvegarde tels quels. Une étiquette vide (zéro calque) est valide.
  let next: Layer[], fonts: [string, LoadedFont][], images: [string, string, HTMLImageElement][];
  try {
    const o = JSON.parse(await file.text()) as { format?: unknown; version?: unknown; layers?: unknown; images?: Record<string, unknown>; fonts?: Record<string, { label: string; data: string }> };
    if (!o || typeof o !== 'object' || !Array.isArray(o.layers)) throw new Error('pas de calques');
    if ((o.format !== undefined && o.format !== 'studio-etiquette') || (o.version !== undefined && o.version !== 1)) throw new Error('format');
    next = o.layers.map(sanitizeLayer).filter((l): l is Layer => l !== null);
    if (next.length !== o.layers.length) throw new Error('calque invalide');
    fonts = [];
    for (const [id, f] of Object.entries(o.fonts ?? {})) fonts.push([id, await loadFont(f.label, f.data)]);
    images = [];
    // Images non intégrées (adresse d'une image fournie par la page) : ignorées, comme à l'export.
    for (const [id, src] of Object.entries(o.images ?? {})) if (typeof src === 'string' && src.startsWith('data:image/')) images.push([id, src, await loadImage(src)]);
  } catch {
    statusEl.textContent = 'Fichier d’étiquette illisible (JSON exporté par cette page attendu).';
    return;
  }
  // Images des calques remplacés que la nouvelle étiquette n'utilise plus : effacées d'abord (place libérée pour les
  // nouvelles), comme à la suppression d'un calque.
  const kept = new Set(next.flatMap((l) => (l.kind === 'image' ? [l.image] : [])));
  for (const l of layers) if (l.kind === 'image' && !kept.has(l.image)) { storeSet(IMAGE_KEY + l.image, null); LL.forgetImage(l.image); }
  const fontIds = new Map<string, string>(), lost: string[] = [];
  for (const [id, f] of fonts) {
    const got = installFont(f);
    if (!storeSet(FONT_KEY + got, JSON.stringify(importedFonts.get(got)))) lost.push(f.label);
    fontIds.set(id, got);
  }
  for (const [id, src, img] of images) if (!setImage(id, src, img)) lost.push(id);
  for (const l of next) l.font = fontIds.get(l.font) ?? l.font;
  layers = next;
  fillFonts(); commit(); selectLayer(null);
  statusEl.textContent = `${file.name} : ${next.length ? `${next.length} calques` : 'étiquette vide'}.`
    + (lost.length ? ` Trop lourd pour être gardé au rechargement : ${lost.join(', ')}.` : '');
});
(document.getElementById('l-reset') as HTMLButtonElement).addEventListener('click', () => {
  for (const l of layers) if (l.kind === 'image') { storeSet(IMAGE_KEY + l.image, null); LL.forgetImage(l.image); }
  layers = bs.classicLayers();
  commit(); selectLayer(null);
  statusEl.textContent = '';
});

// Glisser un calque sur le verre ; molette avec Maj (taille) ou Alt (angle). Écouteurs en capture : ils passent avant
// l'orbite et la mise au point au clic, et les arrêtent quand ils prennent le geste.
let drag: { id: string; turn0: number; y0: number; s0: { turn: number; y: number } } | null = null;
const canvasEl = renderer.domElement;
if (object?.cake) {
  const cake = object.cake;
  const scattering = document.querySelector<HTMLInputElement>('#cake-scattering')!;
  document.getElementById('cake-controls')!.hidden = false;
  if (cake.softFlan) document.getElementById('cake-gesture')!.textContent = 'Appuie ou fais glisser le flan pour le déformer.';
  scattering.addEventListener('change', () => {
    cake.setScattering(scattering.checked);
    bs.scheduler.invalidate();
    renderSleep.wake();
  });
  const cakeRay = new Raycaster();
  const gripPlane = new Plane(), gripStart = new Vector3(), gripPoint = new Vector3();
  let pointer: number | null = null;
  let orbitEnabled = false;
  function castCake(e: PointerEvent) {
    const rect = canvasEl.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width, y = (e.clientY - rect.top) / rect.height;
    camera.updateMatrixWorld();
    cakeRay.setFromCamera(bs.image.currentFlags?.lens ? LENS.imageToNdc(x, y) : new Vector2(2 * x - 1, 1 - 2 * y), camera);
  }
  canvasEl.addEventListener('pointerdown', e => {
    if (e.button !== 0 || !e.isPrimary || pt.active || exrBusy || S.free || S.camera || !bs.root.visible) return;
    cake.body.updateWorldMatrix(true, false);
    castCake(e);
    const hit = cakeRay.intersectObject(cake.body, false)[0];
    if (!hit) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    cake.tap(cakeRay.ray.direction.clone().transformDirection(cake.group.matrixWorld.clone().invert()));
    if (cake.softFlan) {
      gripPlane.setFromNormalAndCoplanarPoint(camera.getWorldDirection(gripPoint), hit.point);
      gripStart.copy(hit.point);
      cake.press(gripPoint.set(0, 0, 0));
      pointer = e.pointerId;
      orbitEnabled = controls.enabled;
      controls.enabled = false;
      canvasEl.setPointerCapture(pointer);
    }
    suspend();
    renderSleep.wake();
  }, { capture: true });
  canvasEl.addEventListener('pointermove', e => {
    if (e.pointerId !== pointer) return;
    castCake(e);
    if (!cakeRay.ray.intersectPlane(gripPlane, gripPoint)) return;
    const start = cake.group.worldToLocal(gripStart.clone());
    cake.press(cake.group.worldToLocal(gripPoint).sub(start));
    suspend();
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    canvasEl.addEventListener(type, e => {
      if (e.pointerId !== pointer) return;
      pointer = null;
      cake.release();
      controls.enabled = orbitEnabled;
    });
  }
}
const clothDrag = bs.clothCorners && bindClothDrag(bs.clothCorners, canvasEl, camera, controls,
  (x, y) => bs.image.currentFlags?.lens ? LENS.imageToNdc(x, y) : new Vector2(2 * x - 1, 1 - 2 * y),
  () => !pt.active && !exrBusy && !S.free && !S.camera && labelOpts.hidden && !manipulation.held && !manipulation.inHand,
  suspend);
canvasEl.addEventListener('pointerdown', (e) => {
  if (manipulation.enabled || labelOpts.hidden || e.button !== 0) return;
  const p = surfaceAt(e.clientX, e.clientY);
  const id = p ? LL.hit(layers, p.u, p.v) : null;
  const l = layers.find((x) => x.id === id);
  if (!p || !l) return;
  e.stopImmediatePropagation();
  e.preventDefault();
  if (selected !== l.id) selectLayer(l.id);
  drag = { id: l.id, turn0: l.turn, y0: l.y, s0: LL.surfaceOf(p.u, p.v) };
  canvasEl.setPointerCapture(e.pointerId);
  canvasEl.style.cursor = 'grabbing';
}, { capture: true });
canvasEl.addEventListener('pointermove', (e) => {
  if (manipulation.enabled || labelOpts.hidden) return;
  const p = surfaceAt(e.clientX, e.clientY);
  if (!drag) { canvasEl.style.cursor = p && LL.hit(layers, p.u, p.v) ? 'grab' : ''; return; }
  e.stopImmediatePropagation();
  const l = layers.find((x) => x.id === drag!.id);
  if (!p || !l) return;
  const s = LL.surfaceOf(p.u, p.v);
  l.turn = wrapDeg(drag.turn0 + wrapDeg(s.turn - drag.s0.turn));
  l.y = Math.min(LL.top, Math.max(0, drag.y0 + s.y - drag.s0.y));
  commit();
  for (const sl of LAYER_SLIDERS) if (sl.host === 'l-place') paintLayerSlider(sl, l);
}, { capture: true });
const endDrag = (e: PointerEvent): void => {
  if (!drag) return;
  e.stopImmediatePropagation();
  drag = null;
  canvasEl.releasePointerCapture(e.pointerId);
  canvasEl.style.cursor = '';
};
canvasEl.addEventListener('pointerup', endDrag, { capture: true });
canvasEl.addEventListener('pointercancel', endDrag, { capture: true });
canvasEl.addEventListener('wheel', (e) => {
  if (manipulation.enabled) return;
  const l = current();
  if (labelOpts.hidden || !l || !(e.shiftKey || e.altKey)) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  const d = e.deltaY || e.deltaX;   // Maj + molette : certains navigateurs passent le défilement en horizontal
  if (e.shiftKey) {
    const k = Math.exp(-Math.sign(d) * 0.06);
    l.size = Math.min(0.6, Math.max(0.002, l.size * k));
    if (l.kind === 'rule' || l.kind === 'barcode') l.width = Math.min(1.5, Math.max(0.005, l.width * k));
  } else l.rot = wrapDeg(l.rot - Math.sign(d) * 3);
  commit();
  syncEditor();
}, { capture: true, passive: false });

/** Contour du calque choisi, projeté à l'écran (tiroir ouvert) : appelé après chaque rendu. */
function drawOutline(): void {
  const l = labelOpts.hidden ? null : current();
  const pts = l && !l.hidden ? LL.outline(l) : [];
  overlayEl.style.display = pts.length ? '' : 'none';
  if (!pts.length) return;
  const r = host.getBoundingClientRect();
  overlayEl.setAttribute('viewBox', `0 0 ${r.width} ${r.height}`);
  outlineEl.setAttribute('points', pts.map((p) => {
    const q = bs.glassMesh.localToWorld(p).project(camera);
    return `${(((q.x + 1) / 2) * r.width).toFixed(1)},${(((1 - q.y) / 2) * r.height).toFixed(1)}`;
  }).join(' '));
}

// Démarrage : polices importées et images gardées dans ce navigateur, puis redessin.
fillFonts();
renderList();
syncEditor();
void (async () => {
  let keys: string[] = [];
  try { keys = Object.keys(localStorage); } catch { /* stockage indisponible */ }
  for (const k of keys.filter((x) => x.startsWith(FONT_KEY))) {
    try { const f = JSON.parse(storeGet(k)!) as { label: string; data: string }; await addFont(f.label, f.data); } catch { storeSet(k, null); }
  }
  for (const id of new Set(layers.filter((l) => l.kind === 'image').map((l) => l.image))) {
    const src = storeGet(IMAGE_KEY + id);
    if (src) { try { LL.images.set(id, await loadImage(src)); } catch { storeSet(IMAGE_KEY + id, null); } }
  }
  fillFonts();
  bs.setLabelLayers(layers);
  syncEditor();
})();

// ---------------------------------------------------------------- panneau Moteur (tous les réglages du rendu)
const engineBtn = document.getElementById('engine-btn') as HTMLButtonElement;
const engineEl = document.getElementById('engine') as HTMLElement;
/** Réflexions d'écran possibles : pas sous ?nossr, ni après un refus du compilateur de shaders (repli plus bas). */
const ssrState = { ok: !qs.has('nossr') };
const engine = mountEnginePanel(document.getElementById('engine-body') as HTMLElement, {
  bs, renderer, get ssr() { return ssrState.ok; }, setFill: (h) => manipulation.setFill(h), onChange: () => {
    suspend(); quick.refreshAll();
    // Taille des gouttes réglée dans le panneau : la bande et l'adresse la suivent.
    if (bs.wet.params.scale !== S.dropScale) { setSlider('drops', bs.wet.params.scale); saveState(); }
  },
});
function showEngine(open: boolean): void {
  if (open) showLight(false);
  engineEl.hidden = !open;
  engineBtn.setAttribute('aria-expanded', String(open));
  document.body.classList.toggle('engine-open', open);
  if (open) { engine.refresh(); quick.refreshAll(); }
}
engineBtn.addEventListener('click', () => showEngine(!!engineEl.hidden));
(document.getElementById('engine-close') as HTMLButtonElement).addEventListener('click', () => { showEngine(false); engineBtn.focus(); });
// Valeurs d'origine : la page rechargée reprend les réglages de assemble.ts (ceux du tiroir restent dans l'adresse).
(document.getElementById('engine-reset') as HTMLButtonElement).addEventListener('click', () => location.reload());
// Échap ferme le volet ou le tiroir ouvert (volets de droite d'abord).
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || (e.target as HTMLElement).closest?.('input[type="text"], textarea')) return;
  if (!fpsMenu.hidden) { showFpsMenu(false); fpsEl.focus(); } else if (!engineEl.hidden) { showEngine(false); engineBtn.focus(); } else if (!lightOpts.hidden) { showLight(false); lightBtn.focus(); }
  else { const open = DRAWERS.find(([, d]) => !d.hidden); if (open) { openDrawer(null); open[0].focus(); } else return; }
  e.preventDefault();   // touche consommée : la manipulation (plus bas) ne s'arrête pas sur le même Échap
});

// Qualité en tête du volet Graphismes : préréglages des étages d'image et résolution de rendu. Le détail suit (panneau Moteur).
const IMG = bs.image;
const ORIGIN_FLAGS = { ...IMG.currentFlags! };
type Quality = 'rapide' | 'equilibre' | 'eleve' | 'cinema';
const QUALITIES: readonly Quality[] = ['rapide', 'equilibre', 'eleve', 'cinema'];
/**
 * Étages de chaque préréglage. L'objectif, les rayons de lumière et la peinture se règlent indépendamment de la qualité.
 * « Élevé » : les réglages d'origine de la page.
 * Sans réflexions d'écran possibles, les préréglages s'en passent.
 */
/** L'utilisateur a choisi un préréglage : la page ne l'abaisse plus d'elle-même. */
let qualityTouched = false;
/** Coûts fixes sauvegardés avant passage en Rapide, rétablis en quittant ce préréglage. */
let fastOverrides: { samples: GlassSamples; backsideScale: number; caustics: boolean } | null = null;
function applyQualityExtras(q: Quality): void {
  if (q === 'rapide') {
    fastOverrides ??= {
      samples: bs.glass.samples,
      backsideScale: bs.group.options.backsideResolutionScale,
      caustics: bs.caustics.enabled,
    };
    bs.glass.samples = 1;
    bs.manager.setGroupOptions(bs.group, { backsideResolutionScale: 0.5 });
    if (bs.causticsMaps) bs.caustics.enabled = false;
  } else if (fastOverrides) {
    bs.glass.samples = fastOverrides.samples;
    bs.manager.setGroupOptions(bs.group, { backsideResolutionScale: fastOverrides.backsideScale });
    if (bs.causticsMaps && !bs.importedRoot.children.length) {
      bs.caustics.enabled = fastOverrides.caustics;
      if (fastOverrides.caustics) bs.scheduler.invalidate('caustiques');
    }
    fastOverrides = null;
  }
}
function qualityFlags(q: Quality): Omit<Required<typeof ORIGIN_FLAGS>, 'lens' | 'lensDirt' | 'godrays' | 'gi' | 'contactShadows' | 'painterly'> {
  const ssr = ssrState.ok;
  switch (q) {
    case 'rapide': return { traa: true, ssr: false, coatSSR: false, dof: false, bloom: false, motionBlur: false, chroma: false, ao: false };
    case 'equilibre': return { traa: true, ssr, coatSSR: false, dof: false, bloom: true, motionBlur: false, chroma: false, ao: true };
    case 'eleve': return { traa: ORIGIN_FLAGS.traa, ssr: ORIGIN_FLAGS.ssr && ssr, coatSSR: ORIGIN_FLAGS.coatSSR && ssr, dof: ORIGIN_FLAGS.dof,
      bloom: ORIGIN_FLAGS.bloom, motionBlur: ORIGIN_FLAGS.motionBlur, chroma: ORIGIN_FLAGS.chroma, ao: ORIGIN_FLAGS.ao };
    case 'cinema': return { traa: true, ssr, coatSSR: ssr, dof: true, bloom: true, motionBlur: true, chroma: true, ao: true };
  }
}
function quality(): Quality | '' {
  const f = IMG.currentFlags;
  if (!f) return '';
  return QUALITIES.find((q) => Object.entries(qualityFlags(q)).every(([k, v]) => f[k as keyof typeof f] === v)) ?? '';
}
const quick = new Panel(document.getElementById('gfx-quick') as HTMLElement);
let exrBusy = false;
let exrCompression: EXRCompression = 'piz';
let exrStatus = 'HDR linéaire · demi-précision (16 bits flottants)';
const exrSec = quick.section('Export HDR', 'passe couleur de la scène, avant les reflets d’écran et les effets photo ; sans tone mapping');
quick.segmented(exrSec, 'Compression sans perte', [{ value: 'piz', label: 'PIZ' }, { value: 'rle', label: 'RLE' }] as const,
  () => exrCompression, v => { exrCompression = v; });
async function captureEXR(compression: EXRCompression = exrCompression): Promise<Uint8Array> {
  if (exrBusy || pt.active) throw new Error('Revenir au temps réel et attendre la fin de l’export en cours.');
  exrBusy = true;
  exrStatus = 'Export en cours…'; quick.refreshAll();
  try {
    await IMG.prepare();
    // Comme au démarrage du Studio : couvrir les premières frames d'un graphe tout juste reconfiguré.
    for (let i = 0; i < 3; i++) {
      draw();
      await (renderer.backend as unknown as { device: { queue: { onSubmittedWorkDone(): Promise<void> } } }).device.queue.onSubmittedWorkDone();
    }
    const bytes = await exportSceneEXR(renderer, IMG.scenePass.renderTarget, compression);
    exrStatus = `EXR ${compression.toUpperCase()} prêt · ${(bytes.byteLength / 1024 / 1024).toFixed(1)} Mo`;
    return bytes;
  } catch (e) {
    exrStatus = `Échec : ${e instanceof Error ? e.message : String(e)}`;
    throw e;
  } finally { exrBusy = false; quick.refreshAll(); }
}
quick.button(exrSec, 'Exporter la scène (EXR)', () => {
  const compression = exrCompression;
  void captureEXR(compression).then(bytes => downloadEXR(bytes, `studio-lineaire-${compression}.exr`)).catch(console.error);
}, () => exrBusy || pt.active);
quick.readout(exrSec, 'Export', () => exrStatus);
// Moteur de rendu : temps réel (WebGPU), ou lancer de rayons mutracer (src/studio/pathtracer.ts), chargé au premier choix.
// Pendant le calcul, la boucle temps réel ne simule ni ne dessine : la scène est figée, l'orbite reste possible.
/** Commandes vues par le lancer de rayons : l'orbite, ou la caméra libre (pas au clavier, visée sur la cible). */
const ptControls = {
  get target() { return controls.target; },
  get enableDamping() { return controls.enableDamping && !S.free; },
  set enableDamping(v: boolean) { controls.enableDamping = v; },
  get dampingFactor() { return controls.dampingFactor; },
  set dampingFactor(v: number) { controls.dampingFactor = v; },
  update(dt?: number): boolean {
    if (!S.free) return controls.update(dt);
    free.step(dt ?? 0);
    camera.lookAt(controls.target);
    return false;
  },
  addEventListener: (type: 'start' | 'end', l: () => void): void => { controls.addEventListener(type, l); },
  removeEventListener: (type: 'start' | 'end', l: () => void): void => { controls.removeEventListener(type, l); },
};
/** Studio « prismes » d'un objet importé : ses boîtes remplacent celles du verre dans les lanceurs de rayons. */
let prismsOn = false;
const ptContext = {
  bs, renderer, scene, camera, controls: ptControls, host,
  get envBoxes() { return prismsOn ? PRISM_BOXES : settings.envBoxes; },
  fog: () => (S.fog && !(ROOM_TEMP && S.frost <= 0) ? Math.max(settings.fog, S.frost) * rampK() : 0),
  plate: () => S.plate,
  focusDistance: () => {
    const depth = focusPoint ? focusPoint.clone().sub(camera.position).dot(camera.getWorldDirection(new Vector3())) : 0;
    return depth > camera.near ? depth : camera.position.distanceTo(controls.target);
  },
  onUpdate: paintPathTracer,
};
const mutracer = createPathTracer(ptContext);
const threeGpu = createThreeGpuTracer(ptContext, mutracer.convertScene);
/** Lancer de rayons choisi : le panneau, le badge et l'écran de chargement suivent ce moteur. */
let pt: PathTracer = mutracer;
const renderSleep = new RenderSleep(qs.get('veille') !== '0');
const painter = mountLightPainter({
  viewport: host, root: bs.root, stage: bs.stage, camera,
  ndc: (x, y) => bs.image.currentFlags?.lens ? LENS.imageToNdc(x, y) : new Vector2(2*x-1, 1-2*y),
  panel: showLight, notice: toast,
  available: () => !pt.active && !exrBusy && !S.free && !S.camera && bs.root.visible,
  changed() {
    const pos = bs.stage.rectLights[0]!.position;
    bs.bubbles.setLightDirection({ x: pos.x, y: pos.y - bs.stage.socleTop, z: pos.z });
    bs.scheduler.invalidate(); bs.image.reflections?.invalidate(); renderSleep.wake(); suspend();
  },
});
const sceneTools = mountSceneTools({
  prism: bs.object?.prism, objectRoot: bs.root,
  scene, camera, viewport: host, floor: bs.stage.socleTop,
  ndc: (x, y) => bs.image.currentFlags?.lens ? LENS.imageToNdc(x, y) : new Vector2(2*x-1, 1-2*y),
  panel: open => openDrawer(open ? sceneOpts : null),
  changed() { bs.scheduler.invalidate(); bs.image.reflections?.invalidate(); renderSleep.wake(); suspend(); },
  notice: (text) => toast(text),
});
document.getElementById('placed-shortcut')!.addEventListener('click', () => {
  showLight(false); openDrawer(sceneOpts); document.getElementById('placed-add')!.focus();
});

if (hasCedeaSoftbox) {
  mountCedeaSoftbox(document.getElementById('cedea-softbox')!, (x, z, w, h, yaw) => {
    bs.stage.setLeftSoftbox(x, z, w, h, yaw);
    bs.bubbles.setLightDirection({ x, y: bs.stage.rectLights[0]!.position.y - bs.stage.socleTop, z });
    bs.image.reflections?.invalidate();
    bs.scheduler.invalidate();
    if (editingSoftbox()) suspend();
  });
}
if (object?.lettering) {
  const lettering = object.lettering;
  let pointer: number | null = null;
  const aimRay = (e: PointerEvent) => {
    const r = canvasEl.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
    camera.updateMatrixWorld();
    ray.setFromCamera(bs.image.currentFlags?.lens ? LENS.imageToNdc(x, y) : new Vector2(2*x - 1, 1 - 2*y), camera);
  };
  const finish = () => {
    if (pointer === null) return;
    const id = pointer;
    pointer = null; lettering.stopPour(); suspend();
    if (canvasEl.hasPointerCapture(id)) canvasEl.releasePointerCapture(id);
  };
  canvasEl.addEventListener('pointerdown', e => {
    if (pointer !== null || e.button !== 0 || !e.isPrimary || pt.active || S.free || S.camera || !bs.root.visible) return;
    aimRay(e);
    const hit = ray.intersectObject(lettering.letters, false)[0];
    if (!hit) return;
    e.preventDefault(); e.stopImmediatePropagation();
    pointer = e.pointerId; canvasEl.setPointerCapture(pointer); suspend();
    lettering.pour(); lettering.aim(lettering.letters.worldToLocal(hit.point).x);
  }, { capture: true });
  canvasEl.addEventListener('pointermove', e => {
    if (pointer !== e.pointerId) return;
    e.preventDefault(); e.stopImmediatePropagation();
    aimRay(e);
    const local = ray.ray.clone().applyMatrix4(lettering.group.matrixWorld.clone().invert());
    if (Math.abs(local.direction.z) > 1e-4) {
      const t = (0.045 - local.origin.z) / local.direction.z;
      if (t >= 0) lettering.aim(local.origin.x + t * local.direction.x);
    }
    suspend();
  }, { capture: true });
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    canvasEl.addEventListener(event, e => {
      if (e.pointerId === pointer) { e.stopImmediatePropagation(); finish(); }
    }, { capture: true });
  }
  window.addEventListener('blur', finish);
  document.addEventListener('visibilitychange', () => { if (document.hidden) finish(); });
}
if (bs.glassInterior) {
  const interior = bs.glassInterior, mesh = bs.glassMesh;
  const mode = document.querySelector<HTMLSelectElement>('#interior-mode')!;
  const pressure = document.querySelector<HTMLInputElement>('#interior-pressure')!;
  const color = document.querySelector<HTMLInputElement>('#interior-color')!;
  const spill = document.querySelector<HTMLInputElement>('#interior-spill')!;
  const density = document.querySelector<HTMLInputElement>('#interior-density')!;
  const pause = document.querySelector<HTMLInputElement>('#interior-pause')!;
  document.getElementById('glass-interior')!.hidden = false;
  const initial = qs.get('interieur');
  const toMode = (s: string | null): InteriorMode => s === 'neon' || s === 'brume' || s === 'aurore' ? s : 'clair';
  mode.value = toMode(initial);
  const colors = { ...interiorColors } as Record<keyof typeof interiorColors, string>;
  for (const key of Object.keys(colors) as (keyof typeof colors)[]) {
    const saved = qs.get('couleur-' + key);
    if (saved && /^[0-9a-f]{6}$/i.test(saved)) colors[key] = '#' + saved;
  }
  spill.valueAsNumber = num('lumiere-orbe', 100, 0, 200);
  density.valueAsNumber = num('densite-orbe', 100, 20, 200);
  pressure.valueAsNumber = num('pression-neon', 35, 0, 100);
  pause.checked = qs.get('interieur-fige') === '1';
  function apply(save: boolean): void {
    const choice = toMode(mode.value);
    if (choice !== 'clair') color.value = colors[choice];
    interior.configure(choice, color.value, spill.valueAsNumber / 100, density.valueAsNumber / 100);
    document.getElementById('interior-settings')!.hidden = choice === 'clair';
    for (const ctl of [spill, density]) {
      document.getElementById(ctl.id + '-value')!.textContent = ctl.value + ' %';
      ctl.style.setProperty('--t', String((ctl.valueAsNumber - Number(ctl.min)) / (Number(ctl.max) - Number(ctl.min))));
    }
    interior.pressure.value = pressure.valueAsNumber / 100;
    interior.paused = pause.checked;
    document.getElementById('interior-pressure-row')!.hidden = choice !== 'neon';
    document.getElementById('interior-pause-row')!.hidden = choice === 'clair';
    document.getElementById('interior-gesture')!.hidden = choice !== 'brume' || pause.checked;
    document.getElementById('interior-pressure-value')!.textContent = pressure.value + ' %';
    pressure.style.setProperty('--t', String(interior.pressure.value));
    if (save) {
      const url = new URL(location.href);
      if (choice !== 'clair') {
        if (color.value === interiorColors[choice]) url.searchParams.delete('couleur-' + choice);
        else url.searchParams.set('couleur-' + choice, color.value.slice(1));
      }
      for (const [key, ctl] of [['lumiere-orbe', spill], ['densite-orbe', density]] as const) {
        if (ctl.value === '100') url.searchParams.delete(key); else url.searchParams.set(key, ctl.value);
      }
      if (choice === 'clair') url.searchParams.delete('interieur'); else url.searchParams.set('interieur', choice);
      if (pressure.value === '35') url.searchParams.delete('pression-neon'); else url.searchParams.set('pression-neon', pressure.value);
      if (pause.checked) url.searchParams.set('interieur-fige', '1'); else url.searchParams.delete('interieur-fige');
      history.replaceState(null, '', url); bs.scheduler.invalidate(); suspend(); renderSleep.wake();
    }
  }
  apply(false);
  color.addEventListener('input', () => {
    const choice = toMode(mode.value);
    if (choice !== 'clair') colors[choice] = color.value;
    apply(true);
  });
  for (const control of [mode, pressure, pause, spill, density]) control.addEventListener('input', () => apply(true));

  const hitPoint = new Vector3(), lastPoint = new Vector3(), travel = new Vector3();
  let lastPointer = -1, touch = -1;
  const canStir = () => interior.mode.value === 2 && !interior.paused && !pt.active && !S.free && !S.camera && bs.root.visible;
  function pick(e: PointerEvent): boolean {
    const r = canvasEl.getBoundingClientRect();
    const x = (e.clientX-r.left)/r.width, y = (e.clientY-r.top)/r.height;
    ray.setFromCamera(bs.image.currentFlags?.lens ? LENS.imageToNdc(x, y) : new Vector2(2*x-1, 1-2*y), camera);
    mesh.updateWorldMatrix(true, false);
    const hit = ray.intersectObject(mesh, false)[0];
    if (hit) mesh.worldToLocal(hitPoint.copy(hit.point));
    return !!hit;
  }
  // Capture sur le parent avant les gestes de prise et d’orbite du canevas.
  host.addEventListener('pointerdown', e => {
    if (e.target !== canvasEl || e.pointerType === 'mouse' || !e.isPrimary || !canStir() || !pick(e)) return;
    e.preventDefault(); e.stopPropagation();
    touch = lastPointer = e.pointerId; lastPoint.copy(hitPoint);
    canvasEl.setPointerCapture(touch); suspend();
  }, true);
  host.addEventListener('pointermove', e => {
    if (touch === e.pointerId) e.stopPropagation();
    if (e.target !== canvasEl || !e.isPrimary || !canStir() || (e.buttons && touch !== e.pointerId) || !pick(e)) {
      lastPointer = -1; return;
    }
    if (lastPointer === e.pointerId) {
      travel.subVectors(hitPoint, lastPoint).clampLength(0, interior.halfSize * 0.4);
      interior.stir(hitPoint, travel); suspend();
    }
    lastPoint.copy(hitPoint); lastPointer = e.pointerId;
  }, true);
  for (const event of ['pointerup','pointercancel','lostpointercapture'] as const) {
    host.addEventListener(event, e => {
      if (e.pointerId !== touch) return;
      touch = lastPointer = -1; e.stopPropagation();
      if (canvasEl.hasPointerCapture(e.pointerId)) canvasEl.releasePointerCapture(e.pointerId);
    }, true);
  }
  canvasEl.addEventListener('pointerleave', () => { lastPointer = -1; });
}
if (object?.aim) {
  const lens = bs.glassMesh, frame = bs.root.getObjectByName('capot')!;
  const gesture = document.getElementById('loupe-gesture') as HTMLSelectElement;
  document.getElementById('loupe-controls')!.hidden = false;
  document.getElementById('loupe-reset')!.addEventListener('click', () => {
    if (pt.active || exrBusy) return;
    bs.setLoupePose(); suspend();
  });
  const right = new Vector3(), up = new Vector3(), towards = new Vector3();
  let drag: { id: number; x: number; y: number; mode: string; depth: number } | null = null;
  const available = () => !pt.active && !exrBusy && !S.free && !S.camera && bs.root.visible && labelOpts.hidden;
  canvasEl.addEventListener('pointerdown', e => {
    if (drag || !available() || !e.isPrimary || e.button !== 0) return;
    const rect = canvasEl.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width, y = (e.clientY - rect.top) / rect.height;
    camera.updateMatrixWorld(); bs.root.updateWorldMatrix(true, true);
    ray.setFromCamera(bs.image.currentFlags?.lens ? LENS.imageToNdc(x, y) : new Vector2(2*x-1, 1-2*y), camera);
    const hit = ray.intersectObjects([lens, frame], false)[0];
    if (!hit) return;
    e.preventDefault(); e.stopImmediatePropagation();
    const basis = bs.root.getWorldQuaternion(new Quaternion()).invert().multiply(camera.getWorldQuaternion(new Quaternion()));
    right.set(1, 0, 0).applyQuaternion(basis); up.set(0, 1, 0).applyQuaternion(basis); towards.set(0, 0, 1).applyQuaternion(basis);
    const depth = -camera.worldToLocal(hit.point.clone()).z;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, mode: e.shiftKey ? 'rotate' : e.altKey ? 'depth' : gesture.value, depth };
    loupeHeld = true; canvasEl.setPointerCapture(e.pointerId); suspend();
  }, { capture: true });
  canvasEl.addEventListener('pointermove', e => {
    if (drag?.id !== e.pointerId) return;
    e.stopImmediatePropagation();
    if (!available()) { canvasEl.releasePointerCapture(e.pointerId); return; }
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    drag.x = e.clientX; drag.y = e.clientY;
    const position = lens.position.clone(), quaternion = lens.quaternion.clone();
    const scale = 2 * drag.depth * Math.tan(camera.getEffectiveFOV() * Math.PI / 360) / canvasEl.clientHeight;
    if (drag.mode === 'rotate' || drag.mode === 'roll') {
      const axis = drag.mode === 'roll' ? towards.clone().multiplyScalar(-dx) : right.clone().multiplyScalar(dy).addScaledVector(up, dx);
      const angle = axis.length() * Math.PI / 240;
      if (angle > 0) quaternion.premultiply(new Quaternion().setFromAxisAngle(axis.normalize(), angle));
    } else if (drag.mode === 'depth') {
      const offset = Math.min(drag.depth - camera.near * 3, dy * scale);
      position.addScaledVector(towards, offset); drag.depth -= offset;
    } else position.addScaledVector(right, dx * scale).addScaledVector(up, -dy * scale);
    bs.setLoupePose({ position, quaternion }); suspend();
  }, { capture: true });
  for (const event of ['pointercancel', 'pointerup', 'lostpointercapture'] as const) {
    canvasEl.addEventListener(event, e => {
      if (drag?.id !== e.pointerId) return;
      e.stopImmediatePropagation(); drag = null; loupeHeld = false;
      if (canvasEl.hasPointerCapture(e.pointerId)) canvasEl.releasePointerCapture(e.pointerId);
    }, { capture: true });
  }
}
// Prisme (prismBeam.ts) : verre, inclinaison de la lampe, orientation (curseur, ou glisser le prisme sur sa table), brume.
// Le verre choisi devient celui de la scène (indice et dispersion) : réfraction, caustiques, lanceurs de rayons et faisceau
// le partagent. Réglages gardés dans l'adresse.
if (object?.prism) {
  const beam = object.prism, prism = bs.glassMesh;
  const chips = document.getElementById('prism-glass')!;
  const tilt = document.getElementById('prism-tilt') as HTMLInputElement;
  const turn = document.getElementById('prism-turn') as HTMLInputElement;
  const haze = document.getElementById('prism-haze') as HTMLInputElement;
  const source = document.getElementById('prism-source') as HTMLSelectElement;
  const laserControls = document.getElementById('prism-laser-controls')!;
  const optics = [
    { id: 'wavelength', param: 'onde', initial: 532, unit: 'nm' },
    { id: 'width', param: 'largeur-faisceau', initial: 100, unit: '%' },
    { id: 'power', param: 'puissance-prisme', initial: 100, unit: '%' },
    { id: 'spot', param: 'projection', initial: 100, unit: '%' },
  ].map(spec => ({ ...spec, input: document.getElementById(`prism-${spec.id}`) as HTMLInputElement }));
  const [wave, width, power, spot] = optics.map(control => control.input) as [HTMLInputElement, HTMLInputElement, HTMLInputElement, HTMLInputElement];
  const readout = document.getElementById('prism-readout')!;
  document.getElementById('prism-controls')!.hidden = false;
  const glassOf = (id: string | null) => PRISM_GLASSES.find((g) => g.id === id) ?? PRISM_GLASSES.find((g) => g.id === PRISM_DEFAULT_GLASS)!;
  let glassId: string = glassOf(qs.get('verre-prisme')).id;
  const numberParam = (name: string, input: HTMLInputElement, fallback: number) => {
    const v = Number(qs.get(name));
    input.valueAsNumber = qs.has(name) && Number.isFinite(v) ? Math.min(Number(input.max), Math.max(Number(input.min), v)) : fallback;
  };
  const savedSource = qs.get('source-prisme');
  source.value = savedSource === 'raies' || savedSource === 'laser' ? savedSource : 'blanc';
  for (const control of optics) numberParam(control.param, control.input, control.initial);
  numberParam('inclinaison', tilt, Number((minimumDeviationTilt(glassOf(glassId).nd) * 180 / Math.PI).toFixed(1)));
  numberParam('orientation', turn, 0);
  numberParam('brume', haze, PRISM_HAZE * 100);
  tilt.min = String(TILT_RANGE[0]); tilt.max = String(TILT_RANGE[1]);
  const buttons = PRISM_GLASSES.map((g) => {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = g.label; b.title = g.detail; b.dataset.value = g.id;
    b.addEventListener('click', () => { glassId = g.id; apply(); });
    chips.append(b);
    return b;
  });
  const fr = (v: number, digits: number) => v.toFixed(digits).replace('.', ',');
  const showTrace = (t: PrismTrace) => {
    readout.textContent = t.missed ? 'Le faisceau manque le prisme.'
      : [t.deviation === null ? null : `Déviation ${fr(t.deviation, 1)}° à ${beam.source === 'blanc' ? 588 : beam.source === 'laser' ? beam.wavelength : 532} nm`,
        t.spread === null ? null : `spectre ouvert sur ${fr(t.spread, 2)}° (${beam.source === 'raies' ? '450–638' : '400–700'} nm)`,
        t.totalReflection ? `réflexion totale de ${Math.round(t.totalReflection[0])} à ${Math.round(t.totalReflection[1])} nm` : null,
      ].filter(Boolean).join(' · ');
  };
  beam.onTrace = showTrace;
  showTrace(beam.trace);
  function paint(): void {
    for (const b of buttons) b.setAttribute('aria-pressed', String(b.dataset.value === glassId));
    for (const [input, text] of [...optics.map(({ input, unit }) => [input, `${input.value} ${unit}`] as const), [tilt, `${fr(tilt.valueAsNumber, 1)}°`], [turn, `${fr(turn.valueAsNumber, 1)}°`], [haze, `${haze.value} %`]] as const) {
      const fraction = (input.valueAsNumber - Number(input.min)) / (Number(input.max) - Number(input.min));
      input.style.setProperty('--t', String(fraction));
      document.getElementById(`${input.id}-value`)!.textContent = text;
      input.setAttribute('aria-valuetext', text);
    }
  }
  function apply(): void {
    const g = glassOf(glassId);
    bs.glass.setIOR(g.nd);
    bs.glass.glass.dispersion.value = 20 / g.abbe;
    beam.source = source.value === 'raies' || source.value === 'laser' ? source.value : 'blanc';
    laserControls.hidden = beam.source !== 'laser';
    beam.wavelength = wave.valueAsNumber;
    beam.waist.value = 0.01 * width.valueAsNumber / 100;
    beam.setPower(power.valueAsNumber / 100);
    beam.projection.value = spot.valueAsNumber / 100;
    beam.tilt = (tilt.valueAsNumber * Math.PI) / 180;
    prism.rotation.y = (turn.valueAsNumber * Math.PI) / 180;
    beam.haze.value = haze.valueAsNumber / 100;
    bs.key.shadow.needsUpdate = true;
    bs.scheduler.invalidate();
    paint();
    const url = new URL(location.href);
    if (source.value === 'blanc') url.searchParams.delete('source-prisme');
    else url.searchParams.set('source-prisme', source.value);
    for (const { input, param, initial } of optics) {
      if (input.valueAsNumber === initial) url.searchParams.delete(param);
      else url.searchParams.set(param, input.value);
    }
    url.searchParams.set('verre-prisme', glassId); url.searchParams.set('inclinaison', tilt.value);
    url.searchParams.set('orientation', turn.value); url.searchParams.set('brume', haze.value);
    history.replaceState(null, '', url);
  }
  source.addEventListener('change', () => { suspend(); apply(); });
  document.getElementById('prism-reset')!.addEventListener('click', () => {
    glassId = PRISM_DEFAULT_GLASS;
    source.value = 'blanc';
    for (const control of optics) control.input.valueAsNumber = control.initial;
    haze.valueAsNumber = PRISM_HAZE * 100;
    tilt.valueAsNumber = minimumDeviationTilt(glassOf(glassId).nd) * 180 / Math.PI;
    turn.valueAsNumber = 0;
    apply();
  });
  for (const input of [tilt, turn, haze, wave, width, power, spot]) input.addEventListener('input', () => { suspend(); apply(); });
  document.getElementById('prism-minimum')!.addEventListener('click', () => {
    tilt.valueAsNumber = Number((minimumDeviationTilt(glassOf(glassId).nd) * 180 / Math.PI).toFixed(1));
    turn.valueAsNumber = 0;
    apply();
  });
  apply();
  // Glisser horizontalement sur le prisme le tourne autour de la verticale (0,25° par pixel).
  let drag: { id: number; x: number; turn: number } | null = null;
  canvasEl.addEventListener('pointerdown', (e) => {
    if (drag || e.button !== 0 || !e.isPrimary || pt.active || S.free || S.camera || !bs.root.visible) return;
    const r = canvasEl.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
    camera.updateMatrixWorld();
    ray.setFromCamera(bs.image.currentFlags?.lens ? LENS.imageToNdc(x, y) : new Vector2(2 * x - 1, 1 - 2 * y), camera);
    if (!ray.intersectObject(prism, false)[0]) return;
    e.preventDefault(); e.stopImmediatePropagation();
    drag = { id: e.pointerId, x: e.clientX, turn: turn.valueAsNumber };
    canvasEl.setPointerCapture(e.pointerId); suspend();
  }, { capture: true });
  canvasEl.addEventListener('pointermove', (e) => {
    if (drag?.id !== e.pointerId) return;
    e.preventDefault(); e.stopImmediatePropagation();
    turn.valueAsNumber = Math.min(Number(turn.max), Math.max(Number(turn.min), drag.turn + (e.clientX - drag.x) * 0.25));
    suspend(); apply();
  }, { capture: true });
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    canvasEl.addEventListener(event, (e) => {
      if (drag?.id !== e.pointerId) return;
      e.stopImmediatePropagation();
      if (canvasEl.hasPointerCapture(e.pointerId)) canvasEl.releasePointerCapture(e.pointerId);
      drag = null;
    }, { capture: true });
  }
}
let endBalloonGrip: (() => void) | undefined;
if (object?.inflatable) {
  const balloon = object.inflatable;
  const vent = () => {
    if (pt.active || exrBusy || !bs.root.visible) return;
    balloon.releaseAir();
    renderSleep.wake();
  };
  document.getElementById('balloon-controls')!.hidden = false;
  document.getElementById('balloon-vent')!.addEventListener('click', vent);
  const plane = new Plane(), point = new Vector3(), direction = new Vector3();
  let pointer: number | null = null;
  const available = () => !S.free && !S.camera && !pt.active && !exrBusy && bs.root.visible && labelOpts.hidden;
  function cast(e: PointerEvent): void {
    const rect = canvasEl.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width, y = (e.clientY - rect.top) / rect.height;
    camera.updateMatrixWorld();
    ray.setFromCamera(bs.image.currentFlags?.lens ? LENS.imageToNdc(x, y) : new Vector2(2*x-1, 1-2*y), camera);
  }
  function end(): void {
    if (pointer === null) return;
    const id = pointer;
    pointer = null;
    balloon.release();
    if (canvasEl.hasPointerCapture(id)) canvasEl.releasePointerCapture(id);
  }
  canvasEl.addEventListener('pointerdown', e => {
    if (pointer !== null || !e.isPrimary || e.button !== 0 || !available()) return;
    cast(e);
    balloon.mesh.updateWorldMatrix(true,false);
    const hit = ray.intersectObject(balloon.mesh,false)[0];
    if (!hit?.face) return;
    e.preventDefault(); e.stopImmediatePropagation();
    plane.setFromNormalAndCoplanarPoint(camera.getWorldDirection(direction),hit.point);
    const {a,b,c,normal} = hit.face;
    balloon.grab(balloon.mesh.worldToLocal(hit.point.clone()),normal,[a,b,c],balloon.group.worldToLocal(hit.point));
    pointer = e.pointerId;
    canvasEl.setPointerCapture(pointer);
    suspend(); renderSleep.wake();
  }, { capture:true });
  canvasEl.addEventListener('pointermove', e => {
    if (pointer !== e.pointerId) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (!available()) { end(); return; }
    cast(e);
    if (ray.ray.intersectPlane(plane,point)) balloon.drag(balloon.group.worldToLocal(point));
    suspend();
  }, { capture:true });
  for (const event of ['pointerup','pointercancel','lostpointercapture'] as const) {
    canvasEl.addEventListener(event, e => {
      if (pointer === e.pointerId) { e.stopImmediatePropagation(); end(); }
    }, { capture:true });
  }
  endBalloonGrip = end;
  window.addEventListener('blur',end);
  document.addEventListener('visibilitychange', () => { if (document.hidden) end(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') end(); });
  navSel.addEventListener('change',end);
  camSw.addEventListener('change',end);
}
// Lampe à pétrole (oilLamp.ts, smoke.ts) : fumée (émission de suie), éclat de la flamme, air remis au calme.
if (object?.lamp?.smoke) {
  const lamp = object.lamp, smoke = object.lamp.smoke;
  const fumes = document.getElementById('lamp-smoke') as HTMLInputElement;
  const flame = document.getElementById('lamp-flame') as HTMLInputElement;
  document.getElementById('lamp-controls')!.hidden = false;
  for (const [name, input, fallback] of [['fumee', fumes, 100], ['flamme', flame, 100]] as const) {
    const v = Number(qs.get(name));
    input.valueAsNumber = qs.has(name) && Number.isFinite(v) ? Math.min(Number(input.max), Math.max(Number(input.min), v)) : fallback;
  }
  const applyLamp = (): void => {
    smoke.settings.emission = fumes.valueAsNumber / 100;
    lamp.brightness.value = flame.valueAsNumber / 100;
    for (const input of [fumes, flame]) {
      const text = `${input.value} %`;
      input.style.setProperty('--t', String((input.valueAsNumber - Number(input.min)) / (Number(input.max) - Number(input.min))));
      document.getElementById(`${input.id}-value`)!.textContent = text;
      input.setAttribute('aria-valuetext', text);
    }
    const url = new URL(location.href);
    url.searchParams.set('fumee', fumes.value); url.searchParams.set('flamme', flame.value);
    history.replaceState(null, '', url);
  };
  for (const input of [fumes, flame]) input.addEventListener('input', applyLamp);
  document.getElementById('lamp-calm')!.addEventListener('click', () => smoke.reset());
  applyLamp();
}
const lightmapCompare = document.getElementById('lightmap-compare') as HTMLButtonElement;
const lightmapCompareStatus = document.getElementById('lightmap-compare-status') as HTMLElement;
const lightmap = new StudioLightmap(renderer, bs, () => { paintEngineChoice(); quick.refreshAll(); });
function paintLightmapCompare(): void {
  const on = lightmap.active && lightmap.enabled;
  lightmapCompare.textContent = on ? 'Désactiver les lightmaps' : 'Activer les lightmaps';
  lightmapCompare.setAttribute('aria-pressed', String(on));
  lightmapCompare.disabled = exrBusy;
  lightmapCompareStatus.textContent = lightmap.active
    ? lightmap.busy || !lightmap.ready ? lightmap.label : `${on ? 'Avec' : 'Sans'} lightmaps · comparaison immédiate, verre et caustiques conservés.`
    : 'Comparez les rebonds à éclairage identique. Le verre et les caustiques restent actifs.';
}
lightmapCompare.addEventListener('click', () => {
  suspend();
  if (!lightmap.active) { lightmap.setEnabled(true); void selectRenderer('lightmap'); }
  else { lightmap.setEnabled(!lightmap.enabled); draw(); }
});
const ptSec = quick.section('Moteur de rendu', 'Reflets avancés ajoute le débruitage et les sondes locales. Le changement recharge la vue en conservant le cadrage. Mutracer calcule une image finale.');
quick.root.prepend(ptSec);
quick.segmented(ptSec, 'Moteur', [{ value: 'temps-reel', label: 'Temps réel' }, ...(localRenderModes ? [{ value: 'advanced' as const, label: 'Reflets avancés' }] : []), { value: 'lightmap', label: 'Lightmap' }, { value: 'mutracer', label: 'Mutracer' }, { value: 'three-gpu', label: 'Three GPU' }] as const,
  () => (pt.active ? (pt === threeGpu ? 'three-gpu' : 'mutracer') : lightmap.active ? 'lightmap' : advancedRendering ? 'advanced' : 'temps-reel'), (v) => {
    if (exrBusy) return;
    void selectRenderer(v);
  });
const rendererButtons = ptSec.querySelector<HTMLElement>('[role="radiogroup"]')!;
rendererButtons.style.display = 'grid'; rendererButtons.style.gridTemplateColumns = 'repeat(2, minmax(0, 1fr))';
let rendererChoice = 0;
const sealEngines = document.querySelectorAll<HTMLButtonElement>('#asset-volume-engines button');
for (const button of sealEngines) {
  button.addEventListener('click', () => {
    const mode = button.value;
    if (!exrBusy && (mode === 'temps-reel' || mode === 'mutracer' || mode === 'three-gpu')) void selectRenderer(mode);
  });
}
async function selectRenderer(mode: 'temps-reel' | 'advanced' | 'lightmap' | 'mutracer' | 'three-gpu'): Promise<void> {
  endBalloonGrip?.();
  clothDrag?.end();
  if ((mode === 'advanced') !== advancedRendering && bs.importedRoot.children.length === 0) {
    saveState();
    changeRenderMode('studio', mode === 'advanced', { position: camera.position.toArray(), target: controls.target.toArray(),
      fov: camera.fov, flags: bs.image.currentFlags,
      // Réglages fins (matériau, liquide, lumière, objectif) : absents de l'adresse, ils suivent la page par l'instantané.
      state: { engine: engine.panel.state(), lens: lensPanel.panel.state() } },
      mode === 'lightmap' || mode === 'mutracer' || mode === 'three-gpu' ? mode : undefined);
    return;
  }
  const choice = ++rendererChoice;
  suspend();
  const url = new URL(location.href);
  if (mode === 'lightmap') url.searchParams.set('renderer', 'lightmap'); else url.searchParams.delete('renderer');
  history.replaceState(null, '', url);
  if (mode === 'mutracer' || mode === 'three-gpu') {
    const next = mode === 'mutracer' ? mutracer : threeGpu;
    setHandling(false); await lightmap.setActive(false);
    if (pt !== next) await pt.setActive(false);
    if (choice !== rendererChoice) return;
    pt = next;
    await pt.setActive(true);
  } else {
    if (pt.active) await pt.setActive(false);
    if (choice !== rendererChoice) return;
    await lightmap.setActive(mode === 'lightmap');
  }
  if (choice !== rendererChoice) return;
  paintEngineChoice(); quick.refreshAll();
}
const lmSec = quick.section('Rebonds du décor', 'Le calcul se met à jour après un changement de lumière ou de couleur. Les animations restent en temps réel.');
quick.segmented(lmSec, 'Qualité des rebonds', Object.entries(LIGHTMAP_QUALITY).map(([value, q]) => ({ value, label: q.label })),
  () => lightmap.quality, value => { void lightmap.setQuality(value as LightmapQuality); });
quick.slider(lmSec, 'Intensité des rebonds', 0, 2, 0.05, () => lightmap.gain, value => lightmap.setGain(value), value => `×${value.toFixed(2)}`);
quick.meter(lmSec, 'Calcul des rebonds', () => ({ value: lightmap.progress, text: lightmap.label }));
quick.button(lmSec, 'Recalculer les rebonds', () => { void lightmap.rebake(); }, () => lightmap.busy);
quick.button(ptSec, 'Ouvrir le banc Lightmap', () => {
  window.open(location.pathname.endsWith('studio-artifact.html') ? 'lightmap-artifact.html' : 'lightmap.html', '_blank', 'noopener');
});
quick.readout(ptSec, 'État', () => pt.active
  ? (pt.status === 'error' && pt.error ? `erreur : ${pt.error}` : PT_STATUS_LABEL[pt.status])
  : lightmap.active ? lightmap.label : advancedRendering ? 'Reflets avancés actifs' : 'Temps réel actif');
/** Durée lisible : « 42 s », « 3 min 05 », « 1 h 12 ». */
const fmtDur = (ms: number): string => {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} min ${String(s % 60).padStart(2, '0')}` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
};
// Réglages propres au lancer de rayons (montrés pendant le calcul, à la place de ceux du temps réel).
const ptCalc = quick.section('Calcul', 'précision du lancer de rayons ; ces réglages relancent le calcul (sauf la cible d’échantillons)');
quick.meter(ptCalc, 'Progression', () => {
  const p = pt.progress;
  const time = p.elapsedMs > 0 ? ` · ${fmtDur(p.elapsedMs)} écoulées${p.etaMs ? `, encore ≈ ${fmtDur(p.etaMs)}` : ''}` : '';
  return { value: p.value, text: p.label + time };
});
quick.segmented(ptCalc, 'Échantillons par pixel', [256, 1024, 4096].map((v) => ({ value: v, label: String(v) })), () => pt.maxSamples, (v) => { pt.maxSamples = v; });
quick.segmented(ptCalc, 'Rebonds', [4, 8, 12, 24].map((v) => ({ value: v, label: String(v) })), () => pt.bounces, (v) => { pt.bounces = v; });
quick.segmented(ptCalc, 'Résolution du calcul', [0.5, 0.75, 1].map((v) => ({ value: v, label: `${v * 100} %` })), () => pt.resolution, (v) => { pt.resolution = v; });
quick.toggle(ptCalc, 'Débruitage (OIDN)', () => pt.denoise, (v) => { pt.denoise = v; });
quick.button(ptCalc, 'Exporter l’image (PNG)', () => { void pt.exportPNG(); }, () => pt.samples === 0);
const ptImage = quick.section('Image', 'tone mapping, exposition et bloom du lancer de rayons : appliqués sans perdre les échantillons');
quick.segmented(ptImage, 'Tone mapping', [{ value: 'aces', label: 'ACES' }, { value: 'agx', label: 'AgX' }, { value: 'cineon', label: 'Cineon' },
  { value: 'reinhard', label: 'Reinhard' }] as const, () => pt.toneMapping, (v) => { pt.toneMapping = v; });
quick.slider(ptImage, 'Exposition', 0.25, 4, 0.01, () => pt.exposure, (v) => { pt.exposure = v; }, (v) => `×${v.toFixed(2)}`);
quick.slider(ptImage, 'Bloom', 0, 1, 0.01, () => pt.bloom, (v) => { pt.bloom = v; }, (v) => v.toFixed(2));
/** Volet Graphismes : réglages du temps réel (qualité, moteur en détail) ou du lancer de rayons, selon le moteur. */
function paintEngineChoice(): void {
  paintLightmapCompare();
  const on = pt.active;
  if (bs.glassInterior) {
    for (const control of document.querySelectorAll<HTMLInputElement | HTMLSelectElement>('#glass-interior input, #glass-interior select')) control.disabled = on;
    document.getElementById('interior-renderer')!.hidden = !on;
  }
  if (object?.inflatable) (document.getElementById('balloon-vent') as HTMLButtonElement).disabled = on;
  const mode = on ? (pt === threeGpu ? 'three-gpu' : 'mutracer') : (lightmap.active ? 'lightmap' : 'temps-reel');
  for (const button of sealEngines) button.setAttribute('aria-pressed', String(button.value === mode));
  lmSec.hidden = on || !lightmap.active;
  ptCalc.hidden = ptImage.hidden = !on;
  qSec.hidden = on;
  exrSec.hidden = on;
  (document.querySelector('.engine-div') as HTMLElement).hidden = on;
  (document.getElementById('engine-body') as HTMLElement).hidden = on;
}
/** Badge de la barre du haut (à la place du compteur d'images), écran de chargement et volet, à chaque changement. */
function paintPathTracer(): void {
  const p = pt.progress;
  const badge = document.getElementById('pt-badge') as HTMLElement;
  const counting = pt.samples > 0;
  badge.hidden = !pt.active;
  fpsEl.hidden = pt.active;
  badge.style.setProperty('--p', `${Math.round((counting ? p.value ?? 0 : 0) * 100)}%`);
  (document.getElementById('pt-val') as HTMLElement).textContent = counting ? `${pt.samples} / ${pt.maxSamples}` : PT_STATUS_LABEL[pt.status];
  const eta = document.getElementById('pt-eta') as HTMLElement;
  eta.hidden = !(counting && p.etaMs);
  eta.textContent = p.etaMs ? `≈ ${fmtDur(p.etaMs)}` : '';
  badge.dataset.level = pt.status === 'finished' ? 'ok' : pt.status === 'error' ? 'low' : 'mid';
  // Avant la première image : chargement du module, préparation de la scène (BVH), compilation des shaders.
  const load = document.getElementById('pt-load') as HTMLElement;
  load.hidden = !pt.active || counting || pt.status === 'previewing' || pt.status === 'error';
  (document.getElementById('pt-load-text') as HTMLElement).textContent = p.label.charAt(0).toUpperCase() + p.label.slice(1);
  const bar = document.getElementById('pt-load-bar') as HTMLElement;
  bar.classList.toggle('indeterminate', p.value === null);
  (bar.firstElementChild as HTMLElement).style.width = p.value === null ? '' : `${Math.round(p.value * 100)}%`;
  paintEngineChoice();
  if (!engineEl.hidden) quick.refreshAll();
}
// Temps écoulé et restant : relus chaque seconde pendant le calcul (les échantillons peuvent être espacés).
setInterval(() => { if (pt.active) paintPathTracer(); }, 1000);
const qSec = quick.section('Qualité', 'préréglages des étages d’image ; chaque étage se règle plus bas (section « Image »)');
paintEngineChoice();
quick.segmented(qSec, 'Préréglage', [{ value: 'rapide', label: 'Rapide' }, { value: 'equilibre', label: 'Équilibré' },
  { value: 'eleve', label: 'Élevé' }, { value: 'cinema', label: 'Cinéma' }] as const, quality as () => Quality, (q) => {
  const f = IMG.currentFlags;
  if (!f) return;
  qualityTouched = true;
  applyQualityExtras(q);
  IMG.configure({ ...f, ...qualityFlags(q) });
  IMG.prepare().then(() => { engine.refresh(); quick.refreshAll(); }, (e: unknown) => console.warn('Préréglage : graphe d’image non compilé', e));
  engine.refresh();
});
quick.segmented(qSec, 'Résolution de rendu', [{ value: 0, label: 'Auto' }, ...[0.5, 0.67, 0.75, 1].map((v) => ({ value: v, label: `${Math.round(v * 100)} %` }))],
  () => (resAuto() ? 0 : S.res), (v) => {
    S.res = v;
    applyResolution();
    saveState();
    IMG.prepare().then(() => { engine.refresh(); quick.refreshAll(); }, (e: unknown) => console.warn('Résolution : graphe d’image non compilé', e));
  });
quick.segmented(qSec, 'TAAU à résolution réduite', [{ value: 'standard', label: 'Standard' }, { value: 'mouvement', label: 'Mouvement net' }] as const,
  () => qs.get('taau') === 'mouvement' ? 'mouvement' : 'standard', (mode) => {
    const url = new URL(location.href);
    if (mode === 'mouvement') { qs.set('taau', mode); url.searchParams.set('taau', mode); }
    else { qs.delete('taau'); url.searchParams.delete('taau'); }
    history.replaceState(history.state, '', url);
    applyResolution();
    IMG.prepare().then(() => { engine.refresh(); quick.refreshAll(); }, console.warn);
  });
quick.readout(qSec, 'Image calculée', () => {
  const d = renderer.getDrawingBufferSize(new Vector2());
  if (!IMG.upscalingActive) return `${d.x} × ${d.y} px${resAuto() ? ` (auto, ${Math.round(dynRes.scale * 100)} %)` : ''}`;
  const k = IMG.renderScale;
  return `${Math.floor(d.x * k)} × ${Math.floor(d.y * k)} → ${d.x} × ${d.y} px${resAuto() ? ` (auto, ${Math.round(k * 100)} %)` : ''}`;
});
quick.readout(qSec, 'Mise à l’échelle', () => (IMG.upscalingActive ? 'suréchantillonnage temporel (TAAU)'
  : S.res < 1 ? (resAuto() ? 'canevas réduit (auto, anticrénelage temporel coupé)' : 'canevas réduit (anticrénelage temporel coupé)') : 'aucune'));
// Ombres et caustiques : cartes doublées en « Haute » (plus nettes, plus de mémoire vidéo). Tailles fixées à la
// construction : la scène est reconstruite (rechargement, ?ombres=haute).
quick.segmented(qSec, 'Ombres et caustiques', [{ value: 'standard', label: 'Standard' }, { value: 'haute', label: 'Haute' }] as const,
  () => (SHADOWS_HQ ? 'haute' : 'standard'), (v) => {
    if ((v === 'haute') === SHADOWS_HQ) return;
    saveState();
    const q = new URLSearchParams(location.search);
    if (v === 'haute') q.set('ombres', 'haute'); else q.delete('ombres');
    location.search = q.toString();
  });
// Ordre du volet : choisir le moteur, puis la qualité ; l'export vient en dernier, une fois l'image réglée.
quick.root.append(exrSec);
quick.readout(qSec, 'Mémoire des ombres et caustiques', () => `≈ ${Math.round(shadowCausticsMemory(SHADOWS_HQ, bs.causticsMaps, gpuTier.tier === 'modeste') / 2 ** 20)} Mo${bs.causticsMaps ? '' : ' (scène sans caustiques)'}`);
quick.refreshAll();

// Repli : un compilateur de shaders qui refuse celui des réflexions d'écran (FXC sous Windows, sans DXC) laisse un pipeline
// invalide, et chaque image est rejetée. Au premier refus, l'étage est coupé (comme ?nossr) et la page continue.
/** Erreur non capturée du périphérique WebGPU (types WebGPU absents du projet : forme minimale). */
type GpuErrorEvent = Event & { error: { message: string } };
(renderer.backend as unknown as { device: EventTarget }).device.addEventListener('uncapturederror', (ev) => {
  if (!ssrState.ok || !/SSRNode/.test((ev as GpuErrorEvent).error.message)) return;
  ssrState.ok = false;
  const f = IMG.currentFlags;
  if (f) {
    IMG.configure({ ...f, ssr: false, coatSSR: false });
    IMG.prepare().then(() => { engine.refresh(); quick.refreshAll(); }, (e: unknown) => console.warn('Repli sans SSR : graphe d’image non compilé', e));
  }
  console.warn('Réflexions d’écran coupées : le compilateur de shaders de ce navigateur refuse leur shader (voir ?nossr).');
});

// ---------------------------------------------------------------- compteur d'images (barre du haut)
const fpsEl = document.getElementById('fps') as HTMLElement;
const fpsVal = document.getElementById('fps-val') as HTMLElement, fpsMs = document.getElementById('fps-ms') as HTMLElement;
const fpsGpu = document.getElementById('fps-gpu') as HTMLElement;
const fpsCount = { n: 0, t0: performance.now() };
/** Dernier temps GPU mesuré d'une image (ms, requêtes d'horodatage), null sans mesure. */
let gpuMs: number | null = null;
const fmtMs = (ms: number): string => ms.toFixed(1).replace('.', ',');
/**
 * Une image dessinée en direct : moyenne sur 0,5 s (images par seconde, durée d'une image), puis temps GPU de la dernière
 * image mesurée et échelle de rendu (résolution dynamique), sans ouvrir le volet Graphismes.
 */
function countFrame(now: number): void {
  fpsCount.n++;
  const span = now - fpsCount.t0;
  if (span < 500) return;
  const fps = (fpsCount.n * 1000) / span;
  fpsVal.textContent = String(Math.round(fps));
  fpsMs.textContent = `${fmtMs(1000 / fps)} ms`;
  fpsEl.dataset.level = fps >= 50 ? 'ok' : fps >= 28 ? 'mid' : 'low';
  const scale = Math.round(IMG.renderScale * 100);
  fpsGpu.hidden = gpuMs === null && scale === 100;
  fpsGpu.textContent = [gpuMs !== null ? `GPU ${fmtMs(gpuMs)} ms` : '', scale !== 100 ? `${scale} %` : ''].filter(Boolean).join(' · ');
  fpsCount.n = 0; fpsCount.t0 = now;
}
/** Veille du rendu : compteur figé sur « veille » ; au réveil, nouvelle moyenne (l'attente n'y compte pas). */
function paintSleep(asleep: boolean): void {
  if (asleep) { fpsVal.textContent = '0'; fpsMs.textContent = 'veille'; fpsGpu.hidden = true; fpsEl.dataset.level = 'sleep'; }
  fpsCount.n = 0; fpsCount.t0 = performance.now();
}
// Clic sur le compteur : menu des options d'affichage (fil de fer). Un clic ailleurs ou Échap le ferme.
const fpsMenu = document.getElementById('fps-menu') as HTMLElement;
const wireSw = document.getElementById('o-wire') as HTMLInputElement;
function showFpsMenu(open: boolean): void { fpsMenu.hidden = !open; fpsEl.setAttribute('aria-expanded', String(open)); }
fpsEl.addEventListener('click', () => showFpsMenu(!!fpsMenu.hidden));
document.addEventListener('pointerdown', (e) => {
  if (!fpsMenu.hidden && !fpsMenu.contains(e.target as Node) && !fpsEl.contains(e.target as Node)) showFpsMenu(false);
});
wireSw.checked = S.wire;
wireSw.addEventListener('change', () => { S.wire = wireSw.checked; saveState(); });

// Vue propre : l'interface disparaît, l'image reste (capture d'écran, enregistrement). Touche H, case du menu ci-dessus ;
// H, Échap ou le bouton « Afficher l'interface » la ramènent. Jamais gardée d'une visite à l'autre.
const cleanSw = document.getElementById('o-clean') as HTMLInputElement;
const uncleanBtn = document.getElementById('unclean') as HTMLButtonElement;
let uncleanIdle = 0;
function wakeUnclean(): void {
  uncleanBtn.classList.remove('idle'); clearTimeout(uncleanIdle);
  uncleanIdle = window.setTimeout(() => uncleanBtn.classList.add('idle'), 2000);
}
function setClean(on: boolean): void {
  document.body.classList.toggle('clean', on);
  cleanSw.checked = on; uncleanBtn.hidden = !on;
  if (on) { showFpsMenu(false); wakeUnclean(); (document.activeElement as HTMLElement | null)?.blur?.(); }
  else clearTimeout(uncleanIdle);
}
cleanSw.addEventListener('change', () => setClean(cleanSw.checked));
uncleanBtn.addEventListener('click', () => { setClean(false); fpsEl.focus(); });
document.addEventListener('pointermove', () => { if (!uncleanBtn.hidden) wakeUnclean(); }, { passive: true });
// Phase de capture sur window : Échap ressort de la vue propre avant de fermer un volet devenu invisible.
window.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || (e.target as HTMLElement).closest?.('input[type="text"], input[type="number"], textarea, select')) return;
  const clean = document.body.classList.contains('clean');
  if ((e.key === 'h' || e.key === 'H') && !e.repeat) setClean(!clean);
  else if (e.key === 'Escape' && clean) setClean(false);
  else return;
  e.preventDefault(); e.stopPropagation();
}, true);

// ---------------------------------------------------------------- historique, looks, palette, aide, rideau A/B
// Hors historique : contrôles qui rechargent la page (objet, modèle, décor, moteur, ombres haute définition), calques de
// l'étiquette (leur propre entrée, plus bas), options d'affichage de l'interface.
for (const el of [labelOpts, catSel, modelSel, decorSel, rendererButtons, cleanSw.closest('label'), document.getElementById('o-compare')?.closest('label')]) {
  if (el) (el as HTMLElement).dataset.history = 'off';
}
for (const lbl of quick.root.querySelectorAll('.lbl')) if (lbl.textContent === 'Ombres et caustiques') (lbl.closest('.row') as HTMLElement | null)?.setAttribute('data-history', 'off');
const settingsHistory = new SettingsHistory(() => [document.body]);
const undoBtn = document.getElementById('h-undo') as HTMLButtonElement, redoBtn = document.getElementById('h-redo') as HTMLButtonElement;
settingsHistory.onChange = () => {
  undoBtn.disabled = !settingsHistory.canUndo; redoBtn.disabled = !settingsHistory.canRedo;
  undoBtn.title = settingsHistory.undoLabel ? `Annuler : ${settingsHistory.undoLabel} (Ctrl+Z)` : 'Rien à annuler';
  redoBtn.title = settingsHistory.redoLabel ? `Rétablir : ${settingsHistory.redoLabel} (Ctrl+Y)` : 'Rien à rétablir';
};
function undo(): void {
  const label = settingsHistory.undo();
  toast(label ? `Annulé : ${label}` : 'Rien à annuler', label ? { action: { label: 'Rétablir', run: redo } } : {});
}
function redo(): void {
  const label = settingsHistory.redo();
  toast(label ? `Rétabli : ${label}` : 'Rien à rétablir', label ? { action: { label: 'Annuler', run: undo } } : {});
}
undoBtn.addEventListener('click', undo);
redoBtn.addEventListener('click', redo);

// Calques de l'étiquette : une entrée par modification (frappes rapprochées fusionnées), sélection gardée si possible.
let layersShown = JSON.stringify(layers);
let layersApplying = false;
let layerEntry: { entry: HistoryEntry; after: string; t: number } | null = null;
function setLayersFrom(json: string): void {
  layersApplying = true;
  try {
    layers = (JSON.parse(json) as unknown[]).map(sanitizeLayer).filter((l): l is Layer => l !== null);
    layersShown = json;
    commit();
    selectLayer(layers.some((l) => l.id === selected) ? selected : null);
  } finally { layersApplying = false; }
}
function recordLayers(): void {
  const now = JSON.stringify(layers);
  if (now === layersShown || layersApplying) { layersShown = now; return; }
  const before = layersShown, t = performance.now();
  layersShown = now;
  if (layerEntry && settingsHistory.peek() === layerEntry.entry && t - layerEntry.t < 900) { layerEntry.after = now; layerEntry.t = t; return; }
  const rec: { entry: HistoryEntry; after: string; t: number } = { after: now, t, entry: null as unknown as HistoryEntry };
  rec.entry = { label: 'Étiquette', undo: () => setLayersFrom(before), redo: () => setLayersFrom(rec.after) };
  layerEntry = rec;
  settingsHistory.push(rec.entry);
}

// Looks : jeux de réglages nommés (tous les contrôles suivis par l'historique), gardés dans ce navigateur, exportables
// en fichier et partageables par lien (#look=…, compressé). Appliquer un look est une entrée d'historique.
const lookSec = quick.section('Looks', 'jeux de réglages nommés (lumière, décor, caméra, image) ; gardés dans ce navigateur, exportables, partageables par lien');
lookSec.dataset.history = 'off';
const lookRow = document.createElement('div');
lookRow.className = 'row looks';
const lookSel = document.createElement('select');
lookSel.setAttribute('aria-label', 'Looks enregistrés');
const lookBtns = document.createElement('div');
lookBtns.className = 'looks-btns';
const lookButton = (label: string, run: () => void): HTMLButtonElement => {
  const b = document.createElement('button'); b.type = 'button'; b.className = 'seg-btn'; b.textContent = label;
  b.addEventListener('click', run); lookBtns.append(b); return b;
};
const lookFileIn = document.createElement('input');
lookFileIn.type = 'file'; lookFileIn.accept = 'application/json,.json'; lookFileIn.hidden = true;
function paintLooks(): void {
  const looks = storedLooks();
  lookSel.replaceChildren(new Option(looks.length ? 'Choisir un look…' : 'Aucun look enregistré', ''), ...looks.map((l, i) => new Option(l.name, String(i))));
  lookSel.disabled = !looks.length;
}
const currentLook = (name: string): Look => ({ name, date: new Date().toISOString(), values: Object.fromEntries(settingsHistory.snapshot()) });
function applyLook(l: Look): void {
  const n = settingsHistory.apply(l.values, `Look « ${l.name} »`);
  toast(n ? `Look « ${l.name} » appliqué (${n} réglage${n > 1 ? 's' : ''})` : `Look « ${l.name} » : déjà en place`, n ? { action: { label: 'Annuler', run: undo } } : {});
}
function saveLook(): void {
  const looks = storedLooks();
  const name = prompt('Nom du look', `Look ${looks.length + 1}`)?.trim();
  if (!name) return;
  const next = [...looks.filter((l) => l.name !== name), currentLook(name.slice(0, 80))];
  toast(storeLooks(next) ? `Look « ${name} » enregistré` : 'Stockage du navigateur plein : look non enregistré');
  paintLooks();
}
async function copyLookLink(): Promise<void> {
  const url = `${location.origin}${location.pathname}${location.search}#look=${await encodeLook(currentLook('Look partagé'))}`;
  try { await navigator.clipboard.writeText(url); toast('Lien du look copié'); }
  catch { prompt('Lien du look', url); }
}
function exportLook(): void {
  const l = currentLook(lookSel.value ? storedLooks()[Number(lookSel.value)]?.name ?? 'Look' : 'Look');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([lookFile(l)], { type: 'application/json' }));
  a.download = `${l.name.replace(/[^\p{L}\p{N} _-]+/gu, '').trim() || 'look'}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
lookSel.addEventListener('change', () => { const l = storedLooks()[Number(lookSel.value)]; if (lookSel.value && l) applyLook(l); });
lookButton('Enregistrer…', saveLook);
lookButton('Supprimer', () => {
  const i = Number(lookSel.value), looks = storedLooks();
  if (!lookSel.value || !looks[i]) { toast('Choisir d’abord un look'); return; }
  const [gone] = looks.splice(i, 1);
  storeLooks(looks); paintLooks(); toast(`Look « ${gone!.name} » supprimé`);
});
lookButton('Exporter', exportLook);
lookButton('Importer…', () => lookFileIn.click());
lookButton('Copier le lien', () => void copyLookLink());
lookFileIn.addEventListener('change', async () => {
  const f = lookFileIn.files?.[0];
  lookFileIn.value = '';
  if (!f) return;
  const l = parseLook(await f.text());
  if (!l) { toast('Fichier de look illisible'); return; }
  storeLooks([...storedLooks().filter((x) => x.name !== l.name), l]); paintLooks();
  applyLook(l);
});
lookRow.append(lookSel, lookBtns, lookFileIn);
lookSec.append(lookRow);
paintLooks();

// Rideau A/B : la chorégraphie reste suspendue tant qu'il est ouvert (même cadrage pour A et B).
const compare = new CompareCurtain(host, () => void setCompare(true));
const compareSw = document.getElementById('o-compare') as HTMLInputElement;
let compareRequest = 0;
compare.onClose = () => { compareRequest++; compareSw.checked = false; };
async function setCompare(on: boolean): Promise<void> {
  const request = ++compareRequest;
  compareSw.checked = on;
  if (!on) { compare.close(); return; }
  suspend();
  let bitmap: ImageBitmap | undefined;
  try {
    if (pt.active) {
      const tracer = pt;
      const choice = rendererChoice;
      const blob = tracer.samples > 0 ? await tracer.capture() : null;
      if (request !== compareRequest) return;
      if (!blob) throw new Error('Attendez la première image du lancer de rayons.');
      bitmap = await createImageBitmap(blob);
      if (request !== compareRequest) return;
      if (choice !== rendererChoice) throw new Error('Le moteur de rendu a changé.');
      compare.freeze(bitmap, 'A · lancer de rayons');
    } else {
      if (exrBusy) throw new Error('Un export est en cours.');
      draw();
      compare.freeze(renderer.domElement, 'A · figée');
    }
    toast('A figée : changez un réglage, puis glissez la poignée');
  } catch (error) {
    if (request === compareRequest) {
      compareSw.checked = compare.active;
      toast(`Capture A impossible. ${(error as Error).message}`);
    }
  } finally {
    bitmap?.close();
  }
}
compareSw.addEventListener('change', () => { setCompare(compareSw.checked); showFpsMenu(false); });

// Fenêtre d'aide (?) et palette de commandes (Ctrl+K).
const help = new ShortcutHelp([
  { title: 'Général', rows: [['Ctrl + K', 'Palette de commandes : actions, décors, objets, réglages'], ['?', 'Cette aide'],
    ['Ctrl + Z', 'Annuler le dernier réglage'], ['Ctrl + Y', 'Rétablir (aussi Ctrl+Maj+Z)'], ['H', 'Masquer ou afficher l’interface'],
    ['B', 'Rideau A/B : figer l’image, puis comparer'], ['Échap', 'Fermer le volet ou le tiroir ouvert, quitter la manipulation']] },
  { title: 'Vue', rows: [['Glisser', 'Tourner autour de l’objet (la chorégraphie reprend 10 s après)'], ['Molette', 'Zoom'],
    ['Clic', 'Mise au point (mode appareil photo)'], ['Double-clic', 'Mise au point sur la cible']] },
  { title: 'Caméra libre', rows: [['Z + Q + S + D', 'Avancer, aller à gauche, reculer, aller à droite'], ['W + C', 'Monter, descendre'],
    ['Maj', 'Plus vite'], ['Glisser', 'Regarder autour']] },
  { title: 'Objet en main', rows: [['Appui long', 'Soulever l’objet'], ['Maj + glisser', 'Incliner (verser)'], ['Clic sur la capsule', 'Déboucher'],
    ['Échap', 'Reposer l’objet']] },
]);
/** Ouvre le volet ou le tiroir qui contient `el`, puis l'amène à l'écran avec un bref halo. */
function revealControl(el: HTMLElement): void {
  const drawer = DRAWERS.find(([, d]) => d.contains(el));
  if (drawer) openDrawer(drawer[1]);
  else if (lightOpts.contains(el)) showLight(true);
  else if (engineEl.contains(el)) showEngine(true);
  else if (fpsMenu.contains(el)) showFpsMenu(true);
  requestAnimationFrame(() => {
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.focus({ preventScroll: true });
    const row = (el.closest('.ctl, .row, .chk, label') ?? el) as HTMLElement;
    row.classList.add('pl-flash');
    setTimeout(() => row.classList.remove('pl-flash'), 1400);
  });
}
const CONTAINERS = (): HTMLElement[] => [...DRAWERS.map(([, d]) => d), lightOpts, engineEl, fpsMenu];
/** Réglages présents dans cette scène (un groupe caché qui n'est pas un volet fermé : réglage absent). */
function settingCommands(): Command[] {
  const containers = CONTAINERS(), out: Command[] = [], seen = new Set<string>();
  for (const el of document.querySelectorAll<HTMLElement>('input[type="range"], input[type="checkbox"], input[type="color"], select, [role="radiogroup"]')) {
    if (el.closest('[data-history="off"], .palette, .compare') || !containers.some((c) => c.contains(el))) continue;
    let absent = false;
    for (let p = el.parentElement; p && !containers.includes(p); p = p.parentElement) if (p.hidden) { absent = true; break; }
    if (absent || (el instanceof HTMLSelectElement && el.hidden && !el.id)) continue;
    const label = labelOf(el).replace(/\s*[−+-]?\d[\d.,]*\s*(%|°|mm|cm|ms|K|×)?$/, '').trim();
    const where = el.closest('.sec')?.querySelector('.sec-title')?.textContent?.trim()
      ?? (lightOpts.contains(el) ? 'Lumière' : engineEl.contains(el) ? 'Graphismes' : 'Réglage');
    const k = `${where}/${label}`;
    if (!label || seen.has(k)) continue;
    seen.add(k);
    out.push({ group: 'Réglage', label: `${label} · ${where}`, run: () => revealControl(el) });
  }
  return out;
}
function paletteCommands(): Command[] {
  settingsHistory.mark();
  const toggle = (sw: HTMLInputElement): void => { settingsHistory.mark(); sw.checked = !sw.checked; sw.dispatchEvent(new Event('input', { bubbles: true })); sw.dispatchEvent(new Event('change', { bubbles: true })); };
  const QUALITY_LABEL: Record<Quality, [string, string]> = { rapide: ['Rapide', 'Rapide'], equilibre: ['Équilibrée', 'Équilibré'], eleve: ['Élevée', 'Élevé'], cinema: ['Cinéma', 'Cinéma'] };
  return [
    { group: 'Action', label: 'Annuler', shortcut: 'Ctrl Z', run: undo },
    { group: 'Action', label: 'Rétablir', shortcut: 'Ctrl Y', run: redo },
    { group: 'Action', label: 'Comparer A / B (rideau)', keywords: 'avant après comparaison', shortcut: 'B', run: () => setCompare(!compareSw.checked) },
    { group: 'Action', label: 'Masquer l’interface (vue propre)', keywords: 'capture propre', shortcut: 'H', run: () => setClean(true) },
    { group: 'Action', label: 'Déboucher', keywords: 'bouchon mousse pop', run: () => requestPop() },
    { group: 'Action', label: 'Reboucher', keywords: 'bouchon', run: () => recork() },
    { group: 'Action', label: S.camera ? 'Quitter le mode appareil photo' : 'Mode appareil photo', keywords: 'objectif camera', run: () => toggle(camSw) },
    { group: 'Action', label: S.free ? 'Revenir à l’orbite' : 'Caméra libre', keywords: 'navigation vol', run: () => { settingsHistory.mark(); navSel.value = S.free ? 'orbite' : 'libre'; navSel.dispatchEvent(new Event('change', { bubbles: true })); } },
    { group: 'Action', label: S.wire ? 'Quitter le fil de fer' : 'Fil de fer', keywords: 'wireframe maillage', run: () => toggle(wireSw) },
    { group: 'Action', label: 'Plein écran', keywords: 'fullscreen', run: () => { void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()); } },
    { group: 'Action', label: 'Raccourcis et gestes', shortcut: '?', run: () => help.show() },
    { group: 'Volet', label: 'Scène', run: () => openDrawer(sceneOpts) },
    { group: 'Volet', label: 'Changer d’objet', run: () => openDrawer(opts) },
    ...(!objectTools.hidden ? [{ group: 'Volet', label: 'Réglages de l’objet', run: () => openDrawer(objectOptions) }] : []),
    { group: 'Volet', label: 'Étiquette', run: () => { if (!labelBtn.hidden) openDrawer(labelOpts); } },
    { group: 'Volet', label: 'Appareil photo', run: () => { if (!S.camera) toggle(camSw); openDrawer(camOpts); } },
    { group: 'Volet', label: 'Lumière', run: () => showLight(true) },
    { group: 'Volet', label: 'Graphismes', run: () => showEngine(true) },
    { group: 'Look', label: 'Enregistrer le look…', run: saveLook },
    { group: 'Look', label: 'Copier le lien du look', run: () => void copyLookLink() },
    { group: 'Look', label: 'Exporter le look', run: exportLook },
    { group: 'Look', label: 'Importer un look…', run: () => lookFileIn.click() },
    ...storedLooks().map((l) => ({ group: 'Look', label: `Appliquer « ${l.name} »`, run: () => applyLook(l) })),
    ...QUALITIES.map((q) => ({ group: 'Qualité', label: `Qualité ${QUALITY_LABEL[q][0]}`, keywords: 'préréglage graphismes', run: () => {
      // Premier groupe de la section Qualité : « Préréglage » (d'autres groupes ont aussi un bouton « Rapide »).
      const b = [...(qSec.querySelector('[role="radiogroup"]')?.querySelectorAll<HTMLElement>('[role="radio"]') ?? [])].find((x) => x.textContent === QUALITY_LABEL[q][1]);
      settingsHistory.mark(); b?.click();
    } })),
    ...DECORS.filter((d) => d.id !== decor).map((d) => ({ group: 'Décor', label: d.label, keywords: 'décor fond', run: () => { decorSel.value = d.id; decorSel.dispatchEvent(new Event('change')); } })),
    ...STUDIO_OBJECTS.filter((o) => o.id !== bs.object?.id).map((o) => ({ group: 'Objet', label: o.label, keywords: o.category, run: () => reloadWith(o.id, null) })),
    ...(bs.object ? [{ group: 'Objet', label: 'Bouteille', keywords: 'bouteilles', run: () => reloadWith(null, null) }]
      : BOTTLE_MODELS.filter((m) => m !== settings.model).map((m) => ({ group: 'Bouteille', label: MODEL_LABELS[m], keywords: 'modèle', run: () => reloadWith(null, m) }))),
    ...LENSES.map((l) => ({ group: 'Objectif', label: l.label, keywords: 'focale objectif', run: () => {
      settingsHistory.mark();
      if (!S.camera) toggle(camSw);
      lensSel.value = l.id; lensSel.dispatchEvent(new Event('change', { bubbles: true }));
    } })),
    ...settingCommands(),
  ];
}
const palette = new CommandPalette(paletteCommands);
(document.getElementById('o-palette') as HTMLButtonElement).addEventListener('click', () => { showFpsMenu(false); palette.show(); });
document.addEventListener('keydown', (e) => {
  const t = e.target as HTMLElement;
  const typing = !!t.closest?.('input[type="text"], input[type="number"], input[type="search"], textarea, select, [contenteditable="true"]');
  const mod = e.ctrlKey || e.metaKey, key = e.key.toLowerCase();
  if (mod && !e.altKey && key === 'k') { e.preventDefault(); if (palette.open) palette.close(); else { help.close(); palette.show(); } return; }
  if (palette.open || help.open || typing) return;
  if (mod && !e.altKey && key === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
  else if (mod && !e.altKey && (key === 'y' || (key === 'z' && e.shiftKey))) { e.preventDefault(); redo(); }
  else if (!mod && !e.altKey && e.key === '?') { e.preventDefault(); help.show(); }
  else if (!mod && !e.altKey && key === 'b' && !e.repeat && !S.free) { e.preventDefault(); void setCompare(!compareSw.checked); }
});

// ---------------------------------------------------------------- manipulation directe
// Pas de mode à activer : presser l'objet le soulève, cliquer sur la capsule débouche (voir manipulation.ts). Le geste
// d'inclinaison reste un bouton au tactile, seul cas sans touche Maj.
const handlingHelp = document.getElementById('manipulate-help') as HTMLElement;
const uncorkBtn = document.getElementById('uncork-btn') as HTMLButtonElement;
const handlingTilt = document.getElementById('manipulate-tilt') as HTMLButtonElement;
const handlingSound = document.getElementById('manipulate-sound') as HTMLInputElement;
const handlingState = document.getElementById('manipulate-state') as HTMLOutputElement;
function paintHandlingState(): void {
  (handlingSound.closest('label') as HTMLElement).hidden = !manipulation.hasLiquid || !manipulation.canOpen;
  uncorkBtn.hidden = !manipulation.canOpen || manipulation.opened;
  const text = manipulation.hasLiquid
    ? `${manipulation.opened ? 'Récipient ouvert' : 'Récipient fermé'} · liquide restant : ${Math.round(manipulation.remaining * 100)} %`
    : 'Soulever et incliner l’objet';
  if (handlingState.textContent !== text) handlingState.textContent = text;
  paintHoldHint();
}
// Objet tenu (glissé ou en main) : Maj incline et retourne, ce que rien d'autre n'indique à la souris. Après 250 ms de prise
// seulement : un clic sur la capsule (une pression brève) ne fait pas clignoter l'indication.
const holdHint = document.getElementById('hold-hint') as HTMLElement;
const HOLD_HINTS = {
  drag: '<kbd>Maj</kbd> + glisser : incliner, retourner',
  hand: '<kbd>Maj</kbd> + souris : incliner, retourner · clic sur le socle : poser là · <kbd>Échap</kbd> : reposer',
} as const;
let holdSince = -1;
function paintHoldHint(): void {
  const mode = !manipulation.enabled ? null : manipulation.inHand ? 'hand' : manipulation.held ? 'drag' : null;
  const now = performance.now();
  if (!mode) holdSince = -1; else if (holdSince < 0) holdSince = now;
  const show = mode !== null && (mode === 'hand' || now - holdSince > 250);
  if (show && holdHint.dataset.mode !== mode) { holdHint.innerHTML = HOLD_HINTS[mode]; holdHint.dataset.mode = mode; }
  holdHint.hidden = !show;
}
function setHandling(on: boolean): void {
  if (on && bs.importedRoot.children.length) return;
  if (on && (pt.active || exrBusy)) return;
  // La caméra libre reste telle quelle : on y débouche au bouton, et les gestes reviennent avec la caméra orbitale.
  if (on) { popDueAt = -1; popShotAt = -1; autoPopAt = -1; }
  manipulation.setEnabled(on);
  if (!on && bs.object?.barContents) document.getElementById('c-fill')!.dispatchEvent(new Event('paint'));
  handlingHelp.hidden = !on;
  // Le plateau s'arrête pendant la manipulation : ses curseurs restent en place, grisés, plutôt que d'agir dans le vide.
  for (const id of ['c-turn', 'c-live-turn']) {
    const input = document.getElementById(id) as HTMLInputElement;
    input.disabled = on;
    input.title = on ? 'Le plateau tournant reprend quand la scène est réinitialisée' : '';
    input.closest<HTMLElement>('.ctl')?.classList.toggle('paused', on);
  }
  paintHandlingState(); paintPop();
}
// Bouton « Déboucher » du menu : même effet que le clic sur la capsule, aussi au clavier et au lecteur d'écran.
uncorkBtn.addEventListener('click', () => { setHandling(true); manipulation.uncork(); paintHandlingState(); });
// Dès l'ouverture : le bouton est masqué pour ce qui ne se débouche pas (objets du lab, canettes, fruits).
paintHandlingState();
handlingTilt.addEventListener('click', () => {
  manipulation.tiltMode = !manipulation.tiltMode;
  handlingTilt.setAttribute('aria-pressed', String(manipulation.tiltMode));
  handlingTilt.textContent = manipulation.tiltMode ? 'Geste : incliner' : 'Geste : soulever';
});
handlingSound.addEventListener('change', async () => {
  handlingSound.disabled = true;
  try { handlingSound.checked = await manipulation.toggleSound(); }
  catch { handlingSound.checked = false; }
  finally { handlingSound.disabled = false; }
});
// Échap quitte la manipulation, sauf dans un champ texte ou s'il vient de fermer un volet ou un tiroir.
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || e.defaultPrevented || (e.target as HTMLElement).closest?.('input[type="text"], textarea')) return;
  if (clothDrag?.held) clothDrag.end();
  else if (manipulation.inHand) manipulation.putDown();
  else if (manipulation.enabled) setHandling(false);
});
// Caméra libre : la scène reste dans son état (mousse, liquide versé, objet déplacé) ; seul l'objet tenu en main est posé,
// le pointeur servant alors au regard. Quitter la manipulation ici remettait tout à zéro.
navSel.addEventListener('change', () => { if (S.free) { clothDrag?.end(); if (manipulation.inHand) manipulation.putDown(); controls.enabled = false; } });

// ---------------------------------------------------------------- démarrage
// Référence réelle : étiquette, prise de vue de la photo (chorégraphie suspendue), photo à gauche à la même échelle.
if (reference) {
  layers = await applyReference(bs, reference);
  bs.setLabelLayers(layers);
  const FRONT = Math.atan2(0.95, 1.35);   // azimut de la face de l'étiquette (turn = 0), celui des plans
  let photoShown = true;
  const panel = mountReferencePanel(reference, await listReferences(), (shown) => { photoShown = shown; placeReference(); });
  host.parentElement!.append(panel);
  const photo = panel.querySelector('img')!;
  /** Part de la largeur prise par la photo (sa hauteur est celle de la page). */
  const photoShare = (): number => {
    const r = host.getBoundingClientRect();
    return photo.naturalWidth ? Math.min(0.6, (r.height * photo.naturalWidth) / photo.naturalHeight / Math.max(1, r.width)) : 0;
  };
  function placeReference(): void {
    const v = referenceCamera(reference!, bs, camera, FRONT, photoShown ? photoShare() / 2 : 0);
    refFov = v.fov; baseFov = v.fov; camera.fov = v.fov; camera.updateProjectionMatrix();
    // Téléobjectif : la caméra est loin (≈ 11 m de scène pour une photo au téléobjectif), au-delà de la borne de l'orbite (9 m).
    controls.maxDistance = Math.max(controls.maxDistance, 2 * v.position.distanceTo(v.target));
    camera.position.copy(v.position); controls.target.copy(v.target); controls.update();
  }
  photo.addEventListener('load', placeReference);
  new ResizeObserver(() => placeReference()).observe(host);
  placeReference();
  suspendedUntil = Infinity;
}
boot.step('Compilation des shaders…');
step(0);
// Pas de renderer.compileAsync(scene, camera) : il compilait pour le canevas, que le pipeline d'image n'utilise pas
// (≈ 2 s, mesuré) ; bs.prepare compile la scène dans ses vrais contextes.
await platePending;
if (renderSnapshot) {
  camera.position.fromArray(renderSnapshot.position); controls.target.fromArray(renderSnapshot.target);
  camera.fov = renderSnapshot.fov; camera.updateProjectionMatrix(); controls.update();
  if (renderSnapshot.flags) bs.image.configure(renderSnapshot.flags as Parameters<typeof bs.image.configure>[0]);
  const st = renderSnapshot.state as { engine?: Record<string, unknown>; lens?: Record<string, unknown> } | undefined;
  if (st?.engine) engine.panel.restore(st.engine);
  if (st?.lens) lensPanel.panel.restore(st.lens);
  engine.refresh(); quick.refreshAll();
  suspendedUntil = Infinity;
}
// Préréglage de départ : ?qualite=…, sinon Équilibré sur un GPU modeste (pas de recompilation : avant la préparation).
const qQuality = qs.get('qualite') as Quality | null;
const startQuality: Quality | null = qQuality && QUALITIES.includes(qQuality) ? qQuality
  : gpuTier.tier === 'modeste' && !renderSnapshot?.flags ? 'equilibre' : null;
if (startQuality && IMG.currentFlags) {
  applyQualityExtras(startQuality);
  IMG.configure({ ...IMG.currentFlags, ...qualityFlags(startQuality) });
  engine.refresh(); quick.refreshAll();
}
// Bokeh à couches séparées (+0,8 ms en 1080p sur RTX 4080, sans doute plusieurs ms sur un GPU intégré) : gardé par
// défaut, sauf sur un GPU modeste où l'ancienne collecte suffit (rétablissable dans « Réglages de l'objectif »).
if (gpuTier.tier === 'modeste' && !qs.has('bokehsplit')) { IMG.setBokehSplit(false); engine.refresh(); }
manipulation.warm();
await bs.prepare();
manipulation.cool();
if (qs.get('renderer') === 'lightmap') { await lightmap.setActive(true); draw(); }
if (qs.get('renderer') === 'mutracer') await selectRenderer('mutracer');
if (qs.get('renderer') === 'three-gpu') await selectRenderer('three-gpu');
// La dernière image du préchauffage montre ses contenus temporaires : une image propre avant de révéler le canevas.
if (!pt.active) draw();
boot.ready();
refreshObjectTools();
document.documentElement.dataset.ready = '1';
settingsHistory.reset();
layersShown = JSON.stringify(layers);
// Lien de look (#look=…) : appliqué une fois la page prête (entrée d'historique : Ctrl+Z le défait), puis retiré de l'adresse.
if (location.hash.startsWith('#look=')) {
  const shared = await decodeLook(location.hash.slice(6));
  history.replaceState(null, '', location.pathname + location.search);
  if (shared) applyLook(shared); else toast('Lien de look illisible');
}
if (startQuality && gpuTier.tier === 'modeste' && !qQuality) {
  toast(`Qualité Équilibrée et résolution automatique (${gpuTier.reason})`, { action: { label: 'Graphismes', run: () => showEngine(true) } });
}

// Mise en veille (src/studio/idle.ts) : vue fixe, scène calme et aucun geste depuis 3 s → plus aucun rendu, le canevas
// garde la dernière image (TRAA et caustiques ont convergé entre-temps). ?veille=0 la coupe (mesures de cadence).
const viewState = new Float64Array(16 + 8);
/** État de la vue : pose de la caméra, optique, taille du tampon, rotation du plateau. */
function viewSignature(): Float64Array {
  viewState.set(camera.matrixWorld.elements, 0);
  viewState[16] = camera.fov; viewState[17] = camera.aspect; viewState[18] = camera.zoom; viewState[19] = camera.near;
  viewState[20] = renderer.domElement.width; viewState[21] = renderer.domElement.height;
  viewState[22] = bs.root.rotation.y; viewState[23] = IMG.renderScale;
  return viewState;
}
/** La chorégraphie reste suspendue tant que dure cet état (mêmes conditions que dans `step`, plus les vues figées). */
const cameraHeld = (): boolean => !labelOpts.hidden || editingSoftbox() || painter.active || sceneTools.placingLight || S.free || manipulation.enabled || !!clothDrag?.held || compare.active
  || bs.importedRoot.children.length > 0 || suspendedUntil === Infinity;
/** Rien ne bouge de lui-même : scène (bulles, mousse, coulures, décor animé…), page (plateau, givre, fonte, débouchage). */
const sceneCalm = (): boolean => !sceneTools.moving && bs.quiet() && IMG.ready && lightmap.settled && S.turn === 0 && !manipulation.enabled
  && !bs.object?.cake?.moving && !clothDrag?.held && !fruitSoft?.busy && !fruitPeel?.busy && !frostEase && simT > FROST_RAMP_S && !blend
  && popDueAt < 0 && autoPopAt < 0 && !inPopShot && !(S.meltAuto && bs.hasIce && S.melt < 1);
/** Compteur affiché en « veille ». */
let sleepShown = false;
let last = performance.now();
function loop(): void {
  const now = performance.now(), frameMs = now - last, elapsed = Math.min(frameMs / 1000, 0.25), dt = Math.min(elapsed, 1 / 20);
  last = now;
  free.step(dt);
  if (pt.active || exrBusy) return;   // lancer de rayons / lecture HDR : scène figée
  if (!renderSleep.frame(now, viewSignature(), sceneCalm())) {
    // En veille, le temps simulé avance quand même : la chorégraphie reprend (et réveille la page) à la fin de sa
    // suspension, comme sans veille.
    simT += dt;
    if (cameraHeld()) suspend();
    else if (simT >= suspendedUntil) renderSleep.wake();
    if (!sleepShown) { sleepShown = true; paintSleep(true); }
    return;
  }
  if (sleepShown) { sleepShown = false; paintSleep(false); }
  step(dt, elapsed);
  // Temps GPU : une image sur trois sous la résolution automatique (régulateur), une sur trente sinon (compteur).
  if (++gpuSkip >= (regulated() ? 3 : 30)) { gpuSkip = 0; gpuTime.begin(); }
  draw();
  gpuTime.end();
  const gpu = gpuTime.take();
  if (gpu !== null) gpuMs = gpu;
  countFrame(now);
  regulate(frameMs, gpu);
  if (cadenceProbe) probeCadence(frameMs);
}
// Vérification de la cadence après le démarrage : sur 120 images, intervalle médian au-delà de 30 ms (moins de 33 i/s)
// -> un cran plus bas (Élevé/Cinéma -> Équilibré -> Rapide, avec résolution automatique), avec de quoi revenir.
// Jamais si l'utilisateur a choisi la qualité, ni en navigateur piloté (tests reproductibles).
let cadenceProbe: number[] | null = navigator.webdriver || qQuality || renderSnapshot ? null : [];
function probeCadence(frameMs: number): void {
  if (!cadenceProbe || document.hidden || !IMG.ready) return;
  if (cadenceProbe.length === 0 && frameMs > 100) return;   // première image après la révélation : hors mesure
  cadenceProbe.push(frameMs);
  if (cadenceProbe.length < 120) return;
  const median = [...cadenceProbe].sort((a, b) => a - b)[60]!;
  const q = quality(), f = IMG.currentFlags;
  if (median <= 30 || qualityTouched || !f || (q !== 'eleve' && q !== 'cinema' && q !== 'equilibre')) {
    cadenceProbe = null;
    return;
  }
  const nextQuality: Quality = q === 'equilibre' ? 'rapide' : 'equilibre';
  const nextLabel = nextQuality === 'rapide' ? 'Rapide' : 'Équilibré';
  // Si on descend en Équilibré, on réarme une fenêtre pour pouvoir descendre en Rapide si cela reste trop lent.
  cadenceProbe = nextQuality === 'equilibre' ? [] : null;
  const before = { flags: { ...f }, res: S.res, quality: q };
  applyQualityExtras(nextQuality);
  IMG.configure({ ...f, ...qualityFlags(nextQuality) });
  if (S.res === 1 && !qs.has('res')) { S.res = 0; applyResolution(); }
  IMG.prepare().then(() => { engine.refresh(); quick.refreshAll(); }, (e: unknown) => console.warn('Qualité adaptée : graphe d’image non compilé', e));
  engine.refresh();
  toast(`Qualité abaissée à ${nextLabel} : ${Math.round(1000 / median)} i/s mesurées`, { ms: 8000, action: { label: 'Rétablir', run: () => {
    qualityTouched = true;
    cadenceProbe = null;
    applyQualityExtras(before.quality);
    IMG.configure(before.flags);
    if (S.res !== before.res) { S.res = before.res; applyResolution(); }
    IMG.prepare().then(() => { engine.refresh(); quick.refreshAll(); }, (e: unknown) => console.warn('Qualité rétablie : graphe d’image non compilé', e));
  } } });
}
// Résolution dynamique : le régulateur reçoit l'intervalle entre images et, une image sur trois, le temps de travail GPU
// de l'image (somme de ses passes, requêtes d'horodatage de three ; absent avec ?nots ou sans la fonction du GPU).
// Fonctionne en mode Auto avec TAAU (échelle de la passe de scène) comme sans TRAA (pixelRatio du canevas).
const gpuTime = new GpuFrameTime(renderer, !qs.has('nots'));
let gpuSkip = 0;
const regulated = (): boolean => resAuto() && IMG.ready && !document.hidden && !S.wire;
function regulate(interval: number, gpu: number | null): void {
  if (!regulated()) return;
  const scale = dynRes.frame(interval, gpu);
  if (scale === null) return;
  IMG.setRenderScale(scale);
  if (!IMG.upscalingActive) syncPixelRatio();
  if (!engineEl.hidden) quick.refreshAll();
}
if (!qs.has('noloop')) renderer.setAnimationLoop(loop);

// ============================================================================ Objets importés
let assetView: {
  p: Vector3; target: Vector3; caustics: boolean; labelHidden: boolean; diskVisible: boolean;
  light: ReturnType<BottleScene['getLight']>; sample: boolean;
} | null = null;
function importedLight(light: ReturnType<BottleScene['getLight']>): void {
  setSlider('light', light.intensity);
  setSlider('azimuth', light.azimuth);
  setSlider('warmth', light.warmth);
  bs.setLight({ elevation: light.elevation });
  paintMoods();
}
function updateImportedRender(): void {
  bs.key.shadow.needsUpdate = true;
  bs.image.reflections?.invalidate();
  bs.scheduler.invalidate();
  suspend();
}
/** Studio « prismes » : fond presque noir, sans toucher à la couleur choisie ; les autres décors gardent le leur. */
let darkBackground = false;
function prismBackground(on: boolean): void {
  if (decor !== 'studio' || on === darkBackground) return;
  darkBackground = on;
  bs.setDecorColor(on ? '#17181c' : decorColorIn.value === bs.decorDefaultColor ? null : decorColorIn.value);
}
/** Les boîtes d'un lancer de rayons sont posées à son ouverture : le rouvrir quand elles changent. */
function reopenTracer(): void { const tracer = pt; void tracer.setActive(false).then(() => tracer.setActive(true)); }
const prismEnvironment = createPrismEnvironment(renderer, bs.stage.socleTop + 0.35);
mountImportedObjects(bs.stage.socleTop, {
  mount(asset, example) {
    setHandling(false);
    assetView ??= { p: camera.position.clone(), target: controls.target.clone(), caustics: bs.caustics.enabled,
      labelHidden: !!labelBtn.hidden, diskVisible: bs.stage.backlight.disk.visible, light: bs.getLight(), sample: false };
    // Comme pour les parfums du Studio, le talon transparent révèle le disque de la bouteille standard.
    bs.stage.backlight.disk.visible = example !== 'flacon' && example !== 'carte' && example !== 'carte-holo' && example !== 'matieres' && assetView.diskVisible;
    if (example) {
      importedLight(example === 'flacon'
        ? { intensity: 2, azimuth: 38, warmth: 0, elevation: 19 }
        : { intensity: 1.6, azimuth: 28, warmth: 0, elevation: 13 });
    } else if (assetView.sample) importedLight(assetView.light);
    assetView.sample = !!example;
    bs.root.visible = false;
    nativeOptions.hidden = true;
    refreshObjectTools();
    if (!opts.hidden) { openDrawer(objectOptions); objectToolsBtn.focus(); }
    bs.glassInterior?.setPresent(false);
    bs.caustics.enabled = false;
    bs.importedRoot.add(asset.group);
    if (skin.mount(asset)) void bs.image.prepare();
    labelBtn.hidden = true;
    controls.target.set(0, bs.stage.socleTop + asset.displayHeight / 2, 0);
    const distance = 0.59 / (Math.tan(camera.fov * Math.PI / 360) * Math.min(1, camera.aspect));
    const view = example === 'flacon' ? new Vector3(.226, .14, .964) : new Vector3(.15, .054, .99);
    camera.position.copy(controls.target).add(view.multiplyScalar(distance));
    focusPoint = null;
    controls.update();
    updateImportedRender();
  },
  unmount() {
    if (!assetView) return;
    skin.unmount();
    const reopen = prismsOn && pt.active;
    prismsOn = false;
    prismBackground(false);
    bs.root.visible = true;
    nativeOptions.hidden = false;
    refreshObjectTools();
    if (!objectOptions.hidden) {
      openDrawer(objectTools.hidden ? opts : null);
      (objectTools.hidden ? more : objectToolsBtn).focus();
    }
    bs.glassInterior?.setPresent(true);
    bs.caustics.enabled = assetView.caustics;
    bs.stage.backlight.disk.visible = assetView.diskVisible;
    if (assetView.sample) importedLight(assetView.light);
    labelBtn.hidden = assetView.labelHidden;
    controls.target.copy(assetView.target);
    camera.position.copy(assetView.p);
    controls.update();
    assetView = null;
    updateImportedRender();
    if (reopen) reopenTracer();
  },
  changed: updateImportedRender,
  history: settingsHistory,
  light(asset, choice) {
    const prisms = choice !== 'studio';
    const reopen = prisms !== prismsOn && pt.active;
    prismsOn = prisms;
    prismBackground(choice === 'prismes-sombre');
    asset.setEnvironment(prisms ? prismEnvironment() : null);
    updateImportedRender();
    if (reopen) reopenTracer();
  },
});

// ============================================================================ API de test et capture (temps simulé)
const ctx = {
  renderer, scene, camera, controls, bs, shots: SHOTS, manipulation, setHandling, lightmap, selectRenderer, fruitSoft, fruitPeel,
  /** Profil de Burley (tests de la diffusion sous la surface). */
  burley: { cdf: burleyCdf, inverseCdf: burleyInverseCdf, profile: burleyProfile, transmittance: burleyTransmittance },
  /** Lancer de rayons choisi (moteur de rendu du volet Graphismes). */
  get pt(): PathTracer { return pt; },
  captureEXR,
  /** Résolution de rendu : régulateur, et réglage comme depuis le volet (0 = automatique) ; à faire suivre de `bs.image.prepare()`. */
  dynRes,
  setResolution(v: number): void { S.res = v; applyResolution(); },
  /** Mise en veille du rendu (état, nombre de veilles, réveil, interrupteur). */
  renderSleep,
  /** Temps simulé (s). */
  get simT(): number { return simT; },
  /** Fin de la suspension (s simulées), −1 si jamais suspendue. */
  get suspendedUntil(): number { return suspendedUntil; },
  /** Avance de `sec` secondes simulées par pas `dt`, puis un rendu. */
  advance(sec: number, dt = 1 / 30): void {
    for (let t = 0; t < sec - 1e-9; t += dt) step(dt);
    draw();
  },
  /** Place le temps simulé à `t` (sans physique ni fondu) et pose la caméra ; renvoie la pose. */
  seek(t: number): { p: number[]; tg: number[] } {
    simT = t; blend = null; wasSuspended = false; suspendedUntil = -1;
    step(0);
    return { p: camera.position.toArray(), tg: controls.target.toArray() };
  },
  /** Pose de la chorégraphie à `t` (fonction pure). */
  poseAt(t: number): { p: number[]; tg: number[] } { const q = poseAt(t); return { p: q.p.toArray(), tg: q.tg.toArray() }; },
  /** Interaction de l'utilisateur sur l'orbite : molette sur le canevas (même chemin que la souris). */
  wheel(deltaY = 120): void { renderer.domElement.dispatchEvent(new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true, clientX: 10, clientY: 10 })); },
  /** Rendu d'une frame (sans avancer le temps). */
  render(): void { draw(); },
  /** Valeurs des curseurs (valeur et affichage). */
  sliders(): { id: string; value: number; text: string }[] {
    return sliders.map((s) => ({ id: s.id, value: s.value(), text: (document.getElementById(`v-${s.id}`) as HTMLOutputElement).textContent ?? '' }));
  },
  /** Modèles de bouteille disponibles. */
  models: BOTTLE_MODELS,
  /**
   * Géométrie d'un modèle (test T85), en mètres : profil (rayon sur l'axe aux deux bouts), haut du verre, capsule (bas et
   * haut), remplissage, et rayon minimal sur la hauteur de l'étiquette rapporté au rayon maximal.
   */
  bottleInfo(m: BottleModel) {
    const b = createBottle({ scale: 4, model: m });
    b.cap.computeBoundingBox();
    const box = b.cap.boundingBox!, prof = b.profile;
    const rmax = Math.max(...prof.map((p) => p.x));
    const top = b.labelBottom + 0.15;
    const onLabel = prof.filter((p) => p.y >= b.labelBottom && p.y <= top).map((p) => p.x);
    const info = {
      modele: m, hauteur: b.height, axeBas: prof[0]!.x, axeHaut: prof[prof.length - 1]!.x, verreHaut: Math.max(...prof.map((p) => p.y)),
      capBas: box.min.y, capHaut: box.max.y, remplissage: b.liquid.fillHeight, etiquetteBas: b.labelBottom,
      etiquette: +(Math.min(...onLabel) / rmax).toFixed(4),
    };
    b.glass.dispose(); b.cap.dispose();
    return info;
  },
  /** État du panneau (curseurs, lumière, plaque, affichage de la surface). */
  state(): typeof S { return { ...S }; },
  /** Plaque (attend le chargement des textures). */
  async setPlate(id: PlateId): Promise<void> { S.plate = id; plateSel.value = id; await applyPlate(id); },
  /** Étiquette en calques : calques en cours (copies), remplacement, choix, point du verre sous un point de l'écran. */
  label: {
    get layers(): Layer[] { return layers.map((l) => ({ ...l })); },
    set(next: unknown[]): void { layers = next.map(sanitizeLayer).filter((l): l is Layer => l !== null); commit(); selectLayer(null); },
    select(id: string | null): void { selectLayer(id); },
    surfaceAt,
  },
  /** Panneau Moteur : ouverture et relecture des valeurs (tests). */
  engine: { show: showEngine, refresh: () => engine.refresh(), get panel() { return engine.panel; } },
  /** Mode caméra avec l'objectif `id`, son ouverture (diaphragmes depuis la pleine ouverture) et le cadrage ; null = vue par défaut. */
  async setLens(id: string | null, stops = 0, keepFraming = true): Promise<void> {
    if (id) S.lens = id;
    S.stops = stops; S.keepFraming = keepFraming;
    lensSel.value = S.lens; frameChk.checked = keepFraming;
    setCameraMode(id !== null);
    step(0);
    await bs.image.prepare();
  },
  /** Mise au point au clic en (x, y) de l'image (0..1, y vers le bas) ; renvoie vrai si une surface est visée. */
  focusAt(x: number, y: number): boolean { return focusAt(x, y); },
  /** Mise au point sur la cible de l'orbite. */
  clearFocus(): void { focusPoint = null; },
  /** Point net (scène) ou null. */
  get focusPoint(): number[] | null { return focusPoint?.toArray() ?? null; },
  /** Objectif en place (réglages et valeurs de la dernière frame) et profils disponibles. */
  lens: LENS,
  lenses: LENSES,
  /** Objet du lab montré à la place de la bouteille (?objet=…), null pour une bouteille ; objets disponibles. */
  object: bs.object?.id ?? null,
  objects: STUDIO_OBJECTS,
  /** Débouchage : `immediate` saute le plan de caméra (le bouchon part tout de suite). */
  pop(immediate = true): void { requestPop(immediate); },
  /** Boisson du débouchage (rebouche la bouteille). */
  setDrink(d: Drink): void { selectDrink(d); },
  recork(): void { recork(); },
  /** État de la mousse (paquets en vol, sur le verre, au sol ; milieu ; bouchon). */
  foam() { return bs.foam.stats(); },
  /** Filtre polarisant (tests). */
  polarizer,
  /** Dimensions du tampon de rendu. */
  drawing(): [number, number] { const v = renderer.getDrawingBufferSize(new Vector2()); return [v.x, v.y]; },
};
(window as unknown as { __studio: typeof ctx }).__studio = ctx;
