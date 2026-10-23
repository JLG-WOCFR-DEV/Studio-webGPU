// Capture de la surface mouillée sur la bouteille (C12) : givre, gouttes actives, 20 s simulées, vue d'ensemble et gros
// plan du corps. Usage : PW_GPU=1 PORT=5174 node tools/bouteille-givre-shot.mjs [givre] [s simulées]
// (serveur : node tools/serve.mjs . 5174). Sorties : shots/bouteille-givre.png, shots/bouteille-givre-gros-plan.png.
import { open, snap } from './harness.mjs';
const frost = Number(process.argv[2] ?? 0.6);
const seconds = Number(process.argv[3] ?? 20);
const { browser, page, logs } = await open({ w: 1100, h: 640 });
const info = await page.evaluate(async ([frost, seconds]) => {
  const L = window.__lab;
  L.setMode('custom'); L.setScene('bouteille'); L.setCaustics(true); L.setShadows(true, 0.27);
  L.setWet({ on: false, frost, auto: false });
  L.wetStep(Math.round(seconds * 30), 1 / 30);   // simulation : pas de 1/30 s, sans rendu intermédiaire
  L.causticsUpdates(40);
  const w = L.wet(0);
  return { gouttes: w.drops.length, gouttesSurEtat: w.drops.filter((d) => d.r > 0).length, buee: +w.fog.toFixed(3), coulees: w.drips, metriqueUV: [w.metersPerUV.x, w.metersPerUV.y] };
}, [frost, seconds]);
console.log(JSON.stringify(info));
await snap(page, 'shots/bouteille-givre.png');
await page.evaluate(() => { window.__lab.setCamera([0.5, 0.5, 0.62], [0, 0.4, 0], 0.3); });
await snap(page, 'shots/bouteille-givre-gros-plan.png');
// bas de la bouteille : même simulation, puis sans givre (diagnostic du contour du pied)
await page.evaluate(() => { window.__lab.setCamera([0.35, 0.2, 0.5], [0, 0.12, 0], 0.2); });
await snap(page, 'shots/bouteille-givre-bas.png');
await page.evaluate(() => { window.__lab.setWet({ frost: 0 }); window.__lab.renderOnce(); });
await snap(page, 'shots/bouteille-nue-bas.png');
console.log('captures : shots/bouteille-givre.png, shots/bouteille-givre-gros-plan.png, shots/bouteille-givre-bas.png, shots/bouteille-nue-bas.png');
console.log(logs.filter((l) => /error|warn|pageerror/i.test(l)).slice(0, 10).join('\n') || 'aucune erreur ni alerte console');
await browser.close();
