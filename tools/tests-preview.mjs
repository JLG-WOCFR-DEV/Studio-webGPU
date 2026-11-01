import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';
const browser = await chromium.launch(launchOptions());
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 700 } });
  const errors = [], warnings = [];
  page.on('response', r => { if (r.status() >= 400) console.error(`${r.status()} ${r.url()}`); });
  page.on('pageerror', e => { errors.push(e.message); console.error(e.message); });
  page.on('console', m => {
    if (m.type() === 'error') { errors.push(m.text()); console.error(m.text().slice(0,2000)); }
    if (m.type() === 'warning') warnings.push(m.text());
  });
  await page.goto(`http://localhost:${process.env.PORT ?? 5173}/dist/preview.html?noloop`);
  await page.waitForFunction(() => document.documentElement.dataset.ready || document.documentElement.dataset.error, null, { timeout: 180000 });
  const failure = await page.evaluate(() => document.documentElement.dataset.error);
  assert.equal(failure, undefined);
  const render = () => page.evaluate(async () => {
    for (let i = 0; i < 16; i++) { __preview.render(); await __preview.renderer.backend.device.queue.onSubmittedWorkDone(); }
  });
  await render();
  await page.screenshot({ path: 'shots/preview-image.png' });
  const info = await page.evaluate(() => ({ pmrem: __preview.pmremStats, probes: __preview.probes.bakedProbes.length,
    cubeArray: __preview.probes.texture.isCubeArrayTexture, coverage: __preview.reflections.outputCoverage,
    webgpu: __preview.renderer.backend.isWebGPUBackend, errors: __preview.gpuErrors }));
  assert.equal(info.webgpu, true); assert.equal(info.cubeArray, true); assert.equal(info.probes, 1);
  assert.equal(info.coverage, true); assert.ok(info.pmrem.passes >= 2); assert.ok(info.pmrem.dispatches > 0);
  info.reflectionComparison = await page.evaluate(async () => {
    const p = __preview, { DataUtils } = await import('three/webgpu');
    async function read(screen, local) {
      p.enabled.value = screen; p.localEnabled.value = local; p.denoiser.reset();
      for (let i = 0; i < 24; i++) { p.render(); await p.renderer.backend.device.queue.onSubmittedWorkDone(); }
      const rt = p.temporal.beautyNode.passNode.renderTarget;
      return Array.from(await p.renderer.readRenderTargetPixelsAsync(rt, 0, 0, rt.width, rt.height), DataUtils.fromHalfFloat);
    }
    const global = await read(0, 0), local = await read(0, 1), screen = await read(1, 1);
    const compare = (a, b) => {
      let delta = 0, peak = 0, bad = 0;
      for (let i = 0; i < a.length; i++) if (i % 4 < 3) {
        delta += Math.abs(a[i] - b[i]); peak = Math.max(peak, a[i]);
        if (!Number.isFinite(a[i]) || !Number.isFinite(b[i])) bad++;
      }
      return { meanDelta: delta / (a.length * 0.75), peak, bad };
    };
    return { probes: compare(local, global), ssr: compare(screen, local) };
  });
  for (const check of Object.values(info.reflectionComparison)) { assert.equal(check.bad, 0); assert.ok(check.meanDelta > 0.001); }
  await page.getByRole('radio', { name: 'Couverture', exact: true }).click(); await render();
  await page.screenshot({ path: 'shots/preview-coverage.png' });
  await page.getByRole('radio', { name: 'Image', exact: true }).click();
  await page.evaluate(async () => { __preview.localEnabled.value = 0; __preview.enabled.value = 0; });
  await render(); await page.screenshot({ path: 'shots/preview-environment.png' });
  await page.evaluate(async () => { __preview.localEnabled.value = 1; __preview.enabled.value = 1; await __preview.rebake(); });
  await render();
  await page.setViewportSize({ width: 900, height: 600 }); await render();
  await page.screenshot({ path: 'shots/preview-resize.png' });
  info.errors = await page.evaluate(() => __preview.gpuErrors);
  await page.evaluate(() => __preview.dispose());
  const limited = await browser.newPage();
  await limited.addInitScript(() => {
    navigator.gpu.requestAdapter = async () => ({ limits: { maxSampledTexturesPerShaderStage: 16 } });
  });
  await limited.goto(`http://localhost:${process.env.PORT ?? 5173}/dist/preview.html?noloop`);
  await limited.waitForFunction(() => document.documentElement.dataset.error);
  info.limitedAdapter = await limited.locator('#status').innerText();
  assert.match(info.limitedAdapter, /24 textures/);
  assert.equal(await limited.getByRole('link', { name: 'Retour au Studio r187' }).getAttribute('href'), 'studio.html');
  await limited.close();
  fs.writeFileSync('shots/preview-results.json', JSON.stringify({ info, errors, warnings }, null, 2));
  assert.deepEqual(info.errors, []); assert.deepEqual(errors, []);
  console.log('PASS : variante WebGPU, SSR coverage, débruitage, sonde/cube array, compute PMREM, recapture, resize, dispose.');
} finally { await browser.close(); }
