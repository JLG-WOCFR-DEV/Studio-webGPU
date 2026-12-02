import './tests-fluid-dynamics.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { launchOptions, FXC_FALLBACK } from './harness.mjs';
await build({ entryPoints: ['src/glass/liquidSurface.ts'], outfile: 'shots/fluid-v2/surface.mjs', bundle: true, format: 'esm', platform: 'browser', external: ['three/*'] });
const browser = await chromium.launch(launchOptions()), result = {}, errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && !/404/.test(m.text())) errors.push(m.text()); });
  await page.goto(`http://localhost:${process.env.PORT ?? 5173}/dist/studio.html?noloop&nots${FXC_FALLBACK ? '&nossr' : ''}`);
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 120000 });
  await page.evaluate(() => __studio.setHandling(true));
  result.cadences = await page.evaluate(async () => {
    const { Quaternion, Vector3 } = await import('three/webgpu');
    const m = __studio.manipulation, out = {};
    for (const fps of [15, 30, 60, 144]) {
      m.reset();
      // Same stationary input targets, with the controller's real frame accumulator and rigid pose.
      m.target.set(0.2, 0.45, -0.1);
      m.targetRotation.copy(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 1.9));
      for (let i = 0; i < fps; i++) m.update(1 / fps);
      m.toggleOpen();
      for (let i = 0; i < fps; i++) m.update(1 / fps);
      out[fps] = m.state;
    }
    return out;
  });
  for (const state of Object.values(result.cadences)) assert.deepEqual(state, result.cadences[60]);
  // Capture in mid-pour while it is still a connected jet, then let every parcel reach the floor.
  await page.evaluate(async () => {
    const { Quaternion, Vector3 } = await import('three/webgpu');
    const s = __studio, m = s.manipulation; m.reset();
    m.target.set(0.2, 0.4, 0); m.targetRotation.copy(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), -1.85));
    for (let i = 0; i < 85; i++) m.update(1 / 120);
    m.toggleOpen(); for (let i = 0; i < 35; i++) m.update(1 / 120);
    s.advance(1 / 120, 1 / 120); await s.renderer.backend.device.queue.onSubmittedWorkDone();
  });
  await page.screenshot({ path: 'shots/fluid-v2/pour.png' });
  result.pouring = await page.evaluate(() => __studio.manipulation.state);
  assert.ok(result.pouring.flow > 0 && result.pouring.ledger.airborne > 0);
  // Probe the actual TSL function on GPU against the physics at samples across the moving surface.
  result.surface = await page.evaluate(async () => {
    const { MeshBasicNodeMaterial, QuadMesh, RenderTarget, HalfFloatType, DataUtils, Quaternion, Vector3 } = await import('three/webgpu');
    const { uv, vec3, vec4 } = await import('three/tsl');
    const { liquidCoordinate } = await import('/shots/fluid-v2/surface.mjs');
    const s = __studio, f = s.manipulation.fluid, md = s.bs.glass.glass.medium;
    s.manipulation.reset();
    s.manipulation.target.set(0.3, 0.4, 0);
    s.manipulation.targetRotation.copy(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), -1.85));
    for (let i = 0; i < 12; i++) s.manipulation.update(1 / 120);
    // At an exact physics tick the display interpolator draws the previous tick.
    // Save that independent CPU reference before advancing the display by one step.
    const expected = Array.from({ length: 64 }, (_, i) => {
      const point = f.origin.clone();
      point.x += ((i + 0.5) / 64 - 0.5) * f.shape.radius * 2;
      return f.surfaceCoordinate(point);
    });
    s.manipulation.update(1 / 120);
    const mat = new MeshBasicNodeMaterial(); mat.toneMapped = false;
    const p = vec3(uv().x.sub(0.5).mul(f.shape.radius * 2).add(f.origin.x), f.origin.y, f.origin.z);
    mat.fragmentNode = vec4(vec3(liquidCoordinate(md, p)), 1);
    const quad = new QuadMesh(mat), target = new RenderTarget(64, 1, { type: HalfFloatType });
    const before = s.renderer.getRenderTarget();
    let maxError = 0;
    try {
      s.renderer.setRenderTarget(target); quad.render(s.renderer);
      const pixels = await s.renderer.readRenderTargetPixelsAsync(target, 0, 0, 64, 1);
      for (let i = 0; i < 64; i++) {
        maxError = Math.max(maxError, Math.abs(DataUtils.fromHalfFloat(pixels[i * 4]) - expected[i]));
      }
    } finally { s.renderer.setRenderTarget(before); mat.dispose(); target.dispose(); }
    const waves = f.amplitudes.toArray();
    s.manipulation.toggleOpen();
    return { maxError, waves };
  });
  assert.ok(result.surface.maxError < 0.001, 'GPU surface must agree with fluid volume and aperture sampling');
  assert.ok(Math.hypot(...result.surface.waves) > 0.001, 'surface probe must exercise non-negligible waves');
  result.settled = await page.evaluate(() => {
    const m = __studio.manipulation;
    for (let i = 0; i < 120 * 22; i++) m.update(1 / 120);
    __studio.advance(1 / 120, 1 / 120); return m.state;
  });
  assert.ok(result.settled.ledger.deposited > 0);
  assert.ok(Math.abs(result.settled.ledger.error) < 1e-10);
  await page.screenshot({ path: 'shots/fluid-v2/puddles.png' });
  await page.evaluate(() => __studio.manipulation.reset());
  const reset = await page.evaluate(() => __studio.manipulation.state);
  assert.equal(reset.drops, 0); assert.equal(reset.ledger.deposited, 0); assert.equal(reset.remaining, 1);
  result.errors = errors; assert.deepEqual(errors, []);
} finally {
  fs.writeFileSync('shots/fluid-v2/browser-results.json', JSON.stringify({ ...result, errors }, null, 2));
  await browser.close();
}
console.log('PASS fluid WebGPU: actual controller 15/30/60/144 Hz, CPU/GPU surface agreement, connected pouring, persistent conserved puddles, reset, no shader errors.');
