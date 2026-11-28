// Captures et mesures des retouches optiques (dist/studio-optique.html, tools/build-optique.mjs) sur le vrai GPU.
// Usage : node tools/optique-shot.mjs "<paramètres de l'adresse>" <sortie.png> [<sortie2.png> …]
// Variables : PORT (5392, serveur lancé à part : node tools/serve.mjs . 5392), W, H,
//   SETUP : code exécuté une fois avant les rendus (`S` = window.__studio), peut être asynchrone ;
//   SHOTS : variantes séparées par « ;; », une par capture (code exécuté avant la capture correspondante) ;
//   PERF  : variantes séparées par « ;; » dont on mesure le temps par image (GPU vidé à chaque image), en alternance.
process.env.PW_GPU = '1';
process.env.PW_CHROMIUM ??= 'C:/Program Files/Google/Chrome/Application/chrome.exe';
import { open, writePNG } from './harness.mjs';

const [qsArg = "", ...outs] = process.argv.slice(2);
const qs = process.env.QS ?? qsArg;
const W = +(process.env.W ?? 1280), H = +(process.env.H ?? 720);
const port = process.env.PORT ?? '5392';
process.env.PORT = port;
const run = (page, code) => page.evaluate(async (code) => {
  const S = window.__studio;
  await new Function('S', `return (async () => { ${code} })()`)(S);
  await S.bs.image.prepare();
}, code);
const settle = (page, n) => page.evaluate(async (n) => {
  const S = window.__studio, q = S.renderer.backend.device.queue;
  for (let i = 0; i < n; i++) { S.render(); await q.onSubmittedWorkDone(); }
}, n);

const t0 = Date.now();
const { browser, page, logs } = await open({ w: W, h: H, qs: `?nots&noloop${qs ? '&' + qs : ''}`, file: 'studio-optique.html' });
console.log(`prêt en ${((Date.now() - t0) / 1000).toFixed(1)} s`);
let code = 0;
try {
  if (process.env.SETUP) await run(page, process.env.SETUP);
  const shots = (process.env.SHOTS ?? '').split(';;');
  for (let i = 0; i < outs.length; i++) {
    if (shots[i]?.trim()) await run(page, shots[i]);
    await settle(page, +(process.env.FRAMES ?? 48));
    const { w, h, b64 } = await page.evaluate(() => window.__readCanvas());
    writePNG(outs[i], w, h, Buffer.from(b64, 'base64'));
    console.log('capture', outs[i]);
  }
  if (process.env.PERF) {
    const variants = process.env.PERF.split(';;');
    const res = Object.fromEntries(variants.map((v) => [v.trim(), []]));
    for (let round = 0; round < 3; round++) {
      for (const v of variants) {
        await run(page, v);
        await settle(page, 15);
        // Temps GPU (requêtes d'horodatage, GPUTimer de r188) : médiane sur n images ; indépendant de la charge du processeur.
        const ms = await page.evaluate(async (n) => {
          const S = window.__studio;
          const THREE = await import('three/webgpu');
          if (!S.renderer.hasFeature('timestamp-query') || !THREE.GPUTimer) throw new Error('timestamp-query indisponible');
          const timer = new THREE.GPUTimer(S.renderer), d = [];
          for (let i = 0; i < n; i++) { timer.begin(); S.render(); const r = await timer.end(); if (r?.delta > 0) d.push(r.delta); }
          d.sort((a, b) => a - b);
          return d[d.length >> 2];   // 1er quartile : le moins touché par les autres travaux du GPU
        }, 60);
        res[v.trim()].push(+ms.toFixed(3));
      }
    }
    for (const [k, v] of Object.entries(res)) console.log('ms GPU/image', JSON.stringify(v), 'médiane', [...v].sort((a, b) => a - b)[1], '←', k.slice(0, 120));
  }
  if (process.env.INFO) console.log(JSON.stringify(await page.evaluate((c) => new Function('S', `return (${c})`)(window.__studio), process.env.INFO)));
} finally {
  const bad = logs.filter((l) => /error|pageerror|invalid|warn/i.test(l));
  if (bad.length) { console.log('--- console'); console.log(bad.slice(0, 20).join('\n')); code = bad.some((l) => /error|invalid/i.test(l)) ? 1 : 0; }
  await browser.close();
}
process.exit(code);
