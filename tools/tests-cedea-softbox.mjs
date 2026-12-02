import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';

const browser = await chromium.launch(launchOptions());
const page = await browser.newPage({ viewport: { width: 780, height: 720 } });
const errors = [];
page.on('pageerror', e => errors.push(e.message));
const base = `http://localhost:${process.env.PORT ?? 5173}/dist/studio.html`;
const ready = () => page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 120000 });
const out = 'shots/cedea-softbox';
await fs.mkdir(out, { recursive: true });
async function place(x, z) {
  const bounds = await page.locator('.softbox-plan').boundingBox();
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(bounds.x + (x / 6 + .5) * bounds.width, bounds.y + (z / 6 + .5) * bounds.height, { steps: 3 });
  await page.mouse.up();
  await page.waitForFunction(x => Math.abs(window.__studio.bs.stage.rectLights[0].position.x - x) < .06, x);
}
async function frame(engine, side) {
  if (engine !== 'temps-reel') {
    // Laisser le traceur observer la modification avant de lire sa nouvelle accumulation.
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r)))));
    await page.waitForFunction(() => window.__studio.pt.samples >= 128, null, { timeout: 180000 });
  }
  const url = await page.evaluate(async rt => {
    const s = window.__studio;
    if (rt) {
      for (let i = 0; i < 12; i++) s.render();
      return s.renderer.domElement.toDataURL();
    }
    const blob = await s.pt.capture();
    const bitmap = await createImageBitmap(blob);
    const c = document.createElement('canvas'); c.width = bitmap.width; c.height = bitmap.height;
    c.getContext('2d').drawImage(bitmap, 0, 0); bitmap.close(); return c.toDataURL();
  }, engine === 'temps-reel');
  await fs.writeFile(`${out}/${engine}-${side}.png`, Buffer.from(url.split(',')[1], 'base64'));
  return url;
}
try {
  await page.goto(base + '?modele=cedea-enrosadira-naturale&noloop&nots&givre=0&buee=0&gouttes=0');
  await ready();
  await page.click('#object-tools-btn');
  await page.focus('#softbox-width'); await page.keyboard.press('Home');
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
  assert.equal(await page.locator('#softbox-width').inputValue(), '0.35');
  await page.locator('#softbox-yaw').focus(); await page.keyboard.press('ArrowRight');
  await place(-.60, 2.25);
  const shared = page.url();
  await page.reload(); await ready();
  assert.equal(await page.locator('#softbox-width').inputValue(), '0.35');
  assert.equal(await page.locator('#softbox-yaw').inputValue(), '1');
  assert.equal(page.url(), shared);
  await page.click('#object-tools-btn');
  await page.evaluate(async () => {
    const s = window.__studio;
    s.seek(0); s.controls.enableDamping = false;
    const azimuth = Math.atan2(.95, 1.35); // Face imprimée CEDEA.
    s.camera.position.set(1.72*Math.sin(azimuth), .58, 1.72*Math.cos(azimuth)); s.controls.target.set(0, .58, 0); s.controls.update();
    s.bs.image.configure({ ...s.bs.image.currentFlags, dof: false, traa: false });
    await s.bs.image.prepare();
  });
  for (const engine of ['temps-reel', 'mutracer', 'three-gpu']) {
    await place(-.60, 2.25);
    await page.evaluate(async engine => {
      const s = window.__studio;
      await s.selectRenderer(engine);
      if (s.pt.active) { s.pt.denoise = false; s.pt.maxSamples = 128; s.pt.resolution = 1; }
    }, engine);
    const left = await frame(engine, 'gauche');
    await place(2.35, .20);
    const right = await frame(engine, 'droite');
    const shift = await page.evaluate(async ([left, right]) => {
      const read = async url => {
        const img = new Image(); img.src = url; await img.decode();
        const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
        const ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0);
        return ctx.getImageData(0, 0, c.width, c.height);
      };
      const a = await read(left), b = await read(right);
      const s = window.__studio, profile = s.bs.bottle.profile;
      const { Vector3 } = await import('three/webgpu');
      const cols = 61, delta = Array(cols).fill(0);
      const shoulder = profile.filter(p => p.y > .57 && p.y < .78);
      // Superposer les rangées en coordonnées de surface. La médiane retire la variation
      // large du fond transmis : on suit la bande spéculaire fine, indépendante de ce fond.
      for (const point of shoulder) {
        const row = [];
        for (let j = 0; j < cols; j++) {
          const f = (2*j/(cols-1) - 1)*.95;
          const pt = new Vector3(point.x * f, point.y + s.bs.stage.socleTop, point.x * Math.sqrt(1-f*f))
            .applyAxisAngle(new Vector3(0,1,0), Math.atan2(.95, 1.35)).project(s.camera);
          const i = 4 * (Math.floor((1-pt.y)*a.height/2)*a.width + Math.floor((1+pt.x)*a.width/2));
          row.push(.2126*(b.data[i]-a.data[i]) + .7152*(b.data[i+1]-a.data[i+1]) + .0722*(b.data[i+2]-a.data[i+2]));
        }
        const median = [...row].sort((x,y) => x-y)[(cols-1)/2];
        row.forEach((v,j) => { delta[j] += (v-median)/shoulder.length; });
      }
      const low = Math.min(...delta), high = Math.max(...delta);
      return { low, high, lostAt: delta.indexOf(low)/(cols-1), gainedAt: delta.indexOf(high)/(cols-1) };
    }, [left, right]);
    console.log(engine, 'déplacement du reflet sur l’épaule', shift);
    assert.ok(shift.low < -8 && shift.high > 8 && shift.lostAt < .45 && shift.gainedAt > .55,
      'la bande de contraste quitte la moitié gauche et apparaît dans la moitié droite');
    await page.evaluate(() => window.__studio.selectRenderer('temps-reel'));
  }
  await page.getByRole('button', { name: 'Rétablir la source' }).click();
  assert.equal(new URL(page.url()).searchParams.has('boite-gauche'), false);
  assert.equal(await page.locator('#softbox-width').inputValue(), '0.7');
  await page.keyboard.press('Control+z');
  await page.waitForFunction(() => document.querySelector('#softbox-width').value === '0.35');
  await page.keyboard.press('Control+y');
  await page.waitForFunction(() => document.querySelector('#softbox-width').value === '0.7');
  for (const model of ['cedea-enrosadira-frizzante', 'cedea-81-naturale', 'cedea-81-frizzante']) {
    await page.goto(base + '?modele=' + model); await ready();
    await page.click('#object-tools-btn');
    assert.ok(await page.locator('.softbox-plan').isVisible(), model);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await place(-1.5, 1);
  await page.goto(base + '?modele=standard'); await ready();
  assert.equal(await page.locator('#cedea-softbox').isHidden(), true);
  assert.deepEqual(errors, []);
} finally { await browser.close(); }
