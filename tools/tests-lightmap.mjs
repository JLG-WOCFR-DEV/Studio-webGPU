import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';

const browser = await chromium.launch(launchOptions());
const errors = [], warnings = [], report = {};
const base = `http://localhost:${process.env.PORT ?? 5173}/dist/`;
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => {
    // Le Studio historique n'a pas de favicon ; ce 404 ne concerne aucun asset de rendu.
    if (m.type() === 'error' && !m.location().url?.endsWith('/favicon.ico')) errors.push(`${m.text()} [${m.location().url ?? ''}]`);
    if (m.type() === 'warning') warnings.push(m.text());
  });
  page.on('response', r => { if (r.status() >= 400) errors.push(`${r.status()} ${r.url()}`); });
  await page.goto(`${base}lightmap.html?quality=quick&noloop`);
  await page.waitForFunction(() => document.documentElement.dataset.ready || document.documentElement.dataset.error, null, { timeout: 180000 });
  assert.equal(await page.evaluate(() => document.documentElement.dataset.error), undefined);
  report.initial = await page.evaluate(() => ({ ...__lightmap.baker.stats, backend: __lightmap.renderer.backend.isWebGPUBackend,
    meshes: __lightmap.baker.meshes.length, uv: __lightmap.baker.meshes.every(m => m.geometry.hasAttribute('uv1')) }));
  assert.equal(report.initial.backend, true); assert.equal(report.initial.uv, true);
  await page.screenshot({ path: 'shots/lightmap-baked.png' });
  report.comparison = await page.evaluate(async () => {
    const p = __lightmap;
    const { RenderTarget, HalfFloatType, DataUtils } = await import('three/webgpu');
    const target = new RenderTarget(320, 240, { type: HalfFloatType });
    async function read(enabled) {
      p.setMode(enabled); p.renderer.setRenderTarget(target); p.renderer.render(p.scene, p.camera); p.renderer.setRenderTarget(null);
      return Array.from(await p.renderer.readRenderTargetPixelsAsync(target, 0, 0, 320, 240), DataUtils.fromHalfFloat);
    }
    const direct = await read(false), indirect = await read(true);
    let delta = 0, bad = 0, changed = 0;
    for (let i = 0; i < direct.length; i++) if (i % 4 < 3) {
      if (!Number.isFinite(direct[i]) || !Number.isFinite(indirect[i])) bad++;
      delta += Math.abs(indirect[i] - direct[i]); if (Math.abs(indirect[i] - direct[i]) > 0.01) changed++;
    }
    target.dispose(); p.render();
    return { meanDelta: delta / (320 * 240 * 3), changed, bad };
  });
  assert.equal(report.comparison.bad, 0); assert.ok(report.comparison.meanDelta > 0.001); assert.ok(report.comparison.changed > 100);
  await page.getByRole('button', { name: 'Direct seul', exact: true }).click();
  assert.equal(await page.evaluate(() => __lightmap.baker.enabled), false);
  await page.screenshot({ path: 'shots/lightmap-direct.png' });
  await page.getByRole('button', { name: 'Direct + rebonds', exact: true }).click();
  report.idle = await page.evaluate(async () => {
    const p = __lightmap, before = { ...p.baker.stats };
    for (let i = 0; i < 20; i++) p.render();
    await p.renderer.backend.device.queue.onSubmittedWorkDone();
    return { before, after: { ...p.baker.stats } };
  });
  assert.deepEqual(report.idle.after, report.idle.before);
  // Vraie action utilisateur : changer la cloison déclenche un bake ; pas de changement de caméra.
  await page.locator('#wall').fill('1.2');
  await page.waitForFunction(() => __lightmap.baker.stats.bakes === 2 && !__lightmap.baker.busy, null, { timeout: 120000 });
  assert.equal(await page.evaluate(() => __lightmap.wall.position.x), 1.2);
  report.wall = await page.evaluate(() => ({ ...__lightmap.baker.stats }));
  await page.screenshot({ path: 'shots/lightmap-moved.png' });
  report.light = await page.evaluate(() => __lightmap.change({ lightAngle: 55 }));
  report.balanced = await page.evaluate(() => __lightmap.change({ quality: 'balanced' }));
  assert.equal(report.balanced.resolution, 512); assert.equal(report.balanced.samples, 24);
  report.fine = await page.evaluate(() => __lightmap.change({ quality: 'fine' }));
  assert.equal(report.fine.resolution, 1024); assert.equal(report.fine.samples, 48);
  await page.getByLabel('Afficher l’atlas de lumière').check();
  await page.screenshot({ path: 'shots/lightmap-atlas.png' });
  await page.getByLabel('Afficher l’atlas de lumière').uncheck();
  // Un bake avec une source éteinte doit supprimer les rebonds précédents.
  report.dark = await page.evaluate(async () => {
    const p = __lightmap;
    await p.change({ intensity: 0, quality: 'quick' });
    const { RenderTarget, HalfFloatType, MeshBasicNodeMaterial, QuadMesh, DataUtils } = await import('three/webgpu');
    const rt = new RenderTarget(256, 256, { type: HalfFloatType });
    const { texture, uv } = await import('three/tsl');
    const mat = new MeshBasicNodeMaterial({ toneMapped: false });
    mat.colorNode = texture(p.baker.mapper.texture, uv());
    const quad = new QuadMesh(mat); p.renderer.setRenderTarget(rt); quad.render(p.renderer); p.renderer.setRenderTarget(null);
    const pixels = await p.renderer.readRenderTargetPixelsAsync(rt, 0, 0, 256, 256);
    let peak = 0; for (let i = 0; i < pixels.length; i++) if (i % 4 < 3) peak = Math.max(peak, Math.abs(DataUtils.fromHalfFloat(pixels[i])));
    mat.dispose(); rt.dispose(); return { peak };
  });
  assert.ok(report.dark.peak < 0.001, 'Le bake ne doit pas conserver de lumière fantôme.');
  await page.evaluate(() => __lightmap.change({ intensity: 3.5, wallX: 0, lightAngle: -35, quality: 'balanced' }));
  await page.screenshot({ path: 'shots/lightmap-final.png' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => __lightmap.render());
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.screenshot({ path: 'shots/lightmap-mobile-layout.png', fullPage: true });
  report.gpuErrors = await page.evaluate(() => __lightmap.gpuErrors);
  report.disposal = await page.evaluate(() => {
    const p = __lightmap; p.dispose();
    return { disposed: p.baker.disposed, restored: p.baker.originals.every(o => o.mesh.geometry === o.geometry && o.mesh.material.lightMap === o.lightMap) };
  });
  assert.equal(report.disposal.disposed, true); assert.equal(report.disposal.restored, true);
  const unsupported = await browser.newPage();
  await unsupported.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true }));
  await unsupported.goto(`${base}lightmap.html`);
  await unsupported.waitForFunction(() => document.documentElement.dataset.error);
  report.unsupported = await unsupported.locator('#status').innerText();
  assert.match(report.unsupported, /WebGPU/);
  assert.equal(await unsupported.getByRole('link', { name: 'Retour au Studio' }).getAttribute('href'), 'studio.html');
  await unsupported.close();
  // Vérifier l'accès réel et conserver le Studio dans son onglet.
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto(`${base}studio.html?nots&noloop`);
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 180000 });
  await page.getByRole('button', { name: 'Graphismes', exact: true }).click();
  const opened = page.context().waitForEvent('page');
  await page.getByRole('button', { name: 'Ouvrir le banc Lightmap', exact: true }).click();
  const lightmapPage = await opened;
  await lightmapPage.waitForFunction(() => document.documentElement.dataset.ready || document.documentElement.dataset.error, null, { timeout: 180000 });
  assert.equal(await lightmapPage.evaluate(() => document.documentElement.dataset.error), undefined);
  assert.match(lightmapPage.url(), /lightmap\.html$/);
  assert.match(page.url(), /studio\.html/);
  report.studioEntry = true;
  await lightmapPage.close();
  assert.deepEqual(report.gpuErrors, []); assert.deepEqual(errors, []);
  console.log('PASS : bake GPU, apport lumineux, déplacement, lumière, qualité, atlas, repos sans GI, extinction, mobile, dispose et absence de WebGPU.');
} finally {
  fs.writeFileSync('shots/lightmap-results.json', JSON.stringify({ report, errors, warnings }, null, 2));
  await browser.close();
}
