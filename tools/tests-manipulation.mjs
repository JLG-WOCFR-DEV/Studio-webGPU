import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { launchOptions, FXC_FALLBACK } from './harness.mjs';
const browser = await chromium.launch(launchOptions());
const results = {};
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && !/404/.test(m.text())) errors.push(m.text()); });
  const url = `http://localhost:${process.env.PORT ?? 5173}/dist/studio.html?noloop&nots${FXC_FALLBACK ? '&nossr' : ''}`;
  async function ready(extra = '') {
    await page.goto(url + extra);
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 120000 });
    await page.evaluate(() => { __studio.seek(0); __studio.controls.enableDamping = false; });
  }
  const advance = s => page.evaluate(s => __studio.advance(s, 1 / 60), s);
  const state = () => page.evaluate(() => __studio.manipulation.state);
  async function point() {
    return page.evaluate(async () => {
      const { Box3, Vector3 } = await import('three/webgpu');
      const s = __studio, p = new Box3().setFromObject(s.bs.object?.can ? s.bs.root.getObjectByName('canette') : s.bs.glassMesh).getCenter(new Vector3()).project(s.camera);
      const r = s.renderer.domElement.getBoundingClientRect();
      return { x: r.left + (p.x + 1) * r.width / 2, y: r.top + (1 - p.y) * r.height / 2 };
    });
  }
  async function grab() { const p = await point(); await page.mouse.move(p.x, p.y); await page.mouse.down(); return p; }
  await ready();
  assert.equal((await state()).enabled, false);
  await page.evaluate(() => __studio.setHandling(true));
  const p = await grab();
  assert.equal((await state()).held, true, 'real pointer picks up bottle');
  await page.mouse.move(p.x + 95, p.y - 95, { steps: 8 }); await advance(0.4);
  results.lift = await state(); assert.ok(results.lift.offset[1] > 0.2);
  await page.keyboard.down('Shift'); await page.mouse.move(p.x + 255, p.y - 95, { steps: 8 }); await advance(0.7);
  await page.keyboard.up('Shift');
  results.closed = await state(); assert.ok(results.closed.normal[1] < 0.4); assert.equal(results.closed.remaining, 1, 'sealed bottle never spills');
  // Open via the same action as the panel without releasing pointer capture.
  await page.evaluate(() => __studio.manipulation.toggleOpen()); await advance(2);
  results.open = await state(); assert.ok(results.open.remaining < 0.95); assert.ok(results.open.drops > 0);
  await page.screenshot({ path: 'shots/manipulation-pour.png' });
  await page.mouse.up(); await advance(2);
  results.release = await state(); assert.equal(results.release.held, false);
  assert.ok(Math.abs(results.release.offset[1]) < 0.001, 'rests on the table');
  assert.ok(await page.evaluate(() => __studio.controls.enabled));
  await page.evaluate(() => __studio.manipulation.reset()); await advance(0.1);
  assert.equal((await state()).remaining, 1); assert.equal((await state()).drops, 0);
  await grab(); await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  assert.equal((await state()).held, false); await page.mouse.up();
  await page.keyboard.press('Escape'); assert.equal((await state()).enabled, false);
  assert.equal(await page.evaluate(() => __studio.bs.glass.glass.medium.motion.value), 0);
  // An open beer spills without the bottle-opening action; native GPU shaders must compile here too.
  await ready('&objet=biere-blonde'); await page.evaluate(() => __studio.setHandling(true)); await page.evaluate(() => { __studio.manipulation.tiltMode = true; });
  const b = await grab(); await page.mouse.move(b.x + 140, b.y, { steps: 10 }); await advance(1.4);
  results.beer = await state(); assert.ok(results.beer.opened); assert.ok(results.beer.remaining < 0.95);
  await page.screenshot({ path: 'shots/manipulation-beer.png' });
  await page.mouse.up();
  await ready('&objet=cube'); await page.evaluate(() => __studio.setHandling(true));
  const c = await grab(); await page.mouse.move(c.x + 40, c.y - 70, { steps: 6 }); await advance(0.4);
  results.solid = await state(); assert.ok(results.solid.held); assert.ok(results.solid.offset[1] > 0.1);
  await page.mouse.up();
  // A can is a rigid item: its ice tray must remain on the table.
  await ready('&objet=canette-alu-glacons'); await page.evaluate(() => __studio.setHandling(true));
  const can = await grab(); await page.mouse.move(can.x + 45, can.y - 65, { steps: 6 }); await advance(0.4);
  results.can = await page.evaluate(() => ({ held: __studio.manipulation.held,
    canY: __studio.bs.root.getObjectByName('canette').position.y,
    trayY: __studio.bs.root.getObjectByName('bac').position.y, top: __studio.bs.stage.socleTop }));
  assert.ok(results.can.held); assert.equal(results.can.trayY, results.can.top);
  await page.mouse.up();
  await page.setViewportSize({ width: 390, height: 844 }); await advance(0.1);
  await page.waitForFunction(() => __studio.renderer.domElement.getBoundingClientRect().width <= innerWidth);
  await advance(0.1); // noloop: redraw after ResizeObserver has applied the new camera aspect.
  assert.ok(await page.locator('#pop-btn').isVisible());
  results.mobile = await page.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth,
    overflow: [...document.querySelectorAll('body *')].filter(e => e.getBoundingClientRect().right > innerWidth + 1).slice(0, 16).map(e => ({ tag: e.tagName, id: e.id, class: e.className, right: e.getBoundingClientRect().right })) }));
  await page.screenshot({ path: 'shots/manipulation-mobile.png' });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  // Native touch pointer events and cancellation, with the touch-friendly tilt toggle.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  await page.evaluate(() => { __studio.manipulation.tiltMode = true; });
  const touch = await point();
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: touch.x, y: touch.y }] });
  assert.ok((await state()).held);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: touch.x + 65, y: touch.y }] });
  await advance(0.3);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  assert.equal((await state()).held, false);
  assert.ok(await page.evaluate(() => __studio.controls.enabled));
  results.touch = 'pickup, tilt and cancel passed';
  results.errors = errors; assert.deepEqual(errors, []);
} finally {
  fs.writeFileSync('shots/manipulation-results.json', JSON.stringify({ ...results, errors }, null, 2));
  await browser.close();
}
console.log('PASS: pickup, tilt, sealed/open liquid, spills, release, reset, blur, Escape, beer, solid, narrow viewport, WebGPU.');
