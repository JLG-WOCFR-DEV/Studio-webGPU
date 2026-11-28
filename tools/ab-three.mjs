// Comparaison A/B du Studio entre three r187 (node_modules) et r188dev (vendor/three-r188) : même bundle, seule
// l'importmap change. Mesure le délai jusqu'à « prêt » et le temps d'une image terminée par le GPU (lots clôturés par
// queue.onSubmittedWorkDone), en alternant les deux versions. À lancer GPU au repos, après `node tools/build.mjs` :
//   PW_GPU=1 PW_CHROMIUM=<chrome.exe> PORT=5391 node tools/run-tests.mjs tools/ab-three.mjs
// Sortie : shots/ab-three.json. Variables : AB_ROUNDS (3), AB_QUERY (paramètres de page en plus), AB_WIDTH, AB_HEIGHT.
import fs from 'node:fs';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';
import { threeBases, THREE_DEV_DIR } from './three-version.mjs';

const bases = threeBases();
if (!bases.dev) throw new Error('Build r188dev attendu : npm run three:dev puis npm run build.');
const html = fs.readFileSync('dist/studio.html', 'utf8');
const devRoot = `/${THREE_DEV_DIR}/`;
if (html.split(devRoot).length - 1 !== 5) throw new Error('Importmap inattendue : la page r187 ne peut pas être dérivée.');
fs.writeFileSync('dist/studio-r187.html', html.split(devRoot).join('/node_modules/three/'));

const rounds = Number(process.env.AB_ROUNDS ?? 3);
const width = Number(process.env.AB_WIDTH ?? 1280), height = Number(process.env.AB_HEIGHT ?? 720);
const query = `?noloop&nots${process.env.AB_QUERY ? '&' + process.env.AB_QUERY : ''}`;
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const browser = await chromium.launch(launchOptions());
const runs = [];
try {
  for (let round = 0; round < rounds; round++) {
    for (const version of round % 2 === 0 ? ['r187', 'r188dev'] : ['r188dev', 'r187']) {
      const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      const t0 = Date.now();
      await page.goto(`http://localhost:${process.env.PORT ?? 5173}/dist/${version === 'r187' ? 'studio-r187' : 'studio'}.html${query}`);
      await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 180000 });
      const readyMs = Date.now() - t0;
      const data = await page.evaluate(async () => {
        const S = window.__studio, queue = S.renderer.backend.device.queue;
        const revision = (await import('three/webgpu')).REVISION;
        for (let k = 0; k < 32; k++) { S.render(); await queue.onSubmittedWorkDone(); }
        const batches = [];
        for (let k = 0; k < 5; k++) {
          const start = performance.now();
          for (let i = 0; i < 64; i++) S.render();
          await queue.onSubmittedWorkDone();
          batches.push((performance.now() - start) / 64);
        }
        const info = S.renderer.info;
        return { revision, batches, calls: info.render?.drawCalls ?? info.render?.calls ?? null, textures: info.memory?.textures ?? null,
          size: [S.renderer.domElement.width, S.renderer.domElement.height] };
      });
      runs.push({ version, round, readyMs, frameMs: median(data.batches), ...data, errors });
      console.log(`${version} #${round + 1} (three ${data.revision}) : prêt ${readyMs} ms, image ${median(data.batches).toFixed(2)} ms`);
      await page.close();
    }
  }
} finally { await browser.close(); }
const summary = Object.fromEntries(['r187', 'r188dev'].map((v) => {
  const r = runs.filter((x) => x.version === v);
  return [v, { readyMs: median(r.map((x) => x.readyMs)), frameMs: +median(r.map((x) => x.frameMs)).toFixed(3) }];
}));
fs.writeFileSync('shots/ab-three.json', JSON.stringify({ date: new Date().toISOString(), viewport: [width, height], query, three: bases.label, summary, runs }, null, 2));
console.log('Médianes :', JSON.stringify(summary));
if (runs.some((r) => r.errors.length)) { console.error(runs.flatMap((r) => r.errors).slice(0, 5)); process.exitCode = 1; }
