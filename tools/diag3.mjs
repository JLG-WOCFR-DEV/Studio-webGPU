import { open } from './harness.mjs';
const { browser, page } = await open({ w: 900, h: 520 });
const r = await page.evaluate(async () => {
  const L = window.__lab; L.renderOnce();
  const out = { db: L.dbSize(), canvas: [L.renderer.domElement.width, L.renderer.domElement.height] };
  const img = await L.renderLinear('custom');
  out.img = [img.w, img.h, img.data.length];
  const raw = await L.renderer.readRenderTargetPixelsAsync(L.manager.groups[0].clean, 0, 0, 4, 4);
  out.raw4 = [raw.constructor.name, raw.length];
  const rt = L.manager.groups[0].clean;
  const rawFull = await L.renderer.readRenderTargetPixelsAsync(rt, 0, 0, rt.width, rt.height);
  out.cleanRT = [rt.width, rt.height, rawFull.constructor.name, rawFull.length, rawFull.length / rt.height];
  return out;
});
console.log(JSON.stringify(r)); await browser.close();
