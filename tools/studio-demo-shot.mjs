// Capture de la page Studio en temps simulé (C18) :
//   - shots/dbg-studio-30s.webm : 30 s simulées à 30 i/s (pas fixes de 1/30 s, sans horloge murale) ; non versionné (shots/dbg-*) ;
//   - shots/studio-plans.png    : planche des 8 plans de la chorégraphie (une image par plan, au milieu de chaque plan).
// Usage : node tools/studio-demo-shot.mjs   (PORT=… pour un autre port de départ ; 5181 par défaut, jamais 5176)
// Le script démarre son propre serveur (tools/serve.mjs), n'arrête que ce serveur (par son handle), et choisit le
// premier port libre à partir du port de départ : il ne tue aucun autre processus.
// Encodage : ffmpeg (celui de Playwright, ou FFMPEG=chemin). Variables : PW_GPU=1 (GPU réel), W/H (taille de la vidéo).
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { open, writePNG, FXC_FALLBACK } from './harness.mjs';

const root = path.resolve(import.meta.dirname, '..');
const W = Number(process.env.W ?? 960), H = Number(process.env.H ?? 540);
const FPS = 30, SECONDS = 30, DT = 1 / FPS;
const PLATE_TILE = [W / 2, H / 2];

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

// ---------------------------------------------------------------- serveur propre
let port = Number(process.env.PORT ?? 5181);
for (let k = 0; k < 10 && (await ping(port)); k++) port++;
if (await ping(port)) { console.error('Aucun port libre à partir de ' + process.env.PORT); process.exit(1); }
const server = spawn(process.execPath, [path.join(root, 'tools', 'serve.mjs'), root, String(port)], { stdio: 'ignore' });
/**
 * Planche avant/après (C20) : plans 3 (étiquette), 5 (capsule en plongée) et 6 (base et flaque), en temps simulé.
 * Colonne de gauche : la page avec `?c18` (réglages de master, STUDIO_DEFAULTS_C18) ; à droite : les réglages courants.
 * Écrit shots/studio-c20-avant-apres.png (3 lignes × 2 colonnes, demi-taille). Usage : AVANT=1 node tools/studio-demo-shot.mjs
 */
async function avantApres() {
  const TEMPS = [7.5, 15, 18.75];                  // poses de la chorégraphie (nœuds des plans 3, 5 et 6)
  const DELTAS = [7.5, 7.5, 3.75];
  const captures = async (qs) => {
    const { browser, page } = await open({ w: W, h: H, qs, file: 'studio.html' });
    try {
      const out = [];
      for (const d of DELTAS) {
        const px = await page.evaluate(async (d) => {
          const S = window.__studio;
          S.advance(d, 1 / 30);
          // Rendus espacés et attendus : sous Chrome 155 (DXC), la première image lue après advance est sombre.
          for (let k = 0; k < 8; k++) { S.render(); await S.renderer.backend.device.queue.onSubmittedWorkDone(); }
          return (await window.__readCanvas()).b64;
        }, d);
        out.push(Buffer.from(px, 'base64'));
      }
      // Quatrième ligne : flaque vue de dessus (même mise en scène que T78 : volume 6, caméra verticale à 1,2 m).
      const dessus = await page.evaluate(async () => {
        const S = window.__studio, B = S.bs, cam = S.camera;
        B.stage.puddle.setVolume(6);
        const sol = B.stage.socleTop, D = 1.2;
        cam.up.set(0, 0, -1);
        cam.position.set(0, sol + D, 0.0001);
        cam.lookAt(0, sol, 0);
        cam.updateMatrixWorld();
        for (let k = 0; k < 8; k++) { S.render(); await S.renderer.backend.device.queue.onSubmittedWorkDone(); }
        return (await window.__readCanvas()).b64;
      });
      out.push(Buffer.from(dessus, 'base64'));
      return out;
    } finally {
      await browser.close();
    }
  };
  const avant = await captures('?nots&noloop&c18' + (FXC_FALLBACK ? '&nossr' : ''));
  const apres = await captures('?nots&noloop' + (FXC_FALLBACK ? '&nossr' : ''));
  // Planche : chaque vignette à demi-taille (moyenne 2 × 2), colonnes avant puis après.
  const [tw, th] = PLATE_TILE;
  const rows = avant.length;
  const outW = tw * 2, outH = th * rows;
  const out = Buffer.alloc(outW * outH * 4);
  const place = (src, ox, oy) => {
    for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) for (let c = 0; c < 4; c++) {
      let s = 0;
      for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) s += src[((2 * y + dy) * W + (2 * x + dx)) * 4 + c];
      out[((oy + y) * outW + (ox + x)) * 4 + c] = Math.round(s / 4);
    }
  };
  for (let k = 0; k < rows; k++) {
    place(avant[k], 0, k * th);
    place(apres[k], tw, k * th);
  }
  const planche = path.join(root, 'shots', 'studio-c20-avant-apres.png');
  writePNG(planche, outW, outH, out);
  console.log('planche avant/après :', planche, '(lignes : plans 3, 5, 6, puis flaque vue de dessus ; gauche : master ?c18 ; droite : C20)');
}

let code = 0;
try {
  for (let i = 0; i < 100 && !(await ping(port)); i++) await new Promise((r) => setTimeout(r, 100));
  process.env.PORT = String(port);
  if (process.env.AVANT === '1') await avantApres(); else {
  const { browser, page, logs } = await open({ w: W, h: H, qs: '?nots&noloop', file: 'studio.html' });
  try {
    const ffmpeg = findFfmpeg();
    const videoPath = path.join(root, 'shots', 'dbg-studio-30s.webm');
    // Entrée : une image JPEG par frame (MJPEG, le seul décodeur d'images de ce ffmpeg), encodée par la page.
    const enc = spawn(ffmpeg, ['-loglevel', 'error', '-y', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(FPS), '-i', 'pipe:0',
      '-an', '-c:v', 'vp8', '-b:v', '3M', '-crf', '8', '-deadline', 'good', '-cpu-used', '4', '-pix_fmt', 'yuv420p', videoPath], { stdio: ['pipe', 'inherit', 'inherit'] });
    const encDone = new Promise((resolve, reject) => { enc.on('close', (c) => (c === 0 ? resolve() : reject(new Error('ffmpeg a échoué : ' + c)))); enc.on('error', reject); });

    // Un plan = SECONDS / 8 s ; vignette prise au milieu de chaque plan.
    const shotLen = SECONDS / 8;
    const plateFrames = Array.from({ length: 8 }, (_, i) => Math.round((i * shotLen + shotLen / 2) * FPS) - 1);
    const plates = new Map();
    const frames = SECONDS * FPS;
    const t0 = Date.now();
    for (let f = 0; f < frames; f++) {
      const img = await page.evaluate(async (dt) => {
        const S = window.__studio;
        S.advance(dt, dt);                        // un pas simulé, puis le rendu de la frame
        await S.renderer.backend.device.queue.onSubmittedWorkDone();
        const px = await window.__readCanvas();
        // JPEG de la frame (OffscreenCanvas de la page), pour ffmpeg.
        const c = new OffscreenCanvas(px.w, px.h), g = c.getContext('2d');
        const bin = atob(px.b64), u8 = new Uint8ClampedArray(bin.length);
        for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
        g.putImageData(new ImageData(u8, px.w, px.h), 0, 0);
        const jpg = new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.95 })).arrayBuffer());
        let s = ''; for (let i = 0; i < jpg.length; i += 0x8000) s += String.fromCharCode(...jpg.subarray(i, i + 0x8000));
        return { raw: px.b64, w: px.w, h: px.h, jpeg: btoa(s) };
      }, DT);
      const buf = Buffer.from(img.raw, 'base64');
      if (buf.length !== W * H * 4) throw new Error(`taille de frame inattendue : ${img.w}×${img.h}`);
      if (!enc.stdin.write(Buffer.from(img.jpeg, 'base64'))) await new Promise((r) => enc.stdin.once('drain', r));
      const k = plateFrames.indexOf(f);
      if (k >= 0) plates.set(k, buf);
      if (f % 60 === 59) console.log(`${(f + 1) / FPS} s simulées · ${((Date.now() - t0) / 1000).toFixed(0)} s réelles`);
    }
    enc.stdin.end();
    await encDone;
    console.log('vidéo :', videoPath);

    // Planche : 8 vignettes à moitié taille (2 × 4), dans l'ordre des plans.
    const [tw, th] = PLATE_TILE;
    const cols = 4, rows = 2, outW = tw * cols, outH = th * rows;
    const out = Buffer.alloc(outW * outH * 4);
    for (let k = 0; k < 8; k++) {
      const src = plates.get(k);
      if (!src) throw new Error('vignette manquante : ' + k);
      const ox = (k % cols) * tw, oy = Math.floor(k / cols) * th;
      for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {
        for (let c = 0; c < 4; c++) {
          let s = 0;
          for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) s += src[((2 * y + dy) * W + (2 * x + dx)) * 4 + c];
          out[((oy + y) * outW + (ox + x)) * 4 + c] = Math.round(s / 4);
        }
      }
    }
    const platePath = path.join(root, 'shots', 'studio-plans.png');
    writePNG(platePath, outW, outH, out);
    console.log('planche :', platePath);
    console.log('erreurs de page :', logs.filter((l) => /pageerror|\[error\]/.test(l)).slice(0, 5).join('\n') || 'aucune');
  } finally {
    await browser.close();
  }
  }
} catch (e) {
  console.error(e);
  code = 1;
} finally {
  server.kill();                                   // seulement le serveur lancé ici
}
process.exitCode = code;
