// Captures de la surface mouillée (headless) : sec, buée, buée + gouttes, essuyage.
import { open, snap } from './harness.mjs';
const { browser, page, logs } = await open({ w: 1400, h: 640, qs: '?nots&noloop&gi=off' });
const tag = process.argv[2] ?? 'vitre';
await page.evaluate(() => { const L = window.__lab; L.setMode('custom'); L.setCaustics(false); L.setScene('vitre'); L.setWet({ auto: false }); L.setCamera([1.2, 1.0, 2.6], [0, 0.8, 0.3]); });
await page.evaluate(() => { const L = window.__lab; L.setWet({ fog: 0, nucleation: 0 }); L.wetStep(2); });
await snap(page, `shots/${tag}-sec.png`);
await page.evaluate(() => { const L = window.__lab; L.setWet({ fog: 0.8, nucleation: 0 }); L.wetStep(90, 1 / 15); });
await snap(page, `shots/${tag}-buee.png`);
await page.evaluate(() => { const L = window.__lab; L.setWet({ nucleation: 6 }); L.wetStep(240, 1 / 30); });
await snap(page, `shots/${tag}-gouttes.png`);
await page.evaluate(() => { const L = window.__lab; const w = L.wet(0); for (let k = 0; k <= 30; k++) { w.wipe(0.25 + k * 0.016, 0.55 + 0.1 * Math.sin(k * 0.3), 0.07, 1); w.update(1 / 60); } });
await snap(page, `shots/${tag}-essuyage.png`);
console.log(JSON.stringify(await page.evaluate(() => { const w = window.__lab.wet(0); return { drops: w.drops.length, fog: w.fog, metersPerUV: [w.metersPerUV.x, w.metersPerUV.y], gravitePlanCentre: w.flowAt(0.5, 0.5) }; })));
console.log(logs.filter((l) => /rror|warn/i.test(l)).slice(0, 8).join('\n'));
await browser.close();
