// Banc de l'étage `sdfgi` (src/gi/sdfGI.ts) sur le vrai GPU (Chrome installé, DXC) : erreurs console et WebGPU, temps de
// cuisson, mémoire, coût des sondes, temps d'image (statique, orbite, objet tournant) et captures comparées à la
// lightmap et à la SSGI. Page isolée : `node tools/build-sdfgi.mjs`, serveur `node tools/serve.mjs . 5393`.
//   node tools/sdfgi-bench.mjs smoke [decor|objet=…]     — une page ?sdfgi=1, erreurs, cuisson, capture
//   node tools/sdfgi-bench.mjs full                       — studio, chaux, fruits : base / SSGI / lightmap / SDF
// Sorties : bench/sdfgi/ (PNG, results.json). Variables : PORT (5393), OUT.
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const PORT = Number(process.env.PORT ?? 5393);
const OUT = process.env.OUT ?? 'bench/sdfgi';
const W = 1280, H = 720;
fs.mkdirSync(OUT, { recursive: true });
const mode = process.argv[2] ?? 'smoke';

const browser = await chromium.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true,
  args: ['--enable-unsafe-webgpu', '--enable-gpu'],
});

async function open(query) {
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    const t = m.text();
    if ((m.type() === 'error' || /WebGPU|GPUValidation|Invalid|sdfgi/.test(t)) && !/favicon|404/.test(t)) errors.push(`${m.type()}: ${t.slice(0, 500)}`);
  });
  await page.goto(`http://127.0.0.1:${PORT}/dist/studio-sdfgi.html?noloop&nots&givre=0${query}`);
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 180000 });
  await page.evaluate(() => {
    const S = window.__studio;
    window.__gpuErrors = [];
    S.renderer.backend.device.addEventListener('uncapturederror', (e) => window.__gpuErrors.push(e.error.message));
    S.controls.enableDamping = false;
    document.body.classList.add('clean');
    const st = document.createElement('style');
    st.textContent = '#unclean,.pages-nav{display:none!important}';
    document.head.appendChild(st);
  });
  return { page, errors };
}

/** Rend jusqu'à ce que le pipeline soit compilé et que l'étage sdfgi (s'il est actif) ait cuit. */
async function settle(page, { lightmap = false } = {}) {
  return page.evaluate(async ({ lightmap }) => {
    const S = window.__studio, q = S.renderer.backend.device.queue;
    const t0 = performance.now();
    if (lightmap) await S.selectRenderer('lightmap');
    for (let i = 0; i < 2400; i++) {
      S.render();
      await q.onSubmittedWorkDone();
      const img = S.bs.image, g = img.sdfgi;
      const sdfOk = !img.sdfgiActive || (g && (g.stats.state === 'convergé' || g.stats.state === 'erreur'));
      const lmOk = !lightmap || (S.lightmap.ready && !S.lightmap.busy);
      if (img.ready && sdfOk && lmOk && i > 8) break;
      if (i % 4 === 0) await new Promise((r) => setTimeout(r, 0));
    }
    return { ms: performance.now() - t0, stats: S.bs.image.sdfgi ? { ...S.bs.image.sdfgi.stats } : null, lightmap: lightmap ? S.lightmap.label : null };
  }, { lightmap });
}

/** Temps moyen d'une image (ms), par lots, attente de la file : statique, ou caméra en orbite. */
async function frameTime(page, { orbit = false, turn = false, batches = 5, size = 24 } = {}) {
  return page.evaluate(async ({ orbit, turn, batches, size }) => {
    const S = window.__studio, q = S.renderer.backend.device.queue;
    const base = S.camera.position.clone(), tgt = S.controls.target.clone();
    const r = Math.hypot(base.x - tgt.x, base.z - tgt.z), a0 = Math.atan2(base.x - tgt.x, base.z - tgt.z);
    let k = 0;
    const step = () => {
      if (orbit) { const a = a0 + (k++) * 0.02; S.camera.position.set(tgt.x + Math.sin(a) * r, base.y, tgt.z + Math.cos(a) * r); S.controls.update(); }
      if (turn) { S.bs.root.rotation.y += 0.02; S.bs.stage.socle.rotation.y += 0.02; }
      S.render();
    };
    for (let i = 0; i < 24; i++) step();
    await q.onSubmittedWorkDone();
    const times = [];
    for (let b = 0; b < batches; b++) {
      const t0 = performance.now();
      for (let i = 0; i < size; i++) step();
      await q.onSubmittedWorkDone();
      times.push((performance.now() - t0) / size);
    }
    times.sort((x, y) => x - y);
    S.camera.position.copy(base); S.controls.update();
    const g = S.bs.image.sdfgi;
    return { median: +times[Math.floor(times.length / 2)].toFixed(3), all: times.map((t) => +t.toFixed(3)), sdfState: g?.stats.state ?? null };
  }, { orbit, turn, batches, size });
}

async function shot(page, file) {
  await page.evaluate(async () => {
    const S = window.__studio;
    for (let i = 0; i < 3; i++) S.render();
    await new Promise((r) => requestAnimationFrame(() => { S.render(); r(); }));
    await S.renderer.backend.device.queue.onSubmittedWorkDone();
  });
  const p = path.resolve(OUT, file);
  await page.screenshot({ path: p });
  return p;
}

async function gpuErrors(page) { return page.evaluate(() => window.__gpuErrors.slice(0, 8)); }

const results = {};
try {
  if (mode === 'errors') {
    // Erreurs d'une page quelconque (référence sans l'étage, par exemple) : node tools/sdfgi-bench.mjs errors "objet=fruit-scans&gi=0"
    const { page, errors } = await open(`&${process.env.Q ?? process.argv[3] ?? ''}`);
    await settle(page);
    console.log('gpu', JSON.stringify(await gpuErrors(page)));
    console.log('errors', errors.length, JSON.stringify(errors.slice(0, 2)));
  }
  if (mode === 'full') {
    const scenes = (process.env.SCENES ?? 'studio,chaux,fruits').split(',');
    const query = { studio: 'decor=studio', chaux: 'decor=chaux', fruits: 'objet=fruit-scans' };
    for (const name of scenes) {
      const r = results[name] = {};
      const { page, errors } = await open(`&${query[name]}&gi=0`);
      const configure = (patch) => page.evaluate(async (patch) => {
        const img = window.__studio.bs.image;
        if ('sdfgi' in patch) img.setSdfGI(patch.sdfgi);
        const f = { ...img.currentFlags };
        if ('gi' in patch) f.gi = patch.gi;
        img.configure(f);
        await img.prepare();
      }, patch);
      // Préchauffage long : l'état de la page (buée, captures du socle) évolue pendant les premières centaines d'images.
      await page.evaluate(async () => { const S = window.__studio; for (let i = 0; i < 300; i++) S.render(); await S.renderer.backend.device.queue.onSubmittedWorkDone(); });
      await settle(page);
      const ft = { batches: 7, size: 48 };
      await configure({ gi: true }); await settle(page);
      r.ssgi = { static: await frameTime(page, ft), orbit: await frameTime(page, { ...ft, orbit: true }), shot: await shot(page, `${name}-2-ssgi.png`) };
      await configure({ gi: false, sdfgi: true });
      const s = await settle(page);
      r.sdfgi = {
        bake: s.stats, static: await frameTime(page, ft), orbit: await frameTime(page, { ...ft, orbit: true }),
        shot: await shot(page, `${name}-3-sdfgi.png`),
      };
      // Même instant, étage à zéro : la « base » comparable (la page évolue entre deux reconfigurations).
      await page.evaluate(() => { window.__studio.bs.image.sdfgi.intensity.value = 0; });
      r.sdfgi.shotZero = await shot(page, `${name}-1-base.png`);
      await page.evaluate(() => { const g = window.__studio.bs.image.sdfgi; g.intensity.value = 1; g.aoStrength.value = 1; });
      r.sdfgi.shotAO = await shot(page, `${name}-4-sdfgi-ao.png`);
      await page.evaluate(() => { const g = window.__studio.bs.image.sdfgi; g.aoStrength.value = 0; g.intensity.value = 6; });
      r.sdfgi.shotX6 = await shot(page, `${name}-5-sdfgi-x6.png`);
      await page.evaluate(() => { window.__studio.bs.image.sdfgi.intensity.value = 1; });
      await page.evaluate(() => { window.__studio.bs.image.sdfgi.includeRectLights = false; });
      await settle(page);
      r.sdfgi.shotNoRect = await shot(page, `${name}-7-sdfgi-sans-boites.png`);
      await page.evaluate(() => { window.__studio.bs.image.sdfgi.includeRectLights = true; });
      await settle(page);
      r.sdfgi.probeFrameMs = await page.evaluate(() => window.__studio.bs.image.sdfgi.measure(32));
      r.sdfgi.probeFrameDirectMs = await page.evaluate(() => window.__studio.bs.image.sdfgi.measure(16, true));
      await settle(page);
      // Plateau tournant (objet + socle) : sondes retracées à chaque image ; on remet ensuite la rotation d'origine.
      const rot = await page.evaluate(() => [window.__studio.bs.root.rotation.y, window.__studio.bs.stage.socle.rotation.y]);
      r.sdfgi.turn = await frameTime(page, { ...ft, turn: true });
      await page.evaluate(([a, b]) => { window.__studio.bs.root.rotation.y = a; window.__studio.bs.stage.socle.rotation.y = b; }, rot);
      const t1 = Date.now();
      await settle(page);
      r.sdfgi.afterTurn = { state: await page.evaluate(() => window.__studio.bs.image.sdfgi.stats.state), wallMs: Date.now() - t1,
        bakes: await page.evaluate(() => window.__studio.bs.image.sdfgi.stats.bakes) };
      await configure({ sdfgi: false }); await settle(page);
      r.base = { static: await frameTime(page, ft), orbit: await frameTime(page, { ...ft, orbit: true }), shot: await shot(page, `${name}-0-base-off.png`) };
      const t0 = Date.now();
      const lm = await settle(page, { lightmap: true });
      r.lightmap = { label: lm.lightmap, wallMs: Date.now() - t0, static: await frameTime(page, ft), orbit: await frameTime(page, { ...ft, orbit: true }), shot: await shot(page, `${name}-6-lightmap.png`) };
      r.gpuErrors = await gpuErrors(page);
      r.consoleErrors = errors;
      console.log(name, JSON.stringify({ base: r.base.static.median, ssgi: r.ssgi.static.median, sdf: r.sdfgi.static.median, sdfOrbit: r.sdfgi.orbit.median,
        sdfTurn: r.sdfgi.turn.median, probe: r.sdfgi.probeFrameMs, lm: r.lightmap.static.median, lmLabel: r.lightmap.label, bake: r.sdfgi.bake?.bakeMs, errs: errors.length + r.gpuErrors.length }));
      await page.close();
    }
  }
  if (mode === 'ab') {
    // Coût net de l'étage : mesures alternées étage actif / inactif (même page, même instant), médiane des tours.
    const scenes = (process.env.SCENES ?? 'studio,chaux,fruits').split(',');
    const query = { studio: 'decor=studio', chaux: 'decor=chaux', fruits: 'objet=fruit-scans' };
    for (const name of scenes) {
      const { page, errors } = await open(`&${query[name]}&gi=0&sdfgi=1`);
      await page.evaluate(async () => { const S = window.__studio; for (let i = 0; i < 300; i++) S.render(); await S.renderer.backend.device.queue.onSubmittedWorkDone(); });
      await settle(page);
      const set = (on) => page.evaluate(async (on) => { const img = window.__studio.bs.image; img.setSdfGI(on); await img.prepare(); }, on);
      const rows = { static: { on: [], off: [] }, orbit: { on: [], off: [] }, turn: { on: [], off: [] } };
      for (let round = 0; round < 3; round++) {
        for (const on of [true, false]) {
          await set(on); await settle(page);
          rows.static[on ? 'on' : 'off'].push((await frameTime(page, { batches: 5, size: 48 })).median);
          rows.orbit[on ? 'on' : 'off'].push((await frameTime(page, { batches: 5, size: 48, orbit: true })).median);
          const rot = await page.evaluate(() => [window.__studio.bs.root.rotation.y, window.__studio.bs.stage.socle.rotation.y]);
          rows.turn[on ? 'on' : 'off'].push((await frameTime(page, { batches: 3, size: 32, turn: true })).median);
          await page.evaluate(([a, b]) => { window.__studio.bs.root.rotation.y = a; window.__studio.bs.stage.socle.rotation.y = b; }, rot);
        }
      }
      const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
      const out = Object.fromEntries(Object.entries(rows).map(([k, v]) => [k, { on: med(v.on), off: med(v.off), delta: +(med(v.on) - med(v.off)).toFixed(3), raw: v }]));
      results[name] = { ab: out, errors, gpuErrors: await gpuErrors(page) };
      console.log(name, JSON.stringify(Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [v.off, v.on, v.delta]]))), 'errors', errors.length);
      await page.close();
    }
  }
  if (mode === 'smoke') {
    const arg = process.argv[3] ?? 'decor=studio';
    const { page, errors } = await open(`&${arg}&sdfgi=1&gi=0`);
    const s = await settle(page);
    console.log('settle', JSON.stringify(s));
    const measure = await page.evaluate(async () => {
      const g = window.__studio.bs.image.sdfgi;
      return { traceMs: await g.measure(16), traceDirectMs: await g.measure(8, true) };
    });
    console.log('measure', JSON.stringify(measure));
    const tag = arg.replace(/[=&]/g, '-');
    console.log('shot', await shot(page, `smoke-${tag}.png`));
    const diag = await page.evaluate(() => {
      const S = window.__studio, out = [];
      S.bs.root.traverseVisible((o) => {
        if (!o.isMesh) return;
        const m = o.material, g = o.geometry;
        out.push(`${o.name || o.type}:${m?.type}:glass=${!!m?.isGlassMaterial}:lights=${m?.lights}:tr=${m?.transparent}:tx=${m?.transmission ?? 0}:${(g.index ? g.index.count : g.attributes.position.count) / 3 | 0}`);
      });
      return out;
    });
    console.log('root meshes', JSON.stringify(diag));
    await page.evaluate(() => { window.__studio.bs.image.sdfgi.intensity.value = 8; });
    console.log('shot x8', await shot(page, `smoke-${tag}-x8.png`));
    await page.evaluate(() => { window.__studio.bs.image.sdfgi.intensity.value = 0; });
    console.log('shot x0', await shot(page, `smoke-${tag}-x0.png`));
    await page.evaluate(() => { window.__studio.bs.image.sdfgi.intensity.value = 1; });
    console.log('gpu', JSON.stringify(await gpuErrors(page)));
    console.log('errors', JSON.stringify(errors));
  }
} finally {
  if (Object.keys(results).length) fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(results, null, 2));
  await browser.close();
}
