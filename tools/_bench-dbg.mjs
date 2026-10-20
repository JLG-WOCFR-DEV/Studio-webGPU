import { chromium } from 'playwright';
import { initScript, writePNG } from './harness.mjs';
const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium-1194/chrome-linux/chrome', args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=swiftshader', '--use-webgpu-adapter=swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1000, height: 700 }, deviceScaleFactor: 1 });
await page.addInitScript(initScript);
const logs = []; page.on('console', (m) => logs.push(m.text().slice(0, 300))); page.on('pageerror', (e) => logs.push('ERR ' + e.message));
await page.goto(`http://localhost:5173/dist/bench-local.html`);
await page.waitForFunction(() => document.getElementById('status')?.textContent?.startsWith('Prêt'), null, { timeout: 300000 });
const r = await page.evaluate(async () => {
  const B = window.__bench; await B.run(['custom G1 v2.2'], 1, undefined, 1, 2);
  const g = B.manager.groups[0]; const out = {};
  for (const [k, rt, i] of [['clean', g.clean, 0], ['back0', g.backsideTarget, 0], ['back1', g.backsideTarget, 1]]) {
    const w = rt.width, h = rt.height; const buf = await B.renderer.readRenderTargetPixelsAsync(rt, Math.floor(w / 2), Math.floor(h / 2), 4, 1, i);
    out[k] = [w, h, Array.from(buf).slice(0, 8).map((v) => +v.toFixed(3))];
  }
  const m = B.meshes()[0];
  for (const dv of [4, 3, 5, 1]) { m.material.glass.debugView.value = dv; B.renderer.render(B.scene, B.camera); await B.renderer.backend.device.queue.onSubmittedWorkDone(); const c = await window.__readCanvas(); const i = (Math.floor(c.h / 2) * c.w + Math.floor(c.w / 2)) * 4; const px = Uint8Array.from(atob(c.b64), (ch) => ch.charCodeAt(0)); out['dv' + dv] = [px[i], px[i + 1], px[i + 2]]; }
  m.material.glass.debugView.value = 0; out.mat = { thicknessMode: m.material.glass.thicknessMode.value, role: m.material.role, bde: m.material.backsideDepthEnabled.value };
  return out;
});
console.log(JSON.stringify(r)); console.log(logs.filter((l) => /rror/i.test(l)).slice(0, 5).join('\n')); await browser.close();
