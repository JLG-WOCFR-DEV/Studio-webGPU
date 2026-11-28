// PORT=5295 PW_GPU=1 node tools/compare-glb-relief.mjs
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { initScript, launchOptions } from './harness.mjs';

const samples = Number(process.env.RELIEF_SAMPLES ?? 128);
assert.ok(Number.isSafeInteger(samples) && samples > 0);
const models = [
  ['temps-reel', 'Temps réel WebGPU'],
  ['mutracer', 'Mutracer'],
  ['three-gpu', 'Three GPU'],
];
const browser = await chromium.launch(launchOptions());
try {
  const page = await browser.newPage({ viewport: { width: 720, height: 480 }, deviceScaleFactor: 1 });
  const issues = [];
  page.on('pageerror', error => issues.push(error.message));
  page.on('console', msg => {
    const value = msg.text();
    if (msg.type() === 'error' && !/favicon|404/.test(value)
      || msg.type() === 'warning' && /WGSL|shader module|invalid.*GPU/i.test(value)) issues.push(value);
  });
  await page.addInitScript(initScript);
  await page.addInitScript(() => {
    window.reliefGpuErrors = [];
    const original = GPUAdapter.prototype.requestDevice;
    GPUAdapter.prototype.requestDevice = async function (...args) {
      const device = await original.apply(this, args);
      device.addEventListener('uncapturederror', event => window.reliefGpuErrors.push(event.error.message));
      return device;
    };
  });
  await page.goto(`http://localhost:${process.env.PORT ?? 5173}/dist/studio.html?noloop&nots&nossr&miroir=0&givre=0&buee=0&gouttes=0`);
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 120_000 });
  const { glb, png, adapter } = await page.evaluate(async () => {
    const { Group, Mesh, MeshStandardMaterial } = await import('three/webgpu');
    const { RoundedBoxGeometry } = await import('three/addons/geometries/RoundedBoxGeometry.js');
    const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js');
    const s = window.__studio;
    if (!s.renderer.backend.isWebGPUBackend) throw new Error('WebGPU requis.');
    s.seek(0);
    s.setResolution(1);
    s.bs.image.configure({ ...s.bs.image.currentFlags, dof: false, traa: false, ssr: false, bloom: false, lens: false, godrays: false });
    await s.bs.image.prepare();
    window.reliefRealtimeContext = window.__fakeCtx;
    const info = (await navigator.gpu.requestAdapter())?.info;
    const group = new Group();
    for (const [name, color, x] of [['Plaque nickel', '#b9bac0', -.53], ['Plaque cuivre', '#cd9269', .53]]) {
      const mesh = new Mesh(
        new RoundedBoxGeometry(1, 1.12, .16, 4, .055),
        new MeshStandardMaterial({ color, metalness: .38, roughness: .37 }),
      );
      mesh.name = name;
      mesh.position.x = x;
      group.add(mesh);
    }
    // Une carte de hauteur en niveaux de gris, avec des crêtes arrondies et une période entière.
    const height = document.createElement('canvas');
    height.width = height.height = 256;
    const ctx = height.getContext('2d');
    const pixels = ctx.createImageData(256, 256);
    for (let y = 0; y < 256; y++) {
      for (let x = 0; x < 256; x++) {
        const i = (y * 256 + x) * 4;
        const u = (x + .5) / 256;
        const v = (y + .5) / 256;
        const ridge = Math.cos(2 * Math.PI * (5 * u + 5 * Math.abs(v - .5)));
        pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = 128 + 120 * ridge;
        pixels.data[i + 3] = 255;
      }
    }
    ctx.putImageData(pixels, 0, 0);
    return {
      glb: Array.from(new Uint8Array(await new GLTFExporter().parseAsync(group, { binary: true }))),
      png: height.toDataURL().split(',')[1],
      adapter: info && { vendor: info.vendor, architecture: info.architecture, fallback: info.isFallbackAdapter },
    };
  });
  if (process.env.PW_GPU === '1') assert.equal(adapter?.fallback, false, 'Adaptateur GPU matériel attendu.');
  console.log('WebGPU', adapter);
  await page.locator('#more').click();
  await page.locator('#asset-file').setInputFiles({
    name: 'plaques-nickel-cuivre.glb', mimeType: 'model/gltf-binary', buffer: Buffer.from(glb),
  });
  await page.waitForFunction(() => document.querySelectorAll('#asset-part option').length === 3);
  console.log('GLB importé', await page.locator('#asset-part option').allTextContents());
  const size = page.locator('#asset-size');
  await size.fill('32');
  await size.dispatchEvent('change');
  await page.evaluate(async () => {
    const { Box3, Vector3 } = await import('three/webgpu');
    const s = window.__studio;
    const bounds = new Box3().setFromObject(s.bs.importedRoot);
    const center = bounds.getCenter(new Vector3());
    const diameter = bounds.max.x - bounds.min.x;
    const distance = diameter * .65 / (s.camera.aspect * Math.tan(s.camera.fov * Math.PI / 360));
    s.controls.enableDamping = false;
    s.controls.target.copy(center);
    s.camera.position.copy(center).add(new Vector3(.05, .07, 1).multiplyScalar(distance));
    s.controls.update();
    s.camera.updateMatrixWorld(true);
    s.bs.stage.backlight.disk.visible = false;
    s.bs.setLight({ intensity: 2.5, azimuth: 55, elevation: 21, warmth: 0 });
    await s.bs.prepare();
  });

  const captures = [];
  let baseMaterials;
  for (const relief of [false, true]) {
    if (relief) {
      await page.evaluate(() => window.__studio.selectRenderer('temps-reel'));
      const part = page.locator('#asset-part');
      await part.selectOption('0');
      await page.locator('#asset-relief-trigger').click();
      await page.locator("#asset-relief-palette [data-relief='hammered']").click();
      await setRelief(2.7, 3);
      await part.selectOption('1');
      await page.locator('#asset-relief-file').setInputFiles({
        name: 'chevrons.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64'),
      });
      await page.waitForFunction(() => document.querySelector('#asset-relief-trigger').textContent.includes('chevrons.png'));
      await setRelief(2.7, 2);
    }
    const materials = await page.evaluate(() => {
      const entries = [];
      window.__studio.bs.importedRoot.traverse(object => {
        if (!object.isMesh) return;
        const { color, metalness, roughness, normalMap } = object.material;
        entries.push({ name: object.name, color: color.getHex(), metalness, roughness, normalMap: normalMap?.repeat.x ?? null });
      });
      return entries;
    });
    assert.deepEqual(materials.map(material => material.normalMap), relief ? [3, 2] : [null, null]);
    const substrate = materials.map(({ normalMap, ...material }) => material);
    if (relief) assert.deepEqual(substrate, baseMaterials);
    else baseMaterials = substrate;
    for (const [mode, engine] of models) {
      const started = performance.now();
      await page.evaluate(async ({ mode, samples }) => {
        const s = window.__studio;
        await s.selectRenderer(mode);
        if (mode === 'temps-reel') {
          await s.bs.prepare();
        } else {
          s.pt.denoise = false;
          s.pt.bloom = 0;
          s.pt.resolution = 1;
          s.pt.bounces = 6;
          s.pt.maxSamples = samples;
        }
      }, { mode, samples });
      await page.waitForFunction(({ mode, samples }) => {
        const { pt } = window.__studio;
        return mode === 'temps-reel' || pt.status === 'error' || pt.samples >= samples || window.reliefGpuErrors.length;
      }, { mode, samples }, { timeout: 300_000 });
      const frame = await page.evaluate(async mode => {
        const s = window.__studio;
        if (mode !== 'temps-reel' && s.pt.status === 'error') throw new Error(s.pt.error);
        if (window.reliefGpuErrors.length) throw new Error(window.reliefGpuErrors.join('\n'));
        const frame = document.createElement('canvas');
        const ctx = frame.getContext('2d');
        if (mode === 'mutracer') {
          const bitmap = await createImageBitmap(await s.pt.capture());
          frame.width = bitmap.width;
          frame.height = bitmap.height;
          ctx.drawImage(bitmap, 0, 0);
          bitmap.close();
        } else {
          if (mode === 'temps-reel') {
            for (let frame = 0; frame < 3; frame++) {
              s.render();
              await s.renderer.backend.device.queue.onSubmittedWorkDone();
              await new Promise(resolve => requestAnimationFrame(resolve));
            }
            window.__fakeCtx = window.reliefRealtimeContext;
          } else {
            await s.pt.capture();
          }
          const { w, h, b64 } = await window.__readCanvas();
          frame.width = w;
          frame.height = h;
          const pixels = Uint8ClampedArray.from(atob(b64), byte => byte.charCodeAt(0));
          ctx.putImageData(new ImageData(pixels, w, h), 0, 0);
        }
        return { png: frame.toDataURL(), samples: mode === 'temps-reel' ? null : s.pt.samples };
      }, mode);
      assert.deepEqual(issues, []);
      assert.deepEqual(await page.evaluate(() => window.reliefGpuErrors), []);
      if (mode !== 'temps-reel') assert.ok(frame.samples >= samples);
      captures.push({ ...frame, engine });
      console.log(relief ? 'Avec relief' : 'Sans relief', engine, frame.samples ?? 'interactif', `${((performance.now() - started) / 1000).toFixed(1)} s`);
    }
  }
  const sheet = await page.evaluate(async ({ captures, adapter }) => {
    const sheet = document.createElement('canvas');
    const width = 520;
    const height = 300;
    const gap = 18;
    const row = 368;
    sheet.width = 3 * width + 4 * gap;
    sheet.height = 2 * row + 150;
    const ctx = sheet.getContext('2d');
    ctx.fillStyle = '#17191d';
    ctx.fillRect(0, 0, sheet.width, sheet.height);
    ctx.fillStyle = '#f6f4f1';
    ctx.font = '600 32px system-ui';
    ctx.fillText('Motifs en relief sur les pièces d’un GLB importé', gap, 43);
    ctx.fillStyle = '#c4c7ce';
    ctx.font = '18px system-ui';
    ctx.fillText('Nickel martelé à gauche · Cuivre avec carte de hauteur PNG à chevrons à droite', gap, 73);
    ctx.fillText(`GLB 32 mm · Cadrage et éclairage fixes · WebGPU ${adapter?.vendor?.toUpperCase() ?? ''} ${adapter?.architecture ?? ''}`, gap, 102);
    for (const [i, capture] of captures.entries()) {
      const x = gap + (i % 3) * (width + gap);
      const y = 128 + Math.floor(i / 3) * row;
      ctx.fillStyle = '#f6f4f1';
      ctx.font = '600 18px system-ui';
      if (i % 3 === 0) ctx.fillText(i < 3 ? 'Témoin sans relief' : 'Motifs en relief', gap, y + 17);
      const image = await createImageBitmap(await (await fetch(capture.png)).blob());
      const cropW = image.width * .85;
      const cropH = cropW * height / width;
      ctx.drawImage(image, (image.width - cropW) / 2, (image.height - cropH) / 2, cropW, cropH, x, y + 26, width, height);
      image.close();
      ctx.fillStyle = '#c4c7ce';
      ctx.fillText(capture.samples ? `${capture.engine} · ${capture.samples} éch./pixel` : capture.engine, x, y + 345);
    }
    const meanDifference = (x, y1, y2) => {
      const a = ctx.getImageData(x, y1, 100, 100).data;
      const b = ctx.getImageData(x, y2, 100, 100).data;
      let sum = 0;
      for (let i = 0; i < a.length; i += 4) {
        for (let c = 0; c < 3; c++) sum += Math.abs(a[i + c] - b[i + c]);
      }
      return sum / (a.length * .75);
    };
    const differences = captures.slice(0, 3).map(({ engine }, index) => {
      const x = gap + index * (width + gap);
      return { engine, nickel: meanDifference(x + 75, 234, 234 + row), cuivre: meanDifference(x + 325, 234, 234 + row) };
    });
    return { base64: sheet.toDataURL('image/png').split(',')[1], differences };
  }, { captures, adapter });
  console.table(sheet.differences);
  for (const { engine, nickel, cuivre } of sheet.differences) {
    assert.ok(nickel > .5 && cuivre > .5, `${engine}: les deux pièces doivent réagir au relief.`);
  }
  await writeFile(new URL('../shots/relief-glb-moteurs.png', import.meta.url), Buffer.from(sheet.base64, 'base64'));

  async function setRelief(strength, tiling) {
    await page.evaluate(({ strength, tiling }) => {
      for (const [id, value] of [['strength', strength], ['tiling', tiling]]) {
        const input = document.querySelector(`#asset-relief-${id}`);
        if (input.disabled) throw new Error(`Réglage ${id} indisponible.`);
        input.value = value;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }, { strength, tiling });
  }
} finally {
  await browser.close();
}
