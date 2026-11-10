// Banc du suréchantillonnage temporel : temps de travail GPU d'une image du Studio (somme de ses passes, requêtes
// d'horodatage WebGPU) selon la résolution du canevas et l'échelle de rendu. Le temps total d'une image dépend aussi du
// processeur ; ce banc isole la part qui dépend des pixels. À lancer GPU au repos :
//   PW_GPU=1 PW_CHROMIUM=<chrome.exe> PORT=<port> node tools/run-tests.mjs tools/bench-upscale.mjs
// Sortie : shots/upscale-bench.json. BENCH_SIZES (« 2560x1440,3840x2160 »), BENCH_ROUNDS (2), BENCH_QUERY.
import fs from 'node:fs';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';

const sizes = (process.env.BENCH_SIZES ?? '2560x1440,3840x2160').split(',').map((s) => s.split('x').map(Number));
const rounds = Number(process.env.BENCH_ROUNDS ?? 2);
// « canevas » : l'ancienne réduction (canevas entier rétréci, agrandi par le navigateur), pour comparaison.
const modes = [['100 %', 1, false], ['67 % TAAU', 0.67, false], ['67 % canevas', 0.67, true], ['50 % TAAU', 0.5, false]];
const browser = await chromium.launch(launchOptions());
const runs = [];
try {
  for (const [W, H] of sizes) for (let round = 0; round < rounds; round++) for (const [name, res, canvas] of round % 2 ? [...modes].reverse() : modes) {
    const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
    page.on('pageerror', (e) => console.error('erreur de page :', e.message));
    await page.goto(`http://localhost:${process.env.PORT ?? 5173}/dist/studio.html?noloop&givre=0.4&res=${res}${process.env.BENCH_QUERY ? '&' + process.env.BENCH_QUERY : ''}`);
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 180000 });
    const r = await page.evaluate(async (canvas) => {
      const S = window.__studio, image = S.bs.image, renderer = S.renderer, queue = renderer.backend.device.queue;
      if (canvas) { image.setUpscaling(false); await image.prepare(); }
      S.controls.enableDamping = false; S.camera.position.set(0.9, 0.62, 1.5); S.controls.target.set(0, 0.5, 0); S.controls.update();
      for (let i = 0; i < 16; i++) { S.render(); await queue.onSubmittedWorkDone(); }
      await renderer.resolveTimestampsAsync('render');
      const pool = renderer.backend.timestampQueryPool.render, samples = [];
      for (let i = 0; i < 32; i++) {
        S.render();
        await renderer.resolveTimestampsAsync('render');
        let sum = 0; for (const v of pool.timestamps.values()) sum += v;
        samples.push(sum);
      }
      samples.sort((a, b) => a - b);
      // Image terminée : processeur et GPU ensemble, lots de 32 images clôturés par la fin du travail du GPU.
      const batches = [];
      for (let k = 0; k < 5; k++) { const t0 = performance.now(); for (let i = 0; i < 32; i++) S.render(); await queue.onSubmittedWorkDone(); batches.push((performance.now() - t0) / 32); }
      batches.sort((a, b) => a - b);
      return { frameMs: batches[2], gpuMs: samples[16], low: samples[3], high: samples[28], passes: pool.timestamps.size, canvas: [renderer.domElement.width, renderer.domElement.height],
        scene: [image.scenePass.renderTarget.width, image.scenePass.renderTarget.height], taau: image.upscalingActive };
    }, canvas);
    runs.push({ size: `${W}x${H}`, mode: name, round, ...r });
    console.log(`${W}×${H} ${name} #${round + 1} : image ${r.frameMs.toFixed(2)} ms, passes GPU ${r.gpuMs.toFixed(2)} ms (${r.low.toFixed(2)} à ${r.high.toFixed(2)}), scène ${r.scene.join('×')}, canevas ${r.canvas.join('×')}`);
    await page.close();
  }
} finally { await browser.close(); }
const summary = {};
const mean = (a) => +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(2);
for (const r of runs) { const m = ((summary[r.size] ??= {})[r.mode] ??= { frame: [], gpu: [] }); m.frame.push(r.frameMs); m.gpu.push(r.gpuMs); }
for (const s of Object.values(summary)) for (const k of Object.keys(s)) s[k] = { imageMs: mean(s[k].frame), passesGpuMs: mean(s[k].gpu), imagesParSeconde: Math.round(1000 / mean(s[k].frame)) };
fs.writeFileSync('shots/upscale-bench.json', JSON.stringify({ date: new Date().toISOString(), note: 'imageMs : image terminée (processeur + GPU), médiane de 5 lots de 32. passesGpuMs : somme des passes de rendu, médiane de 32 images. Moyenne des passes du banc.', summary, runs }, null, 2));
console.log('Moyennes :', JSON.stringify(summary));
