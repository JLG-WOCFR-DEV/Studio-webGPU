// Essai rapide de pages Studio : prêtes, sans erreur (console, page, WebGPU non capturée), durée de démarrage, capture.
// Usage (serveur déjà lancé) : PORT=5394 PW_GPU=1 PW_CHROMIUM=<chrome.exe> node tools/smoke-studio.mjs [page?requête]…
// Sans argument : bouteille, satin, satin rose, lunettes, fruits. Captures dans shots/smoke/.
import fs from 'node:fs';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';

const port = process.env.PORT ?? '5173';
// SMOKE_PAGES="a|b" : pages séparées par « | » (un « & » en argument passe mal par le relais cmd de node sous Windows).
const pages = process.env.SMOKE_PAGES ? process.env.SMOKE_PAGES.split('|') : process.argv.slice(2);
if (!pages.length) pages.push('studio.html?noloop', 'studio.html?noloop&decor=soie', 'studio.html?noloop&decor=satinrose',
  'studio.html?noloop&objet=maui-hookipa', 'studio.html?noloop&objet=fruit-scans');
fs.mkdirSync('shots/smoke', { recursive: true });
const browser = await chromium.launch(launchOptions());
let failed = 0;
try {
  for (const p of pages) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    const errors = [], requests = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if ((m.type() === 'error' && !/Failed to load resource/.test(m.text())) || /WebGPU|GPUValidation/i.test(m.text())) errors.push(m.text()); });
    page.on('request', (r) => { if (!r.url().startsWith(`http://localhost:${port}`) && !r.url().startsWith(`http://127.0.0.1:${port}`) && !r.url().startsWith('data:')) requests.push(r.url()); });
    page.on('response', (r) => { if (r.status() >= 400 && !r.url().endsWith('/favicon.ico')) errors.push(`${r.status()} ${r.url()}`); });
    const t0 = Date.now();
    await page.goto(`http://127.0.0.1:${port}/dist/${p}`);
    let ready = true;
    try { await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 240000 }); }
    catch { ready = false; }
    const ms = Date.now() - t0;
    await page.waitForTimeout(500);
    const name = p.replace(/[^a-z0-9]+/gi, '_').slice(0, 80);
    await page.screenshot({ path: `shots/smoke/${name}.png` });
    const fonts = await page.evaluate(() => [...document.fonts].filter((f) => f.status === 'loaded').map((f) => `${f.family} ${f.weight}`));
    const ok = ready && errors.length === 0;
    if (!ok) failed++;
    console.log(`${ok ? 'OK  ' : 'ÉCHEC'} ${p} : ${ready ? `prête en ${(ms / 1000).toFixed(1)} s` : 'jamais prête'}, ${errors.length} erreur(s), polices ${[...new Set(fonts)].join(', ') || 'aucune'}${requests.length ? `, requêtes externes : ${[...new Set(requests.map((u) => new URL(u).host))].join(', ')}` : ''}`);
    for (const e of errors.slice(0, 8)) console.log('     ', e.slice(0, 300));
    await page.close();
  }
} finally { await browser.close(); }
process.exitCode = failed ? 1 : 0;
