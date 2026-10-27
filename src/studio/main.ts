// Page Studio (C18) : la bouteille givrée en plein écran, un panneau « LIVE STUDIO » (givre, CO₂, rétroéclairage) et une
// chorégraphie de caméra en boucle de 30 s. Tout le rendu vient de src/studio/assemble.ts (scène partagée avec le banc).
// Temps simulé : la page avance sur `simT` (secondes simulées). En direct, simT suit le temps réel (dt borné) ; les
// tests et la capture vidéo appellent `advance` (pas fixes, sans horloge murale), ce qui rend les résultats reproductibles.
import { WebGPURenderer, Scene, PerspectiveCamera, Color, Vector2, Vector3, ACESFilmicToneMapping } from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { buildBottleScene, STUDIO_DEFAULTS, STUDIO_DEFAULTS_C18, STUDIO_REFLETS_NETS, type BottleScene, type StudioSettings } from './assemble.js';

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

/** Poses de caméra des 8 plans : position et cible (m). L'axe des plans de face est celui de l'étiquette (atan2(x, z) ≈ 0,61 rad). */
const SHOTS: readonly { p: readonly [number, number, number]; t: readonly [number, number, number] }[] = [
  { p: [2.7, 1.55, 3.8], t: [0, 0.5, 0] },      // 1 plan large
  { p: [1.15, 1.05, 1.55], t: [0, 0.62, 0] },   // 2 descente le long du corps
  { p: [0.95, 0.62, 1.35], t: [0, 0.52, 0] },   // 3 étiquette
  { p: [0.6, 1.25, 0.95], t: [0, 0.92, 0] },    // 4 goulot et mousse
  { p: [0.95, 2.05, 1.3], t: [0, 1.0, 0] },     // 5 capsule en plongée
  { p: [1.0, 0.24, 1.15], t: [0, 0.12, 0] },    // 6 base et flaque
  { p: [-1.0, 0.14, 1.55], t: [0, 0.8, 0] },    // 7 contre-plongée
  { p: [-1.7, 1.6, 3.2], t: [0, 0.5, 0] },      // 8 retour au large
];

/** Spline de Catmull-Rom cyclique à travers les poses (une par plan) : position et cible, à l'instant `t` (s). */
function poseAt(t: number): { p: Vector3; tg: Vector3 } {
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
const status = document.getElementById('status') as HTMLElement;
const host = document.getElementById('canvas-host') as HTMLElement;
const qs = new URLSearchParams(location.search);

function fail(msg: string): never {
  status.hidden = false;
  status.textContent = msg;
  throw new Error(msg);
}

if (!('gpu' in navigator)) fail('WebGPU n’est pas disponible dans ce navigateur. La page Studio exige WebGPU : ouvrez-la dans Chrome, Edge ou Safari récent.');

// Pas de MSAA du canevas : le pipeline d'image (TRAA, copies de profondeur) l'exige.
const renderer = new WebGPURenderer({ antialias: false, trackTimestamp: !qs.has('nots') });
try { await renderer.init(); } catch (e) { fail(`Initialisation WebGPU impossible : ${(e as Error).message}`); }
if (!(renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend) fail('Le renderer est retombé sur WebGL. La page Studio exige le backend WebGPU.');
renderer.toneMapping = ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
host.append(renderer.domElement);

const scene = new Scene();
scene.background = new Color(0x1d1f24);
const camera = new PerspectiveCamera(30, 1, 0.1, 100);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.minDistance = 0.5;
controls.maxDistance = 9;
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
const settings: StudioSettings = qs.has('nograin') ? { ...base2, wet: { ...base2.wet, grain: 0 } } : base2;
const bs: BottleScene = buildBottleScene(renderer, scene, camera, { ssr: !qs.has('nossr'), settings });

// ---------------------------------------------------------------- réglages en direct
const S = { frost: settings.frost, co2: settings.co2, backlight: settings.backlight };
let simT = 0;
/** Fin de la suspension de la chorégraphie (s simulées) ; −1 = jamais suspendue. */
let suspendedUntil = -1;
let wasSuspended = false;
let blend: { t0: number; p: Vector3; tg: Vector3 } | null = null;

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
  const pose = poseAt(simT);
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

/** Un pas de temps simulé : givre, caméra, surface mouillée, flaque, bulles, mise au point. */
function step(dt: number): void {
  simT += dt;
  const e = rampK();
  bs.setFrost(S.frost * e);
  bs.setFog(settings.fog * e);
  followCamera();
  controls.update();
  bs.simulate(dt, camera, renderer.domElement.height);
  // Mise au point : distance caméra → cible de l'orbite (suit la chorégraphie et l'orbite de l'utilisateur).
  bs.image.dofFocus.value = camera.position.distanceTo(controls.target);
}

function draw(): void { bs.render(scene, camera); }

// ---------------------------------------------------------------- dimensionnement
const size = { w: 1, h: 1 };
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
  camera.fov = Math.min(55, Math.max(30, 2 * Math.atan(Math.tan(hHalf) / camera.aspect) * 180 / Math.PI));
  camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(host);
resize();

// ---------------------------------------------------------------- panneau LIVE STUDIO
type Slider = { id: string; value: () => number; set: (v: number) => void; fmt: (v: number) => string };
const sliders: Slider[] = [
  { id: 'frost', value: () => S.frost, set: (v) => { S.frost = v; }, fmt: (v) => `${Math.round(v * 100)} %` },
  { id: 'co2', value: () => S.co2, set: (v) => { S.co2 = v; bs.setCO2(v); }, fmt: (v) => `${Math.round(v * 100)} %` },
  { id: 'backlight', value: () => S.backlight, set: (v) => { S.backlight = v; bs.setBacklight(v); }, fmt: (v) => v.toFixed(2) },
];
for (const sl of sliders) {
  const input = document.getElementById(`c-${sl.id}`) as HTMLInputElement;
  const out = document.getElementById(`v-${sl.id}`) as HTMLOutputElement;
  const paint = (): void => {
    out.textContent = sl.fmt(sl.value());
    input.style.setProperty('--t', String(Number(input.value) / Number(input.max)));
  };
  input.value = String(sl.value());
  paint();
  input.addEventListener('input', () => { sl.set(Number(input.value)); paint(); suspend(); });
}

// ---------------------------------------------------------------- démarrage
status.textContent = 'Compilation des shaders…';
status.hidden = false;
step(0);
await renderer.compileAsync(scene, camera);
await bs.prepare();
status.hidden = true;
document.documentElement.dataset.ready = '1';

let last = performance.now();
function loop(): void {
  const now = performance.now(), dt = Math.min((now - last) / 1000, 1 / 20);
  last = now;
  step(dt);
  draw();
}
if (!qs.has('noloop')) renderer.setAnimationLoop(loop);

// ============================================================================ API de test et capture (temps simulé)
const ctx = {
  renderer, scene, camera, controls, bs, shots: SHOTS,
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
  /** Dimensions du tampon de rendu. */
  drawing(): [number, number] { const v = renderer.getDrawingBufferSize(new Vector2()); return [v.x, v.y]; },
};
(window as unknown as { __studio: typeof ctx }).__studio = ctx;
