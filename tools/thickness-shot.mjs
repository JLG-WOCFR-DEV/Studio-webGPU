// Capture comparée épaisseur uniforme / mesurée : scène dragon, préréglage ambre → shots/thickness-compare.png
import { open, writePNG } from './harness.mjs';
const W = 900, H = 560;
const { browser, page, logs } = await open({ w: W, h: H, qs: '?nots&noloop&gi=off' });
await page.evaluate(async () => {
  const L = window.__lab; L.setMode('custom'); L.setCaustics(true); L.setScene('dragon');
  for (let i = 0; i < 100 && L.objects?.length !== 1; i++) await new Promise((r) => setTimeout(r, 200));
  await new Promise((r) => setTimeout(r, 1500));
  L.applyPreset('ambre');
  L.setCamera([2.6, 1.7, 3.9], [0, 0.9, 0]);
});
const grab = async (mode) => {
  await page.evaluate(async (m) => { const L = window.__lab; L.set({ thicknessMode: m }); L.renderOnce(); await L.renderer.backend.device.queue.onSubmittedWorkDone(); }, mode);
  const { w, h, b64 } = await page.evaluate(() => window.__readCanvas());
  return { w, h, px: Buffer.from(b64, 'base64') };
};
const a = await grab('uniform'), b = await grab('measured');
// côte à côte (gauche uniforme, droite mesurée), séparés par une bande de 4 px
const gap = 4, w = a.w + gap + b.w, h = a.h, out = Buffer.alloc(w * h * 4, 255);
for (let y = 0; y < h; y++) {
  a.px.copy(out, (y * w) * 4, y * a.w * 4, (y + 1) * a.w * 4);
  b.px.copy(out, (y * w + a.w + gap) * 4, y * b.w * 4, (y + 1) * b.w * 4);
}
writePNG('shots/thickness-compare.png', w, h, out);
console.log('shots/thickness-compare.png', w, h, '(gauche : uniforme, droite : mesurée)');
console.log(logs.filter((l) => /rror/i.test(l)).slice(0, 8).join('\n'));
await browser.close();
