import { open } from './harness.mjs';
const qs = process.argv[2] ?? '?nots&noloop&gi=off';
const { browser, page } = await open({ w: 320, h: 200, qs });
const r = await page.evaluate(async () => {
  const L = window.__lab; L.setMode('custom'); L.setScene('boule'); L.setCamera([1.2, 3.6, 4.6], [0, 0.3, 0]); L.setCaustics(false);
  const key = L.scene.children.find((c) => c.isDirectionalLight);
  const px = async () => { const img = await L.renderLinear('custom'); const o = (150 * img.w + 40) * 4; return [img.data[o], img.data[o + 1], img.data[o + 2]].map((v) => +v.toFixed(4)); };
  const out = {};
  key.intensity = 0; out.sun0 = await px();
  L.scene.traverse((o) => { const m = o.material; if (m && Object.prototype.hasOwnProperty.call(m, 'setupEnvironment')) { delete m.setupEnvironment; m.customProgramCacheKey = () => 'plain'; m.needsUpdate = true; } });
  out.sun0plain = await px();
  return out;
});
console.log(qs, JSON.stringify(r)); await browser.close();
