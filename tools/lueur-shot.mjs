// Captures de la diffusion dans le liquide (C17), scène « bouteille » : rétroéclairage 1,5 (shots/bouteille-lueur.png),
// rétroéclairage 0 (shots/bouteille-lueur-bl0.png) et diffusion seule (vue 8 : σs × lumière diffusée, shots/bouteille-diffusion-seule.png).
// Le script démarre LUI-MÊME le serveur (port PORT, défaut 5177) et l'arrête par son handle à la fin.
// Usage : PW_GPU=1 PORT=5177 node tools/lueur-shot.mjs
import { spawn } from 'node:child_process';
import http from 'node:http';

const port = process.env.PORT ?? '5177';
process.env.PORT = port;   // le harnais lit PORT à l'ouverture de la page
const ping = () => new Promise((resolve) => {
  http.get(`http://localhost:${port}/`, (res) => { res.resume(); resolve(true); }).on('error', () => resolve(false));
});
if (await ping()) { console.error(`Le port ${port} est déjà occupé : choisis PORT=…`); process.exit(1); }
const build = spawn(process.execPath, ['tools/build.mjs'], { stdio: 'inherit' });
const bcode = await new Promise((resolve) => build.on('exit', (c) => resolve(c ?? 1)));
if (bcode !== 0) { console.error('build en échec'); process.exit(bcode); }
const server = spawn(process.execPath, ['tools/serve.mjs', '.', port], { stdio: 'ignore' });
let code = 0;
try {
  let up = false;
  for (let i = 0; i < 100 && !up; i++) { up = await ping(); if (!up) await new Promise((r) => setTimeout(r, 100)); }
  if (!up) throw new Error(`le serveur ne répond pas sur le port ${port}`);
  const { open, snap } = await import('./harness.mjs');
  const { browser, page, logs } = await open({ w: 1100, h: 640 });
  try {
    await page.evaluate(async () => {
      const L = window.__lab;
      L.setMode('custom'); L.setScene('bouteille'); L.setCaustics(true);
      L.setShadows(true, 0.27);
      L.causticsUpdates(40);
    });
    await page.evaluate(() => window.__lab.setStudio({ backlight: 1.5 }));
    await snap(page, 'shots/bouteille-lueur.png');
    await page.evaluate(() => window.__lab.setStudio({ backlight: 0 }));
    await snap(page, 'shots/bouteille-lueur-bl0.png');
    await page.evaluate(() => { window.__lab.setStudio({ backlight: 1.5 }); window.__lab.setDebugView(8); });
    await snap(page, 'shots/bouteille-diffusion-seule.png');
    await page.evaluate(() => window.__lab.setDebugView(0));
    console.log('captures : shots/bouteille-lueur.png, shots/bouteille-lueur-bl0.png, shots/bouteille-diffusion-seule.png');
    console.log(logs.filter((l) => /error|warn|pageerror/i.test(l)).slice(0, 10).join('\n') || 'aucune erreur ni alerte console');
  } finally {
    await browser.close();
  }
} catch (e) {
  console.error(e);
  code = 1;
} finally {
  server.kill();
}
process.exitCode = code;
