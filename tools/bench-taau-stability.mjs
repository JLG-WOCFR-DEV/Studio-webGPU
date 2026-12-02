// Banc de stabilité de l'anticrénelage temporel, caméra fixe : après convergence, la même vue rendue image après image
// doit rester la même. Le décalage sous-pixel change à chaque image ; ce qui en sort (scintillement des arêtes, grain des
// effets tirés au sort) se mesure ici.
//
// Pour chaque scène et chaque mode (100 % TRAA, 67 % TAAU standard, 67 % TAAU « mouvement net ») : `?noloop`, caméra
// posée, CONVERGE images rendues, puis FRAMES images consécutives relues (luminance du canevas, 0–255).
//   - stabilité : PSNR moyen entre deux images consécutives (plus haut = plus stable) ;
//   - scintillement : écart type par pixel sur les FRAMES images, moyenne et 99e centile (arêtes) ;
//   - justesse : PSNR de la moyenne des FRAMES images contre celle du 100 % (dans la même page de référence).
// Sortie : shots/taau-stability.json et une ligne par mesure.
//   PW_GPU=1 PW_CHROMIUM=<chrome.exe> PORT=<port> node tools/run-tests.mjs tools/bench-taau-stability.mjs
// BENCH_PAGE (studio.html), BENCH_SCENES (« |objet=boule|… », vide = bouteille), BENCH_MODES (« 100,67,67m »), BENCH_RES.
import fs from 'node:fs';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';

const port = process.env.PORT ?? 5173;
const pageName = process.env.BENCH_PAGE ?? 'studio.html';
const W = 1280, H = 720, CONVERGE = Number(process.env.BENCH_CONVERGE ?? 120), FRAMES = Number(process.env.BENCH_FRAMES ?? 16);
const scenes = (process.env.BENCH_SCENES ?? '|objet=boule|objet=dragon|objet=prisme|givre=0.4').split('|');
const res = process.env.BENCH_RES ?? '0.67';
const modes = (process.env.BENCH_MODES ?? '100,67,67m').split(',').map((m) => ({
  name: m, query: m === '100' ? 'res=1' : `res=${res}${m.includes('m') ? '&taau=mouvement' : ''}`,
}));
// BENCH_VARIANTS : « nom=code;nom=code » ajoute des modes 67m réglés à chaud (ex. « w02=taau.currentFrameWeight=0.02 »).
for (const v of (process.env.BENCH_VARIANTS ?? '').split(';').filter(Boolean)) {
  const i = v.indexOf('=');
  modes.push({ name: `67m-${v.slice(0, i)}`, query: `res=${res}&taau=mouvement`, tweak: v.slice(i + 1) });
}
const browser = await chromium.launch(launchOptions());

async function run(sceneQuery, mode) {
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/404|favicon|Failed to load resource/.test(m.text())) errors.push(m.text()); });
  // BENCH_LIVE=1 : boucle réelle de la page (temps qui avance, effets animés, résolution choisie), caméra libre immobile ;
  // les images sont relues à chaque rafraîchissement, après le rendu de la page.
  const live = process.env.BENCH_LIVE === '1';
  const q = [live ? 'vue=libre' : 'noloop', 'veille=0', sceneQuery, mode.query].filter(Boolean).join('&');
  await page.goto(`http://localhost:${port}/dist/${pageName}?${q}`);
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 240000 });
  if (live) await page.waitForTimeout(Number(process.env.BENCH_SETTLE ?? 6000));
  const r = await page.evaluate(async ({ W, H, CONVERGE, FRAMES, tweak, live }) => {
    const S = window.__studio, queue = S.renderer.backend.device.queue;
    // BENCH_TWEAK : réglages de la TAAU « mouvement net » (variable `taau`, uniformes), pour comparer des variantes.
    const taau = S.bs.image.motionTaau;
    if (tweak && taau) new Function('taau', 'S', tweak)(taau, S);
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d', { willReadFrequently: true });
    if (!live) {
      S.controls.enableDamping = false;
      S.controls.update();
      for (let i = 0; i < CONVERGE; i++) { S.render(); if (i % 8 === 7) await queue.onSubmittedWorkDone(); }
    } else if (tweak) for (let i = 0; i < 240; i++) await new Promise((r) => requestAnimationFrame(r));
    const frames = [];
    // Boucle réelle : le canevas WebGPU n'est lisible que dans la tâche qui l'a rendu ; on relit juste après le rendu de
    // la scène par la page (bs.render), sans rien changer à son déroulement.
    let grab = null;
    if (live) {
      const orig = S.bs.render.bind(S.bs);
      S.bs.render = (...a) => { orig(...a); if (grab) { g.drawImage(S.renderer.domElement, 0, 0, W, H); const r = grab; grab = null; r(); } };
    }
    for (let k = 0; k < FRAMES; k++) {
      if (live) await new Promise((r) => { grab = r; });
      else { S.render(); g.drawImage(S.renderer.domElement, 0, 0, W, H); }
      if (!live) await queue.onSubmittedWorkDone();
      const d = g.getImageData(0, 0, W, H).data, lum = new Float32Array(W * H);
      for (let i = 0; i < W * H; i++) lum[i] = 0.2126 * d[4 * i] + 0.7152 * d[4 * i + 1] + 0.0722 * d[4 * i + 2];
      frames.push(lum);
    }
    const N = W * H, mean = new Float32Array(N), sd = new Float32Array(N);
    for (const f of frames) for (let i = 0; i < N; i++) mean[i] += f[i] / FRAMES;
    for (const f of frames) for (let i = 0; i < N; i++) sd[i] += (f[i] - mean[i]) ** 2 / FRAMES;
    for (let i = 0; i < N; i++) sd[i] = Math.sqrt(sd[i]);
    let pair = 0;
    for (let k = 1; k < FRAMES; k++) {
      let s = 0; const a = frames[k - 1], b = frames[k];
      for (let i = 0; i < N; i++) s += (a[i] - b[i]) ** 2;
      pair += 10 * Math.log10((255 * 255) / Math.max(1e-6, s / N));
    }
    const sorted = Float32Array.from(sd).sort();
    let avg = 0; for (let i = 0; i < N; i++) avg += sd[i];
    // Carte du scintillement (×16, plafonnée) pour voir où il se trouve.
    const m = document.createElement('canvas'); m.width = W / 2; m.height = H / 2;
    const mg = m.getContext('2d'), img = mg.createImageData(W / 2, H / 2);
    for (let y = 0; y < H / 2; y++) for (let x = 0; x < W / 2; x++) {
      const v = Math.min(255, 16 * sd[2 * y * W + 2 * x]), o = 4 * (y * (W / 2) + x);
      img.data[o] = v; img.data[o + 1] = v * 0.6; img.data[o + 2] = 0; img.data[o + 3] = 255;
    }
    mg.putImageData(img, 0, 0);
    const image = S.bs.image;
    return {
      mean: Array.from(mean, (v) => Math.round(v * 8) / 8), stability: pair / (FRAMES - 1), flicker: avg / N, flicker99: sorted[Math.floor(N * 0.99)], flicker999: sorted[Math.floor(N * 0.999)],
      map: m.toDataURL('image/png'), taau: image.upscalingActive, scale: image.renderScale,
    };
  }, { W, H, CONVERGE, FRAMES, tweak: mode.tweak ?? '', live });
  r.errors = errors;
  await page.close();
  return r;
}

const psnr = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += (a[i] - b[i]) ** 2; return 10 * Math.log10(255 * 255 / (s / a.length)); };
const out = [];
fs.mkdirSync('shots/taau-stability', { recursive: true });
try {
  for (const scene of scenes) {
    let ref = null;
    for (const mode of modes) {
      const r = await run(scene, mode);
      if (mode.name === '100') ref = r.mean;
      const row = {
        scene: scene || 'bouteille', mode: mode.name, taau: r.taau, scale: r.scale,
        stabiliteDb: +r.stability.toFixed(2), scintillement: +r.flicker.toFixed(3), scintillement99: +r.flicker99.toFixed(2), scintillement999: +r.flicker999.toFixed(2),
        justesseDb: ref && mode.name !== '100' ? +psnr(r.mean, ref).toFixed(2) : null, erreurs: r.errors.slice(0, 3),
      };
      fs.writeFileSync(`shots/taau-stability/${(scene || 'bouteille').replace(/[^a-z0-9]+/gi, '_')}-${mode.name}.png`, Buffer.from(r.map.split(',')[1], 'base64'));
      out.push(row);
      console.log(JSON.stringify(row));
    }
  }
} finally { await browser.close(); }
fs.writeFileSync('shots/taau-stability.json', JSON.stringify({ date: new Date().toISOString(), W, H, CONVERGE, FRAMES, res, rows: out }, null, 1));
