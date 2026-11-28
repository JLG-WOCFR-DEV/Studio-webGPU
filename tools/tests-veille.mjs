// Mise en veille du rendu (src/studio/idle.ts) : une vue fixe et une scène calme s'endorment, un geste réveille, la
// chorégraphie reprend (et réveille) à la fin de sa suspension ; une scène animée (bulles) ne s'endort jamais.
// Lancer avec tools/run-tests.mjs (PORT, PW_GPU, PW_CHROMIUM comme les autres suites).
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';

const port = process.env.PORT ?? '5173';
const browser = await chromium.launch(launchOptions());
const open = async (query) => {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`http://localhost:${port}/dist/studio.html${query}`);
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 240000 });
  return { page, errors };
};
const state = (page) => page.evaluate(() => ({ asleep: window.__studio.renderSleep.asleep, sleeps: window.__studio.renderSleep.sleeps,
  fps: document.getElementById('fps-ms').textContent, simT: window.__studio.simT }));
try {
  // Fruits (pas de bulles ni de caustiques) : orbite saisie à la main, la chorégraphie est suspendue 10 s simulées.
  {
    const { page, errors } = await open('?objet=fruit-scans');
    const box = await page.locator('#canvas-host canvas').boundingBox();
    await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.35, box.y + box.height * 0.5, { steps: 5 });
    await page.mouse.up();
    // Endormie : le compteur passe en « veille » à la première image non dessinée.
    await page.waitForFunction(() => document.getElementById('fps-ms').textContent === 'veille', null, { timeout: 8000 });
    const s1 = await state(page);
    assert.equal(s1.asleep, true);
    assert.equal(s1.fps, 'veille', 'compteur en veille');
    // Un geste (molette hors du canevas : aucune action, mais de l'activité) réveille aussitôt.
    await page.mouse.move(5, 5);
    assert.equal((await state(page)).asleep, false, 'réveil au geste');
    await page.waitForFunction(() => window.__studio.renderSleep.asleep, null, { timeout: 8000 });
    // Fin de la suspension (10 s simulées depuis le dernier geste sur l'orbite) : la chorégraphie reprend et réveille.
    await page.waitForFunction(() => !window.__studio.renderSleep.asleep, null, { timeout: 15000 });
    assert.deepEqual(errors, []);
    console.log('OK  fruits : veille', s1, '→ réveil au geste, puis à la reprise de la chorégraphie');
    await page.close();
  }
  // Bouteille pétillante par défaut : bulles animées, jamais de veille, même la caméra arrêtée.
  {
    const { page, errors } = await open('?modele=standard');
    const box = await page.locator('#canvas-host canvas').boundingBox();
    await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.5);
    await page.mouse.down(); await page.mouse.move(box.x + box.width * 0.33, box.y + box.height * 0.5, { steps: 3 }); await page.mouse.up();
    await page.waitForTimeout(5000);
    const s = await state(page);
    const co2 = await page.evaluate(() => window.__studio.state().co2);
    if (co2 > 0) assert.equal(s.sleeps, 0, 'bulles : pas de veille');
    assert.deepEqual(errors, []);
    console.log(`OK  bouteille (CO₂ ${co2}) :`, s);
    await page.close();
  }
  // ?veille=0 : jamais de veille.
  {
    const { page } = await open('?objet=fruit-scans&veille=0');
    await page.evaluate(() => window.__studio.wheel(-1));
    await page.waitForTimeout(5000);
    assert.equal((await state(page)).sleeps, 0, '?veille=0');
    console.log('OK  ?veille=0');
    await page.close();
  }
} finally { await browser.close(); }
