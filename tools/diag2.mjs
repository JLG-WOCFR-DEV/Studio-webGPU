import { open, writePNG } from './harness.mjs';
const { browser, page, logs } = await open({ w: 900, h: 520 });
const BASE = { ior: 1.0, thickness: 1, dispersion: 0, transmission: 1, roughness: 0, internalBlur: 0, clearcoat: 0, iridescence: 0, attenuationInfinite: true, color: '#ffffff', samples: 1, backside: false, distortion: 0 };
const save = async (name, fnBody) => {
  const img = await page.evaluate(fnBody, BASE);
  const buf = Buffer.alloc(img.w * img.h * 4);
  for (let i = 0; i < img.w * img.h; i++) for (let c = 0; c < 3; c++) buf[i * 4 + c] = Math.max(0, Math.min(255, Math.round(img.d[i * 4 + c] * 255))); 
  for (let i = 0; i < img.w * img.h; i++) buf[i * 4 + 3] = 255;
  writePNG(`shots/${name}.png`, img.w, img.h, buf);
  console.log(name, img.w, img.h, 'center', [0,1,2].map(c => img.d[((img.h>>1)*img.w + (img.w>>1))*4+c].toFixed(4)));
};
await save('dbg-disp-ior1', async (b) => { const L = window.__lab; L.setMode('custom'); L.setScene('boule'); L.set(b); L.setCamera([0,1.03,4],[0,1.03,0]); L.debugScene(true); L.setDebugView(1); const r = await L.renderLinear('custom'); return { w: r.w, h: r.h, d: Array.from(r.data) }; });
await save('dbg-T-L0', async (b) => { const L = window.__lab; L.setDebugView(3); const g = L.objects[0].custom.material.glass; g.debugLength.value = 0; const r = await L.renderLinear('custom'); return { w: r.w, h: r.h, d: Array.from(r.data) }; });
await save('dbg-energy-native', async (b) => { const L = window.__lab; L.setDebugView(0); L.objects[0].custom.material.glass.debugLength.value = -1; L.debugScene(false); L.set({ior:1.5, thickness: 0.5}); L.energyScene(true); const r = await L.renderLinear('native'); return { w: r.w, h: r.h, d: Array.from(r.data) }; });
console.log(logs.filter(l=>/error/i.test(l)).join('\n'));
await browser.close();
