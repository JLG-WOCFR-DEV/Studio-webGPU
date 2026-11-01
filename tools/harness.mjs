// Harnais de test : Chromium headless + WebGPU (SwiftShader par défaut, vrai GPU avec PW_GPU=1).
// Variables : PW_CHROMIUM (binaire Chromium), PW_GPU=1 (adaptateur matériel), PW_HEADFUL=1 (fenêtre visible).
// Deux contournements de L'ENVIRONMENT DE TEST (pas du code livré) :
//  1. La présentation d'un canvas WebGPU perd le device immédiatement dans ce Chromium headless
//     ("A valid external Instance reference no longer exists") alors que le rendu hors écran marche.
//     → getContext('webgpu') renvoie un faux contexte dont getCurrentTexture() est une texture
//       hors écran ; les captures PNG sont relues depuis cette texture (sortie réelle de three).
//  2. Ce Chromium 141 connaît une ancienne forme de GPUTextureViewDescriptor.swizzle ; three r185/r186
//     passe la chaîne 'rgba' → on retire ce champ.
import { chromium } from 'playwright';
import fs from 'node:fs';
import zlib from 'node:zlib';

const LEGACY_CHROMIUM = '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';
/** Emplacements usuels de Chrome sous Windows (machine, puis utilisateur). */
const WIN_CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', `${process.env.LOCALAPPDATA ?? ''}/Google/Chrome/Application/chrome.exe`];

/**
 * Vrai quand Dawn compile avec FXC : GPU Windows (PW_GPU=1) sans Chrome installé (PW_CHROMIUM), donc use_dxc coupé.
 * FXC refuse le shader SSR (« FXC compile failed … SSRNode »). Les tests de la page Studio ouvrent alors la page sans SSR
 * (`?nossr`) ; Chrome 155 (DXC) garde les réflexions d'écran.
 */
export const FXC_FALLBACK = process.platform === 'win32' && process.env.PW_GPU === '1' && !process.env.PW_CHROMIUM;

/** Options de chromium.launch communes à tous les scripts (binaire, adaptateur WebGPU, headless). */
export function launchOptions() {
  let executablePath = process.env.PW_CHROMIUM || (fs.existsSync(LEGACY_CHROMIUM) ? LEGACY_CHROMIUM : undefined);
  if (!executablePath && process.platform === 'win32' && process.env.PW_GPU !== '1') {
    // SwiftShader sous Windows : le Chromium de Playwright n'a pas d'adaptateur (« No available adapters », la page
    // retombe sur WebGL) ; on prend le Chrome installé. Sans Chrome, on s'arrête tout de suite plutôt qu'après 300 s.
    executablePath = WIN_CHROME.find((p) => fs.existsSync(p));
    if (!executablePath) throw new Error('SwiftShader sous Windows exige un Chrome installé : PW_CHROMIUM=<chemin de chrome.exe>, ou PW_GPU=1 (vrai GPU).');
  }
  const args = ['--enable-unsafe-webgpu'];
  // Sans --enable-gpu, le headless shell de Playwright sous Windows n'expose aucun adaptateur WebGPU.
  // Le Chromium de Playwright pour Windows n'embarque pas dxil.dll : requestDevice échoue tant que Dawn
  // veut le compilateur DXC ; on le repasse sur FXC (un Chrome installé via PW_CHROMIUM garde DXC).
  if (process.env.PW_GPU === '1') {
    args.push('--enable-gpu');
    if (process.platform === 'win32' && !process.env.PW_CHROMIUM) args.push('--disable-dawn-features=use_dxc');
  } else if (process.platform === 'win32') {
    // Sous Windows, les options Vulkan/ANGLE font disparaître l'adaptateur SwiftShader de Chrome ; le Chromium de
    // Playwright n'en a aucun : SwiftShader passe par Chrome (PW_CHROMIUM, sinon le Chrome installé, voir plus haut).
    args.push('--use-webgpu-adapter=swiftshader');
  } else args.push('--enable-features=Vulkan', '--use-angle=swiftshader', '--use-webgpu-adapter=swiftshader');
  return { executablePath, args, headless: process.env.PW_HEADFUL !== '1' };
}

export function initScript() {
  const origView = GPUTexture.prototype.createView;
  GPUTexture.prototype.createView = function (d) {
    if (d && typeof d.swizzle === 'string') { d = { ...d }; delete d.swizzle; }
    return origView.call(this, d);
  };
  const origGet = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, opts) {
    if (type !== 'webgpu') return origGet.call(this, type, opts);
    const canvas = this;
    const ctx = {
      canvas, _cfg: null, _tex: null,
      configure(cfg) { this._cfg = cfg; },
      unconfigure() { this._cfg = null; },
      getConfiguration() { return this._cfg; },
      getCurrentTexture() {
        const { device, format } = this._cfg;
        if (!this._tex || this._tex.width !== canvas.width || this._tex.height !== canvas.height) {
          this._tex?.destroy();
          this._tex = device.createTexture({ size: [canvas.width, canvas.height], format,
            usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
        }
        return this._tex;
      },
    };
    window.__fakeCtx = ctx;
    return ctx;
  };
  window.__readCanvas = async () => {
    const ctx = window.__fakeCtx; const tex = ctx._tex; const device = ctx._cfg.device;
    const w = tex.width, h = tex.height, bpr = Math.ceil(w * 4 / 256) * 256;
    const buf = device.createBuffer({ size: bpr * h, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const enc = device.createCommandEncoder();
    enc.copyTextureToBuffer({ texture: tex }, { buffer: buf, bytesPerRow: bpr }, [w, h]);
    device.queue.submit([enc.finish()]);
    await buf.mapAsync(GPUMapMode.READ);
    const src = new Uint8Array(buf.getMappedRange()); const out = new Uint8Array(w * h * 4);
    const bgra = ctx._cfg.format.startsWith('bgra');
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * bpr + x * 4, o = (y * w + x) * 4;
      out[o] = src[i + (bgra ? 2 : 0)]; out[o + 1] = src[i + 1]; out[o + 2] = src[i + (bgra ? 0 : 2)]; out[o + 3] = 255;
    }
    buf.unmap(); buf.destroy();
    let s = ''; for (let i = 0; i < out.length; i += 0x8000) s += String.fromCharCode(...out.subarray(i, i + 0x8000));
    return { w, h, b64: btoa(s) };
  };
}

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) { c = (crc ^ buf[n]) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; }
  return (crc ^ 0xffffffff) >>> 0;
}
export function writePNG(path, w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4); }
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  fs.writeFileSync(path, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}

/** Journaux de toutes les pages ouvertes par `open()` (verdict global de la suite : erreurs de page). */
export const pageLogs = [];

/** `file` : page de dist/ (local.html par défaut ; studio.html pour la page Studio). */
export async function open({ w = 960, h = 540, qs = '?nots&noloop', file = 'local.html' } = {}) {
  const browser = await chromium.launch(launchOptions());
  const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  await page.addInitScript(initScript);
  const logs = [];
  pageLogs.push(logs);
  const t0 = Date.now();
  page.on('console', (m) => { const t = m.text(); if (!/TUNNEL|404|experimental/.test(t)) logs.push(`${((Date.now() - t0) / 1000).toFixed(1)}s [${m.type()}] ${t.slice(0, 400)}`); });
  // Une page sans WebGPU (repli WebGL, adaptateur absent) le signale par une erreur : échec immédiat, pas après 300 s.
  let fatal = (_e) => {};
  const noGpu = new Promise((_, reject) => { fatal = reject; });
  noGpu.catch(() => {});   // une erreur après le chargement ne doit pas devenir un rejet non traité
  page.on('pageerror', (e) => { logs.push(`[pageerror] ${e.message}`); if (/WebGL|WebGPU/i.test(e.message)) fatal(new Error(`${file} : ${e.message}`)); });
  await page.goto(`http://localhost:${process.env.PORT ?? 5173}/dist/${file}` + qs);
  try {
    await Promise.race([page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 300000 }), noGpu]);
  } catch (e) { await browser.close(); throw e; }
  return { browser, page, logs };
}

/** Rend une frame (boucle arrêtée) et écrit la sortie réelle du canvas en PNG. */
export async function snap(page, path) {
  await page.evaluate(async () => { window.__lab.renderOnce(); await window.__lab.renderer.backend.device.queue.onSubmittedWorkDone(); });
  const { w, h, b64 } = await page.evaluate(() => window.__readCanvas());
  writePNG(path, w, h, Buffer.from(b64, 'base64'));
}
