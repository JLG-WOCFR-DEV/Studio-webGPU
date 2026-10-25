// Captures de la page typo (C19) :
//   - shots/type-planche.png    : les trois séquences à 25 %, 60 % et 100 % de l'assemblage, puis les trois vues de mise au
//                                 point (couleur par carte, normales, fil de fer) de la séquence B à 60 % ;
//   - shots/dbg-type-20s.webm   : 20 s simulées à 30 i/s (pas fixes, sans horloge murale) ; non versionné (shots/dbg-*).
// Usage : node tools/type-shot.mjs   (PORT=… pour un autre port de départ ; 5182 par défaut, jamais 5176)
// Le script démarre son propre serveur (tools/serve.mjs), n'arrête que ce serveur (par son handle), et choisit le premier port
// libre à partir du port de départ : il ne tue aucun autre processus. Encodage : ffmpeg (FFMPEG=chemin, sinon celui de
// Playwright). Variables : PW_GPU=1 (GPU réel), W/H (taille de la vidéo et de la planche).
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { open, writePNG } from './harness.mjs';

const root = path.resolve(import.meta.dirname, '..');
const W = Number(process.env.W ?? 960), H = Number(process.env.H ?? 540);
const FPS = 30, SECONDS = 20, DT = 1 / FPS;
const ASSEMBLY_S = 2.6, SEQ_S = 6.0;

/** Vrai si un serveur répond déjà sur ce port (on ne le touche pas : on prend le suivant). */
const ping = (port) => new Promise((resolve) => {
  http.get(`http://localhost:${port}/`, (res) => { res.resume(); resolve(true); }).on('error', () => resolve(false));
});

/** ffmpeg : variable FFMPEG, sinon le binaire embarqué de Playwright (ms-playwright/ffmpeg-*). */
function findFfmpeg() {
  if (process.env.FFMPEG) return process.env.FFMPEG;
  const base = process.env.PLAYWRIGHT_BROWSERS_PATH || (process.platform === 'win32'
    ? path.join(os.homedir(), 'AppData', 'Local', 'ms-playwright') : path.join(os.homedir(), '.cache', 'ms-playwright'));
  if (fs.existsSync(base)) {
    for (const d of fs.readdirSync(base).filter((n) => n.startsWith('ffmpeg-')).sort().reverse()) {
      for (const exe of ['ffmpeg-win64.exe', 'ffmpeg-linux', 'ffmpeg-mac']) {
        const p = path.join(base, d, exe);
        if (fs.existsSync(p)) return p;
      }
    }
  }
  return 'ffmpeg';
}

/** Réduction par moyenne de 2 × 2 (RGBA 8 bits). */
function half(buf, w, h) {
  const out = Buffer.alloc((w >> 1) * (h >> 1) * 4);
  for (let y = 0; y < h >> 1; y++) for (let x = 0; x < w >> 1; x++) for (let c = 0; c < 4; c++) {
    const i = (y * 2 * w + x * 2) * 4 + c;
    const s = buf[i] + buf[i + 4] + buf[i + w * 4] + buf[i + w * 4 + 4];
    out[(y * (w >> 1) + x) * 4 + c] = s >> 2;
  }
  return out;
}

/** Planche : grille de cases (RGBA, déjà réduites), séparées par un filet sombre. */
function grid(cells, cols, cw, ch, gap = 6) {
  const rows = Math.ceil(cells.length / cols);
  const W2 = cols * cw + (cols - 1) * gap, H2 = rows * ch + (rows - 1) * gap;
  const out = Buffer.alloc(W2 * H2 * 4, 0x1e);
  for (let i = 0; i < W2 * H2; i++) out[i * 4 + 3] = 255;
  cells.forEach((cell, k) => {
    const ox = (k % cols) * (cw + gap), oy = Math.floor(k / cols) * (ch + gap);
    for (let y = 0; y < ch; y++) cell.copy(out, ((oy + y) * W2 + ox) * 4, y * cw * 4, (y + 1) * cw * 4);
  });
  return { w: W2, h: H2, buf: out };
}

// ---------------------------------------------------------------- serveur propre
let port = Number(process.env.PORT ?? 5182);
for (let k = 0; k < 10 && (await ping(port)); k++) port++;
if (await ping(port)) { console.error('Aucun port libre à partir de ' + process.env.PORT); process.exit(1); }
const server = spawn(process.execPath, [path.join(root, 'tools', 'serve.mjs'), root, String(port)], { stdio: 'ignore' });
let code = 0;
try {
  for (let i = 0; i < 100 && !(await ping(port)); i++) await new Promise((r) => setTimeout(r, 100));
  process.env.PORT = String(port);
  const { browser, page, logs } = await open({ w: W, h: H, qs: '?nots&noloop', file: 'type.html' });
  try {
    // ------------------------------------------------------------ planche
    const plan = [
      { seq: 0, t: 0.25 * ASSEMBLY_S, view: 0 }, { seq: 0, t: 0.6 * ASSEMBLY_S, view: 0 }, { seq: 0, t: ASSEMBLY_S, view: 0 },
      { seq: 1, t: 0.25 * ASSEMBLY_S, view: 0 }, { seq: 1, t: 0.6 * ASSEMBLY_S, view: 0 }, { seq: 1, t: ASSEMBLY_S, view: 0 },
      { seq: 2, t: 0.25 * ASSEMBLY_S, view: 0 }, { seq: 2, t: 0.6 * ASSEMBLY_S, view: 0 }, { seq: 2, t: ASSEMBLY_S, view: 0 },
      { seq: 1, t: 0.6 * ASSEMBLY_S, view: 1 }, { seq: 1, t: 0.6 * ASSEMBLY_S, view: 2 }, { seq: 1, t: 0.6 * ASSEMBLY_S, view: 3 },
    ];
    const cells = [];
    for (const p of plan) {
      const img = await page.evaluate(async ({ seq, t, view }) => {
        const T = window.__type;
        T.at(seq, t);
        T.set({ view });
        T.render(true);
        await T.renderer.backend.device.queue.onSubmittedWorkDone();
        const px = await window.__readCanvas();
        return { w: px.w, h: px.h, b64: px.b64 };
      }, p);
      const full = Buffer.from(img.b64, 'base64');
      cells.push(half(full, img.w, img.h));
      if (p === plan[0]) var cw = img.w >> 1, ch = img.h >> 1;
    }
    await page.evaluate(() => window.__type.set({ view: 0 }));
    const g = grid(cells, 3, cw, ch);
    fs.mkdirSync(path.join(root, 'shots'), { recursive: true });
    writePNG(path.join(root, 'shots', 'type-planche.png'), g.w, g.h, g.buf);
    console.log('planche :', path.join(root, 'shots', 'type-planche.png'), g.w, 'x', g.h);

    // ------------------------------------------------------------ vidéo (temps simulé)
    const ffmpeg = findFfmpeg();
    const videoPath = path.join(root, 'shots', 'dbg-type-20s.webm');
    const enc = spawn(ffmpeg, ['-loglevel', 'error', '-y', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(FPS), '-i', 'pipe:0',
      '-an', '-c:v', 'vp8', '-b:v', '3M', '-crf', '8', '-deadline', 'good', '-cpu-used', '4', '-pix_fmt', 'yuv420p', videoPath], { stdio: ['pipe', 'inherit', 'inherit'] });
    const encDone = new Promise((resolve, reject) => { enc.on('close', (c) => (c === 0 ? resolve() : reject(new Error('ffmpeg a échoué : ' + c)))); enc.on('error', reject); });
    await page.evaluate(() => window.__type.at(0, 0));
    const frames = SECONDS * FPS;
    for (let f = 0; f < frames; f++) {
      const jpeg = await page.evaluate(async (dt) => {
        const T = window.__type;
        T.advance(dt, dt);                                   // un pas simulé, puis le rendu de la frame
        await T.renderer.backend.device.queue.onSubmittedWorkDone();
        const px = await window.__readCanvas();
        const c = new OffscreenCanvas(px.w, px.h), g = c.getContext('2d');
        const bin = atob(px.b64), u8 = new Uint8ClampedArray(bin.length);
        for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
        g.putImageData(new ImageData(u8, px.w, px.h), 0, 0);
        const jpg = new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.95 })).arrayBuffer());
        let s = ''; for (let i = 0; i < jpg.length; i += 0x8000) s += String.fromCharCode(...jpg.subarray(i, i + 0x8000));
        return btoa(s);
      }, DT);
      if (!enc.stdin.write(Buffer.from(jpeg, 'base64'))) await new Promise((r) => enc.stdin.once('drain', r));
    }
    enc.stdin.end();
    await encDone;
    console.log('vidéo :', videoPath, `${SECONDS} s simulées, ${frames} images`);
    const errs = logs.filter((l) => /pageerror|\[error\]/.test(l));
    if (errs.length) console.log('Erreurs page :\n' + errs.join('\n'));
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
