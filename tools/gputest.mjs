import { chromium } from 'playwright';
const flagsets = [
  ['--enable-unsafe-webgpu','--enable-features=Vulkan','--use-angle=swiftshader','--use-webgpu-adapter=swiftshader'],
  ['--enable-unsafe-webgpu','--enable-features=Vulkan,WebGPU','--use-vulkan=swiftshader','--disable-vulkan-surface'],
  ['--enable-unsafe-webgpu'],
];
for (const args of flagsets) {
  const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium-1194/chrome-linux/chrome', args, headless: true });
  const p = await b.newPage(); await p.goto('http://localhost:5173/public/index.html');
  const r = await p.evaluate(async () => { if (!navigator.gpu) return 'no navigator.gpu'; const a = await navigator.gpu.requestAdapter(); if (!a) return 'no adapter'; const i = a.info || {}; return 'adapter: ' + JSON.stringify({vendor:i.vendor, arch:i.architecture, desc:i.description, ts: a.features.has('timestamp-query')}); });
  console.log(args.join(' '), '=>', r);
  await b.close();
}
