// Captures de la scène « bouteille » dans le décor studio : rétroéclairage 0 et 1,5 (référence : docs/ref/planche-reference.jpg).
// Usage : node tools/studio-shot.mjs [préfixe]   (serveur lancé à part : node tools/serve.mjs . 5175 ; PORT=5175 ; PW_GPU=1).
import { open, snap } from './harness.mjs';
const prefix = process.argv[2] || 'studio';
const { browser, page, logs } = await open({ w: 960, h: 640 });
// setScene seul : applyPreset écraserait l'épaisseur mesurée que la scène « bouteille » impose.
await page.evaluate(() => { const L = window.__lab; L.setMode('custom'); L.setScene('bouteille'); });
for (const [tag, bl] of [['bl0', 0], ['bl1-5', 1.5]]) {
  await page.evaluate((v) => window.__lab.setStudio({ backlight: v }), bl);
  await snap(page, `shots/${prefix}-${tag}.png`);
  console.log('ok', tag);
}
console.log(logs.filter((l) => /error|warn/i.test(l)).slice(0, 10).join('\n'));
await browser.close();
