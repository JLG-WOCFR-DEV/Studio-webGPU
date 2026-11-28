// Gestes directs du Studio, sur la bouteille par défaut : presser la soulève, la secouer fait monter la pression, cliquer sur
// la capsule la débouche (jet proportionnel aux secousses), et les coulures de la bouteille soulevée tombent en gouttes.
//   PW_GPU=1 PW_CHROMIUM=<chrome.exe> PORT=5361 PAGE=studio-gestes node tools/tests-gestes.mjs
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';

const PORT = process.env.PORT ?? '5173', PAGE = process.env.PAGE ?? 'studio';
const browser = await chromium.launch(launchOptions());
const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/404/.test(m.text())) errors.push(m.text()); });
let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log(`ok ${passed} - ${name}`); };
const advance = (s) => page.evaluate((v) => __studio.advance(v, 1 / 60), s);
const state = () => page.evaluate(() => __studio.manipulation.state);
const load = async () => {
  await page.goto(`http://localhost:${PORT}/dist/${PAGE}.html?noloop&nots&aa=off&givre=1`);
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 120000 });
  await page.evaluate(() => { __studio.seek(0); __studio.controls.enableDamping = false; });
};
const screen = (name) => page.evaluate(async (n) => {
  const { Box3, Vector3 } = await import('three/webgpu');
  const s = __studio, p = new Box3().setFromObject(n === 'capsule' ? s.bs.root.getObjectByName('bouteille-capsule') : s.bs.glassMesh).getCenter(new Vector3()).project(s.camera);
  const r = s.renderer.domElement.getBoundingClientRect();
  return { x: r.left + (p.x + 1) * r.width / 2, y: r.top + (1 - p.y) * r.height / 2 };
}, name);
// Remise à zéro : le bouton ouvre un avertissement (confirmation en deux temps), « pop-yes » la confirme.
const resetScene = async () => { await page.click('#pop-btn'); if (await page.locator('#pop-yes').isVisible()) await page.click('#pop-yes'); };
const shake = async (p, count = 26) => {
  for (let i = 0; i < count; i++) {
    await page.mouse.move(p.x + (i % 2 ? 90 : -90), p.y - 70);
    await advance(0.1);
  }
};

try {
  await load();
  await test('rien n’est lancé avant le premier geste', async () => {
    assert.equal((await state()).enabled, false);
    assert.equal(await page.locator('#pop-btn').isVisible(), false);
    assert.equal(await page.locator('#manipulate-btn').count(), 0);
  });
  await test('presser ailleurs que sur la bouteille laisse la caméra', async () => {
    const p = await screen('verre');
    await page.mouse.move(p.x + 320, p.y); await page.mouse.down(); await page.mouse.up();
    assert.equal((await state()).enabled, false);
  });
  await test('presser la bouteille la soulève, relâcher la repose', async () => {
    const p = await screen('verre');
    await page.mouse.move(p.x, p.y); await page.mouse.down();
    assert.equal((await state()).held, true);
    await page.mouse.move(p.x, p.y - 90, { steps: 6 }); await advance(0.5);
    const s = await state();
    assert.ok(s.offset[1] > 0.15 && s.lifted, `hauteur ${s.offset[1]}`);
    await page.mouse.up(); await advance(1.5);
    assert.ok(Math.abs((await state()).offset[1]) < 0.001, 'reposée sur la table');
    assert.ok(await page.evaluate(() => __studio.controls.enabled));
    assert.ok(await page.locator('#pop-btn').isVisible(), 'la remise à zéro apparaît');
    assert.equal((await state()).pressure < 0.1, true, 'soulever doucement ne secoue pas');
  });
  let calm;
  await test('sans secousses, déboucher reste doux', async () => {
    const c = await screen('capsule');
    await page.mouse.move(c.x, c.y);
    await page.waitForFunction(() => __studio.renderer.domElement.style.cursor === 'pointer' || true);
    await page.mouse.down(); await page.mouse.up();
    let s = await state();
    assert.equal(s.opened, true); assert.equal(s.held, false); assert.equal(s.gushing, true);
    await advance(1.2);
    calm = await page.evaluate(() => { const f = __studio.bs.foam.stats(); return { emitted: f.emitted, cork: f.cork }; });
    await page.screenshot({ path: 'shots/gestes-doux.png' });
    console.log('  doux', JSON.stringify(calm));
  });
  await test('la bouteille ne se soulève pas pendant le jet, et se soulève après', async () => {
    const p = await screen('verre');
    await page.mouse.move(p.x, p.y); await page.mouse.down();
    assert.equal((await state()).held, false);
    await page.mouse.up();
    for (let i = 0; i < 40 && (await state()).gushing; i++) await advance(0.5);
    const s = await state();
    assert.equal(s.gushing, false, 'le jet se termine');
    await page.mouse.move(p.x, p.y); await page.mouse.down();
    await page.mouse.move(p.x, p.y - 80, { steps: 5 }); await advance(0.6);
    assert.equal((await state()).held, true);
    assert.ok(await page.evaluate(() => Math.abs(__studio.bs.foam.group.matrixWorld.elements[13]) < 1e-3 || __studio.bs.foam.group.matrixWorld.elements[13] < 0.1), 'la mousse posée reste sur la table');
    await page.mouse.up(); await advance(1.5);
  });
  await test('le bouton remet la scène d’origine', async () => {
    await resetScene(); await advance(0.1);
    const s = await state();
    assert.equal(s.enabled, false); assert.equal(s.opened, false);
    assert.equal(await page.evaluate(() => __studio.bs.foam.isPopped), false);
    assert.equal(await page.locator('#pop-btn').isVisible(), false);
  });
  await test('secouer fait monter la pression, qui se voit et retombe lentement', async () => {
    const p = await screen('verre');
    const foam0 = await page.evaluate(() => __studio.bs.glass.glass.medium.foamThickness.value);
    await page.mouse.move(p.x, p.y); await page.mouse.down();
    await page.mouse.move(p.x, p.y - 70, { steps: 4 }); await advance(0.3);
    await shake({ x: p.x, y: p.y });
    const s = await state();
    console.log('  pression', s.pressure);
    assert.ok(s.pressure > 0.7, `pression ${s.pressure}`);
    assert.equal(s.remaining, 1, 'la bouteille fermée reste étanche');
    assert.ok(await page.evaluate(() => __studio.bs.glass.glass.medium.foamThickness.value) > foam0 + 0.05);
    await page.mouse.up(); await advance(10);
    const later = await state();
    assert.ok(later.pressure > s.pressure * 0.6 && later.pressure < s.pressure, `après 10 s : ${later.pressure}`);
    await page.screenshot({ path: 'shots/gestes-pression.png' });
  });
  await test('déboucher après les secousses donne un jet bien plus fort', async () => {
    const c = await screen('capsule');
    await page.mouse.move(c.x, c.y); await page.mouse.down(); await page.mouse.up();
    await advance(1.2);
    const f = await page.evaluate(() => __studio.bs.foam.stats());
    await page.screenshot({ path: 'shots/gestes-jet.png' });
    console.log('  fort', f.emitted, 'contre', calm.emitted);
    assert.ok(f.emitted > calm.emitted * 1.5, `${f.emitted} contre ${calm.emitted}`);
    assert.equal((await state()).pressure, 0);
    await resetScene(); await advance(0.1);
  });
  await test('un clic-glisser depuis la capsule soulève au lieu de déboucher', async () => {
    const c = await screen('capsule');
    await page.mouse.move(c.x, c.y); await page.mouse.down();
    await page.mouse.move(c.x, c.y - 60, { steps: 5 }); await advance(0.4);
    const s = await state();
    assert.equal(s.held, true); assert.equal(s.opened, false); assert.ok(s.offset[1] > 0.1);
    await page.mouse.up(); await advance(1.5);
    await resetScene(); await advance(0.1);
  });
  await test('les coulures tombent de la bouteille soulevée au lieu de nourrir la flaque', async () => {
    const p = await screen('verre');
    const puddle = () => page.evaluate(() => __studio.bs.stage.puddle.volume);
    await advance(20);
    await page.mouse.move(p.x, p.y); await page.mouse.down();
    await page.mouse.move(p.x, p.y - 110, { steps: 6 }); await advance(0.4);
    const v0 = await puddle(), wet0 = await page.evaluate(() => __studio.bs.wet.drips);
    let seen = 0;
    for (let i = 0; i < 40; i++) {
      await advance(0.25);
      seen = Math.max(seen, await page.evaluate(() => __studio.manipulation.state.ledger.airborne > 0 ? 1 : 0));
    }
    const s = await state(), v1 = await puddle(), wet1 = await page.evaluate(() => __studio.bs.wet.drips);
    await page.screenshot({ path: 'shots/gestes-gouttes.png' });
    console.log('  coulures', wet1 - wet0, 'eau', s.condensed);
    assert.ok(wet1 > wet0, 'il y a des coulures');
    assert.ok(s.condensed > 0 && seen, 'elles tombent');
    assert.ok(v1 - v0 < wet1 - wet0, 'la flaque ne grossit qu’avec les gouttes arrivées, pas avec chaque coulure partie');
    assert.ok(Math.abs(s.ledger.error) < 1e-9, `bilan ${s.ledger.error}`);
    await page.mouse.up();
  });
  await test('au givre par défaut, des gouttes tombent quand même, et les secousses en projettent', async () => {
    await page.evaluate(() => __studio.setHandling(false));
    await page.goto(`http://localhost:${PORT}/dist/${PAGE}.html?noloop&nots&aa=off`);
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 120000 });
    await page.evaluate(() => { __studio.seek(0); __studio.controls.enableDamping = false; });
    await advance(6);
    const p = await screen('verre');
    await page.mouse.move(p.x, p.y); await page.mouse.down();
    await page.mouse.move(p.x, p.y - 90, { steps: 6 }); await advance(0.3);
    const count = () => page.evaluate(() => { const m = __studio.manipulation; return [m.state.pressure, m.fluid.splashes.length, __studio.bs.stage.puddle.volume, m.fluid.splashes.filter((d) => d.volume === 1e-6).length]; });
    let most = 0;
    for (let i = 0; i < 24; i++) { await advance(0.2); most = Math.max(most, (await count())[1]); }
    console.log('  en l’air, gouttes simultanées', most);
    assert.ok(most >= 1, 'au moins une goutte en vol');
    let thrown = 0;
    for (let i = 0; i < 20; i++) { await page.mouse.move(p.x + (i % 2 ? 90 : -90), p.y - 70); await advance(0.1); thrown = Math.max(thrown, (await count())[3]); }
    await page.screenshot({ path: 'shots/gestes-projection.png' });
    console.log('  secousses, gouttes simultanées', thrown);
    assert.ok(thrown >= 3, `${thrown} gouttelettes en vol`);
    await page.mouse.up(); await advance(1.5);
    assert.ok(Math.abs((await state()).ledger.error) < 1e-9);
    assert.equal(await page.evaluate(() => __studio.manipulation.fluid.films.some((f) => f.active)), false, 'pas de film pour quelques gouttes');
  });
  await test('un clic prend la bouteille en main : on secoue sans bouton, puis un clic sur la capsule la pose et la débouche', async () => {
    await page.evaluate(() => __studio.setHandling(false));
    await page.goto(`http://localhost:${PORT}/dist/${PAGE}.html?noloop&nots&aa=off`);
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 120000 });
    await page.evaluate(() => { __studio.seek(0); __studio.controls.enableDamping = false; });
    const p = await screen('verre');
    await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.mouse.up(); await advance(0.6);
    let s = await state();
    assert.ok(s.held && await page.evaluate(() => __studio.manipulation.inHand), 'en main, bouton relâché');
    assert.ok(s.lifted && s.offset[1] > 0.12, `hauteur ${s.offset[1]}`);
    await shake(p, 26);
    s = await state();
    console.log('  pression en main', s.pressure);
    assert.ok(s.pressure > 0.7, `pression ${s.pressure}`);
    await page.mouse.move(p.x, p.y); await advance(1.5);
    const rest = (await state()).offset;
    // Un déplacement lent ne bouge pas la bouteille : le curseur va jusqu’à la capsule.
    const c = await screen('capsule');
    for (let i = 1; i <= 30; i++) { await page.mouse.move(p.x + (c.x - p.x) * i / 30, p.y + (c.y - p.y) * i / 30); await advance(0.05); }
    await advance(0.6);
    const near = await screen('capsule');
    assert.ok(Math.hypot(near.x - c.x, near.y - c.y) < 12, 'la capsule n’a pas fui devant le curseur');
    assert.ok(Math.hypot(...(await state()).offset.map((v, i) => v - rest[i])) < 0.05);
    assert.equal((await state()).held, true);
    await page.mouse.move(near.x, near.y); await advance(0.05);
    assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y) === __studio.renderer.domElement, near), true, 'rien ne recouvre la capsule');
    await page.mouse.down(); await page.mouse.up();
    assert.equal((await state()).held, false);
    await advance(1.2);
    s = await state();
    const f = await page.evaluate(() => __studio.bs.foam.stats());
    await page.screenshot({ path: 'shots/gestes-en-main.png' });
    console.log('  jet', f.emitted);
    assert.equal(s.opened, true); assert.ok(f.popped); assert.ok(f.emitted > calm.emitted * 1.3, `${f.emitted} contre ${calm.emitted}`);
    await resetScene(); await advance(0.1);
  });
  await test('en main, un clic ailleurs repose sans déboucher, et Échap aussi', async () => {
    const p = await screen('verre');
    await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.mouse.up(); await advance(0.4);
    await page.mouse.move(p.x + 300, 60); await page.mouse.down(); await page.mouse.up(); await advance(1.2);
    let s = await state();
    assert.equal(s.held, false); assert.equal(s.opened, false); assert.ok(Math.hypot(...s.offset) < 0.01, 'hors du socle : posée sur place');
    assert.ok(await page.evaluate(() => __studio.controls.enabled));
    await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.mouse.up(); await advance(0.3);
    await page.keyboard.press('Escape'); await advance(1.2);
    s = await state();
    assert.equal(s.held, false); assert.equal(s.enabled, true, 'Échap repose d’abord');
    await resetScene(); await advance(0.1);
  });
  await test('la bouteille reste où on la pose : au glisser comme au clic, lumière et jet compris', async () => {
    const stage = () => page.evaluate(() => { const b = __studio.bs.stage.backlight; return [b.disk.position.x, b.disk.position.z, b.light.target.position.x]; });
    const p = await screen('verre');
    await page.mouse.move(p.x, p.y); await page.mouse.down();
    await page.mouse.move(p.x + 130, p.y + 40, { steps: 8 }); await advance(0.4);
    await page.mouse.up(); await advance(1.5);
    let s = await state();
    assert.equal(s.held, false);
    assert.ok(Math.hypot(s.offset[0], s.offset[2]) > 0.2, `déplacée de ${s.offset}`);
    assert.ok(Math.abs(s.offset[1]) < 0.001, 'posée sur la table');
    let b = await stage();
    assert.ok(Math.hypot(b[0] - s.offset[0], b[1] - s.offset[2]) < 0.01, 'la lumière suit');
    // Au clic : prise en main, puis clic sur un point du socle.
    const q = await screen('verre');
    await page.mouse.move(q.x, q.y); await page.mouse.down(); await page.mouse.up(); await advance(0.4);
    const before = (await state()).offset;
    const spot = await page.evaluate(async () => { const { Vector3 } = await import('three/webgpu'); const s = __studio, c = new Vector3(-0.5, s.bs.stage.socleTop, 0.3).project(s.camera), r = s.renderer.domElement.getBoundingClientRect(); return { x: r.left + (c.x + 1) * r.width / 2, y: r.top + (1 - c.y) * r.height / 2 }; });
    await page.mouse.move(spot.x, spot.y); await page.mouse.down(); await page.mouse.up();
    await advance(0.15);
    const flying = await state();
    assert.ok(flying.lifted, 'elle y va par les airs');
    await advance(1.8);
    s = await state();
    assert.ok(Math.hypot(s.offset[0] + 0.5, s.offset[2] - 0.3) < 0.02, `arrivée en ${s.offset}, partie de ${before}`);
    assert.ok(Math.abs(s.offset[1]) < 0.001);
    await page.screenshot({ path: 'shots/gestes-posee.png' });
    // Bouchon : le jet part de là où elle est.
    const c = await screen('capsule');
    await page.mouse.move(c.x, c.y); await page.mouse.down(); await page.mouse.up(); await advance(0.8);
    const jet = await page.evaluate(async () => {
      const { Vector3 } = await import('three/webgpu');
      const f = __studio.bs.foam, e = f.group.matrixWorld.elements, st = f.stats();
      return { x: e[12], z: e[14], air: st.air, popped: st.popped };
    });
    assert.ok(jet.popped && jet.air > 0);
    assert.ok(Math.hypot(jet.x + 0.5, jet.z - 0.3) < 0.03, `mousse en ${jet.x}, ${jet.z}`);
    await page.screenshot({ path: 'shots/gestes-posee-jet.png' });
    await resetScene(); await advance(0.2);
    s = await state(); b = await stage();
    assert.ok(Math.hypot(...s.offset) < 1e-6 && Math.hypot(b[0], b[1]) < 1e-6, 'tout revient au départ');
  });
  await test('la flaque laissée derrière sèche, puis la suivante naît au pied de la bouteille', async () => {
    await page.evaluate(() => { __studio.setHandling(true); __studio.bs.stage.puddle.setVolume(30); });
    const p = await screen('verre');
    await page.mouse.move(p.x, p.y); await page.mouse.down();
    await page.mouse.move(p.x + 130, p.y + 40, { steps: 8 }); await advance(0.4);
    await page.mouse.up(); await advance(5);
    const r = await page.evaluate(() => { const b = __studio.bs.stage.puddle, m = __studio.manipulation.state.offset; return { v: b.volume, c: b.centre.toArray(), m }; });
    assert.ok(Math.hypot(r.c[0] - r.m[0], r.c[1] - r.m[2]) < 0.02, `flaque en ${r.c}, bouteille en ${r.m}`);
    await resetScene(); await advance(0.1);
  });
  await test('la bouteille se reprend 2,5 s après le bouchon, sans attendre la fin de la mousse', async () => {
    await page.evaluate(() => { __studio.setHandling(true); __studio.manipulation.pressure = 1; __studio.manipulation.uncork(); });
    await advance(1);
    const p = await screen('verre');
    await page.mouse.move(p.x, p.y); await page.mouse.down();
    assert.equal((await state()).held, false, 'trop tôt');
    await page.mouse.up(); await advance(1.7);
    await page.mouse.move(p.x, p.y); await page.mouse.down();
    await page.mouse.move(p.x, p.y - 80, { steps: 5 }); await advance(0.5);
    const s = await state();
    assert.equal(s.held, true); assert.equal(s.gushing, false);
    assert.ok(s.fill < 1, `niveau ${s.fill}`);
    await page.mouse.up(); await advance(1.5);
  });
  await test('aucun gel à la première goutte, au premier ballottement ni au premier débouchage', async () => {
    await page.goto(`http://localhost:${PORT}/dist/${PAGE}.html?noloop&nots&aa=off`);
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 120000 });
    const worst = await page.evaluate(async () => {
      const s = __studio, m = s.manipulation, queue = s.renderer.backend.device.queue;
      s.seek(0); s.setHandling(true);
      const frame = async () => { const t = performance.now(); s.advance(1 / 60, 1 / 60); await queue.onSubmittedWorkDone(); return performance.now() - t; };
      await frame(); await frame();
      let peak = 0;
      m.target.y = 0.6;
      for (let i = 0; i < 90; i++) {
        if (i === 30) m.fluid.addDrip(m.fluid.outlet.clone().set(0, 1, 0), m.velocity.clone(), 8e-6);
        if (i > 45) m.target.x = 0.5 * Math.sin(i * 0.5);
        peak = Math.max(peak, await frame());
      }
      m.target.set(0, 0, 0);
      for (let i = 0; i < 90; i++) await frame();
      m.uncork();
      for (let i = 0; i < 40; i++) peak = Math.max(peak, await frame());
      return { peak, popped: s.bs.foam.isPopped };
    });
    console.log('  pire image', Math.round(worst.peak), 'ms');
    assert.ok(worst.popped);
    assert.ok(worst.peak < 700, `pire image ${worst.peak} ms`);
  });
  assert.deepEqual(errors, []);
  console.log(`${passed} tests réussis`);
} finally {
  await browser.close();
}
