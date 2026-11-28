// Banc « Cornell Box 2026 » (Jakub Boksanský, CC0) : une scène et des images de référence extérieures pour juger nos moteurs.
// Page à part du Studio, dont les moteurs sont liés à la bouteille : mêmes réglages (Mutracer, Three GPU), scène glTF intacte.
//
// Fichiers : assets/cornell-box-2026/, hors dépôt (97 Mo), récupérés par `node tools/fetch-cornell.mjs`.
//
// Ce que la page doit à la scène :
//   - l'environnement EXR est vu en miroir dans les images de référence, décalé de 11 texels (mesuré sur render_front.png :
//     à ce réglage, l'écart entre le pixel et sa valeur attendue tombe sous 0,1 niveau²) ;
//   - les quatre caméras de référence sont dans le glTF (camera_front…) ; les trois autres n'ont pas d'image ;
//   - la lampe est un cube émissif de 12 mm, 15 000 de luminance. Mutracer l'échantillonne comme une source. Three GPU non : il ne
//     la trouve qu'au hasard des rebonds, d'où six sources rectangulaires aux faces du cube (même géométrie, même luminance),
//     choix par défaut pour ce moteur. Le temps réel prend un point de même flux ;
//   - pas de coupe des lucioles par défaut, ni de filtre des reflets dans Three GPU : l'image de référence n'en a pas, et les
//     caustiques disparaissent avec le filtre (filterGlossyFactor, 1 par défaut).
import {
  ACESFilmicToneMapping, AgXToneMapping, Color, EquirectangularReflectionMapping, FloatType, Group, LinearToneMapping, Mesh, PCFSoftShadowMap, PerspectiveCamera, PointLight,
  RectAreaLight, ReinhardToneMapping, Scene, Vector3, WebGPURenderer, type BufferGeometry, type DataTexture, type MeshStandardMaterial, type Texture, type ToneMapping,
} from 'three/webgpu';
import { timestampOptions } from '../render/gpuFrameTime.js';
import { loadMutracer } from '../studio/loadMutracer.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { EXRLoader } from 'three/addons/loaders/EXRLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const ASSETS = '/assets/cornell-box-2026/';
const GLTF_FILE = `${ASSETS}Cornell_Box_2026_Slatted_Pendant.gltf`;
const ENV_FILE = `${ASSETS}Cornell_Striped_Studio_4K.exr`;
/** Décalage de l'environnement après miroir (texels, carte de 4096 de large), mesuré sur render_front.png. */
const ENV_SHIFT = 11;
const EMITTER = 'Pendant_Compact_Emitter';
/** Rebonds opaques → événements du chemin de Three GPU : le budget de Mutracer (voir threeGpuTracer.ts). */
const pathEvents = (bounces: number): number => Math.min(bounces * 3, 20);

type EngineId = 'mutracer' | 'three-gpu' | 'temps-reel';
type LampId = 'maillage' | 'sources';
type ToneId = 'linear' | 'agx' | 'aces' | 'reinhard';

const ENGINES: readonly { id: EngineId; label: string }[] = [
  { id: 'mutracer', label: 'Mutracer' }, { id: 'three-gpu', label: 'Three GPU' }, { id: 'temps-reel', label: 'Three temps réel' },
];
const LAMPS: readonly { id: LampId; label: string }[] = [{ id: 'maillage', label: 'Cube émissif' }, { id: 'sources', label: 'Six sources' }];
const CAMERAS: readonly { id: string; node: string; label: string; ref?: string }[] = [
  { id: 'front', node: 'camera_front', label: 'Face', ref: 'render_front.png' },
  { id: 'wide', node: 'camera_wide', label: 'Large', ref: 'render_wide.png' },
  { id: 'caustics', node: 'camera_caustics', label: 'Caustiques', ref: 'render_caustics.png' },
  { id: 'detail', node: 'camera_detail', label: 'Détail', ref: 'render_detail.png' },
  { id: 'concept', node: 'Concept_Camera', label: 'Concept' },
  { id: 'glaze', node: 'Glaze_Detail_Camera', label: 'Céramique' },
  { id: 'pendant', node: 'Pendant_Detail_Camera', label: 'Suspension' },
];
/** Multiples de 8 : Mutracer arrondit sa définition au-dessus (540 lignes en donneraient 544). */
const DEFINITIONS = [360, 720, 1080] as const;
const TONES: readonly { id: ToneId; label: string; three: ToneMapping }[] = [
  { id: 'linear', label: 'Linéaire', three: LinearToneMapping }, { id: 'agx', label: 'AgX', three: AgXToneMapping },
  { id: 'aces', label: 'ACES', three: ACESFilmicToneMapping }, { id: 'reinhard', label: 'Reinhard', three: ReinhardToneMapping },
];

interface Options {
  engine: EngineId; camera: string; lamp: LampId; definition: number; spp: number; bounces: number; tone: ToneId; exposure: number;
  /** Coupe de la radiance par échantillon (0 : aucune). */
  clamp: number;
}

/** Moteur en cours : image dans son propre canevas, réglages de l'image appliqués en continu. */
interface Session {
  readonly samples: number;
  readonly status: string;
  capture(): Promise<Blob | null>;
  /** La caméra a changé (Mutracer la suit seul). */
  cameraMoved(): void;
  applyTone(): void;
  dispose(): void;
}

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const frame = $<HTMLDivElement>('frame'), ref = $<HTMLImageElement>('ref'), statusEl = $<HTMLDivElement>('status');

const query = new URLSearchParams(location.search);
const pick = <T extends string>(key: string, allowed: readonly T[], fallback: T): T => {
  const v = query.get(key) as T | null;
  return v !== null && allowed.includes(v) ? v : fallback;
};
const num = (key: string, fallback: number, min: number, max: number): number => {
  const v = Number(query.get(key));
  return query.has(key) && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
};
const engineDefault = pick('moteur', ENGINES.map((e) => e.id), 'mutracer');
const opt: Options = {
  engine: engineDefault,
  camera: pick('camera', CAMERAS.map((c) => c.id), 'front'),
  lamp: pick('lampe', LAMPS.map((l) => l.id), engineDefault === 'mutracer' ? 'maillage' : 'sources'),
  definition: num('hauteur', 720, 180, 2160),
  spp: num('spp', 512, 1, 65536),
  bounces: num('rebonds', 12, 1, 64),
  tone: pick('tons', TONES.map((t) => t.id), 'agx'),
  exposure: num('expo', 1, 0.05, 8),
  clamp: num('coupe', 0, 0, 1e6),
};

const size = (): { w: number; h: number } => ({ w: Math.round(opt.definition * 16 / 9), h: opt.definition });

// ---------------------------------------------------------------- Scène

const scene = new Scene();
const camera = new PerspectiveCamera(45, 16 / 9, 0.01, 100);
const controls = new OrbitControls(camera, frame);
const views = new Map<string, { position: Vector3; target: Vector3; fov: number }>();
const lamp = new PointLight(0xffffff, 0, 0, 2);
const faces = new Group();
let emitter: Mesh | null = null;
let env: DataTexture | null = null;

/** Miroir de l'environnement, recalé sur les images de référence (voir l'en-tête). */
function alignEnvironment(t: DataTexture): void {
  const { width: w, height: h } = t.image, src = t.image.data as Float32Array, ch = src.length / (w * h), out = new Float32Array(src.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const from = (y * w + ((2 * w - 1 - x - ENV_SHIFT) % w)) * ch, to = (y * w + x) * ch;
      for (let c = 0; c < ch; c++) out[to + c] = src[from + c]!;
    }
  }
  t.image.data = out;
  t.needsUpdate = true;
}

/** Aire de la surface d'un maillage (m²). */
function surfaceArea(g: BufferGeometry): number {
  const p = g.getAttribute('position'), idx = g.getIndex(), n = idx ? idx.count : p.count;
  const a = new Vector3(), b = new Vector3(), c = new Vector3();
  let area = 0;
  for (let i = 0; i < n; i += 3) {
    const at = (k: number): number => (idx ? idx.getX(i + k) : i + k);
    a.fromBufferAttribute(p, at(0)); b.fromBufferAttribute(p, at(1)).sub(a); c.fromBufferAttribute(p, at(2)).sub(a);
    area += b.cross(c).length() / 2;
  }
  return area;
}

async function loadScene(onProgress: (text: string) => void): Promise<void> {
  const head = await fetch(GLTF_FILE, { method: 'HEAD' });
  if (!head.ok) throw new Error('Fichiers de la scène absents : lancer « node tools/fetch-cornell.mjs » dans glass-lab.');
  onProgress('Lecture de la scène (97 Mo)…');
  const [gltf, exr] = await Promise.all([new GLTFLoader().loadAsync(GLTF_FILE), new EXRLoader().setDataType(FloatType).loadAsync(ENV_FILE)]);
  alignEnvironment(exr);
  exr.mapping = EquirectangularReflectionMapping;
  env = exr;
  scene.environment = exr;
  scene.add(gltf.scene);
  gltf.scene.updateMatrixWorld(true);
  gltf.scene.traverse((o) => {
    const m = o as Mesh;
    if (m.isMesh) { m.castShadow = true; m.receiveShadow = true; if (m.parent?.name === EMITTER || m.name === EMITTER) emitter = m; }
  });
  if (!emitter) throw new Error(`Lampe introuvable dans le glTF (${EMITTER}).`);
  const e = emitter as Mesh, mat = e.material as MeshStandardMaterial;
  e.castShadow = false;
  // Point du temps réel : intensité (flux / 4π) d'un cube qui émet L sur ses six faces, soit L × aire / 4.
  e.geometry.computeBoundingBox();
  const box = e.geometry.boundingBox!, side = box.max.x - box.min.x;
  e.getWorldPosition(lamp.position);
  lamp.position.add(box.getCenter(new Vector3()));
  lamp.color.copy(mat.emissive as Color);
  lamp.intensity = (mat.emissiveIntensity * surfaceArea(e.geometry)) / 4;
  // Sources de Three GPU : une par face du cube, tournée vers l'extérieur, à la luminance du glTF.
  for (const n of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const) {
    const face = new RectAreaLight(mat.emissive as Color, mat.emissiveIntensity, side, side), normal = new Vector3(...n);
    face.position.copy(lamp.position).addScaledVector(normal, side / 2);
    // Une RectAreaLight émet vers son -Z local : lookAt vise la direction d'émission.
    face.lookAt(face.position.clone().add(normal));
    faces.add(face);
  }
  scene.add(faces);
  lamp.castShadow = true;
  lamp.shadow.mapSize.set(2048, 2048);
  lamp.shadow.camera.near = 0.02;
  lamp.shadow.bias = -0.0005;
  scene.add(lamp);
  // Caméras du graphe de scène (gltf.cameras peut en contenir des copies hors scène), à leur pose monde.
  gltf.scene.traverse((o) => {
    const c = o as PerspectiveCamera;
    if (!c.isPerspectiveCamera) return;
    const position = c.getWorldPosition(new Vector3()), dir = c.getWorldDirection(new Vector3());
    views.set(c.name, { position, target: position.clone().addScaledVector(dir, 1.5), fov: c.fov });
  });
}

/** Lampe du calcul : cube émissif du glTF, ou ses substituts (le cube est alors retiré). */
function applyLamp(): void {
  const realtime = opt.engine === 'temps-reel', mesh = !realtime && opt.lamp === 'maillage';
  lamp.visible = realtime;
  faces.visible = !realtime && !mesh;
  if (emitter) emitter.visible = mesh;
  $<HTMLSelectElement>('lamp').disabled = realtime;
  // Le temps réel voit le fond ; Mutracer le déduit de l'environnement ; Three GPU le veut explicite.
  scene.background = opt.engine === 'mutracer' ? null : (env as Texture | null);
}

function applyView(): void {
  const c = CAMERAS.find((v) => v.id === opt.camera)!, v = views.get(c.node);
  if (!v) return;
  camera.position.copy(v.position);
  camera.fov = v.fov;
  camera.aspect = 16 / 9;
  camera.updateProjectionMatrix();
  controls.target.copy(v.target);
  controls.update();
  ref.hidden = !c.ref;
  if (c.ref) ref.src = `${ASSETS}references/${c.ref}`;
  wipeInput.disabled = !c.ref;
  applyWipe();
}

// ---------------------------------------------------------------- Moteurs

function newCanvas(): HTMLCanvasElement {
  const c = document.createElement('canvas');
  const { w, h } = size();
  c.width = w; c.height = h;
  frame.prepend(c);
  return c;
}

async function openMutracer(): Promise<Session> {
  const M = await loadMutracer();
  const canvas = newCanvas(), { w, h } = size();
  const engine = new M.Engine({ canvas, backend: 'webgpu' });
  let status = 'chargement', error: string | null = null;
  const offError = engine.on('error', (e: { message: string }) => { error = e.message; });
  const sync = new M.THREESync(engine, { scene, camera, controls });
  const loop = new M.RenderLoop(engine, {
    sync,
    preview: { resolutionScale: 0.5, adaptiveResolution: { targetFrameMs: 33, minScale: 0.25 }, bounces: 4, bevel: false, dispersionWavelengths: 1, directLightCandidates: 2 },
    final: { maxSamples: opt.spp, bounces: opt.bounces, resolutionScale: 1, bevel: false, clamping: opt.clamp, batchSamples: true, timeBudgetMs: 200 },
  });
  const offStatus = loop.on('status', ({ status: s }: { status: string }) => { status = s; });
  engine.display.setSize(w, h);
  const session: Session = {
    get samples() { return loop.samples; },
    get status() { return error ?? status; },
    capture: () => engine.display.toBlob(loop.final),
    cameraMoved() { /* THREESync lit la caméra à chaque tick */ },
    applyTone() { engine.display.toneMapping = opt.tone; engine.display.toneMappingExposure = opt.exposure; },
    dispose() { offStatus(); offError(); loop.dispose(); sync.dispose(); engine.dispose(); canvas.remove(); },
  };
  session.applyTone();
  loop.start();
  return session;
}

async function openThreeGpu(): Promise<Session> {
  const T = await import('three-gpu-pathtracer/webgpu');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('aucun adaptateur WebGPU');
  const canvas = newCanvas(), { w, h } = size();
  const { maxStorageBuffersPerShaderStage, maxStorageBufferBindingSize, maxBufferSize } = adapter.limits;
  const renderer = new WebGPURenderer({ canvas, antialias: false, ...timestampOptions(true), powerPreference: 'high-performance',
    requiredLimits: { maxStorageBuffersPerShaderStage, maxStorageBufferBindingSize, maxBufferSize } });
  await renderer.init();
  renderer.setPixelRatio(1);
  renderer.setSize(w, h, false);
  const tracer = new T.WebGPUPathTracer(renderer);
  tracer.maxBounces = pathEvents(opt.bounces);
  tracer.maxSamples = opt.spp;
  tracer.renderScale = 1;
  tracer.clampIndirect = opt.clamp > 0 ? opt.clamp : 1e9;
  // Ce filtre élargit les lobes spéculaires après un rebond diffus : il efface les caustiques, le sujet même de cette scène.
  tracer.filterGlossyFactor = 0;
  tracer.targetFrameTime = 66;
  tracer.transmissiveBackground = T.TRANSMISSIVE_BACKGROUND_ENVIRONMENT;
  let samples = 0, status = 'préparation', raf = 0, stopped = false, pending: ((b: Blob | null) => void) | null = null;
  tracer.addEventListener('progress', (e: { stage?: string; samples?: { avg: number } }) => {
    if (e.stage) status = e.stage;
    if (e.stage === 'rendering' && e.samples) samples = e.samples.avg;
  });
  tracer.addEventListener('complete', () => { samples = opt.spp; status = 'finished'; });
  scene.updateMatrixWorld(true);
  tracer.setScene(scene, camera);
  const tick = (): void => {
    if (stopped) return;
    raf = requestAnimationFrame(tick);
    try {
      tracer.renderSample();
      if (pending) { const done = pending; pending = null; canvas.toBlob((b) => done(b), 'image/png'); }
    } catch (e) { status = (e as Error).message; console.error(e); stopped = true; }
  };
  const session: Session = {
    get samples() { return Math.floor(samples); },
    get status() { return status; },
    capture: () => new Promise((res) => { pending = res; }),
    cameraMoved() { camera.updateMatrixWorld(); tracer.updateCamera(); samples = 0; },
    applyTone() { renderer.toneMapping = TONES.find((t) => t.id === opt.tone)!.three; renderer.toneMappingExposure = opt.exposure; },
    dispose() { stopped = true; cancelAnimationFrame(raf); pending?.(null); tracer.dispose(); renderer.dispose(); canvas.remove(); },
  };
  session.applyTone();
  tick();
  return session;
}

async function openRealtime(): Promise<Session> {
  const canvas = newCanvas(), { w, h } = size();
  const renderer = new WebGPURenderer({ canvas, antialias: true });
  await renderer.init();
  renderer.setPixelRatio(1);
  renderer.setSize(w, h, false);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFSoftShadowMap;
  let frames = 0, pending: ((b: Blob | null) => void) | null = null;
  await renderer.setAnimationLoop(async () => {
    await renderer.renderAsync(scene, camera);
    frames++;
    if (pending) { const done = pending; pending = null; canvas.toBlob((b) => done(b), 'image/png'); }
  });
  const session: Session = {
    get samples() { return frames; },
    status: 'temps réel',
    capture: () => new Promise((res) => { pending = res; }),
    cameraMoved() { /* rendu à chaque image */ },
    applyTone() { renderer.toneMapping = TONES.find((t) => t.id === opt.tone)!.three; renderer.toneMappingExposure = opt.exposure; },
    dispose() { void renderer.setAnimationLoop(null); pending?.(null); renderer.dispose(); canvas.remove(); },
  };
  session.applyTone();
  return session;
}

// ---------------------------------------------------------------- Page

let session: Session | null = null;
/** Numéro du lancement en cours : un lancement dépassé ferme sa session sans l'installer. */
let run = 0;
let failure: string | null = null;
let startedAt = 0;

async function start(): Promise<void> {
  const id = ++run;
  session?.dispose();
  session = null;
  failure = null;
  applyLamp();
  applyView();
  startedAt = performance.now();
  try {
    const s = await (opt.engine === 'mutracer' ? openMutracer() : opt.engine === 'three-gpu' ? openThreeGpu() : openRealtime());
    if (id !== run) { s.dispose(); return; }
    session = s;
  } catch (e) {
    if (id !== run) return;
    failure = (e as Error).message;
    console.error(e);
  }
}

const wipeInput = $<HTMLInputElement>('wipe');
function applyWipe(): void {
  const v = Number(wipeInput.value), has = !ref.hidden && v > 0;
  frame.classList.toggle('compare', has);
  ref.style.clipPath = `inset(0 ${100 - v}% 0 0)`;
}

function fill(id: string, items: readonly { id: string | number; label: string }[], value: string | number, onChange: (v: string) => void): void {
  const el = $<HTMLSelectElement>(id);
  for (const it of items) el.add(new Option(it.label, String(it.id)));
  el.value = String(value);
  el.addEventListener('change', () => onChange(el.value));
}

function bindUi(): void {
  fill('engine', ENGINES, opt.engine, (v) => {
    opt.engine = v as EngineId;
    opt.lamp = opt.engine === 'mutracer' ? 'maillage' : 'sources';
    $<HTMLSelectElement>('lamp').value = opt.lamp;
    void start();
  });
  fill('camera', CAMERAS, opt.camera, (v) => { opt.camera = v; applyView(); session?.cameraMoved(); });
  fill('lamp', LAMPS, opt.lamp, (v) => { opt.lamp = v as LampId; void start(); });
  fill('definition', DEFINITIONS.map((d) => ({ id: d, label: `${Math.round(d * 16 / 9)} × ${d}` })), opt.definition, (v) => { opt.definition = Number(v); void start(); });
  fill('tone', TONES, opt.tone, (v) => { opt.tone = v as ToneId; session?.applyTone(); });
  const spp = $<HTMLInputElement>('spp'), bounces = $<HTMLInputElement>('bounces'), exposure = $<HTMLInputElement>('exposure');
  spp.value = String(opt.spp); bounces.value = String(opt.bounces); exposure.value = String(opt.exposure);
  spp.addEventListener('change', () => { opt.spp = Math.max(1, Math.round(Number(spp.value)) || 1); void start(); });
  bounces.addEventListener('change', () => { opt.bounces = Math.max(1, Math.round(Number(bounces.value)) || 1); void start(); });
  exposure.addEventListener('change', () => { opt.exposure = Math.max(0.05, Number(exposure.value) || 1); session?.applyTone(); });
  wipeInput.addEventListener('input', applyWipe);
  wipeInput.value = String(num('reference', 0, 0, 100));
  $<HTMLButtonElement>('restart').addEventListener('click', () => { void start(); });
  $<HTMLButtonElement>('save').addEventListener('click', () => { void savePng(); });
  controls.addEventListener('change', () => session?.cameraMoved());
}

async function savePng(): Promise<void> {
  const blob = await session?.capture();
  if (!blob) return;
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `cornell-${opt.engine}-${opt.camera}-${session?.samples ?? 0}spp.png` });
  a.click();
  URL.revokeObjectURL(a.href);
}

function report(): void {
  if (failure) { statusEl.textContent = failure; statusEl.classList.add('error'); return; }
  statusEl.classList.remove('error');
  if (!session) { statusEl.textContent = 'Préparation du moteur…'; return; }
  const s = session.samples, t = (performance.now() - startedAt) / 1000;
  statusEl.textContent = opt.engine === 'temps-reel' ? `${session.status}\n${s} images` : `${session.status}\n${s} / ${opt.spp} spp · ${t.toFixed(0)} s`;
}

/** Interface des captures automatiques (tools/compare-cornell.mjs). */
declare global {
  interface Window {
    cornell?: { readonly ready: boolean; readonly samples: number; readonly status: string; readonly error: string | null; capture(): Promise<Blob | null> };
  }
}
let ready = false;
window.cornell = {
  get ready() { return ready && session !== null; },
  get samples() { return session?.samples ?? 0; },
  get status() { return session?.status ?? 'off'; },
  get error() { return failure; },
  capture: async () => (await session?.capture()) ?? null,
};

async function main(): Promise<void> {
  bindUi();
  setInterval(report, 250);
  if (!('gpu' in navigator)) { failure = 'Cette page demande WebGPU (Chrome ou Edge récents).'; return; }
  try {
    await loadScene((t) => { statusEl.textContent = t; });
    ready = true;
    await start();
  } catch (e) {
    failure = (e as Error).message;
    console.error(e);
  }
}
void main();
