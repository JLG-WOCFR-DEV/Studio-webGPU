import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';

const browser = await chromium.launch(launchOptions());
try {
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(`http://localhost:${process.env.PORT ?? 5173}/dist/preview.html?noloop&givre=0.4`);
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 120000 });
  const frost = await page.evaluate(() => __preview.bs.wet.params.frost);
  assert.equal(frost, 0.4, 'Le givre demandé doit être présent dans le rendu expérimental');
  const wet = await page.evaluate(async () => {
    const p = __preview, b = p.bs, { DataUtils } = await import('three/webgpu');
    p.controls.enableDamping = false;
    p.camera.position.set(0.9, 0.6, 1.4); p.controls.target.set(0, 0.48, 0); p.controls.update();
    p.advance(20);
    async function read(fog, drops) {
      b.setShow(fog, drops); p.denoiser.reset();
      for (let i = 0; i < 20; i++) { p.render(); await p.renderer.backend.device.queue.onSubmittedWorkDone(); }
      const rt = p.temporal.beautyNode.passNode.renderTarget;
      return Array.from(await p.renderer.readRenderTargetPixelsAsync(rt, 0, 0, rt.width, rt.height), DataUtils.fromHalfFloat);
    }
    const all = await read(true, true), noDrops = await read(true, false), dry = await read(false, false);
    await read(true, true);
    const delta = (a, b) => a.reduce((sum, v, i) => sum + (i % 4 < 3 ? Math.abs(v - b[i]) : 0), 0) / (a.length * 0.75);
    return { drops: b.wet.drops.length, time: p.surface.time, dropsDelta: delta(all, noDrops), frostDelta: delta(noDrops, dry), errors: p.gpuErrors };
  });
  assert.ok(wet.drops > 0); assert.equal(Math.round(wet.time), 20);
  assert.ok(wet.dropsDelta > 0.0001, 'Les gouttes doivent modifier les pixels');
  assert.ok(wet.frostDelta > 0.001, 'Le givre doit modifier les pixels');
  assert.deepEqual(wet.errors, []);
  await page.locator('canvas').screenshot({ path: 'shots/preview-wet.png' });
  await page.getByLabel('Gouttes visibles', { exact: true }).uncheck();
  assert.equal(await page.evaluate(() => __preview.surface.drops), false);
  await page.getByLabel('Gouttes visibles', { exact: true }).check();
  await page.getByRole('button', { name: 'Avancer de 10 secondes' }).click();
  assert.equal(Math.round(await page.evaluate(() => __preview.surface.time)), 30);
  await page.close();
  const live = await browser.newPage({ viewport: { width: 900, height: 600 } });
  live.on('pageerror', e => errors.push(e.message));
  await live.goto(`http://localhost:${process.env.PORT ?? 5173}/dist/preview.html`);
  await live.waitForFunction(() => window.__preview?.surface.time > 0.1, null, { timeout: 120000 });
  await live.getByLabel('Animer la condensation', { exact: true }).uncheck();
  const paused = await live.evaluate(() => __preview.surface.time);
  await live.waitForTimeout(300);
  assert.equal(await live.evaluate(() => __preview.surface.time), paused, 'La pause doit arrêter la simulation');
  assert.equal(await live.evaluate(() => __preview.bs.wet.params.frost), 0.4);
  fs.writeFileSync('shots/preview-wet-results.json', JSON.stringify({ frost, wet, live: { advanced: paused, paused: true }, errors }, null, 2));
  assert.deepEqual(errors, []);
  console.log('PASS givre et gouttes expérimentaux', JSON.stringify(wet));
} finally { await browser.close(); }
