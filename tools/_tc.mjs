// Suite de validation du plan v2.1 §11, exécutée dans Chromium headless (WebGPU SwiftShader).
// Toutes les mesures numériques sont faites en LINÉAIRE (cible HalfFloat, avant tone mapping).
import { open } from './harness.mjs';
import fs from 'node:fs';

const { browser, page, logs } = await open({ w: 900, h: 520 });
const results = [];
const rec = (id, name, pass, detail) => { results.push({ id, name, pass, detail }); console.log(`${pass ? 'PASS' : 'FAIL'}  ${id}  ${name}\n      ${JSON.stringify(detail)}`); };

// ------------------------------------------------------------------ helpers côté page
await page.evaluate(() => {
  const L = window.__lab;
  const C = [0, 1.03, 0];
  window.__t = {
    centerCam() { L.setCamera([0, 1.03, 4.0], C); },
    projR(h) { const d = 4.0; return 0.85 / (d * Math.tan((L.camera.fov * Math.PI / 180) / 2)) * (h / 2); },
    roi(img, frac) {
      const { w, h, data } = img; const R = this.projR(h) * frac; const cx = w / 2, cy = h / 2;
      const idx = [];
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const dx = x + 0.5 - cx, dy = y + 0.5 - cy; if (dx * dx + dy * dy <= R * R) idx.push((y * w + x) * 4); }
      return idx;
    },
    stats(img, idx) {
      const s = [0, 0, 0], mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9]; let bad = 0;
      for (const i of idx) for (let c = 0; c < 3; c++) { const v = img.data[i + c]; if (!Number.isFinite(v)) bad++; s[c] += v; mn[c] = Math.min(mn[c], v); mx[c] = Math.max(mx[c], v); }
      return { n: idx.length, mean: s.map((v) => +(v / idx.length).toFixed(5)), min: mn.map((v) => +v.toFixed(5)), max: mx.map((v) => +v.toFixed(5)), nonFinite: bad };
    },
    cmp(a, b, idx, eAbs = 0.001, eRel = 0.01) {
      let viol = 0, maxAbs = 0, sumSigned = 0, n = 0;
      for (const i of idx) for (let c = 0; c < 3; c++) {
        const d = a.data[i + c] - b.data[i + c]; const tol = eAbs + eRel * Math.abs(b.data[i + c]);
        if (Math.abs(d) > tol) viol++; maxAbs = Math.max(maxAbs, Math.abs(d)); sumSigned += d; n++;
      }
      return { violFrac: +(viol / n).toFixed(5), maxAbs: +maxAbs.toFixed(5), meanSigned: +(sumSigned / n).toFixed(6), samples: n };
    },
    fullIdx(img) { const idx = []; for (let i = 0; i < img.w * img.h; i++) idx.push(i * 4); return idx; },
    maxAbsArr(a, b) { let m = 0; for (let i = 0; i < a.data.length; i++) m = Math.max(m, Math.abs(a.data[i] - b.data[i])); return m; },
  };
});
const ev = (fn, arg) => page.evaluate(fn, arg);
await ev(() => window.__lab.setCaustics(false));

const BASE = { ior: 1.5, thickness: 0.5, dispersion: 0, transmission: 1, roughness: 0, internalBlur: 0, clearcoat: 0, iridescence: 0,
  attenuationInfinite: true, color: '#ffffff', samples: 1, backside: false, distortion: 0, envMapIntensity: 1, specularIntensity: 1, metalness: 0 };


// ------------------------------------------------------------------ T15–T17 caustiques
await ev(() => window.__lab.setCaustics(true, false));
const causMean = `async (L) => { const m = await L.readCausticMap(); let s = 0; const n = m.w * m.h; for (let i = 0; i < n; i++) s += m.data[i * 4 + 1]; return s / n; }`;
{
  const r = await ev(async (code) => {
    const mean = eval(code);
    const L = window.__lab, C = L.caustics;
    L.setScene('boule'); L.applyPreset('clair'); L.set({ attenuationInfinite: true, dispersion: 0 }); L.setLight(-37, 50);
    C.debugUnitWeight.value = 1; const unit = await mean(L);
    C.debugUnitWeight.value = 0; const phys = await mean(L);
    // fraction de la carte couverte par le verre (vue d'origine des rayons)
    C.debugOrigin.value = 1; const m = await L.readCausticMap(); C.debugOrigin.value = 0;
    let glass = 0, tir = 0; for (let i = 0; i < m.w * m.h; i++) { if (m.data[i*4+1] > 0.5) glass++; if (m.data[i*4+2] > 0.5) tir++; }
    const gf = glass / (m.w * m.h);
    return { E_moyen_poidsUnitaires: +unit.toFixed(5), E_moyen_physique: +phys.toFixed(5), fractionVerre: +gf.toFixed(4), pixelsReflexionTotaleSphere: tir,
             energieTransmiseParLeVerre: +((phys - (1 - gf)) / gf).toFixed(4), energieConserveeSplat: +((unit - (1 - gf)) / gf).toFixed(4) };
  }, causMean);
  const ok = r.energieConserveeSplat > 0.95 && r.energieConserveeSplat < 1.01 && r.energieTransmiseParLeVerre > 0.75 && r.energieTransmiseParLeVerre < r.energieConserveeSplat && r.pixelsReflexionTotaleSphere < 50;
  rec('T15', 'Caustiques : conservation de l’énergie du splat (poids unitaires) et transmission physique plausible (Fresnel ×2)', ok, r);
}
{
  const r = await ev(async () => {
    const L = window.__lab, C = L.caustics;
    L.setScene('boule'); L.applyPreset('clair'); L.set({ attenuationInfinite: true, dispersion: 0, color: '#ffffff' }); L.setLight(-37, 50);
    L.objects[0].custom.material.setIOR(1.0);
    const m = await L.readCausticMap();
    L.caustics.debugOrigin.value = 1; const o = await L.readCausticMap(); L.caustics.debugOrigin.value = 0;
    const errs = []; let mx = 0;
    for (let i = 0; i < m.w * m.h; i++) { const e = Math.abs(m.data[i * 4 + 1] - 1); mx = Math.max(mx, e); if (o.data[i * 4 + 1] > 0.5) errs.push(e); }
    errs.sort((a, b) => a - b);
    const q = (p) => errs[Math.min(errs.length - 1, Math.floor(p * errs.length))];
    const over = errs.filter((e) => e > 0.02).length / errs.length;
    L.applyPreset('clair');
    return { pixelsVerre: errs.length, ecartMedian: +q(0.5).toFixed(5), ecartP99: +q(0.99).toFixed(5), ecartMax: +mx.toFixed(4), fractionAuDela002: +over.toFixed(4) };
  });
  const ok = r.ecartMedian < 0.005 && r.fractionAuDela002 < 0.03;
  rec('T16', 'Caustiques à ior = 1 : carte uniforme sous le verre (médiane |E − 1| < 0,005 ; < 3 % des pixels au-delà de 0,02)', ok, r);
}
{
  const r = await ev(async () => {
    const L = window.__lab;
    L.setScene('boule'); L.applyPreset('clair'); L.set({ attenuationInfinite: true, dispersion: 0 });
    const centroid = async () => {
      const E = await L.readCausticMap();
      const R = await (async () => { const raw = await L.renderer.readRenderTargetPixelsAsync(L.caustics.receivers, 0, 0, E.w, E.h); return raw; })();
      const stride = (R.length - E.w * 4) / (E.h - 1);
      let sx = 0, sz = 0, sw = 0, mx = 0;
      for (let y = 0; y < E.h; y++) for (let x = 0; x < E.w; x++) {
        const v = E.data[(y * E.w + x) * 4 + 1]; mx = Math.max(mx, v);
        if (v > 3) { const o = y * stride + x * 4; sx += R[o] * v; sz += R[o + 2] * v; sw += v; }
      }
      return { x: sx / sw, z: sz / sw, max: mx };
    };
    L.setLight(-37, 50); const a = await centroid();
    L.setLight(53, 50); const b = await centroid();
    return { foyerA: { x: +a.x.toFixed(3), z: +a.z.toFixed(3), Emax: +a.max.toFixed(1) }, foyerB: { x: +b.x.toFixed(3), z: +b.z.toFixed(3), Emax: +b.max.toFixed(1) }, deplacement: +Math.hypot(a.x - b.x, a.z - b.z).toFixed(3) };
  });
  const ok = r.foyerA.Emax > 20 && r.foyerB.Emax > 20 && r.deplacement > 0.1;
  rec('T17', 'Caustiques : focalisation (E max > 20) et la tache se déplace quand le soleil tourne de 90°', ok, r);
}
await ev(() => window.__lab.setCaustics(false));

console.log(`\n${results.filter((r) => r.pass).length}/${results.length} PASS`); await browser.close();