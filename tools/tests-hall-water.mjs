import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';

const browser = await chromium.launch(launchOptions());
const results = {}, errors = [];
const base = `http://127.0.0.1:${process.env.PORT ?? 5193}/dist/`;
const defaults = { intensity: 1, sharpness: 0.8, waves: 0.65 };
fs.mkdirSync('shots/hall-water', { recursive: true });
try {
  for (const mode of ['studio', 'studio-advanced']) {
    const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
    page.on('pageerror', e => errors.push(`${mode}: ${e.message}`));
    page.on('console', m => { if (m.type() === 'error' && !m.location().url.endsWith('/favicon.ico')) errors.push(`${mode}: ${m.text()}`); });
    const ready = () => page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 180000 });
    await page.goto(`${base}${mode}.html?decor=salle&noloop&nots`); await ready();
    await page.evaluate(() => {
      window.waterGPU = [];
      __studio.renderer.backend.device.addEventListener('uncapturederror', e => waterGPU.push(e.error.message));
      __studio.seek(8);
      __studio.camera.position.set(3, 2.8, 6);
      __studio.controls.target.set(0, 0.6, -1);
      __studio.controls.update();
    });
    const settings = () => page.evaluate(() => __studio.bs.getHallWaterSettings());
    const render = () => page.evaluate(async () => {
      await __studio.bs.image.prepare();
      for (let i = 0; i < 8; i++) { __studio.render(); await __studio.renderer.backend.device.queue.onSubmittedWorkDone(); }
    });
    await render();
    assert.deepEqual(await settings(), defaults);
    await page.screenshot({ path: `shots/hall-water/${mode}-default.png` });
    await page.locator('#scene-btn').click();
    assert.equal(await page.locator('#g-hall-water').isVisible(), true);
    // Real keyboard interaction, including zero then restoration of the reflection lobe.
    const intensity = page.getByLabel('Intensité des reflets', { exact: true });
    await intensity.focus(); await intensity.press('Home'); await render();
    assert.equal((await settings()).intensity, 0);
    assert.equal(new URL(page.url()).searchParams.get('eau-reflets'), '0');
    await intensity.press('End'); await render();
    assert.equal((await settings()).intensity, 1);
    for (const [key, value] of [['intensity', 0.35], ['sharpness', 0.2], ['waves', 0]]) {
      await page.locator(`#c-hall-water-${key}`).fill(String(value));
    }
    await render();
    const custom = await settings();
    assert.deepEqual(custom, { intensity: 0.35, sharpness: 0.2, waves: 0 });
    await page.screenshot({ path: `shots/hall-water/${mode}-controls.png` });
    assert.deepEqual(await page.evaluate(() => waterGPU), []);
    await page.reload(); await ready();
    assert.deepEqual(await settings(), custom);
    await page.locator('#scene-btn').click();
    await page.getByRole('button', { name: 'Réinitialiser les reflets de l’eau', exact: true }).click();
    assert.deepEqual(await settings(), defaults);
    assert.equal([...new URL(page.url()).searchParams.keys()].some(k => k.startsWith('eau-')), false);
    await page.locator('#scene-btn').click();
    // Exercise the two visual controls independently at their extremes.
    for (const [name, values] of [['calm', { waves: 0 }], ['waves', { waves: 2 }], ['soft', { waves: 0, sharpness: 0 }]]) {
      await page.evaluate(values => {
        __studio.bs.setHallWaterSettings(values); __studio.seek(8);
        __studio.camera.position.set(3, 2.8, 6); __studio.controls.target.set(0, 0.6, -1); __studio.controls.update();
      }, values);
      await render();
      await page.screenshot({ path: `shots/hall-water/${mode}-${name}.png` });
    }
    await page.goto(`${base}${mode}.html?decor=salle&noloop&nots&eau-reflets=NaN&eau-nettete=99&eau-ondes=-5`); await ready();
    assert.deepEqual(await settings(), { intensity: 1, sharpness: 1, waves: 0 });
    await page.goto(`${base}${mode}.html?decor=studio&noloop&nots`); await ready();
    await page.locator('#scene-btn').click();
    assert.equal(await page.locator('#g-hall-water').isVisible(), false);
    assert.equal(await settings(), null);
    results[mode] = { defaults, custom, keyboard: true, reload: true, reset: true, bounds: true, otherDecorHidden: true };
    await page.close();
    console.log(`${mode}: hall water checks passed`);
  }
  assert.deepEqual(errors, []);
} finally {
  fs.writeFileSync('shots/hall-water/results.json', JSON.stringify({ results, errors }, null, 2));
  await browser.close();
}
