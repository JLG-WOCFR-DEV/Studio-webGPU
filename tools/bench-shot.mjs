// Capture du canvas du banc (headless) pour vérifier le rendu de la scène de mesure.
import { chromium } from 'playwright';
import { initScript, writePNG } from './harness.mjs';
const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium-1194/chrome-linux/chrome', args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=swiftshader', '--use-webgpu-adapter=swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1000, height: 700 }, deviceScaleFactor: 1 });
await page.addInitScript(initScript);
const logs = []; page.on('console', (m) => logs.push(m.text().slice(0, 300))); page.on('pageerror', (e) => logs.push('ERR ' + e.message));
await page.goto(`http://localhost:${process.env.PORT ?? 5173}/dist/bench-local.html`);
await page.waitForFunction(() => document.getElementById('status')?.textContent?.startsWith('Prêt'), null, { timeout: 300000 });
const name = process.argv[2] ?? 'custom G1 v2.2';
await page.evaluate((n) => window.__bench.run([n], 1, undefined, 1, 2), name);
const { w, h, b64 } = await page.evaluate(() => window.__readCanvas());
writePNG(`shots/bench-${name.replace(/[^a-z0-9]+/gi, '-')}.png`, w, h, Buffer.from(b64, 'base64'));
console.log(logs.filter((l) => /rror/i.test(l)).slice(0, 5).join('\n')); await browser.close();
