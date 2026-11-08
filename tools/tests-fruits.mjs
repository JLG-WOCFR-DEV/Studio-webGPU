// Démonstration des fruits (diffusion sous la surface) sur la page isolée dist/studio-fruits.html (tools/build-fruits.mjs).
// Sur le vrai GPU : node tools/build-fruits.mjs && node tools/tests-fruits.mjs   (serveur propre, port 5380 par défaut)
// Variables : PORT, PW_CHROMIUM (Chrome installé : DXC), SKIP_PT=1 (sans le lancer de rayons, F6).
process.env.PW_GPU ??= '1';
process.env.PW_CHROMIUM ??= 'C:/Program Files/Google/Chrome/Application/chrome.exe';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
import { launchOptions, initScript } from './harness.mjs';

const PORT = process.env.PORT ?? '5380';
const server = spawn(process.execPath, ['tools/serve.mjs', '.', PORT], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 500));
const browser = await chromium.launch(launchOptions());
const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
await page.addInitScript(initScript);
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/404/.test(m.text())) errors.push(m.text()); });
let passed = 0;
const test = async (name, fn) => { const t0 = Date.now(); await fn(); passed++; console.log(`ok ${passed} - ${name} (${((Date.now() - t0) / 1000).toFixed(1)} s)`); };
const load = async (object, extra = '') => {
  errors.length = 0;
  await page.goto(`http://localhost:${PORT}/dist/studio-fruits.html?noloop&nots&objet=${object}${extra}`);
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 180000 });
};
/** Rend `n` images (la TRAA converge) et renvoie la luminance moyenne et un échantillon de pixels. */
const frame = (n = 24) => page.evaluate(async (n) => {
  const S = window.__studio, q = S.renderer.backend.device.queue;
  for (let i = 0; i < n; i++) { S.render(); await q.onSubmittedWorkDone(); }
  const { b64 } = await window.__readCanvas();
  const raw = atob(b64), px = [];
  for (let i = 0; i < raw.length; i += 4 * 7) px.push(0.2126 * raw.charCodeAt(i) + 0.7152 * raw.charCodeAt(i + 1) + 0.0722 * raw.charCodeAt(i + 2));
  return px;
}, n);
const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
const changed = (a, b) => a.filter((v, i) => Math.abs(v - b[i]) > 4).length / a.length;

try {
  await test('F1 profil de Burley : CDF inverse, normalisation, transmission', async () => {
    await load('fruit-groseilles');
    const r = await page.evaluate(() => {
      const B = window.__studio.burley;
      const roundTrip = Math.max(...[0.05, 0.3, 0.5, 0.9, 0.99].map((u) => Math.abs(B.cdf(B.inverseCdf(u), 1) - u)));
      // ∫ R(r) 2πr dr sur [0, 60 d] (pas de 1e-3 d) : 1 pour A = 1.
      let integral = 0;
      for (let x = 5e-4; x < 60; x += 1e-3) integral += B.profile(x, 1) * 2 * Math.PI * x * 1e-3;
      return { roundTrip, integral, t0: B.transmittance(0, 1, 0.8), mono: B.transmittance(1, 1, 1) > B.transmittance(2, 1, 1) };
    });
    assert.ok(r.roundTrip < 1e-9, `CDF⁻¹ : écart ${r.roundTrip}`);
    assert.ok(Math.abs(r.integral - 1) < 2e-3, `intégrale du profil ${r.integral}`);
    assert.ok(Math.abs(r.t0 - 0.8) < 1e-12, `T(0) = A, lu ${r.t0}`);
    assert.ok(r.mono, 'transmission décroissante');
  });

  for (const object of ['fruit-nature-morte', 'fruit-raisin-blanc', 'fruit-raisin-noir', 'fruit-raisin-rose', 'fruit-framboises', 'fruit-groseilles', 'fruit-agrumes', 'fruit-physalis', 'fruit-maquereau', 'fruit-scans']) {
    await test(`F2 ${object} : chargé sans erreur, étage de diffusion actif, image non plate`, async () => {
      await load(object);
      const info = await page.evaluate(() => {
        const S = window.__studio, F = S.bs.object?.fruit;
        const meshes = [];
        F?.group.traverse((o) => { if (o.isMesh) meshes.push(o.name); });
        return { fruit: !!F, stage: !!S.bs.image.subsurface, meshes, glass: S.bs.glassMesh.visible, panel: !document.getElementById('g-fruit').hidden, tri: F?.stats.triangles };
      });
      assert.ok(info.fruit && info.stage, JSON.stringify(info));
      assert.ok(info.panel, 'panneau des fruits caché');
      assert.equal(info.glass, false, 'le verre de la scène doit être caché');
      assert.ok(info.meshes.includes('planche') && info.meshes.length >= 2, `maillages : ${info.meshes}`);
      const px = await frame();
      const m = mean(px), sd = Math.sqrt(mean(px.map((v) => (v - m) ** 2)));
      assert.ok(m > 8 && sd > 8, `image plate ou noire : moyenne ${m.toFixed(1)}, écart type ${sd.toFixed(1)}`);
      assert.deepEqual(errors, []);
    });
  }

  await test('F3 interrupteur : la diffusion change l’image (raisin blanc en contre-jour)', async () => {
    await load('fruit-raisin-blanc');
    const on = await frame();
    await page.locator('#c-fruit-enabled').evaluate((el) => { el.checked = false; el.dispatchEvent(new Event('change')); });
    const off = await frame();
    assert.ok(new URL(page.url()).searchParams.get('sss') === '0', 'état absent de l’adresse');
    const share = changed(on, off);
    assert.ok(share > 0.15, `pixels changés ${share.toFixed(3)}`);
    assert.ok(mean(on) > mean(off), 'la lumière transmise doit éclaircir');
  });

  await test('F7 texture après diffusion : le détail des scans survit au flou (pores, points de la pomme)', async () => {
    // Écart moyen entre pixels voisins dans des cadres posés sur le citron, le litchi, la pomme et le citron vert (vue par
    // défaut, 960 × 540). Mesuré : 0,69 quand le flou portait la couleur, 0,83 avec la texture après diffusion.
    const detail = () => page.evaluate(async () => {
      const S = window.__studio, q = S.renderer.backend.device.queue;
      for (let i = 0; i < 24; i++) { S.render(); await q.onSubmittedWorkDone(); }
      const { w, b64 } = await window.__readCanvas();
      const raw = atob(b64), L = (x, y) => { const k = (y * w + x) * 4; return 0.2126 * raw.charCodeAt(k) + 0.7152 * raw.charCodeAt(k + 1) + 0.0722 * raw.charCodeAt(k + 2); };
      let s = 0, n = 0;
      for (const [x0, y0, x1, y1] of [[180, 95, 290, 200], [285, 180, 365, 265], [320, 60, 490, 200], [400, 165, 520, 280]]) {
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { s += Math.abs(L(x + 1, y) - L(x, y)); n++; }
      }
      return s / n;
    });
    await load('fruit-scans');
    const on = await detail();
    await page.locator('#c-fruit-enabled').evaluate((el) => { el.checked = false; el.dispatchEvent(new Event('change')); });
    const ratio = on / await detail();
    assert.ok(ratio > 0.77, `détail gardé ${ratio.toFixed(3)}`);
  });

  await test('F4 curseurs : rayon et contre-jour sont des uniforms, gardés dans l’adresse', async () => {
    await load('fruit-raisin-noir', '&sssr=2&cj=5');
    const C = await page.evaluate(() => window.__studio.bs.object.fruit.controls);
    assert.equal(C.diffusion, 2);
    assert.equal(C.backlight, 5);
    const before = await frame();
    await page.locator('#c-fruit-backlight').evaluate((el) => { el.value = '0'; el.dispatchEvent(new Event('input')); });
    const after = await frame();
    assert.ok(changed(before, after) > 0.02, 'le contre-jour doit compter');
    assert.equal(new URL(page.url()).searchParams.get('cj'), '0');
    assert.equal(await page.evaluate(() => window.__studio.bs.object.fruit.back.intensity), 0);
  });

  await test('F5 occlusion par sommet calculée, entre 0 et 1, plus sombre dans la grappe', async () => {
    await load('fruit-raisin-blanc');
    const r = await page.evaluate(() => {
      const g = window.__studio.bs.object.fruit.group.getObjectByName('raisin-blanc').geometry.getAttribute('aFruit');
      let lo = 1, hi = 0, sum = 0;
      for (let i = 0; i < g.count; i++) { const v = g.getY(i); lo = Math.min(lo, v); hi = Math.max(hi, v); sum += v; }
      return { lo, hi, mean: sum / g.count };
    });
    assert.ok(r.lo >= 0 && r.hi <= 1 && r.lo < 0.4 && r.hi > 0.9, JSON.stringify(r));
  });

  if (!process.env.SKIP_PT) await test('F6 lancer de rayons : profils convertis en diffusion OpenPBR, échantillons sans erreur', async () => {
    await load('fruit-framboises');
    const r = await page.evaluate(async () => {
      const S = window.__studio, p = S.selectRenderer('mutracer');
      await new Promise((res) => setTimeout(res, 0));
      await p;
      const pt = S.pt;
      pt.maxSamples = 8;
      const t0 = performance.now();
      while (!(pt.samples >= 8 && pt.status === 'finished') && !pt.error && performance.now() - t0 < 240000) await new Promise((res) => setTimeout(res, 200));
      return { samples: pt.samples, error: pt.error, status: pt.status };
    });
    assert.equal(r.error, null);
    assert.ok(r.samples >= 8, JSON.stringify(r));
  });
  console.log(`${passed} tests réussis`);
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
  server.kill();
}
