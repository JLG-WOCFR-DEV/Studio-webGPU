// Capture de la scène « bouteille » (C9) dans le décor studio (C11) : verre plein à épaisseur mesurée, capsule
// crantée, socle studio. La GI est coupée dans ce décor ; l'éclairage est celui du studio (soleil remplacé).
// Usage : PW_GPU=1 PORT=5175 node tools/bouteille-shot.mjs [chemin.png]   (serveur : node tools/serve.mjs . 5175)
import { open, snap } from './harness.mjs';
const out = process.argv[2] || 'shots/bouteille-nue.png';
const { browser, page, logs } = await open({ w: 1100, h: 640 });
await page.evaluate(async () => {
  const L = window.__lab;
  L.setMode('custom'); L.setScene('bouteille'); L.setCaustics(true);
  L.setShadows(true, 0.27);
  // Convergence des caustiques (accumulation), sans rendu de scène intermédiaire.
  L.causticsUpdates(40);
});
await snap(page, out);
console.log('capture', out);
console.log(logs.filter((l) => /error|warn|pageerror/i.test(l)).slice(0, 10).join('\n') || 'aucune erreur ni alerte console');
await browser.close();
