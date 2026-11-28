// PORT=5295 PW_GPU=1 VOLUME_SAMPLES=128 node tools/compare-custom-volumes.mjs
// Fichiers personnels : node tools/compare-custom-volumes.mjs logo.svg assemblage.glb
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { chromium } from 'playwright';
import { initScript, launchOptions } from './harness.mjs';

const samples = Number(process.env.VOLUME_SAMPLES ?? 128);
assert.ok(Number.isSafeInteger(samples) && samples > 0);
const engines = [
  ['temps-reel', 'Temps réel WebGPU'],
  ['mutracer', 'Mutracer'],
  ['three-gpu', 'Three GPU'],
];
const views = [
  [4, 'Vue de face · 4°'],
  [30, 'Vue oblique · 30°'],
];
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240" viewBox="0 0 240 240">
<path fill="#725ef9" fill-rule="evenodd" d="M35 181 55 64 122 29 202 60 181 103 142 85 130 139 168 157 145 201 90 183 66 214Z M81 102 L122 78 108 134 76 147Z"/>
<path fill="#ee6b2f" d="M192 128 225 140 215 172 182 160Z"/>
</svg>`;
const localSubjects = await Promise.all(process.argv.slice(2).map(async (filePath, index) => {
  const name = basename(filePath);
  const extension = extname(name).toLowerCase();
  assert.ok(['.svg', '.glb'].includes(extension), `Format attendu : SVG ou GLB (${name}).`);
  const slug = basename(name, extname(name)).normalize('NFKD').replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 48);
  return {
    id: `importe-${index + 1}-${slug || 'sujet'}-${extension.slice(1)}`,
    title: `Sujet importé · ${extension.slice(1).toUpperCase()}`,
    detail: name,
    file: {
      name,
      mimeType: extension === '.svg' ? 'image/svg+xml' : 'model/gltf-binary',
      buffer: await readFile(filePath),
    },
  };
}));

async function makeGlb(page) {
  const bytes = await page.evaluate(async () => {
    const { BoxGeometry, ExtrudeGeometry, Group, Mesh, MeshStandardMaterial, Shape, TorusGeometry } = await import('three/webgpu');
    const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js');
    const group = new Group();
    function add(name, geometry, color, x, y, z) {
      const piece = new Mesh(geometry, new MeshStandardMaterial({ color }));
      piece.name = name;
      piece.position.set(x, y, z);
      group.add(piece);
      return piece;
    }
    const arm = new Shape();
    arm.moveTo(-0.76, -0.50);
    arm.lineTo(-0.55, 0.50);
    arm.lineTo(-0.29, 0.57);
    arm.lineTo(-0.35, -0.18);
    arm.lineTo(0.49, -0.52);
    arm.lineTo(0.37, -0.74);
    arm.closePath();
    add('Équerre arrière', new ExtrudeGeometry(arm, { depth: 0.24, bevelEnabled: false }), '#759bff', 0, 0, -0.65);
    add('Anneau avant', new TorusGeometry(0.34, 0.105, 16, 48), '#f3ac4c', 0.22, 0.19, 0.45).rotation.y = 0.20;
    add('Pointe intermédiaire', new BoxGeometry(0.19, 0.35, 0.22), '#ea537e', 0.58, -0.33, 0).rotation.z = -0.44;
    return Array.from(new Uint8Array(await new GLTFExporter().parseAsync(group, { binary: true })));
  });
  const glb = Buffer.from(bytes);
  assert.equal(glb.toString('ascii', 0, 4), 'glTF');
  const metadata = JSON.parse(glb.toString('utf8', 20, 20 + glb.readUInt32LE(12)));
  assert.equal(metadata.meshes.length, 3);
  return glb;
}

const browser = await chromium.launch(launchOptions());
async function openStudio() {
  const page = await browser.newPage({ viewport: { width: 820, height: 640 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    const { type, value } = { type: message.type(), value: message.text() };
    if (type === 'error' && !/favicon|404/.test(value)
      || type === 'warning' && /WGSL|invalid|validation|shader module/i.test(value)) {
      errors.push(value);
      console.error(value.slice(0, 1200));
    }
  });
  await page.addInitScript(initScript);
  await page.addInitScript(() => {
    window.volumeGpuErrors = [];
    const requestDevice = GPUAdapter.prototype.requestDevice;
    GPUAdapter.prototype.requestDevice = async function (...args) {
      const device = await requestDevice.apply(this, args);
      device.addEventListener('uncapturederror', event => window.volumeGpuErrors.push(event.error.message));
      return device;
    };
  });
  const url = `http://localhost:${process.env.PORT ?? 5173}/dist/studio.html?noloop&nots&nossr&miroir=0&givre=0&buee=0&gouttes=0`;
  await page.goto(url);
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 120_000 });
  const adapter = await page.evaluate(async () => {
    const s = window.__studio;
    if (!s.renderer.backend.isWebGPUBackend) throw new Error('Ce comparatif exige WebGPU.');
    s.seek(0);
    s.setResolution(1);
    s.bs.image.configure({ ...s.bs.image.currentFlags, dof: false, traa: false, ssr: false, bloom: false, lens: false, godrays: false });
    await s.bs.image.prepare();
    window.volumeRealtimeContext = window.__fakeCtx;
    const info = (await navigator.gpu.requestAdapter())?.info;
    return info && { vendor: info.vendor, architecture: info.architecture, fallback: info.isFallbackAdapter };
  });
  if (process.env.PW_GPU === '1') assert.equal(adapter?.fallback, false, 'Adaptateur GPU matériel attendu.');
  await page.locator('#more').click();
  return { page, errors, adapter };
}

try {
  const { page, errors, adapter } = await openStudio();
  console.log('WebGPU', adapter);
  const subjects = localSubjects.length ? localSubjects : [
    { id: 'svg', title: 'Logo SVG ajouré', detail: 'Silhouette asymétrique · découpe et élément détaché',
      file: { name: 'logo-ajoure.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(svg) } },
    { id: 'glb', title: 'Sujet GLB à trois pièces', detail: 'Anneau avant · pointe médiane · équerre arrière',
      file: { name: 'assemblage-profond.glb', mimeType: 'model/gltf-binary', buffer: await makeGlb(page) } },
  ];
  const fixtures = process.env.VOLUME_FIXTURES?.split(',') ?? ['svg', 'glb'];
  for (const subject of subjects.filter(subject => localSubjects.length || fixtures.includes(subject.id))) {
    await page.evaluate(() => window.__studio.selectRenderer('temps-reel'));
    await page.locator('#asset-sample').selectOption('');
    await page.locator('#asset-sample').selectOption('medaillon');
    await page.locator('#asset-part').selectOption('1');
    assert.equal(await page.locator('#asset-finish').inputValue(), 'volume');
    await page.locator('#asset-volume-file').setInputFiles(subject.file);
    await page.waitForFunction(name => document.querySelector('#asset-volume-name')?.textContent.trim() === name, subject.file.name);
    await page.evaluate(() => window.__studio.bs.prepare());
    const captures = [];
    for (const [angle, view] of views) {
      for (const [mode, engine] of engines) {
        const started = performance.now();
        await page.evaluate(async ({ angle, mode, samples }) => {
          const { Box3 } = await import('three/webgpu');
          const s = window.__studio;
          await s.selectRenderer('temps-reel');
          const seal = s.bs.importedRoot.getObjectByName('Sceau volumétrique');
          const bounds = new Box3().setFromObject(seal);
          const center = bounds.getCenter(s.controls.target.clone());
          const diameter = bounds.max.x - bounds.min.x;
          const distance = diameter * 0.88 / Math.tan(s.camera.fov * Math.PI / 360);
          const yaw = angle * Math.PI / 180;
          s.controls.enableDamping = false;
          s.controls.target.copy(center);
          s.camera.position.copy(center).add(center.clone().set(Math.sin(yaw) * distance, 0.05 * distance, Math.cos(yaw) * distance));
          s.controls.update();
          s.camera.updateMatrixWorld(true);
          if (mode === 'temps-reel') {
            await s.bs.prepare();
            return;
          }
          await s.selectRenderer(mode);
          s.pt.denoise = false;
          s.pt.bloom = 0;
          s.pt.resolution = 1;
          s.pt.bounces = 6;
          s.pt.maxSamples = samples;
        }, { angle, mode, samples });
        await page.waitForFunction(({ mode, samples }) => {
          const { pt } = window.__studio;
          return mode === 'temps-reel' || pt.status === 'error' || pt.samples >= samples || window.volumeGpuErrors.length;
        }, { mode, samples }, { timeout: 300_000 });
        const capture = await page.evaluate(async ({ mode, builtInFixture }) => {
          const s = window.__studio;
          if (mode !== 'temps-reel' && s.pt.status === 'error') throw new Error(s.pt.error);
          if (window.volumeGpuErrors.length) throw new Error(window.volumeGpuErrors.join('\n'));
          const frame = document.createElement('canvas');
          if (mode === 'mutracer') {
            const blob = await s.pt.capture();
            if (!blob) throw new Error('Capture Mutracer indisponible.');
            const bitmap = await createImageBitmap(blob);
            frame.width = bitmap.width;
            frame.height = bitmap.height;
            frame.getContext('2d').drawImage(bitmap, 0, 0);
            bitmap.close();
          } else {
            if (mode === 'temps-reel') {
              for (let frame = 0; frame < 3; frame++) {
                s.render();
                await s.renderer.backend.device.queue.onSubmittedWorkDone();
                await new Promise(resolve => requestAnimationFrame(resolve));
              }
              // Après un passage par Three GPU, le harnais garde la référence
              // au canvas du traceur. Reprendre celle du Studio.
              window.__fakeCtx = window.volumeRealtimeContext;
            } else {
              // La présentation headless du harnais est une texture hors écran.
              await s.pt.capture();
            }
            const { w, h, b64 } = await window.__readCanvas();
            frame.width = w;
            frame.height = h;
            const pixels = Uint8ClampedArray.from(atob(b64), byte => byte.charCodeAt(0));
            frame.getContext('2d').putImageData(new ImageData(pixels, w, h), 0, 0);
          }
          const crop = document.createElement('canvas');
          const side = Math.min(frame.width, frame.height) * 0.73;
          crop.width = crop.height = 420;
          const ctx = crop.getContext('2d');
          ctx.drawImage(frame, (frame.width - side) / 2, (frame.height - side) / 2, side, side, 0, 0, 420, 420);
          const pixels = ctx.getImageData(120, 120, 180, 180).data;
          let low = 255;
          let high = 0;
          let hologramPixels = 0;
          for (let i = 0; i < pixels.length; i += 4) {
            const luminance = 0.21 * pixels[i] + 0.72 * pixels[i + 1] + 0.07 * pixels[i + 2];
            low = Math.min(low, luminance);
            high = Math.max(high, luminance);
            if (pixels[i + 1] > 120 && pixels[i + 1] - pixels[i] > 10 && pixels[i + 2] - pixels[i] > 7) hologramPixels++;
          }
          if (high - low < 40) throw new Error(`Sceau uniforme pour ${mode}.`);
          if (builtInFixture && hologramPixels < 400) throw new Error(`Sujet mal cadré pour ${mode}.`);
          return { png: crop.toDataURL(), samples: mode === 'temps-reel' ? null : s.pt.samples };
        }, { mode, builtInFixture: localSubjects.length === 0 });
        assert.deepEqual(errors, []);
        assert.deepEqual(await page.evaluate(() => window.volumeGpuErrors), []);
        if (mode !== 'temps-reel') assert.ok(capture.samples >= samples);
        captures.push({ ...capture, engine, view });
        console.log(subject.id, angle, mode, capture.samples ?? 'interactif', `${((performance.now() - started) / 1000).toFixed(1)} s`);
      }
    }
    for (let i = 0; i < engines.length; i++) assert.notEqual(captures[i].png, captures[i + engines.length].png);
    const png = await page.evaluate(async ({ title, detail, captures }) => {
      const sheet = document.createElement('canvas');
      const side = 420;
      const gap = 16;
      const rowHeight = 482;
      sheet.width = 3 * side + 4 * gap;
      sheet.height = 2 * rowHeight + 100;
      const ctx = sheet.getContext('2d');
      ctx.fillStyle = '#141519';
      ctx.fillRect(0, 0, sheet.width, sheet.height);
      ctx.fillStyle = '#f4f0e8';
      ctx.font = '600 31px system-ui';
      ctx.fillText(title, gap, 40);
      ctx.fillStyle = '#bfc1c9';
      ctx.font = '17px system-ui';
      ctx.fillText(detail, gap, 68);
      for (const [i, capture] of captures.entries()) {
        const x = gap + (i % 3) * (side + gap);
        const y = 86 + Math.floor(i / 3) * rowHeight;
        ctx.fillStyle = '#bfc1c9';
        ctx.font = '16px system-ui';
        if (i % 3 === 0) ctx.fillText(capture.view, x, y + 17);
        const image = await createImageBitmap(await (await fetch(capture.png)).blob());
        ctx.drawImage(image, x, y + 26);
        image.close();
        ctx.fillStyle = '#f4f0e8';
        ctx.font = '600 17px system-ui';
        ctx.fillText(capture.samples ? `${capture.engine} · ${capture.samples} échant./pixel` : capture.engine, x, y + 468);
      }
      return sheet.toDataURL('image/png').split(',')[1];
    }, { title: subject.title, detail: subject.detail, captures });
    await writeFile(new URL(`../shots/hologramme-volume-${subject.id}.png`, import.meta.url), Buffer.from(png, 'base64'));
  }
} finally {
  await browser.close();
}
