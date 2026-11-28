import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';

const browser = await chromium.launch(launchOptions());
try {
  const page = await browser.newPage({ viewport: { width: 960, height: 640 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(`http://localhost:${process.env.PORT ?? 5173}/dist/studio.html?veille=0`);
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
  for (const engine of ['mutracer', 'three-gpu']) {
    await page.evaluate(async engine => {
      const studio = window.__studio;
      await studio.selectRenderer(engine);
      const tracer = studio.pt;
      const capture = tracer.capture.bind(tracer);
      tracer.capture = async () => { window.testFrame = await capture(); return window.testFrame; };
    }, engine);
    await page.waitForFunction(() => window.__studio.pt.samples > 0, null, { timeout: 90000 });
    if (await page.locator('.compare').isVisible()) await page.getByText('Refiger A', { exact: true }).click();
    else await page.keyboard.press('b');
    await page.waitForFunction(() => document.querySelector('.compare-tag-a').textContent === 'A · lancer de rayons');
    const result = await page.evaluate(async () => {
      const bitmap = await createImageBitmap(window.testFrame);
      const reference = document.createElement('canvas');
      reference.width = bitmap.width; reference.height = bitmap.height;
      const ctx = reference.getContext('2d');
      ctx.drawImage(bitmap, 0, 0);
      bitmap.close();
      const { width, height } = reference;
      const expected = ctx.getImageData(0, 0, width, height).data;
      const actual = document.querySelector('.compare-still').getContext('2d').getImageData(0, 0, width, height).data;
      return { identical: actual.every((v, i) => v === expected[i]), lit: actual.some((v, i) => i % 4 !== 3 && v > 0) };
    });
    assert.deepEqual(result, { identical: true, lit: true });
    await page.evaluate(() => window.__studio.selectRenderer('temps-reel'));
    await page.getByText('Refiger A', { exact: true }).click();
    assert.equal(await page.locator('.compare-tag-a').textContent(), 'A · figée');
    console.log(`${engine} : image A identique à la capture du traceur, puis temps réel refigé`);
  }
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.compare').isVisible(), false);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
