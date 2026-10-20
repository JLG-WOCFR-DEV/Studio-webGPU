import { open, snap } from './harness.mjs';
const { browser, page, logs } = await open({ w: 1200, h: 640 });
const ev = (f, a) => page.evaluate(f, a);
const runs = (process.argv[2] || 'split|boule|clair').split(';');
for (const r of runs) {
  const [mode, scene, preset, extra, tag] = r.split('|');
  await ev(([m, s, p, x]) => { const L = window.__lab; L.setMode(m); L.setScene(s); L.applyPreset(p); if (x) { const o = JSON.parse(x); if ('debugView' in o) { L.setDebugView(o.debugView); delete o.debugView; } else L.setDebugView(0); L.set(o); if ('captureMSAA' in o) L.setScene(s); } else L.setDebugView(0); }, [mode, scene, preset, extra]);
  const t0 = Date.now();
  await snap(page, `shots/${mode}-${scene}-${preset}${tag ? '-' + tag : ''}.png`);
  console.log(r, Date.now() - t0, 'ms');
}
console.log(logs.join('\n'));
await browser.close();
