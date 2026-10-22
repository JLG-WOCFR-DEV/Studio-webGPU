import { open } from './harness.mjs';
const { browser, page, logs } = await open({ w: 640, h: 400, qs: '?nots&noloop&gi=off' });
const r = await page.evaluate(async () => {
  const L = window.__lab; L.setMode('custom'); L.setCaustics(false); L.setScene('vitre'); L.setWet({ auto: false, fog: 0, nucleation: 0 });
  L.wetStep(2);
  const st = async (which) => { const { data } = await L.readWet(0, which); const n = data.length / 4; const s = [0, 0, 0], mx = [0, 0, 0]; let nan = 0; for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) { const v = data[4 * i + c]; if (!Number.isFinite(v)) { nan++; continue; } s[c] += v; mx[c] = Math.max(mx[c], v); } return { mean: s.map((x) => +(x / n).toFixed(5)), max: mx.map((x) => +x.toFixed(4)), nan }; };
  const out = { sec: { state: await st('state'), height: await st('height') } };
  const w = L.wet(0); w.addDrop(0.5, 0.7, 0.008); L.wetStep(1);
  out.drop = { height: await st('height') };
  L.setWet({ fog: 0.9 }); L.wetStep(60, 1 / 15);
  out.fog = { state: await st('state') };
  for (let k = 0; k <= 10; k++) { w.wipe(0.3 + k * 0.03, 0.5, 0.06, 1); w.update(1 / 60); }
  const { w: W, h: H, data } = await L.readWet(0, 'state'); const at = (u, v) => data[4 * (Math.floor(v * (H - 1)) * W + Math.floor(u * (W - 1)))];
  out.wipe = { onPath: +at(0.45, 0.5).toFixed(3), offPath: +at(0.45, 0.8).toFixed(3), onPathFlipV: +at(0.45, 0.5).toFixed(3) };
  return out;
});
console.log(JSON.stringify(r)); console.log(logs.filter((l) => /rror/i.test(l)).slice(0, 5).join('\n')); await browser.close();
