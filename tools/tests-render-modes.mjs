import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';
const browser = await chromium.launch(launchOptions());
const result = { errors: [], surfaces: {} };
const base = `http://localhost:${process.env.PORT ?? 5193}/dist/`;
try {
  for (const surface of ['studio', 'lab']) {
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
    page.on('pageerror', e => { result.errors.push(e.message); console.error(e.message); });
    page.on('console', m => { if (m.type() === 'error' && !m.location().url.endsWith('/favicon.ico')) { result.errors.push(m.text()); console.error(m.text().slice(0,500)); } });
    const ready = async () => {
      await page.waitForFunction(() => document.documentElement.dataset.ready || document.documentElement.dataset.error, null, { timeout: 180000 });
      assert.equal(await page.evaluate(() => document.documentElement.dataset.error), undefined);
    };
    // STUDIO_PAGE=./ teste l'accueil du site hébergé, dont l'URL finit par une barre oblique.
    const entry = surface === 'studio' ? (process.env.STUDIO_PAGE ?? 'studio.html') : 'local.html';
    await page.goto(`${base}${entry}?noloop&nots&givre=0.4&aa=off&gi=off`);
    await ready();
    assert.deepEqual(await page.locator('nav[aria-label="Pages"] a').allTextContents(), ['Lab', 'Studio']);
    assert.equal(await page.getByText('Expérimental', { exact: true }).count(), 0);
    if (surface === 'studio') await page.getByRole('button', { name: 'Graphismes', exact: true }).click();
    const before = await page.evaluate(surface => {
      const s = surface === 'studio' ? __studio : __lab;
      if (surface === 'lab') { s.setScene('bouteille'); s.setMode('custom'); s.setImage({ on: true, ssr: true }); }
      s.camera.position.set(1.7, 0.9, 2.5);
      return { position: s.camera.position.toArray(), frost: surface === 'studio' ? s.state().frost : s.state.P.roughness };
    }, surface);
    await page.getByRole('radio', { name: 'Reflets avancés', exact: true }).click();
    await page.waitForURL(`**/${surface}-advanced.html?*`); await ready();
    await page.waitForFunction(() => document.documentElement.dataset.reflections === 'advanced');
    const advanced = await page.evaluate(async surface => {
      const s = surface === 'studio' ? __studio : __lab, image = surface === 'studio' ? s.bs.image : s.image;
      const errors = []; s.renderer.backend.device.addEventListener('uncapturederror', e => errors.push(e.error.message));
      for (let i = 0; i < 8; i++) { surface === 'studio' ? s.render() : s.renderOnce(); await s.renderer.backend.device.queue.onSubmittedWorkDone(); }
      const { DataUtils } = await import('three/webgpu'), rt = image.scenePass.renderTarget;
      const data = await s.renderer.readRenderTargetPixelsAsync(rt, 0, 0, rt.width, rt.height);
      let bad = 0, peak = 0;
      for (let i = 0; i < data.length; i++) { const n = DataUtils.fromHalfFloat(data[i]); if (!Number.isFinite(n)) bad++; if (i % 4 < 3) peak = Math.max(peak, n); }
      return { position: s.camera.position.toArray(), extension: !!image.reflections, errors, bad, peak, imageOn: surface === 'lab' ? s.state.image.on : true };
    }, surface);
    assert.ok(advanced.position.every((v,i) => Math.abs(v - before.position[i]) < 1e-12)); assert.equal(advanced.extension, true);
    assert.equal(advanced.bad, 0); assert.ok(advanced.peak > 0); assert.deepEqual(advanced.errors, []); assert.equal(advanced.imageOn,true);
    if (surface === 'studio') await page.getByRole('button', { name: 'Graphismes', exact: true }).click();
    assert.equal(await page.getByRole('radio', { name: 'Reflets avancés', exact: true }).getAttribute('aria-checked'), 'true');
    await page.screenshot({ path: `shots/render-mode-${surface}.png` });
    await page.getByRole('radio', { name: 'Temps réel', exact: true }).click();
    await page.waitForURL(`**/${surface === 'studio' ? 'studio' : 'local'}.html?*`); await ready();
    const after = await page.evaluate(surface => {
      const s = surface === 'studio' ? __studio : __lab;
      return { position: s.camera.position.toArray(), extension: !!(surface === 'studio' ? s.bs.image : s.image).reflections };
    }, surface);
    assert.ok(after.position.every((v,i) => Math.abs(v - before.position[i]) < 1e-12)); assert.equal(after.extension, false);
    result.surfaces[surface] = { before, advanced, after }; console.log(surface, 'PASS');
    await page.close();
  }
  assert.deepEqual(result.errors, []);
  fs.writeFileSync('shots/render-modes-results.json', JSON.stringify(result,null,2));
} finally { await browser.close(); }
