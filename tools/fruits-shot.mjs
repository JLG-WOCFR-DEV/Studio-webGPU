// Captures de la démonstration des fruits (dist/studio-fruits.html, tools/build-fruits.mjs) sur le vrai GPU.
// Usage : node tools/fruits-shot.mjs <objet> <fichier.png> [paramètres de l'adresse] [cam=x,y,z,tx,ty,tz] [t=secondes]
// Variables : PORT (5380), W, H, SHOTS_PT=spp : lancer de rayons Mutracer au lieu du temps réel (référence).
process.env.PW_GPU = '1';
process.env.PW_CHROMIUM ??= 'C:/Program Files/Google/Chrome/Application/chrome.exe';
process.env.PORT ??= '5380';
import { spawn } from 'node:child_process';
import { open, writePNG } from './harness.mjs';

const [object = 'fruit-nature-morte', out = 'shots/fruits.png', ...rest] = process.argv.slice(2);
const cam = rest.find((a) => a.startsWith('cam='))?.slice(4).split(',').map(Number);
const seek = Number(rest.find((a) => a.startsWith('t='))?.slice(2) ?? 4);
const extra = rest.filter((a) => !a.startsWith('cam=') && !a.startsWith('t=')).map((a) => `&${a}`).join('');
const W = +(process.env.W ?? 1280), H = +(process.env.H ?? 720);

const server = spawn(process.execPath, ['tools/serve.mjs', '.', process.env.PORT], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 500));
let code = 0;
try {
  const t0 = Date.now();
  const { browser, page, logs } = await open({ w: W, h: H, qs: `?nots&noloop&objet=${object}${extra}`, file: 'studio-fruits.html' });
  console.log(`prêt en ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  // EVAL : code exécuté dans la page avant les rendus (réglages d'essai : `S` est window.__studio), peut être asynchrone.
  if (process.env.EVAL) await page.evaluate(async (code) => { const S = window.__studio; await new Function('S', `return (async () => { ${code} })()`)(S); await S.bs.image.prepare(); }, process.env.EVAL);
  const info = await page.evaluate(async ({ cam, seek }) => {
    const S = window.__studio;
    S.seek(seek);
    if (cam) { S.camera.position.set(cam[0], cam[1], cam[2]); S.controls.target.set(cam[3], cam[4], cam[5]); S.controls.update(); S.camera.updateMatrixWorld(); }
    // La TRAA converge sur une trentaine d'images.
    for (let i = 0; i < 40; i++) { S.render(); await S.renderer.backend.device.queue.onSubmittedWorkDone(); }
    return { stats: S.bs.object?.fruit?.stats, stage: !!S.bs.image?.subsurface, ...(window.__dbg ? { dbg: window.__dbg } : {}) };
  }, { cam, seek });
  console.log(JSON.stringify(info));
  if (process.env.PERF) {
    // Coût de la diffusion : temps par image, GPU vidé à chaque image, étage actif puis coupé (uniform, même graphe),
    // puis sans la cible `sss` impossible à mesurer ici (autre page) : l'écart actif/coupé est le flou d'écran et la transmission.
    const perf = await page.evaluate(async () => {
      const S = window.__studio, F = S.bs.object.fruit, q = S.renderer.backend.device.queue;
      const time = async (n) => { for (let i = 0; i < 10; i++) { S.render(); await q.onSubmittedWorkDone(); } const t0 = performance.now(); for (let i = 0; i < n; i++) { S.render(); await q.onSubmittedWorkDone(); } return (performance.now() - t0) / n; };
      const out = {};
      for (const on of [true, false, true, false]) { F.controls.enabled = on; F.apply(); out[on ? 'actif' : 'coupé'] = +(await time(60)).toFixed(2); }
      F.controls.enabled = true; F.apply();
      return out;
    });
    console.log('ms par image', JSON.stringify(perf));
  }
  const spp = Number(process.env.SHOTS_PT ?? 0);
  if (spp > 0) {
    // Référence : Mutracer (OpenPBR, marche aléatoire dans le volume), mêmes profils, sans débruitage ni bloom.
    const r = await page.evaluate(async (spp) => {
      const S = window.__studio, t0 = performance.now();
      const p = S.selectRenderer('mutracer');
      await new Promise((res) => setTimeout(res, 0));
      await p;
      const pt = S.pt;
      pt.denoise = false; pt.maxSamples = spp; pt.bounces = 12; pt.resolution = 1; pt.bloom = 0; pt.toneMapping = 'aces'; pt.exposure = 1;
      for (;;) {
        if (pt.error) return { error: pt.error };
        if (pt.samples >= spp && pt.status === 'finished') break;
        if (performance.now() - t0 > 900000) return { error: 'délai dépassé', samples: pt.samples };
        await new Promise((res) => setTimeout(res, 250));
      }
      const bytes = new Uint8Array(await (await pt.capture()).arrayBuffer());
      let s = '';
      for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768));
      return { seconds: (performance.now() - t0) / 1000, samples: pt.samples, png: btoa(s) };
    }, spp);
    if (r.error) throw new Error(`lancer de rayons : ${r.error}`);
    (await import('node:fs')).writeFileSync(out, Buffer.from(r.png, 'base64'));
    console.log(`référence ${r.samples} spp en ${r.seconds.toFixed(0)} s`);
  } else {
    const { w, h, b64 } = await page.evaluate(() => window.__readCanvas());
    writePNG(out, w, h, Buffer.from(b64, 'base64'));
  }
  console.log('capture', out);
  const bad = logs.filter((l) => /error|pageerror|invalid/i.test(l));
  if (bad.length) { console.log(bad.slice(0, 12).join('\n')); code = 1; }
  await browser.close();
} finally {
  server.kill();
}
process.exit(code);
