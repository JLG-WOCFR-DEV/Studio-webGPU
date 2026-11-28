import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';

if (!process.argv.includes('--machine-available')) {
  console.log('En attente de la disponibilité de la machine : aucun navigateur ni rendu lancé.');
  process.exit(0);
}
const pilot = 'I:/03_Code/07_Clone/kerguehnnec_15-10-2026_nightly/Kerguehennec-S4-lightmap-pilot-20261101';
const out = path.resolve('shots/kerguehennec-live-' + new Date().toISOString().replace(/[:.]/g, '-'));
fs.mkdirSync(out, { recursive: true });
const report = { status: 'running', errors: [], warnings: [], scope: 'Single-room visual smoke test; no performance benchmark' };
let browser, server;
try {
  server = spawn('python', ['-u', path.join(pilot, 'tools/serve-pilot.py')], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const base = await new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => reject(Error('Server timeout')), 15000);
    server.once('error', e => { clearTimeout(timer); reject(e); });
    server.stdout.on('data', chunk => { buffer += chunk; const match = buffer.match(/http:\/\/127\.0\.0\.1:\d+/); if (match) { clearTimeout(timer); resolve(match[0]); } });
  });
  assert.equal((await (await fetch(base + '/VERSION.json')).json()).pilotId, 'library-lightmap-isolated-20261101');
  browser = await chromium.launch(launchOptions());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
  page.on('pageerror', e => report.errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') report.errors.push(m.text()); if (m.type() === 'warning') report.warnings.push(m.text()); });
  await page.goto(base + '/experiences/bibliotheque/?graphics=high&backend=webgpu', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__lightmapPilot?.ready, null, { timeout: 240000 });
  await page.evaluate(async () => {
    const p = __lightmapPilot;
    p.gpuErrors = [];
    p.renderer.backend.device.addEventListener('uncapturederror', e => p.gpuErrors.push(e.error.message));
    await p.prepare('day');
  });
  await page.getByRole('button', { name: 'Activer les lightmaps', exact: true }).click();
  await page.waitForFunction(() => ['ready', 'failed', 'stale'].includes(__lightmapPilot.vxgiBakeTrial.state.stage), null, { timeout: 240000 });
  report.baked = await page.evaluate(() => __lightmapPilot.state());
  assert.equal(report.baked.vxgi.stage, 'ready', report.baked.vxgi.error);
  assert.ok(report.baked.vxgi.receiverNames.some(name => name.startsWith('Mur_')));
  const condition = () => page.evaluate(() => {
    const s = __lightmapPilot.state();
    return { camera: s.camera, exposure: s.exposure, solar: s.solar, windows: s.windows, lighting: s.lighting.profile, completed: s.vxgi.completed };
  });
  const fixed = await condition();
  for (const label of ['before', 'after', 'before-again', 'after-again']) {
    await page.getByRole('button', { name: label.startsWith('before') ? 'Désactiver les lightmaps' : 'Activer les lightmaps', exact: true }).click();
    await page.waitForTimeout(600);
    assert.deepEqual(await condition(), fixed);
    assert.equal(await page.evaluate(() => __lightmapPilot.vxgiBakeTrial.state.intensity), label.startsWith('before') ? 0 : 1);
    await page.screenshot({ path: path.join(out, label + '.png') });
  }
  report.gpuErrors = await page.evaluate(() => __lightmapPilot.gpuErrors);
  assert.deepEqual(report.gpuErrors, []);
  assert.deepEqual(report.errors, []);
  report.status = 'passed-pending-visual-review';
} catch (e) { report.status = 'failed'; report.errors.push(e.stack); process.exitCode = 1; }
finally {
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  await browser?.close(); server?.kill();
  console.log(JSON.stringify({ status: report.status, out, errors: report.errors }));
}
