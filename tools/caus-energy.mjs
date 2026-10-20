import { open } from './harness.mjs';
const { browser, page } = await open({ w: 900, h: 520 });
const r = await page.evaluate(async () => {
  const L = window.__lab; L.setMode('custom'); L.setScene('boule'); L.applyPreset('clair'); L.set({ attenuationInfinite: true, dispersion: 0 }); L.setLight(-37, 50); L.setCaustics(true, false);
  const C = L.caustics; const out = {};
  const stat = async () => { const m = await L.readCausticMap(); let s = 0; const n = m.w * m.h; for (let i = 0; i < n; i++) s += m.data[i * 4 + 1]; return +(s / n).toFixed(5); };
  for (const mr of [40, 1000, 100000]) {
    C.options.maxRatio = mr; C['maxRatioU'].value = mr;
    C.debugUnitWeight.value = 1; out['unit_maxRatio_' + mr] = await stat();
    C.debugUnitWeight.value = 0; out['phys_maxRatio_' + mr] = await stat();
  }
  // proportion de la carte couverte par le verre (rayons réfractés)
  return out;
});
console.log(JSON.stringify(r, null, 1)); await browser.close();
