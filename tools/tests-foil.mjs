// Serveur de développement lancé : node tools/tests-foil.mjs (PORT, PW_GPU et PW_CHROMIUM comme dans harness.mjs).
// FOIL_SHOTS=1 écrit une planche des pixels capturés dans shots/foil-finishes.png.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import fs from 'node:fs';
import { initScript, launchOptions } from './harness.mjs';

const finishes = ['holo', 'emboss', 'nebula', 'sparkle', 'shatter', 'vortex', 'volume'];
const saveShots = process.env.FOIL_SHOTS === '1';
const errors = [];
const browser = await chromium.launch(launchOptions());

/** Distance moyenne RGB et proportion de pixels dont au moins un canal diffère de plus de trois niveaux. */
function difference(a, b, c, d) {
  assert.deepEqual([a.width, a.height], [b.width, b.height]);
  let total = 0, changed = 0;
  for (let i = 0; i < a.rgba.length; i += 4) {
    let largest = 0;
    for (let channel = 0; channel < 3; channel++) {
      const j = i + channel;
      const control = c ? c.rgba[j] - d.rgba[j] : 0;
      const delta = Math.abs(a.rgba[j] - b.rgba[j] - control);
      total += delta;
      largest = Math.max(largest, delta);
    }
    if (largest > 3) changed++;
  }
  return { mean: total / (a.width * a.height * 3), changed: changed / (a.width * a.height) };
}

function chroma({ rgba }) {
  let color = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    color += Math.max(rgba[i], rgba[i + 1], rgba[i + 2]) - Math.min(rgba[i], rgba[i + 1], rgba[i + 2]);
  }
  return 4 * color / rgba.length;
}

try {
  const page = await browser.newPage({ viewport: { width: 1000, height: 660 }, deviceScaleFactor: 1 });
  await page.addInitScript(initScript);
  await page.addInitScript(() => {
    window.foilGpuErrors = [];
    const requestDevice = GPUAdapter.prototype.requestDevice;
    GPUAdapter.prototype.requestDevice = async function (descriptor) {
      const device = await requestDevice.call(this, descriptor);
      device.addEventListener('uncapturederror', (e) => window.foilGpuErrors.push(e.error.message));
      return device;
    };
  });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if ((m.type() === 'error' || /wgsl|shader compilation|createShaderModule|invalid renderpipeline/i.test(m.text()))
      && !/\/favicon\.ico$/.test(m.location().url)) errors.push(m.text());
  });
  await page.goto(`http://localhost:${process.env.PORT ?? 5173}/dist/studio.html?noloop&nots&nossr&miroir=0&givre=0&buee=0&gouttes=0`);
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 120_000 });

  const foil = await page.evaluate(async () => {
    const s = window.__studio, b = s.bs;
    if (!s.renderer.backend.isWebGPUBackend) throw new Error('Le test exige un renderer WebGPU.');
    s.seek(0);
    s.setResolution(1);
    b.image.configure({ ...b.image.currentFlags, dof: false, traa: false, ssr: false, bloom: false, lens: false, godrays: false });
    await b.image.prepare();
    const angle = b.labelLayers.frame.frontU * 2 * Math.PI;
    const y = b.bottle.labelBottom + 0.10;
    s.scene.updateMatrixWorld(true);
    const centre = b.glassMesh.localToWorld(s.camera.position.clone().set(0, y, 0));
    s.controls.enableDamping = false;
    s.controls.target.copy(centre);
    s.camera.position.copy(centre).add(centre.clone().set(Math.sin(angle) * 0.92, 0, Math.cos(angle) * 0.92));
    s.controls.update();
    s.camera.updateMatrixWorld(true);
    b.setShow(false, false);
    b.setCO2(0);
    const layer = { id: 'bande-teinte', kind: 'rule', turn: 0, y, rot: 0, size: 0.16, width: 0.21, color: '#d0c7b2', finish: 'mat' };
    s.label.set([layer]);
    const visibleLayer = s.label.layers[0];
    const defaults = [visibleLayer.prismPattern, visibleLayer.embossMode, visibleLayer.volumeMode, visibleLayer.volumeSubject];
    const bounds = (factor) => {
      const outline = b.labelLayers.outline({ ...visibleLayer, id: 'cadre-mesure', width: layer.width * factor, size: layer.size * factor });
      const ndc = outline.map((point) => b.glassMesh.localToWorld(point).project(s.camera));
      return [Math.min(...ndc.map((p) => (p.x + 1) / 2)), Math.min(...ndc.map((p) => (1 - p.y) / 2)),
        Math.max(...ndc.map((p) => (p.x + 1) / 2)), Math.max(...ndc.map((p) => (1 - p.y) / 2))];
    };
    // La mesure évite les bords du calque. La planche cadre aussi le relief dessiné sur ces bords.
    return { azimuth: angle * 180 / Math.PI, roi: bounds(0.74), artwork: bounds(1.2), defaults };
  });
  assert.deepEqual(foil.defaults, ['parallel', 'raised', 'reflection', 'saturn'], 'Une ancienne étiquette charge les variantes standard.');

  await page.locator('#label-btn').click();
  await page.locator('#l-list button.sel').click();
  const menu = page.locator('#l-finish');
  const color = page.locator('#l-color');
  const pattern = page.locator('#l-pattern');
  const patternAngle = page.locator('#l-pattern-angle');
  const patternScale = page.locator('#l-pattern-scale');
  const eye = page.locator('#l-list button.eye');
  const adjust = (input, value) => input.evaluate((control, raw) => {
    control.value = String(raw);
    control.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);

  async function capture(offset = -32, keepArtwork = false, elevation = 18) {
    const frame = await page.evaluate(async ({ azimuth, elevation, roi, artwork }) => {
      const s = window.__studio;
      s.bs.setLight({ azimuth, elevation, intensity: 2 });
      for (let i = 0; i < 2; i++) {
        s.render();
        await s.renderer.backend.device.queue.onSubmittedWorkDone();
      }
      const frame = await window.__readCanvas();
      const raw = atob(frame.b64);
      const crop = (rect) => {
        const left = Math.max(0, Math.ceil(rect[0] * frame.w));
        const top = Math.max(0, Math.ceil(rect[1] * frame.h));
        const width = Math.min(frame.w, Math.floor(rect[2] * frame.w)) - left;
        const height = Math.min(frame.h, Math.floor(rect[3] * frame.h)) - top;
        const rows = Array.from({ length: height }, (_, row) => {
          const start = ((top + row) * frame.w + left) * 4;
          return raw.slice(start, start + width * 4);
        });
        return { width, height, b64: btoa(rows.join('')) };
      };
      return { sample: crop(roi), picture: artwork ? crop(artwork) : null };
    }, { roi: foil.roi, azimuth: foil.azimuth + offset, elevation, artwork: keepArtwork ? foil.artwork : null });
    assert.ok(frame.sample.width > 32 && frame.sample.height > 32, 'Le décalque doit couvrir au moins 32 × 32 pixels dans la scène témoin.');
    assert.deepEqual([...errors, ...await page.evaluate(() => window.foilGpuErrors)], [], 'Le rendu doit compiler sans erreur WebGPU.');
    const decode = ({ width, height, b64 }) => ({ width, height, rgba: Buffer.from(b64, 'base64') });
    return { ...decode(frame.sample), picture: frame.picture && decode(frame.picture) };
  }

  const matte = await capture(-32, saveShots);
  const matteMoved = await capture(32);
  await eye.click();
  const bareGlass = await capture();
  await eye.click();
  const coverage = difference(matte, bareGlass);
  assert.ok(coverage.changed > 0.5, `Le contrôle source doit voir le calque sur le verre ${JSON.stringify({ ...coverage, roi: foil.roi })}`);

  const cards = [matte];
  for (const finish of finishes) {
    await menu.selectOption(finish);
    assert.equal(await page.evaluate(() => window.__studio.label.layers[0].finish), finish);
    assert.equal(await pattern.isVisible(), finish !== 'emboss', `${finish}: contrôles du motif`);
    await color.fill('#d0c7b2'); // Même encre pour comparer les finitions indépendamment de la teinte présélectionnée.
    const image = await capture(-32, saveShots || finish === 'emboss');
    const contrast = difference(image, matte);
    assert.ok(contrast.changed > 0.005, `${finish}: finition indiscernable de l’encre mate ${JSON.stringify(contrast)}`);
    for (let i = 1; i < cards.length; i++) {
      const distinct = difference(image, cards[i]);
      assert.ok(distinct.changed > 0.005, `${finish} et ${finishes[i - 1]} ont le même rendu ${JSON.stringify(distinct)}`);
    }
    cards.push(image);
    if (finish === 'emboss') {
      await page.locator('#l-emboss-mode').selectOption('recessed');
      const recess = difference((await capture(-32, true)).picture, image.picture);
      assert.ok(recess.changed > 0.003, `Le contour doit varier entre relief et creux ${JSON.stringify(recess)}`);
      const metal = page.locator('#l-emboss-metal');
      await metal.selectOption('silver');
      assert.equal(await color.inputValue(), '#cfd3d8');
      await metal.selectOption('gold');
      assert.equal(await color.inputValue(), '#d9ad3c');
      await color.fill('#b37c41');
      assert.equal(await metal.inputValue(), 'custom');
      console.log('PASS gaufrage en creux et teinte du métal', recess);
    }
    if (finish === 'volume') {
      assert.ok(difference(image, bareGlass).changed > 0.5, 'Le volume doit être visible contre le verre sans étiquette.');
      await adjust(patternScale, 1);
      const replay = difference(await capture(), image);
      assert.ok(replay.changed > 0.005, `Le sceau doit montrer un motif redimensionnable ${JSON.stringify(replay)}`);
      await adjust(patternScale, 0);
      await page.locator('#l-volume-mode').selectOption('rainbow');
      const rainbow = await capture();
      const mode = difference(rainbow, image);
      assert.ok(mode.changed > 0.01, `Le mode arc-en-ciel doit modifier le sceau ${JSON.stringify(mode)}`);
      await page.locator('#l-volume-subject').selectOption('emblem');
      const subject = difference(await capture(), rainbow);
      assert.ok(subject.changed > 0.01, `Le sujet Emblème doit se distinguer de Saturne ${JSON.stringify(subject)}`);
      await page.waitForFunction(() => {
        const saved = JSON.parse(localStorage.getItem('studio.etiquette.calques') ?? 'null')?.layers[0];
        return saved?.volumeMode === 'rainbow' && saved?.volumeSubject === 'emblem' && saved?.embossMode === 'recessed';
      });
      console.log('PASS mode arc-en-ciel et sujet Emblème', { mode, subject });
    }
    if (finish === 'holo') {
      const moved = await capture(32);
      const opticalResponse = difference(moved, image, matteMoved, matte);
      assert.ok(opticalResponse.changed > 0.025, `Le prisme doit réagir au déplacement de la lampe ${JSON.stringify(opticalResponse)}`);
      console.log('PASS réponse prismatique au déplacement de la lampe', opticalResponse);

      await adjust(patternAngle, 65);
      await adjust(patternScale, 1);
      assert.deepEqual(await page.evaluate(() => {
        const l = window.__studio.label.layers[0];
        return [l.patternAngle, l.patternScale];
      }), [65, 2]);
      const edited = difference(await capture(), image);
      assert.ok(edited.changed > 0.005, `Les réglages du motif doivent modifier le rendu ${JSON.stringify(edited)}`);
      await adjust(patternAngle, 0);
      await adjust(patternScale, 0);

      const prism = page.locator('#l-prism-pattern');
      assert.equal(await page.evaluate(() => window.__studio.bs.labelLayers.finishCenters), null);
      await prism.selectOption('concentric');
      const circular = await capture();
      assert.ok(await page.evaluate(() => !!window.__studio.bs.labelLayers.finishCenters));
      await prism.selectOption('radial');
      const radial = await capture();
      const concentricResult = difference(circular, image);
      const radialResult = difference(radial, circular);
      assert.ok(concentricResult.changed > 0.005, `Les réseaux concentrique et parallèle doivent différer ${JSON.stringify(concentricResult)}`);
      assert.ok(radialResult.changed > 0.005, `Les réseaux radial et concentrique doivent différer ${JSON.stringify(radialResult)}`);
      await prism.selectOption('parallel');
      assert.equal(await page.evaluate(() => window.__studio.bs.labelLayers.finishCenters), null);
      console.log('PASS réseaux concentrique et radial', { concentricResult, radialResult });

      if (saveShots) {
        let best = { score: chroma(image), offset: -32, elevation: 18, picture: image.picture };
        for (const offset of [-58, -43, -30, 30, 43]) {
          const candidate = await capture(offset, true, 5);
          const score = chroma(candidate);
          if (score > best.score) best = { score, offset, elevation: 5, picture: candidate.picture };
        }
        image.picture = best.picture;
        if (best.elevation !== 18) {
          await menu.selectOption('mat');
          matte.picture = (await capture(best.offset, true, best.elevation)).picture;
          await menu.selectOption('holo');
        }
        console.log('Incidence représentative pour la planche Prism', { azimuth: foil.azimuth + best.offset, elevation: best.elevation, chroma: best.score });
      }
    }
    console.log(`PASS ${finish}`, contrast);
  }

  if (saveShots) {
    const titles = ['Mat', 'Prisme arc-en-ciel', 'Dorure gaufrée', 'Paillettes nébuleuses',
      'Scintillement prismatique', 'Métal facetté', 'Spirale dorée', 'Hologramme en volume'];
    const pictures = cards.map(({ picture: { width, height, rgba } }) => ({ width, height, b64: rgba.toString('base64') }));
    const png = await page.evaluate(({ pictures, titles }) => {
      const { width, height } = pictures[0];
      const gap = 5, titleHeight = 32;
      const canvas = document.createElement('canvas');
      canvas.width = (width + gap) * 4 + gap;
      canvas.height = (height + titleHeight + gap) * 2 + gap;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#191818';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#f5eddb';
      ctx.font = '500 15px system-ui';
      ctx.textBaseline = 'middle';
      pictures.forEach(({ b64 }, i) => {
        const x = gap + (i % 4) * (width + gap);
        const y = gap + Math.floor(i / 4) * (height + titleHeight + gap);
        const rgba = Uint8ClampedArray.from(atob(b64), (c) => c.charCodeAt(0));
        ctx.putImageData(new ImageData(rgba, width, height), x, y);
        ctx.fillText(titles[i], x + 9, y + height + titleHeight / 2);
      });
      return canvas.toDataURL('image/png').split(',')[1];
    }, { pictures, titles });
    fs.writeFileSync('shots/foil-finishes.png', Buffer.from(png, 'base64'));
  }
  const outputs = await page.evaluate(async () => {
    const s = window.__studio;
    const first = s.label.layers[0];
    const names = ['mat', 'holo', 'shatter', 'nebula', 'sparkle', 'vortex', 'emboss', 'volume'];
    s.label.set(names.map((finish, i) => ({ ...first, id: 'mix-' + i, finish,
      size: first.size / 2, width: first.width / 3, turn: first.turn + (i - 3) * 14 })));
    s.render();
    await s.renderer.backend.device.queue.onSubmittedWorkDone();
    const exr = await s.captureEXR('rle');
    const conversion = s.pt.convertScene(await import('@meimu/mutracer'));
    try {
      const material = conversion.convertMaterial(s.scene.getObjectByName('pt-encre').material);
      const map = material.metallicRoughnessMap.image;
      const pixels = map.getContext('2d').getImageData(0, 0, map.width, map.height).data;
      let metallic = 0, dielectric = 0;
      for (let i = 2; i < pixels.length; i += 4) {
        if (pixels[i] === 255) metallic++;
        else dielectric++;
      }
      return { exr: Array.from(exr.subarray(0, 4)), size: exr.length, metallic, dielectric };
    } finally { conversion.dispose(); }
  });
  assert.deepEqual(outputs.exr, [118, 47, 49, 1]);
  assert.ok(outputs.size > 1024 && outputs.metallic > 0 && outputs.dielectric > 0);
  assert.deepEqual([...errors, ...await page.evaluate(() => window.foilGpuErrors)], []);
  console.log('PASS finitions combinées, export EXR et conversion métal/rugosité pour les traceurs', outputs);
} finally {
  await browser.close();
}
