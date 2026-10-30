// Progression du givre (retouche « givre trop brusque ») : la bouteille sèche, le givre passe d'un coup de 0 à `givre`
// (comme un curseur qu'on pousse), gros plan du corps, une capture à chaque instant de `temps` (s simulées).
// Usage : node tools/givre-progression-shot.mjs [givre] [suffixe] (serveur : node tools/serve.mjs . 5174).
// Sortie : shots/givre-progression[-suffixe].png (planche, un instant par vignette, de gauche à droite).
import { open, snap } from './harness.mjs';
import fs from 'node:fs';
import zlib from 'node:zlib';
const frost = Number(process.argv[2] ?? 0.6);
const suffix = process.argv[3] ? `-${process.argv[3]}` : '';
const temps = [0.5, 1, 2, 3, 5, 8];
const { browser, page } = await open({ w: 480, h: 360 });
await page.evaluate(() => {
  const L = window.__lab;
  L.setMode('custom'); L.setScene('bouteille'); L.setCaustics(false);
  L.setWet({ on: false, frost: 0, auto: false });
  L.wetStep(30, 1 / 30);
  L.setCamera([0.42, 0.55, 0.52], [0, 0.45, 0], 0.22);
});
await page.evaluate((f) => window.__lab.setWet({ frost: f, auto: false }), frost);
let t = 0;
const files = [];
for (const at of temps) {
  const n = Math.round((at - t) * 30);
  await page.evaluate((n) => window.__lab.wetStep(n, 1 / 30), n);
  t = at;
  const f = `shots/_givre-${at}.png`;
  await snap(page, f);
  files.push(f);
}
await browser.close();
console.log(JSON.stringify(files));
