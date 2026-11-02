// Décor « vent » (soie au vent) : captures de quatre plans de la chorégraphie, puis temps de frame (pas simulé + rendu,
// GPU attendu à chaque frame) comparé au décor « or » à la même taille.
// Usage : node tools/vent-shot.mjs [largeur hauteur]   (serveur lancé à part : node tools/serve.mjs . 5175 ; PORT=5175 ; PW_GPU=1).
import { open, writePNG } from './harness.mjs';
const [w, h] = [Number(process.argv[2] ?? 1280), Number(process.argv[3] ?? 720)];
const out = {};
for (const decor of ['vent', 'or']) {
  const { browser, page, logs } = await open({ w, h, qs: `?nots&noloop&decor=${decor}`, file: 'studio.html' });
  if (decor === 'vent') {
    for (const [tag, t] of [['large', 0.5], ['etiquette', 11], ['contre', 22.5], ['retour', 27]]) {
      await page.evaluate(async (t0) => {
        const S = window.__studio;
        S.seek(t0); S.advance(1.5, 1 / 60);
        for (let k = 0; k < 8; k++) { S.render(); await S.renderer.backend.device.queue.onSubmittedWorkDone(); }
      }, t);
      const { w: iw, h: ih, b64 } = await page.evaluate(() => window.__readCanvas());
      writePNG(`shots/decor-vent-${tag}.png`, iw, ih, Buffer.from(b64, 'base64'));
    }
  }
  out[decor] = await page.evaluate(async () => {
    const S = window.__studio, q = () => S.renderer.backend.device.queue.onSubmittedWorkDone();
    S.seek(2);
    for (let k = 0; k < 20; k++) { S.advance(1 / 60, 1 / 60); await q(); }
    const t0 = performance.now(), n = 180;
    for (let k = 0; k < n; k++) { S.advance(1 / 60, 1 / 60); await q(); }
    return { msParFrame: +((performance.now() - t0) / n).toFixed(2), image: S.drawing() };
  });
  out[decor].erreurs = logs.filter((l) => /pageerror|\[error\]/.test(l)).slice(0, 5);
  await browser.close();
}
console.log(JSON.stringify(out, null, 1));
