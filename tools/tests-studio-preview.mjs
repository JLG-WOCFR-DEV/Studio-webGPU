import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';
const browser = await chromium.launch(launchOptions());
const result = {};
try {
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && !m.location().url.endsWith('/favicon.ico')) errors.push(m.text()); });
  await page.goto(`http://localhost:${process.env.PORT ?? 5173}/dist/studio-preview.html?nots&noloop&givre=0.4`);
  await page.waitForFunction(() => document.documentElement.dataset.reflections === 'advanced', null, { timeout: 180000 });
  const render = () => page.evaluate(async () => {
    await __studio.bs.image.prepare();
    for (let i = 0; i < 12; i++) { __studio.render(); await __studio.renderer.backend.device.queue.onSubmittedWorkDone(); }
  });
  await page.evaluate(() => {
    window.previewGPU = [];
    __studio.renderer.backend.device.addEventListener('uncapturederror', e => previewGPU.push(e.error.message));
  });
  result.queueOrdering = await page.evaluate(async () => {
    const device = __studio.renderer.backend.device, queue = device.queue;
    const original = { submit: queue.submit, writeBuffer: queue.writeBuffer };
    const input = device.createBuffer({ size: 4, usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    const outputs = [1, 2].map(() => device.createBuffer({ size: 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }));
    __studio.bs.image.reflections.render(() => {
      for (let i = 0; i < 2; i++) {
        queue.writeBuffer(input, 0, new Uint32Array([i + 1]));
        const encoder = device.createCommandEncoder(); encoder.copyBufferToBuffer(input, 0, outputs[i], 0, 4);
        queue.submit([encoder.finish()]);
      }
    });
    const values = [];
    for (const output of outputs) { await output.mapAsync(GPUMapMode.READ); values.push(new Uint32Array(output.getMappedRange())[0]); output.unmap(); output.destroy(); }
    input.destroy();
    return { values, restored: queue.submit === original.submit && queue.writeBuffer === original.writeBuffer };
  });
  assert.deepEqual(result.queueOrdering.values, [1, 2]); assert.equal(result.queueOrdering.restored, true);
  await page.getByRole('button', { name: 'Graphismes', exact: true }).click();
  const toggle = page.getByLabel('Réflexions d’écran', { exact: true });
  for (const value of [false, true]) {
    await toggle.setChecked(value); await render();
    assert.equal(await page.evaluate(() => __studio.bs.image.reflections.enabled.value), +value);
  }
  // Les réglages internes restent testables sans rajouter un menu au produit.
  for (const value of [false, true]) {
    await page.evaluate(value => {
      const r = __studio.bs.image.reflections;
      r.localEnabled.value = +value; r.denoiseEnabled.value = +value; r.probes.boxProjection = value; r.reset();
    }, value); await render();
  }
  result.presets = [];
  for (const name of ['Rapide', 'Cinéma', 'Élevé']) {
    await page.getByRole('radio', { name, exact: true }).click(); await render();
    const ssr = await page.evaluate(() => __studio.bs.image.currentFlags.ssr);
    assert.equal(await toggle.isChecked(), ssr);
    result.presets.push({ name, ssr });
  }
  result.reactivity = await page.evaluate(async () => {
    const s = __studio, r = s.bs.image.reflections, { DataUtils } = await import('three/webgpu');
    const target = r.geometry.renderTarget, index = target.textures.indexOf(r.geometry.getTexture('velocity'));
    const data = await s.renderer.readRenderTargetPixelsAsync(target, 0, 0, target.width, target.height, index);
    let marked = 0;
    for (let i = 3; i < data.length; i += 4) if (DataUtils.fromHalfFloat(data[i]) > 0.5) marked++;
    return { marked, hitMask: r.reflections.hitReactiveNode !== null, denoiserMask: r.denoiser.reactiveNode !== null };
  });
  assert.ok(result.reactivity.marked > 100);
  assert.equal(result.reactivity.hitMask, true); assert.equal(result.reactivity.denoiserMask, true);
  result.recapture = await page.evaluate(async () => {
    const s = __studio, b = s.bs, r = b.image.reflections;
    const initial = r.bakeCount;
    b.setDecorColor('#547382'); b.setAmbient(0.5); b.setLight({ azimuth: -45 });
    s.render(); await s.renderer.backend.device.queue.onSubmittedWorkDone();
    const changed = r.bakeCount;
    s.render(); await s.renderer.backend.device.queue.onSubmittedWorkDone();
    return { initial, changed, unchanged: r.bakeCount, rootVisible: b.root.visible };
  });
  assert.equal(result.recapture.changed, result.recapture.initial + 1);
  assert.equal(result.recapture.unchanged, result.recapture.changed); assert.equal(result.recapture.rootVisible, true);
  await page.setViewportSize({ width: 700, height: 500 }); await render();
  result.exr = await page.evaluate(async () => {
    const bytes = await __studio.captureEXR('piz');
    const { EXRLoader } = await import('three/addons/loaders/EXRLoader.js');
    const { FloatType } = await import('three/webgpu');
    const image = new EXRLoader().setDataType(FloatType).parse(bytes.buffer);
    let bad = 0, peak = 0;
    for (const value of image.data) { if (!Number.isFinite(value)) bad++; peak = Math.max(peak, value); }
    return { bytes: bytes.length, width: image.width, height: image.height, bad, peak };
  });
  assert.ok(result.exr.bytes > 1000); assert.equal(result.exr.bad, 0); assert.ok(result.exr.peak > 0);
  assert.equal(result.exr.width, 700); assert.equal(result.exr.height, 500);
  await page.locator('.engine-scroll').evaluate(el => { el.scrollTop = 0; });
  await page.screenshot({ path: 'shots/studio-preview-controls.png' });
  result.dispose = await page.evaluate(async () => {
    const s = __studio, r = s.bs.image.reflections;
    // ReflectionProbes libère la cible propriétaire, qui émet dispose (pas sa texture).
    let disposals = 0, sourceDisposals = 0;
    r.probes._renderTarget.addEventListener('dispose', () => disposals++);
    r.source.renderTarget.addEventListener('dispose', () => sourceDisposals++);
    s.bs.dispose(); await s.renderer.backend.device.queue.onSubmittedWorkDone();
    r.dispose(); // La passe partagée ne doit être libérée qu'une fois, même après un second dispose.
    return { disposals, sourceDisposals, sharedGuides: r.source === r.geometry, detached: r.probes.parent === null, textureReleased: r.probes.texture === null,
      extensionReleased: s.bs.image.reflections === null, errors: previewGPU };
  });
  assert.equal(result.dispose.disposals, 1); assert.equal(result.dispose.detached, true); assert.equal(result.dispose.extensionReleased, true);
  assert.equal(result.dispose.textureReleased, true);
  assert.equal(result.dispose.sharedGuides, true); assert.equal(result.dispose.sourceDisposals, 1);
  assert.deepEqual(result.dispose.errors, []); assert.deepEqual(errors, []);
  const limited = await browser.newPage();
  await limited.addInitScript(() => { navigator.gpu.requestAdapter = async () => ({ limits: { maxSampledTexturesPerShaderStage: 16 } }); });
  await limited.goto(`http://localhost:${process.env.PORT ?? 5173}/dist/studio-preview.html?givre=0.4`);
  await limited.waitForFunction(() => document.documentElement.dataset.error);
  result.limitedAdapter = await limited.locator('#status').innerText();
  assert.match(result.limitedAdapter, /24 textures/);
  assert.equal(await limited.getByRole('link', { name: 'Retour au Studio standard' }).getAttribute('href'), 'studio.html?givre=0.4');
  await limited.close(); await page.close();
  result.objects = [];
  for (const object of ['canette', 'biere-blonde', 'parfum-for-her-edp']) {
    const objectPage = await browser.newPage({ viewport: { width: 700, height: 500 } });
    objectPage.on('pageerror', e => errors.push(e.message));
    objectPage.on('console', m => { if (m.type() === 'error' && !m.location().url.endsWith('/favicon.ico')) errors.push(m.text()); });
    await objectPage.goto(`http://localhost:${process.env.PORT ?? 5173}/dist/studio-preview.html?nots&noloop&givre=0.4&objet=${object}`);
    await objectPage.waitForFunction(() => document.documentElement.dataset.reflections === 'advanced', null, { timeout: 180000 });
    const pixels = await objectPage.evaluate(async () => {
      const s = __studio, { DataUtils } = await import('three/webgpu');
      s.advance(2);
      for (let k = 0; k < 8; k++) { s.render(); await s.renderer.backend.device.queue.onSubmittedWorkDone(); }
      const rt = s.bs.image.scenePass.renderTarget;
      const data = await s.renderer.readRenderTargetPixelsAsync(rt, 0, 0, rt.width, rt.height);
      let bad = 0, peak = 0;
      for (let i = 0; i < data.length; i++) { const v = DataUtils.fromHalfFloat(data[i]); if (!Number.isFinite(v)) bad++; if (i % 4 < 3) peak = Math.max(peak, v); }
      return { bad, peak, cubeArray: s.bs.image.reflections.probes.texture.isCubeArrayTexture };
    });
    assert.equal(pixels.bad, 0); assert.ok(pixels.peak > 0.1); assert.equal(pixels.cubeArray, true);
    result.objects.push({ object, ...pixels }); await objectPage.close();
  }
  assert.deepEqual(errors, []);
  fs.writeFileSync('shots/studio-preview-results.json', JSON.stringify({ ...result, errors }, null, 2));
  console.log('PASS Studio expérimental : commandes, préréglages, recapture, resize, destruction, repli matériel.');
} finally { await browser.close(); }
