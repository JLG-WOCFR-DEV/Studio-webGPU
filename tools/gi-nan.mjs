import { open } from './harness.mjs';
const { browser, page, logs } = await open({ w: 320, h: 200, qs: '?nots&noloop&gi=low' });
const r = await page.evaluate(async () => {
  const L = window.__lab; L.setCaustics(false); L.setMode('custom'); L.setScene(globalThis.__scene ?? 'atelier');
  await L.convergeGI(20);
  const out = {};
  for (const k of ['irradiance', 'visibility']) {
    const t = L.gi.textures[k]; const w = t.image.width, h = t.image.height;
    const buf = await L.renderer.backend.copyTextureToBuffer(t, 0, 0, w, h);
    const half = new Uint16Array(buf.buffer, buf.byteOffset, buf.byteLength / 2);
    let nan = 0, inf = 0, neg = 0, max = 0;
    for (const v of half) { const e = (v >> 10) & 31; if (e === 31) { if (v & 1023) nan++; else inf++; } else if (v >> 15 && (v & 0x7fff)) neg++; }
    out[k] = { w, h, n: half.length, nan, inf, neg };
  }
  return out;
});
console.log(JSON.stringify(r)); console.log(logs.filter((l) => /rror|warn/i.test(l)).slice(0, 5).join('\n')); await browser.close();
