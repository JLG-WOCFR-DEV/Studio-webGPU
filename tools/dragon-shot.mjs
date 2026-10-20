import { open, snap } from './harness.mjs';
const { browser, page, logs } = await open({ w: 900, h: 560, qs: '?nots&noloop&gi=off' });
await page.evaluate(async () => {
  const L = window.__lab; L.setMode('custom'); L.setCaustics(true); L.setScene('dragon');
  for (let i = 0; i < 100 && L.objects?.length !== 1 && !L.dragonReady?.(); i++) await new Promise((r) => setTimeout(r, 200));
  await new Promise((r) => setTimeout(r, 1500));
  L.setCamera([2.6, 1.7, 3.9], [0, 0.9, 0]);
});
await snap(page, 'shots/dragon-clair.png');
await page.evaluate(() => window.__lab.set({ color: '#ffffff', attenuationColor: '#f2a530', attenuationDistance: 0.45, attenuationInfinite: false, dispersion: 0.4 }));
await snap(page, 'shots/dragon-ambre.png');
console.log(logs.filter((l) => /rror|Dragon/i.test(l)).slice(0, 8).join('\n'));
await browser.close();
