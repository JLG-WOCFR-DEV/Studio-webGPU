import './tests-fluid-effects-dynamics.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { launchOptions, FXC_FALLBACK } from './harness.mjs';
await build({ entryPoints: ['src/studio/liquidAudio.ts'], outfile: 'shots/fluid-v3/audio.mjs', bundle: true, format: 'esm', platform: 'browser' });
const browser = await chromium.launch(launchOptions()), result = {}, errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && !/404/.test(m.text())) errors.push(m.text()); });
  const url = `http://localhost:${process.env.PORT ?? 5173}/dist/studio.html?noloop&nots${FXC_FALLBACK ? '&nossr' : ''}`;
  async function detail(name) {
    await page.evaluate(async () => {
      const { Vector3 } = await import('three/webgpu');
      const s = __studio, m = s.manipulation, f = m.fluid;
      const p = (f.spray[0]?.p ?? f.air[0]?.p ?? f.origin).clone().applyMatrix4(s.bs.root.matrixWorld);
      window.savedLiquidCamera = { p: s.camera.position.clone(), q: s.camera.quaternion.clone() };
      const direction = s.camera.position.clone().sub(p).normalize();
      s.camera.position.copy(p).addScaledVector(direction, 0.75); s.camera.lookAt(p);
      s.bs.scheduler.invalidate(); s.render(); await s.renderer.backend.device.queue.onSubmittedWorkDone();
    });
    await page.screenshot({ path: `shots/fluid-v3/${name}-detail.png` });
    await page.evaluate(() => {
      const s = __studio; s.camera.position.copy(savedLiquidCamera.p); s.camera.quaternion.copy(savedLiquidCamera.q);
      s.bs.scheduler.invalidate(); s.render();
    });
  }
  await page.goto(url);
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 120000 });
  await page.evaluate(() => __studio.setHandling(true));
  assert.equal(await page.evaluate(() => __studio.manipulation.soundEnabled), false);
  await page.evaluate(() => __studio.manipulation.toggleSound());
  assert.equal(await page.evaluate(() => __studio.manipulation.soundEnabled), true);
  result.audio = await page.evaluate(async () => {
    const { scheduleGlug } = await import('/shots/fluid-v3/audio.mjs');
    const ctx = new OfflineAudioContext(1, 24000, 48000); scheduleGlug(ctx, 0.008);
    const data = (await ctx.startRendering()).getChannelData(0);
    const rms = (a, b) => Math.sqrt(data.slice(a, b).reduce((s, v) => s + v * v, 0) / (b - a));
    return { peak: Math.max(...data.map(Math.abs)), attackRms: rms(0, 2400), tailRms: rms(12000, 24000),
      unlocked: __studio.manipulation.audio.context.state };
  });
  assert.equal(result.audio.unlocked, 'running');
  assert.ok(result.audio.peak > 0.02 && result.audio.peak < 0.15 && result.audio.attackRms > 0.005);
  assert.equal(result.audio.tailRms, 0, 'short sound must decay to silence');
  result.glug = await page.evaluate(async () => {
    const { Quaternion, Vector3 } = await import('three/webgpu');
    const s = __studio, m = s.manipulation; m.reset();
    m.target.set(0, 0.7, 0); m.targetRotation.copy(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), -2.7));
    for (let i = 0; i < 120; i++) m.update(1 / 120);
    m.toggleOpen(); const flows = [];
    for (let i = 0; i < 240; i++) { m.update(1 / 120); flows.push(m.state.flow); }
    s.advance(1 / 120, 1 / 120); await s.renderer.backend.device.queue.onSubmittedWorkDone();
    return { state: m.state, flows, renderedAir: m.interior?.air.count ?? 0,
      soundEvents: m.audio.heard, radius: m.fluid.shape.mouthRadius };
  });
  assert.ok(result.glug.state.glugs > 2 && result.glug.renderedAir > 0);
  assert.equal(result.glug.soundEvents, result.glug.state.glugs, 'sound must follow physical bubble events');
  assert.ok(Math.abs(result.glug.state.ledger.error) < 1e-10);
  await page.screenshot({ path: 'shots/fluid-v3/glug.png' });
  await detail('glug');
  result.audioStop = await page.evaluate(() => {
    const m = __studio.manipulation, initial = m.fluid.glugs;
    for (let i = 0; i < 120 && m.fluid.glugs === initial; i++) m.update(1 / 120);
    const active = m.audio.voices.size; m.toggleOpen();
    return { active, stopped: m.audio.voices.size, opened: m.opened };
  });
  assert.ok(result.audioStop.active > 0); assert.equal(result.audioStop.stopped, 0); assert.equal(result.audioStop.opened, false);
  result.breaking = await page.evaluate(async () => {
    const s = __studio, m = s.manipulation; m.reset(); let peak = 0;
    // Controller's real pose filter and measured acceleration, without injecting wave amplitudes.
    for (let i = 0; i < 360; i++) {
      m.target.set(Math.sin(i / 120 * 22) * 0.65, 0.5, 0);
      m.update(1 / 120); peak = Math.max(peak, m.state.spray);
      if (m.state.breaks >= 4 && m.state.spray >= 7) {
        for (let j = 1; j <= 6; j++) {
          m.target.set(Math.sin((i + j) / 120 * 22) * 0.65, 0.5, 0); m.update(1 / 120);
        }
        break;
      }
    }
    s.advance(1 / 120, 1 / 120); await s.renderer.backend.device.queue.onSubmittedWorkDone();
    return { state: m.state, peak, renderedSpray: m.interior?.spray.count ?? 0,
      renderedCrests: m.interior?.crestGeometry.drawRange.count ?? 0, renderedFoam: m.interior?.foam.count ?? 0 };
  });
  assert.ok(result.breaking.state.breaks >= 4 && result.breaking.renderedCrests > 0 && result.breaking.renderedFoam > 0);
  assert.equal(result.breaking.state.remaining, 1); assert.equal(result.breaking.state.drops, 0);
  await page.screenshot({ path: 'shots/fluid-v3/breaking.png' });
  await detail('breaking');
  result.fragmentation = await page.evaluate(async () => {
    const m = __studio.manipulation; let maxDrops = 0;
    for (let i = 0; i < 12; i++) {
      m.update(1 / 120); maxDrops = Math.max(maxDrops, m.interior.spray.count);
      if (maxDrops >= 7) break;
    }
    __studio.advance(1 / 120, 1 / 120); await __studio.renderer.backend.device.queue.onSubmittedWorkDone();
    return { maxDrops, ledger: m.state.ledger };
  });
  assert.ok(result.fragmentation.maxDrops >= 7, 'crest sheet must fragment into separate rendered drops');
  await detail('spray');
  result.settled = await page.evaluate(() => {
    const m = __studio.manipulation; m.target.set(0, 0, 0);
    for (let i = 0; i < 1200; i++) m.update(1 / 120);
    return { state: m.state, spray: m.interior.spray.count, foam: m.interior.foam.count, crests: m.interior.crestGeometry.drawRange.count };
  });
  assert.equal(result.settled.spray + result.settled.foam + result.settled.crests, 0); assert.equal(result.settled.state.remaining, 1);
  await page.evaluate(() => __studio.manipulation.reset());
  const reset = await page.evaluate(() => {
    const m = __studio.manipulation;
    return { state: m.state, instances: m.interior.air.count + m.interior.spray.count + m.interior.foam.count + m.interior.crestGeometry.drawRange.count, voices: m.audio.voices.size };
  });
  assert.equal(reset.instances + reset.voices + reset.state.glugs + reset.state.breaks, 0);
  await page.evaluate(() => __studio.manipulation.toggleSound());
  assert.equal(await page.evaluate(() => __studio.manipulation.soundEnabled), false);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => __studio.renderer.domElement.getBoundingClientRect().width <= innerWidth);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({ path: 'shots/fluid-v3/mobile.png' });
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => __studio.manipulation.enabled), false);
  assert.deepEqual(errors, []);
  fs.writeFileSync('shots/fluid-v3/browser-results.json', JSON.stringify({ ...result, errors }, null, 2));
  console.log('PASS WebGPU glug bubbles, synchronized procedural sound, real-controller breaking spray, sealed volume, settling, reset, mute, mobile layout and shader compilation.');
} finally { await browser.close(); }
