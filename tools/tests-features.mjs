import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';
const browser = await chromium.launch(launchOptions());
const results = {};
try {
  const page = await browser.newPage({ viewport: { width: 800, height: 500 }, acceptDownloads: true });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && !/404/.test(m.text())) errors.push(m.text()); });
  const studioFile = process.env.STUDIO_FILE ?? 'studio.html';
  results.page = studioFile;
  await page.goto(`http://localhost:${process.env.PORT ?? 5173}/dist/${studioFile}?noloop&nots`);
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 120000 });
  results.dirt = await page.evaluate(async () => {
    const s = __studio, r = s.renderer;
    const { RenderTarget, HalfFloatType, DataUtils, Scene, Color } = await import('three/webgpu');
    // Source immobile et sans bruit de réfraction/caustiques : la neutralité à zéro doit être exacte.
    const fixture = new Scene(); fixture.background = new Color(2, 0.5, 0.25);
    const image = new s.bs.image.constructor(r, fixture, s.camera);
    const target = new RenderTarget(160, 100, { type: HalfFloatType });
    image.setOutputTransform(false); image.bloomThreshold.value = 0;
    async function read(dirt, intensity) {
      image.configure({ ssr: false, traa: false, dof: false, bloom: true, lensDirt: dirt });
      image.lensDirtIntensity.value = intensity; await image.prepare();
      r.setRenderTarget(target);
      try {
        for (let i = 0; i < 5; i++) { image.render(); await r.backend.device.queue.onSubmittedWorkDone(); }
        const data = await r.readRenderTargetPixelsAsync(target, 0, 0, 160, 100);
        return Array.from(data, DataUtils.fromHalfFloat);
      } finally { r.setRenderTarget(null); }
    }
    try {
      const clean = await read(false, 0), zero = await read(true, 0), dirty = await read(true, 8);
      let neutral = 0, gain = 0, alpha = 0, finite = true;
      for (let i = 0; i < clean.length; i++) {
        finite &&= Number.isFinite(clean[i]) && Number.isFinite(zero[i]) && Number.isFinite(dirty[i]);
        neutral = Math.max(neutral, Math.abs(clean[i] - zero[i]));
        if (i % 4 === 3) alpha = Math.max(alpha, Math.abs(clean[i] - dirty[i]));
        else gain += dirty[i] - clean[i];
      }
      return { neutral, gain, alpha, finite };
    } finally {
      target.dispose(); image.dispose();
    }
  });
  console.log('dirt', results.dirt);
  assert.ok(results.dirt.finite); assert.equal(results.dirt.neutral, 0); assert.equal(results.dirt.alpha, 0);
  assert.ok(results.dirt.gain > 1, JSON.stringify(results.dirt));
  results.exr = await page.evaluate(async () => {
    const s = __studio, image = s.bs.image;
    const { EXRLoader } = await import('three/addons/loaders/EXRLoader.js');
    const { FloatType, DataUtils } = await import('three/webgpu');
    image.configure({ ssr: false, traa: false, bloom: false, dof: false }); await image.prepare();
    for (let i = 0; i < 4; i++) s.render();
    const before = JSON.stringify(image.currentFlags), values = [];
    for (const compression of ['piz', 'rle']) {
      const bytes = await s.captureEXR(compression);
      const exr = new EXRLoader().setDataType(FloatType).parse(bytes.buffer);
      const target = image.scenePass.renderTarget;
      const source = await s.renderer.readRenderTargetPixelsAsync(target, 0, 0, target.width, target.height, 0);
      let error = 0, peak = 0, bad = 0;
      for (let i = 0; i < source.length; i++) {
        const pixel = DataUtils.fromHalfFloat(source[i]);
        error = Math.max(error, Math.abs(pixel - exr.data[i]));
        if (!Number.isFinite(exr.data[i])) bad++;
        if (i % 4 < 3) peak = Math.max(peak, exr.data[i]);
      }
      values.push({ compression, size: bytes.length, width: exr.width, height: exr.height,
        targetWidth: target.width, targetHeight: target.height, error, peak, bad });
    }
    return { values, unchanged: before === JSON.stringify(image.currentFlags) };
  });
  console.log('exr', results.exr);
  assert.equal(results.exr.unchanged, true);
  for (const r of results.exr.values) {
    assert.equal(r.width, r.targetWidth); assert.equal(r.height, r.targetHeight);
    assert.equal(r.error, 0, `Aller-retour ${r.compression}`); assert.equal(r.bad, 0); assert.ok(r.peak > 1);
  }
  results.motion = await page.evaluate(async () => {
    const { motionBlur } = await import('three/addons/tsl/display/MotionBlur.js');
    const { DataTexture, DataUtils, HalfFloatType, RGBAFormat, RenderTarget, RenderPipeline } = await import('three/webgpu');
    const { texture, vec2, int } = await import('three/tsl');
    const r = __studio.renderer;
    const pixels = new Uint16Array(Array.from({ length: 16 }, (_, i) => DataUtils.toHalfFloat([2, 0.5, 0.25, 1][i % 4])));
    const tex = new DataTexture(pixels, 2, 2, RGBAFormat, HalfFloatType); tex.needsUpdate = true;
    const target = new RenderTarget(2, 2, { type: HalfFloatType }); const out = [];
    try {
      for (const count of [1, 16]) for (const speed of [0, 0.4]) {
        const p = new RenderPipeline(r, motionBlur(texture(tex), vec2(speed), int(count)));
        p.outputColorTransform = false; r.setRenderTarget(target);
        try {
          p.render(); await r.backend.device.queue.onSubmittedWorkDone();
          const data = await r.readRenderTargetPixelsAsync(target, 0, 0, 2, 2);
          out.push({ count, speed, rgba: Array.from(data.slice(0, 4), DataUtils.fromHalfFloat) });
        } finally { r.setRenderTarget(null); p.dispose(); }
      }
    } finally { tex.dispose(); target.dispose(); }
    return out;
  });
  for (const r of results.motion) assert.deepEqual(r.rgba, [2, 0.5, 0.25, 1], JSON.stringify(r));
  results.traa = await page.evaluate(async () => {
    const s = __studio, image = s.bs.image, r = s.renderer;
    image.configure({ ssr: false, bloom: false, dof: false, traa: true }); await image.prepare();
    for (let i = 0; i < 4; i++) { s.render(); await r.backend.device.queue.onSubmittedWorkDone(); }
    const temporal = image.traaNode, original = r.copyTextureToTexture, copies = [];
    const ids = [temporal._historyRenderTarget.texture.id, temporal._resolveRenderTarget.texture.id];
    r.copyTextureToTexture = function (source, dest, ...args) {
      if (ids.includes(dest.id)) copies.push(dest.id);
      return original.call(this, source, dest, ...args);
    };
    const swaps = [];
    try { for (let i = 0; i < 4; i++) { s.render(); swaps.push(temporal._historyRenderTarget.texture.id); await r.backend.device.queue.onSubmittedWorkDone(); } }
    finally { r.copyTextureToTexture = original; }
    return { copies, swaps, ids };
  });
  assert.deepEqual(results.traa.copies, []); assert.equal(new Set(results.traa.swaps).size, 2);
  await page.locator('#engine-btn').click();
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Exporter la scène (EXR)', exact: true }).click();
  const download = await downloading;
  assert.equal(download.suggestedFilename(), 'studio-lineaire-piz.exr');
  await download.saveAs('shots/studio-lineaire-piz.exr');
  // Export immédiat après reconstruction et refus d'un deuxième export concurrent.
  results.exportRace = await page.evaluate(async () => {
    const s = __studio;
    s.bs.image.configure({ ssr: true, traa: true, bloom: true, dof: true });
    const capture = s.captureEXR('rle');
    let rejected = false;
    try { await s.captureEXR('piz'); } catch { rejected = true; }
    const bytes = await capture;
    const { EXRLoader } = await import('three/addons/loaders/EXRLoader.js');
    const { FloatType } = await import('three/webgpu');
    const data = new EXRLoader().setDataType(FloatType).parse(bytes.buffer).data;
    let peak = 0;
    for (let i = 0; i < data.length; i++) if (i % 4 < 3) peak = Math.max(peak, data[i]);
    return { rejected, peak };
  });
  assert.ok(results.exportRace.rejected); assert.ok(results.exportRace.peak > 1);
  assert.equal(await page.getByRole('radio', { name: 'Reflets avancés', exact: true }).count(), 1);
  assert.deepEqual(await page.locator('nav[aria-label="Pages"] a').allTextContents(), ['Lab', 'Studio']);
  await page.screenshot({ path: 'shots/features-r187-r188.png' });
  results.errors = errors;
  fs.writeFileSync('shots/features-results.json', JSON.stringify(results, null, 2));
  assert.deepEqual(errors, []);
  console.log('PASS : poussières, EXR PIZ/RLE sans perte HDR, motion blur 1/16, TRAA sans copie couleur, téléchargement EXR.');
} finally { await browser.close(); }
