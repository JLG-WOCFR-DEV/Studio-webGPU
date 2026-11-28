import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';

const browser = await chromium.launch(launchOptions());
const errors = [], warnings = [], results = {};
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 750 } });
  page.on('pageerror', e => { errors.push(e.message); console.error(e.message); });
  page.on('console', m => {
    if (m.type() === 'error' && !m.location().url.endsWith('/favicon.ico')) { errors.push(m.text()); console.error(m.text().slice(0, 1000)); }
    if (m.type() === 'warning') warnings.push(m.text());
  });
  const root = `http://localhost:${process.env.PORT ?? 5173}/dist/${process.env.STUDIO_PAGE ?? 'studio.html'}?nots&noloop`;
  for (const decor of ['studio', 'chaux', 'satinrose']) {
    await page.goto(`${root}&decor=${decor}`);
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 180000 });
    await page.evaluate(floor => {
      const s = __studio;
      window.savedLightmapState = { geometry: s.bs.glassMesh.geometry, material: s.bs.glassMesh.material,
        glassEnv: s.bs.glass.envMap, sceneEnv: s.scene.environment,
        emissive: s.bs.stage.materials.socle.emissiveNode, cycEmissive: s.bs.stage.materials.cyclorama.emissiveNode,
        cycGeometry: s.bs.stage.cyclorama.geometry, socleGeometry: s.bs.stage.socle.geometry,
        floorGeometry: s.scene.getObjectByName(floor)?.geometry };
      s.lightmap.quality = 'quick';
      for (let i = 0; i < 40; i++) s.render();
    }, `sol-${decor}`);
    await page.screenshot({ path: `shots/studio-lightmap-${decor}-before.png` });
    await page.getByRole('button', { name: 'Graphismes', exact: true }).click();
    await page.getByRole('radio', { name: 'Lightmap', exact: true }).click();
    await page.waitForFunction(() => __studio.lightmap.ready || __studio.lightmap.error, null, { timeout: 180000 });
    const initial = await page.evaluate(() => ({ ...__studio.lightmap.stats, error: __studio.lightmap.error, ready: __studio.lightmap.ready }));
    assert.equal(initial.error, ''); assert.equal(initial.ready, true);
    await page.getByRole('button', { name: 'Fermer le panneau Graphismes' }).click();
    await page.evaluate(() => { for (let i = 0; i < 12; i++) __studio.render(); });
    await page.screenshot({ path: `shots/studio-lightmap-${decor}-after.png` });
    const measurements = await page.evaluate(async () => {
      const s = __studio, saved = savedLightmapState, r = s.renderer;
      const { RenderTarget, HalfFloatType, DataUtils } = await import('three/webgpu');
      const target = new RenderTarget(320, 220, { type: HalfFloatType });
      async function read(gain, glass = true, caustics = true) {
        s.lightmap.setGain(gain); s.bs.glassMesh.visible = glass;
        s.bs.caustics.enabledU.value = caustics ? 1 : 0;
        s.bs.manager.capture(s.scene, s.camera);
        r.setRenderTarget(target); r.render(s.scene, s.camera); r.setRenderTarget(null);
        const data = await r.readRenderTargetPixelsAsync(target, 0, 0, 320, 220);
        return Array.from(data, DataUtils.fromHalfFloat);
      }
      function compare(a, b) {
        let delta = 0, bad = 0;
        for (let i = 0; i < a.length; i++) if (i % 4 < 3) { delta += Math.abs(a[i] - b[i]); if (!Number.isFinite(a[i]) || !Number.isFinite(b[i])) bad++; }
        return { delta: delta / (320 * 220 * 3), bad };
      }
      try {
        const zero = await read(0), on = await read(1), noGlass = await read(1, false), noCaustics = await read(1, true, false);
        await read(1); s.render();
        return { gi: compare(on, zero), glass: compare(on, noGlass), caustics: compare(on, noCaustics),
          preserved: saved.geometry === s.bs.glassMesh.geometry && saved.material === s.bs.glassMesh.material &&
            saved.glassEnv === s.bs.glass.envMap && saved.sceneEnv === s.scene.environment &&
            saved.emissive === s.bs.stage.materials.socle.emissiveNode && saved.cycEmissive === s.bs.stage.materials.cyclorama.emissiveNode };
      } finally { target.dispose(); }
    });
    assert.equal(measurements.preserved, true);
    for (const m of [measurements.gi, measurements.glass, measurements.caustics]) assert.equal(m.bad, 0);
    assert.ok(measurements.gi.delta > 0.000001, 'Les rebonds doivent contribuer à l’image.');
    assert.ok(measurements.glass.delta > 0.001, 'Le verre doit rester rendu.');
    assert.ok(measurements.caustics.delta > 0.000001, 'Les caustiques doivent rester rendues.');
    const idle = await page.evaluate(() => {
      const s = __studio, before = { ...s.lightmap.stats };
      for (let i = 0; i < 25; i++) s.render();
      return { before, after: { ...s.lightmap.stats } };
    });
    assert.deepEqual(idle.before, idle.after);
    // Même chemin automatique que les réglages de la page (signature → délai → nouveau bake).
    await page.evaluate(() => { __studio.bs.setLight({ azimuth: 25 }); __studio.render(); });
    await page.waitForTimeout(300);
    await page.evaluate(() => __studio.render());
    await page.waitForFunction(() => __studio.lightmap.stats.bakes === 2 && __studio.lightmap.ready, null, { timeout: 180000 });
    await page.evaluate(async () => { await __studio.lightmap.setQuality('balanced'); __studio.render(); });
    assert.equal(await page.evaluate(() => __studio.lightmap.error), '');
    if (decor !== 'studio') {
      await page.evaluate(async () => { await __studio.lightmap.setQuality('fine'); __studio.render(); });
      assert.equal(await page.evaluate(() => __studio.lightmap.ready && !__studio.lightmap.error), true);
      await page.screenshot({ path: `shots/studio-lightmap-${decor}-fine.png` });
    }
    const restored = await page.evaluate(async floor => {
      const s = __studio;
      await s.selectRenderer('temps-reel'); s.render();
      return { active: s.lightmap.active, maps: [s.bs.stage.materials.socle.lightMap, s.bs.stage.materials.cyclorama.lightMap],
        geometry: s.bs.stage.cyclorama.geometry === savedLightmapState.cycGeometry && s.bs.stage.socle.geometry === savedLightmapState.socleGeometry &&
          s.scene.getObjectByName(floor)?.geometry === savedLightmapState.floorGeometry };
    }, `sol-${decor}`);
    assert.equal(restored.active, false); assert.deepEqual(restored.maps, [null, null]); assert.equal(restored.geometry, true);
    // Annuler pendant l'attente GPU ne doit jamais réinstaller une lightmap.
    const cancelled = await page.evaluate(async () => {
      const s = __studio;
      const pending = s.lightmap.setActive(true);
      await s.lightmap.setActive(false); await pending;
      return { active: s.lightmap.active, busy: s.lightmap.busy, map: s.bs.stage.materials.socle.lightMap };
    });
    assert.deepEqual(cancelled, { active: false, busy: false, map: null });
    results[decor] = { initial, measurements, idle, restored, cancelled };
  }
  await page.goto(`${root}&renderer=lightmap&decor=chaux`);
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 180000 });
  results.directLink = await page.evaluate(() => ({ active: __studio.lightmap.active, ready: __studio.lightmap.ready, error: __studio.lightmap.error }));
  assert.deepEqual(results.directLink, { active: true, ready: true, error: '' });
  // Une sélection Mutracer dépassée ne doit pas démarrer après le retour au temps réel.
  await page.evaluate(async () => {
    const first = __studio.selectRenderer('mutracer');
    const second = __studio.selectRenderer('temps-reel');
    await Promise.all([first, second]);
  });
  assert.equal(await page.evaluate(() => __studio.pt.active || __studio.lightmap.active), false);
  assert.deepEqual(errors, []);
  console.log('PASS : Studio, chaux et satin rose, contribution GI, verre et caustiques conservés, mise à jour automatique, repos, qualité, retour exact et annulation.');
} finally {
  fs.writeFileSync('shots/studio-lightmap-results.json', JSON.stringify({ results, errors, warnings }, null, 2));
  await browser.close();
}
