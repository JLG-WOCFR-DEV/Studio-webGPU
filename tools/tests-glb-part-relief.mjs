import assert from 'node:assert/strict';
import { open } from './harness.mjs';

const { browser, page, logs } = await open({ file: 'studio.html', qs: '?nots&noloop&nossr' });
try {
  const glb = await page.evaluate(async () => {
    const { BoxGeometry, CanvasTexture, Group, Mesh, MeshPhysicalMaterial } = await import('three/webgpu');
    const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js');
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 8;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#f5ae62'; ctx.fillRect(0, 0, 8, 8);
    ctx.fillStyle = '#536887'; ctx.fillRect(0, 0, 4, 4);
    const normals = document.createElement('canvas'); normals.width = normals.height = 8;
    const n = normals.getContext('2d');
    n.fillStyle = '#8080ff'; n.fillRect(0, 0, 8, 8);
    n.fillStyle = '#9a80fc'; n.fillRect(0, 0, 4, 4);
    const shared = new MeshPhysicalMaterial({ map: new CanvasTexture(canvas), normalMap: new CanvasTexture(normals),
      metalness: 0.4, roughness: 0.27, clearcoat: 0.6 });
    const group = new Group();
    for (const [index, name] of ['Face', 'Revers'].entries()) {
      const mesh = new Mesh(new BoxGeometry(.075, .09, .006), shared);
      mesh.name = name; mesh.position.x = (index - .5) * .08; group.add(mesh);
    }
    return Array.from(new Uint8Array(await new GLTFExporter().parseAsync(group, { binary: true })));
  });
  const part = page.locator('#asset-part'), trigger = page.locator('#asset-relief-trigger'), save = page.locator('#asset-save');
  const file = page.locator('#asset-relief-file');
  const setting = id => page.locator(`#asset-relief-${id}`);
  async function openPicker() {
    if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
  }
  async function slider(id, value) {
    await setting(id).evaluate((input, value) => {
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, value);
  }
  async function saveAndReload() {
    await save.click();
    await page.waitForFunction(() => document.querySelector('#asset-status').textContent.includes('sauvegardé sur'));
    await page.reload();
    await page.waitForFunction(() => document.querySelector('#asset-name').textContent === 'plaques.glb');
    // Depuis le 2 décembre, les pièces sont dans le tiroir de l'objet, pas dans « Plus ».
    if (!await part.isVisible()) await page.locator('#object-tools-btn').click();
  }

  await page.locator('#more').click();
  await page.locator('#asset-file').setInputFiles({ name: 'plaques.glb', mimeType: 'model/gltf-binary', buffer: Buffer.from(glb) });
  await page.waitForFunction(() => document.querySelector('#asset-name').textContent === 'plaques.glb');
  await part.selectOption('0');
  assert.ok(await page.locator('#asset-volume-engines [value="three-gpu"]').isVisible(), 'Le comparateur est disponible sur le matériau GLB natif.');
  await page.evaluate(() => {
    const root = window.__studio.bs.importedRoot;
    window.originalReliefTestMat = root.getObjectByName('Revers').material;
  });
  await openPicker();
  await page.locator('#asset-relief-palette [data-relief="hammered"]').click();
  await slider('strength', '1.43'); await slider('tiling', '3.5');
  await setting('invert').uncheck();
  assert.ok(await page.evaluate(() => {
    const r = window.__studio.bs.importedRoot;
    const face = r.getObjectByName('Face').material, back = r.getObjectByName('Revers').material;
    return back === window.originalReliefTestMat && back.normalMap && face.map === back.map &&
      Math.abs(face.metalness - back.metalness) < 1e-6 && Math.abs(face.roughness - back.roughness) < 1e-6;
  }), 'Le matériau partagé, ses textures PBR et ses paramètres doivent rester disponibles indépendamment sur les deux pièces.');
  assert.equal(await page.locator('#asset-finish').inputValue(), '');
  await part.selectOption('1');
  assert.match(await trigger.innerText(), /Aucun/i);
  await openPicker();
  await file.setInputFiles({ name: 'stries.svg', mimeType: 'image/svg+xml',
    buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="48" height="24"><rect width="20" height="24" fill="white"/></svg>') });
  await page.waitForFunction(() => document.querySelector('#asset-relief-trigger').textContent.includes('stries.svg'));
  await slider('strength', '0.67'); await slider('tiling', '5.1');
  await setting('layer').selectOption('varnish');
  await setting('invert').check();
  await page.locator('#asset-finish').selectOption('holo');
  await saveAndReload();
  const storedImage = await page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('studio-imported-objects', 1);
    open.onsuccess = () => {
      const db = open.result;
      const read = db.transaction('objects').objectStore('objects').get(localStorage.getItem('studio.imported-object'));
      read.onsuccess = () => {
        const image = read.result.reliefs[1].imported, heights = atob(image.pixels);
        db.close(); resolve([image.width, image.height, heights.charCodeAt(3), heights.charCodeAt(40)]);
      };
      read.onerror = () => reject(read.error);
    };
    open.onerror = () => reject(open.error);
  }));
  assert.deepEqual(storedImage, [48, 24, 255, 128], 'Les hauteurs du motif importé sont enregistrées dans le GLB sauvegardé au Studio.');
  await part.selectOption('0');
  assert.match(await trigger.innerText(), /Martelé/i);
  assert.equal(await setting('strength').inputValue(), '1.43');
  assert.equal(await setting('tiling').inputValue(), '3.5');
  assert.equal(await setting('invert').isChecked(), false);
  await part.selectOption('1');
  assert.equal(await setting('strength').inputValue(), '0.67');
  assert.equal(await setting('tiling').inputValue(), '5.1');
  assert.equal(await setting('invert').isChecked(), true);
  assert.equal(await setting('layer').inputValue(), 'varnish');
  assert.equal(await page.locator('#asset-finish').inputValue(), 'holo');
  assert.match(await trigger.innerText(), /stries.svg/);
  await page.locator('#asset-finish').selectOption('');
  assert.match(await trigger.innerText(), /stries.svg/);
  await openPicker(); await setting('remove').click();
  await part.selectOption('0');
  assert.match(await trigger.innerText(), /Martelé/i);
  await saveAndReload();
  await part.selectOption('1'); assert.match(await trigger.innerText(), /Aucun/i);
  await part.selectOption('0'); assert.match(await trigger.innerText(), /Martelé/i);
  // Simulate a pre-relief IndexedDB record in this isolated browser profile.
  await page.evaluate(async () => {
    await new Promise((resolve, reject) => {
      const open = indexedDB.open('studio-imported-objects', 1);
      open.onsuccess = () => {
        const db = open.result, tx = db.transaction('objects', 'readwrite'), store = tx.objectStore('objects');
        const read = store.get(localStorage.getItem('studio.imported-object'));
        read.onsuccess = () => { const record = read.result; delete record.reliefs; store.put(record); };
        tx.oncomplete = () => { db.close(); resolve(); }; tx.onabort = () => reject(tx.error);
      };
      open.onerror = () => reject(open.error);
    });
  });
  await page.reload(); await page.waitForFunction(() => document.querySelector('#asset-name').textContent === 'plaques.glb');
  if (!await part.isVisible()) await page.locator('#object-tools-btn').click();
  await part.selectOption('0'); assert.match(await trigger.innerText(), /Aucun/i);
  assert.deepEqual(logs.filter(s => /\[pageerror\]|Error while parsing WGSL/.test(s)), []);
  console.log('PASS coutures de matériau partagé, deux reliefs indépendants, réglages et motif restaurés, suppression ciblée, ancienne sauvegarde.');
} finally { await browser.close(); }
