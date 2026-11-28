// Après node tools/build-fruits.mjs : node tools/raspberry-ab.mjs [--forme | --details | --duvet] sur le GPU.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { initScript, launchOptions, writePNG } from './harness.mjs';

process.env.PW_GPU ??= '1';
process.env.PW_CHROMIUM ??= 'C:/Program Files/Google/Chrome/Application/chrome.exe';
process.env.PORT ??= '5384';
const out = 'shots/fruits/raspberry-ab';
mkdirSync(out, { recursive: true });

const shapeOnly = process.argv.includes('--forme');
const details = process.argv.includes('--details');
const fuzz = process.argv.includes('--duvet');
const close = details || fuzz;
const sceneLights = [
  { name: 'lateral', azimuth: -65, elevation: 26, intensity: 1.25, ambient: 0.75, backlight: 0, backAzimuth: 180 },
  { name: 'contre-jour', azimuth: 145, elevation: 34, intensity: 0.55, ambient: 0.45, backlight: 1.4, backAzimuth: 155 },
  { name: 'cavite', azimuth: -46, elevation: 48, intensity: 1.05, ambient: 0.72, backlight: 0, backAzimuth: 180,
    offset: [0.075, 0.51, 0.33], zoom: 2.40 },
];
const closeOffset = [0.095, 0.165, 0.56];
const fuzzLights = [
  { name: 'duvet-rasant', azimuth: -79, elevation: 12, intensity: 1.34, ambient: 0.48, backlight: 0, backAzimuth: 180,
    offset: closeOffset, zoom: 7.9 },
  { ...sceneLights[1], name: 'duvet-contour', offset: closeOffset, zoom: 3.85 },
  { name: 'duvet-face', azimuth: 31, elevation: 37, intensity: 1.1, ambient: 0.65, backlight: 0, backAzimuth: 180,
    offset: closeOffset, zoom: 7.9 },
];
const lights = fuzz ? fuzzLights : details ? sceneLights.slice(0, 2).map((light) => ({ ...light, name: `micro-${light.name}`,
  offset: closeOffset, zoom: 7.9 })) : sceneLights;
const variants = fuzz ? ['detail-v1', 'detail'] : details ? ['forme', 'peau', 'detail'] : shapeOnly ? ['fibres', 'forme'] : ['reference', 'direction', 'fibres', 'forme'];
const previous = { direction: 'reference', fibres: 'direction', forme: 'fibres', peau: 'forme', detail: fuzz ? 'detail-v1' : 'peau' };
const rows = {};
const frames = {};
let origin;
const server = spawn(process.execPath, ['tools/serve.mjs', '.', process.env.PORT], { stdio: 'ignore' });
let browser;

try {
  await new Promise((resolve) => setTimeout(resolve, 500));
  browser = await chromium.launch(launchOptions());
  for (const variant of variants) {
    const viewport = close ? { width: 1280, height: 560 } : { width: 960, height: 720 };
    const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/404/.test(m.text())) errors.push(m.text()); });
    await page.addInitScript(initScript);
    // La fonte Google de l'interface n'intervient pas dans le canvas. Le banc doit fonctionner hors connexion.
    await page.route('https://fonts.googleapis.com/**', (route) => route.fulfill({ contentType: 'text/css', body: '' }));
    try {
      await page.goto(`http://localhost:${process.env.PORT}/dist/studio-fruits.html?noloop&nots&objet=fruit-framboises&framboise=${variant}&gouttes=0`);
      await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 90000 });
      const info = await page.evaluate(async () => {
        const S = window.__studio, F = S.bs.object.fruit, I = S.bs.image;
        const fruit = F.group.getObjectByName('framboises');
        S.seek(4);
        fruit.geometry.computeBoundingBox();
        const center = fruit.localToWorld(fruit.geometry.boundingBox.getCenter(fruit.position.clone()));
        const keep = new Set(['framboises', 'duvet', 'microfibres'].map((name) => F.group.getObjectByName(name)));
        S.scene.traverse((o) => { if (o.isMesh && !keep.has(o)) o.visible = false; });
        S.scene.background = null;
        S.renderer.setClearColor(0x1c191b, 1);
        I.configure({ ...I.currentFlags, dof: false, lens: false });
        await I.prepare();

        const hash = async (a) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', a.array))).map((n) => n.toString(16).padStart(2, '0')).join('');
        const g = fruit.geometry.attributes;
        return {
          ...F.stats, center: center.toArray(), skin: await hash(g.position), occlusion: await hash(g.aFruit),
          bent: g.aBentNormal?.count ?? 0,
          fibres: F.group.getObjectByName('microfibres')?.geometry.index.count / 3 || 0,
        };
      });
      if (fuzz && rows['detail-v1']) {
        const before = rows['detail-v1'].info;
        assert.equal(info.skin, before.skin, 'même géométrie de peau');
        assert.equal(info.occlusion, before.occlusion, 'même occlusion scalaire');
        assert.equal(info.fibres, before.fibres * 1.5, 'augmentation de la densité des fibres');
      } else if (details && rows.forme) {
        assert.equal(info.skin, rows.forme.info.skin, 'même géométrie de peau pour les microdétails');
        assert.equal(info.occlusion, rows.forme.info.occlusion, 'même occlusion pour les microdétails');
        if (variant === 'peau') assert.equal(info.fibres, rows.forme.info.fibres);
        if (variant === 'detail') assert.ok(info.fibres > rows.forme.info.fibres);
      } else if (!details && variant === 'forme') {
        assert.notEqual(info.skin, rows.fibres.info.skin, 'nouvelle géométrie');
        assert.equal(info.fibres, rows.fibres.info.fibres, 'même nombre de microfibres');
      } else if (rows.reference) {
        assert.equal(info.skin, rows.reference.info.skin, 'même géométrie de peau');
        assert.equal(info.occlusion, rows.reference.info.occlusion, 'même occlusion scalaire');
      }
      assert.equal(info.bent > 0, variant !== 'reference');
      assert.equal(info.fibres > 0, close || variant === 'fibres' || variant === 'forme');
      rows[variant] = { info, lights: {} };
      origin ??= info.center;

      for (const light of lights) {
        if (light.name === 'cavite' && variant !== 'fibres' && variant !== 'forme') continue;
        const result = await page.evaluate(async ({ light, origin }) => {
          const S = window.__studio, F = S.bs.object.fruit, q = S.renderer.backend.device.queue;
          S.controls.target.fromArray(origin);
          S.camera.position.fromArray(light.offset ?? [0.095, 0.215, 0.56]).add(S.controls.target);
          S.camera.zoom = light.zoom ?? 2.70;
          S.camera.updateProjectionMatrix();
          S.controls.update();
          S.camera.updateMatrixWorld();
          S.bs.setLight({ azimuth: light.azimuth, elevation: light.elevation, intensity: light.intensity });
          S.bs.setAmbient(light.ambient);
          S.bs.setBacklight(light.backlight);
          F.controls.backAzimuth = light.backAzimuth;
          F.apply();

          const render = async (n) => {
            for (let i = 0; i < n; i++) { S.render(); await q.onSubmittedWorkDone(); }
          };
          await render(48);
          const frame = await window.__readCanvas();
          const batches = [];
          for (let i = 0; i < 5; i++) {
            const begin = performance.now();
            await render(24);
            batches.push((performance.now() - begin) / 24);
          }
          return { ...frame, batches };
        }, { light, origin });
        const pixels = Buffer.from(result.b64, 'base64');
        writePNG(`${out}/${light.name}-${variant}.png`, result.w, result.h, pixels);
        const before = frames[`${previous[variant]}-${light.name}`];
        let delta = null;
        if (before) {
          assert.equal(pixels.length, before.length);
          let sum = 0, changed = 0;
          for (let i = 0; i < pixels.length; i += 4) {
            const d = Math.max(Math.abs(pixels[i] - before[i]), Math.abs(pixels[i + 1] - before[i + 1]), Math.abs(pixels[i + 2] - before[i + 2]));
            sum += d;
            if (d > 4) changed++;
          }
          const size = pixels.length / 4;
          delta = { mean: sum / size, changedPct: 100 * changed / size };
          assert.ok(changed > 20, 'la variante doit affecter le rendu');
        }
        frames[`${variant}-${light.name}`] = pixels;
        const [min, , median, , max] = [...result.batches].sort((a, b) => a - b);
        rows[variant].lights[light.name] = { frameMs: median, min, max, delta };
        console.log(variant, light.name, JSON.stringify(rows[variant].lights[light.name]));
      }
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  }
  const report = fuzz ? 'mesures-duvet' : details ? 'mesures-details' : shapeOnly ? 'mesures-forme' : 'mesures';
  writeFileSync(`${out}/${report}.json`, JSON.stringify({ lights, cameraTarget: origin, variants: rows }, null, 2) + '\n');
} finally {
  await browser?.close();
  server.kill();
}
