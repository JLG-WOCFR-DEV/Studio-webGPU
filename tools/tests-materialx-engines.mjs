// Matières MaterialX dans les trois moteurs (chantier 2) : le laiton garde sa teinte dans Mutracer et Three GPU (il
// sortait blanc), un graphe d'image cuit pour Three GPU garde l'orientation du temps réel (damier asymétrique),
// et le volet indique pour chaque moteur ce qui est rendu tel quel ou approché.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { open } from './harness.mjs';

const doc = (name) => ({ name, mimeType: 'application/octet-stream', buffer: fs.readFileSync(`lab/materialx/${name}`) });
const DAMIER = `<?xml version="1.0"?>
<materialx version="1.39">
  <nodegraph name="NG_damier">
    <image name="damier_img" type="color3">
      <input name="file" type="filename" value="damier.png" colorspace="srgb_texture"/>
    </image>
    <output name="out" type="color3" nodename="damier_img"/>
  </nodegraph>
  <standard_surface name="SR_damier" type="surfaceshader">
    <input name="base_color" type="color3" nodegraph="NG_damier" output="out"/>
    <input name="specular_roughness" type="float" value="0.7"/>
  </standard_surface>
  <surfacematerial name="Damier" type="material">
    <input name="surfaceshader" type="surfaceshader" nodename="SR_damier"/>
  </surfacematerial>
</materialx>`;

const { browser, page, logs } = await open({ file: 'studio.html', w: 900, h: 640, qs: '?nots&noloop&nossr&miroir=0&givre=0&gouttes=0' });
try {
  await page.evaluate(() => {
    window.assetGpuErrors = [];
    // Contexte du canevas de la page : __fakeCtx désigne ensuite le dernier canevas créé (celui d'un traceur).
    window.__mainCtx = window.__fakeCtx;
    window.__studio.renderer.backend.device.addEventListener('uncapturederror', e => window.assetGpuErrors.push(e.error.message));
  });
  // Un seul pavé, de face : il remplit le centre de l'image, ses faces ont chacune tout le carré UV.
  const glb = await page.evaluate(async () => {
    const { BoxGeometry, Group, Mesh, MeshStandardMaterial } = await import('three/webgpu');
    const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js');
    const group = new Group();
    const mesh = new Mesh(new BoxGeometry(0.08, 0.08, 0.08), new MeshStandardMaterial({ color: '#808080', name: 'M_Pave' }));
    mesh.name = 'Pave';
    group.add(mesh);
    return Array.from(new Uint8Array(await new GLTFExporter().parseAsync(group, { binary: true })));
  });
  await page.locator('#asset-file').setInputFiles({ name: 'pave.glb', mimeType: 'model/gltf-binary', buffer: Buffer.from(glb) });
  await page.waitForFunction(() => document.getElementById('asset-name').textContent === 'pave.glb');

  const note = () => page.locator('#asset-mtlx-note').textContent();
  const load = async (files) => {
    const before = await note();
    await page.locator('#asset-mtlx-file').setInputFiles(files);
    await page.waitForFunction(b => { const t = document.getElementById('asset-mtlx-note').textContent; return t !== b && !t.startsWith('Traduction'); }, before, { timeout: 60000 });
  };
  const fidelity = () => page.$$eval('#asset-mtlx-fidelity > div', rows => Object.fromEntries(rows.map(r => [r.dataset.engine, r.querySelector("dd").textContent])));
  const waitFidelity = (engine, pattern) => page.waitForFunction(([engine, source]) => {
    const row = document.querySelector(`#asset-mtlx-fidelity > [data-engine="${engine}"]`);
    return row && new RegExp(source).test(row.querySelector("dd").textContent);
  }, [engine, pattern.source], { timeout: 60000 });

  /**
   * Image du moteur, échantillonnée sur une grille du rectangle écran du pavé (réduit de 25 % : ses bords mêlent le fond).
   * Grille en coordonnées relatives : les captures des traceurs n'ont pas la taille du canevas.
   */
  const DUMP = process.env.MTLX_DUMP;
  let shotIndex = 0;
  const render = async (mode) => {
    const out = await renderIn(mode);
    if (DUMP) fs.writeFileSync(`${DUMP}/${String(shotIndex++).padStart(2, '0')}-${mode}.png`, Buffer.from(out.png.split(',')[1], 'base64'));
    return out;
  };
  const renderIn = (mode) => page.evaluate(async ([mode, dump]) => {
    const s = window.__studio;
    if (mode === 'temps-reel') {
      await s.selectRenderer('temps-reel');
      for (let i = 0; i < 4; i++) s.render();
    } else {
      await s.selectRenderer(mode);
      s.pt.resolution = 0.5; s.pt.denoise = false; s.pt.maxSamples = 16;
      const t0 = performance.now();
      while (!(['finished', 'error'].includes(s.pt.status) || s.pt.samples >= 16) && performance.now() - t0 < 150_000) await new Promise(r => setTimeout(r, 100));
      if (s.pt.error) throw new Error(s.pt.error);
    }
    const canvas = document.createElement('canvas');
    if (mode === 'mutracer') {
      const img = await createImageBitmap(await s.pt.capture());
      canvas.width = img.width; canvas.height = img.height;
      canvas.getContext('2d').drawImage(img, 0, 0);
      img.close();
    } else {
      if (mode === 'three-gpu') await s.pt.capture();
      const traced = window.__fakeCtx;
      if (mode === 'temps-reel') window.__fakeCtx = window.__mainCtx;
      const { w, h, b64 } = await window.__readCanvas().finally(() => { window.__fakeCtx = traced; });
      canvas.width = w; canvas.height = h;
      canvas.getContext('2d').putImageData(new ImageData(Uint8ClampedArray.from(atob(b64), c => c.charCodeAt(0)), w, h), 0, 0);
    }
    const { Box3, Vector3 } = await import('three/webgpu');
    const box = new Box3().setFromObject(s.bs.importedRoot.getObjectByName('Pave'));
    let x0 = 1, y0 = 1, x1 = 0, y1 = 0;
    for (let i = 0; i < 8; i++) {
      const p = new Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).project(s.camera);
      const x = (p.x + 1) / 2, y = (1 - p.y) / 2;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
    const mx = (x1 - x0) * 0.25, my = (y1 - y0) * 0.25;
    x0 += mx; x1 -= mx; y0 += my; y1 -= my;
    const px = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data, N = 24, grid = [];
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const x = Math.floor((x0 + (x1 - x0) * (i + 0.5) / N) * canvas.width), y = Math.floor((y0 + (y1 - y0) * (j + 0.5) / N) * canvas.height);
      const o = (y * canvas.width + x) * 4;
      grid.push([px[o], px[o + 1], px[o + 2]]);
    }
    if (dump) {   // rectangle mesuré tracé sur la copie enregistrée
      const g = canvas.getContext('2d');
      g.strokeStyle = '#0f0'; g.strokeRect(x0 * canvas.width, y0 * canvas.height, (x1 - x0) * canvas.width, (y1 - y0) * canvas.height);
    }
    return { size: [canvas.width, canvas.height], rect: [x0, y0, x1, y1].map(v => +v.toFixed(3)), grid, png: dump ? canvas.toDataURL() : '' };
  }, [mode, !!DUMP]);
  const mean = (grid) => [0, 1, 2].map(c => grid.reduce((a, p) => a + p[c], 0) / grid.length);
  const correlation = (a, b) => {
    const sa = a.map(p => p[0] - p[2]), sb = b.map(p => p[0] - p[2]);
    const ma = sa.reduce((x, y) => x + y) / sa.length, mb = sb.reduce((x, y) => x + y) / sb.length;
    let num = 0, da = 0, db = 0;
    for (let i = 0; i < sa.length; i++) { num += (sa[i] - ma) * (sb[i] - mb); da += (sa[i] - ma) ** 2; db += (sb[i] - mb) ** 2; }
    return num / Math.sqrt(da * db || 1);
  };
  const ENGINES = ['temps-reel', 'mutracer', 'three-gpu'];

  // 1. Laiton : constantes, fidèles partout ; la teinte jaune survit aux deux lancers de rayons. Repère : le gris du
  // modèle dans le même moteur (la lumière du studio n'est pas neutre). Le laiton blanchi de l'audit restait à ce repère.
  const tint = ([r, g, b]) => ({ g: g / r, b: b / r });
  const grey = {};
  for (const mode of ENGINES) { grey[mode] = tint(mean((await render(mode)).grid)); console.log("gris", mode, JSON.stringify(grey[mode])); }
  await page.evaluate(() => window.__studio.selectRenderer('temps-reel'));
  await load(doc('laiton.mtlx'));
  await waitFidelity('mutracer', /^fidèle — constantes OpenPBR/);
  assert.match((await fidelity())['temps-reel'], /^fidèle/);
  assert.match((await fidelity())['three-gpu'], /^fidèle — constantes OpenPBR/);
  for (const mode of ENGINES) {
    const { grid, rect } = await render(mode);
    const [r, g, b] = mean(grid);
    const t = tint([r, g, b]), ok = r > 20 && t.b < grey[mode].b * 0.85 && t.g < grey[mode].g;
    const info = { rgb: [r, g, b].map(Math.round), 'b/r': +t.b.toFixed(2), 'b/r gris': +grey[mode].b.toFixed(2) };
    assert.ok(ok, `${mode} : laiton ${JSON.stringify({ ...info, rect })}`);
    console.log('PASS laiton teinté sur', mode, JSON.stringify(info));
  }

  // 2. Damier d'image (graphe) : orientation de la cuisson et du graphe de Mutracer contre le temps réel.
  await page.evaluate(() => window.__studio.selectRenderer('temps-reel'));
  const png = await page.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const g = c.getContext('2d');
    for (const [x, y, color] of [[0, 0, '#e02020'], [32, 0, '#2040e0'], [0, 32, '#2040e0'], [32, 32, '#e02020']]) { g.fillStyle = color; g.fillRect(x, y, 32, 32); }
    // Un coin distinct (haut gauche plus clair) : une rotation d'un demi-tour se verrait aussi.
    g.fillStyle = '#ff9090'; g.fillRect(0, 0, 16, 16);
    return Array.from(new Uint8Array(await (await new Promise(r => c.toBlob(r, 'image/png'))).arrayBuffer()));
  });
  await load([{ name: 'damier.mtlx', mimeType: 'application/octet-stream', buffer: Buffer.from(DAMIER) },
    { name: 'damier.png', mimeType: 'image/png', buffer: Buffer.from(png) }]);
  await waitFidelity('mutracer', /^fidèle — graphe MaterialX compilé/);
  assert.match((await fidelity())['three-gpu'], /cuisson à l’ouverture du moteur/);
  const shots = {};
  for (const mode of ENGINES) shots[mode] = (await render(mode)).grid;
  await waitFidelity('three-gpu', /^fidèle — cuit en textures : baseColor$/);
  for (const mode of ['mutracer', 'three-gpu']) {
    const c = correlation(shots['temps-reel'], shots[mode]);
    assert.ok(c > 0.6, `${mode} : damier mal orienté (corrélation ${c.toFixed(2)})`);
    console.log('PASS damier orienté comme le temps réel sur', mode, `corrélation ${c.toFixed(2)}`);
  }
  console.log('PASS volet de fidélité', JSON.stringify(await fidelity()));

  await page.evaluate(() => window.__studio.selectRenderer('temps-reel'));
  assert.deepEqual(await page.evaluate(() => window.assetGpuErrors), []);
  assert.deepEqual(logs.filter(line => /\[pageerror\]|Error while parsing WGSL/.test(line)), []);
  console.log('PASS aucune erreur GPU ni de page');
} catch (e) { console.log(logs.filter(l => /lost|error|Error/i.test(l)).slice(-15).join('\n')); throw e; } finally { await browser.close(); }
