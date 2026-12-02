// Interface du Studio : Annuler / Rétablir (curseur, préréglage, calque d'étiquette), looks, palette de commandes (Ctrl+K),
// aide (?), rideau A/B (B), compteur GPU. Lancer avec tools/run-tests.mjs (PORT, PW_GPU, PW_CHROMIUM). Captures :
// shots/interface-*.png.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';

const port = process.env.PORT ?? '5173';
const browser = await chromium.launch(launchOptions());
const ok = (m) => console.log('OK  ' + m);
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) errors.push(m.text()); });
  page.on('dialog', (d) => d.accept('Essai'));
  await page.goto(`http://localhost:${port}/dist/studio.html?veille=0`);
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 240000 });
  const light = () => page.evaluate(() => window.__studio.state().light);

  // Curseur de la lumière au clavier, puis Ctrl+Z et Ctrl+Y.
  await page.click('#light-btn');
  const l0 = await light();
  await page.focus('#c-light');
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
  const l1 = await light();
  assert.ok(l1 > l0, `curseur : ${l0} → ${l1}`);
  await page.locator('#canvas-host canvas').click({ position: { x: 640, y: 300 } });
  await page.keyboard.press('Control+z');
  assert.equal(await light(), l0, 'Ctrl+Z ramène la lumière');
  assert.match(await page.locator('#toast').textContent(), /Annulé/);
  await page.keyboard.press('Control+y');
  assert.equal(await light(), l1, 'Ctrl+Y la rétablit');
  ok(`annuler / rétablir : lumière ${l0} → ${l1} → ${l0} → ${l1}`);

  // Préréglage de qualité (groupe radio du panneau) : annulé, les étages reviennent.
  await page.click('#engine-btn');
  const flags = () => page.evaluate(() => ({ ...window.__studio.bs.image.currentFlags }));
  const f0 = await flags();
  await page.locator('#gfx-quick').getByRole('radiogroup', { name: 'Préréglage', exact: true }).getByRole('radio', { name: 'Rapide' }).click();
  await page.waitForTimeout(300);
  assert.equal((await flags()).ssr, false, 'Rapide : sans SSR');
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(300);
  assert.deepEqual(await flags(), f0, 'préréglage annulé');
  ok('préréglage Rapide annulé : étages d’origine');

  // Look : enregistré (nom « Essai »), réglage changé (volet Lumière), look réappliqué, Ctrl+Z défait le look.
  await page.locator('#gfx-quick .looks-btns button', { hasText: 'Enregistrer' }).click();
  await page.click('#engine-close');
  if (!(await page.locator('#c-light').isVisible())) await page.click('#light-btn');
  await page.focus('#c-light'); await page.keyboard.press('Home');
  assert.equal(await light(), 0);
  await page.click('#engine-btn');
  await page.selectOption('#gfx-quick .looks select', { label: 'Essai' });
  assert.equal(await light(), l1, 'look réappliqué');
  await page.locator('#canvas-host canvas').click({ position: { x: 640, y: 300 } });
  await page.keyboard.press('Control+z');
  assert.equal(await light(), 0, 'look annulé');
  ok('look enregistré, réappliqué, puis annulé');
  if (await page.locator('#engine').isVisible()) await page.click('#engine-close');

  // Palette : Ctrl+K, recherche sans accents, Entrée ouvre le volet du réglage.
  await page.keyboard.press('Control+k');
  assert.equal(await page.locator('.palette:not(.help)').isVisible(), true);
  await page.keyboard.type('chaux');
  await page.screenshot({ path: 'shots/interface-palette.png' });
  const first = await page.locator('.palette-list li[aria-selected="true"] .pl-label').textContent();
  assert.match(first, /chaux/i, `premier résultat : ${first}`);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+k');
  await page.keyboard.type('intensite lumiere');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'c-light', 'réglage atteint');
  const n = await page.evaluate(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true })); return document.querySelectorAll('.palette-list li').length; });
  assert.ok(n > 30, `${n} commandes`);
  await page.keyboard.press('Escape');
  ok(`palette : « chaux » → ${first} ; « intensite lumiere » → #c-light ; ${n} commandes listées`);

  // Aide des raccourcis.
  await page.locator('#canvas-host canvas').click({ position: { x: 640, y: 300 } });
  await page.keyboard.press('Shift+Slash');
  if (!(await page.locator('.palette.help').isVisible())) await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true })));
  assert.equal(await page.locator('.palette.help').isVisible(), true, 'aide ouverte');
  await page.screenshot({ path: 'shots/interface-aide.png' });
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.palette.help').isVisible(), false, 'aide fermée');
  ok('aide « ? »');

  // Rideau A/B : B fige l'image (copie non vide), la poignée se règle au clavier, Échap ferme.
  await page.locator('#canvas-host canvas').click({ position: { x: 640, y: 300 } });
  await page.keyboard.press('b');
  assert.equal(await page.locator('.compare').isVisible(), true, 'rideau ouvert');
  const lit = await page.evaluate(() => {
    const c = document.querySelector('.compare-still'); const g = c.getContext('2d');
    const d = g.getImageData(0, 0, c.width, c.height).data; let s = 0; for (let i = 0; i < d.length; i += 4 * 97) s += d[i] + d[i + 1] + d[i + 2];
    return s;
  });
  assert.ok(lit > 0, 'image A non vide');
  await page.focus('.compare-handle');
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
  const v = Number(await page.locator('.compare-handle').getAttribute('aria-valuenow'));
  assert.equal(v, 60, `poignée à ${v} %`);
  await page.focus('#c-light'); await page.keyboard.press('Home');
  await page.waitForTimeout(600);
  await page.screenshot({ path: 'shots/interface-rideau.png' });
  await page.focus('.compare-handle');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.compare').isVisible(), false, 'rideau fermé');
  ok('rideau A/B : A figée non vide, poignée 60 %, fermé par Échap');

  // Calque d'étiquette : texte modifié, Ctrl+Z hors du champ le rétablit.
  await page.click('#label-btn');
  await page.locator('#l-list li').first().click();
  const t0 = await page.evaluate(() => window.__studio.label.layers.find((l) => l.kind === 'text')?.text ?? null);
  if (t0 !== null) {
    await page.evaluate(() => window.__studio.label.select(window.__studio.label.layers.find((l) => l.kind === 'text').id));
    await page.fill('#l-text', 'ESSAI');
    await page.locator('#canvas-host canvas').click({ position: { x: 900, y: 300 } });
    await page.keyboard.press('Control+z');
    const t1 = await page.evaluate(() => window.__studio.label.layers.find((l) => l.kind === 'text')?.text);
    assert.equal(t1, t0, 'texte du calque rétabli');
    ok(`calque d’étiquette : « ESSAI » annulé → « ${t0} »`);
  }

  // Compteur : temps GPU affiché (requêtes d'horodatage disponibles sur ce GPU).
  await page.waitForTimeout(1500);
  const pill = await page.locator('#fps').innerText();
  ok(`compteur : ${pill.replace(/\s+/g, ' ')}`);
  await page.screenshot({ path: 'shots/interface-compteur.png', clip: { x: 760, y: 0, width: 520, height: 60 } });
  // Les réglages de scène suivent la navigation. Sphère et cube partagent les mêmes intérieurs.
  await page.goto(`http://localhost:${port}/dist/studio.html?objet=cube&interieur=neon&pression-neon=60&brume-sol=1&noloop`);
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
  async function chooseObject(id) {
    await page.click('#more');
    await page.locator(`#p-model button[data-value="${id}"]`).click();
    await page.waitForURL(url => url.searchParams.get('objet') === id);
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
    return new URL(page.url()).searchParams;
  }
  assert.ok(await page.locator('.live #object-tools-btn').isVisible());
  assert.equal((await chooseObject('boule')).get('interieur'), 'neon');
  const prism = await chooseObject('prisme');
  assert.equal(prism.has('interieur'), false);
  assert.equal(prism.has('pression-neon'), false);
  assert.equal(prism.get('brume-sol'), '1');
  const cube = await chooseObject('cube');
  assert.equal(cube.has('verre-prisme'), false);
  assert.equal(cube.get('brume-sol'), '1');
  ok('barre du bas et réglages partagés ou propres à chaque objet');
  assert.deepEqual(errors, [], 'aucune erreur');
} finally { await browser.close(); }
