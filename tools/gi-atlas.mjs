import { open } from './harness.mjs';
const { browser, page, logs } = await open({ w: 640, h: 400, qs: '?nots&noloop&gi=low' });
await page.evaluate(() => { globalThis.__which = 'visibility'; });
const r = await page.evaluate(async () => {
  const L = window.__lab; L.setCaustics(false); L.setMode('custom'); L.setScene('atelier');
  const out = {};
  for (const n of [1, 40]) {
    await L.convergeGI(n);
    const t = L.gi.textures[globalThis.__which ?? 'irradiance']; const w = t.image.width, h = t.image.height;
    const buf = await L.renderer.backend.copyTextureToBuffer(t, 0, 0, w, h);
    const u16 = new Uint16Array(buf.buffer, buf.byteOffset, buf.byteLength / 2);
    const f = (x) => { const s = x >> 15, e = (x >> 10) & 31, m = x & 1023; return (s ? -1 : 1) * (e === 0 ? m / 1024 * 2 ** -14 : e === 31 ? (m ? NaN : Infinity) : (1 + m / 1024) * 2 ** (e - 15)); };
    let nan = 0, neg = 0, inf = 0, mx = 0;
    for (let i = 0; i < u16.length; i++) { if (i % 4 >= 2) continue; const v = f(u16[i]); if (Number.isNaN(v)) nan++; else if (!Number.isFinite(v)) inf++; else { if (v < 0) neg++; mx = Math.max(mx, v); } }
    out['n' + n] = { w, h, len: u16.length, nan, inf, neg, mx: +mx.toFixed(3) };
  }
  return out;
});
console.log(JSON.stringify(r));
await browser.close();
