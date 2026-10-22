// Tests GI (T18–T21) : exécutables seuls ou fusionnés dans tests.mjs.
import { open } from './harness.mjs';
// T19 (occlusion fine au pied du socle) exige l'espacement nominal 0,5 m ; les autres tournent en basse qualité.
const { browser, page, logs } = await open({ w: 640, h: 400, qs: process.argv[2] === '19' ? '?nots&noloop&gis=0.5&gir=96' : '?nots&noloop&gi=low' });
const ev = (fn, arg) => page.evaluate(fn, arg);
const results = [];
const rec = (id, name, pass, detail) => { results.push({ id, name, pass, detail }); console.log(`${pass ? 'PASS' : 'FAIL'}  ${id}  ${name}\n      ${JSON.stringify(detail)}`); };
await ev(() => { window.__lab.setCaustics(false); window.__lab.setGI(false); window.__lab.setMode('custom'); });
await ev(() => {
  const L = window.__lab;
  window.__g = {
    /** Moyenne linéaire d'une petite fenêtre autour de la projection d'un point monde. */
    async probe(points, gi) {
      L.setGI(gi);
      const img = await L.renderLinear('custom');
      const V = L.camera.position.constructor;
      return points.map(([x, y, z]) => {
        const v = new V(x, y, z).project(L.camera);
        const px = Math.round((v.x * 0.5 + 0.5) * img.w), py = Math.round((1 - (v.y * 0.5 + 0.5)) * img.h);
        const s = [0, 0, 0]; let n = 0;
        for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) { const o = ((py + dy) * img.w + px + dx) * 4; for (let c = 0; c < 3; c++) s[c] += img.data[o + c]; n++; }
        return s.map((v) => +(v / n).toFixed(5));
      });
    },
  };
});
const which = process.argv[2] ?? 'all';
// T18 : four blanc
if (which === 'all' || which === '18') {
  const r = await ev(async () => {
    const L = window.__lab; const V = L.camera.position.constructor;
    L.setScene('boule'); L.energyScene(true); L.giGeometry('none'); await L.convergeGI(3);
    const n = L.gi.stats.probes; const dirs = [[0, 1, 0], [0, -1, 0], [1, 0, 0], [0, 0, -1], [0.5, 0.5, 0.7]];
    let worst = 0;
    for (const i of [0, Math.floor(n / 3), Math.floor(n / 2), n - 1]) for (const d of dirs) { const e = await L.gi.readProbe(i, new V(...d).normalize()); worst = Math.max(worst, Math.abs(e[0] / Math.PI - 1), Math.abs(e[2] / Math.PI - 1)); }
    // sol seul sous environnement blanc : GI ≡ IBL
    L.showDecor(true); L.giGeometry('floor'); await L.convergeGI(30);
    L.setCamera([1.2, 3.6, 4.6], [0, 0.3, 0]);
    const pts = [[1.4, 0, 0.2], [-1.2, 0, 0.4], [1.0, 0, -1.6], [-1.6, 0, -1.2]];
    const gi = await window.__g.probe(pts, true), ibl = await window.__g.probe(pts, false);
    const ratios = gi.map((g, k) => +(g[1] / ibl[k][1]).toFixed(4));
    L.energyScene(false); L.showDecor(false); L.setScene('boule');
    return { ecartMaxSondesVsPi: +worst.toFixed(5), ratiosSolGIsurIBL: ratios };
  });
  rec('T18', 'GI four blanc : sondes sans géométrie = π (±1 %) ; sol seul, GI ≡ IBL (±1,5 %)', r.ecartMaxSondesVsPi < 0.01 && r.ratiosSolGIsurIBL.every((x) => Math.abs(x - 1) < 0.015), r);
}
if (which === 'all' || which === '19') {
  const r = await ev(async () => {
    const L = window.__lab;
    L.setScene('atelier'); L.setCamera([1.2, 3.6, 4.6], [0, 0.3, 0]);
    const sun = L.scene.children.find((c) => c.isDirectionalLight), I0 = sun.intensity;
    const pts = { piedSocle: [0.95, 0, 0.85], piedPanneauOrange: [1.45, 0, 0.6], sousPanneauBlanc: [-0.8, 0, -1.25], solLibre: [-1.0, 0, 1.6], flancSocle: [0.6, 0.09, 1.02] };
    const keys = Object.keys(pts), P = keys.map((k) => pts[k]);
    const measure = async () => { await L.convergeGI(50); const gi = await window.__g.probe(P, true), ibl = await window.__g.probe(P, false); const o = {}; keys.forEach((k, i) => { o[k] = { gi: gi[i], ibl: ibl[i], ratioG: +(gi[i][1] / ibl[i][1]).toFixed(3), rbGI: +(gi[i][0] / gi[i][2]).toFixed(3), rbIBL: +(ibl[i][0] / ibl[i][2]).toFixed(3) }; }); return o; };
    // Occlusion : environnement seul (sans soleil, le rebond du sol éclairé compense et masque l'occlusion).
    sun.intensity = 0; const envOnly = await measure();
    // Référence d'occlusion : même GI, décor seul (sol + mur), sans socle ni panneaux.
    L.giGeometry('decor'); await L.convergeGI(50); const decorOnly = await window.__g.probe(P, true); L.giGeometry('scene');
    keys.forEach((k, i) => { envOnly[k].ratioVsDecor = +(envOnly[k].gi[1] / decorOnly[i][1]).toFixed(3); });
    sun.intensity = I0; const withSun = await measure();
    return { envOnly, withSun };
  });
  const occl = r.envOnly.piedSocle.ratioVsDecor < 0.92 && r.envOnly.piedPanneauOrange.ratioVsDecor < 0.92 && Math.abs(r.envOnly.solLibre.ratioVsDecor - 1) < 0.05;
  const bleed = r.withSun.piedPanneauOrange.rbGI > r.withSun.piedPanneauOrange.rbIBL * 1.03;
  rec('T19', 'GI atelier : occlusion (environnement seul) au pied du socle et du panneau (sol) : −8 % mini vs décor seul, sol libre ±5 % ; rebond orangé au pied du panneau (R/B +3 % mini, soleil)', occl && bleed, r);
}
if (which === 'all' || which === '20') {
  const r = await ev(async () => {
    const L = window.__lab; const V = L.camera.position.constructor;
    L.setScene('atelier'); L.setLight(-37, 50); await L.convergeGI(40);
    const n = L.gi.stats.probes, ids = Array.from({ length: 24 }, (_, k) => Math.floor((k + 0.5) * n / 24)), d = new V(0.3, 0.8, 0.5).normalize();
    const read = async () => Promise.all(ids.map((i) => L.gi.readProbe(i, d)));
    const a = await read(); L.gi.update(L.scene, L.scene.children.find((c) => c.isDirectionalLight), 1); const b = await read();
    let dmax = 0, ref = 0; a.forEach((x, k) => { dmax = Math.max(dmax, Math.abs(x[1] - b[k][1])); ref = Math.max(ref, x[1]); });
    // changement de soleil : convergence incrémentale (hystérésis) vs reconvergence à froid
    L.setLight(80, 35);
    const sun = L.scene.children.find((c) => c.isDirectionalLight);
    L.gi.update(L.scene, sun, 60); await L.renderer.backend.device.queue.onSubmittedWorkDone();
    const inc = await read(); await L.convergeGI(60); const cold = await read(); await L.convergeGI(60); const cold2 = await read();
    const rel = (A, B) => { let e = 0, m = 0; A.forEach((x, k) => { e = Math.max(e, Math.abs(x[1] - B[k][1])); m = Math.max(m, B[k][1]); }); return e / m; };
    L.setLight(-37, 50);
    // Plancher de bruit : deux reconvergences à froid indépendantes. L'incrémental doit faire aussi bien (×1,5).
    return { variationFrameMax: +(dmax / ref).toFixed(4), ecartApres60FramesVsFroid: +rel(inc, cold).toFixed(4), bruitFroidVsFroid: +rel(cold2, cold).toFixed(4) };
  });
  rec('T20', 'GI temporelle : variation frame à frame < 3 % (sondes convergées) ; après rotation du soleil, 60 frames ≡ reconvergence à froid (< max(5 %, 1,5 × bruit froid/froid))', r.variationFrameMax < 0.03 && r.ecartApres60FramesVsFroid < Math.max(0.05, 1.5 * r.bruitFroidVsFroid), r);
}
console.log(`${results.filter((x) => x.pass).length}/${results.length} PASS`);
if (results.some((x) => !x.pass)) process.exitCode = 1;
console.log(logs.filter((l) => /pageerror|\[error\]/.test(l)).slice(0, 10).join('\n'));
await browser.close();
