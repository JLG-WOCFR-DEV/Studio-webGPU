// Moteur « Three GPU » du Studio (src/studio/threeGpuTracer.ts) : sélection depuis le panneau, relais avec Mutracer et le
// temps réel, réactions aux réglages, export, nettoyage de la scène. Exige un vrai GPU :
//   PW_GPU=1 PW_CHROMIUM=<chrome.exe> PORT=5360 node tools/tests-three-gpu.mjs     (page : PAGE=studio-pt par défaut)
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';

const PORT = process.env.PORT ?? '5360', PAGE = process.env.PAGE ?? 'studio-pt';
const browser = await chromium.launch(launchOptions());
const page = await browser.newPage({ viewport: { width: 960, height: 544 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/404/.test(m.text())) errors.push(m.text()); });
let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log(`ok ${passed} - ${name}`); };
const settled = (fn, arg, timeout = 90000) => page.waitForFunction(fn, arg, { timeout, polling: 100 });
const state = () => page.evaluate(() => {
  const s = window.__studio, pt = s.pt;
  return { active: pt.active, status: pt.status, samples: pt.samples, error: pt.error, canvases: document.querySelectorAll('.pt-canvas').length,
    meshes: s.bs.glassMesh.children.filter((c) => c.name.startsWith('pt-')).length, boxes: s.bs.stage.group.children.filter((c) => c.name === 'pt-boite').length };
});

await page.goto(`http://localhost:${PORT}/dist/${PAGE}.html?noloop&nots&aa=off&modele=c9`);
await page.waitForFunction(() => document.documentElement.dataset.ready, null, { timeout: 120000 });

try {
  await test('le panneau propose Three GPU', async () => {
    const label = await page.evaluate(() => [...document.querySelectorAll('[role="radio"]')].some((b) => b.textContent.trim() === 'Three GPU'));
    assert.ok(label);
  });
  await test('le bouton du panneau lance le calcul', async () => {
    await page.evaluate(() => { [...document.querySelectorAll('[role="radio"]')].find((b) => b.textContent.trim() === 'Three GPU').click(); });
    await settled(() => window.__studio.pt.active && window.__studio.pt.samples > 0);
    const s = await state();
    assert.equal(s.error, null);
    assert.equal(s.canvases, 1);
    assert.ok(s.meshes >= 3, `maillages de rendu : ${s.meshes}`);
  });
  await test('la géométrie de la scène temps réel reste intacte', async () => {
    const leaked = await page.evaluate(() => { const out = []; window.__studio.scene.traverse((o) => { if (o.isMesh && !o.name.startsWith('pt-') && o.geometry.boundsTree) out.push(o.name); }); return out; });
    assert.deepEqual(leaked, []);
  });
  await test('sous un vernis de même indice, la base du socle ne reflète plus rien (comme Mutracer)', async () => {
    const r = await page.evaluate(() => {
      const s = window.__studio, source = s.bs.stage.socle.material, proxy = s.pt.session.engine.scene.getObjectByName('socle').material;
      return { clearcoat: source.clearcoat, ior: source.ior, proxy: proxy.specularIntensity, source: source.specularIntensity };
    });
    assert.equal(r.clearcoat, 1); assert.equal(r.ior, 1.5);
    assert.equal(r.proxy, 0);
    assert.equal(r.source, 1, 'le temps réel garde son réglage');
  });
  await test('un changement de niveau du liquide relance le calcul', async () => {
    await page.evaluate(() => {
      const s = window.__studio;
      window.__scene = s.pt.session.engine.scene;
      s.bs.glass.glass.medium.fillHeight.value -= 0.08;
    });
    await settled(() => window.__studio.pt.session.engine.scene !== window.__scene && window.__studio.pt.samples > 0);
  });
  await test('un changement de lumière relance le calcul', async () => {
    await page.evaluate(() => { const s = window.__studio; window.__scene = s.pt.session.engine.scene; s.scene.environmentIntensity *= 0.5; });
    await settled(() => window.__studio.pt.session.engine.scene !== window.__scene && window.__studio.pt.samples > 0);
  });
  await test('la cible atteinte termine le calcul', async () => {
    await page.evaluate(() => { const s = window.__studio; s.pt.denoise = false; s.pt.maxSamples = 8; s.camera.position.x += 1e-4; s.camera.updateMatrixWorld(); });
    await settled(() => window.__studio.pt.status === 'finished');
  });
  await test('la capture donne une image non vide', async () => {
    const size = await page.evaluate(async () => (await window.__studio.pt.capture())?.size ?? 0);
    assert.ok(size > 10000, `taille ${size}`);
  });
  await test('le débruitage OIDN se termine', async () => {
    await page.evaluate(() => { const s = window.__studio; s.pt.denoise = true; s.pt.maxSamples = 12; s.camera.position.x += 1e-4; s.camera.updateMatrixWorld(); });
    await settled(() => window.__studio.pt.status === 'finished' && window.__studio.pt.samples >= 12);
  });
  await test('le relais vers Mutracer nettoie Three GPU', async () => {
    await page.evaluate(() => window.__studio.selectRenderer('mutracer'));
    await settled(() => window.__studio.pt.active && window.__studio.pt.samples > 0);
    const s = await state();
    assert.equal(s.error, null);
    assert.equal(s.canvases, 1);
  });
  await test('le retour à Three GPU fonctionne', async () => {
    await page.evaluate(() => window.__studio.selectRenderer('three-gpu'));
    await settled(() => window.__studio.pt.active && window.__studio.pt.samples > 0 && document.querySelectorAll('.pt-canvas').length === 1);
  });
  await test('le retour au temps réel retire tout ce qui a été ajouté', async () => {
    await page.evaluate(() => window.__studio.selectRenderer('temps-reel'));
    const s = await state();
    assert.equal(s.active, false);
    assert.equal(s.canvases, 0);
    assert.equal(s.meshes, 0);
    assert.equal(s.boxes, 0);
  });
  assert.deepEqual(errors, []);
  console.log(`${passed} tests réussis`);
} finally {
  await browser.close();
}
