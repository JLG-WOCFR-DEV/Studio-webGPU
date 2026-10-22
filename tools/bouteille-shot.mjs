// Capture de la scène « bouteille » (C9) : verre plein à épaisseur mesurée, capsule crantée, socle du lab.
// Usage : PW_GPU=1 PORT=5174 node tools/bouteille-shot.mjs [chemin.png]   (serveur : node tools/serve.mjs . 5174)
import { open, snap } from './harness.mjs';
const out = process.argv[2] || 'shots/bouteille-nue.png';
const { browser, page, logs } = await open({ w: 1100, h: 640 });
await page.evaluate(async () => {
  const L = window.__lab;
  L.setMode('custom'); L.setScene('bouteille'); L.setCaustics(true); L.setGI(true); L.setLight(-37, 50);
  L.setShadows(true, 0.27);
  // Convergence des caustiques (accumulation) et de la GI, sans rendu de scène intermédiaire.
  L.causticsUpdates(40);
  await L.convergeGI(24);
});
await snap(page, out);
console.log('capture', out);
console.log(logs.filter((l) => /error|warn|pageerror/i.test(l)).slice(0, 10).join('\n') || 'aucune erreur ni alerte console');
await browser.close();
