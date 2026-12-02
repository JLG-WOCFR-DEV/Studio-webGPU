import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';

const browser = await chromium.launch(launchOptions());
try {
  const page = await browser.newPage({ viewport: { width: 1120, height: 700 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', message => {
    if (message.type() === 'error' && /WGSL|GPUValidation|shader module/i.test(message.text())) errors.push(message.text());
  });
  await page.goto(`http://127.0.0.1:${process.env.PORT ?? 5173}/dist/studio.html?objet=typographie&noloop&nots`);
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 120000 });
  const state = () => page.evaluate(() => {
    const t = window.__studio.bs.object.lettering;
    const pixels = t.ink.getImageData(0, 0, t.ink.canvas.width, t.ink.canvas.height).data;
    const wet = t.mask.reduce((n, a, i) => n + Number(a > 128 && pixels[4*i] > 64), 0);
    const edges = t.edgeInk.getImageData(0, 0, t.edgeInk.canvas.width, t.edgeInk.canvas.height).data;
    const wrap = t.mask.reduce((n, a, i) => n + Number(a > 128 && edges[4*i] > 64), 0);
    return { wet, wrap, pool: Number(t.sheet.mesh.visible) + Number(t.pond.mesh.visible),
      drops: t.particles.length, strands: t.hanging.strands.length,
      triangles: t.letters.geometry.attributes.position.count / 3 };
  });
  const dry = await state();
  assert.ok(dry.triangles > 100 && dry.wet === 0);
  const discharge = await page.evaluate(() => {
    const t = window.__studio.bs.object.lettering, site = t.hanging;
    site.feed(100, 30, 100, 12, 180, 90);
    const radii = [];
    for (let i = 0; i < 120 * 60 && site.strands.length; i++) {
      site.step(1 / 120, 3.2, 2.3, d => radii.push(d.radius));
    }
    return { volume: radii.reduce((v, r) => v + r ** 3, 0), diameterMm: Math.max(...radii) * 2 * 1.55 / 480 * 250,
      count: radii.length, remaining: site.strands.length };
  });
  assert.ok(discharge.count > 1 && discharge.remaining === 0 && Math.abs(discharge.volume - 180) < 1e-5 &&
    discharge.diameterMm <= 3.31, JSON.stringify(discharge));
  await page.locator('#object-tools-btn').click();
  await page.locator('#type-face').selectOption('fraunces');
  await page.locator('#type-word').fill('ONDE');
  await page.locator('#type-weight').fill('688');
  await page.waitForFunction(() => location.search.includes('graisse=688') && location.search.includes('inscription=ONDE') && document.fonts.check('688 64px Fraunces'));
  assert.notEqual((await state()).triangles, dry.triangles);
  const presets = page.getByRole('group', { name: 'Préréglages du liquide' });
  const viscosity = page.getByRole('slider', { name: 'Viscosité' });
  const rate = page.getByRole('slider', { name: 'Débit' });
  assert.equal(await presets.getByRole('button', { name: 'Sirop', pressed: true }).count(), 1);
  await page.locator('#type-pour').click();
  await page.evaluate(() => window.__studio.advance(2.65, 1 / 60));
  const pouring = await state();
  assert.ok(pouring.wet > 100 && pouring.wrap > 10 && pouring.drops > 10, JSON.stringify(pouring));
  const timeLeft = () => page.evaluate(() => window.__studio.bs.object.lettering.pourTime);
  let remaining = await timeLeft();
  for (const [name, v, q] of [['Pellicule fine', '0', '10'], ['Goudron', '100', '100'], ['Sirop', '50', '50']]) {
    const before = await state();
    await presets.getByRole('button', { name }).click();
    assert.equal(await presets.getByRole('button', { name, pressed: true }).count(), 1);
    assert.equal(await viscosity.inputValue(), v);
    assert.equal(await rate.inputValue(), q);
    const url = new URL(page.url());
    assert.equal(url.searchParams.get('viscosite'), v);
    assert.equal(url.searchParams.get('debit'), q);
    assert.deepEqual(await state(), before);
    assert.equal(await timeLeft(), remaining);
    await page.evaluate(() => window.__studio.advance(0.1, 1 / 60));
    const next = await timeLeft();
    assert.ok(next > 0 && next < remaining);
    remaining = next;
  }
  await rate.fill('49');
  assert.equal(await presets.getByRole('button', { pressed: true }).count(), 0);
  await rate.fill('50');
  assert.equal(await presets.getByRole('button', { name: 'Sirop', pressed: true }).count(), 1);
  const savePreset = page.getByRole('button', { name: 'Enregistrer comme préréglage' });
  const presetName = page.getByRole('textbox', { name: 'Nom du préréglage' });
  await viscosity.fill('68');
  await rate.fill('37');
  const beforeSave = await state();
  await savePreset.click();
  await presetName.fill('  Coulée du soir  ');
  await presetName.press('Enter');
  const customPreset = presets.getByRole('button', { name: 'Coulée du soir', exact: true });
  assert.equal(await customPreset.getAttribute('aria-pressed'), 'true');
  assert.equal(await savePreset.getAttribute('aria-expanded'), 'false');
  assert.deepEqual(await state(), beforeSave);
  assert.equal(await timeLeft(), remaining);
  await savePreset.click();
  await presetName.fill('coulée du soir');
  await presetName.press('Enter');
  assert.equal(await presetName.evaluate(input => input.validity.customError), true);
  await presetName.press('Escape');
  assert.equal(await customPreset.count(), 1);
  await presets.getByRole('button', { name: 'Sirop' }).click();
  await page.locator('#object-tools-btn').click();
  if (process.env.TYPE_SHOT) await page.screenshot({ path: process.env.TYPE_SHOT });
  const flow = await page.evaluate(() => {
    const t = window.__studio.bs.object.lettering;
    let length = 0, pinch = 0, detached = false;
    for (let i = 0; i < 600; i++) {
      t.update(1 / 30);
      for (const s of t.hanging.strands) {
        length = Math.max(length, s.length);
        pinch = Math.max(pinch, s.pinch);
      }
      detached ||= t.particles.some(d => d.fromStrand && !d.wet);
    }
    return { length, pinch, detached };
  });
  assert.ok(flow.length > 25 && flow.pinch > 0.85 && flow.detached, JSON.stringify(flow));
  const settled = await state();
  assert.equal(settled.drops + settled.strands, 0);
  assert.ok(settled.wet >= pouring.wet && settled.pool > 0);
  await page.locator('#object-tools-btn').click();
  await page.locator('#type-clear').click();
  const clean = await state();
  assert.equal(clean.wet + clean.wrap + clean.pool + clean.drops + clean.strands, 0);
  await page.locator('#object-tools-btn').click();
  const spot = await page.evaluate(() => {
    const { camera, renderer, bs } = window.__studio;
    const type = bs.object.lettering;
    const index = type.mask.findIndex((v, i) => v > 200 && i % 480 < 100 && Math.floor(i / 480) > 80);
    const local = type.group.position.clone().set((index % 480 - 240) * 1.55 / 480,
      (166 - Math.floor(index / 480)) * 1.55 / 480, 14 * 1.55 / 480);
    const ndc = type.group.localToWorld(local).project(camera);
    const r = renderer.domElement.getBoundingClientRect();
    return { x: r.left + (1 + ndc.x) * r.width / 2, y: r.top + (1 - ndc.y) * r.height / 2 };
  });
  await page.mouse.move(spot.x, spot.y); await page.mouse.down();
  await page.evaluate(() => window.__studio.advance(1.6, 1 / 60));
  assert.ok((await state()).wet > 0, 'versement local à la souris');
  await page.mouse.up();
  await page.evaluate(() => window.__studio.advance(20));
  const localSettled = await state();
  assert.equal(localSettled.drops + localSettled.strands, 0);
  await page.locator('#object-tools-btn').click();
  assert.equal(await viscosity.inputValue(), '50');
  assert.equal(await rate.inputValue(), '50');
  const sample = () => page.evaluate(() => {
    const t = window.__studio.bs.object.lettering;
    t.clear(); t.pour(); t.update(0.2);
    const dose = t.particles.reduce((sum, d) => sum + d.radius ** 3, 0);
    let length = 0, age = 0, radius = 0;
    // Une réserve sous un surplomb produit plusieurs petites gouttes successives.
    for (let i = 0; i < 2700; i++) {
      t.update(1 / 30);
      for (const s of t.hanging.strands) {
        length = Math.max(length, s.length);
        age = Math.max(age, s.age);
      }
      for (const d of t.particles) if (d.fromStrand) radius = Math.max(radius, d.radius);
      if (!t.pourTime && !t.hanging.strands.length && !t.particles.length) break;
    }
    return { dose, length, age, radius, remaining: t.hanging.strands.length + t.particles.length };
  });
  await viscosity.fill('0'); await rate.fill('10');
  const thin = await sample();
  assert.ok(thin.dose > 0 && (await state()).wet > 0 && !thin.remaining);
  const film = await state();
  await rate.fill('100');
  await page.waitForTimeout(170); // Une modification du liquide doit préserver le dépôt et la géométrie.
  assert.deepEqual(await state(), film);
  const fast = await sample();
  await viscosity.fill('100');
  const thick = await sample();
  assert.ok(fast.dose > thin.dose * 20);
  const diameterMm = thick.radius * 2 * 1.55 / 480 * 250;
  assert.ok(thick.length > fast.length * 1.5 && thick.age > fast.age * 3 && diameterMm > 0 && diameterMm <= 3.31 && !thick.remaining,
    JSON.stringify({ thin, fast, thick }));
  await rate.fill('0');
  assert.deepEqual(await sample(), { dose: 0, length: 0, age: 0, radius: 0, remaining: 0 });
  await page.evaluate(() => localStorage.setItem('studio.typographie.prereglage.essai ancien',
    JSON.stringify({ name: 'Essai ancien', viscosite: '34', debit: '72' })));
  await page.reload();
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
  assert.equal(await page.locator('#type-viscosity').inputValue(), '100');
  assert.equal(await page.locator('#type-flow').inputValue(), '0');
  await page.locator('#object-tools-btn').click();
  assert.equal(await presets.getByRole('button', { pressed: true }).count(), 0);
  await presets.getByRole('button', { name: 'Goudron' }).click();
  await page.reload();
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
  await page.locator('#object-tools-btn').click();
  assert.equal(await presets.getByRole('button', { name: 'Goudron', pressed: true }).count(), 1);
  await customPreset.click();
  assert.equal(await customPreset.getAttribute('aria-pressed'), 'true');
  assert.equal(await viscosity.inputValue(), '68');
  assert.equal(await rate.inputValue(), '37');
  await viscosity.fill('69');
  assert.equal(await customPreset.getAttribute('aria-pressed'), 'false');
  await customPreset.click();
  assert.equal(await viscosity.inputValue(), '68');
  const actions = page.locator('#type-preset-actions');
  const rename = actions.getByRole('button', { name: 'Renommer' });
  const update = actions.getByRole('button', { name: 'Mettre à jour' });
  const remove = actions.getByRole('button', { name: 'Supprimer', exact: true });
  const legacyPreset = presets.getByRole('button', { name: 'Essai ancien', exact: true });
  await legacyPreset.click();
  assert.equal(await update.isDisabled(), true);
  await viscosity.fill('41');
  await rate.fill('64');
  await rename.click();
  assert.equal(await presetName.inputValue(), 'Essai ancien');
  await presetName.fill('Goudron');
  await presetName.press('Enter');
  assert.equal(await presetName.evaluate(input => input.validity.customError), true);
  await presetName.fill('Coulée lente');
  await presetName.press('Enter');
  const renamed = presets.getByRole('button', { name: 'Coulée lente', exact: true });
  assert.equal(await legacyPreset.count(), 0);
  assert.equal(await viscosity.inputValue(), '41');
  assert.equal(await rate.inputValue(), '64');
  await renamed.click();
  assert.equal(await viscosity.inputValue(), '34');
  assert.equal(await rate.inputValue(), '72');
  await page.locator('#type-pour').click();
  await page.evaluate(() => window.__studio.advance(0.85, 1 / 60));
  await viscosity.fill('73');
  await rate.fill('18');
  const beforeUpdate = await state();
  const duration = await timeLeft();
  await update.click();
  assert.equal(await renamed.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(await state(), beforeUpdate);
  assert.equal(await timeLeft(), duration);
  await page.reload();
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
  await page.locator('#object-tools-btn').click();
  await presets.getByRole('button', { name: 'Sirop', exact: true }).click();
  assert.equal(await actions.isVisible(), false);
  await renamed.click();
  assert.equal(await viscosity.inputValue(), '73');
  assert.equal(await rate.inputValue(), '18');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Exporter JSON' }).click(),
  ]);
  assert.equal(download.suggestedFilename(), 'prereglages-typographie-liquide.json');
  const archive = await readFile(await download.path());
  const exported = JSON.parse(archive);
  assert.equal(exported.format, 'studio-typographie-liquide');
  assert.equal(exported.version, 1);
  assert.deepEqual(exported.presets.sort((a, b) => a.name.localeCompare(b.name)), [
    { name: 'Coulée du soir', viscosite: 68, debit: 37 },
    { name: 'Coulée lente', viscosite: 73, debit: 18 },
  ]);
  await remove.click();
  await actions.getByRole('button', { name: 'Annuler', exact: true }).click();
  assert.equal(await renamed.count(), 1);
  await remove.click();
  await actions.getByRole('button', { name: 'Confirmer la suppression' }).click();
  assert.equal(await renamed.count(), 0);
  assert.equal(await viscosity.inputValue(), '73');
  assert.equal(await rate.inputValue(), '18');
  await page.reload();
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
  await page.locator('#object-tools-btn').click();
  assert.equal(await legacyPreset.count() + await renamed.count(), 0);
  assert.equal(await customPreset.count(), 1);

  const other = await browser.newPage();
  other.on('pageerror', e => errors.push(e.message));
  await other.goto(page.url());
  await other.waitForFunction(() => document.documentElement.dataset.ready === '1');
  await other.locator('#object-tools-btn').click();
  const incomingPresets = other.getByRole('group', { name: 'Préréglages du liquide' });
  const input = other.locator('#type-preset-import');
  const file = { name: download.suggestedFilename(), mimeType: 'application/json', buffer: archive };
  const selectFile = other.waitForEvent('filechooser');
  await other.getByText('Importer JSON', { exact: true }).click();
  await (await selectFile).setFiles(file);
  await other.getByText('Importés : 2 sur 2.', { exact: true }).waitFor();
  const slow = incomingPresets.getByRole('button', { name: 'Coulée lente', exact: true });
  await slow.click();
  assert.equal(await other.locator('#type-viscosity').inputValue(), '73');
  assert.equal(await other.locator('#type-flow').inputValue(), '18');
  const changed = { ...exported, presets: [{ name: 'COULÉE LENTE', viscosite: 20, debit: 91 }] };
  const conflicting = { ...file, buffer: Buffer.from(JSON.stringify(changed)) };
  await input.setInputFiles(conflicting);
  await other.getByText('Importés : 1 sur 1. Renommés pour éviter un conflit : 1.', { exact: true }).waitFor();
  await input.setInputFiles(conflicting);
  await other.getByText('Importés : 0 sur 1. Déjà présents : 1.', { exact: true }).waitFor();
  const invalid = { ...exported, presets: [
    { name: 'Ne pas importer', viscosite: 5, debit: 34 },
    { name: 'Hors plage', viscosite: 101, debit: 20 },
  ] };
  await input.setInputFiles({ ...file, buffer: Buffer.from(JSON.stringify(invalid)) });
  await other.getByText('Préréglage n° 2 invalide.', { exact: false }).waitFor();
  assert.equal(await incomingPresets.getByRole('button', { name: 'Ne pas importer' }).count(), 0);
  await other.reload();
  await other.waitForFunction(() => document.documentElement.dataset.ready === '1');
  await other.locator('#object-tools-btn').click();
  await incomingPresets.getByRole('button', { name: 'COULÉE LENTE (2)', exact: true }).click();
  assert.equal(await other.locator('#type-viscosity').inputValue(), '20');
  assert.equal(await other.locator('#type-flow').inputValue(), '91');
  await slow.click();
  assert.equal(await other.locator('#type-viscosity').inputValue(), '73');
  assert.equal(await other.locator('#type-flow').inputValue(), '18');
  await other.close();
  assert.deepEqual(errors, []);
  console.log('OK — versement et gestion des préréglages, transfert JSON dans un navigateur vierge.', { thin, fast, thick });
} finally { await browser.close(); }
