// Banc « mire » de la réfraction : temps réel (plusieurs variantes de la transmission) contre une référence Mutracer, sur le
// une mire posée derrière l'objet (plan à damier texturé, vu de la même façon par les deux moteurs), caméra de départ fixe
// (noloop). Mesure l'écart dans le cadre des verres (boîte englobante projetée) :
// PSNR et erreur moyenne, et compose une planche [référence | variantes | écarts ×4] par scène.
//
// Usage (serveur à la racine de glass-lab, page construite par tools/build-refraction.mjs) :
//   PORT=5481 PW_GPU=1 PW_CHROMIUM=<chrome.exe> node tools/bench-refraction.mjs [--ref] [scène…]
// Références : bench/refraction/ref-<scène>.png (Mutracer, REF_SPP échantillons, sans débruitage, 16 rebonds), calculées
// si absentes ou avec --ref. Variantes : VARIANTS="nom:requête|…" (défaut ci-dessous). Résultats : bench/refraction/.
import fs from 'node:fs';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';

const port = process.env.PORT ?? '5173';
const PAGE = process.env.PAGE ?? 'studio-refraction.html';
const REF_SPP = +(process.env.REF_SPP ?? 1024);
const REF_DIR = 'bench/refraction';
const OUT = process.env.BENCH_OUT ?? REF_DIR;
// Scène : requête, et dispersion imposée à tous les verres (réglage Khronos, 20 / Abbe ; 2 = Abbe 10) pour juger la
// dispersion spectrale contre celle de Mutracer.
const SCENES = {
  boule: { q: 'objet=boule' }, noeud: { q: 'objet=noeud' }, prisme: { q: 'objet=prisme' }, dragon: { q: 'objet=dragon' },
  lady: { q: 'objet=lady-million' }, cedea: { q: 'modele=cedea-enrosadira-naturale' },
  bouteille: { q: '' }, biere: { q: 'objet=biere-blonde' },
  'boule-disp': { q: 'objet=boule', disp: 2 }, 'prisme-disp': { q: 'objet=prisme', disp: 2 },
};
const VARIANTS = (process.env.VARIANTS ?? 'actuel:sortie=0&spectre=0|sortie:sortie=1&spectre=0|spectre:sortie=1&spectre=1')
  .split('|').map((s) => { const i = s.indexOf(':'); return { name: s.slice(0, i), q: s.slice(i + 1) }; });
const args = process.argv.slice(2);
const forceRef = args.includes('--ref');
const names = args.filter((a) => !a.startsWith('--'));
const scenes = names.length ? names : Object.keys(SCENES);
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch(launchOptions());
const W = 1280, H = 720;
const url = (scene, extra) => `http://127.0.0.1:${port}/dist/${PAGE}?noloop&veille=0${SCENES[scene].q ? '&' + SCENES[scene].q : ''}${extra ? '&' + extra : ''}`;
const save = (path, dataUrl) => fs.writeFileSync(path, Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64'));

async function openScene(scene, extra) {
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|favicon/.test(m.text())) errors.push(m.text()); });
  await page.goto(url(scene, extra));
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 240000 });
  await page.evaluate(addMire);
  if (SCENES[scene].disp !== undefined) {
    await page.evaluate((d) => {
      window.__studio.scene.traverse((o) => { if (o.material?.isGlassMaterial) o.material.glass.dispersion.value = d; });
    }, SCENES[scene].disp);
  }
  // Pas de profondeur de champ (le lancer de rayons n'en a pas ici) : la mire floue masquerait la réfraction.
  await page.evaluate(async () => {
    const im = window.__studio.bs.image;
    if (im.currentFlags?.dof) { im.configure({ ...im.currentFlags, dof: false }); await im.prepare(); }
  });
  return { page, errors };
}

/**
 * Mire : plan face à la caméra, derrière les verres (centre de leur boîte + 2,5 rayons), couvrant le cadre ; damier noir et
 * blanc de 24 cases sur la largeur, lignes rouges toutes les 4 cases (repère). MeshStandardMaterial classique : Mutracer le
 * convertit tel quel (le décor procédural, lui, n'est pas repris par le lancer de rayons).
 */
async function addMire() {
  const T = await import('three');
  const s = window.__studio; const { camera, scene, controls } = s;
  const box = new T.Box3();
  scene.traverseVisible((o) => { if (o.isMesh && o.material?.isGlassMaterial) box.expandByObject(o); });
  const c = box.getCenter(new T.Vector3()), r = box.getSize(new T.Vector3()).length() / 2;
  const dir = c.clone().sub(camera.position).normalize();
  const d = c.distanceTo(camera.position) + r * 2.5;
  const hgt = 2 * d * Math.tan((camera.fov * Math.PI) / 360) * 1.2, wid = hgt * camera.aspect;
  const cv = document.createElement('canvas'); cv.width = 1536; cv.height = Math.round(1536 * hgt / wid);
  const g = cv.getContext('2d'); const n = 24, q = cv.width / n;
  for (let y = 0; y * q < cv.height; y++) for (let x = 0; x < n; x++) { g.fillStyle = (x + y) % 2 ? '#f2f2f2' : '#141414'; g.fillRect(x * q, y * q, q, q); }
  g.fillStyle = '#d02020';
  for (let x = 0; x <= n; x += 4) g.fillRect(x * q - 3, 0, 6, cv.height);
  for (let y = 0; y * q < cv.height; y += 4) g.fillRect(0, y * q - 3, cv.width, 6);
  const tex = new T.CanvasTexture(cv); tex.colorSpace = T.SRGBColorSpace; tex.anisotropy = 8;
  const m = new T.Mesh(new T.PlaneGeometry(wid, hgt), new T.MeshStandardMaterial({ map: tex, roughness: 1, metalness: 0 }));
  m.position.copy(camera.position).addScaledVector(dir, d);
  m.lookAt(camera.position);
  m.name = 'mire';
  // Isolement : seuls les verres restent devant la mire (sol, socle, cyclorama, capsules masqués). Le sol et le socle
  // vernis ne sont pas rendus de la même façon par les deux moteurs, et une lentille les montre renversés. Les contenus
  // vus seulement à travers le verre (parfum, pompe : calques des captures, pas le calque 0) restent.
  scene.traverse((o) => { if ((o.isMesh || o.isPoints || o.isSprite || o.isLine) && !o.material?.isGlassMaterial && o.layers.isEnabled(0)) o.visible = false; });
  scene.add(m);
  void controls;
}

/** Boîte des verres visibles projetée à l'écran (px du tampon), élargie de 2 %. */
const glassBox = () => {
  const s = window.__studio; const { camera, scene, renderer } = s;
  const [w, h] = s.drawing();
  let x0 = w, y0 = h, x1 = 0, y1 = 0;
  const v = camera.position.clone();
  scene.updateMatrixWorld(true);
  scene.traverseVisible((o) => {
    if (!o.isMesh || !o.material?.isGlassMaterial || !o.geometry) return;
    if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
    const b = o.geometry.boundingBox;
    for (let i = 0; i < 8; i++) {
      v.set(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z).applyMatrix4(o.matrixWorld).project(camera);
      const px = (v.x * 0.5 + 0.5) * w, py = (0.5 - v.y * 0.5) * h;
      x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py);
    }
  });
  void renderer;
  const m = 0.02 * Math.max(w, h);
  return [Math.max(0, Math.floor(x0 - m)), Math.max(0, Math.floor(y0 - m)), Math.min(w, Math.ceil(x1 + m)), Math.min(h, Math.ceil(y1 + m))];
};

async function captureRealtime(page) {
  // Convergence de la TRAA et des caustiques : 96 images, une par tâche d'animation.
  await page.evaluate(async () => {
    for (let i = 0; i < 96; i++) { window.__studio.render(); await new Promise((r) => requestAnimationFrame(r)); }
  });
  return page.evaluate((boxFn) => {
    const s = window.__studio;
    s.render();
    const src = s.renderer.domElement;
    const c = document.createElement('canvas'); c.width = src.width; c.height = src.height;
    c.getContext('2d').drawImage(src, 0, 0);
    const box = new Function(`return (${boxFn})()`)();
    return { png: c.toDataURL('image/png'), w: c.width, h: c.height, box };
  }, glassBox.toString());
}

/** Silhouette des verres (blanc sur noir) : rendu direct, verres en blanc mat, tout le reste masqué, puis remis en état. */
async function captureMask(page) {
  return page.evaluate(async () => {
    const T = await import('three');
    const s = window.__studio; const { scene, camera, renderer } = s;
    const white = new T.MeshBasicMaterial({ color: 0xffffff });
    const saved = [];
    scene.traverse((o) => {
      if (!(o.isMesh || o.isPoints || o.isLine || o.isSprite)) return;
      saved.push([o, o.visible, o.material]);
      if (o.isMesh && o.material?.isGlassMaterial && o.visible) o.material = white; else o.visible = false;
    });
    const bg = scene.background, env = scene.environment, tm = renderer.toneMapping;
    scene.background = new T.Color(0); renderer.toneMapping = T.NoToneMapping;
    renderer.setRenderTarget(null);
    renderer.render(scene, camera);
    const src = renderer.domElement;
    const c = document.createElement('canvas'); c.width = src.width; c.height = src.height;
    c.getContext('2d').drawImage(src, 0, 0);
    for (const [o, v, m] of saved) { o.visible = v; o.material = m; }
    scene.background = bg; scene.environment = env; renderer.toneMapping = tm;
    white.dispose();
    s.render();
    return c.toDataURL('image/png');
  });
}

async function reference(scene) {
  const path = `${REF_DIR}/ref-${scene}.png`;
  if (fs.existsSync(path) && !forceRef) return path;
  const { page, errors } = await openScene(scene, 'sortie=0&spectre=0');
  const t0 = Date.now();
  await page.evaluate(async (spp) => {
    const s = window.__studio;
    s.pt.maxSamples = spp; s.pt.denoise = false; s.pt.bounces = 16; s.pt.resolution = 1;
    await s.selectRenderer('mutracer');
  }, REF_SPP);
  await page.waitForFunction(() => window.__studio.pt.status === 'finished' || window.__studio.pt.status === 'error', null, { timeout: 1800000, polling: 2000 });
  const png = await page.evaluate(async () => {
    const s = window.__studio;
    if (s.pt.status === 'error') throw new Error('mutracer : ' + s.pt.error);
    await s.renderer.backend.device.queue.onSubmittedWorkDone();
    const blob = await s.pt.capture();
    return await new Promise((r) => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(blob); });
  });
  save(path, png);
  console.log(`référence ${scene} : ${REF_SPP} spp en ${((Date.now() - t0) / 1000).toFixed(0)} s${errors.length ? ' · erreurs ' + errors.join(' | ') : ''}`);
  await page.close();
  return path;
}

/** Écart dans la boîte : PSNR (dB, sur 255), erreur absolue moyenne (sur 255), et image d'écart ×4. */
async function compare(page, refPath, shots, box, mask) {
  return page.evaluate(async ({ refUrl, shots, box, mask }) => {
    const load = (u) => new Promise((r, j) => { const i = new Image(); i.onload = () => r(i); i.onerror = j; i.src = u; });
    const ref = await load(refUrl);
    const [x0, y0, x1, y1] = box; const bw = x1 - x0, bh = y1 - y0;
    const pix = (img) => { const c = document.createElement('canvas'); c.width = bw; c.height = bh; const g = c.getContext('2d'); g.drawImage(img, x0, y0, bw, bh, 0, 0, bw, bh); return g.getImageData(0, 0, bw, bh).data; };
    const R = pix(ref);
    const M = pix(await load(mask));
    const cols = 1 + shots.length * 2;
    const sheet = document.createElement('canvas'); sheet.width = bw * cols; sheet.height = bh;
    const sg = sheet.getContext('2d');
    sg.drawImage(ref, x0, y0, bw, bh, 0, 0, bw, bh);
    const out = [];
    for (let k = 0; k < shots.length; k++) {
      const img = await load(shots[k].png);
      const A = pix(img);
      // Recalage des tons : droite des moindres carrés par canal, ajustée sur la mire vue directement (hors verre). Les
      // deux moteurs n'ont ni la même exposition ni le même éclairage de la mire ; l'écart restant tient à la réfraction.
      const fit = [0, 1, 2].map((c) => {
        let sx = 0, sy = 0, sxx = 0, sxy = 0, m = 0;
        for (let i = 0; i < A.length; i += 4) {
          if (M[i] > 128) continue;
          const x = A[i + c], y = R[i + c]; sx += x; sy += y; sxx += x * x; sxy += x * y; m++;
        }
        const a = (m * sxy - sx * sy) / Math.max(m * sxx - sx * sx, 1e-6);
        return [a, (sy - a * sx) / Math.max(m, 1)];
      });
      for (let i = 0; i < A.length; i += 4) for (let c = 0; c < 3; c++) A[i + c] = Math.max(0, Math.min(255, fit[c][0] * A[i + c] + fit[c][1]));
      let se = 0, ae = 0, n = 0;
      const diff = new ImageData(bw, bh);
      for (let i = 0; i < A.length; i += 4) {
        let d3 = 0;
        const inGlass = M[i] > 128;
        if (inGlass) n += 3;
        for (let c = 0; c < 3; c++) { const d = A[i + c] - R[i + c]; if (inGlass) { se += d * d; ae += Math.abs(d); } d3 += Math.abs(d); }
        const v = Math.min(255, (d3 / 3) * 4) * (inGlass ? 1 : 0.35);
        diff.data[i] = v; diff.data[i + 1] = v; diff.data[i + 2] = v; diff.data[i + 3] = 255;
      }
      const mse = se / Math.max(n, 1);
      out.push({ name: shots[k].name, psnr: +(10 * Math.log10(255 * 255 / Math.max(mse, 1e-9))).toFixed(2), mae: +(ae / Math.max(n, 1)).toFixed(2) });
      sg.drawImage(img, x0, y0, bw, bh, bw * (1 + k), 0, bw, bh);
      const dc = document.createElement('canvas'); dc.width = bw; dc.height = bh; dc.getContext('2d').putImageData(diff, 0, 0);
      sg.drawImage(dc, bw * (1 + shots.length + k), 0);
    }
    return { metrics: out, sheet: sheet.toDataURL('image/png') };
  }, { refUrl: `/${refPath}`, shots, box, mask });
}

const results = fs.existsSync(`${OUT}/results.json`) ? JSON.parse(fs.readFileSync(`${OUT}/results.json`, 'utf8')) : {};
try {
  for (const scene of scenes) {
    const refPath = await reference(scene);
    const shots = [];
    let box = null, mask = null, gpu = {};
    for (const v of VARIANTS) {
      const { page, errors } = await openScene(scene, v.q);
      const cap = await captureRealtime(page);
      box ??= cap.box;
      mask ??= await captureMask(page);
      save(`${OUT}/${scene}-${v.name}.png`, cap.png);
      // Durée d'une image jusqu'à la fin du travail GPU (envoi compris), médiane de 60 : comparaison entre variantes.
      gpu[v.name] = await page.evaluate(async () => {
        const s = window.__studio; const q = s.renderer.backend.device.queue; const t = [];
        for (let i = 0; i < 60; i++) {
          await q.onSubmittedWorkDone();
          const t0 = performance.now(); s.render(); await q.onSubmittedWorkDone(); t.push(performance.now() - t0);
        }
        t.sort((a, b) => a - b); return +t[t.length >> 1].toFixed(2);
      });
      if (errors.length) console.log(`  ${scene}/${v.name} : erreurs ${errors.slice(0, 3).join(' | ')}`);
      shots.push({ name: v.name, png: cap.png });
      if (v === VARIANTS[VARIANTS.length - 1]) {
        const r = await compare(page, refPath, shots, box, mask);
        save(`${OUT}/masque-${scene}.png`, mask);
        save(`${OUT}/planche-${scene}.png`, r.sheet);
        results[scene] = { box, variants: r.metrics.map((m) => ({ ...m, gpuMs: gpu[m.name] })), date: new Date().toISOString() };
        console.log(`${scene.padEnd(7)} ` + r.metrics.map((m) => `${m.name} ${m.psnr} dB / ${m.mae}${gpu[m.name] != null ? ` · ${gpu[m.name]} ms` : ''}`).join('   '));
      }
      await page.close();
    }
  }
} finally {
  fs.writeFileSync(`${OUT}/results.json`, JSON.stringify(results, null, 2));
  await browser.close();
}
