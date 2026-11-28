// Vignettes des décors du tiroir Scène : un rendu réel par décor (bouteille par défaut), écrit en WebP dans
// assets/decors/<id>.webp (copiés vers dist/decors/ par tools/build.mjs).
// Usage : PW_GPU=1 PW_CHROMIUM="C:/Program Files/Google/Chrome/Application/chrome.exe" node tools/decor-thumbnails.mjs [id…]
// Variables : PORT (5390 par défaut ; le script lance son propre serveur et n'arrête que lui), Q (qualité WebP, 0.8),
// FULL=<dossier> (écrit aussi l'image entière de chaque décor en PNG, pour contrôler le cadrage).
// La page est lue depuis une copie de dist/studio.html (dist/studio-vignettes.html, effacée à la fin) : une autre
// session peut reconstruire studio.html pendant la capture sans la perturber.
// Pas de vue propre à activer : la capture relit la texture du canevas WebGPU (harness.mjs), sans les panneaux.
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { open, writePNG, FXC_FALLBACK } from './harness.mjs';

const root = path.resolve(import.meta.dirname, '..');
const DECOR_IDS = ['studio', 'or', 'chaux', 'metal', 'velours', 'marbre', 'feuille', 'nuit', 'soie', 'satinrose', 'soiefluide',
  'travertin', 'eau', 'salle', 'petale', 'bokeh', 'atelier', 'floral', 'damier'];
const ids = process.argv.slice(2).length ? process.argv.slice(2) : DECOR_IDS;
// Vignette affichée : ≈ 144 × 44 px (.cards.two .thumb, colonne de 340 px) ; rendu au double.
const OUT_W = 288, OUT_H = 88;
// Fenêtre de rendu et bande gardée (proportions de la vignette), centrée sur la bouteille.
const W = 960, H = 540;
const CROP_W = Number(process.env.CROP_W ?? 960), CROP_Y = Number(process.env.CROP_Y ?? 0.48);
const Q = Number(process.env.Q ?? 0.8);
const FULL = process.env.FULL;
const SNAP = 'studio-vignettes.html';
const outDir = path.join(root, 'assets', 'decors');

const ping = (port) => new Promise((resolve) => {
  http.get(`http://localhost:${port}/`, (res) => { res.resume(); resolve(true); }).on('error', () => resolve(false));
});

let port = Number(process.env.PORT ?? 5390);
if (await ping(port)) { console.error(`Le port ${port} répond déjà : PORT=<autre port>.`); process.exit(1); }
fs.copyFileSync(path.join(root, 'dist', 'studio.html'), path.join(root, 'dist', SNAP));
const server = spawn(process.execPath, [path.join(root, 'tools', 'serve.mjs'), root, String(port)], { stdio: 'ignore' });
fs.mkdirSync(outDir, { recursive: true });
if (FULL) fs.mkdirSync(FULL, { recursive: true });

let code = 0;
try {
  for (let i = 0; i < 100 && !(await ping(port)); i++) await new Promise((r) => setTimeout(r, 100));
  process.env.PORT = String(port);
  for (const id of ids) {
    const qs = `?decor=${id}&nots&noloop` + (FXC_FALLBACK ? '&nossr' : '');
    const { browser, page, logs } = await open({ w: W, h: H, qs, file: SNAP });
    try {
      const shot = await page.evaluate(async ({ cropW, cropY, outW, outH, q }) => {
        const S = window.__studio;
        const done = () => S.renderer.backend.device.queue.onSubmittedWorkDone();
        // Textures chargées après le démarrage (plaques, tissus) : quelques secondes d'horloge murale entre des rendus ;
        // le temps simulé avance peu (pose d'ouverture gardée), puis ≈ 40 rendus pour l'accumulation des caustiques.
        for (let k = 0; k < 6; k++) { S.advance(0.1, 1 / 30); await done(); await new Promise((r) => setTimeout(r, 500)); }
        for (let k = 0; k < 40; k++) { S.render(); await done(); }
        const px = await window.__readCanvas();
        const bin = atob(px.b64), u8 = new Uint8ClampedArray(bin.length);
        for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
        const full = new OffscreenCanvas(px.w, px.h);
        full.getContext('2d').putImageData(new ImageData(u8, px.w, px.h), 0, 0);
        // Bande aux proportions de la vignette, centrée en x, à la hauteur relative cropY ; réduction lissée.
        const cw = Math.min(cropW, px.w), ch = Math.round(cw * outH / outW);
        const cx = Math.round((px.w - cw) / 2), cy = Math.round(Math.min(Math.max(cropY * px.h - ch / 2, 0), px.h - ch));
        const out = new OffscreenCanvas(outW, outH), g = out.getContext('2d');
        g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
        g.drawImage(full, cx, cy, cw, ch, 0, 0, outW, outH);
        const blob = await out.convertToBlob({ type: 'image/webp', quality: q });
        if (blob.type !== 'image/webp') throw new Error('encodage WebP indisponible : ' + blob.type);
        const b = new Uint8Array(await blob.arrayBuffer());
        let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
        // Contrôle : luminance moyenne de la bande (image noire = rendu raté).
        const d = g.getImageData(0, 0, outW, outH).data; let lum = 0;
        for (let i = 0; i < d.length; i += 4) lum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
        return { webp: btoa(s), raw: px.b64, w: px.w, h: px.h, lum: lum / (outW * outH) };
      }, { cropW: CROP_W, cropY: CROP_Y, outW: OUT_W, outH: OUT_H, q: Q });
      const file = path.join(outDir, `${id}.webp`);
      const bytes = Buffer.from(shot.webp, 'base64');
      fs.writeFileSync(file, bytes);
      if (FULL) writePNG(path.join(FULL, `${id}.png`), shot.w, shot.h, Buffer.from(shot.raw, 'base64'));
      const errs = logs.filter((l) => /pageerror|\[error\]/.test(l));
      console.log(`${id.padEnd(10)} ${(bytes.length / 1024).toFixed(1).padStart(5)} Ko  luminance ${shot.lum.toFixed(0).padStart(3)}${shot.lum < 8 ? '  (image presque noire ?)' : ''}${errs.length ? '  erreurs : ' + errs.slice(0, 2).join(' | ') : ''}`);
    } finally {
      await browser.close();
    }
  }
} catch (e) {
  console.error(e);
  code = 1;
} finally {
  server.kill();                                   // seulement le serveur lancé ici
  fs.rmSync(path.join(root, 'dist', SNAP), { force: true });
}
process.exitCode = code;
