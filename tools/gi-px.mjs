import { open } from './harness.mjs';
const { browser, page, logs } = await open({ w: 640, h: 400, qs: '?nots&noloop&gi=low' });
const r = await page.evaluate(async () => {
  const L = window.__lab; L.setCaustics(false); L.setMode('custom'); L.setScene('atelier'); await L.convergeGI(20);
  L.setCamera([1.2, 3.6, 4.6], [0, 0.3, 0]);
  const out = {};
  for (const [name, spec, sun] of [['full', true, 3.4], ['nospec', false, 3.4], ['nosun', false, 0]]) {
    L.setGI(true, { specOcc: spec });
    L.scene.children.find((c) => c.isDirectionalLight).intensity = sun;
    const img = await L.renderLinear('custom');
    // pixels du coin haut gauche (sol noir)
    const pts = [[20, 20], [60, 40], [100, 60], [320, 200]];
    out[name] = pts.map(([x, y]) => { const o = (y * img.w + x) * 4; return [img.data[o], img.data[o + 1], img.data[o + 2], img.data[o + 3]].map((v) => Number.isNaN(v) ? 'NaN' : +v.toFixed(4)); });
  }
  return out;
});
console.log(JSON.stringify(r));
console.log(logs.filter((l) => /error/i.test(l)).slice(0, 5).join('\n'));
await browser.close();
