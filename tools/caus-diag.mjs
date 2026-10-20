import { open, writePNG } from './harness.mjs';
const { browser, page } = await open({ w: 900, h: 520 });
const m = await page.evaluate(async () => {
  const L = window.__lab; L.setMode('custom'); L.setScene('boule'); L.applyPreset('clair'); L.set({ dispersion: 0 }); L.setLight(-37, 50); L.setCaustics(true, false);
  L.caustics.debugOrigin.value = 1; const r = await L.readCausticMap(); L.caustics.debugOrigin.value = 0;
  let red = 0, green = 0, blue = 0; for (let i = 0; i < r.w * r.h; i++) { red += r.data[i*4] > 0.5; green += r.data[i*4+1] > 0.5 && r.data[i*4] < 0.5; blue += r.data[i*4+2] > 0.5; }
  return { w: r.w, red, green, blue, d: Array.from(r.data.filter((_, i) => i % 4 !== 3)).map(v => Math.max(0, Math.min(255, Math.round(v * 255)))) };
});
console.log({ red: m.red, green: m.green, blue: m.blue });
const buf = Buffer.alloc(m.w * m.w * 4); for (let i = 0; i < m.w * m.w; i++) { buf[i*4] = m.d[i*3]; buf[i*4+1] = m.d[i*3+1]; buf[i*4+2] = m.d[i*3+2]; buf[i*4+3] = 255; }
writePNG('shots/caus-origin.png', m.w, m.w, buf); await browser.close();
