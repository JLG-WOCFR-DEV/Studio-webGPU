// Capture avant/après des caustiques douces sur la scène 'noeud' : gauche = dur (une direction), droite = doux (0,25°, 64 frames).
import { open, writePNG } from './harness.mjs';
const { browser, page, logs } = await open({ w: 960, h: 560 });
const grab = async () => {
  await page.evaluate(async () => { window.__lab.renderOnce(); await window.__lab.renderer.backend.device.queue.onSubmittedWorkDone(); });
  const { w, h, b64 } = await page.evaluate(() => window.__readCanvas());
  return { w, h, buf: Buffer.from(b64, 'base64') };
};
await page.evaluate(() => { const L = window.__lab; L.setMode('custom'); L.setScene('noeud'); L.applyPreset('clair'); L.setLight(-37, 50); L.setCaustics(true); L.setCamera([1.6, 1.5, 2.4], [0, 0.4, 0]); });
await page.evaluate(() => window.__lab.setCausticsOptions({ softness: 0, accumulate: false }));
const a = await grab();
await page.evaluate(() => { const L = window.__lab; L.setCausticsOptions({ softness: 0.25, accumulate: true }); L.causticsUpdates(64); });
const b = await grab();
const out = Buffer.alloc(a.w * 2 * a.h * 4);
for (let y = 0; y < a.h; y++) { a.buf.copy(out, y * a.w * 8, y * a.w * 4, (y + 1) * a.w * 4); b.buf.copy(out, y * a.w * 8 + a.w * 4, y * a.w * 4, (y + 1) * a.w * 4); }
writePNG('shots/caus-soft-compare.png', a.w * 2, a.h, out);
console.log(logs.filter((l) => /error|warn/i.test(l)).slice(0, 10).join('\n'));
await browser.close();
