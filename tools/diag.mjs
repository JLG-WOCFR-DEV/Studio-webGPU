import { open } from './smoke.mjs';
const { browser, page, logs } = await open({ qs: process.argv[2] || '?nots&noloop', w: 1000, h: 560 });
const t = await page.evaluate(async () => {
  const L = window.__lab; if (!L) return 'no lab';
  const out = {};
  const c = L.renderer.domElement; out.canvas = [c.width, c.height, c.clientWidth, c.clientHeight];
  let t0 = performance.now(); L.renderOnce(); await L.renderer.backend.device.queue.onSubmittedWorkDone(); out.frame1 = performance.now() - t0;
  t0 = performance.now(); L.renderOnce(); await L.renderer.backend.device.queue.onSubmittedWorkDone(); out.frame2 = performance.now() - t0;
  out.info = { calls: L.renderer.info.render.calls, tex: L.renderer.info.memory.textures };
  return out;
});
console.log(JSON.stringify(t));
await page.screenshot({ path: 'shots/diag.png' });
console.log(logs.filter(l => !/TUNNEL|404|experimental|popError/.test(l)).join('\n'));
await browser.close();
