// Profil processeur d'une image du Studio : où part le temps de `S.render()` ?
// Répond à « le Studio est-il limité par le processeur ou par le GPU ? » sans dépendre de la charge du GPU : le profil
// d'échantillonnage de Chrome (CDP) sépare le JavaScript de three et de l'app des appels natifs WebGPU, et le compteur
// de rendus dit combien de fois la scène est parcourue par image.
//   PW_GPU=1 PW_CHROMIUM=<chrome.exe> PORT=<port> node tools/run-tests.mjs tools/profile-frame.mjs
// Sortie : shots/frame-profile.json. PROFILE_QUERY (paramètres de page), PROFILE_SIZE (« 1280x720 »), PROFILE_FRAMES (120).
import fs from 'node:fs';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';

const [W, H] = (process.env.PROFILE_SIZE ?? '1280x720').split('x').map(Number);
const frames = Number(process.env.PROFILE_FRAMES ?? 120);
const query = `?noloop&nots&givre=0.4${process.env.PROFILE_QUERY ? '&' + process.env.PROFILE_QUERY : ''}`;
const browser = await chromium.launch(launchOptions());
let report;
try {
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  await page.goto(`http://localhost:${process.env.PORT ?? 5173}/dist/studio.html${query}`);
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 180000 });
  // Compteurs : rendus de scène, passes plein écran, calculs, objets dessinés, par image.
  await page.evaluate(async () => {
    const S = window.__studio, r = S.renderer, queue = r.backend.device.queue;
    S.controls.enableDamping = false; S.camera.position.set(0.9, 0.62, 1.5); S.controls.target.set(0, 0.5, 0); S.controls.update();
    for (let i = 0; i < 32; i++) { S.render(); await queue.onSubmittedWorkDone(); }
    const c = window.frameCounts = { render: 0, compute: 0, draws: 0, targets: new Map() };
    const render = r.render, compute = r.compute, draw = r.backend.draw;
    r.render = function (scene, camera) { c.render++; const t = this.getRenderTarget(); const k = `${scene.isScene ? (scene.name || 'scène') : (scene.name || scene.type)} → ${t ? (t.texture.name || `${t.width}×${t.height}`) : 'canevas'}`; c.targets.set(k, (c.targets.get(k) ?? 0) + 1); return render.apply(this, arguments); };
    r.compute = function () { c.compute++; return compute.apply(this, arguments); };
    r.backend.draw = function () { c.draws++; return draw.apply(this, arguments); };
  });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
  await cdp.send('Profiler.start');
  const timing = await page.evaluate(async (frames) => {
    const S = window.__studio, queue = S.renderer.backend.device.queue;
    let cpu = 0; const t0 = performance.now();
    for (let i = 0; i < frames; i++) { const a = performance.now(); S.render(); cpu += performance.now() - a; if (i % 8 === 7) await queue.onSubmittedWorkDone(); }
    await queue.onSubmittedWorkDone();
    const c = window.frameCounts;
    return { cpuMs: cpu / frames, totalMs: (performance.now() - t0) / frames, renders: c.render / frames, computes: c.compute / frames, draws: c.draws / frames,
      targets: [...c.targets].map(([k, n]) => [k, +(n / frames).toFixed(2)]).sort((a, b) => b[1] - a[1]) };
  }, frames);
  const { profile } = await cdp.send('Profiler.stop');
  // Temps propre par fonction, puis par famille.
  const node = new Map(profile.nodes.map((n) => [n.id, n]));
  const self = new Map();
  let total = 0;
  profile.samples.forEach((id, i) => { const dt = profile.timeDeltas[i] / 1000; total += dt; self.set(id, (self.get(id) ?? 0) + dt); });
  const family = (f) => {
    const url = f.url, name = f.functionName;
    if (name === '(idle)' || name === '(program)') return 'attente (hors JavaScript)';
    if (name === '(garbage collector)') return 'ramasse-miettes';
    if (!url) return /^(submit|writeBuffer|writeTexture|createBindGroup|createRenderPipeline|createShaderModule|beginRenderPass|end|finish|draw|drawIndexed|setPipeline|setBindGroup|setVertexBuffer|setIndexBuffer|createTexture|createView|createBuffer|copyTextureToTexture|getCurrentTexture|createCommandEncoder|setViewport|setScissorRect|dispatchWorkgroups|createSampler|destroy|createBindGroupLayout|createPipelineLayout)$/.test(name) ? 'appels WebGPU (natif)' : 'autres fonctions natives';
    if (/three\.(webgpu|tsl|core)|examples\/jsm/.test(url)) return 'three (JavaScript)';
    if (/studio\.html/.test(url)) return 'app (JavaScript)';
    return 'autre script';
  };
  const byFamily = {}, byFunction = {};
  for (const [id, ms] of self) {
    const f = node.get(id).callFrame, fam = family(f);
    byFamily[fam] = (byFamily[fam] ?? 0) + ms;
    if (fam === 'attente (hors JavaScript)') continue;
    const key = `${f.functionName || '(anonyme)'} · ${f.url ? f.url.split('/').at(-1).split('?')[0] + ':' + (f.lineNumber + 1) : 'natif'}`;
    byFunction[key] = (byFunction[key] ?? 0) + ms;
  }
  const per = (ms) => +(ms / frames).toFixed(2);
  report = { date: new Date().toISOString(), viewport: [W, H], query, frames, perFrame: { ...timing, cpuMs: +timing.cpuMs.toFixed(2), totalMs: +timing.totalMs.toFixed(2) },
    familiesMsPerFrame: Object.fromEntries(Object.entries(byFamily).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, per(v)])),
    hottestMsPerFrame: Object.entries(byFunction).sort((a, b) => b[1] - a[1]).slice(0, 30).map(([k, v]) => [k, per(v)]) };
  fs.writeFileSync('shots/frame-profile.json', JSON.stringify(report, null, 2));
} finally { await browser.close(); }
console.log(JSON.stringify(report, null, 1));
