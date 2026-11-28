// Captures du banc Cornell Box 2026 (dist/cornell.html) : un PNG par moteur et par caméra, en tons linéaires (sRGB, exposition 0,25 :
// rien ne sature hors des sources), donc comparables entre eux. La comparaison avec les images de référence vient ensuite (tools/score-cornell.py).
//
//   node tools/build-cornell.mjs && node tools/serve.mjs . 5370
//   PW_GPU=1 PW_CHROMIUM="C:/Program Files/Google/Chrome/Application/chrome.exe" node tools/compare-cornell.mjs
//
// Variables : CORNELL_ENGINES, CORNELL_CAMERAS, CORNELL_SPP, CORNELL_HEIGHT, CORNELL_BOUNCES, CORNELL_LAMP, CORNELL_OUT,
// CORNELL_TIMEOUT (s, par rendu), CORNELL_SUFFIX, PORT.
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';

const PORT = process.env.PORT ?? '5370';
const ENGINES = (process.env.CORNELL_ENGINES ?? 'mutracer,three-gpu').split(',');
const CAMERAS = (process.env.CORNELL_CAMERAS ?? 'front').split(',');
const SPP = Number(process.env.CORNELL_SPP ?? 256), HEIGHT = Number(process.env.CORNELL_HEIGHT ?? 720), BOUNCES = Number(process.env.CORNELL_BOUNCES ?? 12);
const TIMEOUT = Number(process.env.CORNELL_TIMEOUT ?? 600), OUT = process.env.CORNELL_OUT ?? 'shots/cornell', SUFFIX = process.env.CORNELL_SUFFIX ?? '';
const EXPOSURE = Number(process.env.CORNELL_EXPOSURE ?? 0.25);
const LAMP = process.env.CORNELL_LAMP ? `&lampe=${process.env.CORNELL_LAMP}` : '';

fs.mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch(launchOptions());
const results = [];
const save = async (page, file) => {
  const b64 = await page.evaluate(async () => {
    const blob = await window.cornell.capture();
    if (!blob) return null;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let s = '';
    for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return btoa(s);
  });
  if (!b64) throw new Error(`capture vide : ${file}`);
  fs.writeFileSync(file, Buffer.from(b64, 'base64'));
};
for (const engine of ENGINES) {
  for (const camera of CAMERAS) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
    page.on('pageerror', (e) => console.error('page :', e.message));
    const url = `http://localhost:${PORT}/dist/cornell.html?moteur=${engine}&camera=${camera}&tons=linear&expo=${EXPOSURE}&hauteur=${HEIGHT}&spp=${SPP}&rebonds=${BOUNCES}${LAMP}`;
    await page.goto(url);
    const t0 = Date.now();
    await page.waitForFunction(() => window.cornell?.ready || window.cornell?.error, undefined, { timeout: 180_000, polling: 500 });
    const end = t0 + TIMEOUT * 1000;
    let state = null;
    while (Date.now() < end) {
      state = await page.evaluate(() => ({ samples: window.cornell.samples, status: window.cornell.status, error: window.cornell.error }));
      if (state.error || state.status === 'finished') break;
      await new Promise((r) => setTimeout(r, 500));
    }
    const seconds = (Date.now() - t0) / 1000, name = `${engine}-${camera}-${SPP}${SUFFIX}`;
    if (state?.error) { console.error(name, state.error); results.push({ engine, camera, spp: SPP, error: state.error }); await page.close(); continue; }
    const file = path.join(OUT, `${name}.png`);
    await save(page, file);
    console.log(name, `${state.samples} spp`, state.status, `${seconds.toFixed(0)} s`);
    results.push({ engine, camera, spp: state.samples, target: SPP, status: state.status, seconds, file });
    await page.close();
  }
}
await browser.close();
fs.writeFileSync(path.join(OUT, `captures${SUFFIX}.json`), JSON.stringify({ date: new Date().toISOString(), height: HEIGHT, bounces: BOUNCES, results }, null, 2));
