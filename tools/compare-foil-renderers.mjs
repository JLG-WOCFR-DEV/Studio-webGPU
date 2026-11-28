import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { initScript, launchOptions } from './harness.mjs';

const samples = Number(process.env.FOIL_SAMPLES ?? 48);
const modes = ['temps-reel', 'mutracer', 'three-gpu'];
const requestedModes = process.env.FOIL_MODES?.split(',') ?? modes;
const browser = await chromium.launch(launchOptions());
try {
  const page = await browser.newPage({ viewport: { width: 940, height: 680 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (message) => {
    if (['warning', 'error'].includes(message.type()) && !/favicon|OIDN|404/.test(message.text())) {
      console.log(message.type(), message.text().slice(0, 1000));
      if (message.type() === 'error' || /WGSL|invalid|validation|shader module/i.test(message.text())) errors.push(message.text());
    }
  });
  await page.addInitScript(initScript);
  await page.addInitScript(() => {
    window.foilErrors = [];
    const request = GPUAdapter.prototype.requestDevice;
    GPUAdapter.prototype.requestDevice = async function (...args) {
      const device = await request.apply(this, args);
      device.addEventListener('uncapturederror', (e) => window.foilErrors.push(e.error.message));
      return device;
    };
  });
  await page.goto(`http://localhost:${process.env.PORT ?? 5173}/dist/studio.html?noloop&nots&nossr&miroir=0&givre=0&buee=0&gouttes=0`);
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 120_000 });
  await page.evaluate(async () => {
    const s = window.__studio, b = s.bs;
    if (!s.renderer.backend.isWebGPUBackend) throw new Error('Ce comparatif exige WebGPU.');
    s.seek(0);
    s.setResolution(1);
    b.image.configure({ ...b.image.currentFlags, dof: false, traa: false, ssr: false, bloom: false, lens: false, godrays: false });
    await b.image.prepare();
    const angle = b.labelLayers.frame.frontU * 2 * Math.PI;
    const height = b.bottle.labelBottom + 0.13;
    s.scene.updateMatrixWorld(true);
    const target = b.glassMesh.localToWorld(s.camera.position.clone().set(0, height, 0));
    s.controls.enableDamping = false;
    s.controls.target.copy(target);
    const position = (offset = 0) => {
      s.camera.position.copy(target).add(target.clone().set(Math.sin(angle + offset) * 1.04, 0.025, Math.cos(angle + offset) * 1.04));
      s.controls.update();
      s.camera.updateMatrixWorld(true);
    };
    position();
    b.setShow(false, false);
    b.setCO2(0);
    const rows = [['holo', 'emboss', 'nebula'], ['sparkle', 'shatter', 'vortex'], ['volume', 'volume', 'mat']];
    const layers = rows.flatMap((row, r) => row.map((finish, c) => ({
      id: `foil-${r}-${c}`, kind: 'rule', turn: (c - 1) * 34, y: height + (1 - r) * 0.081, rot: 0,
      size: 0.072, width: 0.072, finish, color: finish === 'emboss' ? '#d9ad3c' : '#ded5c1',
      volumeSubject: c === 1 ? 'emblem' : 'saturn', volumeMode: c === 1 ? 'rainbow' : 'reflection',
    })));
    s.label.set(layers);
    window.foilComparison = {
      configure(variant) {
        const moved = variant === 'light';
        b.setLight({ azimuth: angle * 180 / Math.PI + (moved ? -38 : 30), elevation: 8, intensity: 2 });
        position(variant === 'view' ? 0.20 : 0);
      },
      region(index, factor = 1.01) {
        const layer = s.label.layers[index];
        const uv = b.labelLayers.outline({ ...layer, size: layer.size * factor, width: layer.width * factor });
        const points = uv.map(p => b.glassMesh.localToWorld(p).project(s.camera));
        return [
          Math.min(...points.map(p => (p.x + 1) * 0.5)), Math.min(...points.map(p => (1 - p.y) * 0.5)),
          Math.max(...points.map(p => (p.x + 1) * 0.5)), Math.max(...points.map(p => (1 - p.y) * 0.5)),
        ];
      },
    };
  });
  // Each column uses the live Studio engine selection and the final PNG it exposes.
  const captures = [];
  for (const mode of requestedModes) {
    const start = performance.now();
    await page.evaluate(async ({ mode, samples }) => {
      window.foilComparison.configure('base');
      const s = window.__studio;
      await s.selectRenderer(mode);
      if (mode === 'temps-reel') return;
      s.pt.denoise = false;
      s.pt.bloom = 0;
      s.pt.resolution = 1;
      s.pt.bounces = 6;
      s.pt.maxSamples = samples;
    }, { mode, samples });
    await page.waitForFunction(({ mode, samples }) => {
      const { pt } = window.__studio;
      return mode === 'temps-reel' || pt.status === 'error' || pt.samples >= samples || window.foilErrors.length;
    }, { mode, samples }, { timeout: 180_000 });
    const capture = await page.evaluate(async (mode) => {
      const s = window.__studio;
      if (mode !== 'temps-reel' && (s.pt.status === 'error' || window.foilErrors.length)) {
        throw new Error(s.pt.error || window.foilErrors.join('\n'));
      }
      const frame = document.createElement('canvas');
      if (mode === 'temps-reel' || mode === 'three-gpu') {
        if (mode === 'temps-reel') {
          s.render();
          await s.renderer.backend.device.queue.onSubmittedWorkDone();
        } else {
          // Synchronize with the frame callback. The headless harness presents
          // into an offscreen texture, so read that texture instead of canvas.toBlob().
          await s.pt.capture();
        }
        const { w, h, b64 } = await window.__readCanvas();
        frame.width = w; frame.height = h;
        const pixels = Uint8ClampedArray.from(atob(b64), c => c.charCodeAt(0));
        frame.getContext('2d').putImageData(new ImageData(pixels, w, h), 0, 0);
      } else {
        const blob = await s.pt.capture();
        if (!blob) throw new Error('Capture du traceur indisponible.');
        const img = await createImageBitmap(blob);
        frame.width = img.width; frame.height = img.height;
        frame.getContext('2d').drawImage(img, 0, 0);
        img.close();
      }
      const bounds = [...Array(9)].map((_, i) => window.foilComparison.region(i, 1.12));
      const x = Math.floor(Math.min(...bounds.map(r => r[0])) * frame.width);
      const y = Math.floor(Math.min(...bounds.map(r => r[1])) * frame.height);
      const maxX = Math.ceil(Math.max(...bounds.map(r => r[2])) * frame.width);
      const maxY = Math.ceil(Math.max(...bounds.map(r => r[3])) * frame.height);
      const cut = document.createElement('canvas');
      cut.width = maxX - x; cut.height = maxY - y;
      const context = cut.getContext('2d');
      context.drawImage(frame, -x, -y);
      const pixels = context.getImageData(0, 0, cut.width, cut.height).data;
      let colorMin = 255, colorMax = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        colorMin = Math.min(colorMin, pixels[i], pixels[i + 1], pixels[i + 2]);
        colorMax = Math.max(colorMax, pixels[i], pixels[i + 1], pixels[i + 2]);
      }
      if (colorMax - colorMin < 50) throw new Error(`Capture uniforme pour ${mode}.`);
      return { png: cut.toDataURL(), samples: mode === 'temps-reel' ? null : s.pt.samples };
    }, mode);
    assert.deepEqual(errors, []);
    assert.deepEqual(await page.evaluate(() => window.foilErrors), []);
    captures.push({ ...capture, mode });
    console.log(mode, capture.samples ?? 'interactif', 'PASS', `${((performance.now() - start) / 1000).toFixed(1)} s`);
  }
  const plate = await page.evaluate(async (captures) => {
    const bitmaps = await Promise.all(captures.map(async ({ png }) => createImageBitmap(await (await fetch(png)).blob())));
    const width = Math.max(...bitmaps.map(i => i.width)), height = Math.max(...bitmaps.map(i => i.height));
    const canvas = document.createElement('canvas'), pad = 12;
    canvas.width = bitmaps.length * (width + pad) + pad; canvas.height = height + 52;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#171717'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#eee7d8'; ctx.font = '600 15px system-ui';
    const titles = { 'temps-reel': 'Temps réel WebGPU', mutracer: 'Mutracer', 'three-gpu': 'Three GPU' };
    captures.forEach((capture, i) => {
      const x = pad + i * (width + pad);
      const name = titles[capture.mode];
      ctx.fillText(capture.samples ? `${name} · ${capture.samples} échant.` : name, x, 24);
      ctx.drawImage(bitmaps[i], x, 37);
    });
    return canvas.toDataURL('image/png').split(',')[1];
  }, captures);
  const filename = requestedModes.length === modes.length ? 'foil-renderers.png' : `foil-renderers-${requestedModes.join('-')}.png`;
  fs.writeFileSync(`shots/${filename}`, Buffer.from(plate, 'base64'));
} finally {
  await browser.close();
}
