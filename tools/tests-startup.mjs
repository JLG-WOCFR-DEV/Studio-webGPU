// Garde-fou du démarrage du Studio : chaque panne provoquée doit donner un message, un code et une issue.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';

const browser = await chromium.launch(launchOptions());
const page = `http://localhost:${process.env.PORT ?? 5173}/dist/${process.env.STUDIO_PAGE ?? 'studio.html'}?nots`;
const results = {};
const panel = p => p.evaluate(() => {
  const status = document.getElementById('status');
  const box = status.getBoundingClientRect();
  return { hidden: status.hidden, problem: status.classList.contains('problem'), role: status.getAttribute('role'),
    text: status.innerText, code: status.querySelector('.problem-code')?.textContent ?? null,
    buttons: [...status.querySelectorAll('button')].map(b => b.textContent),
    inside: box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight };
});
const only = process.env.ONLY?.split(',');
async function scenario(name, { init, route, viewport, run }) {
  if (only && !only.includes(name)) return;
  const context = await browser.newContext({ viewport: viewport ?? { width: 1100, height: 750 } });
  const tab = await context.newPage();
  if (init) await tab.addInitScript(init);
  if (route) await tab.route(route, r => r.abort());
  await tab.goto(page, { waitUntil: 'domcontentloaded' });
  results[name] = await run(tab);
  await tab.screenshot({ path: `shots/startup-${name}.png` });
  await context.close();
  console.log(name, JSON.stringify(results[name]).slice(0, 240));
}
const problem = (tab, timeout = 30000) => tab.waitForSelector('#status.problem', { timeout });
const ready = tab => tab.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 180000 });

try {
  await scenario('normal', { run: async tab => {
    await ready(tab);
    const state = await panel(tab);
    assert.equal(state.hidden, true); assert.equal(state.problem, false);
    return state;
  } });

  await scenario('sans-webgpu', { viewport: { width: 390, height: 844 }, init: () => { delete Navigator.prototype.gpu; }, run: async tab => {
    await problem(tab);
    const state = await panel(tab);
    assert.equal(state.code, 'Code R01'); assert.match(state.text, /Safari 26/); assert.equal(state.role, 'alert');
    assert.equal(state.inside, true, 'Le message doit tenir dans un écran de téléphone.');
    assert.ok(!state.buttons.includes('Réessayer'), 'Recharger ne changerait rien.');
    return state;
  } });

  await scenario('sans-adaptateur', { init: () => { navigator.gpu.requestAdapter = async () => null; }, run: async tab => {
    await problem(tab);
    const state = await panel(tab);
    assert.equal(state.code, 'Code R01'); assert.match(state.text, /accélération matérielle/);
    return state;
  } });

  await scenario('moteur-absent', { route: '**/build/three.webgpu.js', run: async tab => {
    await problem(tab);
    const state = await panel(tab);
    assert.equal(state.code, 'Code R02'); assert.ok(state.buttons.includes('Réessayer'));
    return state;
  } });

  await scenario('erreur-preparation', { init: () => {
    GPUQueue.prototype.onSubmittedWorkDone = () => Promise.reject(new Error('Panne simulée'));
  }, run: async tab => {
    await problem(tab, 120000);
    const state = await panel(tab);
    assert.equal(state.code, 'Code R00');
    await tab.getByRole('button', { name: 'Réessayer sans reflets d’écran' }).click();
    await tab.waitForURL(/nossr/);
    return state;
  } });

  await scenario('pipeline-bloque', { init: () => {
    GPUDevice.prototype.createRenderPipelineAsync = () => new Promise(() => {});
  }, run: async tab => {
    await problem(tab, 90000);
    const state = await panel(tab);
    assert.equal(state.code, 'Code R03'); assert.ok(state.buttons.includes('Patienter'));
    await tab.getByRole('button', { name: 'Patienter' }).click();
    const waiting = await panel(tab);
    assert.equal(waiting.problem, false); assert.equal(waiting.hidden, false); assert.match(waiting.text, /…/);
    return { state, waiting };
  } });

  await scenario('gpu-perdu', { run: async tab => {
    await ready(tab);
    // Vrai plantage du processus GPU : device.destroy() donne la raison « destroyed », que three ignore.
    const cdp = await browser.newBrowserCDPSession();
    await cdp.send('Browser.crashGpuProcess').catch(() => {});
    await problem(tab);
    const state = await panel(tab);
    assert.equal(state.code, 'Code R05'); assert.equal(state.hidden, false);
    await tab.getByRole('button', { name: 'Réessayer', exact: true }).waitFor();
    return state;
  } });
  console.log('PASS : démarrage du Studio, message et issue pour chaque panne provoquée.');
} finally {
  fs.writeFileSync('shots/startup-results.json', JSON.stringify(results, null, 2));
  await browser.close();
}
