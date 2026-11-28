import fs from 'node:fs';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';

const browser = await chromium.launch(launchOptions());
const errors = [];
const raking = process.argv.includes('--raking');
const prefix = raking ? 'chaux-raking-comparison' : 'chaux-comparison';
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 750 }, deviceScaleFactor: 1 });
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && !m.location().url.endsWith('/favicon.ico')) errors.push(m.text()); });
  await page.goto(`http://127.0.0.1:${process.env.PORT ?? 5186}/dist/studio.html?decor=chaux&renderer=lightmap&noloop&nots`);
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 180000 });
  if (raking) await page.evaluate(async () => {
    const s = __studio;
    s.bs.setLight({ azimuth: -65, elevation: 12, intensity: 1.5, warmth: 0 });
    s.scene.environmentIntensity = 0.04;
    s.bs.stage.rectLights.forEach(light => { light.intensity = 0; });
    s.bs.setBacklight(0);
    await s.lightmap.rebake();
  });
  const state = await page.evaluate(() => {
    const s = __studio;
    if (!s.lightmap.ready || s.lightmap.error) throw new Error(s.lightmap.label);
    return { camera: s.camera.position.toArray(), target: s.controls.target.toArray(), light: s.bs.getLight(),
      quality: s.lightmap.quality, exposure: s.renderer.toneMappingExposure, stats: s.lightmap.stats,
      caustics: s.bs.caustics.enabled, source: location.href };
  });
  state.fill = await page.evaluate(() => ({ ambient: __studio.scene.environmentIntensity,
    areaLights: __studio.bs.stage.rectLights.map(l => l.intensity), backlight: __studio.bs.stage.backlight.light.intensity,
    glassReflections: __studio.bs.glass.envMapIntensity }));
  for (const [name, gain] of [['before', 0], ['after', 1]]) {
    await page.evaluate(async value => {
      const s = __studio; s.lightmap.setGain(value);
      // Même scène immobile ; laisser converger les mêmes effets temporels pour chaque vue.
      for (let i = 0; i < 64; i++) { s.render(); await s.renderer.backend.device.queue.onSubmittedWorkDone(); }
    }, gain);
    await page.screenshot({ path: `shots/${prefix}-${name}.jpg`, type: 'jpeg', quality: 92 });
    const current = await page.evaluate(() => ({ camera: __studio.camera.position.toArray(), light: __studio.bs.getLight(), exposure: __studio.renderer.toneMappingExposure }));
    if (JSON.stringify(current.camera) !== JSON.stringify(state.camera) || JSON.stringify(current.light) !== JSON.stringify(state.light) || current.exposure !== state.exposure) throw new Error('Les conditions de capture ont changé.');
    const fill = await page.evaluate(() => ({ ambient: __studio.scene.environmentIntensity,
      areaLights: __studio.bs.stage.rectLights.map(l => l.intensity), backlight: __studio.bs.stage.backlight.light.intensity,
      glassReflections: __studio.bs.glass.envMapIntensity }));
    if (JSON.stringify(fill) !== JSON.stringify(state.fill)) throw new Error('Les éclairages secondaires ont changé.');
  }
  if (errors.length) throw new Error(errors.join('\n'));
  fs.writeFileSync(`shots/${prefix}.json`, JSON.stringify({ ...state, errors, comparison: 'Contribution Lightmap 0 / 1 ; caméra, éclairage, exposition et simulation identiques.' }, null, 2));
  console.log(JSON.stringify({ quality: state.quality, caustics: state.caustics, errors, captures: ['before', 'after'] }));
} finally { await browser.close(); }
