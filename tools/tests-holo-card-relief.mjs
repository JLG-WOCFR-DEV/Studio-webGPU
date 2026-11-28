import assert from 'node:assert/strict';
import { open } from './harness.mjs';

const { browser, page, logs } = await open({ file: 'studio.html', w: 960, h: 740, qs: '?nots&noloop&nossr&miroir=0' });
try {
  async function openCard() {
    if (!await page.locator('#asset-sample').isVisible()) await page.locator('#more').click();
    await page.locator('#asset-sample').selectOption('carte-holo');
  }
  const trigger = page.locator('#holo-relief-trigger');
  async function palette() {
    if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
  }
  const card = page.locator('#asset-card');
  async function frame() {
    const b64 = await page.evaluate(async () => {
      const s = window.__studio;
      for (let i = 0; i < 2; i++) {
        s.render();
        await s.renderer.backend.device.queue.onSubmittedWorkDone();
      }
      return (await window.__readCanvas()).b64;
    });
    return Buffer.from(b64, 'base64');
  }
  function difference(a, b) {
    let delta = 0;
    for (let i = 0; i < a.length; i++) delta += Math.abs(a[i] - b[i]);
    return delta / a.length;
  }
  await openCard();
  await page.evaluate(async () => {
    const s = window.__studio;
    s.setResolution(1);
    s.bs.image.configure({ ...s.bs.image.currentFlags, dof: false, traa: false, ssr: false, bloom: false, lens: false, godrays: false });
    await s.bs.image.prepare();
  });
  await palette();
  assert.equal(await page.locator('#holo-relief-palette [data-relief]').count(), 7);
  await page.locator('[data-relief="brushed"]').click();
  for (const [label, value] of [['Intensité du relief', '0.83'], ['Répétition', '3.5']]) {
    await card.getByLabel(label).evaluate((input, value) => {
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }, value);
  }
  await card.getByLabel('Inverser le relief').check();
  await trigger.evaluate(button => button.closest('details').scrollIntoView({ block: 'start' }));
  await palette();
  const panel = page.locator('#holo-relief-palette');
  assert.ok(await panel.evaluate(el => el.matches(':popover-open')));
  if (process.env.RELIEF_SHOT) {
    const clip = await trigger.evaluate(button => {
      const section = button.closest('details').getBoundingClientRect();
      const popup = document.querySelector('#holo-relief-palette').getBoundingClientRect();
      const x = Math.floor(Math.min(section.left, popup.left)) - 4, y = Math.floor(Math.min(section.top, popup.top)) - 4;
      return { x, y, width: Math.ceil(Math.max(section.right, popup.right)) - x + 4,
        height: Math.ceil(Math.max(section.bottom, popup.bottom)) - y + 4 };
    });
    await page.screenshot({ clip, path: process.env.RELIEF_SHOT, animations: 'disabled' });
  }
  await page.keyboard.press('Escape');
  assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
  const brushed = await frame();
  await palette();
  await page.locator('#holo-relief-remove').click();
  const flat = await frame();
  const repeat = await frame();
  const noise = difference(flat, repeat), signal = difference(flat, brushed);
  assert.ok(signal > noise + 0.003, `Aucun changement de relief visible (écart ${signal}, bruit ${noise}).`);
  console.log('Métal brossé vs surface plane, différence moyenne RGBα', signal, 'bruit', noise);

  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 96; canvas.height = 48;
    const c = canvas.getContext('2d');
    c.fillStyle = '#111'; c.fillRect(0, 0, 96, 48);
    c.fillStyle = '#fff'; c.fillRect(8, 5, 12, 30); c.fillRect(20, 27, 40, 8);
    return canvas.toDataURL().split(',')[1];
  });
  await palette();
  const upload = page.locator('#holo-relief-file');
  await upload.setInputFiles({ name: 'sigle.svg', mimeType: 'image/svg+xml',
    buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><circle cx="40" cy="20" r="15" fill="white"/></svg>') });
  await page.waitForFunction(() => document.querySelector('#holo-relief-trigger').textContent.includes('sigle'));
  await palette();
  await upload.setInputFiles({ name: 'estampe.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  await page.waitForFunction(() => document.querySelector('#holo-relief-trigger').textContent.includes('estampe'));
  const layer = card.getByLabel('Couche', { exact: true });
  await layer.selectOption('varnish');
  await page.reload();
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
  await openCard();
  assert.match(await trigger.textContent(), /estampe/);
  await page.setViewportSize({ width: 390, height: 844 });
  await palette();
  assert.equal(await panel.evaluate(el => el.matches(':popover-open')), false);
  await page.locator('#holo-relief-import').scrollIntoViewIfNeeded();
  assert.ok(await page.locator('#holo-relief-import').evaluate(el => {
    const r = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
  }));
  await page.setViewportSize({ width: 960, height: 740 });
  assert.equal(await layer.inputValue(), 'varnish');
  assert.equal(await card.getByLabel('Intensité du relief').inputValue(), '0.83');
  assert.equal(await card.getByLabel('Répétition').inputValue(), '3.5');
  async function traceLayers() {
    return page.evaluate(async () => {
      const s = window.__studio;
      const conversion = s.pt.convertScene(await import('@meimu/mutracer'));
      try {
        const front = s.bs.importedRoot.getObjectByName('Recto · feuille holographique');
        const m = conversion.convertMaterial(front.material);
        return { foil: !!m.normalMap, varnish: !!m.coatNormalMap, weight: m.coatWeight,
          repeat: m.coatNormalMap?.uvScale, size: [m.coatNormalMap?.image.width, m.coatNormalMap?.image.height] };
      } finally { conversion.dispose(); }
    });
  }
  const varnish = await traceLayers();
  assert.equal(varnish.foil, false);
  assert.ok(varnish.varnish && varnish.weight > 0);
  assert.deepEqual(varnish.size, [96, 48]);
  assert.ok(Math.abs(varnish.repeat[1] / varnish.repeat[0] - 2 * 88 / 63) < 1e-5);
  await layer.selectOption('foil');
  assert.equal((await traceLayers()).foil, true);
  for (const surface of ['shatter', 'nebula', 'sparkle', 'vortex', 'volume', 'prism']) {
    await card.locator(`[data-surface="${surface}"]`).click();
    await frame();
    assert.ok((await traceLayers()).varnish, surface);
  }
  await palette();
  await upload.setInputFiles({ name: 'abime.png', mimeType: 'image/png', buffer: Buffer.from('illisible') });
  await page.waitForFunction(() => document.querySelector('#holo-relief-status').textContent.trim().length > 0 &&
    /impossible|pas pu|invalide|illisible|décod|erreur/i.test(document.querySelector('#holo-relief-status').textContent));
  assert.match(await trigger.textContent(), /estampe/);
  for (const engine of ['mutracer', 'three-gpu']) {
    await page.evaluate(async engine => {
      const s = window.__studio; await s.selectRenderer(engine);
      s.pt.denoise = false; s.pt.resolution = 0.5; s.pt.maxSamples = 8;
    }, engine);
    await page.waitForFunction(() => window.__studio.pt.samples >= 8 || window.__studio.pt.status === 'error', null, { timeout: 120_000 });
    const status = await page.evaluate(() => ({ samples: window.__studio.pt.samples, error: window.__studio.pt.error }));
    assert.ok(status.samples >= 8 && !status.error, JSON.stringify(status));
    console.log(engine, status);
  }
  assert.deepEqual(logs.filter(line => /\[pageerror\]|\[error\]|Error while parsing WGSL/.test(line)), []);
  console.log('PASS aperçu, effet sur le recto, sélection, import, suppression, sauvegarde et moteurs finaux');
} finally { await browser.close(); }
