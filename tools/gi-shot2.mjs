import { open, snap } from './harness.mjs';
const { browser, page } = await open({ w: 800, h: 500, qs: '?nots&noloop&gi=low' });
await page.evaluate(async () => { const L = window.__lab; L.setCaustics(false); L.setMode('custom'); L.setScene('atelier'); await L.convergeGI(30); L.setCamera([1.2, 3.6, 4.6], [0, 0.3, 0]); });
for (const [n, gi, spec] of [['off', false, true], ['on-nospec', true, false], ['on-spec', true, true]]) {
  await page.evaluate(([g, s]) => window.__lab.setGI(g, { specOcc: s }), [gi, spec]);
  await snap(page, `shots/gi2-${n}.png`);
}
await browser.close();
