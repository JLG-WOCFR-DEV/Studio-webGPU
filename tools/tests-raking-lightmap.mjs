import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';

const browser = await chromium.launch(launchOptions());
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1300, height: 850 } });
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && !m.location().url.endsWith('/favicon.ico')) errors.push(m.text()); });
  await page.goto(`http://127.0.0.1:${process.env.PORT ?? 5186}/dist/studio.html?decor=chaux&noloop&nots`);
  const ready = () => page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 180000 });
  await ready();
  await page.getByRole('button', { name: 'Lumière', exact: true }).click();
  await page.getByRole('button', { name: 'Lumière rasante', exact: true }).click();
  await page.evaluate(() => { __studio.lightmap.quality = 'quick'; __studio.render(); });
  const lighting = () => page.evaluate(() => ({ light: __studio.bs.getLight(), ambient: __studio.scene.environmentIntensity,
    areas: __studio.bs.stage.rectLights.map(l => l.intensity), glass: __studio.bs.glass.envMapIntensity,
    backlight: __studio.bs.stage.backlight.light.intensity, exposure: __studio.renderer.toneMappingExposure,
    caustics: __studio.bs.caustics.enabled, camera: __studio.camera.position.toArray() }));
  const initial = await lighting();
  assert.deepEqual(initial.light, { intensity: 1.5, azimuth: -65, warmth: 0, elevation: 12 });
  assert.equal(initial.ambient, 0.04); assert.equal(initial.glass, 1);
  assert.ok(initial.areas.every(x => x === 0)); assert.equal(initial.backlight, 0);
  assert.equal(initial.caustics, true);
  await page.getByRole('button', { name: 'Activer les lightmaps', exact: true }).click();
  await page.waitForFunction(() => __studio.lightmap.ready || __studio.lightmap.error, null, { timeout: 180000 });
  assert.equal(await page.evaluate(() => __studio.lightmap.error), '');
  await page.evaluate(() => { __studio.lightmap.setGain(0.75); __studio.render(); });
  const baked = await page.evaluate(() => ({ ...__studio.lightmap.stats }));
  const intensities = () => page.evaluate(() => {
    const values = [];
    __studio.bs.stage.group.traverseVisible(o => { if (o.material?.lightMap) values.push(o.material.lightMapIntensity); });
    return values;
  });
  assert.ok((await intensities()).length > 0);
  for (let i = 0; i < 3; i++) {
    await page.getByRole('button', { name: 'Désactiver les lightmaps', exact: true }).click();
    assert.ok((await intensities()).every(v => v === 0));
    assert.deepEqual(await lighting(), initial);
    await page.getByRole('button', { name: 'Activer les lightmaps', exact: true }).click();
    assert.ok((await intensities()).every(v => v === 0.75));
    assert.deepEqual(await lighting(), initial);
  }
  assert.deepEqual(await page.evaluate(() => ({ ...__studio.lightmap.stats })), baked);
  await page.screenshot({ path: 'shots/studio-raking-controls.png' });
  // Changer la direction ne doit pas rallumer les éclairages d'appoint.
  await page.locator('#c-azimuth').fill('-60');
  await page.evaluate(() => __studio.render());
  assert.ok((await lighting()).areas.every(x => x === 0));
  // Le retour à une ambiance standard restaure la hauteur et le remplissage.
  await page.getByRole('button', { name: 'Studio', exact: true }).click();
  await page.evaluate(() => __studio.render());
  const restored = await lighting();
  assert.notEqual(restored.light.elevation, 12);
  assert.equal(restored.ambient, 1); assert.ok(restored.areas.some(x => x > 0));
  await page.getByRole('button', { name: 'Lumière rasante', exact: true }).click();
  await page.reload(); await ready();
  const reloaded = await lighting();
  assert.deepEqual(reloaded.light, initial.light);
  assert.equal(reloaded.ambient, 0.04); assert.equal(reloaded.glass, 1);
  assert.ok(reloaded.areas.every(x => x === 0));
  assert.deepEqual(errors, []);
  const result = { initial, restored, reloaded, togglesWithoutRebake: 6, errors };
  fs.writeFileSync('shots/raking-lightmap-results.json', JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
} finally { await browser.close(); }
