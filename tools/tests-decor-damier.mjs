import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';

const browser = await chromium.launch(launchOptions());
const url = new URL('/dist/studio.html?decor=damier&nots', `http://127.0.0.1:${process.env.PORT ?? 5173}`);
const ready = page => page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 120000 });
const state = page => page.evaluate(() => {
  const { bs: { clothCorners }, camera, renderer, controls } = window.__studio;
  const { mesh, vertices } = clothCorners;
  const canvas = renderer.domElement, rect = canvas.getBoundingClientRect();
  camera.updateMatrixWorld();
  return {
    corners: vertices.map(i => {
      const local = mesh.getVertexPosition(i, mesh.position.clone());
      const p = mesh.localToWorld(local.clone()).project(camera);
      return { x: rect.left + (p.x + 1) * rect.width / 2, y: rect.top + (1 - p.y) * rect.height / 2, local: local.toArray() };
    }),
    top: Array.from(mesh.geometry.attributes.position.array.slice(0, 195)),
    interior: mesh.getVertexPosition(38 * 65 + 52, mesh.position.clone()).toArray(),
    normalVersion: mesh.geometry.attributes.normal.version,
    orbit: controls.enabled,
    cursor: canvas.dataset.clothCursor,
  };
});
const distance = (a, b) => Math.hypot(...a.map((n, i) => n - b[i]));
async function waitForCorner(page, corner, rest, threshold) {
  await page.waitForFunction(({ corner, rest, threshold }) => {
    const { mesh, vertices } = window.__studio.bs.clothCorners;
    const p = mesh.getVertexPosition(vertices[corner], mesh.position.clone()).toArray();
    return Math.hypot(...p.map((n, i) => n - rest[i])) > threshold;
  }, { corner, rest, threshold });
}
async function settle(page, rest) {
  await page.evaluate(() => window.__studio.advance(1.8));
  const after = await state(page);
  assert.deepEqual(after.corners.map(p => p.local), rest.corners.map(p => p.local));
  assert.ok(after.orbit);
}

try {
  const errors = [];
  const desktop = await browser.newPage({ viewport: { width: 1180, height: 740 } });
  desktop.on('pageerror', e => errors.push(e.message));
  await desktop.goto(url.href + '&noloop');
  await ready(desktop);
  const rest = await state(desktop);
  const { x, y, local } = rest.corners[1];
  await desktop.mouse.move(x, y);
  assert.equal((await state(desktop)).cursor, 'grab');
  await desktop.mouse.down();
  await desktop.mouse.move(x + 45, y - 85, { steps: 6 });
  await desktop.evaluate(() => window.__studio.advance(1 / 60, 1 / 60));
  await waitForCorner(desktop, 1, local, 0.15);
  const pulled = await state(desktop);
  assert.equal(pulled.cursor, 'grabbing');
  assert.ok(!pulled.orbit);
  assert.ok(pulled.corners[1].y < y - 45);
  assert.ok(pulled.normalVersion > rest.normalVersion);
  assert.deepEqual(pulled.top, rest.top);
  assert.deepEqual(pulled.corners[0].local, rest.corners[0].local);
  assert.deepEqual(pulled.interior, rest.interior);
  await desktop.evaluate(() => window.__studio.advance(0.32, 1 / 60));
  const tension = await state(desktop);
  assert.ok(distance(tension.interior, rest.interior) > 0.002, 'propagation vers le milieu du tissu');
  assert.deepEqual(tension.corners[1].local, pulled.corners[1].local);
  if (process.env.CLOTH_SHOT) await desktop.screenshot({ path: process.env.CLOTH_SHOT });
  await desktop.mouse.up();
  await desktop.evaluate(() => window.__studio.advance(0.25));
  const returning = (await state(desktop)).corners[1];
  assert.ok(distance(returning.local, local) < distance(pulled.corners[1].local, local));
  await desktop.mouse.move(returning.x, returning.y);
  await desktop.mouse.down();
  await desktop.evaluate(() => window.__studio.advance(0.25));
  assert.ok(distance((await state(desktop)).corners[1].local, returning.local) < 0.0001);
  await desktop.mouse.up();
  await settle(desktop, rest);

  // Vérifie de vrais PointerEvents émis par Chromium à partir d'une séquence tactile.
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
  phone.on('pageerror', e => errors.push(e.message));
  await phone.goto(url.href);
  await ready(phone);
  const mobileRest = await state(phone);
  const left = mobileRest.corners[0];
  const touch = await phone.context().newCDPSession(phone);
  const sendTouch = (type, x, y) => touch.send('Input.dispatchTouchEvent', {
    type, touchPoints: x === undefined ? [] : [{ x, y }],
  });
  await sendTouch('touchStart', left.x, left.y);
  await sendTouch('touchMove', left.x + 24, left.y - 54);
  await waitForCorner(phone, 0, left.local, 0.15);
  assert.ok((await state(phone)).corners[0].y < left.y - 25);
  await sendTouch('touchEnd');
  await settle(phone, mobileRest);
  await sendTouch('touchStart', left.x, left.y);
  await sendTouch('touchMove', left.x + 24, left.y - 54);
  await waitForCorner(phone, 0, left.local, 0.15);
  await sendTouch('touchCancel');
  await settle(phone, mobileRest);

  // La grille donne directement accès à chaque décor.
  await phone.locator('#scene-btn').tap();
  assert.equal(await phone.locator('#p-decor button[aria-pressed="true"]').getAttribute('data-value'), 'damier');
  await phone.locator('#p-decor').getByRole('button', { name: 'Travertin', exact: true }).tap();
  await phone.waitForURL('**/*decor=travertin*');
  await ready(phone);
  assert.equal(await phone.locator('#o-decor').inputValue(), 'travertin');
  assert.deepEqual(errors, []);
  console.log('OK — deux coins, souris, tactile, retour des plis, annulation et grille de décors.');
} finally {
  await browser.close();
}
