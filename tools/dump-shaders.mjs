import { open } from './harness.mjs';
import fs from 'node:fs';
const { browser, page, logs } = await open({ w: 800, h: 480 });
const r = await page.evaluate(async () => {
  const L = window.__lab; L.setMode('custom'); L.setScene('boule'); L.applyPreset('clair'); L.renderOnce();
  const c = await L.shader(0, 'custom'); const n = await L.shader(0, 'native');
  return { c: c.fragmentShader, n: n.fragmentShader };
});
fs.writeFileSync('shots/frag-custom.wgsl', r.c); fs.writeFileSync('shots/frag-native.wgsl', r.n);
console.log(logs.join('\n')); await browser.close();
