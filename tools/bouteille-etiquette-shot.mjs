// Captures de l'étiquette (C13) sur la bouteille : vue du corps face caméra (sec), même vue avec givre 0,6, et vue
// d'ensemble avec givre 0,6. Le script démarre LUI-MÊME le serveur (tools/serve.mjs) et l'arrête par son handle.
// Usage : PW_GPU=1 PORT=5174 node tools/bouteille-etiquette-shot.mjs
// Sorties : shots/bouteille-etiquette.png, shots/bouteille-etiquette-givre.png, shots/bouteille-etiquette-ensemble.png
import { spawn } from 'node:child_process';
import http from 'node:http';
import { open, snap } from './harness.mjs';

const port = process.env.PORT ?? '5174';
const ping = () => new Promise((resolve) => {
  http.get(`http://localhost:${port}/`, (res) => { res.resume(); resolve(true); }).on('error', () => resolve(false));
});
if (await ping()) {
  console.error(`Le port ${port} est déjà occupé : aucun serveur lancé ni arrêté par ce script. Choisis PORT=…`);
  process.exit(1);
}

const build = spawn(process.execPath, ['tools/build.mjs'], { stdio: 'inherit' });
const buildCode = await new Promise((resolve) => build.on('exit', (code) => resolve(code ?? 1)));
if (buildCode !== 0) process.exit(buildCode);

const server = spawn(process.execPath, ['tools/serve.mjs', '.', port], { stdio: 'ignore' });
try {
  let up = false;
  for (let i = 0; i < 100 && !up; i++) { up = await ping(); if (!up) await new Promise((r) => setTimeout(r, 100)); }
  if (!up) throw new Error(`le serveur ne répond pas sur le port ${port}`);

  const { browser, page, logs } = await open({ w: 1100, h: 640 });
  const info = await page.evaluate(async () => {
    const L = window.__lab;
    L.setMode('custom'); L.setScene('bouteille'); L.setCaustics(true); L.setShadows(true, 0.27);
    L.setDecal({ on: true });
    L.setWet({ on: false, frost: 0, auto: false });
    const d = L.decal;
    // Vue face caméra : on regarde le centre de l'étiquette (36 à 51 cm au-dessus de la base), à 0,6 m de l'axe.
    // Gros plan : la distance minimale de l'orbite passe à 0,2 m (sinon 2,5 m, voir setCamera).
    const sy = L.stage.socleTop, phi = d.layout.u0 + d.layout.du / 2;
    const a = phi * 2 * Math.PI;
    const cam = [Math.sin(a) * 0.6, sy + 0.435, Math.cos(a) * 0.6];
    L.setCamera(cam, [0, sy + 0.435, 0], 0.2);
    return { layout: { u0: d.layout.u0, v0: d.layout.v0, du: d.layout.du, dv: d.layout.dv, widthM: d.layout.widthM, heightM: d.layout.heightM }, on: d.on };
  });
  console.log(JSON.stringify(info));
  await snap(page, 'shots/bouteille-etiquette.png');

  // Givre 0,6 : 20 s simulées, sans rendu intermédiaire (même protocole que bouteille-givre-shot.mjs).
  const frost = await page.evaluate(() => {
    const L = window.__lab;
    L.setWet({ frost: 0.6 });
    L.wetStep(600, 1 / 30);
    L.causticsUpdates(40);
    const w = L.wet(0);
    return { buee: +w.fog.toFixed(3), gouttes: w.drops.length };
  });
  console.log(JSON.stringify({ givre: frost }));
  await snap(page, 'shots/bouteille-etiquette-givre.png');

  // Vue d'ensemble (cadrage de la scène bouteille), givre 0,6.
  await page.evaluate(() => { window.__lab.setCamera([1.5, 1.1, 2.1], [0, 0.5, 0]); });
  await snap(page, 'shots/bouteille-etiquette-ensemble.png');
  console.log('captures : shots/bouteille-etiquette.png, shots/bouteille-etiquette-givre.png, shots/bouteille-etiquette-ensemble.png');
  console.log(logs.filter((l) => /error|warn|pageerror/i.test(l)).slice(0, 10).join('\n') || 'aucune erreur ni alerte console');
  await browser.close();
} finally {
  server.kill();
}
