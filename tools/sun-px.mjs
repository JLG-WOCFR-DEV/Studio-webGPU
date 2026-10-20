import { open } from './harness.mjs';
const { browser, page } = await open({ w: 320, h: 200, qs: '?nots&noloop&gi=off' });
const r = await page.evaluate(async () => {
  const L = window.__lab; L.setMode('custom'); L.setScene('boule'); L.setCamera([1.2, 3.6, 4.6], [0, 0.3, 0]);
  const key = L.scene.children.find((c) => c.isDirectionalLight);
  const px = async () => { const img = await L.renderLinear('custom'); const o = (150 * img.w + 40) * 4; return [img.data[o], img.data[o + 1], img.data[o + 2]].map((v) => +v.toFixed(4)); };
  const out = {};
  L.setCaustics(true); out.causOn = await px();
  L.setCaustics(false); out.causOff = await px();
  key.intensity = 0; out.causOffSun0 = await px(); key.intensity = 3.4;
  L.caustics.enabled = false; out.again = await px();
  // retire l'émissif des récepteurs
  L.scene.traverse((o) => { if (o.material?.emissiveNode) { o.material.emissiveNode = null; o.material.needsUpdate = true; } });
  out.noEmissive = await px();
  return out;
});
console.log(JSON.stringify(r)); await browser.close();
