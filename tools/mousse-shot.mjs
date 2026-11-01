// Captures du débouchage (C22) dans la page Studio, en temps simulé : plan du goulot, puis une image à chaque instant
// de TIMES après le saut du bouchon (jet, retombée, film sur le verre, mousse au sol). Écrit shots/mousse-<boisson>-<t>s.png et
// imprime l'état de la mousse (paquets en vol, sur le verre, au sol ; milieu ; bouchon).
// Usage : PW_GPU=1 PORT=5175 node tools/mousse-shot.mjs [dossier_de_sortie] [soda|biere|champagne]   (serveur : node tools/serve.mjs . 5175)
import { open, writePNG, FXC_FALLBACK } from './harness.mjs';
import path from 'node:path';

const dir = process.argv[2] || 'shots';
const drink = process.argv[3] || 'soda';
const TIMES = [0.15, 0.5, 1, 2, 4, 8];
// Sous FXC (Chromium de Playwright sous Windows), le shader SSR est refusé : page sans SSR (voir README).
const { browser, page, logs } = await open({ w: 960, h: 640, qs: '?nots&noloop' + (FXC_FALLBACK ? '&nossr' : ''), file: 'studio.html' });

await page.evaluate((d) => {
  const S = window.__studio;
  S.setDrink(d);
  S.seek(4); S.advance(1, 1 / 30);
  S.pop(false);                 // plan du goulot, le bouchon saute quand la caméra y est
  S.advance(1.2, 1 / 60);
}, drink);
let t = 0;
for (const at of TIMES) {
  const { b64, w, h, foam } = await page.evaluate(async (sec) => {
    const S = window.__studio;
    S.advance(sec, 1 / 60);
    // Quelques rendus sans avancer : la TRAA converge sur l'instant capturé.
    for (let k = 0; k < 8; k++) { S.render(); await S.renderer.backend.device.queue.onSubmittedWorkDone(); }
    const px = await window.__readCanvas();
    return { ...px, foam: S.foam() };
  }, at - t);
  t = at;
  writePNG(path.join(dir, `mousse-${drink}-${at}s.png`), w, h, Buffer.from(b64, 'base64'));
  console.log(`${drink} t=${at}s`, JSON.stringify({ air: foam.air, film: foam.film, sol: foam.floor, emis: foam.emitted, milieu: foam.medium, bouchon: foam.cork }));
}
console.log(logs.filter((l) => /error|warn|pageerror/i.test(l)).slice(0, 10).join('\n') || 'aucune erreur ni alerte console');
await browser.close();
