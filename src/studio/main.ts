// Page Studio (C18) : la bouteille givrée en plein écran, un panneau « LIVE STUDIO » (givre, CO₂, rétroéclairage) et une
// chorégraphie de caméra en boucle de 30 s. Tout le rendu vient de src/studio/assemble.ts (scène partagée avec le banc).
// Temps simulé : la page avance sur `simT` (secondes simulées). En direct, simT suit le temps réel (dt borné) ; les
// tests et la capture vidéo appellent `advance` (pas fixes, sans horloge murale), ce qui rend les résultats reproductibles.
import {
  WebGPURenderer, Scene, PerspectiveCamera, Color, Vector2, Vector3, Raycaster, ACESFilmicToneMapping, AgXToneMapping, NeutralToneMapping, type ToneMapping, MeshBasicNodeMaterial, type Object3D,
} from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  buildBottleScene, shadowCausticsMemory, STUDIO_DEFAULTS, STUDIO_DEFAULTS_C18, STUDIO_REFLETS_NETS, type BottleScene, type StudioSettings,
} from './assemble.js';
import { BOTTLE_MODELS, createBottle, type BottleModel } from './bottle.js';
import { PLATES, plateLook, type PlateId } from './plates.js';
import { mountEnginePanel, mountLensPanel } from './engine.js';
import { createPathTracer, PT_STATUS_LABEL, type PathTracer } from './pathtracer.js';
import { createThreeGpuTracer } from './threeGpuTracer.js';
import { Panel } from '../lab/ui.js';
import { applyReference, listReferences, loadReference, mountReferencePanel, referenceBottle, referenceCamera, referenceSettings } from './reference.js';
import { DRINKS, DRINK_IDS, type Drink } from './foam.js';
import {
  FONTS, layerId, newLayer, registerFont, sanitizeLayer, wrapDeg, type Finish, type Layer, type LayerKind,
} from './layers.js';
import { LENSES } from '../render/lens.js';
import { createFreeCamera, FREE_CAMERA_HELP } from '../render/freeCamera.js';
import { STUDIO_OBJECTS, createStudioObject, type StudioObject, type StudioObjectId } from './objects.js';
import { FRUIT_DEFAULTS } from './fruits.js';
import { burleyCdf, burleyInverseCdf, burleyProfile, burleyTransmittance } from '../render/subsurface.js';
import { DECORS, decorDef, type DecorId } from './decor.js';
import { exportSceneEXR, downloadEXR, type EXRCompression } from '../render/exportEXR.js';
import { DynamicResolution } from '../render/dynamicResolution.js';
import { ObjectManipulation } from './manipulation.js';
import { StudioLightmap, LIGHTMAP_QUALITY, type LightmapQuality } from './lightmap.js';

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
// Fruits : une cible de plus dans la passe de scène (diffusion sous la surface), au-delà des 32 octets par défaut.
const fruitLimits: Record<string, number> = qs.get('objet')?.startsWith('fruit-') && ((await navigator.gpu?.requestAdapter())?.limits.maxColorAttachmentBytesPerSample ?? 0) >= 40
  ? { maxColorAttachmentBytesPerSample: 40 } : {};
const renderer = new WebGPURenderer({ antialias: false, trackTimestamp: !qs.has('nots'), requiredLimits: fruitLimits.maxColorAttachmentBytesPerSample ? fruitLimits : undefined });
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
const base4: StudioSettings = qModel && BOTTLE_MODELS.includes(qModel) ? { ...base3, model: qModel } : base3;
// ?decor=… : décor (src/studio/decor.ts) ; chacun (sauf « studio ») apporte son soleil, bas et de devant (caustiques sur le mur).
const qDecor = qs.get('decor');
const decor: DecorId = DECORS.some((d) => d.id === qDecor) ? (qDecor as DecorId) : 'studio';
// ?ombres=haute : ombres et caustiques en haute définition (volet Graphismes) ; tailles des cartes fixées à la construction.
const SHADOWS_HQ = qs.get('ombres') === 'haute';
const decorSun = decorDef(decor).sun;
const settings: StudioSettings = decorSun ? { ...base4, sun: { ...decorSun } } : base4;
// ?objet=… : objet du lab à la place de la bouteille (catégorie « Objets du lab », src/studio/objects.ts).
const qObject = qs.get('objet') as StudioObjectId | null;
const DRAGON_URL = (document.querySelector('meta[name="dragon-url"]') as HTMLMetaElement | null)?.content ?? 'dragon.bin';
let object: StudioObject | null = null;
if (qObject && STUDIO_OBJECTS.some((o) => o.id === qObject)) {
  try { object = await createStudioObject(qObject, DRAGON_URL); } catch (e) { console.warn(`Objet « ${qObject} » indisponible : ${(e as Error).message}`); }
}
// ?reference=… : référence réelle (C23, src/studio/reference.ts ; fiches et photos dans assets/references/, hors dépôt) :
// bouteille relevée sur la photo, étiquette, boisson, fond et prise de vue, photo à côté du rendu.
const reference = qs.has('reference') && !object ? await loadReference(qs.get('reference')!) : null;
const bs: BottleScene = buildBottleScene(renderer, scene, camera, {
  ssr: !qs.has('nossr'), pedestalMirror: qs.get('miroir') !== '0', settings: reference ? referenceSettings(settings, reference) : settings, object, decor,
  // ?gi=1 / 0 : lumière indirecte en espace écran ; ?contact=1 / 0 : ombres de contact du soleil (actives pour les fruits).
  ...(qs.has('gi') ? { gi: qs.get('gi') !== '0' } : {}), ...(qs.has('contact') ? { contactShadows: qs.get('contact') !== '0' } : {}),
  highQuality: SHADOWS_HQ,
  bottle: reference ? referenceBottle(reference) ?? undefined : undefined,
});
// Construct before asynchronous panel setup: the existing pop-button timer can run during asset loading.
const manipulation = new ObjectManipulation(bs, scene, camera, renderer.domElement, controls, suspend,
  () => !object?.fruit && !pt.active && !exrBusy && !S.free);
/** Haut de l'objet au-dessus du socle, capot compris (tour de la chorégraphie). */
const objectHeight = object
  ? object.height ?? Math.max(...[object.geometry, object.cap?.geometry].filter((g) => !!g).map((g) => (g!.computeBoundingBox(), g!.boundingBox!.max.y))) + object.y
  : 1;
/**
 * Parfum et objet du lab : à température ambiante, ni buée ni givre tant que l'interrupteur du givre est coupé (sans
 * buée, ni gouttes ni coulures, donc pas de flaque au pied). L'objet du lab n'a pas d'interrupteur : toujours sec.
 */
const ROOM_TEMP = ['parfums', 'objets', 'lunettes', 'fruits'].includes(STUDIO_OBJECTS.find((o) => o.id === object?.id)?.category ?? '');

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
/** Givre à l'ouverture : coupé (l'interrupteur de la bande le rétablit) ; ?c18 garde le givre de master (avant/après). */
const FROST_DEFAULT = qs.has('c18') ? settings.frost : 0;
/** Résolution de rendu : part de la résolution native (densité de l'écran bornée à 2). */
const NATIVE_DPR = Math.min(window.devicePixelRatio, 2);
const S = {
  frost: num('givre', FROST_DEFAULT, 0, 1), res: num('res', 1, 0, 1), co2: num('co2', settings.co2, 0, 1), backlight: num('retro', settings.backlight, 0, 2),
  // Fruits : ambiance et soleil baissés, le contre-jour et la lumière qui traverse les fruits portent l'image.
  light: num('lum', object?.fruit ? 0.6 : 1, 0, 2), azimuth: num('dir', settings.sun.az, -180, 180), warmth: num('teinte', 0, -1, 1), ambient: num('amb', object?.fruit ? 0.55 : 1, 0, 2),
  fog: qs.get('buee') !== '0', drops: qs.get('gouttes') !== '0',
  /** Taille des gouttes (échelle `scale` de la surface mouillée) : curseur de la bande et du panneau Moteur. */
  dropScale: num('gouttes-taille', settings.wet.scale, 0.5, 6),
  /** Plateau tournant : socle et objet tournent autour de l'axe vertical (tours par minute, 0 = arrêté). */
  turn: num('tournant', 0, 0, 30),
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
  /** Fonte des glaçons du bac (canettes), 0 = sortis du congélateur ; au fil du temps (interrupteur du curseur). */
  melt: num('fonte', 0, 0, 1), meltAuto: qs.get('fondre') === '1',
  /** Affichage en fil de fer (menu du compteur d'images). */
  wire: qs.get('filaire') === '1',
};
// Étiquette en calques (src/studio/layers.ts) : gardée dans ce navigateur (calques, images, polices importées), trop
// lourde pour l'adresse. ?marque=… remplace le texte du calque « marque » de l'étiquette d'origine.
const LABEL_KEY = 'studio.etiquette.calques';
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
  ['givre', () => String(S.frost), String(FROST_DEFAULT)], ['res', () => String(S.res), '1'], ['co2', () => String(S.co2), String(settings.co2)],
  ['retro', () => String(S.backlight), String(settings.backlight)], ['lum', () => String(S.light), '1'],
  ['dir', () => String(S.azimuth), String(settings.sun.az)], ['teinte', () => String(S.warmth), '0'], ['amb', () => String(S.ambient), '1'],
  ['buee', () => (S.fog ? '1' : '0'), '1'], ['gouttes', () => (S.drops ? '1' : '0'), '1'],
  ['gouttes-taille', () => String(S.dropScale), String(settings.wet.scale)], ['tournant', () => String(S.turn), '0'], ['plaque', () => S.plate, defaultPlate],
  ['cam', () => (S.camera ? '1' : ''), ''], ['vue', () => (S.free ? 'libre' : ''), ''], ['objectif', () => S.lens, DEFAULT_LENS],
  ['diaph', () => String(S.stops), '0'], ['cadrage', () => (S.keepFraming ? '1' : '0'), '1'],
  ['fonte', () => String(Math.round(S.melt * 1000) / 1000), '0'], ['fondre', () => (S.meltAuto ? '1' : '0'), '0'],
  ['filaire', () => (S.wire ? '1' : '0'), '0'],
];
function saveState(): void {
  const q = new URLSearchParams(location.search);
  for (const [k, get, def] of URL_KEYS) { const v = get(); if (v === def) q.delete(k); else q.set(k, v); }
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
  const ratio = NATIVE_DPR * (resAuto() || bs.image.upscalingActive ? 1 : S.res);
  if (renderer.getPixelRatio() !== ratio) renderer.setPixelRatio(ratio);
}
/** Applique S.res. Peut reconstruire le graphe d'image : l'appelant attend `bs.image.prepare()` avant de s'y fier. */
function applyResolution(): void {
  bs.image.setUpscaling(S.res < 1);
  if (resAuto()) dynRes.reset();
  bs.image.setRenderScale(resAuto() ? dynRes.scale : S.res);
  syncPixelRatio();
}
applyResolution();
bs.setCO2(S.co2);
bs.wet.params.scale = S.dropScale;
bs.setIceMelt(S.melt);
bs.setBacklight(S.backlight);
bs.setLight({ intensity: S.light, azimuth: S.azimuth, warmth: S.warmth });
bs.setAmbient(S.ambient);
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
controls.addEventListener('start', suspend);

/** Enveloppe de l'apparition du givre (0 → 1 en FROST_RAMP_S, lissée). */
function rampK(): number {
  const k = Math.min(1, Math.max(0, simT / FROST_RAMP_S));
  return k * k * (3 - 2 * k);
}

/** Pose de la chorégraphie, ou pose de l'utilisateur pendant une suspension (fondu à la reprise). */
function followCamera(): void {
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

/** Un pas de temps simulé : givre, caméra, objectif, surface mouillée, flaque, bulles, mise au point. */
function step(dt: number, liquidDt = dt): void {
  simT += dt;
  // Tiroir de l'étiquette ouvert : la chorégraphie reste suspendue (la bouteille ne tourne pas sous le pointeur).
  // Caméra libre : de même, la chorégraphie ne reprend la main qu'au retour à l'orbite (premier pas : pose de départ).
  if (!labelOpts.hidden || (S.free && simT > 0) || manipulation.enabled) suspend();
  if (popDueAt >= 0 && simT >= popDueAt) { popDueAt = -1; bs.pop(); }
  if (autoPopAt >= 0 && simT >= autoPopAt) { autoPopAt = -1; requestPop(); }
  const e = rampK();
  bs.setFrost(S.frost * e);
  bs.setFog(ROOM_TEMP && S.frost <= 0 ? 0 : settings.fog * e);
  meltStep(dt);
  undoDolly();
  followCamera();
  // Caméra libre : OrbitControls bornerait la distance et l'angle (sous la cible, la caméra sauterait).
  if (S.free) camera.lookAt(controls.target); else controls.update();
  applyLens(dt);
  bs.simulate(dt, camera, renderer.domElement.height);
  manipulation.update(liquidDt);
  if (manipulation.enabled) paintHandlingState();
  // Plateau tournant : objet et socle autour de l'axe vertical (vélocité par objet : flou de mouvement, TRAA). La
  // carte d'ombre suit ; caustiques et captures du verre suivent par leurs traqueurs. Arrêté pendant la manipulation.
  if (S.turn > 0 && !manipulation.enabled) {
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

function draw(): void { syncPixelRatio(); lightmap.tick(); if (S.wire) drawWire(); else bs.render(scene, camera); drawOutline(); }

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
function paintPop(): void {
  if (manipulation.enabled) { popBtn.textContent = manipulation.opened ? 'Reboucher' : 'Déboucher'; popBtn.disabled = false; return; }
  const open = bs.foam.isPopped || popDueAt >= 0;
  popBtn.textContent = open ? 'Reboucher' : 'Déboucher';
  popBtn.disabled = popDueAt >= 0;
}
function requestPop(immediate = false): void {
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
popBtn.addEventListener('click', () => { if (manipulation.enabled) { manipulation.toggleOpen(); paintHandlingState(); } else if (bs.foam.isPopped) recork(); else requestPop(); });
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
const sliders: Slider[] = [
  { id: 'frost', value: () => S.frost, set: (v) => { S.frost = v; if (v > 0) frostLast = v; paintFrostSwitch(); },
    fmt: (v) => (v > 0 ? `${Math.round(v * 100)} %` : 'coupé') },
  { id: 'co2', value: () => S.co2, set: (v) => { S.co2 = v; bs.setCO2(v); }, fmt: (v) => `${Math.round(v * 100)} %` },
  { id: 'drops', value: () => S.dropScale, set: (v) => { S.dropScale = v; bs.wet.params.scale = v; if (bs.wet.idle) bs.wet.update(0); },
    fmt: (v) => `×${v.toFixed(2)}` },
  { id: 'turn', value: () => S.turn, set: (v) => { S.turn = v; }, fmt: (v) => (v > 0 ? `${String(v).replace('.', ',')} tr/min` : 'arrêté') },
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

// Interrupteur du givre : coupé, le curseur est à 0 ; rallumé, il reprend la dernière valeur réglée (40 % sans réglage).
function paintFrostSwitch(): void {
  frostSw.checked = S.frost > 0;
  frostSw.closest('.ctl')!.classList.toggle('off', S.frost <= 0);
}
frostSw.addEventListener('change', () => { setSlider('frost', frostSw.checked ? frostLast : 0); saveState(); });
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
  studio: 'Soda, capsule couronne', c9: 'Soda d’origine (C9)', bordelaise: 'Bordelaise', alsacienne: 'Alsacienne',
  bourguignonne: 'Bourguignonne', champenoise: 'Champenoise',
};
const more = document.getElementById('more') as HTMLButtonElement;
const opts = document.getElementById('opts') as HTMLElement;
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
 * Tiroirs à gauche : un seul ouvert à la fois, à la même place. Objet et Étiquette (barre du bas), Appareil photo et Scène
 * (barre de vue, en haut).
 */
const DRAWERS: [HTMLButtonElement, HTMLElement][] = [[more, opts], [labelBtn, labelOpts], [camBtn, camOpts], [sceneBtn, sceneOpts]];
/** Ouvre le tiroir `el` et ferme les autres (null : tous fermés). */
function openDrawer(el: HTMLElement | null): void {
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
lightBtn.addEventListener('click', () => showLight(lightOpts.hidden));
/** Ambiances : réglages complets de la lumière, la première étant celle de la page (décor compris). */
const MOODS: { id: string; label: string; v: { light: number; azimuth: number; warmth: number; ambient: number; backlight: number } }[] = [
  { id: 'studio', label: 'Studio', v: { light: 1, azimuth: settings.sun.az, warmth: 0, ambient: 1, backlight: settings.backlight } },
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
    for (const [k, v] of Object.entries(m.v)) setSlider(k, v);
    saveState(); paintMoods();
    if (!engineEl.hidden) engine.refresh();
  });
  moodEl.append(b);
  return b;
});
/** L'ambiance dont tous les réglages sont ceux en cours est marquée. */
function paintMoods(): void {
  MOODS.forEach((m, i) => {
    const on = Object.entries(m.v).every(([k, v]) => Math.abs((S as unknown as Record<string, number>)[k]! - v) < 1e-3);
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
function paintCameraMode(): void {
  camSw.checked = S.camera;
  camBody.hidden = !S.camera;
  camBtn.setAttribute('aria-pressed', String(S.camera));
  if (S.camera) lensPanel.refresh();
}
function setCameraMode(on: boolean): void {
  S.camera = on;
  selectLens(); repaintFstop(); saveState();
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
const catSel = document.getElementById('o-cat') as HTMLSelectElement;
const CATEGORIES = [['bouteilles', 'Bouteilles'], ['bieres', 'Bières'], ['canettes', 'Canettes'], ['parfums', 'Parfums'], ['lunettes', 'Lunettes'], ['fruits', 'Fruits'], ['objets', 'Objets du lab']] as const;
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
  location.search = q.toString();
}
catSel.addEventListener('change', () => reloadWith(STUDIO_OBJECTS.find((o) => o.category === catSel.value)?.id ?? null, null));
modelSel.addEventListener('change', () => (bs.object ? reloadWith(modelSel.value, null) : reloadWith(null, modelSel.value)));
if (bs.object) {
  // Objet ou verre à bière : ni débouchage, ni étiquette. CO₂ : seulement pour un contenu à bulles (bière).
  if (!bs.object.medium?.bubbles) (document.getElementById('c-co2') as HTMLElement).closest<HTMLElement>('.ctl')!.style.display = 'none';
  popBtn.hidden = true;
  labelBtn.hidden = true;
}
// Glaçons (canette dans le bac) : curseur de fonte, à la place du CO₂.
if (bs.hasIce) (document.getElementById('g-melt') as HTMLElement).style.display = '';
// Givre : sur ce qui sort du frigo (bouteilles, bières, canettes). Parfum : coupé par défaut (un flacon ne sort pas du
// frigo), mais l'interrupteur reste là pour l'allumer (?givre=… le garde). Objet du lab : ni givre ni CO₂, la bande
// n'a plus de curseur.
if (category === 'objets' || category === 'lunettes' || category === 'fruits') {
  S.frost = 0;
  frostSw.closest<HTMLElement>('.ctl')!.style.display = 'none';
  (document.querySelector('.live .ctls') as HTMLElement).style.display = 'none';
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
/** Vignettes des décors : fond et socle, en dégradé. */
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
  soiefluide: 'repeating-linear-gradient(95deg, #cdb3a8 0 6%, #f6e9e2 10%, #d9c1b6 15%)',
  travertin: 'repeating-linear-gradient(0deg, rgba(110,90,64,.18) 0 2px, transparent 2px 7px), linear-gradient(#e2d2b4, #c9b48f)',
  eau: 'linear-gradient(#1b2226, #3c3428 45%, #05080a 55%, #1c2023)',
  salle: 'radial-gradient(ellipse 22% 30% at 50% 32%, #ffd89a, transparent 70%), linear-gradient(transparent 58%, #2a1c0b 58%, #120c05), linear-gradient(90deg, #6e4e22, #c99a48 20%, #efe7d8 24%, #b8893f 28%, #6e4e22 50%, #b8893f 72%, #efe7d8 76%, #c99a48 80%, #6e4e22)',
  bokeh: 'radial-gradient(circle at 26% 36%, #defcff 0 2%, transparent 5%), radial-gradient(circle at 74% 58%, #b6dadd 0 5%, transparent 10%), repeating-linear-gradient(165deg, #080f12 0 18%, #5d7d80 24%, #17272a 30%)',
  petale: 'radial-gradient(ellipse 30% 60% at 45% 50%, #f3eee6 60%, #e3b45a 64%, transparent 68%), radial-gradient(circle at 50% 40%, #6b4a22, #070605 70%)',
};
picker(decorSel, 'p-decor', (id) => { const s = document.createElement('span'); s.className = 'thumb'; s.style.background = DECOR_THUMB[id as DecorId]; return s; });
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
// Fruits : diffusion, translucidité et contre-jour, sans recompilation (uniforms). État dans l'adresse.
const fruitGrp = document.getElementById('g-fruit') as HTMLElement;
const fruit = bs.object?.fruit ?? null;
fruitGrp.hidden = !fruit;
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
/** Finitions du menu : finition de l'encre et, pour les métaux, teinte imposée. */
const FINISH_MENU: { value: string; label: string; finish: Finish; color?: string }[] = [
  { value: 'mat', label: 'Mat', finish: 'mat' }, { value: 'brillant', label: 'Brillant', finish: 'brillant' },
  { value: 'fluo', label: 'Fluo', finish: 'fluo' },
  { value: 'or', label: 'Dorure or', finish: 'metal', color: '#d9ad3c' }, { value: 'argent', label: 'Dorure argent', finish: 'metal', color: '#cfd3d8' },
  { value: 'cuivre', label: 'Dorure cuivre', finish: 'metal', color: '#c97a4b' }, { value: 'metal', label: 'Métal (couleur libre)', finish: 'metal' },
  { value: 'irise', label: 'Irisé', finish: 'irise' }, { value: 'holo', label: 'Holographique', finish: 'holo' },
];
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
function commit(): void { bs.setLabelLayers(layers); saveLayers(); }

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
  id: string; label: string; min: number; max: number; step: number; kinds: LayerKind[]; host: 'l-look' | 'l-place';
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
  if (l.finish === 'metal') finishSel.value = FINISH_MENU.find((f) => f.color === l.color)?.value ?? 'metal';
}));
finishSel.addEventListener('change', () => editLayer((l) => {
  const f = FINISH_MENU.find((x) => x.value === finishSel.value)!;
  l.finish = f.finish;
  if (f.color) l.color = f.color;
  // Fluo sur une encre blanche : vert fluo par défaut (le blanc ne peut pas être fluorescent).
  if (f.finish === 'fluo' && l.color === '#ffffff') l.color = '#5bff3c';
  colorIn.value = l.color;
}));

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
engineBtn.addEventListener('click', () => showEngine(engineEl.hidden));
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
 * Étages de chaque préréglage ; l'objectif (mode caméra) n'en dépend pas. « Élevé » : les réglages d'origine de la page.
 * Sans réflexions d'écran possibles, les préréglages s'en passent.
 */
function qualityFlags(q: Quality): Omit<Required<typeof ORIGIN_FLAGS>, 'lens' | 'lensDirt' | 'gi' | 'contactShadows'> {
  const ssr = ssrState.ok;
  switch (q) {
    case 'rapide': return { traa: true, ssr: false, coatSSR: false, dof: false, bloom: false, motionBlur: false, chroma: false };
    case 'equilibre': return { traa: true, ssr, coatSSR: false, dof: false, bloom: true, motionBlur: false, chroma: false };
    case 'eleve': return { traa: ORIGIN_FLAGS.traa, ssr: ORIGIN_FLAGS.ssr && ssr, coatSSR: ORIGIN_FLAGS.coatSSR && ssr, dof: ORIGIN_FLAGS.dof,
      bloom: ORIGIN_FLAGS.bloom, motionBlur: ORIGIN_FLAGS.motionBlur, chroma: ORIGIN_FLAGS.chroma };
    case 'cinema': return { traa: true, ssr, coatSSR: ssr, dof: true, bloom: true, motionBlur: true, chroma: true };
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
// Moteur de rendu : temps réel (WebGPU), ou lancer de rayons (Mutracer, src/studio/pathtracer.ts ; three-gpu-pathtracer,
// src/studio/threeGpuTracer.ts), chargé au premier choix.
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
const ptContext = {
  bs, renderer, scene, camera, controls: ptControls, host, envBoxes: settings.envBoxes,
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
const lightmap = new StudioLightmap(renderer, bs, () => { quick.refreshAll(); });
const ptSec = quick.section('Moteur de rendu', 'Lightmap ajoute les rebonds du décor au temps réel. Le verre, les reflets et les caustiques restent actifs. Mutracer et Three GPU calculent une image finale.');
quick.segmented(ptSec, 'Moteur', [{ value: 'temps-reel', label: 'Temps réel' }, { value: 'lightmap', label: 'Lightmap' }, { value: 'mutracer', label: 'Mutracer' }, { value: 'three-gpu', label: 'Three GPU' }] as const,
  () => (pt.active ? (pt === threeGpu ? 'three-gpu' : 'mutracer') : lightmap.active ? 'lightmap' : 'temps-reel'), (v) => {
    if (exrBusy) return;
    void selectRenderer(v);
  });
let rendererChoice = 0;
async function selectRenderer(mode: 'temps-reel' | 'lightmap' | 'mutracer' | 'three-gpu'): Promise<void> {
  const choice = ++rendererChoice;
  suspend();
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
quick.readout(ptSec, 'État', () => (pt.status === 'error' && pt.error ? `erreur : ${pt.error}` : PT_STATUS_LABEL[pt.status]));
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
quick.segmented(ptCalc, 'Rebonds', [4, 8, 12].map((v) => ({ value: v, label: String(v) })), () => pt.bounces, (v) => { pt.bounces = v; });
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
  const on = pt.active;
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
quick.readout(qSec, 'Image calculée', () => {
  const d = renderer.getDrawingBufferSize(new Vector2());
  if (!IMG.upscalingActive) return `${d.x} × ${d.y} px`;
  const k = IMG.renderScale;
  return `${Math.floor(d.x * k)} × ${Math.floor(d.y * k)} → ${d.x} × ${d.y} px${resAuto() ? ` (auto, ${Math.round(k * 100)} %)` : ''}`;
});
quick.readout(qSec, 'Mise à l’échelle', () => (IMG.upscalingActive ? 'suréchantillonnage temporel (TAAU)'
  : S.res < 1 ? (resAuto() ? 'inactive sans anticrénelage temporel' : 'canevas réduit (anticrénelage temporel coupé)') : 'aucune'));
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
quick.readout(qSec, 'Mémoire des ombres et caustiques', () => `≈ ${Math.round(shadowCausticsMemory(SHADOWS_HQ) / 2 ** 20)} Mo`);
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
const fpsCount = { n: 0, t0: performance.now() };
/** Une image dessinée en direct : moyenne sur 0,5 s (images par seconde, durée d'une image). */
function countFrame(now: number): void {
  fpsCount.n++;
  const span = now - fpsCount.t0;
  if (span < 500) return;
  const fps = (fpsCount.n * 1000) / span;
  fpsVal.textContent = String(Math.round(fps));
  fpsMs.textContent = `${(1000 / fps).toFixed(1)} ms`;
  fpsEl.dataset.level = fps >= 50 ? 'ok' : fps >= 28 ? 'mid' : 'low';
  fpsCount.n = 0; fpsCount.t0 = now;
}
// Clic sur le compteur : menu des options d'affichage (fil de fer). Un clic ailleurs ou Échap le ferme.
const fpsMenu = document.getElementById('fps-menu') as HTMLElement;
const wireSw = document.getElementById('o-wire') as HTMLInputElement;
function showFpsMenu(open: boolean): void { fpsMenu.hidden = !open; fpsEl.setAttribute('aria-expanded', String(open)); }
fpsEl.addEventListener('click', () => showFpsMenu(fpsMenu.hidden));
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

// ---------------------------------------------------------------- manipulation directe
const handlingBtn = document.getElementById('manipulate-btn') as HTMLButtonElement;
const handlingHelp = document.getElementById('manipulate-help') as HTMLElement;
const handlingTilt = document.getElementById('manipulate-tilt') as HTMLButtonElement;
const handlingOpen = document.getElementById('manipulate-open') as HTMLButtonElement;
const handlingSound = document.getElementById('manipulate-sound') as HTMLButtonElement;
const handlingState = document.getElementById('manipulate-state') as HTMLOutputElement;
function paintHandlingState(): void {
  handlingOpen.hidden = !manipulation.canOpen;
  handlingSound.hidden = !manipulation.hasLiquid || !manipulation.canOpen;
  handlingOpen.textContent = manipulation.opened ? 'Fermer le récipient' : 'Ouvrir le récipient';
  const text = manipulation.hasLiquid
    ? `${manipulation.opened ? 'Récipient ouvert' : 'Récipient fermé'} · liquide restant : ${Math.round(manipulation.remaining * 100)} %`
    : 'Soulever et incliner l’objet';
  if (handlingState.textContent !== text) handlingState.textContent = text;
}
function setHandling(on: boolean): void {
  if (on && (pt.active || exrBusy)) return;
  if (on) { setFree(false); popDueAt = -1; popShotAt = -1; autoPopAt = -1; }
  manipulation.setEnabled(on);
  handlingBtn.setAttribute('aria-pressed', String(on)); handlingHelp.hidden = !on;
  paintHandlingState(); paintPop();
}
handlingBtn.addEventListener('click', () => setHandling(!manipulation.enabled));
handlingTilt.addEventListener('click', () => {
  manipulation.tiltMode = !manipulation.tiltMode;
  handlingTilt.setAttribute('aria-pressed', String(manipulation.tiltMode));
  handlingTilt.textContent = manipulation.tiltMode ? 'Geste : incliner' : 'Geste : soulever';
});
handlingOpen.addEventListener('click', () => { manipulation.toggleOpen(); paintHandlingState(); });
handlingSound.addEventListener('click', async () => {
  handlingSound.disabled = true;
  try {
    const on = await manipulation.toggleSound();
    handlingSound.setAttribute('aria-pressed', String(on));
    handlingSound.textContent = on ? 'Son : activé' : 'Son : désactivé';
  } catch {
    handlingSound.textContent = 'Son indisponible — réessayer';
  } finally { handlingSound.disabled = false; }
});
document.getElementById('manipulate-reset')!.addEventListener('click', () => { manipulation.reset(); paintHandlingState(); });
// Échap quitte la manipulation, sauf dans un champ texte ou s'il vient de fermer un volet ou un tiroir.
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || e.defaultPrevented || (e.target as HTMLElement).closest?.('input[type="text"], textarea')) return;
  if (manipulation.enabled) setHandling(false);
});
navSel.addEventListener('change', () => { if (S.free) setHandling(false); });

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
await bs.prepare();
boot.ready();
document.documentElement.dataset.ready = '1';

let last = performance.now();
function loop(): void {
  const now = performance.now(), frameMs = now - last, elapsed = Math.min(frameMs / 1000, 0.25), dt = Math.min(elapsed, 1 / 20);
  last = now;
  free.step(dt);
  if (pt.active || exrBusy) return;   // lancer de rayons / lecture HDR : scène figée
  step(dt, elapsed);
  draw();
  countFrame(now);
  regulate(frameMs);
}
// Résolution dynamique : le régulateur reçoit l'intervalle entre images et, une image sur trois, le temps de travail GPU
// de l'image (somme de ses passes, requêtes d'horodatage de three ; absent avec ?nots ou sans la fonction du GPU).
// Seulement en mode Auto, pipeline prêt, onglet visible.
let gpuSample: number | null = null, gpuPending = false, gpuSkip = 0;
function regulate(interval: number): void {
  if (!resAuto() || !IMG.upscalingActive || !IMG.ready || document.hidden || S.wire) return;
  if (!gpuPending && (renderer.backend as unknown as { trackTimestamp?: boolean }).trackTimestamp === true && ++gpuSkip >= 3) {
    gpuSkip = 0; gpuPending = true;
    (renderer as unknown as { resolveTimestampsAsync(type: string): Promise<number | undefined> }).resolveTimestampsAsync('render')
      .then((ms) => { if (typeof ms === 'number' && ms > 0) gpuSample = ms; gpuPending = false; }, () => { gpuPending = false; });
  }
  const g = gpuSample; gpuSample = null;
  const scale = dynRes.frame(interval, g);
  if (scale === null) return;
  IMG.setRenderScale(scale);
  if (!engineEl.hidden) quick.refreshAll();
}
if (!qs.has('noloop')) renderer.setAnimationLoop(loop);

// ============================================================================ API de test et capture (temps simulé)
const ctx = {
  renderer, scene, camera, controls, bs, shots: SHOTS, manipulation, lightmap, selectRenderer,
  /** Profil de Burley (tests de la diffusion sous la surface). */
  burley: { cdf: burleyCdf, inverseCdf: burleyInverseCdf, profile: burleyProfile, transmittance: burleyTransmittance },
  /** Lancer de rayons choisi (moteur de rendu du volet Graphismes). */
  get pt(): PathTracer { return pt; },
  captureEXR,
  /** Résolution de rendu : régulateur, et réglage comme depuis le volet (0 = automatique) ; à faire suivre de `bs.image.prepare()`. */
  dynRes,
  setResolution(v: number): void { S.res = v; applyResolution(); },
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
  /** Dimensions du tampon de rendu. */
  drawing(): [number, number] { const v = renderer.getDrawingBufferSize(new Vector2()); return [v.x, v.y]; },
};
(window as unknown as { __studio: typeof ctx }).__studio = ctx;
