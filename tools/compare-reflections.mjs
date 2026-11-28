import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';

const browser = await chromium.launch(launchOptions());
const results = {};
try {
  for (const [mode, file] of [['stable', 'studio.html'], ['experimental', 'studio-preview.html']]) {
    const page = await browser.newPage({ viewport: { width: 900, height: 600 }, deviceScaleFactor: 1 });
    const errors = [];
    page.on('pageerror', error => { errors.push(error.message); console.error(error.message); });
    page.on('console', message => { if (message.type() === 'error' && !message.location().url.endsWith('/favicon.ico')) {
      errors.push(message.text()); console.error(message.location().url, message.text().slice(0, 500));
    } });
    page.on('response', response => { if (response.status() >= 400 && !response.url().endsWith('/favicon.ico')) console.error(response.status(), response.url()); });
    await page.goto(`http://localhost:${process.env.PORT ?? 5173}/dist/${file}?nots&noloop&givre=0.4`);
    await page.waitForFunction(() => document.documentElement.dataset.error ||
      (document.documentElement.dataset.ready && (!location.pathname.includes('studio-preview') || document.documentElement.dataset.reflections)),
      null, { timeout: 180000 });
    assert.equal(await page.evaluate(() => document.documentElement.dataset.error), undefined);
    const setup = await page.evaluate(async () => {
      const s = __studio, b = s.bs;
      window.comparisonGPU = [];
      s.renderer.backend.device.addEventListener('uncapturederror', e => comparisonGPU.push(e.error.message));
      s.controls.enableDamping = false;
      s.camera.position.set(0.9, 0.6, 1.4); s.controls.target.set(0, 0.48, 0); s.controls.update();
      b.image.configure({ ssr: true, traa: true, coatSSR: true, dof: false, bloom: false });
      await b.image.prepare();
      b.setFrost(0.4); b.setFog(0.2); b.setShow(true, true); b.wet.clear();
      for (let i = 0; i < 1200; i++) b.simulate(1 / 60, s.camera, s.renderer.domElement.height);
      return { frost: b.wet.params.frost, drops: b.wet.drops.length, drips: b.wet.drips,
        camera: s.camera.position.toArray(), target: s.controls.target.toArray(), fov: s.camera.fov,
        width: s.renderer.domElement.width, height: s.renderer.domElement.height,
        experimental: !!b.image.reflections };
    });
    assert.equal(setup.experimental, mode === 'experimental'); assert.ok(setup.drops > 0);
    await page.addStyleTag({ content: 'body * { visibility:hidden !important } #canvas-host, #canvas-host canvas { visibility:visible !important }' });
    const captures = {};
    for (const [name, fog, drops, floor] of [['wet', true, true, false], ['no-drops', true, false, false],
      ['dry', false, false, false], ['floor', true, true, true], ['metal', true, true, true]]) {
      captures[name] = await page.evaluate(async ({ fog, drops, floor }) => {
        const s = __studio, b = s.bs, { DataUtils } = await import('three/webgpu');
        b.setShow(fog, drops); b.image.reflections?.reset();
        if (floor) {
          s.camera.position.set(0.62, 0.2, 0.62); s.controls.target.set(0, 0.12, 0); s.controls.update();
          b.stage.puddle.setVolume(6);
        }
        for (let k = 0; k < 24; k++) { s.render(); await s.renderer.backend.device.queue.onSubmittedWorkDone(); }
        const rt = b.image.scenePass.renderTarget;
        return Array.from(await s.renderer.readRenderTargetPixelsAsync(rt, 0, 0, rt.width, rt.height), DataUtils.fromHalfFloat);
      }, { fog, drops, floor });
      if (name === 'metal') {
        captures[name] = await page.evaluate(async () => {
          const s = __studio, b = s.bs, { DataUtils } = await import('three/webgpu');
          b.setPlate({ color: 0xb8b8bc, roughness: 0.32, metalness: 1, clearcoat: 0.02, clearcoatRoughness: 0.3, repeat: 1, envColor: 0x3c3c40, maps: null });
          b.stage.puddle.setVolume(0);
          s.camera.position.set(1.3, 0.75, 2); s.controls.target.set(0, 0.45, 0); s.controls.update();
          for (let k = 0; k < 24; k++) { s.render(); await s.renderer.backend.device.queue.onSubmittedWorkDone(); }
          const rt = b.image.scenePass.renderTarget;
          return Array.from(await s.renderer.readRenderTargetPixelsAsync(rt, 0, 0, rt.width, rt.height), DataUtils.fromHalfFloat);
        });
      }
      await page.locator('canvas').first().screenshot({ path: `shots/reflections-${mode}-${name}.png` });
    }
    const delta = (a, b) => a.reduce((sum, v, i) => sum + (i % 4 < 3 ? Math.abs(v - b[i]) : 0), 0) / (a.length * 0.75);
    const measures = { dropsDelta: delta(captures.wet, captures['no-drops']), frostDelta: delta(captures['no-drops'], captures.dry),
      finite: Object.values(captures).every(data => data.every(Number.isFinite)) };
    assert.ok(measures.dropsDelta > 0.0001); assert.ok(measures.frostDelta > 0.001); assert.equal(measures.finite, true);
    const gpuErrors = await page.evaluate(() => comparisonGPU);
    results[mode] = { setup, measures, errors, gpuErrors };
    fs.writeFileSync('shots/reflections-comparison.json', JSON.stringify(results, null, 2));
    assert.deepEqual(errors, []); assert.deepEqual(gpuErrors, []);
    await page.close();
    console.log('PASS comparaison', mode, JSON.stringify(results[mode]));
  }
  const { experimental: _, ...stable } = results.stable.setup;
  const { experimental: __, ...experimental } = results.experimental.setup;
  assert.deepEqual(experimental, stable, 'Caméra, simulation et résolution identiques');
} finally { await browser.close(); }
