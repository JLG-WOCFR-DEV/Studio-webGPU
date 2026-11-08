// Comparatif Mutracer / three-gpu-pathtracer sur la page Studio : même scène, même caméra, mêmes rebonds, même définition.
// Serveur attendu sur PORT (5360) et page dist/studio-pt.html (node tools/build-pt-compare.mjs).
//
//   PW_GPU=1 PW_CHROMIUM="C:/Program Files/Google/Chrome/Application/chrome.exe" node tools/bench-pathtracers.mjs
//
// Variables : BENCH_SCENES (noms séparés par des virgules), BENCH_ENGINES, BENCH_SPP (cible de la référence),
// BENCH_BUDGET (budget de Mutracer en ms), BENCH_MODES=0 (sans balayage des budgets), BENCH_STEPS (paliers en spp), BENCH_STEPS_MUTRACER, BENCH_STEPS_THREE_GPU (paliers propres à un moteur), BENCH_THROUGHPUT (s), BENCH_DENOISE (spp, 0 : sans), BENCH_WIDTH, BENCH_HEIGHT, BENCH_OUT (dossier), BENCH_ROUNDS (ordres alternés).
//
// Pour chaque moteur et scène : temps jusqu'à la première image, débit (sans aucune capture), fluidité de l'orbite, courbe
// de convergence (paliers de spp, PSNR contre la référence du moteur lui-même, temps hors capture) et débruitage OIDN.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execSync } from 'node:child_process';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';

const PORT = process.env.PORT ?? '5360';
const W = Number(process.env.BENCH_WIDTH ?? 1280), H = Number(process.env.BENCH_HEIGHT ?? 720);
const OUT = process.env.BENCH_OUT ?? 'shots/pathtracers';
const REF_SPP = Number(process.env.BENCH_SPP ?? 2048);
const STEPS = (process.env.BENCH_STEPS ?? '16,64,256').split(',').map(Number);
/** Paliers d'un moteur : BENCH_STEPS_THREE_GPU permet de pousser le moteur rapide jusqu'à une qualité comparable. */
const stepsOf = (engine) => { const own = process.env[`BENCH_STEPS_${engine.replace('-', '_').toUpperCase()}`]; return own ? own.split(',').map(Number) : STEPS; };
const THROUGHPUT_S = Number(process.env.BENCH_THROUGHPUT ?? 15);
const DENOISE_SPP = Number(process.env.BENCH_DENOISE ?? 64);
const RESULTS = process.env.BENCH_RESULTS ?? 'results.json';
const BUDGET = Number(process.env.BENCH_BUDGET ?? 0), NO_MODES = process.env.BENCH_MODES === '0';
const QUIET_LOAD = Number(process.env.BENCH_QUIET_LOAD ?? 12), QUIET_CHECKS = 5, QUIET_TIMEOUT = Number(process.env.BENCH_QUIET_TIMEOUT ?? 900);
const ROUNDS = Number(process.env.BENCH_ROUNDS ?? 2);
const ENGINES = (process.env.BENCH_ENGINES ?? 'mutracer,three-gpu').split(',');
const BOUNCES = Number(process.env.BENCH_BOUNCES ?? 8);
const REF_TIMEOUT = Number(process.env.BENCH_REF_TIMEOUT ?? 300);

/** Scènes : requête de la page, caméra (position, cible). */
const ALL_SCENES = {
  bouteille: { query: 'modele=c9', camera: [[1.1, 0.75, 2.2], [0, 0.5, 0]] },
  'lady-million': { query: 'objet=lady-million', camera: [[0.9, 0.7, 1.8], [0, 0.35, 0]] },
  canette: { query: 'objet=canette', camera: [[1.0, 0.7, 1.9], [0, 0.45, 0]] },
  biere: { query: 'objet=biere-blonde', camera: [[1.0, 0.7, 2.0], [0, 0.5, 0]] },
};
const SCENES = (process.env.BENCH_SCENES ?? 'bouteille').split(',');

fs.mkdirSync(OUT, { recursive: true });

// ---------------------------------------------------------------- PNG 8 bits → RGB (décodage minimal, sans dépendance)
function decodePNG(buf) {
  let p = 8, w = 0, h = 0, bpp = 4;
  const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), type = buf.toString('latin1', p + 4, p + 8), data = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); const ct = data[9]; bpp = ct === 6 ? 4 : ct === 2 ? 3 : 0; if (data[8] !== 8 || !bpp) throw new Error(`PNG non géré : ${data[8]} bits, type ${ct}`); }
    else if (type === 'IDAT') idat.push(data);
    p += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat)), stride = w * bpp, px = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[dst + x - bpp] : 0, b = y ? px[dst + x - stride] : 0, c = x >= bpp && y ? px[dst + x - stride - bpp] : 0;
      const v = raw[src + x];
      let r;
      if (f === 0) r = v; else if (f === 1) r = v + a; else if (f === 2) r = v + b; else if (f === 3) r = v + ((a + b) >> 1);
      else { const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c); r = v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); }
      px[dst + x] = r & 255;
    }
  }
  return { w, h, bpp, px };
}
/** PSNR (dB) sur RVB 8 bits. */
function psnr(a, b) {
  if (a.w !== b.w || a.h !== b.h) throw new Error(`tailles différentes ${a.w}×${a.h} / ${b.w}×${b.h}`);
  let s = 0, n = 0;
  for (let i = 0, j = 0; i < a.px.length; i += a.bpp, j += b.bpp) for (let c = 0; c < 3; c++) { const d = a.px[i + c] - b.px[j + c]; s += d * d; n++; }
  return s === 0 ? Infinity : 10 * Math.log10((255 * 255) / (s / n));
}

// ---------------------------------------------------------------- page
const browser = await chromium.launch({ ...launchOptions() });

async function openPage(engine, sceneName) {
  const sc = ALL_SCENES[sceneName];
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  const errors = [];
  await page.addInitScript(() => {
    window.__devices = [];
    const request = GPUAdapter.prototype.requestDevice;
    GPUAdapter.prototype.requestDevice = async function (...args) { const d = await request.apply(this, args); window.__devices.push(d); return d; };
  });
  page.on('pageerror', (e) => { errors.push(e.message); console.error('[pageerror]', e.message.slice(0, 400)); });
  page.on('console', (m) => { if (m.type() === 'error' || (m.type() === 'warning' && /pathtracer|mutracer|WGSL/i.test(m.text()))) { errors.push(m.text()); console.error(`[${m.type()}]`, m.text().slice(0, 400)); } });
  await page.goto(`http://localhost:${PORT}/dist/studio-pt.html?noloop&nots&aa=off&${sc.query}`);
  await page.waitForFunction(() => document.documentElement.dataset.ready || document.documentElement.dataset.error, null, { timeout: 180000 });
  const err = await page.evaluate(() => document.documentElement.dataset.error);
  if (err) throw new Error(`page : ${err}`);
  // Pleine définition : pas de panneau par-dessus le canevas, caméra fixe, scène figée.
  await page.evaluate(([camPos, camTarget]) => {
    const s = window.__studio;
    document.body.classList.add('bench-pt');
    const st = document.createElement('style');
    st.textContent = '#canvas-host { position: fixed !important; inset: 0 !important; width: 100vw !important; height: 100vh !important; } body > *:not(#canvas-host) { visibility: hidden !important; }';
    document.head.append(st);
    s.controls.enableDamping = false;
    s.camera.position.set(...camPos); s.controls.target.set(...camTarget); s.controls.update();
    s.camera.aspect = innerWidth / innerHeight; s.camera.updateProjectionMatrix();
    s.seek?.(0);
    s.camera.position.set(...camPos); s.controls.target.set(...camTarget); s.controls.update();
  }, sc.camera);
  return { page, errors, engine };
}

/** Lance le moteur et mesure la préparation ; renvoie les temps et le GPU. */
async function startEngine(page, engine, spp, denoise) {
  return page.evaluate(async ({ engine, spp, denoise, bounces }) => {
    const s = window.__studio;
    const a = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    const gpu = a ? `${a.info.vendor} ${a.info.architecture} ${a.info.description}` : '?';
    const t0 = performance.now();
    const p = s.selectRenderer(engine);
    // Les réglages suivent la sélection : `pt` désigne le nouveau moteur dès que la sélection a commencé.
    await new Promise((r) => setTimeout(r, 0));
    await p;
    const pt = s.pt;
    pt.denoise = denoise; pt.maxSamples = spp; pt.bounces = bounces; pt.resolution = 1; pt.bloom = 0; pt.toneMapping = 'aces'; pt.exposure = 1;
    window.__t0 = t0;
    return { gpu, selected: performance.now() - t0, status: pt.status, error: pt.error };
  }, { engine, spp, denoise, bounces: BOUNCES });
}
const firstSample = (page) => page.evaluate(async () => {
  const pt = window.__studio.pt;
  for (;;) {
    if (pt.status === 'error' || pt.error) return { error: pt.error };
    if (pt.samples > 0) return { ms: performance.now() - window.__t0, samples: pt.samples, status: pt.status };
    if (performance.now() - window.__t0 > 170000) return { error: 'délai dépassé', status: pt.status };
    await new Promise((r) => setTimeout(r, 25));
  }
});
const stateOf = (page) => page.evaluate(() => { const pt = window.__studio.pt; return { samples: pt.samples, status: pt.status, ms: performance.now() - window.__t0, error: pt.error }; });
async function grab(page, file) {
  const b64 = await page.evaluate(async () => {
    const blob = await window.__studio.pt.capture();
    if (!blob) return null;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let s = '';
    for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return btoa(s);
  });
  if (!b64) throw new Error('capture vide');
  const buf = Buffer.from(b64, 'base64');
  if (file) fs.writeFileSync(file, buf);
  return buf;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const gpuLoad = () => { try { return execSync('nvidia-smi --query-gpu=utilization.gpu,memory.used --format=csv,noheader,nounits', { encoding: 'utf8' }).trim(); } catch { return '?'; } };

/**
 * Les compteurs des moteurs avancent à l'envoi des commandes, pas à la fin du calcul : au lancement, Mutracer envoie des
 * dizaines d'échantillons avant d'avoir mesuré leur coût, puis le GPU rattrape ce retard pendant 20 à 30 s. On attend donc la
 * fin du travail envoyé avant d'arrêter un chronomètre ou de commencer une mesure.
 */
const drain = (page) => page.evaluate(() => Promise.all(window.__devices.map((d) => d.queue.onSubmittedWorkDone())).then(() => 0));
/** Charge 3D des autres programmes (%), par processus : nvidia-smi ne dit pas qui occupe le GPU. */
function otherGpu() {
  if (process.platform !== 'win32') return null;
  try {
    const ps = String.raw`(Get-Counter '\GPU Engine(*engtype_3D)\Utilization Percentage').CounterSamples | Where-Object CookedValue -gt 1 | ForEach-Object { if ($_.InstanceName -match 'pid_(\d+)') { '{0} {1:n0}' -f (Get-Process -Id $Matches[1] -ErrorAction SilentlyContinue).ProcessName, $_.CookedValue } }`;
    const out = execSync(`powershell -NoProfile -EncodedCommand ${Buffer.from(ps, 'utf16le').toString('base64')}`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return out.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^chrome /.test(l)).join(', ');
  } catch { return '?'; }
}
/** Débit établi : file du GPU vidée, puis échantillons relevés sans capture ni autre lecture du GPU. */
async function throughput(page, seconds) {
  await drain(page);
  const a = await stateOf(page);
  await sleep(seconds * 1000);
  const b = await stateOf(page);
  return { spp: b.samples - a.samples, seconds: (b.ms - a.ms) / 1000, sppPerSec: (b.samples - a.samples) / ((b.ms - a.ms) / 1000) };
}
/** Attend la fin de la cible posée par `restart` ; renvoie le temps de calcul (s), redémarrage compris, hors capture. */
async function runTo(page, n, timeout = REF_TIMEOUT) {
  return page.evaluate(async ({ n, timeout }) => {
    const pt = window.__studio.pt, t0 = window.__tRestart;
    for (;;) {
      if (pt.error) throw new Error(pt.error);
      if (pt.samples >= n && pt.status === 'finished') return { seconds: (performance.now() - t0) / 1000, samples: pt.samples, status: pt.status };
      if ((performance.now() - t0) / 1000 > timeout) return { seconds: (performance.now() - t0) / 1000, samples: pt.samples, status: pt.status, timedOut: true };
      await new Promise((r) => setTimeout(r, 30));
    }
  }, { n, timeout });
}
/**
 * Repart de zéro avec la cible `n` : déplacement infime de la caméra, attendu jusqu'à ce que le moteur l'ait pris en compte.
 * (Abaisser la cible sous le compte en cours ne termine pas le calcul de Mutracer.)
 */
async function restart(page, n) {
  await page.evaluate(async (n) => {
    const s = window.__studio, pt = s.pt;
    window.__tRestart = performance.now();
    pt.maxSamples = n;
    s.camera.position.x += 1e-5; s.camera.updateMatrixWorld();
    const t0 = performance.now();
    while (pt.samples >= n && performance.now() - t0 < 5000) await new Promise((r) => requestAnimationFrame(r));
  }, n);
}
/** Images affichées par seconde pendant une orbite de la caméra (aperçu en mouvement). */
const orbit = (page, seconds) => page.evaluate(async (seconds) => {
  const s = window.__studio, p0 = s.camera.position.clone(), t = s.controls.target, r = Math.hypot(p0.x - t.x, p0.z - t.z), a0 = Math.atan2(p0.z - t.z, p0.x - t.x);
  const t0 = performance.now(); let frames = 0, worst = 0, last = t0;
  await new Promise((done) => {
    const step = (now) => {
      frames++; worst = Math.max(worst, now - last); last = now;
      const a = a0 + ((now - t0) / 1000) * 0.4;
      s.camera.position.set(t.x + r * Math.cos(a), p0.y, t.z + r * Math.sin(a)); s.camera.lookAt(t);
      if (now - t0 < seconds * 1000) requestAnimationFrame(step); else done();
    };
    requestAnimationFrame(step);
  });
  s.camera.position.copy(p0); s.camera.lookAt(t);
  return { fps: frames / seconds, worstFrameMs: worst };
}, seconds);

/** Attend un GPU calme (une autre session peut l'occuper) : la mesure de vitesse n'a de sens qu'à ce prix. BENCH_QUIET_TIMEOUT borne l'attente sur toute la campagne. */
let quietLeft = QUIET_TIMEOUT;
async function waitQuietGpu() {
  const t0 = Date.now();
  let calm = 0;
  while (calm < QUIET_CHECKS) {
    const load = Number(gpuLoad().split(',')[0]);
    calm = load <= QUIET_LOAD ? calm + 1 : 0;
    if (calm < QUIET_CHECKS) await sleep(2000);
    if (Date.now() - t0 > quietLeft * 1000) { quietLeft = 0; console.log(`  GPU occupé, attente totale de ${QUIET_TIMEOUT} s épuisée (${gpuLoad()}) : mesure lancée quand même`); return { waited: (Date.now() - t0) / 1000, quiet: false }; }
  }
  quietLeft -= (Date.now() - t0) / 1000;
  return { waited: (Date.now() - t0) / 1000, quiet: true };
}
const firstAfterRestart = (page) => page.evaluate(async () => {
  const pt = window.__studio.pt, t0 = window.__tRestart;
  for (;;) {
    if (pt.error) return { error: pt.error };
    if (pt.samples > 0 && pt.status !== 'previewing') return { seconds: (performance.now() - t0) / 1000 };
    if (performance.now() - t0 > 170000) return { error: 'délai dépassé' };
    await new Promise((r) => setTimeout(r, 20));
  }
});
/** Référence indépendante : autre partie de la séquence d'échantillons que celle des images jugées. */
async function reference(page, engine, n) {
  return page.evaluate(async ({ engine, n, timeout }) => {
    const pt = window.__studio.pt, t0 = performance.now();
    if (engine === 'mutracer') {
      await pt.session.loop.converge({ samples: n, sampleSequenceOffset: 100000, timeoutMs: 7200000 });
      return { seconds: (performance.now() - t0) / 1000, samples: pt.samples };
    }
    const tr = pt.session.engine;
    tr.stableNoise = false;
    tr._pathTracer.seed = 100000;
    pt.maxSamples = n;
    window.__studio.camera.position.x += 1e-5; window.__studio.camera.updateMatrixWorld();
    await new Promise((r) => setTimeout(r, 500));
    for (;;) {
      if (pt.error) throw new Error(pt.error);
      if (pt.samples >= n && pt.status === 'finished') return { seconds: (performance.now() - t0) / 1000, samples: pt.samples };
      if ((performance.now() - t0) / 1000 > timeout) return { seconds: (performance.now() - t0) / 1000, samples: pt.samples, timedOut: true };
      await new Promise((r) => setTimeout(r, 50));
    }
  }, { engine, n, timeout: REF_TIMEOUT });
}
/** Réglages de débit : budget de temps par image propre à chaque moteur. */
const MODES = { mutracer: [21, 66, 200], 'three-gpu': [16, 66, 200] };
async function modes(page, engine) {
  const out = [];
  for (const budget of MODES[engine]) {
    await page.evaluate(({ engine, budget }) => {
      const pt = window.__studio.pt;
      if (engine === 'mutracer') pt.session.loop.final.timeBudgetMs = budget; else pt.session.engine.targetFrameTime = budget;
    }, { engine, budget });
    await restart(page, 1e7);
    const f = await firstAfterRestart(page);
    if (f.error) throw new Error(f.error);
    await sleep(2000);
    const t = await throughput(page, 12);
    out.push({ budgetMs: budget, ...t });
    console.log(`  budget ${budget} ms : ${t.sppPerSec.toFixed(1)} spp/s`);
  }
  return out;
}

const report = { date: new Date().toISOString(), viewport: [W, H], bounces: BOUNCES, referenceSpp: REF_SPP, rounds: ROUNDS, steps: STEPS,
  protocol: 'Chaque palier est un calcul complet et séparé (redémarrage compris, capture exclue). Référence : même moteur, autre partie de la séquence d échantillons. Ordres alternés.',
  runs: [], errors: [] };
const save = () => fs.writeFileSync(path.join(OUT, RESULTS), JSON.stringify(report, null, 2));
const refs = new Map();

try {
  for (const sceneName of SCENES) {
    const dir = path.join(OUT, sceneName);
    fs.mkdirSync(dir, { recursive: true });
    // Référence d'abord : les paliers de toutes les passes s'y comparent.
    for (const engine of ENGINES) {
      if (!REF_SPP) break;
      // Référence déjà calculée : elle ne dépend pas de la charge du GPU, seules les passes de vitesse sont à refaire.
      const known = path.join(dir, `${engine}-reference.png`);
      if (fs.existsSync(known)) { refs.set(`${sceneName}/${engine}`, decodePNG(fs.readFileSync(known))); console.log(`\n== ${sceneName} · ${engine} · référence reprise`); continue; }
      const quiet = await waitQuietGpu();
      console.log(`\n== ${sceneName} · ${engine} · référence ${REF_SPP} spp (GPU ${gpuLoad()}, attente ${quiet.waited.toFixed(0)} s)`);
      const { page } = await openPage(engine, sceneName);
      await startEngine(page, engine, 1e7, false);
      const f = await firstSample(page);
      if (f.error) throw new Error(f.error);
      const r = await reference(page, engine, REF_SPP);
      const buf = await grab(page, path.join(dir, `${engine}-reference.png`));
      refs.set(`${sceneName}/${engine}`, decodePNG(buf));
      report[`ref:${sceneName}/${engine}`] = r;
      console.log('  ', JSON.stringify(r));
      await page.close();
      save();
    }
    const ra = refs.get(`${sceneName}/mutracer`), rb = refs.get(`${sceneName}/three-gpu`);
    if (ra && rb) { report[`crossPsnr:${sceneName}`] = psnr(ra, rb); console.log(`  écart entre références ${psnr(ra, rb).toFixed(1)} dB`); }

    for (let round = 0; round < ROUNDS; round++) {
      for (const engine of round % 2 ? [...ENGINES].reverse() : ENGINES) {
        const quiet = await waitQuietGpu();
        console.log(`\n== ${sceneName} · ${engine} · passe ${round + 1} · GPU avant ${gpuLoad()} (attente ${quiet.waited.toFixed(0)} s)`);
        const { page, errors } = await openPage(engine, sceneName);
        const run = { scene: sceneName, engine, round, quiet, gpuBefore: gpuLoad(), steps: [] };
        report.runs.push(run);
        try {
          Object.assign(run, await startEngine(page, engine, 1e7, false));
          const first = await firstSample(page);
          run.firstSample = first;
          console.log('  première image', JSON.stringify(first), '|', run.gpu);
          if (first.error) throw new Error(first.error);
          await drain(page);
          run.firstSample.drainedMs = (await stateOf(page)).ms;
          if (BUDGET && engine === 'mutracer') {
            run.budgetMs = BUDGET;
            await page.evaluate((b) => { window.__studio.pt.session.loop.final.timeBudgetMs = b; }, BUDGET);
            await restart(page, 1e7);
            await firstAfterRestart(page);
          }
          run.throughput = await throughput(page, THROUGHPUT_S);
          run.gpuDuring = gpuLoad();
          console.log(`  débit ${run.throughput.sppPerSec.toFixed(1)} spp/s · ${((run.throughput.sppPerSec * W * H) / 1e6).toFixed(0)} Mchemins/s · GPU ${run.gpuDuring}`);
          run.preview = await orbit(page, 4);
          await restart(page, 1e7);
          run.firstRestart = await firstAfterRestart(page);
          await restart(page, 1e7);
          run.secondRestart = await firstAfterRestart(page);
          console.log(`  orbite ${run.preview.fps.toFixed(0)} i/s, pire image ${run.preview.worstFrameMs.toFixed(0)} ms · reprise ${run.firstRestart.seconds?.toFixed(1)} s puis ${run.secondRestart.seconds?.toFixed(1)} s`);
          const ref = refs.get(`${sceneName}/${engine}`);
          for (const n of stepsOf(engine)) {
            await restart(page, n);
            const r = await runTo(page, n);
            await drain(page);
            r.seconds = await page.evaluate(() => (performance.now() - window.__tRestart) / 1000);
            const png = await grab(page, round === 0 ? path.join(dir, `${engine}-${n}spp.png`) : null);
            const step = { spp: n, seconds: r.seconds, reached: r.samples, timedOut: r.timedOut, others: otherGpu() };
            if (ref) step.psnr = psnr(decodePNG(png), ref);
            run.steps.push(step);
            console.log(`  ${n} spp en ${r.seconds.toFixed(1)} s${step.psnr ? ` · ${step.psnr.toFixed(1)} dB` : ''}${r.timedOut ? ' (délai dépassé)' : ''}${step.others ? ` · aussi sur le GPU : ${step.others}` : ''}`);
          }
          if (round === 0 && !NO_MODES) run.modes = await modes(page, engine);
          await page.close();
          // Débruitage OIDN : même réseau, mêmes poids, calcul neuf.
          if (round === 0 && DENOISE_SPP) {
            const again = await openPage(engine, sceneName);
            const p2 = again.page;
            await startEngine(p2, engine, 1e7, false);
            const f2 = await firstSample(p2);
            if (f2.error) throw new Error(f2.error);
            await p2.evaluate(() => { window.__studio.pt.denoise = true; });
            await sleep(500);
            await restart(p2, DENOISE_SPP);
            const r = await runTo(p2, DENOISE_SPP);
            const buf = await grab(p2, path.join(dir, `${engine}-${DENOISE_SPP}spp-oidn.png`));
            run.denoised = { spp: DENOISE_SPP, seconds: r.seconds, status: r.status, timedOut: r.timedOut, psnr: ref ? psnr(decodePNG(buf), ref) : null };
            console.log('  OIDN', JSON.stringify(run.denoised));
            await p2.close();
          }
        } catch (e) {
          run.error = e.message;
          report.errors.push(`${sceneName}/${engine}: ${e.message}`);
          console.error('  ÉCHEC', e.message);
          await page.close().catch(() => {});
        }
        run.pageErrors = errors.slice(0, 20);
        save();
      }
    }
  }
} finally {
  await browser.close();
  save();
}
console.log('\nrésultats :', path.join(OUT, RESULTS));
