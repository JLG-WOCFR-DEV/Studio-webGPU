// Suréchantillonnage temporel (TAAU) et résolution dynamique du Studio.
//   PW_GPU=1 PW_CHROMIUM=<chrome.exe> PORT=<port> node tools/run-tests.mjs tools/tests-upscale.mjs
// Sorties : shots/upscale-results.json, shots/upscale-*.png.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';

const W = 1280, H = 720, FRAMES = 48;
const base = `http://localhost:${process.env.PORT ?? 5173}/dist/studio.html?noloop&nots&givre=0`;
const browser = await chromium.launch(launchOptions());
const results = {};
let passed = 0;
const ok = (name, detail) => { passed++; results[name] = detail; console.log(`PASS  ${name}\n      ${JSON.stringify(detail).slice(0, 400)}`); };

async function open(query = '') {
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/404|favicon/.test(m.text())) errors.push(m.text()); });
  await page.goto(base + query);
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 180000 });
  await page.evaluate(() => {
    const S = window.__studio;
    window.gpuErrors = [];
    S.renderer.backend.device.addEventListener('uncapturederror', (e) => window.gpuErrors.push(e.error.message));
    S.controls.enableDamping = false;
    S.camera.position.set(0.9, 0.62, 1.5); S.controls.target.set(0, 0.5, 0); S.controls.update();
  });
  return { page, errors };
}

/** Rend `frames` images fixes, puis relit le canevas agrandi à W × H : luminance réduite, et énergie de détail du centre. */
const measure = (page, frames = FRAMES) => page.evaluate(async ({ frames, W, H }) => {
  const S = window.__studio, queue = S.renderer.backend.device.queue;
  for (let i = 0; i < frames - 1; i++) { S.render(); await queue.onSubmittedWorkDone(); }
  S.render();
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'low';
  g.drawImage(S.renderer.domElement, 0, 0, W, H);
  await queue.onSubmittedWorkDone();
  const d = g.getImageData(0, 0, W, H).data;
  const lum = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) lum[i] = 0.2126 * d[4 * i] + 0.7152 * d[4 * i + 1] + 0.0722 * d[4 * i + 2];
  // Détail : moyenne du gradient dans la moitié centrale (la bouteille, son étiquette, le reflet du socle).
  let detail = 0, n = 0, mean = 0;
  for (let y = H / 4; y < (3 * H) / 4; y++) for (let x = W / 4; x < (3 * W) / 4; x++) {
    const i = y * W + x;
    detail += Math.abs(lum[i + 1] - lum[i - 1]) + Math.abs(lum[i + W] - lum[i - W]); n++;
  }
  for (let i = 0; i < W * H; i++) mean += lum[i];
  const image = S.bs.image, rt = image.scenePass.renderTarget;
  return { lum: Array.from(lum, (v) => Math.round(v * 4) / 4), detail: detail / n, mean: mean / (W * H),
    canvas: [S.renderer.domElement.width, S.renderer.domElement.height], scene: [rt.width, rt.height],
    upscaling: image.upscalingActive, scale: image.renderScale, ready: image.ready, pixelRatio: S.renderer.getPixelRatio() };
}, { frames, W, H });

const psnr = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += (a[i] - b[i]) ** 2; return 10 * Math.log10(255 * 255 / (s / a.length)); };
const brief = ({ lum, ...rest }) => rest;
const shot = (page, name) => page.screenshot({ path: `shots/upscale-${name}.png` });

/** Temps d'une image terminée par le GPU (ms), médiane de 5 lots de 32. */
const frameMs = (page) => page.evaluate(async () => {
  const S = window.__studio, queue = S.renderer.backend.device.queue, out = [];
  for (let k = 0; k < 5; k++) {
    const t0 = performance.now();
    for (let i = 0; i < 32; i++) S.render();
    await queue.onSubmittedWorkDone();
    out.push((performance.now() - t0) / 32);
  }
  return out.sort((a, b) => a - b)[2];
});

try {
  // ---- U1 : pleine résolution, rien ne change.
  const full = await open();
  const ref = await measure(full.page);
  assert.equal(ref.upscaling, false); assert.deepEqual(ref.scene, ref.canvas); assert.deepEqual(ref.canvas, [W, H]);
  await shot(full.page, '100');
  const refMs = await frameMs(full.page);
  ok('U1 pleine résolution : TRAA, scène à la taille du canevas', { ...brief(ref), frameMs: +refMs.toFixed(2) });

  // ---- U2 : 67 % par l'adresse : TAAU, canevas plein, scène et captures réduites, décalage du verre exact.
  const up = await open('&res=0.67');
  const a = await measure(up.page);
  assert.equal(a.upscaling, true); assert.deepEqual(a.canvas, [W, H]);
  assert.deepEqual(a.scene, [Math.floor(W * 0.67), Math.floor(H * 0.67)]);
  assert.equal(a.pixelRatio, ref.pixelRatio, 'Le canevas garde sa résolution');
  const captures = await up.page.evaluate(() => {
    const m = window.__studio.bs.manager;
    return { clean: [...m.cleans.values()].map((c) => [c.target.width, c.target.height, c.scale]), back: m.groups.map((g) => [g.backsideTarget.width, g.backsideTarget.height]) };
  });
  for (const [w, h, s] of captures.clean) { assert.equal(w, Math.round(W * s * 0.67)); assert.equal(h, Math.round(H * s * 0.67)); }
  const jitter = await up.page.evaluate(async () => {
    const S = window.__studio, image = S.bs.image, renderer = S.renderer, original = renderer.render, frames = [];
    let presenting = false;
    renderer.render = function (scene, camera) {
      if (presenting && scene === S.scene && camera === S.camera && this.getRenderTarget() === image.scenePass.renderTarget) {
        frames.push({ p8: camera.projectionMatrix.elements[8], p9: camera.projectionMatrix.elements[9], actual: S.bs.glass.glass.jitterUV.value.toArray() });
      }
      return original.call(this, scene, camera);
    };
    try {
      for (let i = 0; i < 6; i++) {
        const n = frames.length;
        presenting = true; S.render(); presenting = false;
        const e = S.camera.projectionMatrix.elements;
        for (const f of frames.slice(n)) f.expected = [(e[8] - f.p8) / 2, -(e[9] - f.p9) / 2];
        await renderer.backend.device.queue.onSubmittedWorkDone();
      }
    } finally { renderer.render = original; }
    return frames;
  });
  assert.ok(jitter.length >= 6 && jitter.some((f) => f.expected[0] !== 0), 'La TAAU décale la projection');
  for (const f of jitter) for (let i = 0; i < 2; i++) assert.ok(Math.abs(f.actual[i] - f.expected[i]) < 1e-7, JSON.stringify(f));
  await shot(up.page, '67-taau');
  const upMs = await frameMs(up.page);
  ok('U2 67 % : TAAU, canevas plein, scène et captures à 67 %, décalage du verre = décalage de la projection',
    { ...brief(a), captures, jitterMax: Math.max(...jitter.map((f) => Math.abs(f.expected[0]))), frameMs: +upMs.toFixed(2) });

  // ---- U3 : l'ancienne réduction (canevas à 67 %, agrandi par le navigateur), sur la même page.
  const old = await up.page.evaluate(async () => { const S = window.__studio; S.bs.image.setUpscaling(false); await S.bs.image.prepare(); });
  const b = await measure(up.page);
  assert.equal(b.upscaling, false); assert.deepEqual(b.canvas, [Math.floor(W * 0.67), Math.floor(H * 0.67)]);
  await shot(up.page, '67-canevas');
  const oldMs = await frameMs(up.page);
  const q = { taau: { psnr: +psnr(a.lum, ref.lum).toFixed(2), detail: +a.detail.toFixed(3), mean: +a.mean.toFixed(2) },
    canevas: { psnr: +psnr(b.lum, ref.lum).toFixed(2), detail: +b.detail.toFixed(3), mean: +b.mean.toFixed(2), frameMs: +oldMs.toFixed(2) },
    reference: { detail: +ref.detail.toFixed(3), mean: +ref.mean.toFixed(2) } };
  assert.ok(Math.abs(a.mean - ref.mean) < 0.02 * ref.mean + 0.5, `Même luminance moyenne qu'en pleine résolution : ${JSON.stringify(q)}`);
  assert.ok(q.taau.detail > q.canevas.detail, `La TAAU garde plus de détail que le canevas réduit : ${JSON.stringify(q)}`);
  assert.ok(q.taau.psnr > q.canevas.psnr, `La TAAU est plus proche de la pleine résolution : ${JSON.stringify(q)}`);
  ok('U3 à 67 %, la TAAU est plus nette et plus proche de la pleine résolution que le canevas réduit', q);

  // ---- U4 : changement d'échelle à chaud, sans recompilation ; préréglage sans étage avant la TAAU.
  const hot = await up.page.evaluate(async () => {
    const S = window.__studio, image = S.bs.image, queue = S.renderer.backend.device.queue, out = [];
    image.setUpscaling(true); await image.prepare();
    for (const s of [0.5, 0.87, 1, 0.59]) {
      image.setRenderScale(s);
      const ready = image.ready;
      for (let i = 0; i < 4; i++) { S.render(); await queue.onSubmittedWorkDone(); }
      out.push({ s, ready, scene: [image.scenePass.renderTarget.width, image.scenePass.renderTarget.height] });
    }
    image.configure({ ...image.currentFlags, ssr: false, coatSSR: false, gi: false, godrays: false, lens: false }); await image.prepare();
    for (let i = 0; i < 4; i++) { S.render(); await queue.onSubmittedWorkDone(); }
    return { out, direct: { upscaling: image.upscalingActive, scene: [image.scenePass.renderTarget.width, image.scenePass.renderTarget.height] }, gpu: window.gpuErrors };
  });
  for (const r of hot.out) { assert.equal(r.ready, true, 'Changer l’échelle ne recompile rien'); assert.deepEqual(r.scene, [Math.floor(W * r.s), Math.floor(H * r.s)]); }
  assert.equal(hot.direct.upscaling, true); assert.deepEqual(hot.gpu, []);
  const flat = await measure(up.page, 8);
  assert.ok(flat.detail > 0.3 * ref.detail, 'Image non plate sans étage avant la TAAU');
  ok('U4 échelle changée à chaud sans recompilation ; TAAU directe sur la passe de scène', hot);

  // ---- U5 : sans anticrénelage temporel, retour au canevas réduit.
  const noaa = await up.page.evaluate(async () => {
    const S = window.__studio, image = S.bs.image;
    S.setResolution(0.75);
    image.configure({ ...image.currentFlags, traa: false }); await image.prepare();
    S.render();
    return { upscaling: image.upscalingActive, scale: image.renderScale, canvas: [S.renderer.domElement.width, S.renderer.domElement.height] };
  });
  assert.equal(noaa.upscaling, false); assert.equal(noaa.scale, 1); assert.deepEqual(noaa.canvas, [W * 0.75, H * 0.75]);
  ok('U5 sans TRAA : pas de TAAU, le canevas rétrécit comme avant', noaa);

  // ---- U6 : régulateur (logique pure, sur des mesures synthétiques).
  const reg = await full.page.evaluate(() => {
    const D = window.__studio.dynRes.constructor;
    const run = (d, interval, gpu, seconds) => { const moves = []; for (let t = 0; t < seconds * 1000; t += interval) { const s = d.frame(interval, gpu ? gpu(d.scale) : null); if (s !== null) moves.push(s); } return moves; };
    const cost = (base) => (s) => 2 + base * s * s;      // part fixe + part par pixel (ms)
    const a = new D(); const down = run(a, 16.7, cost(30), 12);            // 32 ms à 100 % : doit descendre et se poser
    const settled = a.scale; const stay = run(a, 16.7, cost(30), 10);     // puis ne plus bouger
    const up = run(a, 16.7, cost(8), 12);                                  // scène légère : remonte à 100 %
    // GPU peu chargé mais images lentes : le processeur limite, l'échelle ne doit pas bouger.
    const e = new D(); const cpuBound = run(e, 33, () => 4, 8);
    // Sans mesure du GPU. Intervalle qui dépend de l'échelle : descend jusqu'à tenir la cadence.
    const loop = (d, f, seconds) => { const moves = []; for (let t = 0; t < seconds * 1000;) { const i = f(d.scale); t += i; const s = d.frame(i, null); if (s !== null) moves.push([Math.round(t), s]); } return moves; };
    const b = new D(); const slow = loop(b, (s) => Math.max(16.7, 6 + 30 * s * s), 8);
    // Intervalle lent quelle que soit l'échelle : une descente d'essai, constat d'inefficacité, retour et gel.
    const f = new D(); const useless = loop(f, () => 33, 12);
    // Cadence tenue jusqu'à 0,59 seulement (coût continu en pixels) : les essais de montée à 0,67 échouent et s'espacent.
    const c = new D(); const tries = loop(c, (s) => Math.max(16.7, 4 + 36 * s * s), 70).filter(([, s]) => s === 0.67).map(([t]) => t);
    const d = new D(); const hidden = d.frame(5000, null);
    return { down, settled, stay, up, final: a.scale, cpuBound, slow, slowScale: b.scale, useless, uselessScale: f.scale, tries, triesScale: c.scale, hidden, budget: a.budget };
  });
  assert.ok(reg.settled < 1 && reg.settled >= 0.5); assert.deepEqual(reg.stay, [], 'Pas d’oscillation une fois posé');
  assert.ok(2 + 30 * reg.settled ** 2 < reg.budget, 'Le cran retenu tient le budget');
  assert.equal(reg.final, 1);
  assert.deepEqual(reg.cpuBound, [], 'Processeur limitant : aucune baisse de résolution');
  assert.ok(reg.slowScale < 1 && Math.max(16.7, 6 + 30 * reg.slowScale ** 2) <= 1.15 * reg.budget, 'Sans mesure GPU : descend jusqu’à tenir la cadence');
  assert.equal(reg.uselessScale, 1); assert.equal(reg.useless.length, 2, 'Descente sans effet : une descente, un retour, puis gel');
  assert.ok(reg.tries.length >= 3 && reg.tries.length <= 8 && reg.triesScale <= 0.6, 'Essais de montée espacés');
  assert.ok(reg.tries[2] - reg.tries[1] > 1.5 * (reg.tries[1] - reg.tries[0]), 'L’attente double après un essai raté');
  assert.equal(reg.hidden, null);
  ok('U6 régulateur : tient le budget GPU sans battre, remonte quand la scène s’allège, ignore un processeur limitant, espace ses essais', reg);

  // ---- U7 : mode Auto réel (boucle de la page) : TAAU active, échelle dans les crans, aucune erreur.
  const live = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  const liveErrors = [];
  live.on('pageerror', (e) => liveErrors.push(e.message));
  await live.goto(base.replace('noloop&', '') + '&res=0');
  await live.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 180000 });
  await live.waitForTimeout(6000);
  const liveState = await live.evaluate(() => {
    const S = window.__studio, image = S.bs.image;
    return { upscaling: image.upscalingActive, scale: image.renderScale, steps: S.dynRes.options.steps, canvas: [S.renderer.domElement.width, S.renderer.domElement.height],
      scene: [image.scenePass.renderTarget.width, image.scenePass.renderTarget.height], fps: document.getElementById('fps-val').textContent };
  });
  assert.equal(liveState.upscaling, true); assert.ok(liveState.steps.includes(liveState.scale)); assert.deepEqual(liveState.canvas, [W, H]);
  assert.deepEqual(liveErrors, []);
  await live.screenshot({ path: 'shots/upscale-auto.png' });
  await live.close();
  ok('U7 mode Auto en direct : TAAU active, échelle choisie parmi les crans', liveState);

  for (const p of [full, up]) { assert.deepEqual(p.errors, [], 'erreurs de page'); assert.deepEqual(await p.page.evaluate(() => window.gpuErrors), [], 'erreurs GPU'); }
  results.frameMs = { '100 %': +refMs.toFixed(2), '67 % TAAU': +upMs.toFixed(2), '67 % canevas': +oldMs.toFixed(2) };
} finally {
  fs.writeFileSync('shots/upscale-results.json', JSON.stringify(results, null, 2));
  await browser.close();
}
console.log(`${passed}/7 PASS`);
