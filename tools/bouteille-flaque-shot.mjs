// Capture de la flaque (C15) : scène « bouteille » dans le décor studio, givre 0,6, CO₂ 0,4, rétroéclairage 1,5.
// La surface givrée est simulée jusqu'à dix coulures réelles sortant par le bas (événement onDripEnd) ; la flaque reçoit
// exactement ces coulures. Aucune coulure n'est ajoutée à la main.
// Le script démarre et arrête lui-même le serveur (comme tools/run-tests.mjs) ; il construit d'abord dist/local.html.
// Usage : PW_GPU=1 node tools/bouteille-flaque-shot.mjs [chemin.png]     (port : PORT, défaut 5175)
import { spawn } from 'node:child_process';
import http from 'node:http';
import { open, snap } from './harness.mjs';

const out = process.argv[2] || 'shots/bouteille-flaque.png';
const port = process.env.PORT ?? '5175';
process.env.PORT = port;
const run = (file, argv = []) => new Promise((resolve) => {
  const child = spawn(process.execPath, [file, ...argv], { stdio: 'inherit' });
  child.on('exit', (code) => resolve(code ?? 1));
});
const ping = () => new Promise((resolve) => {
  http.get(`http://localhost:${port}/`, (res) => { res.resume(); resolve(true); }).on('error', () => resolve(false));
});

if ((await run('tools/build.mjs')) !== 0) process.exit(1);
if (await ping()) { console.error(`Le port ${port} est déjà occupé : choisis PORT=…`); process.exit(1); }
const server = spawn(process.execPath, ['tools/serve.mjs', '.', port], { stdio: 'ignore' });
let code = 0;
try {
  let up = false;
  for (let i = 0; i < 100 && !up; i++) { up = await ping(); if (!up) await new Promise((r) => setTimeout(r, 100)); }
  if (!up) throw new Error(`le serveur ne répond pas sur le port ${port}`);
  const { browser, page, logs } = await open({ w: 1100, h: 640, qs: '?nots&noloop&gi=low&aa=off' });
  const info = await page.evaluate(async () => {
    const L = window.__lab;
    L.setMode('custom'); L.setCaustics(true); L.setGI(false); L.setMedium({ on: true });
    L.applyPreset('clair'); L.setScene('bouteille'); L.setStudio({ backlight: 1.5 });
    L.setShadows(true, 0.27);
    L.setBubbles({ co2: 0.4 });
    // Réglages de la surface par défaut (les tests précédents ont modifié l'état partagé de la page).
    L.setWet({ on: false, frost: 0.6, fog: 0.75, condensation: 0.5, evaporation: 0.15, rain: 0, nucleation: 2.5, lens: 0.25, scale: 2.5 });
    await L.renderer.compileAsync(L.scene, L.camera);
    // Simulation de la surface par pas de 1/30 s jusqu'à dix coulures sorties par le bas (plafond : 3 600 pas).
    let steps = 0;
    while (L.wet(0).drips < 10 && steps < 3600) { L.wetStep(30, 1 / 30); steps += 30; }
    const drips = L.wet(0).drips;
    const volume = L.stage.puddle.volume, radius = L.stage.puddle.radius;
    L.causticsUpdates(40);
    for (let k = 0; k < 20; k++) { L.renderOnce(); await L.renderer.backend.device.queue.onSubmittedWorkDone(); }
    return { steps, drips, volume, radius };
  });
  console.log(`simulation : ${info.steps / 30} s simulées ; coulures réelles ${info.drips} ; volume de la flaque ${info.volume.toFixed(2)} ; rayon ${info.radius.toFixed(3)} m`);
  await snap(page, out);
  console.log('capture', out);
  const errors = logs.filter((l) => /pageerror|\[error\]/.test(l));
  console.log(errors.length ? 'Erreurs :\n' + errors.join('\n') : 'aucune erreur de page');
  await browser.close();
} catch (e) {
  code = 1;
  console.error(e);
} finally {
  server.kill();
}
process.exitCode = code;
