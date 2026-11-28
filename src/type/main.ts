// Page typographie en cartes volantes (C19) : trois séquences en boucle (A inscription, B chiffres, C mot en arcs), chacune
// en assemblage, tenue, dispersion et fondu. Temps simulé : la page avance sur `g` (secondes simulées) ; les tests et la
// capture avancent eux-mêmes le temps (advance, at), sans horloge murale.
// Paramètres d'URL : ?nofont (polices de repli, sans réseau), ?noloop (figé), ?nots (pas de timestamps), ?nopipe (rendu
// direct, sans pipeline d'image), ?seq=0|1|2 (séquence de départ), ?t=… (temps local de départ).
import { timestampOptions } from '../render/gpuFrameTime.js';
import { WebGPURenderer, ACESFilmicToneMapping, DataUtils, Mesh, Vector3, type Texture } from 'three/webgpu';
import { TypeStage, TYPE_FLAGS } from './stage.js';
import { SEQUENCES, SEQUENCE_S, ASSEMBLY_S, DISPERSE_AT_S, layoutSequence, planeHeight, type SequenceSpec } from './sequences.js';
import { splitWindows } from './layout.js';
import { loadTypeFonts } from './glyphTexture.js';
import { cardPoint } from './trajectory.js';
import type { ImageFlags } from '../render/pipeline.js';

const LOOP_S = SEQUENCE_S * SEQUENCES.length;
/** Fondus de chaque séquence (s) : entrée depuis le noir, sortie vers le noir. */
const FADE_IN_S = 0.4, FADE_OUT_S = 0.6;

const qs = new URLSearchParams(location.search);
const status = document.getElementById('status') as HTMLElement;
const host = document.getElementById('canvas-host') as HTMLElement;

function fail(msg: string): never {
  status.hidden = false;
  status.textContent = msg;
  throw new Error(msg);
}

if (!('gpu' in navigator)) fail('WebGPU n’est pas disponible dans ce navigateur. La page typo exige WebGPU : ouvrez-la dans Chrome, Edge ou Safari récent.');

// Pas de MSAA du canevas : le pipeline d'image (TRAA, copies de profondeur) l'exige.
const renderer = new WebGPURenderer({ antialias: false, ...timestampOptions(!qs.has('nots')) });
try { await renderer.init(); } catch (e) { fail(`Initialisation WebGPU impossible : ${(e as Error).message}`); }
if (!(renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend) fail('Le renderer est retombé sur WebGL. La page typo exige le backend WebGPU.');
renderer.toneMapping = ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
host.append(renderer.domElement);

status.textContent = 'Chargement des polices…';
status.hidden = false;
const web = await loadTypeFonts(SEQUENCES.map((s) => s.block), qs.has('nofont'));
const stage = new TypeStage(renderer, web);

// ---------------------------------------------------------------- état et chorégraphie
const st = {
  /** Temps global dans la boucle (s), séquence courante (index) et nombre de cartes par séquence. */
  g: 0,
  seq: 0,
  counts: SEQUENCES.map((s) => s.cards),
  speed: 1,
  paused: false,
  flex: 1,
  aperture: 3,
  motion: 1,
  chroma: 0.02,
  view: 0,
  pipeline: !qs.has('nopipe'),
};

/** Fondu : 0 au début et à la fin de la séquence, 1 entre les deux (lissé). */
function fadeK(t: number): number {
  const a = Math.min(1, t / FADE_IN_S), b = Math.min(1, (SEQUENCE_S - t) / FADE_OUT_S);
  const k = Math.max(0, Math.min(a, b));
  return k * k * (3 - 2 * k);
}

/** Charge la séquence `i` si elle n'est pas déjà la courante (texte, cartes, nombre de cartes). */
function setSeq(i: number, force = false): void {
  if (i === st.seq && !force && stage.current) return;
  st.seq = i;
  stage.load(SEQUENCES[i]!, st.counts[i]);
  applyParams();
}

/** Place le temps global (bouclé) : séquence, temps local, fondu, positions des cartes. Sans physique. */
function seekG(g: number): void {
  const w = ((g % LOOP_S) + LOOP_S) % LOOP_S;
  st.g = w;
  const i = Math.floor(w / SEQUENCE_S);
  if (i !== st.seq || !stage.current) setSeq(i);
  applyTime();
}

function local(): number { return st.g - st.seq * SEQUENCE_S; }

function applyTime(): void {
  const t = local();
  stage.setTime(t);
  stage.setFade(fadeK(t));
  updateUI();
}

/** Réglages du pipeline et des cartes : uniforms seulement (pas de recompilation). */
function applyParams(): void {
  const img = stage.image;
  img.dofAperture.value = st.aperture;
  img.motionScale.value = st.motion;
  img.chromaStrength.value = st.chroma;
  stage.cards.u.flex.value = st.flex;
  stage.cards.u.view.value = st.view;
  stage.cards.setWireframe(st.view === 3);
}

function step(dt: number): void {
  if (!st.paused) seekG(st.g + dt * st.speed);
  else applyTime();
}

function draw(): void { stage.render(st.pipeline); }

// ---------------------------------------------------------------- dimensionnement
const size = { w: 1, h: 1 };
function resize(): void {
  const r = host.getBoundingClientRect();
  const w = Math.max(1, Math.floor(r.width)), h = Math.max(1, Math.floor(r.height));
  if (w === size.w && h === size.h) return;
  size.w = w; size.h = h;
  renderer.setSize(size.w, size.h, true);
  stage.resize(size.w, size.h);
}
new ResizeObserver(resize).observe(host);

// ---------------------------------------------------------------- panneau
const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const seqButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('button[data-seq]'));
const pauseBtn = $<HTMLButtonElement>('btn-pause');
const timeInput = $<HTMLInputElement>('c-time');
const fmt = {
  speed: (v: number) => `${v.toFixed(2).replace('.', ',')}×`,
  two: (v: number) => v.toFixed(2).replace('.', ','),
  one: (v: number) => v.toFixed(1).replace('.', ','),
  chroma: (v: number) => v.toFixed(3).replace('.', ','),
};

type Slider = { id: string; get: () => number; set: (v: number) => void; text: (v: number) => string; out: string };
const sliders: Slider[] = [
  { id: 'c-speed', get: () => st.speed, set: (v) => { st.speed = v; }, text: fmt.speed, out: 'v-speed' },
  { id: 'c-count', get: () => st.counts[st.seq]!, set: (v) => { st.counts[st.seq] = Math.round(v); setSeq(st.seq, true); }, text: (v) => String(Math.round(v)), out: 'v-count' },
  { id: 'c-flex', get: () => st.flex, set: (v) => { st.flex = v; applyParams(); }, text: fmt.two, out: 'v-flex' },
  { id: 'c-aperture', get: () => st.aperture, set: (v) => { st.aperture = v; applyParams(); }, text: fmt.one, out: 'v-aperture' },
  { id: 'c-motion', get: () => st.motion, set: (v) => { st.motion = v; applyParams(); }, text: fmt.two, out: 'v-motion' },
  { id: 'c-chroma', get: () => st.chroma, set: (v) => { st.chroma = v; applyParams(); }, text: fmt.chroma, out: 'v-chroma' },
];
for (const sl of sliders) {
  const input = $<HTMLInputElement>(sl.id);
  const out = $<HTMLOutputElement>(sl.out);
  input.addEventListener('input', () => {
    sl.set(Number(input.value));
    out.textContent = sl.text(Number(input.value));
    input.style.setProperty('--t', String(Number(input.value) / Number(input.max)));
  });
}
$<HTMLSelectElement>('c-view').addEventListener('change', (e) => { st.view = Number((e.target as HTMLSelectElement).value); applyParams(); });
seqButtons.forEach((b, i) => b.addEventListener('click', () => { setSeq(i, true); seekG(i * SEQUENCE_S); }));
pauseBtn.addEventListener('click', () => { st.paused = !st.paused; updateUI(); });
timeInput.addEventListener('input', () => { seekG(Number(timeInput.value)); });

/** Met le panneau à jour (sans toucher au curseur que l'utilisateur est en train de déplacer). */
function updateUI(): void {
  seqButtons.forEach((b, i) => b.setAttribute('aria-pressed', String(i === st.seq)));
  pauseBtn.setAttribute('aria-pressed', String(st.paused));
  pauseBtn.textContent = st.paused ? 'Lecture' : 'Pause';
  $('seq-title').textContent = `${SEQUENCES[st.seq]!.title} · ${st.counts[st.seq]} cartes`;
  for (const sl of sliders) {
    const input = $<HTMLInputElement>(sl.id);
    const v = sl.get();
    if (document.activeElement !== input) input.value = String(v);
    $(sl.out).textContent = sl.text(v);
    input.style.setProperty('--t', String(v / Number(input.max)));
  }
  if (document.activeElement !== timeInput) timeInput.value = String(st.g);
  $('v-clock').textContent = `${local().toFixed(1).replace('.', ',')} s · séquence ${SEQUENCES[st.seq]!.id}`;
  $('v-loop').textContent = `${LOOP_S} s`;
}

// ---------------------------------------------------------------- démarrage
const startSeq = Math.min(SEQUENCES.length - 1, Math.max(0, Number(qs.get('seq') ?? 0) | 0));
for (const s of SEQUENCES) stage.load(s, s.cards);     // textes et cartes de référence (cache)
st.seq = startSeq;
st.g = startSeq * SEQUENCE_S + Number(qs.get('t') ?? 0);
setSeq(startSeq, true);
resize();
stage.image.configure(TYPE_FLAGS);
status.textContent = 'Compilation des shaders…';
applyTime();
applyParams();
await renderer.compileAsync(stage.scene, stage.camera);
await stage.image.prepare();
draw();
status.hidden = true;
document.documentElement.dataset.ready = '1';

let last = performance.now();
function loop(): void {
  const now = performance.now(), dt = Math.min((now - last) / 1000, 1 / 20);
  last = now;
  step(dt);
  draw();
  updateUI();
}
if (!qs.has('noloop')) renderer.setAnimationLoop(loop);

// ============================================================================ API de test et capture (temps simulé)
/** Vélocité de la passe de scène (MRT) lue sur le GPU : moyenne et maximum de |v| sur les pixels non nuls (NDC). */
async function readVelocity(): Promise<{ n: number; mean: number; max: number }> {
  const sp = stage.image.scenePass;
  const rt = sp.renderTarget;
  const vel = sp.getTextureNode('velocity').value as Texture;
  const idx = rt.textures.indexOf(vel);
  if (idx < 0) throw new Error('texture de vélocité absente de la cible');
  // Pipeline tel que configuré par l'appelant (pas de reconfiguration ici : les tests choisissent les étages).
  stage.image.render();
  await (renderer.backend as unknown as { device: { queue: { onSubmittedWorkDone(): Promise<void> } } }).device.queue.onSubmittedWorkDone();
  const w = rt.width, h = rt.height;
  const raw = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, w, h, idx) as Uint16Array | Float32Array;
  // Lignes alignées sur 256 octets sauf la dernière (voir readTargetFloats dans src/lab/main.ts).
  const stride = h > 1 ? (raw.length - w * 4) / (h - 1) : w * 4;
  let n = 0, sum = 0, max = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = y * stride + x * 4;
    const vx = raw instanceof Float32Array ? raw[o]! : DataUtils.fromHalfFloat(raw[o]!);
    const vy = raw instanceof Float32Array ? raw[o + 1]! : DataUtils.fromHalfFloat(raw[o + 1]!);
    const m = Math.hypot(vx, vy);
    if (m > 1e-7) { n++; sum += m; if (m > max) max = m; }
  }
  return { n, mean: n ? sum / n : 0, max };
}

const api = {
  renderer, stage, st, SEQUENCES, LOOP_S, ASSEMBLY_S, DISPERSE_AT_S,
  /** Temps local de la séquence courante (s). */
  get local(): number { return local(); },
  /** Séquence courante (index). */
  get seq(): number { return st.seq; },
  /** Place la séquence `seq` au temps local `t` (sans physique, sans fondu temporel). */
  at(seq: number, t: number): void { setSeq(seq, true); seekG(seq * SEQUENCE_S + t); },
  /** Avance de `sec` secondes simulées par pas `dt`, puis un rendu. */
  advance(sec: number, dt = 1 / 30): void {
    const n = Math.round(sec / dt);
    for (let k = 0; k < n; k++) step(dt);
    draw();
  },
  /** Rendu d'une frame, sans avancer le temps. */
  render(pipeline = true): void { stage.render(pipeline); },
  /** Réglages (valeurs de st) puis application aux uniforms. */
  set(o: Partial<Pick<typeof st, 'flex' | 'aperture' | 'motion' | 'chroma' | 'view' | 'speed'>>): void { Object.assign(st, o); applyParams(); },
  /** Nombre de cartes de la séquence courante, et changement de ce nombre (relayout). */
  setCount(n: number): void { st.counts[st.seq] = n; setSeq(st.seq, true); applyTime(); },
  cardCount(): number { return stage.cards.cardCount; },
  /** Plan unique du texte (T71) à la place des cartes. Compilé avant le retour (premier rendu d'un matériau). */
  async flat(on: boolean): Promise<void> {
    stage.showFlat(on);
    if (on) await renderer.compileAsync(stage.scene, stage.camera);
  },
  /** Position d'un sommet (xl, yl ∈ [−½, ½]) de la carte `i` au temps local `t` (miroir CPU de TypeCards.place). */
  point(i: number, t: number, xl: number, yl: number, flex = st.flex): [number, number, number] {
    const c = stage.current!.cards[i]!;
    return cardPoint(c, t, xl, yl, flex);
  },
  /** Données de la carte `i` (uv, position finale, départ, temps). */
  card(i: number) { return stage.current!.cards[i]!; },
  /** Coordonnées écran (NDC, x et y) du sommet (xl, yl) de la carte `i` au temps `t`, caméra courante. */
  ndc(i: number, t: number, xl: number, yl: number): [number, number] {
    const p = cardPoint(stage.current!.cards[i]!, t, xl, yl, st.flex);
    const v = new Vector3(p[0], p[1], p[2]).project(stage.camera);
    return [v.x, v.y];
  },
  /** Vélocité au temps local `t`, avec ou sans correction de positionPrevious (T72). `prevSame` : prevTime = time. */
  async velocity(t: number, opts: { correct?: boolean; prevSame?: boolean } = {}): Promise<{ n: number; mean: number; max: number }> {
    stage.cards.u.correct.value = opts.correct === false ? 0 : 1;
    stage.setTime(t);
    if (opts.prevSame) stage.cards.u.prevTime.value = t;
    try { return await readVelocity(); }
    finally { stage.cards.u.correct.value = 1; stage.setTime(t); }
  },
  /** Plage des pixels de la fenêtre d'un sommet dans la texture : utile aux tests de mapping. */
  texSize(): [number, number] { return [stage.current!.W, stage.current!.H]; },
  /** Polices : vrai si les polices web sont en service (faux = repli générique). */
  webFonts: web,
  /** Fondu courant (0 à 1). */
  fade(): number { return fadeK(local()); },
  /** Fonctions pures du découpage (T70). */
  layout: { splitWindows, layoutSequence, planeHeight },
  /** Configure le pipeline avec ces étages, compile, sans rendu (puis `renderPipe`). Pour les tests d'étages. */
  async pipe(flags: ImageFlags): Promise<void> {
    stage.image.configure(flags);
    await stage.image.prepare();
  },
  /** Rendu du pipeline courant (après `pipe`), sans reconfigurer. */
  renderPipe(): void { stage.image.render(); },
  /** WGSL vertex et fragment des cartes et du quad de sortie du pipeline (lint, T42b). */
  async shaders(): Promise<string[]> {
    const out: string[] = [];
    const quad = (stage.image.pipeline as unknown as { _quadMesh: Mesh })._quadMesh;
    for (const obj of [stage.cards.mesh, quad]) {
      const s = await renderer.debug.getShaderAsync(stage.scene, stage.camera, obj);
      out.push(s.vertexShader ?? '', s.fragmentShader ?? '');
    }
    return out;
  },
};
(window as unknown as { __type: typeof api }).__type = api;
