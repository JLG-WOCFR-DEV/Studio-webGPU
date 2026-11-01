// Vérification de migration : importmaps, canevas WebGPU natif et jitter réel du verre.
// Lancer avec tools/run-tests.mjs ; pas de faux contexte de canevas du harnais historique.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';

const expected = JSON.parse(fs.readFileSync('package.json', 'utf8')).dependencies.three;
for (const name of ['artifact', 'studio-artifact', 'type-artifact', 'bench-artifact']) {
  const html = fs.readFileSync(`dist/${name}.html`, 'utf8');
  const map = JSON.parse(/<script type="importmap">(.*?)<\/script>/s.exec(html)[1]);
  for (const [key, value] of Object.entries(map.imports)) {
    if (key === 'three' || key.startsWith('three/')) {
      assert.ok(value.startsWith(`https://cdn.jsdelivr.net/npm/three@${expected}/`), `${name}: ${key}`);
    }
  }
}

const browser = await chromium.launch(launchOptions());
const results = [];
try {
  for (const [file, query] of [
    ['local.html', '?nots&noloop&gi=low&aa=off'],
    ['studio.html', '?nots&noloop'],
    ['type.html', '?nots&noloop&nofont&seq=0&t=3'],
  ]) {
    const page = await browser.newPage({ viewport: { width: 800, height: 500 } });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error' && !/404/.test(m.text())) errors.push(m.text()); });
    await page.goto(`http://localhost:${process.env.PORT ?? 5173}/dist/${file}${query}`);
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 180000 });
    const revision = await page.evaluate(async () => (await import('three/webgpu')).REVISION);
    assert.equal(revision, '187');
    const webgpu = await page.evaluate(() => (window.__studio ?? window.__lab ?? window.__type).renderer.backend.isWebGPUBackend);
    assert.equal(webgpu, true, `${file}: backend WebGPU matériel demandé`);
    if (file === 'local.html') {
      await page.evaluate(async () => {
        for (let i = 0; i < 6; i++) {
          window.__lab.renderOnce();
          await window.__lab.renderer.backend.device.queue.onSubmittedWorkDone();
        }
      });
    }
    if (file === 'type.html') {
      await page.evaluate(async () => {
        for (let i = 0; i < 6; i++) {
          window.__type.render();
          await window.__type.renderer.backend.device.queue.onSubmittedWorkDone();
        }
      });
    }
    let jitter;
    if (file === 'studio.html') {
      const iridescence = await page.evaluate(() => {
        const Glass = window.__studio.bs.glass.constructor;
        const front = new Glass({ physical: { iridescenceThicknessMinimum: 125, iridescenceThicknessMaximum: 350 } });
        const back = new Glass();
        try {
          front.copySurfaceTo(back);
          return [back.iridescenceThicknessMinimum, back.iridescenceThicknessMaximum];
        } finally { front.dispose(); back.dispose(); }
      });
      assert.deepEqual(iridescence, [125, 350], 'Même épaisseur optique sur les deux faces du verre');
      jitter = await page.evaluate(async () => {
        const S = window.__studio, image = S.bs.image, renderer = S.renderer;
        const original = renderer.render, frames = [];
        let presenting = false;
        renderer.render = function (scene, camera) {
          if (presenting && scene === S.scene && camera === S.camera && this.getRenderTarget() === image.scenePass.renderTarget) {
            const view = camera.view;
            frames.push({ enabled: !!view?.enabled, callbacks: image.pipeline._contextData.onBeforePipelineCallbacks.length,
              expected: view?.enabled ? [-view.offsetX / view.fullWidth, -view.offsetY / view.fullHeight] : [0, 0],
              actual: S.bs.glass.glass.jitterUV.value.toArray() });
          }
          return original.call(this, scene, camera);
        };
        try {
          for (const transform of [true, false, true]) {
            image.setOutputTransform(transform);
            await image.prepare();
            for (let i = 0; i < 3; i++) {
              presenting = true; S.render(); presenting = false;
              await renderer.backend.device.queue.onSubmittedWorkDone();
            }
          }
        } finally { renderer.render = original; }
        return frames;
      });
      fs.writeFileSync('shots/r187-jitter.json', JSON.stringify(jitter, null, 2));
      assert.ok(jitter.length >= 9, 'La passe principale a été observée');
      assert.ok(jitter.some(f => f.enabled), 'TRAA applique réellement le décalage');
      for (const f of jitter) for (let i = 0; i < 2; i++) assert.ok(Math.abs(f.actual[i] - f.expected[i]) < 1e-7, JSON.stringify(f));
    }
    await page.screenshot({ path: `shots/r187-${file.replace('.html', '')}.png` });
    let pathTracer;
    if (file === 'studio.html') {
      await page.evaluate(async () => {
        const pt = window.__studio.pt;
        pt.denoise = false; pt.maxSamples = 2; pt.resolution = 0.5;
        await pt.setActive(true);
      });
      try {
        await page.waitForFunction(() => window.__studio.pt.samples >= 2 || window.__studio.pt.error, null, { timeout: 180000 });
        pathTracer = await page.evaluate(() => ({ samples: window.__studio.pt.samples, error: window.__studio.pt.error }));
        assert.equal(pathTracer.error, null);
        assert.ok(pathTracer.samples >= 2);
        await page.screenshot({ path: 'shots/r187-mutracer.png' });
      } finally {
        await page.evaluate(() => window.__studio.pt.setActive(false));
      }
      assert.equal(await page.locator('.pt-canvas').count(), 0);
    }
    assert.deepEqual(errors, [], `${file}: erreurs navigateur`);
    results.push({ file, revision, errors, ...(jitter ? { jitter } : {}), ...(pathTracer ? { pathTracer } : {}) });
    await page.close();
  }
} finally { await browser.close(); }
fs.writeFileSync('shots/r187-smoke.json', JSON.stringify(results, null, 2));
console.log(`PASS : importmaps CDN et ${results.length} pages sur canevas WebGPU natif ; jitter réel cohérent.`);
