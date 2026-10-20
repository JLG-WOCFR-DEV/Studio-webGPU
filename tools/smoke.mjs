// Ouvre le lab dans Chromium headless (WebGPU SwiftShader), journalise la console, fait des captures.
import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = process.argv[2] || 'shots';
fs.mkdirSync(OUT, { recursive: true });
export async function open({ w = 1280, h = 760, qs = '' } = {}) {
  const browser = await chromium.launch({
    executablePath: '/opt/pw-browsers/chromium-1194/chrome-linux/chrome',
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=swiftshader', '--use-webgpu-adapter=swiftshader'],
  });
  const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  // Chromium 141 de l'environnement de test connaît une ancienne forme (dictionnaire) de
  // GPUTextureViewDescriptor.swizzle ; three r185 passe la chaîne 'rgba'. Patch de TEST uniquement.
  await page.addInitScript(() => {
    if (typeof GPUTexture === 'undefined') return;
    const orig = GPUTexture.prototype.createView;
    GPUTexture.prototype.createView = function (d) {
      if (d && typeof d.swizzle === 'string') { d = { ...d }; delete d.swizzle; }
      return orig.call(this, d);
    };
  });
  const logs = [];
  const t0 = Date.now(); page.on('console', (m) => logs.push(`${((Date.now()-t0)/1000).toFixed(1)}s [${m.type()}] ${m.text().slice(0, 300)}`));
  page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
  await page.goto('http://localhost:5173/dist/local.html' + qs);
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 300000 }).catch(() => {});
  return { browser, page, logs };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { browser, page, logs } = await open({ qs: process.argv[3] || '', w: 800, h: 480 });
  await page.waitForTimeout(+(process.argv[4] || 4000));
  await page.screenshot({ path: `${OUT}/smoke.png` });
  console.log(logs.slice(0, 40).join('\n'));
  await browser.close();
}
