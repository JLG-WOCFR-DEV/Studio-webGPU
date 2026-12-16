// Matières MaterialX sur un objet importé : refus d'un document en erreur, images manquantes, Annuler / Rétablir,
// finition posée sur une matière MaterialX gardée à la réouverture, pièce visée figée pendant la traduction,
// état mixte de « Tout l'objet », avertissement avant d'abandonner des modifications non enregistrées.
// Le GLB est fabriqué par le test (les flacons de assets/ ne sont pas suivis par Git).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { open } from './harness.mjs';

const doc = (name) => ({ name, mimeType: 'application/octet-stream', buffer: fs.readFileSync(`lab/materialx/${name}`) });
const image = (name) => ({ name, mimeType: 'image/jpeg', buffer: fs.readFileSync(`assets/plaques/${name}`) });
const CONCRETE = ['diff', 'rough', 'nor_gl'].map(k => image(`concrete_floor_worn_001_${k}_1k.jpg`));

const { browser, page, logs } = await open({ file: 'studio.html', w: 900, h: 640, qs: '?nots&noloop&nossr&miroir=0&givre=0&gouttes=0' });
try {
  const watchGpu = () => page.evaluate(() => {
    window.assetGpuErrors = [];
    window.__studio.renderer.backend.device.addEventListener('uncapturederror', e => window.assetGpuErrors.push(e.error.message));
  });
  await watchGpu();
  const glb = await page.evaluate(async () => {
    const { BoxGeometry, Group, Mesh, MeshStandardMaterial } = await import('three/webgpu');
    const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js');
    const group = new Group();
    for (const [name, x] of [['Capot', -0.03], ['Corps', 0.03]]) {
      const mesh = new Mesh(new BoxGeometry(0.05, 0.08, 0.05), new MeshStandardMaterial({ color: '#805040', name: `M_${name}` }));
      mesh.name = name; mesh.position.x = x;
      group.add(mesh);
    }
    return Array.from(new Uint8Array(await new GLTFExporter().parseAsync(group, { binary: true })));
  });

  const note = () => page.locator('#asset-mtlx-note').textContent();
  /** Matière visible de chaque pièce : fichier MaterialX, finition (look) ou type d'origine. */
  const mats = () => page.evaluate(() => ['Capot', 'Corps'].map(n => {
    const m = window.__studio.bs.importedRoot.getObjectByName(n).material;
    return m.look?.finish ?? m.userData.materialX ?? 'origine';
  }));
  // Le tiroir de l'objet peut rester fermé sans fenêtre : les listes sont réglées comme le ferait le navigateur.
  const setSelect = (id, value) => page.evaluate(([id, value]) => {
    const select = document.getElementById(id);
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }, [id, value]);
  const choose = (index) => setSelect('asset-part', String(index));
  const load = async (files) => {
    const before = await note();
    await page.locator('#asset-mtlx-file').setInputFiles(files);
    await page.waitForFunction(b => { const t = document.getElementById('asset-mtlx-note').textContent; return t !== b && !t.startsWith('Traduction'); }, before, { timeout: 60000 });
  };
  const click = (id) => page.$eval(`#${id}`, b => b.click());
  const undoTitle = () => page.$eval('#h-undo', b => b.title);

  await page.locator('#asset-file').setInputFiles({ name: 'flacon-test.glb', mimeType: 'model/gltf-binary', buffer: Buffer.from(glb) });
  await page.waitForFunction(() => document.getElementById('asset-name').textContent === 'flacon-test.glb');
  assert.deepEqual(await mats(), ['origine', 'origine']);

  // 1. Un document en erreur est refusé : la matière précédente reste.
  await choose(0);
  await load(doc('laiton.mtlx'));
  assert.deepEqual(await mats(), ['laiton.mtlx', 'origine']);
  await load(doc('noeud-inconnu.mtlx'));
  assert.match(await note(), /refusée.*noeud_qui_nexiste_pas/);
  assert.deepEqual(await mats(), ['laiton.mtlx', 'origine']);
  // L'analyse du laiton pour les traceurs aboutit plus tard : elle remplit le tableau sans effacer le refus.
  await page.waitForFunction(() => document.querySelector('#asset-mtlx-fidelity > [data-engine="mutracer"]')?.dataset.fidelity === 'fidèle', null, { timeout: 60000 });
  assert.match(await note(), /refusée.*noeud_qui_nexiste_pas/);
  console.log('PASS document en erreur refusé, laiton conservé');

  // 2. Annuler / Rétablir entre deux matières, deux cycles.
  await load(doc('marbre-procedural.mtlx'));
  assert.deepEqual(await mats(), ['marbre-procedural.mtlx', 'origine']);
  assert.match(await undoTitle(), /Matière/);
  for (let cycle = 0; cycle < 2; cycle++) {
    await click('h-undo');
    assert.deepEqual(await mats(), ['laiton.mtlx', 'origine'], `Annuler, cycle ${cycle + 1}`);
    assert.match(await note(), /laiton/);
    await click('h-redo');
    assert.deepEqual(await mats(), ['marbre-procedural.mtlx', 'origine'], `Rétablir, cycle ${cycle + 1}`);
  }
  console.log('PASS Annuler / Rétablir entre laiton et marbre, deux cycles');

  // 3. Images manquantes : rien n'est posé sans confirmation.
  await choose(1);
  await load(doc('beton-texture.mtlx'));
  assert.match(await note(), /3 images introuvables/);
  assert.equal(await page.$eval('#asset-mtlx-partial', e => e.hidden), false);
  assert.deepEqual(await mats(), ['marbre-procedural.mtlx', 'origine']);
  await click('asset-mtlx-partial');
  assert.deepEqual(await mats(), ['marbre-procedural.mtlx', 'beton-texture.mtlx']);
  await load([doc('beton-texture.mtlx'), ...CONCRETE]);
  assert.doesNotMatch(await note(), /introuvable/);
  console.log('PASS images manquantes posées seulement sur confirmation');

  // 4. « Tout l'objet » avec deux matières différentes.
  await choose(-1);
  assert.match(await note(), /Plusieurs matières : 2 pièces sur 2/);
  assert.equal(await page.$eval('#asset-mtlx-choice-field', e => e.hidden), true);
  console.log('PASS état mixte affiché sur « Tout l’objet »');

  // 5. La pièce visée est celle du moment du choix, même si l'on change de pièce pendant la traduction.
  await choose(1);
  const files = [doc('laiton.mtlx')].map(f => ({ name: f.name, data: Array.from(f.buffer) }));
  await page.evaluate(files => {
    const input = document.getElementById('asset-mtlx-file'), transfer = new DataTransfer();
    for (const f of files) transfer.items.add(new File([new Uint8Array(f.data)], f.name));
    input.files = transfer.files;
    input.dispatchEvent(new Event('change'));
    const select = document.getElementById('asset-part');
    select.value = '0';
    select.dispatchEvent(new Event('change'));
  }, files);
  await page.waitForFunction(() => {
    const m = window.__studio.bs.importedRoot.getObjectByName('Corps').material;
    return m.userData.materialX === 'laiton.mtlx';
  }, null, { timeout: 60000 });
  assert.deepEqual(await mats(), ['marbre-procedural.mtlx', 'laiton.mtlx']);
  console.log('PASS matière posée sur la pièce choisie au lancement de l’import');

  // 6. Finition sur une matière MaterialX : gardée à la réouverture, et la matière revient sous la finition.
  await choose(0);
  await setSelect('asset-finish', 'emboss');
  assert.deepEqual(await mats(), ['emboss', 'laiton.mtlx']);
  await click('h-undo');
  assert.deepEqual(await mats(), ['marbre-procedural.mtlx', 'laiton.mtlx'], 'Annuler la finition rend le marbre');
  await click('h-redo');
  await click('asset-save');
  await page.waitForFunction(() => document.getElementById('asset-status').textContent.includes('sauvegardé'), null, { timeout: 30000 });
  await page.reload();
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 300000 });
  await watchGpu();
  await page.waitForFunction(() => document.getElementById('asset-name').textContent === 'flacon-test.glb'
    && window.__studio.bs.importedRoot.getObjectByName('Corps')?.material.userData.materialX, null, { timeout: 60000 });
  assert.deepEqual(await mats(), ['emboss', 'laiton.mtlx']);
  await choose(0);
  assert.match(await note(), /marbre-procedural/);
  await setSelect('asset-finish', '');
  assert.deepEqual(await mats(), ['marbre-procedural.mtlx', 'laiton.mtlx']);
  console.log('PASS finition et matière MaterialX rouvertes ensemble');

  // 7. Modifications non enregistrées : le retour au modèle demande confirmation.
  await click('asset-close');
  assert.equal(await page.$eval('#asset-discard', e => e.hidden), false);
  assert.equal(await page.evaluate(() => window.__studio.bs.root.visible), false);
  await click('asset-discard-keep');
  assert.equal(await page.$eval('#asset-discard', e => e.hidden), true);
  assert.deepEqual(await mats(), ['marbre-procedural.mtlx', 'laiton.mtlx']);
  await click('asset-close');
  await click('asset-discard-confirm');
  assert.equal(await page.evaluate(() => window.__studio.bs.root.visible), true);
  assert.doesNotMatch(await undoTitle(), /Matière|Finition/, 'Les entrées de l’objet refermé sont oubliées');
  console.log('PASS confirmation avant abandon, historique de l’objet oublié');

  assert.deepEqual(await page.evaluate(() => window.assetGpuErrors), []);
  assert.deepEqual(logs.filter(line => /\[pageerror\]|Error while parsing WGSL/.test(line)), []);
  console.log('PASS aucune erreur GPU ni de page');
} finally { await browser.close(); }
