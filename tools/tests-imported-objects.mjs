import assert from 'node:assert/strict';
import fs from 'node:fs';
import { open } from './harness.mjs';

const { browser, page, logs } = await open({
  file: 'studio.html', w: 760, h: 560, qs: '?nots&noloop&nossr&miroir=0&givre=0&gouttes=0',
});
try {
  await page.evaluate(async () => {
    const s = window.__studio;
    s.seek(0);
    s.bs.image.configure({ ...s.bs.image.currentFlags, traa: false, bloom: false, dof: false, lens: false, godrays: false });
    await s.bs.image.prepare();
    window.assetGpuErrors = [];
    s.renderer.backend.device.addEventListener('uncapturederror', e => window.assetGpuErrors.push(e.error.message));
  });
  const openPicker = async () => { if (!await page.locator('#opts').isVisible()) await page.locator('#more').click(); };
  const sample = page.locator('#asset-sample'), part = page.locator('#asset-part'), finish = page.locator('#asset-finish');
  const capture = async () => page.evaluate(async () => {
    const s = window.__studio;
    s.render();
    await s.renderer.backend.device.queue.onSubmittedWorkDone();
    return window.__readCanvas();
  });
  const pictures = [];
  for (const id of ['flacon', 'etui', 'medaillon', 'carte']) {
    await openPicker();
    await sample.selectOption(id);
    const title = await page.locator('#asset-name').textContent();
    const image = await capture();
    pictures.push({ title, ...image });
    assert.ok(await part.locator('option').count() >= 3);
    if (id === 'carte') {
      assert.equal(await page.evaluate(() => {
        let empty = 0;
        window.__studio.scene.traverseVisible(o => {
          if (o.name === 'liquid-spill' && (o.count === 0 || o.geometry.drawRange.count === 0)) empty++;
        });
        return empty;
      }), 0, 'Les maillages de liquide vides ne doivent pas masquer le tirage.');
      assert.equal(await page.locator('#asset-art-name').textContent(), 'Ex libris');
      await page.locator('#asset-metal').selectOption('copper');
      assert.notEqual((await capture()).b64, image.b64, 'Le cuivre et le prisme doivent différer.');
      const png = await page.evaluate(() => {
        const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 32;
        const c = canvas.getContext('2d'); c.fillStyle = '#fff'; c.fillRect(0, 0, 64, 32);
        c.fillStyle = '#000'; c.fillRect(8, 8, 32, 16);
        return canvas.toDataURL().split(',')[1];
      });
      await page.locator('#asset-art').setInputFiles({ name: 'tampon.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
      await page.waitForFunction(() => document.querySelector('#asset-art-name').textContent === 'tampon.png');
      assert.deepEqual(await page.evaluate(() => {
        const art = window.__studio.bs.importedRoot.getObjectByName('Recto · ex-libris').material.look.stamp.artwork;
        return [art.alpha[0], art.alpha[16 * art.width + 16]];
      }), [0, 255]);
      await page.locator('#asset-rosette').click();
      assert.equal(await page.locator('#asset-art-name').textContent(), 'Rosette');
    }
    if (id === 'flacon') {
      // Les deux tailles ont des réglages indépendants. Changer l'orientation
      // doit préserver le champ de sillons que les traceurs lisent dans leur atlas.
      await page.locator('#asset-angle').fill('42');
      await page.locator('#asset-angle').dispatchEvent('change');
      const cuts = await page.evaluate(() => {
        const root = window.__studio.bs.importedRoot;
        return ['Palmette · plumes guillochées', 'Palmette · contre-taille'].map(name => {
          const { material } = root.getObjectByName(name);
          const pbr = {};
          material.trace(pbr, source => source);
          const canvas = pbr.specularColorMap.image;
          const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
          const angles = new Set(), pitches = new Set();
          for (let i = 0; i < pixels.length; i += 4) { angles.add(pixels[i + 1]); pitches.add(pixels[i + 2]); }
          return { orientation: material.look.angle, angles: angles.size, pitches: pitches.size };
        });
      });
      assert.deepEqual(cuts.map(c => c.orientation), [42, -17]);
      assert.ok(cuts.every(c => c.angles > 32 && c.pitches > 16), 'Le guillochage doit rester spatialement variable.');
      assert.notEqual((await capture()).b64, image.b64, 'La rotation des sillons doit changer le reflet.');
    }
  }

  // A real binary export exercises the import path and the missing-UV fallback.
  const glb = await page.evaluate(async () => {
    const { BoxGeometry, Group, Mesh, MeshStandardMaterial } = await import('three/webgpu');
    const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js');
    const group = new Group();
    for (const [name, x] of [['Façade', -0.038], ['Contreplaque', 0.038]]) {
      const geo = new BoxGeometry(0.07, 0.094, 0.005);
      if (x > 0) geo.deleteAttribute('uv');
      const mesh = new Mesh(geo, new MeshStandardMaterial({ color: '#805040' }));
      mesh.name = name;
      mesh.position.x = x;
      group.add(mesh);
    }
    return Array.from(new Uint8Array(await new GLTFExporter().parseAsync(group, { binary: true })));
  });
  const file = page.locator('#asset-file');
  await file.setInputFiles({ name: 'atelier-test.glb', mimeType: 'model/gltf-binary', buffer: Buffer.from(glb) });
  await page.waitForFunction(() => document.getElementById('asset-name').textContent === 'atelier-test.glb');
  assert.deepEqual(await part.locator('option').allTextContents(), ['Tout l’objet', 'Façade', 'Contreplaque']);
  const mapping = await page.evaluate(() => {
    const { bs } = window.__studio;
    const part = bs.importedRoot.getObjectByName('Contreplaque');
    return { uv: part.geometry.hasAttribute('uv'), tangent: part.geometry.hasAttribute('tangent'), bottle: bs.root.visible };
  });
  assert.deepEqual(mapping, { uv: true, tangent: true, bottle: false });
  await page.locator('#asset-size').fill('180');
  await page.locator('#asset-size').dispatchEvent('change');
  await part.selectOption('0');
  const before = await capture();
  for (const id of ['holo', 'emboss', 'nebula', 'sparkle', 'shatter', 'vortex', 'volume']) {
    await finish.selectOption(id);
    const frame = await capture();
    assert.notEqual(frame.b64, before.b64, `${id}: rendu identique au matériau d’origine.`);
  }
  await page.locator('#asset-variant').selectOption('3');
  await part.selectOption('1');
  assert.equal(await finish.inputValue(), '');
  await finish.selectOption('emboss');
  await page.locator('#asset-variant').selectOption('1');
  const art = page.locator('#asset-art');
  await art.setInputFiles({ name: 'initiale.svg', mimeType: 'image/svg+xml',
    buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="120"><path d="M10 10h20v64h40v26H10z"/></svg>') });
  await page.waitForFunction(() => document.querySelector('#asset-art-name').textContent === 'initiale.svg');
  await page.locator('#asset-stock').selectOption('paper');
  await page.locator('#asset-metal').selectOption('prism');
  await page.locator('#asset-depth').fill('0.48');
  await page.locator('#asset-depth').dispatchEvent('change');
  assert.deepEqual(await page.evaluate(() => {
    const root = window.__studio.bs.importedRoot;
    return ['Façade', 'Contreplaque'].map(n => root.getObjectByName(n).material.look.variant);
  }), [3, 1]);
  await file.setInputFiles({ name: 'illisible.glb', mimeType: 'model/gltf-binary', buffer: Buffer.from('invalid') });
  // Des finitions non enregistrées : le volet demande confirmation avant d'ouvrir un autre fichier.
  assert.equal(await page.$eval('#asset-discard', e => e.hidden), false);
  await page.$eval('#asset-discard-confirm', b => b.click());
  await page.waitForFunction(() => document.getElementById('asset-status').textContent.includes('valide'));
  assert.equal(await page.locator('#asset-name').textContent(), 'atelier-test.glb');

  const save = page.locator('#asset-save'), library = page.locator('#asset-library');
  await part.selectOption('0');
  await page.locator('#asset-angle').fill('38');
  await page.locator('#asset-angle').dispatchEvent('change');
  await page.locator('#asset-scale').fill('1.8');
  await page.locator('#asset-scale').dispatchEvent('change');
  await save.click();
  await page.waitForFunction(() => document.getElementById('asset-status').textContent.includes('sauvegardé sur'));
  await file.setInputFiles({ name: 'deuxieme-objet.glb', mimeType: 'model/gltf-binary', buffer: Buffer.from(glb) });
  await page.waitForFunction(() => document.getElementById('asset-name').textContent === 'deuxieme-objet.glb');
  await save.click();
  await page.waitForFunction(() => document.getElementById('asset-library').options.length === 3);
  await openPicker();
  await library.selectOption({ label: 'atelier-test.glb' });
  await page.waitForFunction(() => document.getElementById('asset-name').textContent === 'atelier-test.glb');
  await page.locator('#asset-size').fill('195');
  await page.locator('#asset-size').dispatchEvent('change');
  await save.click();
  await page.waitForFunction(() => document.getElementById('asset-status').textContent.includes('sauvegardé sur'));

  await page.reload();
  await page.waitForFunction(() => document.getElementById('asset-name').textContent === 'atelier-test.glb');
  await page.locator('#object-tools-btn').click();
  assert.equal(await library.locator('option').count(), 3);
  assert.equal(await page.locator('#asset-size').inputValue(), '195');
  assert.deepEqual(await page.evaluate(() => {
    const root = window.__studio.bs.importedRoot;
    return ['Façade', 'Contreplaque'].map(n => {
      const m = root.getObjectByName(n).material;
      if (!m.look.stamp) return m.look;
      const pbr = {}; m.trace(pbr, tex => tex);
      const atlas = pbr.specularColorMap.image;
      const pixels = atlas.getContext('2d').getImageData(0, 0, atlas.width, atlas.height).data;
      const codes = new Set();
      for (let i = 0; i < pixels.length; i += 4) codes.add(pixels[i]);
      const { artwork, ...stamp } = m.look.stamp;
      return { ...m.look, stamp, artwork: [artwork.name, artwork.width, artwork.height, artwork.alpha[32 * 80 + 20]],
        normalScale: pbr.normalScale, codes: [...codes].sort((a, b) => a - b) };
    });
  }), [
    { finish: 'volume', angle: 38, scale: 1.8, variant: 3 },
    { finish: 'emboss', angle: 0, scale: 1, variant: 1, stamp: { paper: true, metal: 'prism', depthMM: .48 },
      artwork: ['initiale.svg', 80, 120, 255], normalScale: [2, 2], codes: [0, 80] },
  ]);
  assert.equal(await save.isDisabled(), true);
  console.log('PASS sauvegarde et mise à jour de deux fichiers, réouverture automatique et finitions par pièce');
  await page.evaluate(() => {
    window.assetGpuErrors = [];
    window.__studio.renderer.backend.device.addEventListener('uncapturederror', e => window.assetGpuErrors.push(e.error.message));
  });

  for (const mode of ['mutracer', 'three-gpu']) {
    await page.evaluate(async mode => {
      const s = window.__studio;
      await s.selectRenderer(mode);
      s.pt.resolution = 0.5;
      s.pt.denoise = false;
      s.pt.maxSamples = 8;
    }, mode);
    await page.waitForFunction(() => ['finished', 'error'].includes(window.__studio.pt.status)
      || window.__studio.pt.samples >= 8, null, { timeout: 150_000 });
    const result = await page.evaluate(async mode => {
      const s = window.__studio;
      if (s.pt.error) throw new Error(s.pt.error);
      const blob = await s.pt.capture();
      if (!blob) throw new Error('Le traceur ne fournit pas de capture.');
      const canvas = document.createElement('canvas');
      if (mode === 'three-gpu') {
        const { w, h, b64 } = await window.__readCanvas();
        canvas.width = w; canvas.height = h;
        canvas.getContext('2d').putImageData(new ImageData(Uint8ClampedArray.from(atob(b64), c => c.charCodeAt(0)), w, h), 0, 0);
      } else {
        const img = await createImageBitmap(blob);
        canvas.width = img.width; canvas.height = img.height;
        canvas.getContext('2d').drawImage(img, 0, 0);
        img.close();
      }
      const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      let light = 0, dark = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] > 120) light++;
        if (pixels[i] < 45) dark++;
      }
      return { samples: s.pt.samples, light, dark };
    }, mode);
    assert.ok(result.samples >= 8 && result.light > 500 && result.dark > 500, JSON.stringify(result));
    console.log('PASS GLB et finitions sur', mode, result);
  }
  await page.evaluate(() => window.__studio.selectRenderer('temps-reel'));
  await page.locator('#asset-close').click();
  assert.equal(await page.evaluate(() => window.__studio.bs.root.visible), true);
  assert.deepEqual(await page.evaluate(() => window.assetGpuErrors), []);
  assert.deepEqual(logs.filter(line => /\[error\]|\[pageerror\]|Error while parsing WGSL/.test(line)), []);
  await openPicker();
  await sample.selectOption('medaillon');
  assert.equal(await part.inputValue(), '1');
  const subjectFile = page.locator('#asset-volume-file');
  await subjectFile.setInputFiles({ name: 'anneau.svg', mimeType: 'image/svg+xml',
    buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="36" fill="none" stroke="black" stroke-width="12"/></svg>') });
  await page.waitForFunction(() => document.querySelector('#asset-volume-name').textContent === 'anneau.svg');
  await page.locator('#asset-variant').selectOption('5');
  const framing = () => page.evaluate(() => {
    const { camera, controls } = window.__studio;
    return [...camera.position.toArray(), ...controls.target.toArray(), camera.fov];
  });
  const originalFraming = await framing();
  for (const mode of ['mutracer', 'three-gpu', 'temps-reel']) {
    const button = page.locator(`#asset-volume-engines [value="${mode}"]`);
    await button.click();
    await page.waitForFunction(mode => document.querySelector(`#asset-volume-engines [value="${mode}"]`).getAttribute('aria-pressed') === 'true',
      mode, { timeout: 120_000 });
    const current = await framing();
    assert.ok(current.every((value, i) => Math.abs(value - originalFraming[i]) < 1e-7), `Cadrage du sceau modifié par ${mode}`);
  }
  await subjectFile.setInputFiles({ name: 'illisible.glb', mimeType: 'model/gltf-binary', buffer: Buffer.from('invalide') });
  await page.waitForFunction(() => document.querySelector('#asset-status').textContent.includes('GLB'));
  assert.equal(await page.locator('#asset-volume-name').textContent(), 'anneau.svg');
  await save.click();
  await page.waitForFunction(() => document.querySelector('#asset-status').textContent.includes('sauvegardé sur'));
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#asset-volume-name').textContent === 'anneau.svg');
  assert.equal(await page.locator('#asset-variant').inputValue(), '5');
  const restored = await page.evaluate(() => {
    const look = window.__studio.bs.importedRoot.getObjectByName('Sceau volumétrique').material.look;
    const data = look.subject.voxels;
    return [data.length, data[32 + 64 * (32 + 64 * 32)] > 128, data[52 + 64 * (32 + 64 * 32)] < 128];
  });
  assert.deepEqual(restored, [64 ** 3, true, true], 'Le médaillon doit conserver le trou et la matière du logo après réouverture.');
  console.log('PASS sceau personnalisé sauvegardé, trou du SVG conservé et import invalide réversible');
  if (process.env.OBJECT_SHOTS === '1') {
    const plate = await page.evaluate(pictures => {
      const sheet = document.createElement('canvas'), width = 370, height = 480;
      sheet.width = width * pictures.length; sheet.height = height + 42;
      const ctx = sheet.getContext('2d');
      pictures.forEach(({ title, w, h, b64 }, i) => {
        const panel = document.createElement('canvas'); panel.width = w; panel.height = h;
        panel.getContext('2d').putImageData(new ImageData(Uint8ClampedArray.from(atob(b64), c => c.charCodeAt(0)), w, h), 0, 0);
        ctx.drawImage(panel, (w - width) / 2, (h - height) / 2, width, height, i * width, 0, width, height);
      });
      ctx.fillStyle = '#161514'; ctx.fillRect(0, height, sheet.width, 42);
      ctx.fillStyle = '#f4ebdb'; ctx.font = '600 15px system-ui';
      pictures.forEach(({ title }, i) => ctx.fillText(title, i * width + 16, height + 26));
      return sheet.toDataURL().split(',')[1];
    }, pictures);
    fs.writeFileSync('shots/foil-objects.png', Buffer.from(plate, 'base64'));
  }
  console.log('PASS import GLB, UV, sept finitions par pièce et restauration du modèle.');
} finally { await browser.close(); }
