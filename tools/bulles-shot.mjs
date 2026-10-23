// Captures des bulles de CO₂ (C14) dans la scène « bouteille » : gros plan du goulot (CO₂ fort) et vue d'ensemble.
// Le gros plan réduit le champ (FOV 14°) : la caméra du lab est bornée à 2,5 m de la cible (minDistance).
// Usage : PW_GPU=1 PORT=5175 node tools/bulles-shot.mjs [dossier_de_sortie]   (serveur : node tools/serve.mjs . 5175)
import { open, snap } from './harness.mjs';
import path from 'node:path';

const dir = process.argv[2] || 'shots';
const { browser, page, logs } = await open({ w: 1000, h: 1000 });

await page.evaluate(async () => {
  const L = window.__lab;
  L.setMode('custom'); L.setScene('bouteille'); L.setCaustics(true);
  L.setShadows(true, 0.27);
  L.setBubbles({ co2: 1 });
  L.stepBubbles(10);           // 10 s simulées : bulles libres en régime établi, sites collés en place
  L.causticsUpdates(40);
});
await snap(page, path.join(dir, 'bulles-ensemble.png'));

await page.evaluate(() => {
  const L = window.__lab;
  const target = [0, 0.9, 0];                     // goulot (base à socleTop + 0,86 m)
  const d = [0.5, 0.15, 0.85], n = Math.hypot(...d);
  L.camera.fov = 14; L.camera.updateProjectionMatrix();
  L.setCamera(d.map((v, i) => target[i] + (2.5 * v) / n), target);
});
await snap(page, path.join(dir, 'bouteille-bulles.png'));

const info = await page.evaluate(() => {
  const L = window.__lab;
  const act = L.bubbles.activeInstances();
  return { instancesActives: act.length, rayonsMm: act.length ? [Math.min(...act.map((a) => a.r)) * 1e3, Math.max(...act.map((a) => a.r)) * 1e3].map((v) => +v.toFixed(2)) : null, libres: L.bubbles.freeBubbles().length };
});
console.log('bulles', JSON.stringify(info));
console.log(logs.filter((l) => /error|warn|pageerror/i.test(l)).slice(0, 10).join('\n') || 'aucune erreur ni alerte console');
await browser.close();
