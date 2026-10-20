import { open, snap, writePNG } from './harness.mjs';
const { browser, page, logs } = await open({ w: 1100, h: 640 });
const runs = (process.argv[2] || 'boule|clair|50|-37').split(';');
for (const r of runs) {
  const [scene, preset, el, az, tag] = r.split('|');
  await page.evaluate(([s, p, el, az]) => { const L = window.__lab; L.setMode('custom'); L.setScene(s); L.applyPreset(p); L.setLight(+az, +el); L.setCaustics(true); L.setCamera([2.2, 2.6, 3.6], [0, 0.5, 0]); }, [scene, preset, el, az]);
  await snap(page, `shots/caus-${scene}-${preset}-${tag || el}.png`);
  const m = await page.evaluate(async () => { const r = await window.__lab.readCausticMap(); let s = 0, mx = 0, n = r.w * r.h; for (let i = 0; i < n; i++) { const v = r.data[i * 4 + 1]; s += v; mx = Math.max(mx, v); } return { w: r.w, mean: s / n, max: mx, rgb: Array.from(r.data.slice(0, 0)) , data: Array.from(r.data.filter((_, i) => i % 4 !== 3)).map(v => Math.min(255, Math.round(v * 60))) }; });
  const buf = Buffer.alloc(m.w * m.w * 4); for (let i = 0; i < m.w * m.w; i++) { buf[i*4] = m.data[i*3]; buf[i*4+1] = m.data[i*3+1]; buf[i*4+2] = m.data[i*3+2]; buf[i*4+3] = 255; }
  writePNG(`shots/causmap-${scene}-${tag || el}.png`, m.w, m.w, buf);
  console.log(r, 'E mean', m.mean.toFixed(4), 'max', m.max.toFixed(2));
}
console.log(logs.filter(l => /error|warn/i.test(l)).slice(0, 10).join('\n'));
await browser.close();
