// Banc de mesure GPU (protocole plan v2.1 §12) : timestamp queries, médiane / p95, une dimension à la fois.
import {
  WebGPURenderer, Scene, PerspectiveCamera, Color, Mesh, PMREMGenerator, MeshBasicNodeMaterial,
  MeshStandardNodeMaterial, MeshPhysicalNodeMaterial, SphereGeometry, PlaneGeometry, DirectionalLight,
  ACESFilmicToneMapping,
} from 'three/webgpu';
import { Fn, uv, vec2, vec3, floor, mod, mix } from 'three/tsl';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { GlassMaterial, BackdropManager, applyGlassScatter, type GlassSamples } from '../glass/index.js';
import { CausticsManager } from '../caustics/CausticsManager.js';
import { DDGIVolume } from '../gi/DDGIVolume.js';
import { FrameScheduler } from '../render/FrameScheduler.js';
import { createBottle } from '../studio/bottle.js';
import { Bubbles } from '../studio/bubbles.js';
import { installPCSS } from '../render/pcssShadow.js';
import { ImagePipeline, IMAGE_FLAGS_OFF, type ImageFlags } from '../render/pipeline.js';
import { buildBottleScene, STUDIO_DEFAULTS_C18, type BottleScene } from '../studio/assemble.js';
import { TypeStage } from '../type/stage.js';
import { SEQUENCES, ASSEMBLY_S } from '../type/sequences.js';
import { TorusKnotGeometry } from 'three/webgpu';
import { Vector3 } from 'three/webgpu';

interface Cfg { name: string; mode: 'none' | 'native' | 'custom'; typo?: boolean; G: number; samples: GlassSamples; dispersion: number; roughness: number; backside: boolean; radius: number; share: boolean; maxMip: number; blur: number; caustics: 0 | 1 | 3; gi: boolean; knot?: boolean; static?: boolean; shadows?: boolean; bottle?: boolean; bubbles?: boolean; medium?: boolean; scatter?: boolean; image?: Partial<ImageFlags>; studio?: boolean }

let W = 2560, H = 1440;
// v2 : pas de timestamp queries (elles ignorent copies de framebuffer et mips, et l'attente par frame laisse
// le GPU baisser sa fréquence). On mesure le débit en lots saturés : N frames soumises d'affilée, puis
// onSubmittedWorkDone → coût total par frame (toutes passes, copies et mips compris).
// ?aa=off : canvas sans MSAA. TRAA exige un MSAA coupé : comparer les lignes « pipeline » à une exécution en aa=off.
const renderer = new WebGPURenderer({ antialias: new URLSearchParams(location.search).get('aa') !== 'off' });
await renderer.init();
renderer.setPixelRatio(1);
renderer.setSize(W, H, false);
renderer.toneMapping = ACESFilmicToneMapping;
renderer.domElement.style.cssText = 'width:100%;height:100%;display:block';
(document.getElementById('preview') ?? document.body).append(renderer.domElement);

const scene = new Scene();
scene.background = new Color(0x1d1f24);
const camera = new PerspectiveCamera(30, W / H, 0.1, 100);
camera.position.set(0, 1.4, 6.2); camera.lookAt(0, 1.0, 0);
scene.environment = new PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
const key = new DirectionalLight(0xffffff, 2.2); key.position.set(-3, 6, 4); scene.add(key);
renderer.shadowMap.enabled = true;
key.shadow.autoUpdate = false; key.shadow.mapSize.set(2048, 2048);
key.shadow.camera.left = -3.2; key.shadow.camera.right = 3.2; key.shadow.camera.top = 3.2; key.shadow.camera.bottom = -3.2; key.shadow.camera.near = 1; key.shadow.camera.far = 20;
installPCSS(key, { halfAngleDeg: 1 });
const wallMat = new MeshBasicNodeMaterial();
wallMat.colorNode = Fn(() => { const p = uv().mul(vec2(20, 10)); return mix(vec3(0.62, 0.6, 0.56), vec3(0.11, 0.115, 0.13), mod(floor(p.x).add(floor(p.y)), 2)); })();
const wall = new Mesh(new PlaneGeometry(20, 10), wallMat); wall.position.set(0, 4.2, -3.4); scene.add(wall);
const floorMat = new MeshStandardNodeMaterial({ roughness: 0.85 });
floorMat.colorNode = Fn(() => { const p = uv().mul(20); return mix(vec3(0.34, 0.33, 0.31), vec3(0.17, 0.17, 0.18), mod(floor(p.x).add(floor(p.y)), 2)); })();
const caustics = new CausticsManager(renderer, { extent: 2.6, center: new Vector3(0, 0.6, 0) });
floorMat.emissiveNode = caustics.receiverNode();
const fl = new Mesh(new PlaneGeometry(20, 20), floorMat); fl.rotation.x = -Math.PI / 2; scene.add(fl);
// GI : volume nominal (0,5 m, 96 rayons/sonde/frame). Un nœud opaque (~31 k triangles) donne au BVH une taille
// réaliste ; il n'est visible que dans les configurations GI.
const gi = new DDGIVolume(renderer);
gi.applyTo(floorMat);
const knotMat = new MeshStandardNodeMaterial({ color: 0xc8643c, roughness: 0.7 });
gi.applyTo(knotMat);
const knot = new Mesh(new TorusKnotGeometry(0.45, 0.16, 320, 48), knotMat); knot.position.set(2.3, 0.75, -0.6); knot.visible = false; knot.castShadow = true; knot.receiveShadow = true; scene.add(knot);
fl.receiveShadow = true;
gi.setGeometry([fl, wall, knot]);

const geo = new SphereGeometry(1, 128, 96);
// Configurations « bouteille » (C9 + C14) : verre de la bouteille à 1 m de haut, posé à y = 0,5 m ; bulles optionnelles.
const bottle = createBottle({ scale: 4 });
let bubbles: Bubbles | null = null;
const manager = new BackdropManager(renderer);
const image = new ImagePipeline(renderer, scene, camera);
let meshes: Mesh[] = [];
// Studio complet (C18) : la scène de la page Studio (décor, verre, givre, étiquette, bulles, flaque, pipeline) dans sa propre
// scène et caméra (le reste du banc n'en dépend pas). Construite à la première configuration « studio ».
const studioScene = new Scene();
const studioCam = new PerspectiveCamera(30, W / H, 0.1, 100);
studioCam.position.set(1.5, 1.1, 2.1); studioCam.lookAt(0, 0.5, 0);
let studio: BottleScene | null = null;
const STUDIO_TARGET = new Vector3(0, 0.5, 0);

// Typographie en cartes volantes (C19) : scène de la page typo (séquence B, cartes en vol), dans sa propre scène et sa
// caméra. Construite à la première configuration « typo » ; le temps avance de 1/60 s par frame dans la séquence B.
let typo: TypeStage | null = null;
let typoT = 0.3;
const TYPO_T0 = 0.3, TYPO_T1 = ASSEMBLY_S;
const TYPO_CARDS = 500;
function setupTypo(): void {
  typo ??= new TypeStage(renderer, false);
  typo.resize(W, H);
  // 500 cartes : le cas chiffré par le budget de C19 (la page en montre beaucoup moins, 28 à 70 par séquence).
  typo.load(SEQUENCES[1]!, TYPO_CARDS);
  typo.setFade(1);
  typoT = TYPO_T0;
}

function setup(c: Cfg): void {
  if (c.typo) { setupTypo(); return; }
  if (c.studio) {
    // ?c18 : réglages de master (variante « avant » de C20) pour la mesure de surcoût.
    studio ??= buildBottleScene(renderer, studioScene, studioCam, { wetSize: 1024, settings: new URLSearchParams(location.search).has('c18') ? STUDIO_DEFAULTS_C18 : undefined });
    studioCam.aspect = W / H; studioCam.updateProjectionMatrix();
    return;
  }
  manager.options.shareClean = c.share;
  manager.options.maxMipLevels = c.maxMip;
  for (const g of [...manager.groups]) manager.removeGroup(g);
  for (const m of meshes) caustics.removeSource(m);
  caustics.enabled = c.caustics > 0; caustics.options.dispersion = c.caustics === 3;
  gi.enabled = c.gi; gi.enabledU.value = c.gi ? 1 : 0; knot.visible = c.gi || !!c.knot; if (c.gi) gi.reset();
  key.castShadow = !!c.shadows; for (const m of [floorMat, knotMat]) m.needsUpdate = true;
  scheduler.invalidate();
  for (const m of meshes) { scene.remove(m); (m.material as MeshPhysicalNodeMaterial).dispose(); }
  meshes = [];
  if (bubbles) { scene.remove(bubbles.mesh); bubbles.dispose(); bubbles = null; }
  if (c.mode === 'none') return;
  for (let i = 0; i < c.G; i++) {
    const x = c.G === 1 ? 0 : (i - (c.G - 1) / 2) * (2 * c.radius + 0.15);
    let m: Mesh;
    if (c.mode === 'native') {
      m = new Mesh(geo, new MeshPhysicalNodeMaterial({ transmission: 1, thickness: 0.7, ior: 1.5, dispersion: c.dispersion, roughness: c.roughness }));
    } else {
      const gm = new GlassMaterial({ physical: { roughness: c.roughness }, glass: { thickness: 0.7, dispersion: c.dispersion, internalBlur: c.blur }, samples: c.samples });
      gm.setIOR(1.5);
      if (c.medium) {
        // Milieu composite (C10) comme dans le lab : liquide sous 0,66 m au-dessus de la base (y = 0,5 m dans le banc).
        gm.setMedium({ enabled: true, fillHeight: 0.5 + 0.66, foamThickness: 0.025, liquidColor: new Color('#3a0a06'), liquidDistance: 0.45,
          airColor: new Color('#e6f2ea'), airDistance: 2, foamColor: new Color('#ffa124'), foamDensity: 12, foamAmbient: 0.8, iorLiquid: 1.34, iorAir: 1.02 });
      }
      if (c.scatter) {
        // Diffusion (C17) : σs liquide 2,5 /m, mousse 2000 /m, rétroéclairage 1,5 (même réglage que le lab, scène « bouteille »).
        applyGlassScatter(gm.glass, { liquid: new Color(1, 1, 1).multiplyScalar(2.5), foam: new Color(1, 1, 1).multiplyScalar(2000),
          g: 0.6, backlight: new Color(0xffd7a0).multiplyScalar(1.5), baseY: 0.5 });
      }
      m = new Mesh(c.bottle ? bottle.glass : geo, gm);
    }
    if (c.bottle) m.position.set(0, 0.5, 0);
    else { m.scale.setScalar(c.radius); m.position.set(x, 1.0, 0); }
    scene.add(m); meshes.push(m);
    if (c.mode === 'custom') manager.addGroup(m, { backside: c.backside, backsideThickness: 0.35 });
    if (c.mode === 'custom' && c.caustics) caustics.addSource(m);
  }
  if (c.bubbles) {
    bubbles = new Bubbles(bottle.profile, bottle.liquid.fillHeight, { scale: 4, environment: scene.environment });
    bubbles.mesh.position.set(0, 0.5, 0);
    bubbles.setCO2(1);
    scene.add(bubbles.mesh);
  }
}

// Ordonnanceur : en mode « statique », GI et caustiques ne tournent que jusqu'à convergence (rien ne bouge).
const scheduler = new FrameScheduler();
let cur: Cfg | null = null;
scheduler.add('ombres', { enabled: () => !!cur?.shadows, run: () => { key.shadow.needsUpdate = true; } });
scheduler.add('gi', { enabled: () => !!cur?.gi, converged: () => gi.converged, run: () => gi.update(scene, key) });
scheduler.add('caustiques', { enabled: () => !!cur?.caustics, converged: () => (caustics as unknown as { converged?: boolean }).converged ?? true, run: () => caustics.update(scene, key) });
function frame(c: Cfg): void {
  if (c.typo && typo) {
    // Cartes en vol : temps de la séquence B avancé de 1/60 s, puis rendu du pipeline (étages de la configuration).
    typoT += 1 / 60;
    if (typoT > TYPO_T1) typoT = TYPO_T0;
    typo.setTime(typoT);
    typo.image.render();
    return;
  }
  if (c.studio && studio) {
    // Scène animée : surface mouillée, coulures, flaque et bulles avancent d'une frame de 1/60 s à chaque rendu.
    studio.simulate(1 / 60, studioCam, renderer.domElement.height);
    studio.image.dofFocus.value = studioCam.position.distanceTo(STUDIO_TARGET);
    studio.render(studioScene, studioCam);
    return;
  }
  cur = c;
  scheduler.forceAll = !c.static;
  scheduler.run();
  bubbles?.update(1 / 60);
  if (c.image) {
    // Pipeline d'image : captures puis pipeline (étages de la configuration ; le reste coupé).
    image.configure({ ...IMAGE_FLAGS_OFF, ...c.image });
    image.jitter = true;
    if (c.mode === 'custom') manager.capture(scene, camera);
    image.render();
    return;
  }
  image.reset();
  if (c.mode === 'custom') manager.capture(scene, camera);
  renderer.render(scene, camera);
}

/** Couverture écran réelle (fraction de pixels couverts par le verre), estimée par projection des sphères. */
function coverage(c: Cfg): number {
  if (c.mode === 'none') return 0;
  if (c.studio && studio) {
    // Silhouette de la bouteille (rayon × hauteur en pixels) : la scène studio n'a pas de sphère de référence.
    const d = studioCam.position.distanceTo(STUDIO_TARGET);
    const k = (H / 2) / (d * Math.tan((studioCam.fov * Math.PI / 180) / 2));
    return Math.min(1, (2 * studio.bottle.radius * k) * (studio.bottle.height * k) / (W * H));
  }
  const d = camera.position.distanceTo(meshes[0]!.position);
  const rPx = c.radius / (d * Math.tan((camera.fov * Math.PI / 180) / 2)) * (H / 2);
  return Math.min(1, (c.G * Math.PI * rPx * rPx) / (W * H));
}

const queue = (renderer.backend as unknown as { device: { queue: { onSubmittedWorkDone(): Promise<void> } } }).device.queue;

interface Acc { cfg: Cfg; per: number[]; cpu: number[]; coverage: number }

/** Un passage : préparation, chauffe saturée ~400 ms, puis `batches` lots de `n` frames d'affilée. */
async function sample(acc: Acc, batches = 3, n = 60): Promise<void> {
  const c = acc.cfg;
  setup(c);
  acc.coverage = coverage(c); // calculée sur la scène de CETTE configuration
  await renderer.compileAsync(scene, camera);
  if (c.studio) await studio?.prepare();
  if (c.typo && typo) { typo.image.configure({ ...IMAGE_FLAGS_OFF, ...c.image }); await typo.image.prepare(); }
  const t0 = performance.now();
  while (performance.now() - t0 < (n >= 20 ? 400 : 0)) { for (let i = 0; i < 10; i++) frame(c); await queue.onSubmittedWorkDone(); }
  for (let b = 0; b < batches; b++) {
    const a = performance.now();
    for (let i = 0; i < n; i++) frame(c);
    const s1 = performance.now();
    await queue.onSubmittedWorkDone();
    const e = performance.now();
    acc.per.push((e - a) / n); acc.cpu.push((s1 - a) / n);
  }
}

const med = (v: number[]) => { const t = [...v].sort((a, b) => a - b); const m = t.length >> 1; return t.length % 2 ? t[m]! : (t[m - 1]! + t[m]!) / 2; };
function summarize(acc: Acc) {
  const c = acc.cfg, frameMs = med(acc.per), cpuMs = med(acc.cpu);
  return {
    name: c.name, frameMs: +frameMs.toFixed(3), minMs: +Math.min(...acc.per).toFixed(3), cpuMs: +cpuMs.toFixed(3),
    // Si la soumission CPU prend presque tout le temps du lot, le GPU n'est pas le facteur limitant.
    bound: cpuMs > 0.85 * frameMs ? 'CPU' : 'GPU', batches: acc.per.length,
    coverage: +acc.coverage.toFixed(3), renders: c.mode === 'custom' ? (c.share ? 1 : c.G) + (c.backside ? c.G : 0) + 1 + (c.caustics && !c.static ? 2 + 5 * c.G : 0) + (c.shadows ? 1 : 0) : 1,
  };
}

// v2.1 = une capture clean par groupe + chaîne de mips complète ; v2.2 = capture partagée + mips plafonnées à 8.
const v21 = { share: false, maxMip: 0 }, v22 = { share: true, maxMip: 8 };
const base: Cfg = { name: '', mode: 'custom', G: 1, samples: 8, dispersion: 0.25, roughness: 0, backside: true, radius: 1.05, blur: 0.2, caustics: 0, gi: false, ...v22 };
const CFGS: Cfg[] = [
  { ...base, name: 'référence sans verre', mode: 'none' },
  { ...base, name: 'natif G1', mode: 'native' },
  { ...base, name: 'natif G4', mode: 'native', G: 4, radius: 0.55 },
  { ...base, name: 'custom G1 v2.1', ...v21 },
  { ...base, name: 'custom G1 v2.2' },
  { ...base, name: 'custom G2 v2.1', G: 2, radius: 0.8, ...v21 },
  { ...base, name: 'custom G2 v2.2', G: 2, radius: 0.8 },
  { ...base, name: 'custom G4 v2.1', G: 4, radius: 0.55, ...v21 },
  { ...base, name: 'custom G4 v2.2', G: 4, radius: 0.55 },
  { ...base, name: 'custom G4 v2.2 mips 6', G: 4, radius: 0.55, maxMip: 6 },
  { ...base, name: 'custom G4 v2.2 partage seul', G: 4, radius: 0.55, maxMip: 0 },
  { ...base, name: 'custom G1 v2.2 s8 sans flou', blur: 0 },
  { ...base, name: 'custom G1 v2.2 s1 sans flou', samples: 1, blur: 0 },
  { ...base, name: 'custom G1 + caustiques blanches', caustics: 1 },
  { ...base, name: 'custom G1 + caustiques RGB', caustics: 3 },
  { ...base, name: 'custom G4 + caustiques RGB', G: 4, radius: 0.55, caustics: 3 },
  { ...base, name: 'custom G1 + nœud opaque (sans GI)', knot: true },
  { ...base, name: 'custom G1 + GI DDGI', gi: true },
  { ...base, name: 'custom G1 + GI + caustiques RGB', gi: true, caustics: 3 },
  { ...base, name: 'custom G1 + GI + caustiques RGB, scène statique', gi: true, caustics: 3, static: true },
  { ...base, name: 'custom G1 + nœud + ombres PCSS 1°', knot: true, shadows: true },
  { ...base, name: 'custom bouteille G1 (sans bulles)', bottle: true, radius: 0.12 },
  { ...base, name: 'custom bouteille G1 + bulles CO₂', bottle: true, bubbles: true, radius: 0.12 },
  // Diffusion dans le liquide (C17) : à comparer à « + milieu C10 » mesuré dans la même exécution (coût de la marche de 8 pas).
  { ...base, name: 'custom bouteille G1 + milieu C10', bottle: true, medium: true, radius: 0.12 },
  { ...base, name: 'custom bouteille G1 + milieu + diffusion', bottle: true, medium: true, scatter: true, radius: 0.12 },
  // Pipeline d'image (C16) : à comparer à « custom G1 v2.2 » mesuré dans la même exécution (?aa=off recommandé).
  { ...base, name: 'custom G1 v2.2 + pipeline seul', image: {} },
  { ...base, name: 'custom G1 v2.2 + pipeline + TRAA', image: { traa: true } },
  { ...base, name: 'custom G1 v2.2 + pipeline + TRAA + bloom + DoF', image: { traa: true, bloom: true, dof: true } },
  { ...base, name: 'custom G1 v2.2 + pipeline + TRAA + bloom + DoF + SSR', image: { traa: true, bloom: true, dof: true, ssr: true } },
  // Studio complet (C18) : page Studio entière (décor, verre, givre, étiquette, bulles, flaque, TRAA, DoF, bloom, SSR), scène
  // animée. À mesurer en ?aa=off (le pipeline exige le MSAA coupé), en 2560×1440 puis en 3840×2160.
  { ...base, name: 'studio complet (tout actif, scène animée)', mode: 'custom', studio: true },
  // Typographie en cartes volantes (C19), séquence B en vol, cumulatives. À mesurer avec ?aa=off (pipeline).
  { ...base, name: 'typo : cartes seules', mode: 'none', typo: true, image: {} },
  { ...base, name: 'typo : + DoF + TRAA', mode: 'none', typo: true, image: { traa: true, dof: true } },
  { ...base, name: 'typo : + flou de mouvement', mode: 'none', typo: true, image: { traa: true, dof: true, motionBlur: true } },
  { ...base, name: 'typo : + aberration + bloom', mode: 'none', typo: true, image: { traa: true, dof: true, motionBlur: true, chroma: true, bloom: true } },
];

type Row = ReturnType<typeof summarize>;
/** Passages entrelacés : chaque tour mesure toutes les configurations, pour répartir dérive thermique et fréquence. */
async function run(names?: string[], rounds = 4, onProgress?: (rows: Row[], done: number, total: number) => void, batches = 3, n = 60): Promise<Row[]> {
  const accs: Acc[] = CFGS.filter((c) => !names || names.includes(c.name)).map((cfg) => ({ cfg, per: [], cpu: [], coverage: 0 }));
  const total = rounds * accs.length; let done = 0;
  for (let r = 0; r < rounds; r++) {
    for (const acc of (r % 2 ? [...accs].reverse() : accs)) {
      await sample(acc, batches, n);
      done++;
      onProgress?.(accs.filter((a) => a.per.length).map(summarize), done, total);
    }
  }
  return accs.map(summarize);
}
(window as unknown as { __bench: unknown }).__bench = { run, names: CFGS.map((c) => c.name), manager, renderer, scene, camera, meshes: () => meshes,
  // Résolution de mesure (même effet que le menu) : pour les lancements scriptés.
  setRes(w: number, h: number) { W = w; H = h; renderer.setSize(W, H, false); camera.aspect = W / H; camera.updateProjectionMatrix(); } };

// ------------------------------------------------------------------ interface
const $ = (id: string) => document.getElementById(id) as HTMLElement;
const tbody = $('rows'), btn = $('run') as HTMLButtonElement, copyBtn = $('copy') as HTMLButtonElement, status = $('status');
const resSel = $('res') as HTMLSelectElement;
let results: Row[] = [];
type Adapter = { info?: { vendor?: string; architecture?: string } } | null;
const gpu = (navigator as unknown as { gpu: { requestAdapter(): Promise<Adapter> } }).gpu;
const adapterInfo = await gpu.requestAdapter().then((a) => a ? `${a.info?.vendor ?? '?'} ${a.info?.architecture ?? ''}`.trim() : 'inconnu');
const deviceLine = () => `${adapterInfo} · ${W}×${H} px physiques · débit en lots saturés (v2)`;
$('device').textContent = deviceLine();

function render(rows: Row[]): void {
  const ref = rows.find((r) => r.name === 'référence sans verre')?.frameMs ?? null;
  tbody.replaceChildren();
  for (const r of rows) {
    const tr = document.createElement('tr');
    const over = ref === null || r.name === 'référence sans verre' ? '—' : (r.frameMs - ref).toFixed(3);
    for (const v of [r.name, r.frameMs.toFixed(3), r.minMs.toFixed(3), r.cpuMs.toFixed(3), r.bound, over, `${Math.round(r.coverage * 100)} %`, String(r.renders)]) {
      const td = document.createElement('td'); td.textContent = v; if (v === 'CPU') td.className = 'warn'; tr.append(td);
    }
    tbody.append(tr);
  }
}
btn.addEventListener('click', async () => {
  btn.disabled = true; copyBtn.disabled = true; resSel.disabled = true; results = [];
  const [w, h] = resSel.value.split('x').map(Number) as [number, number];
  W = w; H = h; renderer.setSize(W, H, false); camera.aspect = W / H; camera.updateProjectionMatrix();
  $('device').textContent = deviceLine();
  try {
    results = await run(undefined, 4, (rows, done, total) => { render(rows); status.textContent = `${done} / ${total} passages (4 tours entrelacés)`; });
    render(results);
    status.textContent = 'Terminé. Copiez les résultats et collez-les dans la conversation.';
    copyBtn.disabled = false;
  } catch (e) { status.textContent = `Erreur : ${(e as Error).message}`; }
  btn.disabled = false; resSel.disabled = false;
});
copyBtn.addEventListener('click', async () => {
  const text = JSON.stringify({ device: $('device').textContent, ua: navigator.userAgent, method: 'v2 saturated batches: 4 rounds x 3 batches x 60 frames, onSubmittedWorkDone', results }, null, 1);
  try { await navigator.clipboard.writeText(text); status.textContent = 'Résultats copiés.'; }
  catch { const ta = $('json') as HTMLTextAreaElement; ta.hidden = false; ta.value = text; ta.select(); status.textContent = 'Copie bloquée : sélectionnez le texte ci-dessous.'; }
});
setup(CFGS[4]!); await renderer.compileAsync(scene, camera); frame(CFGS[4]!);
btn.disabled = false;
status.textContent = 'Prêt. Environ une minute ; gardez l’onglet visible et évitez d’autres charges GPU.';
