import { runPuddleTest } from './tests-puddle.mjs';
// Suite de validation du plan v2.1 §11, exécutée dans Chromium headless (WebGPU SwiftShader).
// Toutes les mesures numériques sont faites en LINÉAIRE (cible HalfFloat, avant tone mapping).
import { open, FXC_FALLBACK, pageLogs } from './harness.mjs';
import { lintWGSL } from './wgsl-lint.mjs';
import { runTypeTests } from './tests-type.mjs';
import { runStateTests } from './tests-etats.mjs';
import fs from 'node:fs';

const { browser, page, logs } = await open({ w: 900, h: 520, qs: '?nots&noloop&gi=low' });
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
await ev(() => { window.__lab.setCaustics(false); window.__lab.setGI(false); });

const BASE = { ior: 1.5, thickness: 0.5, dispersion: 0, transmission: 1, roughness: 0, internalBlur: 0, clearcoat: 0, iridescence: 0,
  attenuationInfinite: true, color: '#ffffff', samples: 1, backside: false, distortion: 0, envMapIntensity: 1, specularIntensity: 1, metalness: 0 };

// ------------------------------------------------------------------ T1 WGSL
{
  const r = await ev(async () => {
    const L = window.__lab; L.setMode('custom'); L.setScene('boule'); L.applyPreset('clair'); L.renderOnce();
    const c = (await L.shader(0, 'custom')).fragmentShader, n = (await L.shader(0, 'native')).fragmentShader;
    const count = (s, re) => (s.match(re) || []).length;
    return {
      custom: { textureDimensions: count(c, /textureDimensions/g), bicubicWeights: count(c, /0\.1666/g), glassLodSamples: count(c, /glassLod\s*\)/g), textures: count(c, /texture_2d</g) },
      native: { textureDimensions: count(n, /textureDimensions/g), bicubicWeights: count(n, /0\.1666/g), textures: count(n, /texture_2d</g) },
    };
  });
  rec('T1', 'WGSL custom sans chemin de transmission natif (bicubique/viewport)', r.custom.textureDimensions === 0 && r.custom.bicubicWeights === 0 && r.custom.glassLodSamples > 0 && r.native.textureDimensions > 0, r);
}

// ------------------------------------------------------------------ T2 copies de framebuffer
{
  const r = await ev(async () => {
    const L = window.__lab; const R = L.renderer; let copies = 0;
    const orig = R.copyFramebufferToTexture.bind(R);
    R.copyFramebufferToTexture = (...a) => { copies++; return orig(...a); };
    await L.renderLinear('custom'); const customCopies = copies; copies = 0;
    await L.renderLinear('native'); const nativeCopies = copies;
    R.copyFramebufferToTexture = orig;
    return { customCopies, nativeCopies };
  });
  rec('T2', 'Aucune copie native du framebuffer en mode custom (le natif en fait)', r.customCopies === 0 && r.nativeCopies > 0, r);
}

// ------------------------------------------------------------------ T3 énergie bilatérale
for (const variant of [{ samples: 1, backside: false }, { samples: 8, backside: true }]) {
  const r = await ev(async ([base, v]) => {
    const L = window.__lab, T = window.__t;
    L.setScene('boule'); L.set({ ...base, ...v }); T.centerCam(); L.energyScene(true);
    const n = await L.renderLinear('native'); const c = await L.renderLinear('custom');
    const idx = T.roi(n, 0.85);
    const out = { native: T.stats(n, idx), custom: T.stats(c, idx), cmp: T.cmp(c, n, idx) };
    L.energyScene(false);
    return out;
  }, [BASE, variant]);
  const ok = r.cmp.violFrac <= 0.01 && Math.abs(r.cmp.meanSigned) <= 0.002 && r.custom.nonFinite === 0;
  rec('T3', `Énergie vs natif, fond+env blancs, tolérance bilatérale 0.001+1% (samples ${variant.samples}, backside ${variant.backside})`, ok, r);
}

// ------------------------------------------------------------------ T3b biais sur décor réel
{
  const r = await ev(async (base) => {
    const L = window.__lab, T = window.__t;
    L.setScene('boule'); L.set({ ...base, backdropScale: 1.0 }); T.centerCam();
    const n = await L.renderLinear('native'); const c = await L.renderLinear('custom');
    const idx = T.roi(n, 0.85);
    return { native: T.stats(n, idx).mean, custom: T.stats(c, idx).mean, cmp: T.cmp(c, n, idx, 0.01, 0.05) };
  }, BASE);
  // Images non identiques par construction (bilinéaire+LOD vs bicubique) : on vérifie l'absence de biais systématique.
  const ok = Math.abs(r.cmp.meanSigned) <= 0.005;
  rec('T3b', 'Décor réel, mêmes paramètres, capture ×1 : biais moyen custom − natif ≤ 0.005 (pas d’assombrissement/éclaircissement systématique)', ok, r);
}

// ------------------------------------------------------------------ T4 invariants ior = 1
{
  const r = await ev(async (base) => {
    const L = window.__lab, T = window.__t;
    L.setScene('boule'); L.set({ ...base, thickness: 1 }); T.centerCam(); L.debugScene(true);
    L.set({ ior: 1.0 }); L.setDebugView(1); const d1 = await L.renderLinear('custom');
    L.set({ ior: 1.5 }); const d15 = await L.renderLinear('custom');
    const idx = T.roi(d1, 0.9);
    // LOD à ior = 1 : la rugosité ne doit rien changer
    L.set({ ior: 1.0, roughness: 0.0 }); L.setDebugView(2); const l0 = await L.renderLinear('custom');
    L.set({ ior: 1.0, roughness: 0.6 }); const l6 = await L.renderLinear('custom');
    L.set({ ior: 1.5, roughness: 0.6 }); const l6b = await L.renderLinear('custom');
    L.setDebugView(0); L.debugScene(false);
    return { displacement_ior1: T.stats(d1, idx), displacement_ior15: T.stats(d15, idx), lod_ior1_r0: T.stats(l0, idx).mean, lod_ior1_r06: T.stats(l6, idx).mean, lod_ior15_r06: T.stats(l6b, idx).mean };
  }, BASE);
  // vue 1 = |uv_réfracté − uv_écran| × 50 ; seuil 5e-3 ⇒ < 1e-4 en UV (≈ 0,05 px sur 540 px) : précision flottante
  const ok = Math.max(...r.displacement_ior1.max.slice(0, 2)) < 5e-3 && r.displacement_ior15.mean[0] > 0.05
    && Math.abs(r.lod_ior1_r0[0] - r.lod_ior1_r06[0]) < 1e-3 && r.lod_ior15_r06[0] > r.lod_ior1_r06[0] + 0.05;
  rec('T4', 'ior = 1 : aucun déplacement, rugosité sans effet sur le LOD (sensibilité vérifiée à ior 1.5)', ok, r);
}

// ------------------------------------------------------------------ T5 Beer-Lambert
{
  const r = await ev(async (base) => {
    const L = window.__lab, T = window.__t;
    L.setScene('boule'); L.set(base); T.centerCam(); L.debugScene(true); L.setDebugView(3);
    const g = L.objects[0].custom.material.glass;
    g.attenuationColor.value.setRGB(0.2, 0.5, 0.8); g.attenuationDistance.value = 1.0; g.attenuationEnabled.value = 1;
    const out = {};
    for (const Lm of [0, 1, 2]) { g.debugLength.value = Lm; const img = await L.renderLinear('custom'); out[`L${Lm}`] = T.stats(img, T.roi(img, 0.3)).mean; }
    g.attenuationColor.value.setRGB(0.05, 0.05, 0.05); g.attenuationEnabled.value = 0; g.debugLength.value = 2;
    { const img = await L.renderLinear('custom'); out.infinite_darkColor_L2 = T.stats(img, T.roi(img, 0.3)).mean; }
    g.attenuationColor.value.setRGB(0.0, 0.5, 1.0); g.attenuationEnabled.value = 1; g.debugLength.value = 1;
    { const img = await L.renderLinear('custom'); out.zeroComponent_L1 = T.stats(img, T.roi(img, 0.3)); }
    g.debugLength.value = -1; L.setDebugView(0); L.debugScene(false);
    return out;
  }, BASE);
  const near = (a, e) => a.every((v, i) => Math.abs(v - e[i]) <= 2e-3 + 0.01 * e[i]);
  const ok = near(r.L0, [1, 1, 1]) && near(r.L1, [0.2, 0.5, 0.8]) && near(r.L2, [0.04, 0.25, 0.64]) && near(r.infinite_darkColor_L2, [1, 1, 1]) && r.zeroComponent_L1.nonFinite === 0;
  rec('T5', 'Beer-Lambert : T(0)=1, T(D)=c, T(2D)=c², D=∞ → 1, composante nulle sans NaN', ok, r);
}

// ------------------------------------------------------------------ T6 transitions sans recompilation
{
  const r = await ev(async (base) => {
    const L = window.__lab, T = window.__t; const B = L.renderer.backend;
    let pipelines = 0; const orig = B.createRenderPipeline.bind(B); B.createRenderPipeline = (...a) => { pipelines++; return orig(...a); };
    L.set({ ...base, transmission: 0 }); L.setScene('boule'); T.centerCam();     // instance CONSTRUITE à transmission 0
    const m = L.objects[0].custom.material, back = L.objects[0].group.back;
    const A = await L.renderLinear('custom');
    const v0 = [m.version, back.version]; const p0 = pipelines;
    L.set({ transmission: 1 }); const Bimg = await L.renderLinear('custom');
    L.set({ transmission: 0 }); const Cimg = await L.renderLinear('custom');
    const p1 = pipelines;
    L.set({ transmission: 1, dispersion: 0 }); const D0 = await L.renderLinear('custom');
    L.set({ dispersion: 2 }); const D2 = await L.renderLinear('custom');
    L.set({ dispersion: 0 }); const D0b = await L.renderLinear('custom');
    const p2 = pipelines; const v1 = [m.version, back.version];
    B.createRenderPipeline = orig;
    const full = T.fullIdx(A);
    return {
      transmission_0_vs_0: T.maxAbsArr(A, Cimg), transmission_0_vs_1_meanDiff: T.cmp(Bimg, A, full).meanSigned,
      dispersion_0_vs_0: T.maxAbsArr(D0, D0b), dispersion_0_vs_2_maxDiff: T.maxAbsArr(D0, D2),
      materialVersions_before: v0, materialVersions_after: v1, newPipelines_during_transitions: [p1 - p0, p2 - p1],
    };
  }, BASE);
  const ok = r.transmission_0_vs_0 <= 1e-3 && Math.abs(r.transmission_0_vs_1_meanDiff) > 1e-3 && r.dispersion_0_vs_0 <= 1e-3 && r.dispersion_0_vs_2_maxDiff > 1e-3
    && r.materialVersions_before.join() === r.materialVersions_after.join() && r.newPipelines_during_transitions.every((n) => n === 0);
  rec('T6', 'transmission 0→1→0 et dispersion 0→2→0 : images identiques au retour, 0 pipeline créé, version inchangée', ok, r);
}

// ------------------------------------------------------------------ T7 isolation des groupes
{
  const r = await ev(async () => {
    const L = window.__lab, T = window.__t;
    L.applyPreset('clair'); L.setScene('deux'); L.setCamera([0, 1.2, 4.2], [0, 0.64, 0]);
    const M1 = await L.renderLinear('custom');
    const c0 = await L.readGroupTarget(0, 'clean'), b0 = await L.readGroupTarget(0, 'backside');
    L.objects[1].custom.material.color.setRGB(1, 0, 1);                      // teinte forte sur B
    await L.renderLinear('custom');
    const c1 = await L.readGroupTarget(0, 'clean'), b1 = await L.readGroupTarget(0, 'backside');
    L.objects[1].custom.material.color.set(L.objects[1].tint);
    const M1b = await L.renderLinear('custom');
    L.reverseGroups();                                                        // ordre d'enregistrement inversé
    const M2 = await L.renderLinear('custom');
    const bindOk = L.objects.every((o) => o.custom.material.backdropTextureNode.value === (o.group.options.backside ? o.group.backsideTarget.texture : o.group.clean.texture));
    return { cleanA_change_when_B_tinted: T.maxAbsArr(c0, c1), backsideA_change_when_B_tinted: T.maxAbsArr(b0, b1), main_order_AB_vs_BA: T.maxAbsArr(M1b, M2), main_repeat: T.maxAbsArr(M1, M1b), faceAvantLitSaCible: bindOk };
  });
  const ok = r.cleanA_change_when_B_tinted === 0 && r.backsideA_change_when_B_tinted === 0 && r.main_order_AB_vs_BA <= 1e-3 && r.faceAvantLitSaCible;
  rec('T7', 'Groupes indépendants : teinter B ne touche pas clean[A]/backside[A] ; ordre A/B sans effet', ok, r);
}

// ------------------------------------------------------------------ T8 restauration et réentrance
{
  const r = await ev(async () => {
    const L = window.__lab; const M = L.manager, S = L.scene, Cam = L.camera, R = L.renderer;
    L.setScene('deux'); L.setMode('custom');
    const snap = () => ({ vis: L.objects.map((o) => o.custom.visible), mats: L.objects.map((o) => o.custom.material === o.group.front), mask: Cam.layers.mask, bg: S.background, rt: R.getRenderTarget() });
    const before = snap();
    let err1 = null; M.debugFailAfterMutation = true; try { M.capture(S, Cam); } catch (e) { err1 = e.message; } M.debugFailAfterMutation = false;
    const after1 = snap();
    // Réentrance : une capture déclenchée pendant une capture
    const victim = S.children.find((c) => c.isGroup && c.children.length > 1); const wall = victim.children[0];
    let err2 = null; wall.onBeforeRender = () => { wall.onBeforeRender = () => {}; M.capture(S, Cam); };
    try { M.capture(S, Cam); } catch (e) { err2 = e.message; } wall.onBeforeRender = () => {};
    const after2 = snap();
    let err3 = null; try { M.capture(S, Cam); } catch (e) { err3 = e.message; }  // le verrou ne doit pas rester pris
    const eq = (a, b) => a.vis.join() === b.vis.join() && a.mats.join() === b.mats.join() && a.mask === b.mask && a.bg === b.bg && a.rt === b.rt;
    return { err1, err2, err3, restoredAfterInjected: eq(before, after1), restoredAfterReentrant: eq(before, after2), mats: after2.mats, vis: after2.vis };
  });
  const ok = !!r.err1 && /réentrant/.test(r.err2 || '') && r.err3 === null && r.restoredAfterInjected && r.restoredAfterReentrant;
  rec('T8', 'Restauration try/finally après erreur injectée et après appel réentrant ; verrou libéré', ok, r);
}

// ------------------------------------------------------------------ T9 cycle de vie / resize
{
  const r = await ev(async () => {
    const L = window.__lab, R = L.renderer;
    const size = () => { const [x, y] = L.dbSize(); return { x, y }; };
    L.setScene('boule'); await L.renderLinear('custom');
    const tex0 = R.info.memory.textures;
    const s0 = size(); const W = s0.x, H = s0.y;
    for (let k = 0; k < 4; k++) {
      L.setScene('deux'); await L.renderLinear('custom');
      R.setSize(W / 2 + 37 * k, H / 2 + 11 * k, false); await L.renderLinear('custom');
      L.setScene('boule'); await L.renderLinear('custom');
      R.setSize(W, H, false);
    }
    await L.renderLinear('custom'); await L.renderLinear('custom');
    const tex1 = R.info.memory.textures;
    const g = L.objects[0].group; const s1 = size();
    return { texturesBefore: tex0, texturesAfter: tex1, cleanSize: [g.clean.width, g.clean.height], expectedClean: [Math.round(s1.x * 0.75), Math.round(s1.y * 0.75)], backsideSize: [g.backsideTarget.width, g.backsideTarget.height], expectedBackside: [Math.round(s1.x * 0.5), Math.round(s1.y * 0.5)] };
  });
  const ok = r.texturesAfter === r.texturesBefore && r.cleanSize.join() === r.expectedClean.join() && r.backsideSize.join() === r.expectedBackside.join();
  rec('T9', 'Cycle création/resize/suppression ×4 : compteur de textures revenu, tailles = drawing buffer × échelle', ok, r);
}

// ------------------------------------------------------------------ T10 invariance d'échelle du dépoli
{
  const r = await ev(async (base) => {
    const L = window.__lab, T = window.__t;
    L.setScene('boule'); L.set({ ...base, roughness: 0.35, backside: false, backdropScale: 1.0 }); T.centerCam();
    const nat = await L.renderLinear('native');
    const c100 = await L.renderLinear('custom');
    L.set({ backdropScale: 0.5 }); const c50 = await L.renderLinear('custom');
    // Heuristique du plan v2.1 §6.4 (lodRough = r'·log2(texW)) : on la simule en forçant refSize = texSize
    const m = L.objects[0].custom.material; m.backdropRefSize.value.copy(m.backdropSize.value);
    const L50 = await (async () => { L.renderer.setRenderTarget(null); const img = await L.renderLinear('custom'); return img; })();
    L.set({ backdropScale: 1.0 }); await L.renderLinear('custom'); m.backdropRefSize.value.copy(m.backdropSize.value);
    const L100 = await L.renderLinear('custom');
    const idx = T.roi(c100, 0.8);
    const mad = (a, b) => { let s = 0; for (const i of idx) for (let k = 0; k < 3; k++) s += Math.abs(a.data[i + k] - b.data[i + k]); return +(s / (idx.length * 3)).toFixed(5); };
    return { corrige: { scale1_vs_scale05: mad(c100, c50), natif_vs_scale1: mad(nat, c100), natif_vs_scale05: mad(nat, c50) },
             heuristiquePlan: { scale1_vs_scale05: mad(L100, L50), natif_vs_scale05: mad(nat, L50) } };
  }, BASE);
  const ok = r.corrige.scale1_vs_scale05 < r.heuristiquePlan.scale1_vs_scale05 && r.corrige.natif_vs_scale05 < r.heuristiquePlan.natif_vs_scale05;
  rec('T10', 'Dépoli : écart entre échelles de capture 1 et 0.5 (LOD corrigé vs heuristique du plan v2.1)', ok, r);
}

// ------------------------------------------------------------------ T11 domaine des paramètres
{
  const r = await ev(() => {
    const L = window.__lab; const m = L.objects[0].custom.material; const tries = {};
    const t = (k, f) => { try { f(); tries[k] = 'accepté'; } catch (e) { tries[k] = 'refusé'; } };
    t('attenuationDistance=0', () => m.setGlassParams({ attenuationDistance: 0 }));
    t('attenuationDistance=-1', () => m.setGlassParams({ attenuationDistance: -1 }));
    t('attenuationDistance=Infinity', () => m.setGlassParams({ attenuationDistance: Infinity }));
    t('ior=0.9', () => m.setIOR(0.9));
    t('ior=NaN', () => m.setIOR(NaN));
    t('dispersion=-0.1', () => m.setGlassParams({ dispersion: -0.1 }));
    t('transmission=1.2', () => m.setGlassParams({ transmission: 1.2 }));
    t('samples=3', () => { m.samples = 3; });
    return tries;
  });
  const ok = r['attenuationDistance=0'] === 'refusé' && r['attenuationDistance=-1'] === 'refusé' && r['attenuationDistance=Infinity'] === 'accepté'
    && r['ior=0.9'] === 'refusé' && r['ior=NaN'] === 'refusé' && r['dispersion=-0.1'] === 'refusé' && r['transmission=1.2'] === 'refusé' && r['samples=3'] === 'refusé';
  rec('T11', 'Domaine public validé à l’affectation (D>0 ou ∞, ior ≥ 1, dispersion ≥ 0, samples ∈ {1,4,8,16})', ok, r);
}

// ------------------------------------------------------------------ T12 capture clean partagée
{
  const r = await ev(async () => {
    const L = window.__lab, T = window.__t, M = L.manager, R = L.renderer;
    L.applyPreset('clair'); L.setScene('deux'); L.setCamera([0, 1.2, 4.2], [0, 0.64, 0]);
    M.options.shareClean = true; L.reverseGroups(); L.reverseGroups();
    // Le shadow map du soleil passe aussi par renderer.render (caméra de l'ombre) : exclu du comptage.
    const shadowCam = L.scene.children.find((c) => c.isDirectionalLight).shadow.camera;
    let calls = 0; const orig = R.render.bind(R); R.render = (...a) => { if (a[1] !== shadowCam) calls++; return orig(...a); };
    await L.renderLinear('custom'); const sharedCalls = calls - 1; // −1 : rendu principal
    R.render = orig;
    const sameTarget = L.objects[0].group.clean === L.objects[1].group.clean;
    const sharedImg = await L.renderLinear('custom');
    M.options.shareClean = false; L.reverseGroups(); L.reverseGroups();
    calls = 0; R.render = (...a) => { if (a[1] !== shadowCam) calls++; return orig(...a); };
    const soloImg = await L.renderLinear('custom'); const soloCalls = calls - 1;
    R.render = orig;
    const soloCount = M.cleanCaptureCount;
    M.options.shareClean = true; L.reverseGroups(); L.reverseGroups();
    return { capturesParFrame_partage: sharedCalls, capturesParFrame_solo: soloCalls, cibleClean_identique: sameTarget, cleanCount_solo: soloCount, cleanCount_partage: M.cleanCaptureCount, image_partage_vs_solo_maxAbs: T.maxAbsArr(sharedImg, soloImg) };
  });
  const ok = r.capturesParFrame_partage === 3 && r.capturesParFrame_solo === 4 && r.cibleClean_identique && r.cleanCount_solo === 2 && r.cleanCount_partage === 1 && r.image_partage_vs_solo_maxAbs === 0;
  rec('T12', 'Capture clean partagée : G+1 captures au lieu de 2G, image identique au bit près au mode non partagé', ok, r);
}

// ------------------------------------------------------------------ T13 plafond de mips
{
  const r = await ev(async () => {
    const L = window.__lab; const M = L.manager, B = L.renderer.backend;
    L.setScene('boule'); await L.renderLinear('custom');
    const g = L.objects[0].group;
    const lv = (rt) => B.get(rt.texture)?.texture?.mipLevelCount;
    const full = (rt) => Math.floor(Math.log2(Math.max(rt.width, rt.height))) + 1;
    const out = { clean: [lv(g.clean), full(g.clean)], backside: [lv(g.backsideTarget), full(g.backsideTarget)], uniformFront: L.objects[0].custom.material.backdropMipCount.value };
    M.options.maxMipLevels = 0; L.setScene('boule'); await L.renderLinear('custom');
    const g2 = L.objects[0].group; out.sansPlafond = [lv(g2.clean), full(g2.clean)];
    M.options.maxMipLevels = 8; L.setScene('boule'); await L.renderLinear('custom');
    return out;
  });
  const ok = r.clean[0] === Math.min(8, r.clean[1]) && r.backside[0] === Math.min(8, r.backside[1]) && r.uniformFront === r.backside[0] && r.sansPlafond[0] === r.sansPlafond[1];
  rec('T13', 'Mips plafonnées à 8 niveaux sur le GPU (mipLevelCount) et uniform de LOD cohérent ; 0 = chaîne complète', ok, r);
}

// ------------------------------------------------------------------ T14 raccourci sans flou interne
{
  const r = await ev(async (base) => {
    const L = window.__lab, T = window.__t;
    L.setScene('boule'); L.set({ ...base, internalBlur: 0, samples: 1, dispersion: 0.5, backside: true }); T.centerCam();
    const s1 = await L.renderLinear('custom');
    L.set({ samples: 8 }); const s8 = await L.renderLinear('custom');
    const wgsl = (await L.shader(0, 'custom')).fragmentShader;
    return { s1_vs_s8_sansFlou_maxAbs: T.maxAbsArr(s1, s8), brancheUniform: /if\s*\(\s*\(?\s*object\.nodeUniform\d+\s*>\s*0\.0/.test(wgsl) || wgsl.includes('> 0.0 )') };
  }, BASE);
  const ok = r.s1_vs_s8_sansFlou_maxAbs === 0;
  rec('T14', 'internalBlur = 0 : 8 échantillons ≡ 1 échantillon au bit près (une seule lecture via branche uniform)', ok, r);
}

// ------------------------------------------------------------------ T15–T17 caustiques
await ev(() => { window.__lab.setCaustics(true, false); window.__lab.setCausticsOptions({ softness: 0, accumulate: false }); });   // T15–T17 : mode une direction, sans accumulation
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
// ------------------------------------------------------------------ T22 caustiques douces (soleil étendu + accumulation)
{
  const r = await ev(async () => {
    const L = window.__lab, C = L.caustics;
    L.setScene('boule'); L.applyPreset('clair'); L.set({ attenuationInfinite: true, dispersion: 0 }); L.setLight(-37, 50);
    L.setCaustics(true, false);
    const stat = (m) => { let e = 0, mx = 0; const n = m.w * m.h; for (let i = 0; i < n; i++) { const v = m.data[i * 4 + 1]; e += v; if (v > mx) mx = v; } return { e, mx }; };
    // dur : une direction, pas d'accumulation
    L.setCausticsOptions({ softness: 0, accumulate: false }); L.causticsUpdates(1);
    const hard = stat(await L.readCausticMap(false));
    // doux : cône de 0,25°, accumulation, 48 updates
    L.setCausticsOptions({ softness: 0.25, accumulate: true }); L.causticsUpdates(48);
    const ageAfter = C.age, converged = C.converged;
    const m1 = await L.readCausticMap(false);
    const soft = stat(m1);
    const d = [];
    let prev = new Float32Array(m1.data);
    for (let k = 0; k < 3; k++) {
      L.causticsUpdates(1);
      const m = await L.readCausticMap(false);
      let diff = 0, sum = 0; const n = m.w * m.h;
      for (let i = 0; i < n; i++) { diff += Math.abs(m.data[i * 4 + 1] - prev[i * 4 + 1]); sum += prev[i * 4 + 1]; }
      d.push(diff / sum); prev = new Float32Array(m.data);
    }
    // invalidation : bouger le soleil remet l'âge à 0
    L.setLight(-30, 50); L.causticsUpdates(1); const ageAfterMove = C.age;
    L.setLight(-37, 50); L.setCausticsOptions({ softness: 0, accumulate: false });
    return { energieDur: +hard.e.toFixed(1), energieDoux: +soft.e.toFixed(1), ecartEnergie: +(soft.e / hard.e - 1).toFixed(4), EmaxDur: +hard.mx.toFixed(1), EmaxDoux: +soft.mx.toFixed(1),
             variationInterFrame: d.map((v) => +v.toFixed(5)), age: ageAfter, converged, ageApresDeplacementSoleil: ageAfterMove };
  });
  const ok = Math.abs(r.ecartEnergie) < 0.02 && r.EmaxDoux < r.EmaxDur && Math.max(...r.variationInterFrame) < 0.01 && r.converged && r.ageApresDeplacementSoleil === 1;
  rec('T22', 'Caustiques douces : énergie conservée (±2 %), E max plus faible, carte stable après convergence (< 1 %), invalidation au déplacement du soleil', ok, r);
}
await ev(() => window.__lab.setCaustics(false));

// T23 — ordonnanceur : en scène statique, ombres/caustiques/GI tournent une fois (ou jusqu'à convergence), puis plus ;
// un changement de soleil relance ombres + caustiques + GI ; un déplacement du verre relance les caustiques seules.
{
  const r = await ev(async () => {
    const L = window.__lab; L.setMode('custom'); L.setScene('boule'); L.setCaustics(true, false); L.setCausticsOptions({ accumulate: false }); L.setGI(true); L.setShadows(true);
    L.gi.options.convergeFrames = 6;
    const runs = () => Object.fromEntries(L.scheduler.status.map((p) => [p.name, p.runs]));
    const diff = (a, b) => Object.fromEntries(Object.keys(b).map((k) => [k, b[k] - a[k]]));
    for (let i = 0; i < 12; i++) L.renderOnce();
    const s0 = runs(); for (let i = 0; i < 10; i++) L.renderOnce(); const statique = diff(s0, runs());
    const s1 = runs(); L.setLight(40, 45); for (let i = 0; i < 10; i++) L.renderOnce(); const soleil = diff(s1, runs());
    const s2 = runs(); const g = L.scene.getObjectByName('glass'); g.position.x += 0.2; for (let i = 0; i < 4; i++) L.renderOnce(); g.position.x -= 0.2; for (let i = 0; i < 4; i++) L.renderOnce(); const verre = diff(s2, runs());
    L.setLight(-37, 50); L.gi.options.convergeFrames = 96; L.setCausticsOptions({ accumulate: true });
    return { statique, soleil, verre, total: runs() };
  });
  const z = (d, ks) => ks.every((k) => d[k] === 0);
  const ok = z(r.statique, ['ombres', 'caustiques', 'gi']) && r.soleil.ombres === 1 && r.soleil.caustiques >= 1 && r.soleil.gi >= 6
    && r.verre.caustiques >= 2 && r.verre.ombres === 0 && r.verre.gi === 0;
  rec('T23', 'Ordonnanceur : rien ne tourne en scène statique ; soleil → ombres + caustiques + GI ; verre déplacé → caustiques seules', ok, r);
}

// ------------------------------------------------------------------ T21 épaisseur mesurée
{
  const r = await ev(async (base) => {
    const L = window.__lab, T = window.__t;
    const ring = (img, f0, f1) => {
      const { w, h } = img; const R = T.projR(h); const cx = w / 2, cy = h / 2; const idx = [];
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy); if (d >= R * f0 && d <= R * f1) idx.push((y * w + x) * 4); }
      return idx;
    };
    // Canal vert : le rouge d'une atténuation rouge/orangée vaut 1 (non atténué) et masquerait l'écart.
    const lum = (m) => m[1];
    // (a) boule : transmission Beer-Lambert (vue 3 = T) au centre vs anneau de bord, orangé, D = 0,5
    L.setScene('boule'); L.set({ ...base, backside: true, attenuationInfinite: false, attenuationColor: '#ff8a50', attenuationDistance: 0.5 });
    T.centerCam(); L.debugScene(true); L.setDebugView(3);
    const out = {};
    for (const mode of ['uniform', 'measured']) {
      L.set({ thicknessMode: mode });
      const img = await L.renderLinear('custom');
      const c = T.stats(img, T.roi(img, 0.15)).mean, e = T.stats(img, ring(img, 0.6, 0.75)).mean;
      out[mode] = { centre: c, bord: e, rapportCentreBord_vert: +(lum(c) / lum(e)).toFixed(4) };
    }
    // (b) plaque (RoundedBox 2,2 × 1,5 × 0,14) vue de face : vue 5 = épaisseur effective (r), g = 1 si mesurée
    L.setScene('plaque'); L.set({ ...base, backside: true, thicknessMode: 'measured' });
    const a = -0.35; L.setCamera([4 * Math.sin(a), 0.76, 0.2 + 4 * Math.cos(a)], [0, 0.76, 0.2]);
    L.setDebugView(5);
    const patch = (img) => { const idx = []; const cx = img.w >> 1, cy = img.h >> 1; for (let y = cy - 6; y <= cy + 6; y++) for (let x = cx - 6; x <= cx + 6; x++) idx.push((y * img.w + x) * 4); return T.stats(img, idx); };
    { const s = patch(await L.renderLinear('custom')); out.plaque_mesuree = { epaisseur: s.mean[0], min: s.min[0], max: s.max[0], fractionMesuree: s.mean[1] }; }
    L.set({ thicknessMode: 'uniform' });
    { const s = patch(await L.renderLinear('custom')); out.plaque_uniforme = { epaisseur: s.mean[0], fractionMesuree: s.mean[1] }; }
    // repli : mode measured sans passe arrière ≡ uniforme
    L.set({ thicknessMode: 'measured', backside: false });
    { const s = patch(await L.renderLinear('custom')); out.plaque_mesuree_sansArriere = { epaisseur: s.mean[0], fractionMesuree: s.mean[1] }; }
    L.set({ thicknessMode: 'uniform' }); L.setDebugView(0); L.debugScene(false);
    return out;
  }, BASE);
  const ok = r.measured.rapportCentreBord_vert < 0.7 && Math.abs(r.uniform.rapportCentreBord_vert - 1) < 0.05
    && Math.abs(r.plaque_mesuree.epaisseur - 0.14) <= 0.15 * 0.14 && r.plaque_mesuree.fractionMesuree === 1
    && Math.abs(r.plaque_mesuree_sansArriere.epaisseur - r.plaque_uniforme.epaisseur) < 1e-6 && r.plaque_mesuree_sansArriere.fractionMesuree === 0;
  rec('T21', 'Épaisseur mesurée : boule plus sombre au centre qu’au bord (uniforme : écart faible) ; plaque 0,14 ± 15 % ; sans passe arrière ≡ uniforme', ok, r);
}

// T24 — régression : les textures de remplacement du backdrop et de la profondeur arrière doivent être distinctes
// (même uuid → un seul uniform après fusion des TextureNode → le backdrop lit la profondeur ; vu sur le banc).
{
  const r = await ev(() => { const m = window.__lab.objects[0].custom.material; return { distinct: m.backdropTextureNode.value !== m.backsideDepthNode.value, backdropIsTarget: m.backdropTextureNode.value === (window.__lab.objects[0].group.options.backside ? window.__lab.objects[0].group.backsideTarget.texture : window.__lab.objects[0].group.clean.texture) }; });
  rec('T24', 'Textures de remplacement distinctes (backdrop ≠ profondeur arrière) ; le backdrop lu est bien la cible du groupe', r.distinct && r.backdropIsTarget, r);
}

// T38–T40 — surface mouillée (buée, gouttes) sur la scène « vitre »
{
  const r = await ev(async () => {
    const L = window.__lab, T = window.__t;
    L.setMode('custom'); L.setCaustics(false); L.setGI(false); L.setWet({ on: false, auto: false });
    L.setScene('vitre'); L.setWet({ on: false }); L.setCamera([1.2, 1.0, 2.6], [0, 0.8, 0.3]);
    const ref = await L.renderLinear('custom');
    // T38 : couche attachée mais sèche ≈ sans couche ; détachée ≡ sans couche au bit près
    L.setWet({ on: true, fog: 0, nucleation: 0, rain: 0 }); L.wet(0).clear(); L.wetStep(2);
    const dry = await L.renderLinear('custom');
    L.setWet({ on: false });
    const back = await L.renderLinear('custom');
    // T39 : buée dense → contraste du fond fortement réduit, luminance moyenne plausible
    const box = (img) => { const { w, h, data } = img; const v = []; for (let y = Math.floor(h * 0.3); y < h * 0.7; y++) for (let x = Math.floor(w * 0.3); x < w * 0.7; x++) { const o = 4 * (y * w + x); v.push(0.2126 * data[o] + 0.7152 * data[o + 1] + 0.0722 * data[o + 2]); } const m = v.reduce((a, b) => a + b, 0) / v.length; const sd = Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length); return { m, sd }; };
    L.setWet({ on: true, fog: 0.9, nucleation: 0, rain: 0 }); L.wet(0).clear(); L.wetStep(80, 1 / 20);
    const fogImg = await L.renderLinear('custom');
    const b0 = box(ref), b1 = box(fogImg);
    // T40 : une grosse goutte coule dans le sens de la gravité et essuie la buée sur son passage
    const w = L.wet(0); w.addDrop(0.5, 0.85, 0.009 * w.params.scale / 2.5);
    const y0 = w.drops[w.drops.length - 1].y;
    L.wetStep(45, 1 / 30);
    const d = w.drops.reduce((a, b) => (b.r > a.r ? b : a), w.drops[0]);
    const st = await L.readWet(0, 'state');
    const f = (u, v) => st.data[4 * (Math.floor(v * (st.h - 1)) * st.w + Math.floor(u * (st.w - 1)))];
    // trajet : colonne u ≈ celle de la goutte, entre départ et position actuelle ; témoin : loin à gauche
    let onTrail = 1; for (let k = 1; k < 8; k++) { const v = y0 + (d.y - y0) * k / 8; for (let du = -0.006; du <= 0.006; du += 0.002) onTrail = Math.min(onTrail, f(d.x + du, v)); }
    L.setWet({ on: false });
    return { attacheSec_maxAbs: T.maxAbsArr(ref, dry), detache_maxAbs: T.maxAbsArr(ref, back),
      ecartType: { sec: +b0.sd.toFixed(4), buee: +b1.sd.toFixed(4) }, moyenne: { sec: +b0.m.toFixed(4), buee: +b1.m.toFixed(4) },
      goutte: { v0: +y0.toFixed(3), v: +d.y.toFixed(3), r_mm: +(d.r * 1000).toFixed(2) }, bueeSurTrajet: +onTrail.toFixed(3), bueeTemoin: +f(0.1, 0.5).toFixed(3) };
  });
  rec('T38', 'Surface mouillée : attachée et sèche ≈ verre nu (< 2e-3) ; détachée ≡ verre nu au bit près', r.attacheSec_maxAbs < 2e-3 && r.detache_maxAbs === 0, r);
  rec('T39', 'Buée dense : écart-type du fond derrière la vitre divisé par ≥ 2 ; luminance moyenne entre 0,7× et 1,5×', r.ecartType.buee < 0.5 * r.ecartType.sec && r.moyenne.buee > 0.7 * r.moyenne.sec && r.moyenne.buee < 1.5 * r.moyenne.sec, r);
  rec('T40', 'Goutte : descend (sens de la gravité en UV) et essuie la buée sur son trajet (< 0,15 contre > 0,6 ailleurs)', r.goutte.v < r.goutte.v0 - 0.05 && r.bueeSurTrajet < 0.15 && r.bueeTemoin > 0.6, r);
}

// ------------------------------------------------------------------ T43 géométrie de la bouteille (C9, src/studio/bottle.ts)
// UV du verre dans [0,1] ; abscisse curviligne : Δv × metersPerV / distance 3D < 5 % sur 20 paires voisines d'un même
// méridien ; volume fermé : sommets fusionnés par position (couture u = 0/1 et axe compris), aucune arête frontière.
{
  const r = await ev(() => {
    const L = window.__lab;
    L.setMode('custom'); L.setScene('bouteille');
    const b = L.bottle;
    const g = L.objects[0].custom.geometry;
    const pos = g.attributes.position, uv = g.attributes.uv, index = g.index.array;
    const nP = b.profile.length;                 // points de profil (256)
    const nSeg = pos.count / nP - 1;             // segments autour de l'axe (128)
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (let k = 0; k < uv.count; k++) { const u = uv.getX(k), v = uv.getY(k); u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
    const meridien = 37;
    const ratios = [];
    for (let k = 0; k < 20; k++) {
      const j = 2 + Math.floor((k * (nP - 6)) / 19);   // j de 2 à nP-4 : pas sur l'axe
      const a = meridien * nP + j, c = a + 1;
      const dv = uv.getY(c) - uv.getY(a);
      const d3 = Math.hypot(pos.getX(c) - pos.getX(a), pos.getY(c) - pos.getY(a), pos.getZ(c) - pos.getZ(a));
      ratios.push(dv * b.metersPerV / d3);
    }
    const pireEcart = Math.max(...ratios.map((x) => Math.abs(x - 1)));
    // fermeture : sommets fusionnés par position, triangles dégénérés (axe) ignorés, arêtes comptées par triangle
    const q = (v) => Math.round(v * 1e6);
    const id = new Map(), vid = new Int32Array(pos.count);
    for (let k = 0; k < pos.count; k++) {
      const key = `${q(pos.getX(k))},${q(pos.getY(k))},${q(pos.getZ(k))}`;
      if (!id.has(key)) id.set(key, id.size);
      vid[k] = id.get(key);
    }
    const edges = new Map();
    let degeneres = 0;
    for (let t = 0; t < index.length; t += 3) {
      const a = vid[index[t]], bb = vid[index[t + 1]], c = vid[index[t + 2]];
      if (a === bb || bb === c || a === c) { degeneres++; continue; }
      for (const [p, s] of [[a, bb], [bb, c], [c, a]]) { const key = p < s ? `${p}_${s}` : `${s}_${p}`; edges.set(key, (edges.get(key) ?? 0) + 1); }
    }
    let frontiere = 0, nonVariete = 0;
    for (const n of edges.values()) { if (n === 1) frontiere++; else if (n > 2) nonVariete++; }
    return { uv: { u0, u1, v0, v1 }, profil: nP, segments: nSeg, metersPerV: b.metersPerV, rapports: ratios.map((x) => +x.toFixed(4)),
      pireEcart: +pireEcart.toFixed(5), sommets: id.size, degeneres, aretesFrontiere: frontiere, aretesNonVariete: nonVariete,
      hauteur_m: b.height, rayon_m: b.radius, remplissage_m: b.liquid.fillHeight };
  });
  const uvOk = r.uv.u0 >= 0 && r.uv.u1 <= 1 && r.uv.v0 >= 0 && r.uv.v1 <= 1;
  rec('T43', 'Bouteille : UV dans [0,1] ; abscisse curviligne (20 paires) à moins de 5 % ; volume fermé (0 arête frontière)',
    uvOk && r.pireEcart < 0.05 && r.aretesFrontiere === 0 && r.aretesNonVariete === 0, r);
}

// ------------------------------------------------------------------ T48 studio : rétroéclairage à travers le fond de la bouteille
// Scène « bouteille » dans le décor studio (C11) : construite sans erreur (1 objet, 2 RectAreaLight, env PMREM, GI
// coupée). Rétroéclairage 0 puis 2 : la luminance linéaire moyenne du fond de la bouteille, vue à travers le verre
// (bande basse de la silhouette, à l'intérieur du contour), est multipliée par ≥ 1,5. Le disque est à socleTop,
// sous le fond : la mesure dit si la lumière le traverse.
{
  const errBefore = logs.filter((l) => /pageerror|\[error\]/.test(l)).length;
  const r = await ev(async () => {
    const L = window.__lab;
    L.setMode('custom'); L.setCaustics(false); L.setWet({ on: false });
    L.energyScene(false);
    // Préréglage « clair » (les tests précédents ont modifié les paramètres du verre) puis scène : celle-ci impose
    // l'épaisseur mesurée. Même réglage que la scène par défaut.
    L.applyPreset('clair');
    L.setScene('bouteille');
    const built = { objets: L.objects.length, groupeVisible: L.stage.group.visible, env: L.scene.environment === L.stage.environment, rectLights: L.stage.rectLights.length, giInactive: L.gi.enabled === false };
    const cam = L.camera; cam.updateMatrixWorld();
    const sy = L.stage.socleTop;
    // Projection écran (matrices de la caméra, colonne-majeur) : (x, y) monde → pixels du rendu.
    const project = (x, y, z, w, h) => {
      const e = cam.matrixWorldInverse.elements, p = cam.projectionMatrix.elements;
      const vx = e[0] * x + e[4] * y + e[8] * z + e[12], vy = e[1] * x + e[5] * y + e[9] * z + e[13];
      const vz = e[2] * x + e[6] * y + e[10] * z + e[14], vw = e[3] * x + e[7] * y + e[11] * z + e[15];
      const cx = p[0] * vx + p[4] * vy + p[8] * vz + p[12] * vw, cy = p[1] * vx + p[5] * vy + p[9] * vz + p[13] * vw;
      const cw = p[3] * vx + p[7] * vy + p[11] * vz + p[15] * vw;
      return [(cx / cw * 0.5 + 0.5) * w, (1 - (cy / cw * 0.5 + 0.5)) * h];
    };
    const meanY = (img, idx) => { let s = 0; for (const i of idx) s += 0.2126 * img.data[i] + 0.7152 * img.data[i + 1] + 0.0722 * img.data[i + 2]; return s / idx.length; };
    // Fond de la bouteille : hauteurs de socleTop + 0,04 à socleTop + 0,16 m, demi-largeur 0,07 m (intérieur du verre).
    const roiOf = (img) => {
      const { w, h } = img;
      const a = project(-0.07, sy + 0.16, 0, w, h), b = project(0.07, sy + 0.04, 0, w, h);
      const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0]))), x1 = Math.min(w - 1, Math.ceil(Math.max(a[0], b[0])));
      const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1]))), y1 = Math.min(h - 1, Math.ceil(Math.max(a[1], b[1])));
      const idx = [];
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) idx.push((y * w + x) * 4);
      return { idx, box: [x0, y0, x1, y1] };
    };
    L.setStudio({ backlight: 0 });
    const img0 = await L.renderLinear('custom');
    const { idx, box } = roiOf(img0);
    const Y0 = meanY(img0, idx);
    L.setStudio({ backlight: 2 });
    const img2 = await L.renderLinear('custom');
    const Y2 = meanY(img2, idx);
    L.setStudio({ backlight: 1 });
    return { built, pixels: idx.length, zoneFond: box, Y0: +Y0.toFixed(5), Y2: +Y2.toFixed(5), ratio: +(Y2 / Math.max(Y0, 1e-9)).toFixed(3) };
  });
  const errNew = logs.filter((l) => /pageerror|\[error\]/.test(l)).length - errBefore;
  const ok = r.built.objets === 1 && r.built.groupeVisible && r.built.env && r.built.rectLights === 2 && r.built.giInactive && r.ratio >= 1.5 && errNew === 0;
  rec('T48', 'Studio : construit sans erreur (1 bouteille, 2 RectAreaLight, env PMREM, GI coupée) ; rétroéclairage 0 → 2 : luminance du fond de la bouteille (à travers le verre) × ≥ 1,5 ; 0 erreur de pipeline', ok, { ...r, erreursPipeline: errNew });
}

// ------------------------------------------------------------------ C12 surface mouillée sur forme courbe (bouteille)
// T49 — carte d'écoulement (src/surface/WetGlass.ts, buildFlow) : gravité projetée ≈ 1 sur le corps cylindrique
// (± 0,05), direction ≈ (0 ; −1) ; épaule : intensité minimale < 0,4 sur sa partie la plus plate.
{
  const r = await ev(() => {
    const L = window.__lab;
    L.setMode('custom'); L.setCaustics(false); L.setGI(false);
    L.setScene('bouteille'); L.setWet({ on: true, frost: 0, auto: false, fog: 0, nucleation: 0, rain: 0 });
    const w = L.wet(0), prof = L.bottle.profile;
    // indice v du profil à la hauteur y (m, au-dessus de la base du verre) : profil équidistant, v = j/(n−1)
    const vOf = (y) => { let j = 0; while (j < prof.length - 1 && prof[j].y < y) j++; return j / (prof.length - 1); };
    // pente analytique |dy/ds| du profil (différence centrée sur les points voisins, profil en mètres)
    const pente = (j) => { const a = prof[j - 1], b = prof[j + 1]; return Math.abs(b.y - a.y) / Math.hypot(b.x - a.x, b.y - a.y); };
    const hauteurs = [{ nom: 'corps', y: 0.3 }, { nom: 'corps haut', y: 0.5 }, { nom: 'épaule bas', y: 0.65 }, { nom: 'épaule milieu', y: 0.78 }, { nom: 'épaule haut', y: 0.84 }, { nom: 'goulot', y: 0.89 }];
    const mesures = hauteurs.map(({ nom, y }) => {
      let j = 0; while (j < prof.length - 2 && prof[j].y < y) j++;
      const v = j / (prof.length - 1), f = w.flowAt(0.3, v);
      return { nom, y, attendu: +pente(j).toFixed(4), mesure: +f.b.toFixed(4), ecart: +Math.abs(f.b - pente(j)).toFixed(4), dx: f.dx, dy: f.dy };
    });
    const corps = mesures.filter((m) => m.nom === 'corps' || m.nom === 'corps haut');
    const epaule = mesures.find((m) => m.nom === 'épaule milieu');
    const ecartMax = Math.max(...mesures.map((m) => m.ecart));
    const ecartDirection = Math.max(...corps.map((m) => Math.hypot(m.dx, m.dy + 1)));
    const res = { hauteurs: mesures, ecart_max: +ecartMax.toFixed(4), ecart_direction_corps: +ecartDirection.toFixed(4),
      epaule_moins_corps: +(epaule.mesure - corps[0].mesure).toFixed(4), metersPerUV: [w.metersPerUV.x, w.metersPerUV.y] };
    L.setWet({ on: false });
    return res;
  });
  rec('T49', 'Carte d’écoulement = pente du profil (|dy/ds|) à ±0,05 en 6 hauteurs ; direction (0 ; −1) sur le corps ± 0,05 ; épaule < corps − 0,08',
    r.ecart_max <= 0.05 && r.ecart_direction_corps <= 0.05 && r.epaule_moins_corps < -0.08, r);
}

// T50 — couture : une goutte à u = 0,995 (à cheval sur la couture) et la même goutte à u = 0,495 (sans couture) ont des
// hauteurs d'eau identiques aux mêmes décalages (u = 0,999 ↔ 0,499 ; 0,001 ↔ 0,501) : écart < 5 %. Deux instances de même
// graine et même suite d'appels : trajectoires identiques, décalées de 0,5 en u (la gravité est la même sur tout le corps).
{
  const r = await ev(async () => {
    const L = window.__lab;
    L.setMode('custom'); L.setCaustics(false); L.setGI(false);
    L.setScene('bouteille'); L.setWet({ on: false });
    const mesh = L.glassMesh(0);
    const mk = () => new L.WetGlass(L.renderer, mesh, { size: 1024, seed: 7, wrapU: true });
    const A = mk(), B = mk();
    A.addDrop(0.995, 0.5, 0.008); B.addDrop(0.495, 0.5, 0.008);
    for (let k = 0; k < 60; k++) { A.update(1 / 30); B.update(1 / 30); }
    const ha = await L.readWetOf(A, 'height'), hb = await L.readWetOf(B, 'height');
    const n = ha.w, da = A.drops[0], db = B.drops[0];
    const rowC = Math.floor(da.y * n), iA = Math.floor(0.995 * n), iB = Math.floor(0.495 * n);
    let maxSeam = 0, maxHors = 0, echantillons = 0, somme = 0;
    for (let row = rowC - 12; row <= rowC + 12; row++) for (let k = -6; k <= 8; k++) {
      const ca = (iA + k + n) % n, cb = (iB + k + n) % n;
      const a = ha.data[4 * (row * n + ca)], b = hb.data[4 * (row * n + cb)];
      somme += a;
      if (Math.max(a, b) < 0.02) continue;
      echantillons++;
      const e = Math.abs(a - b) / Math.max(a, b);
      if (k >= 6) maxSeam = Math.max(maxSeam, e); else maxHors = Math.max(maxHors, e);
    }
    let hmax = 0;
    for (let i = 0; i < ha.data.length; i += 4) if (ha.data[i] > hmax) hmax = ha.data[i];
    A.dispose(); B.dispose();
    L.setWet({ on: false });
    return { hauteur_max_mm: +hmax.toFixed(3), echantillons, ecart_couture: +maxSeam.toFixed(4), ecart_hors_couture: +maxHors.toFixed(4), somme_mm: +somme.toFixed(2), goutte_v: +da.y.toFixed(4), goutte_vB: +db.y.toFixed(4) };
  });
  rec('T50', 'Couture : goutte à u = 0,995 (à cheval) ≡ goutte à u = 0,495 au même décalage : écart de hauteur < 5 % (couture comme ailleurs)',
    r.echantillons >= 20 && r.ecart_couture < 0.05 && r.ecart_hors_couture < 0.05 && r.hauteur_max_mm > 0.05, r);
}

// T51 — une goutte de même rayon (9 mm) descend plus vite sur le corps (gravité 1) que sur l'épaule (gravité ≈ 0,88) :
// distance parcourue le long du profil en 1 s, deux instances identiques (même graine).
{
  const r = await ev(() => {
    const L = window.__lab;
    const mesh = L.glassMesh(0), prof = L.bottle.profile;
    const vOf = (y) => { let j = 0; while (j < prof.length - 1 && prof[j].y < y) j++; return j / (prof.length - 1); };
    const chute = (y0) => {
      const w = new L.WetGlass(L.renderer, mesh, { size: 256, seed: 7, wrapU: true });
      const v0 = vOf(y0);
      w.addDrop(0.3, v0, 0.009);
      const b0 = w.flowAt(0.3, v0).b;
      for (let k = 0; k < 30; k++) w.update(1 / 30);
      const d = w.drops[0];
      const dist = d ? (v0 - d.y) * w.metersPerUV.y : 0;
      w.dispose();
      return { y0, intensite: +b0.toFixed(4), distance_m: +dist.toFixed(4), vitesse_m_s: +dist.toFixed(4) };
    };
    const corps = chute(0.45), epaule = chute(0.82);
    L.setWet({ on: false });
    return { corps, epaule, rapport_vitesses: +(corps.distance_m / Math.max(epaule.distance_m, 1e-9)).toFixed(3) };
  });
  rec('T51', 'Coulure : sur le corps, la goutte descend plus vite que sur l’épaule (distance en 1 s, même rayon)',
    r.corps.distance_m > r.epaule.distance_m && r.epaule.distance_m > 0, r);
}

// ------------------------------------------------------------------ Milieu composite (C10, scène « bouteille »)
// Projection écran (matrices de la caméra) pour les mesures sur la bouteille : (x, y, z) monde → pixels.
const PROJECT_JS = `(x, y, z, w, h) => {
  const cam = window.__lab.camera; cam.updateMatrixWorld();
  const e = cam.matrixWorldInverse.elements, p = cam.projectionMatrix.elements;
  const vx = e[0] * x + e[4] * y + e[8] * z + e[12], vy = e[1] * x + e[5] * y + e[9] * z + e[13];
  const vz = e[2] * x + e[6] * y + e[10] * z + e[14], vw = e[3] * x + e[7] * y + e[11] * z + e[15];
  const cx = p[0] * vx + p[4] * vy + p[8] * vz + p[12] * vw, cy = p[1] * vx + p[5] * vy + p[9] * vz + p[13] * vw;
  const cw = p[3] * vx + p[7] * vy + p[11] * vz + p[15] * vw;
  return [(cx / cw * 0.5 + 0.5) * w, (1 - (cy / cw * 0.5 + 0.5)) * h];
}`;

// T44 — milieu désactivé ≡ graphe sans milieu, au bit près, sur la même machine. Page fraîche (comme T42) : scène
// « bouteille », caustiques et mouillage coupés. Variante A : milieu compilé (mediumGraph = true) mais coupé par
// uniform ; variante B : aucun nœud du milieu (mediumGraph = false, graphe v2.6). Empreinte FNV-1a des texels RGBA
// (Float32) de renderLinear('custom'). L'empreinte de la base v2.6 sur la machine de référence (RTX 40, Chrome 140)
// est 895655787 : rapportée à titre d'information, pas comparée (elle dépend du GPU et du pilote).
{
  const p44 = await open({ w: 900, h: 520, qs: '?nots&noloop&gi=low' });
  const r = await p44.page.evaluate(async () => {
    const L = window.__lab;
    const fnv = (f) => { const b = new Uint8Array(f.buffer, f.byteOffset, f.byteLength); let h = 0x811c9dc5; for (let i = 0; i < b.length; i++) { h ^= b[i]; h = Math.imul(h, 0x01000193) >>> 0; } return h >>> 0; };
    L.setMode('custom'); L.setCaustics(false); L.setWet({ on: false });
    L.setScene('bouteille'); L.setMedium({ on: false });
    const mat = L.objects[0].custom.material;
    const a = await L.renderLinear('custom');
    const a2 = await L.renderLinear('custom');
    mat.mediumGraph = false;
    const b = await L.renderLinear('custom');
    mat.mediumGraph = true;
    let nf = 0; for (const v of a.data) if (!Number.isFinite(v)) nf++;
    return { milieuCoupe: fnv(a.data), milieuCoupeBis: fnv(a2.data), sansMilieu: fnv(b.data), nonFini: nf, medium: mat.glass.medium.enabled.value, taille: [a.w, a.h] };
  });
  await p44.browser.close();
  rec('T44', 'Milieu désactivé : sortie « bouteille » identique au bit près au graphe sans milieu (même machine), deux rendus identiques, 0 valeur non finie',
    r.milieuCoupe === r.sansMilieu && r.milieuCoupeBis === r.milieuCoupe && r.nonFini === 0 && r.medium === 0, { ...r, empreinteV26ReferenceRTX40: 895655787 });
}

// Préparation commune des tests du milieu : préréglage « clair », scène « bouteille », caustiques et mouillage coupés.
const MEDIUM_SETUP = `() => {
  const L = window.__lab;
  L.setMode('custom'); L.setCaustics(false); L.setWet({ on: false });
  L.applyPreset('clair'); L.setScene('bouteille'); L.setMedium({ on: true });
}`;

// T45 — ior effectif : le goulot (air, ior 1,02) se réfracte à peine, le corps (liquide, 1,34) davantage.
// Mesure : debugView 1 = |uvG − screenUV|, moyenne sur une zone du corps (liquide) et une zone du goulot (air).
{
  const r = await ev(async (args) => {
    const L = window.__lab, T = window.__t;
    eval(args.setup)();
    const proj = eval(args.project);
    L.setDebugView(1); L.debugScene(true);
    const img = await L.renderLinear('custom');
    const sy = L.stage.socleTop;
    const zone = (x0, x1, y0, y1) => {
      const a = proj(x0, y0, 0, img.w, img.h), b = proj(x1, y1, 0, img.w, img.h);
      const xs = [Math.floor(Math.min(a[0], b[0])), Math.ceil(Math.max(a[0], b[0]))], ys = [Math.floor(Math.min(a[1], b[1])), Math.ceil(Math.max(a[1], b[1]))];
      let s = 0, n = 0;
      for (let y = ys[0]; y <= ys[1]; y++) for (let x = xs[0]; x <= xs[1]; x++) {
        const i = (y * img.w + x) * 4; s += Math.hypot(img.data[i], img.data[i + 1]) / 50; n++;
      }
      return { mean: s / n, n };
    };
    const corps = zone(-0.08, 0.08, sy + 0.25, sy + 0.35);
    const goulot = zone(-0.02, 0.02, sy + 0.87, sy + 0.89);
    L.setDebugView(0); L.debugScene(false);
    return { corps: +corps.mean.toFixed(5), goulot: +goulot.mean.toFixed(5), ratio: +(goulot.mean / corps.mean).toFixed(4), pixels: [corps.n, goulot.n] };
  }, { setup: MEDIUM_SETUP, project: PROJECT_JS });
  rec('T45', 'ior effectif : déplacement UV du goulot (air) < 25 % de celui du corps (liquide)', r.corps > 0 && r.ratio < 0.25, r);
}

// T46 — absorption : transmittance (debugView 3) au centre du corps < 0,5 × celle du bord du corps ; au goulot > 0,8.
{
  const r = await ev(async (args) => {
    const L = window.__lab;
    eval(args.setup)();
    const proj = eval(args.project);
    L.setDebugView(3); L.debugScene(true);
    const img = await L.renderLinear('custom');
    const sy = L.stage.socleTop;
    const lumT = (x0, x1, y0, y1) => {
      const a = proj(x0, y0, 0, img.w, img.h), b = proj(x1, y1, 0, img.w, img.h);
      const xs = [Math.floor(Math.min(a[0], b[0])), Math.ceil(Math.max(a[0], b[0]))], ys = [Math.floor(Math.min(a[1], b[1])), Math.ceil(Math.max(a[1], b[1]))];
      let s = 0, n = 0;
      for (let y = ys[0]; y <= ys[1]; y++) for (let x = xs[0]; x <= xs[1]; x++) {
        const i = (y * img.w + x) * 4; s += 0.2126 * img.data[i] + 0.7152 * img.data[i + 1] + 0.0722 * img.data[i + 2]; n++;
      }
      return s / n;
    };
    const centre = lumT(-0.03, 0.03, sy + 0.25, sy + 0.35);
    const bord = lumT(0.10, 0.11, sy + 0.25, sy + 0.35);
    const goulot = lumT(-0.015, 0.015, sy + 0.87, sy + 0.89);
    L.setDebugView(0); L.debugScene(false);
    return { centre: +centre.toFixed(5), bord: +bord.toFixed(5), goulot: +goulot.toFixed(5), centreSurBord: +(centre / bord).toFixed(4) };
  }, { setup: MEDIUM_SETUP, project: PROJECT_JS });
  rec('T46', 'Absorption : transmittance au centre du corps < 0,5 × celle du bord ; au goulot > 0,8', r.centreSurBord < 0.5 && r.goulot > 0.8, r);
}

// T47 — mousse : fond blanc (energyScene : décor studio masqué, environnement blanc). Luminance moyenne de 6 px autour
// de la ligne de remplissage (point de la face avant à la hauteur du liquide, colonnes ±5 cm) > 1,3 × celle du liquide
// 6 à 11 px plus bas. Le fond blanc est vérifié au coin de l'image.
{
  const r = await ev(async (args) => {
    const L = window.__lab;
    eval(args.setup)();
    const proj = eval(args.project);
    L.energyScene(true);
    const img = await L.renderLinear('custom');
    const { w, h, data } = img;
    const coin = [data[0], data[1], data[2]].map((v) => +v.toFixed(3));
    // Rayon de la face avant à la hauteur du liquide (profil du verre, interpolation linéaire).
    const fill = L.state.medium.fill ?? L.bottle.liquid.fillHeight;
    const prof = L.bottle.profile;
    let k = 1; while (k < prof.length && prof[k].y < fill) k++;
    const p0 = prof[k - 1], p1 = prof[k];
    const rFill = p0.x + (p1.x - p0.x) * ((fill - p0.y) / (p1.y - p0.y));
    const cam = L.camera;
    const dx = cam.position.x, dz = cam.position.z, dl = Math.hypot(dx, dz);
    const ys = L.stage.socleTop + fill;
    const c = proj(rFill * dx / dl, ys, rFill * dz / dl, w, h);
    const yLine = Math.round(c[1]), xc = Math.round(c[0]);
    const cA = proj(-0.05, ys, 0, w, h)[0], cB = proj(0.05, ys, 0, w, h)[0];
    const x0 = Math.round(Math.min(cA, cB)), x1 = Math.round(Math.max(cA, cB));
    const bandeMoy = (y0, y1) => { let s = 0, n = 0; for (let y = y0; y < y1; y++) for (let x = x0; x <= x1; x++) { const i = (y * w + x) * 4; s += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]; n++; } return s / n; };
    const bande = bandeMoy(yLine - 3, yLine + 3);
    const dessous = bandeMoy(yLine + 6, yLine + 12);
    L.energyScene(false);
    return { ligneY: yLine, colonnes: [x0, x1], coin, bande: +bande.toFixed(4), dessous: +dessous.toFixed(4), rapport: +(bande / dessous).toFixed(3), rFill: +rFill.toFixed(4) };
  }, { setup: MEDIUM_SETUP, project: PROJECT_JS });
  const blanc = r.coin.every((v) => v > 0.98);
  rec('T47', 'Mousse : sur fond blanc, luminance de la bande (6 px autour de la ligne de remplissage) > 1,3 × celle du liquide 6 à 11 px plus bas', blanc && r.rapport > 1.3, { ...r, fondBlanc: blanc });
}

// T60 — diffusion dans le liquide (C17) : σs = 0 (liquide et mousse) ≡ graphe sans aucun nœud de diffusion
// (`GlassMaterial.scatterGraph = false`), au bit près, même page (comme T44). Deux cas : mousse de C10 (densité 12 /m)
// et mousse nulle (densité 0). Rétroéclairage 2 : la lumière est là, mais σs = 0 ne doit rien ajouter. Contrôle : σs > 0
// change l'image (sinon le test serait vide). Page fraîche : scène « bouteille », caustiques et mouillage coupés.
{
  const p60 = await open({ w: 900, h: 520, qs: '?nots&noloop&gi=low' });
  const r = await p60.page.evaluate(async () => {
    const L = window.__lab;
    const fnv = (f) => { const b = new Uint8Array(f.buffer, f.byteOffset, f.byteLength); let h = 0x811c9dc5; for (let i = 0; i < b.length; i++) { h ^= b[i]; h = Math.imul(h, 0x01000193) >>> 0; } return h >>> 0; };
    const maxAbs = (a, b) => { let m = 0; for (let i = 0; i < a.data.length; i++) m = Math.max(m, Math.abs(a.data[i] - b.data[i])); return m; };
    L.setMode('custom'); L.setCaustics(false); L.setWet({ on: false });
    L.applyPreset('clair'); L.setScene('bouteille'); L.setMedium({ on: true });
    L.setStudio({ backlight: 2 });
    const mat = L.objects[0].custom.material;
    const cas = {};
    for (const [nom, densite] of [['mousse C10', 12], ['mousse nulle', 0]]) {
      L.setMedium({ foam: densite });
      L.setScatter({ liquid: 0, foam: 0 });
      const a = await L.renderLinear('custom');
      const a2 = await L.renderLinear('custom');
      mat.scatterGraph = false;
      const b = await L.renderLinear('custom');
      mat.scatterGraph = true;
      L.setScatter({ liquid: 2.5, foam: 2000 });
      const c = await L.renderLinear('custom');
      L.setScatter({ liquid: 0, foam: 0 });
      let nf = 0; for (const v of a.data) if (!Number.isFinite(v)) nf++;
      cas[nom] = { sigmaNulle: fnv(a.data), sigmaNulleBis: fnv(a2.data), sansNoeud: fnv(b.data), ecartControle: +maxAbs(a, c).toFixed(5), nonFini: nf };
    }
    L.setMedium({ foam: 12 }); L.setScatter({ liquid: 2.5, foam: 2000 }); L.setStudio({ backlight: 1 });
    return { cas, scatterGraph: mat.scatterGraph };
  });
  await p60.browser.close();
  const ok = Object.values(r.cas).every((c) => c.sigmaNulle === c.sansNoeud && c.sigmaNulleBis === c.sigmaNulle && c.nonFini === 0 && c.ecartControle > 1e-3) && r.scatterGraph === true;
  rec('T60', 'Diffusion nulle (σs = 0, liquide et mousse, rétroéclairage 2) ≡ graphe sans nœud de diffusion au bit près (même page) ; deux rendus identiques ; σs > 0 change l’image',
    ok, r);
}

// T61 — diffusion : rétroéclairage 0 → 2, luminance linéaire du liquide sur trois zones de hauteur (base du verre à socleTop,
// les zones sont sous la ligne de remplissage de 0,66 m, hors mousse) : bas (0,10–0,16 m), milieu (0,30–0,36 m), haut
// (0,48–0,54 m), dans la moitié centrale du corps (± 0,05 m). Critère : luminance du bas × ≥ 1,5 ; bas > milieu > haut
// à rétroéclairage 2 (la lueur décroît en montant).
{
  const r = await ev(async (args) => {
    const L = window.__lab;
    eval(args.setup)();
    L.setScatter({ liquid: 2.5, foam: 2000 });
    const proj = eval(args.project);
    const sy = L.stage.socleTop;
    const zones = { bas: [sy + 0.10, sy + 0.16], milieu: [sy + 0.30, sy + 0.36], haut: [sy + 0.48, sy + 0.54] };
    const lum = (img, [y0, y1]) => {
      const a = proj(-0.05, y1, 0, img.w, img.h), b = proj(0.05, y0, 0, img.w, img.h);
      const xs = [Math.floor(Math.min(a[0], b[0])), Math.ceil(Math.max(a[0], b[0]))], ys = [Math.floor(Math.min(a[1], b[1])), Math.ceil(Math.max(a[1], b[1]))];
      let s = 0, n = 0;
      for (let y = ys[0]; y <= ys[1]; y++) for (let x = xs[0]; x <= xs[1]; x++) {
        const i = (y * img.w + x) * 4; s += 0.2126 * img.data[i] + 0.7152 * img.data[i + 1] + 0.0722 * img.data[i + 2]; n++;
      }
      return s / n;
    };
    L.setStudio({ backlight: 0 });
    const img0 = await L.renderLinear('custom');
    const Y0 = Object.fromEntries(Object.entries(zones).map(([k, z]) => [k, lum(img0, z)]));
    L.setStudio({ backlight: 2 });
    const img2 = await L.renderLinear('custom');
    const Y2 = Object.fromEntries(Object.entries(zones).map(([k, z]) => [k, lum(img2, z)]));
    L.setStudio({ backlight: 1 });
    L.setScatter({ liquid: 2.5, foam: 2000 });
    const rapport = Object.fromEntries(Object.keys(zones).map((k) => [k, +(Y2[k] / Math.max(Y0[k], 1e-9)).toFixed(3)]));
    const arr = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, +v.toFixed(5)]));
    // Part ajoutée par la diffusion, Y2 − Y0 : c'est elle qui doit décroître avec la hauteur. La luminance totale ne
    // peut pas s'ordonner : le décor vu à travers le verre (C10) s'éclaircit vers le haut, indépendamment de la diffusion
    // (critère du ticket révisé par Claude).
    const ajout = Object.fromEntries(Object.keys(zones).map((k) => [k, Y2[k] - Y0[k]]));
    return { Y0: arr(Y0), Y2: arr(Y2), rapport, ajoutDiffusion: arr(ajout) };
  }, { setup: MEDIUM_SETUP, project: PROJECT_JS });
  const decroit = r.ajoutDiffusion.bas > r.ajoutDiffusion.milieu && r.ajoutDiffusion.milieu > r.ajoutDiffusion.haut;
  rec('T61', 'Diffusion : rétroéclairage 0 → 2, luminance du bas du corps × ≥ 1,5 ; lueur ajoutée (Y2 − Y0) décroissante : bas > milieu > haut',
    r.rapport.bas >= 1.5 && decroit, r);
}

// ------------------------------------------------------------------ C13 étiquette (décalque, src/studio/label.ts)
// T52 — décalque absent ≡ v2.6 au bit près, dans la même page : (a) décalque absent (aucun nœud), (b) décalque posé mais
// désactivé (uniform), (c) décalque posé et variante de compilation sans nœud (decalGraph = false). Même chose avec
// givre 0,6 (couche d'eau présente). Contrôle : le décalque activé change l'image (sinon le test serait vide).
// Empreinte FNV-1a des texels RGBA (Float32) de renderLinear('custom'), comme T44.
{
  const p52 = await open({ w: 900, h: 520, qs: '?nots&noloop&gi=low' });
  const r = await p52.page.evaluate(async () => {
    const L = window.__lab;
    const fnv = (f) => { const b = new Uint8Array(f.buffer, f.byteOffset, f.byteLength); let h = 0x811c9dc5; for (let i = 0; i < b.length; i++) { h ^= b[i]; h = Math.imul(h, 0x01000193) >>> 0; } return h >>> 0; };
    L.setMode('custom'); L.setCaustics(false); L.setWet({ on: false, frost: 0, auto: false });
    L.applyPreset('clair'); L.setScene('bouteille');
    const mat = L.objects[0].custom.material;
    const D = L.decal;
    const desc = (enabled) => ({ layout: D.layout, inkColor: '#ffffff', relief: 0.05, enabled });
    const shot = async () => { const img = await L.renderLinear('custom'); let nf = 0; for (const v of img.data) if (!Number.isFinite(v)) nf++; return { h: fnv(img.data), data: img.data, nf }; };
    const diffPx = (a, b) => { let n = 0; for (let i = 0; i < a.length; i += 4) if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) n++; return n; };
    const out = {};
    mat.setDecal(null); const a = await shot();
    mat.setDecal(D.texture, desc(false)); const b = await shot();
    mat.decalGraph = false; mat.setDecal(D.texture, desc(true)); const c = await shot(); mat.decalGraph = true;
    mat.setDecal(null); const a2 = await shot();
    mat.setDecal(D.texture, desc(true)); const d = await shot();
    mat.setDecal(null);
    out.sec = { absent: a.h, absentBis: a2.h, presentDesactive: b.h, variante: c.h, actif: d.h };
    out.pixelsDiffActif = diffPx(a.data, d.data);
    out.nonFinis = a.nf + b.nf + c.nf + d.nf;
    // givre 0,6 : couche d'eau présente, décalque absent / désactivé / variante / actif
    L.setWet({ frost: 0.6 });
    mat.setDecal(null); const fa = await shot();
    mat.setDecal(D.texture, desc(false)); const fb = await shot();
    mat.decalGraph = false; mat.setDecal(D.texture, desc(true)); const fc = await shot(); mat.decalGraph = true;
    mat.setDecal(D.texture, desc(true)); const fd = await shot();
    mat.setDecal(null);
    L.setWet({ frost: 0 });
    out.givre = { absent: fa.h, presentDesactive: fb.h, variante: fc.h, actif: fd.h };
    out.pixelsDiffActifGivre = diffPx(fa.data, fd.data);
    out.nonFinis += fa.nf + fb.nf + fc.nf + fd.nf;
    return out;
  });
  await p52.browser.close();
  const sec = r.sec, g = r.givre;
  const ok = sec.absent === sec.presentDesactive && sec.absent === sec.variante && sec.absent === sec.absentBis
    && g.absent === g.presentDesactive && g.absent === g.variante
    && sec.absent !== sec.actif && r.pixelsDiffActif > 0 && g.absent !== g.actif && r.nonFinis === 0;
  rec('T52', 'Décalque absent ≡ v2.6 au bit près (même page) : désactivé (uniform) et variante sans nœud identiques à l’absence, avec et sans givre ; décalque actif modifie l’image ; 0 valeur non finie',
    ok, { ...r, empreinteV26ReferenceRTX40: null });
}

// T53 / T54 — encre opaque. Sonde d'encre : le filet supérieur de l'étiquette (pleine épaisseur, centre de la texture) ;
// sonde de verre voisin : 4 mm au-dessus du bord haut de l'étiquette. Transmission = sortie de test debugTransmission
// (1 = verre transparent, 0 = encre opaque). Luminance linéaire moyenne de 3 × 3 px autour de chaque sonde.
// Caméra rapprochée (0,6 m du point de l'étiquette qui regarde la caméra par défaut), sans caustiques.
const LABEL_SETUP = `(args) => {
  const L = window.__lab;
  L.setMode('custom'); L.setCaustics(false); L.setWet({ on: false, frost: 0, auto: false });
  L.applyPreset('clair'); L.setScene('bouteille'); L.setDecal({ on: true });
  const sy = L.stage.socleTop, D = L.decal;
  const a = (D.layout.u0 + D.layout.du / 2) * 2 * Math.PI;
  L.setCamera([Math.sin(a) * 0.6, sy + 0.435, Math.cos(a) * 0.6], [0, sy + 0.435, 0], 0.2);   // gros plan : distance min 0,2 m
  const worldOf = (u, v) => {
    const prof = L.bottle.profile, n = prof.length, j = Math.min(Math.max(v * (n - 1), 0), n - 1);
    const j0 = Math.floor(j), j1 = Math.min(j0 + 1, n - 1), t = j - j0;
    const r = prof[j0].x + (prof[j1].x - prof[j0].x) * t, y = prof[j0].y + (prof[j1].y - prof[j0].y) * t;
    const q = 2 * Math.PI * u;
    return [r * Math.sin(q), sy + y, r * Math.cos(q)];
  };
  return { worldOf };
}`;

const LABEL_READ = `(args) => {
  const L = window.__lab;
  const { worldOf } = eval(args.setup)(args);
  const proj = eval(args.project);
  const D = L.decal;
  const mat = L.objects[0].custom.material;
  const pix = (img, p) => {   // moyenne 3 × 3 autour du pixel projeté
    const x = Math.round(p[0]), y = Math.round(p[1]); let R = 0, G = 0, B = 0, n = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= img.w || yy >= img.h) continue;
      const i = (yy * img.w + xx) * 4; R += img.data[i]; G += img.data[i + 1]; B += img.data[i + 2]; n++;
    }
    return { R: R / n, G: G / n, B: B / n, Y: (0.2126 * R + 0.7152 * G + 0.0722 * B) / n, n };
  };
  const probes = (img) => {
    const pi = worldOf(D.layout.probeInk.x, D.layout.probeInk.y), pg = worldOf(D.layout.probeGlass.x, D.layout.probeGlass.y);
    return { ink: proj(pi[0], pi[1], pi[2], img.w, img.h), glass: proj(pg[0], pg[1], pg[2], img.w, img.h) };
  };
  const measure = async () => {
    const img = await L.renderLinear('custom');
    const pr = probes(img);
    const ink = pix(img, pr.ink), glass = pix(img, pr.glass);
    mat.debugTransmission = true;
    const tImg = await L.renderLinear('custom');
    mat.debugTransmission = false;
    const tInk = pix(tImg, pr.ink), tGlass = pix(tImg, pr.glass);
    return { pixelInk: pr.ink.map((v) => +v.toFixed(1)), pixelGlass: pr.glass.map((v) => +v.toFixed(1)),
      transmissionInk: +tInk.R.toFixed(4), transmissionGlass: +tGlass.R.toFixed(4), Yink: +ink.Y.toFixed(5), Yglass: +glass.Y.toFixed(5),
      contraste: +(ink.Y / Math.max(glass.Y, 1e-9)).toFixed(3), taille: [img.w, img.h] };
  };
  return { measure, setFrost: (f) => L.setWet({ frost: f, auto: false }), reset: () => { L.setWet({ frost: 0 }); } };
}`;

{
  const p53 = await open({ w: 900, h: 520, qs: '?nots&noloop&gi=low' });
  const s = await p53.page.evaluate(async (args) => {
    const rd = eval(args.read)(args);
    return rd.measure();
  }, { setup: LABEL_SETUP, read: LABEL_READ, project: PROJECT_JS });
  await p53.browser.close();
  rec('T53', 'Encre opaque : sur la sonde d’encre, transmission (sortie de test) < 0,1 ; luminance de l’encre > celle du verre voisin (4 mm au-dessus de l’étiquette)',
    s.transmissionInk < 0.1 && s.Yink > s.Yglass, s);
}

{
  const p54 = await open({ w: 900, h: 520, qs: '?nots&noloop&gi=low' });
  const r = await p54.page.evaluate(async (args) => {
    const L = window.__lab;
    const rd = eval(args.read)(args);
    const sec = await rd.measure();
    rd.setFrost(0.8);
    L.wetStep(600, 1 / 30);   // 20 s simulées : la buée se forme (même protocole que la capture)
    const frost = await rd.measure();
    rd.reset();
    return { sec, givre08: frost };
  }, { setup: LABEL_SETUP, read: LABEL_READ, project: PROJECT_JS });
  await p54.browser.close();
  const f = r.givre08;
  rec('T54', 'Givre 0,8 : le contraste encre/verre baisse par rapport au sec mais reste > 1,5',
    f.contraste > 1.5 && f.contraste < r.sec.contraste, { sec: r.sec, givre08: f });
}

// ------------------------------------------------------------------ T55 bulles de CO₂ (C14, src/studio/bubbles.ts)
// Page dédiée, scène « bouteille », caustiques et mouillage coupés, préréglage « clair ». Pas de temps réel : la
// simulation avance par pas de 1/60 s (stepBubbles). Profil relu ici depuis `L.bottle.profile` (indépendant du module).
//  (a) CO₂ = 0 : aucune instance active (échelle nulle, compte de dessin 0).
//  (b) CO₂ = 1, 5 s simulées : toute instance active est dans le rayon intérieur (rayon du profil à sa hauteur − 3 mm
//      × 4). Toutes les bulles, LIBRES (montantes) et COLLÉES, sont sous la ligne de remplissage : plus de sites dans
//      l'air du goulot (des bulles au-dessus du liquide n'ont pas de sens).
//  (c) vitesse de montée des bulles libres : moyenne par tiers de rayon, croissante avec le rayon.
//  (d) couche BACKDROP_ONLY : les captures du verre incluent les bulles ; le rendu principal sans verre est identique
//      avec et sans bulles ; témoin : sur la couche 0, les bulles apparaissent dans le rendu principal.
{
  const p55 = await open({ w: 900, h: 520, qs: '?nots&noloop&gi=low' });
  const r = await p55.page.evaluate(async (setup) => {
    const L = window.__lab;
    eval(setup)();
    const WALL = 3e-3 * 4, FILL_TOL = 1e-6;
    const fill = L.state.medium.fill ?? L.bottle.liquid.fillHeight;
    // (a)
    L.setBubbles({ co2: 0 }); L.stepBubbles(1);
    const a = { actives: L.bubbles.activeInstances().length, compteDessin: L.bubbles.mesh.count };
    // (b)
    L.setBubbles({ co2: 1 }); L.stepBubbles(5);
    const prof = L.bottle.profile;
    let k0 = 0; for (let k = 1; k < prof.length; k++) if (prof[k].y < prof[k0].y) k0 = k;
    const outer = prof.slice(k0).filter((p) => p.x > 0);
    const rOuter = (y) => {
      if (y <= outer[0].y) return outer[0].x;
      for (let k = 0; k + 1 < outer.length; k++) {
        const p = outer[k], q = outer[k + 1];
        if (q.y > p.y && y >= p.y && y <= q.y) return p.x + (q.x - p.x) * ((y - p.y) / (q.y - p.y));
      }
      return outer[outer.length - 1].x;
    };
    const act = L.bubbles.activeInstances();
    const S = L.bubbles.attachedSlots;
    const AIR_TOP = 0.92;   // zone d'air : de la ligne de remplissage jusqu'au goulot
    let dansProfil = 0, horsProfil = 0, libresSousLigne = 0, libresTotal = 0, libresHorsProfil = 0;
    let sitesSousLigne = 0, sitesAuDessus = 0, sitesAuDessusZoneAir = 0, sitesHorsProfil = 0, pireDepassement = 0, yMax = -Infinity;
    for (const q of act) {
      const rad = Math.hypot(q.x, q.z), lim = rOuter(q.y) - WALL;
      const dep = rad + q.r - lim;
      pireDepassement = Math.max(pireDepassement, dep);
      const inside = dep <= FILL_TOL;
      if (inside) dansProfil++; else horsProfil++;
      if (q.i < S) {
        if (!inside) sitesHorsProfil++;
        if (q.y < fill) sitesSousLigne++;
        else { sitesAuDessus++; if (q.y <= AIR_TOP) sitesAuDessusZoneAir++; }
      } else {
        libresTotal++;
        if (!inside) libresHorsProfil++;
        if (q.y < fill) libresSousLigne++;
      }
      yMax = Math.max(yMax, q.y);
    }
    // (c) vitesse par tiers de rayon (bulles libres vivantes)
    const libres = L.bubbles.freeBubbles().sort((p, q) => p.r - q.r);
    const tiers = [0, 1, 2].map((t) => libres.slice(Math.floor(t * libres.length / 3), Math.floor((t + 1) * libres.length / 3)));
    const moyV = tiers.map((g) => g.reduce((s, b) => s + b.v, 0) / Math.max(1, g.length));
    const moyR = tiers.map((g) => g.reduce((s, b) => s + b.r, 0) / Math.max(1, g.length));
    // (d) couche 30 : captures et rendu principal sans verre
    const g0 = L.objects[0];
    const cleanOf = async () => { L.manager.capture(L.scene, L.camera); return (await L.readGroupTarget(0, 'clean')).data; };
    const cA = await cleanOf();
    L.bubbles.mesh.visible = false;
    const cB = await cleanOf();
    L.bubbles.mesh.visible = true;
    let capDiff = 0; for (let k = 0; k < cA.length; k++) if (cA[k] !== cB[k]) capDiff++;
    g0.custom.visible = false; g0.native.visible = false;
    const mA = await L.renderMainLinear();
    L.bubbles.mesh.visible = false;
    const mB = await L.renderMainLinear();
    L.bubbles.mesh.visible = true;
    let mainDiff = 0; for (let k = 0; k < mA.data.length; k++) if (mA.data[k] !== mB.data[k]) mainDiff++;
    L.bubbles.mesh.layers.set(0);                           // témoin : sur la couche 0, elles doivent apparaître
    const mC = await L.renderMainLinear();
    L.bubbles.mesh.layers.set(30);
    let ctrlDiff = 0; for (let k = 0; k < mA.data.length; k++) if (mC.data[k] !== mB.data[k]) ctrlDiff++;
    g0.custom.visible = true; g0.native.visible = true;
    return {
      a, b: { instancesActives: act.length, dansProfil, horsProfil, pireDepassementMm: +(pireDepassement * 1e3).toFixed(4), yMaxLocal: +yMax.toFixed(4), fillLocal: +fill.toFixed(4),
        libresTotal, libresSousLigne, libresHorsProfil, sitesCollesTotal: S, sitesCollesHorsProfil: sitesHorsProfil,
        sitesCollesSousLigne: sitesSousLigne, sitesCollesAuDessusLigne: sitesAuDessus, sitesCollesAuDessusZoneAir: sitesAuDessusZoneAir },
      c: { tiers: moyR.map((x) => +(x * 1e3).toFixed(3)), vitessesMoyennes: moyV.map((x) => +x.toFixed(5)), effectifs: tiers.map((g) => g.length) },
      d: { capturesDiffTexels: capDiff, principalSansVerreDiff: mainDiff, temoinCouche0Diff: ctrlDiff, dim: [mA.w, mA.h] },
    };
  }, MEDIUM_SETUP);
  await p55.browser.close();
  const bOk = r.b.libresHorsProfil === 0 && r.b.sitesCollesHorsProfil === 0 && r.b.horsProfil === 0;
  const sousLigneOk = r.b.libresSousLigne === r.b.libresTotal && r.b.sitesCollesAuDessusLigne === 0;
  const cOk = r.c.vitessesMoyennes[0] < r.c.vitessesMoyennes[1] && r.c.vitessesMoyennes[1] < r.c.vitessesMoyennes[2];
  const dOk = r.d.capturesDiffTexels > 0 && r.d.principalSansVerreDiff === 0 && r.d.temoinCouche0Diff > 0;
  rec('T55', 'Bulles CO₂ : CO₂ = 0 → 0 instance ; CO₂ = 1 après 5 s → toutes les bulles dans le rayon intérieur, bulles libres et sites collés tous sous la ligne de remplissage ; vitesse croissante avec le rayon ; couche 30 : captures oui, rendu principal sans verre non',
    r.a.actives === 0 && r.a.compteDessin === 0 && bOk && sousLigneOk && cOk && dOk, { ...r, verdicts: { zeroActif: r.a.actives === 0, dansRayonInterieur: bOk, libresSousLigne: r.b.libresSousLigne === r.b.libresTotal, sousLigne: sousLigneOk, vitesseCroissante: cOk, couche30: dOk } });
}

// ------------------------------------------------------------------ T56 flaque et socle mouillé (C15, src/studio/stage.ts)
// Scène « bouteille », givre 0. Dix coulures (même chemin que l'événement onDripEnd, `emitDrip`) : rayon croissant.
// Masque lu sur le GPU (quad de lecture du socle, 512², espace UV) : sorties (W, lueur S, |pente|, rugosité).
// Rugosité moyenne de la zone mouillée < 0,1 ; hors de l'anneau (r > R + 0,125 m) : W = 0, S = 0, pente 0, rugosité 0,15 ;
// à volume 0 : W = 0 et S = 0 partout. Image : les pixels qui changent entre volume 0 et 10 sont dans la projection de
// l'anneau + 40 px. Lueur : luminance de l'anneau (rayons 0,13 à 0,24 m, face caméra) à rétroéclairage 2 / 0 ≥ 1,3.
// Séchage : V × e^(−t/100 s).
{
  const r = await ev(async () => {
    const L = window.__lab;
    L.setMode('custom'); L.setCaustics(false); L.setWet({ on: false }); L.applyPreset('clair'); L.setScene('bouteille');
    L.setStudio({ backlight: 1 });
    const P = L.stage.puddle;
    const radii = [P.radius];
    for (let n = 1; n <= 10; n++) { L.emitDrip(1); radii.push(P.radius); }
    const R10 = P.radius;
    const monotone = radii.every((v, k) => k === 0 || v > radii[k - 1]);
    // Volume 0 : aucune lueur ni mouillage.
    L.setPuddle(0);
    const img0 = await L.readPuddle();
    let vol0Glow = 0, vol0Wet = 0;
    for (let i = 0; i < img0.data.length; i += 4) { if (img0.data[i + 1] !== 0) vol0Glow++; if (img0.data[i] !== 0) vol0Wet++; }
    L.setPuddle(10);
    // Masque à volume 10.
    const img = await L.readPuddle();
    const { w, h, data } = img;
    let inN = 0, inW = 0, sumRough = 0, glowIn = 0, outN = 0, outViol = 0, dropN = 0, dropW = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const rr = 3 * Math.hypot((x + 0.5) / w - 0.5, (y + 0.5) / h - 0.5);
      const W = data[i], glow = data[i + 1], sl = data[i + 2], rough = data[i + 3];
      if (rr < 0.9 * R10) { inN++; if (W > 0.5) { inW++; sumRough += rough; } if (glow > 0) glowIn++; }
      if (rr > R10 + 0.125 && rr < 1.5) {
        outN++;
        if (W !== 0 || glow !== 0 || sl !== 0 || Math.abs(rough - 0.15) > 1e-3) outViol++;
      }
      if (rr > R10 + 0.003 && rr < R10 + 0.11) { dropN++; if (W > 0) dropW++; }
    }
    // Bord de la flaque : rayon où W passe sous 0,5, pour 72 angles (irrégularité).
    const edge = [];
    for (let k = 0; k < 72; k++) {
      const th = (k / 72) * 2 * Math.PI;
      for (let s = 0; s < 500; s++) {
        const rad = 0.15 + s * 0.0005;
        const x = Math.floor((0.5 + (rad / 3) * Math.cos(th)) * w), y = Math.floor((0.5 + (rad / 3) * Math.sin(th)) * h);
        if (x < 0 || y < 0 || x >= w || y >= h) break;
        if (data[(y * w + x) * 4] < 0.5) { edge.push(rad); break; }
      }
    }
    // Projection écran (matrices de la caméra) : (x, y, z) monde → pixels.
    const cam = L.camera; cam.updateMatrixWorld();
    const sy = L.stage.socleTop;
    const project = (x, y, z, pw, ph) => {
      const e = cam.matrixWorldInverse.elements, p = cam.projectionMatrix.elements;
      const vx = e[0] * x + e[4] * y + e[8] * z + e[12], vy = e[1] * x + e[5] * y + e[9] * z + e[13];
      const vz = e[2] * x + e[6] * y + e[10] * z + e[14], vw = e[3] * x + e[7] * y + e[11] * z + e[15];
      const cx = p[0] * vx + p[4] * vy + p[8] * vz + p[12] * vw, cy = p[1] * vx + p[5] * vy + p[9] * vz + p[13] * vw;
      const cw = p[3] * vx + p[7] * vy + p[11] * vz + p[15] * vw;
      return [(cx / cw * 0.5 + 0.5) * pw, (1 - (cy / cw * 0.5 + 0.5)) * ph];
    };
    // Image : volume 0 contre 10, pixels changés contre la projection de l'anneau (+ 40 px).
    L.setPuddle(0);
    const a = await L.renderLinear('custom');
    L.setPuddle(10);
    const b = await L.renderLinear('custom');
    const ringR = R10 + 0.125;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let k = 0; k < 360; k++) {
      const th = (k / 360) * 2 * Math.PI;
      const [px, py] = project(ringR * Math.cos(th), sy, ringR * Math.sin(th), a.w, a.h);
      x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py);
    }
    x0 -= 40; x1 += 40; y0 -= 40; y1 += 40;
    // Silhouette du verre (profil de la bouteille projeté, + 60 px) : le verre réfracte le fond capturé, qui contient
    // l'anneau ; ses pixels sont comptés à part (réfraction), pas comme un effet hors de l'anneau.
    let gx0 = Infinity, gx1 = -Infinity, gy0 = Infinity, gy1 = -Infinity;
    for (const p of L.bottle.profile) for (let k = 0; k < 16; k++) {
      const th = (k / 16) * 2 * Math.PI;
      const [px, py] = project(p.x * Math.cos(th), sy + p.y, p.x * Math.sin(th), a.w, a.h);
      gx0 = Math.min(gx0, px); gx1 = Math.max(gx1, px); gy0 = Math.min(gy0, py); gy1 = Math.max(gy1, py);
    }
    gx0 -= 60; gx1 += 60; gy0 -= 60; gy1 += 60;
    let changed = 0, changedOut = 0, changedGlass = 0, minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    const outList = [];
    for (let y = 0; y < a.h; y++) for (let x = 0; x < a.w; x++) {
      const i = (y * a.w + x) * 4;
      if (a.data[i] === b.data[i] && a.data[i + 1] === b.data[i + 1] && a.data[i + 2] === b.data[i + 2]) continue;
      changed++;
      minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      if (x < x0 || x > x1 || y < y0 || y > y1) {
        if (x >= gx0 && x <= gx1 && y >= gy0 && y <= gy1) changedGlass++;
        else { changedOut++; if (outList.length < 5) outList.push({ x, y }); }
      }
    }
    // Lueur : luminance linéaire moyenne de l'anneau (grille de points face caméra, 3 × 3 px) à rétroéclairage 0 puis 2.
    const cx = cam.position.x, cz = cam.position.z, th0 = Math.atan2(cx, cz);
    const ringPts = [];
    for (const rr of [0.13, 0.16, 0.2, 0.24]) for (const da of [-40, -20, 0, 20, 40]) {
      const th = th0 + (da * Math.PI) / 180;
      ringPts.push(project(rr * Math.sin(th), sy, rr * Math.cos(th), a.w, a.h));
    }
    const lumOf = (img2) => {
      let s = 0, n = 0;
      for (const [px, py] of ringPts) {
        if (px < 2 || py < 2 || px > img2.w - 3 || py > img2.h - 3) continue;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const i = (Math.round(py + dy) * img2.w + Math.round(px + dx)) * 4;
          s += 0.2126 * img2.data[i] + 0.7152 * img2.data[i + 1] + 0.0722 * img2.data[i + 2]; n++;
        }
      }
      return s / Math.max(n, 1);
    };
    L.setStudio({ backlight: 0 });
    const lum0 = lumOf(await L.renderLinear('custom'));
    L.setStudio({ backlight: 2 });
    const lum2 = lumOf(await L.renderLinear('custom'));
    L.setStudio({ backlight: 1 });
    // Séchage : 10 coulures, 100 s simulées → volume × e^(−1).
    L.setPuddle(10); L.puddleStep(100);
    const vApres100 = P.volume, rApres100 = P.radius;
    L.setPuddle(0);
    return {
      radii: radii.map((v) => +v.toFixed(4)), monotone, R0: radii[0], R10,
      inW: inW / Math.max(1, inN), meanRoughWet: inW ? sumRough / inW : null, glowInFrac: glowIn / Math.max(1, inN),
      outN, outViol, vol0Glow, vol0Wet, dropFrac: dropN ? dropW / dropN : 0, dropPx: dropW,
      edgeMin: Math.min(...edge), edgeMax: Math.max(...edge), edgeN: edge.length,
      changed, changedOut, changedVerre: changedGlass, horsAnneau: outList, bbox: changed ? [minX, minY, maxX, maxY] : null, ringBox: [x0, y0, x1, y1].map((v) => Math.round(v)),
      lumBacklight0: +lum0.toFixed(5), lumBacklight2: +lum2.toFixed(5), ratioBacklight: +(lum2 / Math.max(lum0, 1e-9)).toFixed(4),
      vApres100: +vApres100.toFixed(4), vAttendu: +(10 * Math.exp(-1)).toFixed(4), rApres100: +rApres100.toFixed(4),
    };
  });
  const ok = r.R0 === 0 && r.monotone && r.R10 > 0.2 && r.inW > 0.99 && r.meanRoughWet !== null && r.meanRoughWet < 0.1
    && r.outViol === 0 && r.vol0Glow === 0 && r.vol0Wet === 0 && r.glowInFrac > 0.5 && r.dropPx > 0 && r.changed > 0 && r.changedOut === 0
    && (r.edgeMax - r.edgeMin) > 0.01 && Math.abs(r.vApres100 - r.vAttendu) < 0.01 * r.vAttendu && r.ratioBacklight >= 1.3;
  rec('T56', 'Flaque (C15) : rayon 0 sans coulure, croissant à chaque des 10 coulures ; zone mouillée de rugosité moyenne < 0,1 ; hors de l’anneau (r > R + 0,125 m) : masque 0, lueur 0, rugosité 0,15, pente 0 ; volume 0 : lueur 0 partout ; lueur de l’anneau : luminance à rétroéclairage 2 / 0 ≥ 1,3 ; image : pixels changés dans l’anneau (+ 40 px) ; bord irrégulier ; séchage V × e^(−t/100 s)',
    ok, r);
}

// ------------------------------------------------------------------ T56b coulures réelles jusqu'au bas (C15, src/surface/WetGlass.ts)
// Scène « bouteille », givre 0,6, 60 s simulées par l'API de test (1 800 pas de 1/30 s). Un compteur propre à ce test
// reçoit chaque coulure émise par onDripEnd ; la flaque doit avoir reçu exactement ces coulures et grandi.
{
  const r = await ev(async () => {
    const L = window.__lab;
    L.setMode('custom'); L.setCaustics(false); L.setGI(false); L.applyPreset('clair'); L.setScene('bouteille');
    // Réglages de la surface remis aux défauts (les tests précédents ont modifié l'état partagé de la page).
    L.setWet({ on: false, frost: 0.6, fog: 0.75, condensation: 0.5, evaporation: 0.15, rain: 0, nucleation: 2.5, lens: 0.25, scale: 2.5 });
    const w = L.wet(0), P = L.stage.puddle;
    let got = 0;
    w.onDripEnd(() => { got++; });
    const v0 = P.volume, r0 = P.radius;
    L.wetStep(1800, 1 / 30);
    const out = { simulees: 60, coulures: w.drips, recues: got, volume: P.volume, rayon: +P.radius.toFixed(4), v0, r0 };
    L.setWet({ on: false, frost: 0 });
    L.setPuddle(0);
    return out;
  });
  rec('T56b', 'Coulures réelles (givre 0,6, 60 s simulées) : au moins une coulure émise par onDripEnd ; la flaque reçoit exactement ces coulures (volume = coulures) et son rayon croît',
    r.coulures >= 1 && r.recues === r.coulures && r.volume === r.coulures && r.rayon > r.r0, r);
}

// ------------------------------------------------------------------ Pipeline d'image (C16, scène « bouteille »)
// Page dédiée sans MSAA du canevas (aa=off) : la TRAA exige un MSAA coupé (ses copies de profondeur). Caustiques, GI
// et mouillage coupés. Étages du pipeline réglés par setImage() ; tone mapping ACES.
const p57 = await open({ w: 900, h: 520, qs: '?nots&noloop&gi=low&aa=off' });
// T57 : pipeline à étages coupés ≡ rendu direct (linéaire, puis affichage 8 bits).
{
  const r = await p57.page.evaluate(async () => {
    const L = window.__lab;
    const maxAbs = (a, b) => { let m = 0; for (let i = 0; i < a.data.length; i++) m = Math.max(m, Math.abs(a.data[i] - b.data[i])); return m; };
    const readBytes = async () => {
      const { b64 } = await window.__readCanvas(); const s = atob(b64); const a = new Uint8Array(s.length);
      for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i);
      return a;
    };
    L.setMode('custom'); L.setCaustics(false); L.setWet({ on: false }); L.setGI(false);
    L.applyPreset('clair'); L.setScene('bouteille'); L.setMedium({ on: true });
    L.setImage({ on: false, ssr: false, traa: false, dof: false, bloom: false, jitter: true, tone: 'aces' });
    const direct = await L.renderLinear('custom');
    const pipe = await L.renderLinear('pipeline');
    let nf = 0; for (const v of pipe.data) if (!Number.isFinite(v)) nf++;
    const lin = { maxAbs: maxAbs(direct, pipe), nonFinite: nf };
    // Affichage (ACES + sRGB, 8 bits) : rendu direct sur le canevas contre pipeline sans étages sur le canevas.
    L.setImage({ on: false }); L.renderOnce(); await L.renderer.backend.device.queue.onSubmittedWorkDone(); const dA = await readBytes();
    L.setImage({ on: true }); await L.prepareImage(); L.renderOnce(); await L.renderer.backend.device.queue.onSubmittedWorkDone(); const pA = await readBytes();
    let m8 = 0, diffRgb = 0;
    for (let i = 0; i < dA.length; i++) { if ((i & 3) === 3) continue; const d = Math.abs(dA[i] - pA[i]); if (d) diffRgb++; if (d > m8) m8 = d; }
    L.setImage({ on: false });
    return { lineaire: lin, affichage8bits: { maxAbs: m8, canauxDifferents: diffRgb } };
  });
  const ok = r.lineaire.maxAbs < 2e-3 && r.lineaire.nonFinite === 0 && r.affichage8bits.maxAbs <= 1;
  rec('T57', 'Pipeline à étages coupés (TRAA, bloom, DoF, SSR coupés ; ACES) ≡ rendu direct : écart max < 2e-3 en linéaire ; affichage 8 bits à ±1 près',
    ok, r);
}

// T58 : compensation du décalage TRAA dans le verre (option C, PLAN_v2.5 §3.2). Critère DÉTERMINISTE : pour plusieurs
// index de la séquence, le décalage d'UV appliqué au verre (ImagePipeline.jitterUV) est exactement le déplacement
// d'écran que produit la projection décalée de three (camera.setViewOffset avec les paramètres de TRAANode r186 et la
// table computeHaltonOffsets(32) de TAAUtils), sur trois points du monde (cela vaut aussi vérification de la table de Halton du pipeline sur ces index).
// La mesure d'image (verre d'ior 1 contre la même image sans verre, TRAA convergée) est rapportée à titre d'information :
// le décalage (≤ ½ px) y est sous le plancher de shading du verre d'ior 1 (≈ 1 %), elle ne peut pas trancher.
{
  const r = await p57.page.evaluate(async (args) => {
    const L = window.__lab;
    const proj = eval(args.project);
    const lum = (d, i) => 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    const { computeHaltonOffsets } = await import('three/addons/tsl/utils/TAAUtils.js');
    L.setMode('custom'); L.setCaustics(false); L.setWet({ on: false }); L.setGI(false); L.setMedium({ on: false });
    L.applyPreset('clair'); L.setScene('boule'); L.setCamera([0, 1.03, 4.0], [0, 1.03, 0]);
    L.set({ ior: 1, dispersion: 0, roughness: 0, clearcoat: 0, iridescence: 0, attenuationInfinite: true, transmission: 1,
      internalBlur: 0, samples: 1, backside: false, thicknessMode: 'uniform', distortion: 0, backdropScale: 1 });
    const obj = L.objects[0].custom, mat = obj.material;
    // --- Formule : décalage du verre ≡ projection décalée de three -------------------------------------------
    L.setImage({ on: true, traa: true, jitter: true, ssr: false, dof: false, bloom: false, tone: 'aces' });
    await L.renderLinear('pipeline');                    // configure et compile le pipeline (TRAANode créé)
    const traaNode = L.image.traaNode, halton = computeHaltonOffsets(32);
    const { Vector2 } = await import('three/webgpu');
    const size = L.renderer.getDrawingBufferSize(new Vector2());
    const W = size.x, H = size.y;
    const pts = [[0, 1.03, 0], [-1.2, 0.4, -0.8], [0.9, 1.9, 0.6]];
    const uvOf = (cam, p) => { const v = new L.camera.position.constructor(...p).project(cam); return [v.x * 0.5 + 0.5, 1 - (v.y * 0.5 + 0.5)]; };
    let ecartMaxPx = 0;
    const indexTestes = [0, 1, 7, 13, 31];
    for (const i of indexTestes) {
      traaNode._jitterIndex = i;
      const [dx, dy] = L.image.jitterUV();
      const cam0 = L.camera.clone(); cam0.clearViewOffset(); cam0.updateProjectionMatrix();
      const cam1 = L.camera.clone(); cam1.setViewOffset(W, H, halton[i][0] - 0.5, halton[i][1] - 0.5, W, H); cam1.updateProjectionMatrix();
      for (const p of pts) {
        const u0 = uvOf(cam0, p), u1 = uvOf(cam1, p);
        ecartMaxPx = Math.max(ecartMaxPx, Math.abs((u1[0] - u0[0] - dx) * W), Math.abs((u1[1] - u0[1] - dy) * H));
      }
    }
    traaNode._jitterIndex = 0;
    const R = (obj.geometry.parameters?.radius ?? 1) * obj.scale.x;
    // Moyenne de luminance par pixel sur `n` frames après `warm` frames d'échauffement.
    const converged = async (visible, jitter, warm, n) => {
      mat.visible = visible;
      L.setImage({ on: true, traa: true, jitter, ssr: false, dof: false, bloom: false, tone: 'aces' });
      let acc = null, w = 0, h = 0;
      for (let f = 0; f < warm + n; f++) {
        const img = await L.renderLinear('pipeline');
        w = img.w; h = img.h;
        if (f >= warm) {
          if (!acc) acc = new Float64Array(w * h);
          for (let p = 0; p < w * h; p++) acc[p] += lum(img.data, p * 4);
        }
      }
      for (let p = 0; p < acc.length; p++) acc[p] /= n;
      return { acc, w, h };
    };
    const ref = await converged(false, true, 32, 16);
    const comp = await converged(true, true, 32, 16);
    const sans = await converged(true, false, 32, 16);
    mat.visible = true;
    // Disque intérieur : rayon 0,7 du rayon projeté (le bord de silhouette est exclu).
    const c = proj(obj.position.x, obj.position.y, obj.position.z, ref.w, ref.h);
    const e = proj(obj.position.x + R, obj.position.y, obj.position.z, ref.w, ref.h);
    const rPx = Math.hypot(e[0] - c[0], e[1] - c[1]);
    const idx = [];
    for (let y = 0; y < ref.h; y++) for (let x = 0; x < ref.w; x++) {
      if (Math.hypot(x + 0.5 - c[0], y + 0.5 - c[1]) <= 0.7 * rPx) idx.push(y * ref.w + x);
    }
    const err = (img) => { let s = 0, m = 0; for (const p of idx) { s += Math.abs(img.acc[p] - ref.acc[p]); m += ref.acc[p]; } return { absMoyen: s / idx.length, pctLuminance: (100 * s) / m }; };
    const eComp = err(comp), eSans = err(sans);
    L.setImage({ jitter: true });
    return { formule: { indexTestes, points: pts.length, ecartMaxPx, tailleBuffer: [W, H] }, alignementInfo: { pixels: idx.length, rayonPx: +rPx.toFixed(1), luminanceMoyenneRef: +(idx.reduce((s, p) => s + ref.acc[p], 0) / idx.length).toFixed(5),
      compensationActive: { absMoyen: +eComp.absMoyen.toFixed(6), pct: +eComp.pctLuminance.toFixed(4) },
      compensationForcee0: { absMoyen: +eSans.absMoyen.toFixed(6), pct: +eSans.pctLuminance.toFixed(4) },
      rapport: +(eComp.absMoyen / eSans.absMoyen).toFixed(3) } };
  }, { project: PROJECT_JS });
  const ok = r.formule.ecartMaxPx < 1e-4;
  rec('T58', 'Compensation TRAA du verre : décalage d’UV ≡ projection décalée de three (setViewOffset, Halton de TAAUtils) à 1e-4 px près, 5 index × 3 points ; mesure d’alignement sous TRAA rapportée (informative)',
    ok, r);
}

// T59 : bloom. Émetteur ponctuel isolé (luminance 40, sphère de 1 cm à (0,8 ; 1,1 ; −0,4) m, pixel (520 ; 101)) : le
// bloom doit déborder sur ses voisins. Mesure sur le pic (bloom coupé) : moyenne des anneaux à 4–7 px et 9–13 px.
{
  const r = await p57.page.evaluate(async (args) => {
    const L = window.__lab;
    const proj = eval(args.project);
    const lum = (d, i) => 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    L.setMode('custom'); L.setCaustics(false); L.setWet({ on: false }); L.setGI(false);
    L.applyPreset('clair'); L.setScene('bouteille'); L.setMedium({ on: true }); L.setStudio({ backlight: 1 });
    L.setTestEmitter(true, 40, [0.8, 1.1, -0.4]);
    L.setImage({ on: true, traa: false, dof: false, ssr: false, bloom: false, bloomStrength: 0.35, bloomThreshold: 0.9, tone: 'aces' });
    const off = await L.renderLinear('pipeline');
    L.setImage({ bloom: true });
    for (let k = 0; k < 5; k++) await L.renderLinear('pipeline');
    const on = await L.renderLinear('pipeline');
    L.setTestEmitter(false);
    L.setImage({ on: false, bloom: false });
    const c = proj(0.8, 1.1, -0.4, off.w, off.h);
    let px = Math.round(c[0]), py = Math.round(c[1]), bv = -1;
    for (let y = py - 12; y <= py + 12; y++) for (let x = px - 12; x <= px + 12; x++) {
      const v = lum(off.data, (y * off.w + x) * 4); if (v > bv) { bv = v; px = x; py = y; }
    }
    const ring = (img, rmin, rmax) => {
      let s = 0, n = 0;
      for (let y = py - rmax; y <= py + rmax; y++) for (let x = px - rmax; x <= px + rmax; x++) {
        const d = Math.hypot(x - px, y - py);
        if (d >= rmin && d <= rmax) { s += lum(img.data, (y * img.w + x) * 4); n++; }
      }
      return s / n;
    };
    return { pic: +bv.toFixed(3), pixelPic: [px, py],
      anneau4_7: { coupe: +ring(off, 4, 7).toFixed(6), active: +ring(on, 4, 7).toFixed(6) },
      anneau9_13: { coupe: +ring(off, 9, 13).toFixed(6), active: +ring(on, 9, 13).toFixed(6) } };
  }, { project: PROJECT_JS });
  const gain = r.anneau4_7.active / r.anneau4_7.coupe;
  rec('T59', 'Bloom : pic isolé (luminance 40) ; l’anneau à 4–7 px augmente d’au moins 5 % avec le bloom (et le halo s’étend à 9–13 px)',
    r.pic > 1 && gain >= 1.05 && r.anneau9_13.active > r.anneau9_13.coupe, { ...r, gainAnneau4_7: +gain.toFixed(3) });
}
await p57.browser.close();

// ------------------------------------------------------------------ T42 lint WGSL (piège TSL, voir tools/wgsl-lint.mjs)
// WGSL vertex + fragment de chaque mesh visible (mode custom puis natif), passes plein écran et splat des caustiques,
// nœuds de calcul des caustiques ; caustiques et GI actives, surface mouillée sur « vitre » et « bouteille » (C12).
{
  const SCENES = ['boule', 'noeud', 'atelier', 'vitre', 'dragon', 'bouteille'];
  const parScene = {};
  const signalements = [];
  // Page dédiée : getShaderAsync du verre natif (ViewportTexture) plante après les rendus des tests précédents.
  const p42 = await open({ w: 900, h: 520, qs: '?nots&noloop&gi=low' });
  for (const sc of SCENES) {
    const got = await p42.page.evaluate(async (sc) => {
      const L = window.__lab, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      L.setMode('custom'); L.setScene(sc);
      for (let i = 0; i < 300 && L.objects.length === 0; i++) await sleep(200);   // dragon : chargé à la demande
      if (L.objects.length === 0) return { error: 'aucun objet de verre (chargement du dragon ?)', items: [] };
      L.setCaustics(true); L.setGI(true); L.setWet({ on: sc === 'vitre' || sc === 'bouteille' });
      // Bouteille : étiquette (C13) et givre 0,6 actifs pendant le lint (composition encre + eau + buée).
      L.setDecal({ on: sc === 'bouteille' });
      if (sc === 'bouteille') L.setWet({ frost: 0.6 });
      // Bouteille : bulles de CO₂ actives (C14) pendant le lint, pour que leurs programmes soient analysés aussi.
      if (sc === 'bouteille') { L.setBubbles({ co2: 1 }); L.stepBubbles(5); }
      L.renderOnce();
      // Déduplication : un même programme WGSL n'est transféré et analysé qu'une fois par scène.
      const uniq = new Map(), erreurs = [];
      const add = (name, stage, code) => { if (code && !uniq.has(code)) uniq.set(code, { name, stage }); };
      // Une erreur de compilation est rapportée par mesh (le test échoue) sans interrompre la suite.
      const shaderOf = async (name, cam, obj) => {
        try { return await L.renderer.debug.getShaderAsync(L.scene, cam, obj); }
        catch (e) { erreurs.push({ shader: name, erreur: String(e && e.message || e) }); return null; }
      };
      let meshes = 0;
      for (const mode of ['custom', 'native']) {
        L.setMode(mode);
        L.renderOnce();   // une frame dans ce mode : contexte de rendu prêt (copie du framebuffer du natif)
        const list = [];
        L.scene.traverseVisible((o) => { if (o.isMesh && !o.isQuadMesh) list.push(o); });
        meshes += list.length;
        for (const [k, m] of list.entries()) {
          const name = `${mode}#${k} ${m.geometry.type}/${m.material.type}`;
          const s = await shaderOf(name, L.camera, m);
          if (s) { add(name, 'vertex', s.vertexShader); add(name, 'fragment', s.fragmentShader); }
        }
      }
      L.setMode('custom');
      for (const d of L.debugMeshes()) {
        const s = await shaderOf(d.name, d.camera, d.mesh);
        if (s) { add(d.name, 'vertex', s.vertexShader); add(d.name, 'fragment', s.fragmentShader); }
      }
      for (const c of L.computeShaders()) add(c.name, 'compute', c.code);
      return { meshes, passes: L.debugMeshes().length, erreurs, items: [...uniq].map(([code, meta]) => ({ code, ...meta })) };
    }, sc);
    if (got.error) { parScene[sc] = { erreur: got.error }; signalements.push({ scene: sc, erreur: got.error }); continue; }
    let n = 0;
    for (const e of got.erreurs) { signalements.push({ scene: sc, erreur: `compilation impossible : ${e.shader} : ${e.erreur}` }); }
    for (const s of got.items) for (const iss of lintWGSL(s.code)) { n++; signalements.push({ scene: sc, shader: s.name, stage: s.stage, ...iss }); }
    const calcul = got.items.filter((s) => s.stage === 'compute').length;
    parScene[sc] = { meshesVisibles: got.meshes, passesPleinEcran: got.passes, shadersAnalyses: got.items.length, dont_calcul: calcul, signalements: n, erreursCompilation: got.erreurs.length };
  }
  // Quad de sortie du pipeline d'image (C16) : entrée du SSR, de la profondeur de champ, du bloom et de la TRAA.
  const pipe = await p42.page.evaluate(async () => {
    const L = window.__lab, uniq = new Map(), erreurs = [];
    L.setMode('custom'); L.setScene('bouteille'); L.setCaustics(true); L.setGI(true);
    L.setDecal({ on: true });
    L.setImage({ on: true, traa: true, dof: true, bloom: true, ssr: true });
    L.renderOnce();
    for (const d of L.debugMeshes().filter((x) => x.name === 'image.sortie')) {
      try { const s = await L.renderer.debug.getShaderAsync(L.scene, d.camera, d.mesh); uniq.set(s.fragmentShader, 'fragment'); }
      catch (e) { erreurs.push(String((e && e.message) || e)); }
    }
    L.setImage({ on: false, traa: true, dof: false, bloom: false, ssr: false });
    return { codes: [...uniq.keys()], erreurs };
  });
  for (const code of pipe.codes) for (const iss of lintWGSL(code)) signalements.push({ scene: 'bouteille (pipeline)', shader: 'image.sortie', stage: 'fragment', ...iss });
  for (const e of pipe.erreurs) signalements.push({ scene: 'bouteille (pipeline)', erreur: `compilation impossible : image.sortie : ${e}` });
  parScene['pipeline'] = { shadersAnalyses: pipe.codes.length, erreurs: pipe.erreurs.length };
  await p42.browser.close();
  rec('T42', 'Lint WGSL (piège TSL : variable assignée dans un bloc puis lue après) : 0 signalement sur les 6 scènes', signalements.length === 0,
    { parScene, signalements });
}

// ------------------------------------------------------------------ Page Studio (C18)
// Page dist/studio.html (src/studio/main.ts). Temps simulé : advance/seek/wheel de __studio, sans horloge murale.
// Comparaisons dans la même page (jamais une empreinte figée).
{
  // FXC (GPU Windows sans Chrome) : réflexions d'écran coupées, le shader SSR n'y compile pas (voir README).
  const pS = await open({ w: 640, h: 360, qs: '?nots&noloop&givre=0.4' + (FXC_FALLBACK ? '&nossr' : ''), file: 'studio.html' });
  const sl = pS.page;
  // S1 : chargement sans erreur WebGPU, rendu non plat.
  const s1 = await sl.evaluate(async () => {
    const S = window.__studio;
    const status = document.getElementById('status');
    // Deux frames : la première lecture après le chargement est plate (mesuré ; cause non trouvée, voir README).
    S.render(); await S.renderer.backend.device.queue.onSubmittedWorkDone();
    S.render(); await S.renderer.backend.device.queue.onSubmittedWorkDone();
    const img = await window.__readCanvas(); const bin = atob(img.b64);
    const cols = new Set(); for (let i = 0; i < bin.length; i += 4 * 97) cols.add(bin.slice(i, i + 3));
    return {
      pret: document.documentElement.dataset.ready === '1', statutCache: status.hidden, webgpu: !!S.renderer.backend.isWebGPUBackend,
      couleursDistinctes: cols.size, pipeline: S.bs.image.ready,
    };
  });
  const erreursS1 = pS.logs.filter((l) => /pageerror|\[error\]/.test(l));
  rec('S1', 'Page Studio : se charge sans erreur WebGPU (backend WebGPU, pipeline prêt, aucune erreur de page), rendu non plat',
    s1.pret && s1.statutCache && s1.webgpu && s1.pipeline && s1.couleursDistinctes > 8 && erreursS1.length === 0, { ...s1, reflexionsEcran: !FXC_FALLBACK, erreurs: erreursS1.slice(0, 3) });

  // S2 : les trois curseurs pilotent leurs uniforms (valeur et affichage ; givre : uniform de la surface et paramètre).
  const s2 = await sl.evaluate(async () => {
    const S = window.__studio, B = S.bs;
    S.seek(5);                                  // après le givre à la sortie du frigo (3 s)
    const set = (id, v) => { const el = document.getElementById(id); el.value = String(v); el.dispatchEvent(new Event('input')); };
    const out = {};
    set('c-frost', 0.9); S.advance(0.1, 0.1);
    out.givre = { params: B.wet.params.frost, uniform: B.wet['frostU'].value, texte: document.getElementById('v-frost').textContent };
    set('c-co2', 0.2);
    out.co2 = { bulles: B.bubbles.CO2, texte: document.getElementById('v-co2').textContent };
    set('c-backlight', 0.5);
    out.retroeclairage = { intensite: B.stage.backlight.intensity, texte: document.getElementById('v-backlight').textContent };
    return out;
  });
  rec('S2', 'Trois curseurs (givre, CO₂, rétroéclairage) : la valeur atteint l’uniform ou le paramètre correspondant et son affichage',
    Math.abs(s2.givre.params - 0.9) < 1e-6 && Math.abs(s2.givre.uniform - 0.9) < 1e-6 && s2.givre.texte === '90 %'
    && Math.abs(s2.co2.bulles - 0.2) < 1e-6 && s2.co2.texte === '20 %'
    && Math.abs(s2.retroeclairage.intensite - 0.5) < 1e-6 && s2.retroeclairage.texte === '0.50', s2);

  // S3 : chorégraphie en temps simulé : pose différente à t = 0 et t = 15 s ; l'avance réelle (pas de 0,1 s) suit la spline.
  const s3 = await sl.evaluate(async () => {
    const S = window.__studio;
    const p0 = S.seek(0).p, p15 = S.seek(15).p;
    const ecart = Math.hypot(p0[0] - p15[0], p0[1] - p15[1], p0[2] - p15[2]);
    S.seek(0); S.advance(15, 0.1);
    const suivi = S.camera.position.toArray(), attendu = S.poseAt(15).p;
    const erreur = Math.hypot(suivi[0] - attendu[0], suivi[1] - attendu[1], suivi[2] - attendu[2]);
    return { t0: p0, t15: p15, ecart, erreurSuivi: erreur };
  });
  rec('S3', 'Chorégraphie : position de caméra différente à t = 0 et t = 15 s simulées ; après 15 s d’avance simulée, la caméra suit la spline',
    s3.ecart > 1 && s3.erreurSuivi < 1e-3, s3);

  // S4 : une interaction (molette, comme l'orbite) suspend la chorégraphie 10 s simulées, puis elle reprend (fondu).
  const s4 = await sl.evaluate(async () => {
    const S = window.__studio;
    S.seek(5); S.wheel(120);
    const fin = S.suspendedUntil;
    S.advance(1, 0.1);
    const a = S.camera.position.toArray();
    S.advance(4, 0.1);                          // t = 10 s, suspension jusqu'à 15 s
    const b = S.camera.position.toArray();
    const suivant = S.poseAt(S.simT).p;
    const immobile = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    const ecartChoregraphie = Math.hypot(b[0] - suivant[0], b[1] - suivant[1], b[2] - suivant[2]);
    S.advance(8, 0.1);                          // t = 18 s : reprise terminée
    const repris = S.camera.position.toArray(), attendu = S.poseAt(S.simT).p;
    const erreurReprise = Math.hypot(repris[0] - attendu[0], repris[1] - attendu[1], repris[2] - attendu[2]);
    return { fin, immobile, ecartChoregraphie, erreurReprise };
  });
  rec('S4', 'Une interaction suspend la chorégraphie 10 s (caméra immobile pendant la suspension, la spline ne la déplace pas), puis elle reprend',
    Math.abs(s4.fin - 15) < 1e-9 && s4.immobile < 1e-3 && s4.ecartChoregraphie > 0.3 && s4.erreurReprise < 1e-3, s4);
  // S5 : le cadrage ne sort jamais du décor. Le fond de scène est remplacé, le temps du test, par un vert pur (absent du
  // studio rose) ; on compte les pixels où le vert domine (G > R + 60 et G > B + 60) toutes les 0,5 s sur 30 s simulées.
  // La couleur exacte de scene.background ne convient pas : le tone mapping la modifie, elle n'apparaît jamais telle quelle.
  // Contrôle : le même comptage sur le cyclorama du lab (16 m) trouve le fond (sinon le test serait vide).
  const s5 = await sl.evaluate(async () => {
    const S = window.__studio, q = S.renderer.backend.device.queue;
    const fond = S.scene.background; S.scene.background = fond.clone().setRGB(0, 1, 0);
    const compte = async () => {
      S.render(); await q.onSubmittedWorkDone();
      const b = atob((await window.__readCanvas()).b64); let n = 0;
      for (let i = 0; i < b.length; i += 4) { const r = b.charCodeAt(i), g = b.charCodeAt(i + 1), v = b.charCodeAt(i + 2); if (g > r + 60 && g > v + 60) n++; }
      return n;
    };
    await compte();
    const parTemps = {}; let total = 0, echantillons = 0;
    for (let k = 0; k < 60; k++) {
      const t = k * 0.5; S.seek(t);
      const n = await compte(); echantillons++; total += n; if (n > 0) parTemps[t] = n;
    }
    // Contrôle : plan large (t = 0) avec un cyclorama de 16 m : le fond doit être visible.
    S.bs.stage.cyclorama.scale.x = 16 / 60;
    S.seek(0); const controle = await compte();
    S.bs.stage.cyclorama.scale.x = 1; S.scene.background = fond;
    return { echantillons, pixelsFond: total, parTemps, controleCyclorama16m: controle };
  });
  rec('S5', 'Cadrage : le fond de scène (remplacé par du vert pur) n’apparaît dans aucune image de la boucle (0,5 s sur 30 s simulées) ; contrôle : visible avec le cyclorama de 16 m',
    s5.echantillons === 60 && s5.pixelsFond === 0 && s5.controleCyclorama16m > 0, s5);
  await pS.browser.close();
}

// ------------------------------------------------------------------ Rendu Studio C20 (T76–T79)
// Avant : la même page avec `?c18` (réglages de master, STUDIO_DEFAULTS_C18) ; après : réglages par défaut. Pages
// distinctes (une par réglage), temps simulé, comparaisons entre les deux pages (jamais une empreinte figée).
// Givre coupé par défaut sur la page Studio : les mesures gardent l'ancien défaut (40 %), sauf T89 et T90 (givre 0 au départ).
const C20_BASE = '?nots&noloop' + (FXC_FALLBACK ? '&nossr' : '');
const C20_QS = C20_BASE + '&givre=0.4';
// Mesures dans la page : luminance (8 bits) et saturation moyennes sur un masque, ellipse de la surface du liquide.
const c20Helpers = () => {
  // Rendus espacés et attendus sur la file GPU : sous Chrome 155 (DXC), deux rendus ne suffisent pas à une image valide.
  window.settle = async (S) => { for (let k = 0; k < 8; k++) { S.render(); await S.renderer.backend.device.queue.onSubmittedWorkDone(); } };
  window.__c20 = {
    project(S, x, y, z) {
      const cam = S.camera; cam.updateMatrixWorld();
      const e = cam.matrixWorldInverse.elements, p = cam.projectionMatrix.elements;
      const vx = e[0] * x + e[4] * y + e[8] * z + e[12], vy = e[1] * x + e[5] * y + e[9] * z + e[13];
      const vz = e[2] * x + e[6] * y + e[10] * z + e[14], vw = e[3] * x + e[7] * y + e[11] * z + e[15];
      const cx = p[0] * vx + p[4] * vy + p[8] * vz + p[12] * vw, cy = p[1] * vx + p[5] * vy + p[9] * vz + p[13] * vw;
      const cw = p[3] * vx + p[7] * vy + p[11] * vz + p[15] * vw;
      return [(cx / cw * 0.5 + 0.5) * S.drawing()[0], (1 - (cy / cw * 0.5 + 0.5)) * S.drawing()[1]];
    },
    // Ellipse de la surface du liquide (cercle du goulot à la ligne de remplissage), en pixels.
    ellipseLiquide(S, B) {
      const fill = B.stage.socleTop + B.bottle.liquid.fillHeight;
      let rN = 0, best = 1e9;
      for (const q of B.bottle.profile) { const d = Math.abs(q.y - B.bottle.liquid.fillHeight); if (d < best) { best = d; rN = q.x; } }
      const [cx, cy] = this.project(S, 0, fill, 0), [ax] = this.project(S, rN, fill, 0), [, ay] = this.project(S, 0, fill, rN);
      return { cx, cy, ax: Math.abs(ax - cx), ay: Math.abs(ay - cy) };
    },
    // Moyenne de Y (8 bits, Rec. 709) et de la saturation HSV, sur les pixels à l'intérieur de 85 % de l'ellipse.
    statDisque(img, el) {
      const b = atob(img.b64); let ys = 0, ss = 0, n = 0, sr = 0, sg = 0, sb = 0;
      for (let y = Math.floor(el.cy - el.ay); y <= Math.ceil(el.cy + el.ay); y++) for (let x = Math.floor(el.cx - el.ax); x <= Math.ceil(el.cx + el.ax); x++) {
        if (x < 0 || y < 0 || x >= img.w || y >= img.h) continue;
        if (((x + 0.5 - el.cx) / el.ax) ** 2 + ((y + 0.5 - el.cy) / el.ay) ** 2 > 0.85 * 0.85) continue;
        const i = (y * img.w + x) * 4, R = b.charCodeAt(i), G = b.charCodeAt(i + 1), B2 = b.charCodeAt(i + 2);
        const mx = Math.max(R, G, B2), mn = Math.min(R, G, B2);
        ys += 0.2126 * R + 0.7152 * G + 0.0722 * B2; ss += mx > 0 ? (mx - mn) / mx : 0; sr += R; sg += G; sb += B2; n++;
      }
      // Teinte (degrés) de la couleur moyenne du disque : tons chauds = 15 à 60°.
      const R = sr / n, G = sg / n, Bm = sb / n, mx = Math.max(R, G, Bm), mn = Math.min(R, G, Bm), d = mx - mn || 1;
      const h = mx === R ? ((G - Bm) / d) % 6 : mx === G ? (Bm - R) / d + 2 : (R - G) / d + 4;
      return { n, Y: ys / n, S: ss / n, rgb: [R, G, Bm].map((v) => +v.toFixed(1)), teinteDeg: +(((h * 60) + 360) % 360).toFixed(1) };
    },
    // Teinte moyenne (degrés) d'une zone de la bande de mousse de côté (rectangle projeté sous la ligne de remplissage).
    teinteBande(S, B, img) {
      const fill = B.stage.socleTop + B.bottle.liquid.fillHeight, th = B.bottle.liquid.fillHeight;
      const [cx, yTop] = this.project(S, 0, fill - 0.004, 0.0);
      const [, yBot] = this.project(S, 0, fill - 0.02, 0.0);
      let rN = 0, best = 1e9;
      for (const q of B.bottle.profile) { const d = Math.abs(q.y - th); if (d < best) { best = d; rN = q.x; } }
      const [xL] = this.project(S, -rN * 0.6, fill, rN * 0.8), [xR] = this.project(S, rN * 0.6, fill, -rN * 0.8);
      const b = atob(img.b64); let R = 0, G = 0, Bl = 0, n = 0;
      for (let y = Math.floor(Math.min(yTop, yBot)); y <= Math.ceil(Math.max(yTop, yBot)); y++) for (let x = Math.floor(Math.min(xL, xR)); x <= Math.ceil(Math.max(xL, xR)); x++) {
        if (x < 0 || y < 0 || x >= img.w || y >= img.h) continue;
        const i = (y * img.w + x) * 4; R += b.charCodeAt(i); G += b.charCodeAt(i + 1); Bl += b.charCodeAt(i + 2); n++;
      }
      R /= n; G /= n; Bl /= n;
      const mx = Math.max(R, G, Bl), mn = Math.min(R, G, Bl), d = mx - mn || 1;
      let h = mx === R ? ((G - Bl) / d) % 6 : mx === G ? (Bl - R) / d + 2 : (R - G) / d + 4;
      return { n, deg: (h * 60 + 360) % 360, R, G, B: Bl };
    },
  };
};

// T76 — gouttes et coulures : Givre 40 %, 20 s simulées depuis la sortie du frigo. Avant (?c18) et après.
{
  const mesure = async (extra) => {
    const { browser, page } = await open({ w: 640, h: 360, qs: C20_QS + extra, file: 'studio.html' });
    const r = await page.evaluate(() => {
      const S = window.__studio, B = S.bs;
      S.advance(20, 1 / 30);
      const band = B.wet.drops.filter((d) => d.y >= 0.02 && d.y <= 0.98);
      const gouttes1mm = band.filter((d) => d.r >= 0.001).length;
      const rayons = B.wet.drops.map((d) => d.r * 1000).sort((a, b) => a - b);
      return { gouttes1mm, coulures: B.wet.drips, rayonsMm: { min: +rayons[0]?.toFixed(2), max: +rayons.at(-1)?.toFixed(2) }, drops: B.wet.drops.length };
    });
    await browser.close();
    return r;
  };
  const avant = await mesure('&c18');
  const apres = await mesure('');
  const ok = apres.gouttes1mm >= 2 * avant.gouttes1mm && apres.coulures >= 2 * avant.coulures && apres.coulures >= 4;
  rec('T76', 'Gouttes (C20) : Givre 40 %, 20 s simulées ; dans la hauteur mouillée, gouttes de rayon ≥ 1 mm et coulures arrivées au pied, toutes deux ≥ × 2 par rapport aux réglages de master (page ?c18)',
    ok, { avant, apres });
}

// T77 — mousse vue de dessus : plan 5 (capsule en plongée, t = 15 s), disque de la surface du liquide (même masque avant et après).
// Critères (revus après C20) : plus de disque orange lumineux, et pas de disque noir non plus. Vue de dessus, la mousse est
// une surface beige clair mate éclairée d'en haut (lumière principale + ambiant), pas par le rétroéclairage traversé :
// luminance après ≥ 90 % de avant (une mousse est claire) et ≤ 235 (pas un disque blanc brûlé) ; saturation après ≤ 55 %
// de avant (beige, pas orange). Contrôle de côté (plan 4 à t = 11,25 s, bande de mousse) : teinte dans 15–60°.
{
  const mesure = async (extra) => {
    const { browser, page } = await open({ w: 640, h: 360, qs: C20_QS + extra, file: 'studio.html' });
    await page.evaluate(c20Helpers);
    const r = await page.evaluate(async () => {
      const S = window.__studio, B = S.bs;
      const C = window.__c20;
      // La mousse seule : liquide de C18 dans les deux pages (couleur #6a2410 en linéaire, absorption 0,4 m, diffusion
      // 2,5). Le liquide plus rouge de la page (T81) rend le disque plus saturé sans que la mousse y soit pour rien.
      const g = B.glass.glass;
      g.medium.liquidColor.value.setRGB(0.1441, 0.0176, 0.0052); g.medium.liquidDistance.value = 0.4;
      g.scatter.liquid.value.set(2.5, 2.5, 2.5);
      S.advance(15, 1 / 30); await settle(S);
      const img = await window.__readCanvas();
      const disque = C.statDisque(img, C.ellipseLiquide(S, B));
      S.seek(11.25); await settle(S);
      const img4 = await window.__readCanvas();
      const bande = C.teinteBande(S, B, img4);
      return { Y: +disque.Y.toFixed(2), S: +disque.S.toFixed(4), teinteDeg: disque.teinteDeg, rgb: disque.rgb, bandeTeinteDeg: +bande.deg.toFixed(1) };
    });
    await browser.close();
    return r;
  };
  // La mousse seule, aussi pour les reflets : page ?nette (boîte nette d'avant T82). Les boîtes à diffuseur se reflètent
  // sur l'épaule et éclaircissent le disque (Y 112 → 143, S 0,72 → 0,21 : disque beige), ce qui n'est pas la mousse.
  const avant = await mesure('&c18');
  // Même géométrie des deux côtés (C9) : la page ouvre maintenant le modèle studio (goulot et capsule différents, T85).
  const apres = await mesure('&nette&modele=c9');
  const pct = (a, b) => +((b - a) / a * 100).toFixed(1);
  const ok = apres.Y >= 0.9 * avant.Y && apres.Y <= 235
    && apres.S <= 0.55 * avant.S
    && avant.bandeTeinteDeg >= 15 && avant.bandeTeinteDeg <= 60 && apres.bandeTeinteDeg >= 15 && apres.bandeTeinteDeg <= 60;
  rec('T77', 'Mousse vue de dessus (C20) : plan 5 (t = 15 s), disque de la surface du liquide : luminance après ≥ 90 % de avant et ≤ 235 (mousse claire, ni disque noir ni blanc brûlé) ; saturation après ≤ 55 % de avant (beige, plus de disque orange) ; contrôle de côté (plan 4) : teinte 15–60° avant et après',
    ok, { avant, apres, variationPct: { Y: pct(avant.Y, apres.Y), S: pct(avant.S, apres.S) } });
}

// T78 : scénario partagé avec le test ciblé, assertions et seuils conservés.
await runPuddleTest(rec);

// T80 — le socle verni reflète la bouteille (étage coatSSR du pipeline). Même page, gros plan bas sur le pied : luminance
// moyenne de la zone du socle sous le pied, étage coupé puis actif ; le reflet de la bouteille doit l'éclaircir. Sous FXC
// (page ouverte en ?nossr : pas de SSR), le test le signale sans mesurer. Seuil + 1,5 : avec le liquide plus sombre (T81),
// le reflet ajoute + 2,3 (+ 5 avant) ; les deux lectures sans l'étage sont identiques, l'écart n'est pas du bruit.
{
  if (FXC_FALLBACK) {
    rec('T80', 'Socle verni : reflet de la bouteille par les réflexions d’écran (coatSSR) — non mesuré sous FXC (SSR coupé)', true, { fxc: true });
  } else {
    const { browser, page } = await open({ w: 800, h: 450, qs: C20_QS, file: 'studio.html' });
    const r = await page.evaluate(async () => {
      const S = window.__studio, B = S.bs, q = S.renderer.backend.device.queue;
      const base = { ssr: true, traa: true, dof: true, bloom: true };
      const zone = async (coat) => {
        B.image.configure({ ...base, coatSSR: coat }); await B.image.prepare();
        S.seek(20.6); B.stage.puddle.setVolume(6);
        S.camera.position.set(0.62, 0.2, 0.62); S.controls.target.set(0, 0.12, 0); S.camera.lookAt(0, 0.12, 0);
        B.image.dofFocus.value = S.camera.position.distanceTo(S.controls.target);
        for (let k = 0; k < 12; k++) { S.render(); await q.onSubmittedWorkDone(); await new Promise((res) => setTimeout(res, 30)); }
        const im = await window.__readCanvas(); const b = atob(im.b64); let sum = 0, n = 0;
        for (let y = Math.floor(im.h * 0.84); y < Math.floor(im.h * 0.98); y++) for (let x = Math.floor(im.w * 0.38); x < Math.floor(im.w * 0.62); x++) {
          const i = (y * im.w + x) * 4; sum += 0.2126 * b.charCodeAt(i) + 0.7152 * b.charCodeAt(i + 1) + 0.0722 * b.charCodeAt(i + 2); n++;
        }
        return +(sum / n).toFixed(2);
      };
      const sans = await zone(false), avec = await zone(true), sansBis = await zone(false);
      return { sans, avec, sansBis };
    });
    await browser.close();
    rec('T80', 'Socle verni : les réflexions d’écran (coatSSR) ajoutent le reflet de la bouteille sous le pied (luminance de la zone + 1,5 au moins) ; étage coupé, retour à l’image sans reflet',
      r.avec >= r.sans + 1.5 && Math.abs(r.sansBis - r.sans) < 0.5, r);
  }
}

// T81 — reflets du verre : la page règle la rugosité du verre (jusqu'à C20, défaut de three = 1 : reflets flous au maximum)
// et lui donne un environnement à part, avec une boîte frontale gauche (envBoxes) dont le reflet tombe à l'intérieur du
// corps. Gros plan sur le haut du corps, page normale contre page ?noenvbox (sans la boîte : l'environnement du matériau
// est fixé à sa compilation, il ne se change pas dans la page) : moyenne de luminance par colonne dans la bande où tombe le
// reflet de la boîte (entre le reflet de bord de la boîte gauche et l'axe) ; la moyenne de la bande doit monter d'au moins
// 25. Page ?c18 : pas de second environnement (le lab ne passe jamais l'option).
{
  const mesure = async (extra) => {
    const { browser, page } = await open({ w: 480, h: 540, qs: C20_QS + extra, file: 'studio.html' });
    const r = await page.evaluate(async () => {
      const S = window.__studio, B = S.bs, q = S.renderer.backend.device.queue;
      S.advance(20, 1 / 30);
      S.seek(9.4);
      S.camera.position.set(0.38, 0.5, 0.52); S.controls.target.set(0, 0.45, 0); S.camera.lookAt(0, 0.45, 0);
      B.image.dofFocus.value = S.camera.position.distanceTo(S.controls.target);
      for (let k = 0; k < 12; k++) { S.render(); await q.onSubmittedWorkDone(); await new Promise((res) => setTimeout(res, 20)); }
      const im = await window.__readCanvas(); const b = atob(im.b64);
      const y0 = Math.floor(im.h * 0.074), y1 = Math.floor(im.h * 0.22), x0 = Math.floor(im.w * 0.29), x1 = Math.floor(im.w * 0.4);
      let sum = 0;
      for (let x = x0; x < x1; x++) for (let y = y0; y < y1; y++) {
        const i = (y * im.w + x) * 4; sum += 0.2126 * b.charCodeAt(i) + 0.7152 * b.charCodeAt(i + 1) + 0.0722 * b.charCodeAt(i + 2);
      }
      return { rugosite: B.glass.roughness, secondEnv: B.stage.highlightEnvironment !== null && B.glass.envMap === B.stage.highlightEnvironment, bande: +(sum / ((x1 - x0) * (y1 - y0))).toFixed(1) };
    });
    await browser.close();
    return r;
  };
  const avec = await mesure(''), sans = await mesure('&noenvbox');
  const { browser: b18, page: p18 } = await open({ w: 320, h: 180, qs: C20_QS + '&c18', file: 'studio.html' });
  const c18 = await p18.evaluate(() => ({ secondEnv: window.__studio.bs.stage.highlightEnvironment !== null, envMap: window.__studio.bs.glass.envMap !== null }));
  await b18.close();
  rec('T81', 'Reflets du verre : rugosité ≤ 0,1, environnement du verre avec la boîte frontale ; bande du reflet plus claire d’au moins 25 que sans la boîte (?noenvbox) ; page ?c18 sans second environnement',
    avec.rugosite <= 0.1 && avec.secondEnv && !sans.secondEnv && avec.bande >= sans.bande + 25 && !c18.secondEnv && !c18.envMap, { avec, sans, c18 });
}

// T82 — reflets larges et doux (référence : taches douces sur un corps rouge saturé). Boîtes du verre à diffuseur (gauche
// et face), buée plus rugueuse en reflet qu'en transmission (fogSheen), voile de buée teinté devant le liquide. Gros plan
// de face sur le haut du corps, page normale contre page ?nette (réglages d'avant) : profil de luminance en 12 cases en
// travers du corps (bande au-dessus de l'étiquette) et saturation moyenne. Mesuré (Chrome 155) : saturation 0,35 → 0,44
// (référence 0,37), centre 46 → 86, plus forte marche entre cases voisines 78 → 55. Contrôle du goulot (air) : le voile
// n'y est pas teinté (saturation sans hausse de plus de 0,03).
{
  const mesure = async (extra) => {
    const { browser, page } = await open({ w: 480, h: 540, qs: C20_QS + extra, file: 'studio.html' });
    const r = await page.evaluate(async () => {
      const S = window.__studio, B = S.bs, q = S.renderer.backend.device.queue;
      S.advance(20, 1 / 30);
      const shot = async (p, t) => {
        S.seek(9.4);
        S.camera.position.set(...p); S.controls.target.set(...t); S.camera.lookAt(...t);
        B.image.dofFocus.value = S.camera.position.distanceTo(S.controls.target);
        for (let k = 0; k < 12; k++) { S.render(); await q.onSubmittedWorkDone(); await new Promise((res) => setTimeout(res, 20)); }
        const im = await window.__readCanvas();
        return { w: im.w, h: im.h, b: atob(im.b64) };
      };
      // Bande (fractions de l'image) en n cases : luminance moyenne par case, saturation HSV moyenne.
      const stat = (im, fx0, fx1, fy0, fy1, n) => {
        const x0 = Math.floor(fx0 * im.w), x1 = Math.floor(fx1 * im.w), y0 = Math.floor(fy0 * im.h), y1 = Math.floor(fy1 * im.h);
        const L = new Array(n).fill(0), c = new Array(n).fill(0); let s = 0, ns = 0;
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
          const i = (y * im.w + x) * 4, R = im.b.charCodeAt(i), G = im.b.charCodeAt(i + 1), Bl = im.b.charCodeAt(i + 2);
          const k = Math.min(n - 1, Math.floor((x - x0) / (x1 - x0) * n));
          L[k] += 0.2126 * R + 0.7152 * G + 0.0722 * Bl; c[k]++;
          const mx = Math.max(R, G, Bl), mn = Math.min(R, G, Bl); s += mx > 0 ? (mx - mn) / mx : 0; ns++;
        }
        return { L: L.map((v, k) => +(v / c[k]).toFixed(1)), S: +(s / ns).toFixed(3) };
      };
      const corps = stat(await shot([0.12, 0.5, 0.42], [0, 0.46, 0]), 0.156, 0.854, 0.04, 0.24, 12);
      const goulot = stat(await shot([0.3, 0.95, 0.35], [0, 0.85, 0]), 0.35, 0.65, 0.3, 0.6, 1);
      return { corps, goulotS: goulot.S, fogSheen: B.wet.params.fogSheen };
    });
    await browser.close();
    const L = r.corps.L;
    let marche = 0;
    for (let k = 0; k < 7; k++) marche = Math.max(marche, Math.abs(L[k + 1] - L[k]));
    const centre = +((L[4] + L[5] + L[6] + L[7] + L[8]) / 5).toFixed(1);
    return { ...r, centre, marche: +marche.toFixed(1) };
  };
  // Géométrie de C9 des deux côtés : la bande touche l'épaule, que le modèle studio (défaut de la page depuis T85) dessine
  // autrement (bord gauche 172 → 186) ; le test mesure les reflets, pas le profil.
  const doux = await mesure('&modele=c9'), nette = await mesure('&nette&modele=c9');
  const ok = doux.fogSheen > 0 && nette.fogSheen < 0
    && doux.corps.S >= nette.corps.S + 0.05 && doux.centre >= 1.4 * nette.centre && doux.marche <= 0.8 * nette.marche
    && doux.goulotS <= nette.goulotS + 0.03;
  rec('T82', 'Reflets larges et doux : corps plus saturé (+ 0,05), centre du corps plus clair (× 1,4) et plus forte marche du profil réduite (≤ 80 %) par rapport aux reflets nets (?nette) ; voile du goulot (air) non teinté',
    ok, { doux, nette });
}

// T83 — givre fin (référence : texture givrée, grain dense de microgouttelettes en gros plan). Semis procédural au fragment
// (WetGlass, option grain) : pentes, voile aminci et reflet des microgouttelettes, éteint quand une cellule couvre moins de
// ~2 px. Page normale contre page ?nograin : énergie de détail (|Y − moyenne des 4 voisins|) et luminance du gros plan du
// corps sous l'étiquette, puis même mesure au plan 3 (1,7 m), où le grain doit être éteint (pas de crénelage). Mesuré
// (Chrome 155) : détail 0,83 → 2,26, luminance 47,9 → 49,0 ; plan 3 : 2,45 → 2,45. Page ?c18 : pas de grain (graphe de T82).
{
  const mesure = async (extra) => {
    const { browser, page } = await open({ w: 480, h: 540, qs: C20_QS + extra, file: 'studio.html' });
    const r = await page.evaluate(async () => {
      const S = window.__studio, B = S.bs, q = S.renderer.backend.device.queue;
      S.advance(20, 1 / 30);
      const shot = async (p, t) => {
        S.seek(9.4);
        S.camera.position.set(...p); S.controls.target.set(...t); S.camera.lookAt(...t);
        B.image.dofFocus.value = S.camera.position.distanceTo(S.controls.target);
        for (let k = 0; k < 12; k++) { S.render(); await q.onSubmittedWorkDone(); await new Promise((res) => setTimeout(res, 20)); }
        const im = await window.__readCanvas();
        return { w: im.w, h: im.h, b: atob(im.b64) };
      };
      // Rectangle (fractions de l'image) : luminance moyenne et énergie de détail (|Y − moyenne des 4 voisins|, moyenne).
      const stat = (im, fx0, fx1, fy0, fy1) => {
        const x0 = Math.floor(fx0 * im.w), x1 = Math.floor(fx1 * im.w), y0 = Math.floor(fy0 * im.h), y1 = Math.floor(fy1 * im.h);
        const Y = (x, y) => { const i = (y * im.w + x) * 4; return 0.2126 * im.b.charCodeAt(i) + 0.7152 * im.b.charCodeAt(i + 1) + 0.0722 * im.b.charCodeAt(i + 2); };
        let s = 0, d = 0, n = 0;
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
          const c = Y(x, y);
          s += c; d += Math.abs(c - (Y(x - 1, y) + Y(x + 1, y) + Y(x, y - 1) + Y(x, y + 1)) / 4); n++;
        }
        return { Y: +(s / n).toFixed(1), D: +(d / n).toFixed(2) };
      };
      // gros plan du corps sous l'étiquette ; plan 3 (étiquette, 1,7 m) : corps de la bouteille
      const proche = stat(await shot([0.12, 0.5, 0.42], [0, 0.46, 0]), 0.156, 0.854, 0.8, 0.97);
      const loin = stat(await shot([0.95, 0.62, 1.35], [0, 0.52, 0]), 0.44, 0.56, 0.55, 0.8);
      return { proche, loin, grain: B.wet.inputs.grain ? B.wet.inputs.grain.value.y : null };
    });
    await browser.close();
    return r;
  };
  const avec = await mesure(''), sans = await mesure('&nograin');
  const { browser: b18, page: p18 } = await open({ w: 320, h: 180, qs: C20_QS + '&c18', file: 'studio.html' });
  const c18 = await p18.evaluate(() => 'grain' in window.__studio.bs.wet.inputs);
  await b18.close();
  const ok = avec.grain > 0 && sans.grain === null && !c18
    && avec.proche.D >= 1.8 * sans.proche.D && Math.abs(avec.proche.Y - sans.proche.Y) <= 0.08 * sans.proche.Y
    && avec.loin.D <= 1.15 * sans.loin.D;
  rec('T83', 'Givre fin : détail du gros plan du corps × 1,8 au moins par rapport à ?nograin, luminance à ± 8 % ; plan 3 (grain éteint sous ~2 px par cellule) : détail ≤ × 1,15 ; page ?c18 sans grain',
    ok, { avec, sans, c18 });
}

// T84 — options du panneau (page normale) : masques de la buée et des gouttes, plaque, lumière, état dans l'adresse.
// Gros plan du corps (région de T83) : couper la buée ou les gouttes change l'image (|ΔY| moyen par pixel ≥ 2 × le bruit
// entre deux prises identiques, ~2 : TRAA, caustiques), les rétablir rend sa luminance moyenne (± 1 %). Plan large : la
// plaque en bois change la couleur moyenne du socle à droite de la bouteille (≥ 6 sur 255) et la laque la rend (≤ 1). Lumière : intensité 0 assombrit l'image (Y ≤ 0,85 × ), teinte chaude augmente R/B
// (+ 3 % au moins), direction : le soleil tourne (position) et l'ombre est redemandée. Page ?c18 : pas de masque, plaque
// non réglable.
{
  const { browser, page } = await open({ w: 480, h: 540, qs: C20_QS, file: 'studio.html' });
  const r = await page.evaluate(async () => {
    const S = window.__studio, B = S.bs, q = S.renderer.backend.device.queue;
    S.advance(20, 1 / 30);
    const shot = async (p, t, n = 12) => {
      S.seek(9.4);
      S.camera.position.set(...p); S.controls.target.set(...t); S.camera.lookAt(...t);
      B.image.dofFocus.value = S.camera.position.distanceTo(S.controls.target);
      for (let k = 0; k < n; k++) { S.render(); await q.onSubmittedWorkDone(); await new Promise((res) => setTimeout(res, 20)); }
      const im = await window.__readCanvas();
      return { w: im.w, h: im.h, b: atob(im.b64) };
    };
    const region = (im, fx0, fx1, fy0, fy1) => {
      const x0 = Math.floor(fx0 * im.w), x1 = Math.floor(fx1 * im.w), y0 = Math.floor(fy0 * im.h), y1 = Math.floor(fy1 * im.h);
      const px = [];
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = (y * im.w + x) * 4; px.push([im.b.charCodeAt(i), im.b.charCodeAt(i + 1), im.b.charCodeAt(i + 2)]); }
      return px;
    };
    const Y = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    const dY = (a, b) => +(a.reduce((s, c, i) => s + Math.abs(Y(c) - Y(b[i])), 0) / a.length).toFixed(2);
    const mean = (a) => [0, 1, 2].map((k) => a.reduce((s, c) => s + c[k], 0) / a.length);
    const dRGB = (a, b) => { const m = mean(a), n = mean(b); return +Math.max(...[0, 1, 2].map((k) => Math.abs(m[k] - n[k]))).toFixed(2); };
    const set = (id, v) => { const el = document.getElementById(id); el.type === 'checkbox' ? (el.checked = v) : (el.value = String(v)); el.dispatchEvent(new Event(el.type === 'checkbox' ? 'change' : 'input')); };
    const PROCHE = [[0.12, 0.5, 0.42], [0, 0.46, 0]], LARGE = [[2.7, 1.55, 3.8], [0, 0.5, 0]];
    const corps = async (n) => region(await shot(...PROCHE, n), 0.156, 0.854, 0.8, 0.97);
    // socle à droite de la bouteille, hors du reflet de la boîte gauche (plan large, image 480 × 540)
    const socle = async () => region(await shot(...LARGE), 0.6, 0.85, 0.62, 0.72);
    const yMean = async () => { const im = await shot(...LARGE); const a = region(im, 0, 1, 0, 1); return a.reduce((s, c) => s + Y(c), 0) / a.length; };
    const ref = await corps(30), ref2 = await corps(30);   // deux prises identiques : bruit de prise à prise
    set('o-fog', false); const sansBuee = await corps();
    set('o-fog', true); set('o-drops', false); const sansGouttes = await corps();
    set('o-drops', true); const retour = await corps(30);
    const mY = (a) => a.reduce((s, c) => s + Y(c), 0) / a.length;
    const masques = {
      bruit: dY(ref2, ref), sansBuee: dY(sansBuee, ref2), sansGouttes: dY(sansGouttes, ref2),
      retour: +Math.abs(mY(retour) / mY(ref2) - 1).toFixed(4), show: B.wet.inputs.show.value.toArray(),
    };
    const s0 = await socle();
    document.getElementById('o-plate').value = 'bois'; document.getElementById('o-plate').dispatchEvent(new Event('change'));
    await S.setPlate('bois'); const bois = await socle();
    const adresse = location.search;
    await S.setPlate('laque'); const laque = await socle();
    const plaque = { bois: dRGB(bois, s0), laque: dRGB(laque, s0), adresse };
    const y1 = await yMean();
    set('c-light', 0); const y0 = await yMean(); set('c-light', 1);
    const rb = async () => { const m = mean(region(await shot(...LARGE), 0, 1, 0, 1)); return m[0] / m[2]; };
    const rb0 = await rb(); set('c-warmth', 1); const rb1 = await rb(); set('c-warmth', 0);
    const p0 = B.key.position.toArray(); B.key.shadow.needsUpdate = false;
    set('c-azimuth', 40);
    const lumiere = { y1: +y1.toFixed(1), y0: +y0.toFixed(1), rb0: +rb0.toFixed(4), rb1: +rb1.toFixed(4), p0, p1: B.key.position.toArray(), ombre: B.key.shadow.needsUpdate };
    return { masques, plaque, lumiere };
  });
  await browser.close();
  const { browser: b18, page: p18 } = await open({ w: 320, h: 180, qs: C20_QS + '&c18', file: 'studio.html' });
  const c18 = await p18.evaluate(() => ({ show: 'show' in window.__studio.bs.wet.inputs, plaque: document.getElementById('o-plate').disabled }));
  await b18.close();
  const M = r.masques, P = r.plaque, L = r.lumiere;
  const tourne = Math.hypot(L.p1[0] - L.p0[0], L.p1[2] - L.p0[2]) > 1;
  const ok = M.sansBuee >= 2 * M.bruit && M.sansGouttes >= 2 * M.bruit && M.retour <= 0.01 && M.show[0] === 1 && M.show[1] === 1
    && P.bois >= 6 && P.laque <= 1 && /plaque=bois/.test(P.adresse)
    && L.y0 <= 0.85 * L.y1 && L.rb1 >= 1.03 * L.rb0 && tourne && L.ombre && !c18.show && c18.plaque;
  rec('T84', 'Options du panneau : buée et gouttes masquables (image changée, puis rendue), plaque en bois puis laque, lumière (intensité, teinte, direction), état dans l’adresse ; page ?c18 sans options',
    ok, { ...r, c18 });
}

// T85 — modèles de bouteille : les six modèles se construisent (profil fermé sur l'axe aux deux bouts, capsule au-dessus du
// haut du corps et coiffant le goulot, remplissage sous la capsule, étiquette sur la partie droite du corps : rayon ≥ 95 %
// du maximum sur toute sa hauteur) ; la page ?modele=champenoise se charge sans erreur et rend une image non plate.
{
  const { browser, page, logs } = await open({ w: 480, h: 540, qs: C20_QS + '&modele=champenoise', file: 'studio.html' });
  const r = await page.evaluate(async () => {
    const S = window.__studio, q = S.renderer.backend.device.queue;
    S.advance(2, 1 / 30); S.render(); await q.onSubmittedWorkDone();
    const im = await window.__readCanvas(); const bin = atob(im.b64);
    const cols = new Set(); for (let i = 0; i < bin.length; i += 4 * 97) cols.add(bin.slice(i, i + 3));
    return { modele: S.bs.bottle.model, couleurs: cols.size, infos: S.models.map((m) => S.bottleInfo(m)) };
  });
  await browser.close();
  const erreurs = logs.filter((l) => /pageerror|\[error\]/.test(l));
  const bons = r.infos.map((b) => b.axeBas < 1e-6 && b.axeHaut < 1e-6 && b.capBas > 0.6 * b.hauteur && b.capHaut >= b.verreHaut
    && b.remplissage < b.capBas && b.etiquette >= 0.95);
  rec('T85', 'Modèles de bouteille : six modèles (profil fermé, capsule sur le goulot, remplissage sous la capsule, étiquette sur le corps droit) ; page ?modele=champenoise sans erreur',
    bons.every(Boolean) && r.modele === 'champenoise' && r.couleurs > 8 && erreurs.length === 0, { ...r, bons, erreurs: erreurs.slice(0, 3) });
}

// T86 — panneau Moteur (page normale) : sept sections et au moins 50 contrôles, lus sur la scène. Ouvrir le panneau et
// relire toutes les valeurs ne change pas l'image (luminance moyenne du plan large à ± 1 %). Contrôles manipulés par
// l'interface (événements input/change) : couleur du liquide bleue (B/R du corps × 1,5 au moins), exposition × 2 (Y
// × 1,15 au moins), élévation du soleil (soleil plus haut, ombre redemandée), bloom coupé (étage retiré, pipeline
// recompilé), fond vert (même texture d'environnement, sans recompilation) ; le rétroéclairage du bas de page garde la
// diffusion réglée dans le panneau.
{
  const { browser, page, logs } = await open({ w: 480, h: 540, qs: C20_QS, file: 'studio.html' });
  const r = await page.evaluate(async () => {
    const S = window.__studio, B = S.bs, q = S.renderer.backend.device.queue;
    S.advance(20, 1 / 30);
    const shot = async (p, t, n = 12) => {
      S.seek(9.4);
      S.camera.position.set(...p); S.controls.target.set(...t); S.camera.lookAt(...t);
      B.image.dofFocus.value = S.camera.position.distanceTo(S.controls.target);
      for (let k = 0; k < n; k++) { S.render(); await q.onSubmittedWorkDone(); await new Promise((res) => setTimeout(res, 20)); }
      const im = await window.__readCanvas();
      return { w: im.w, h: im.h, b: atob(im.b64) };
    };
    const region = (im, fx0, fx1, fy0, fy1) => {
      const x0 = Math.floor(fx0 * im.w), x1 = Math.floor(fx1 * im.w), y0 = Math.floor(fy0 * im.h), y1 = Math.floor(fy1 * im.h);
      const m = [0, 0, 0]; let n = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = (y * im.w + x) * 4; for (let k = 0; k < 3; k++) m[k] += im.b.charCodeAt(i + k); n++; }
      return m.map((v) => v / n);
    };
    const Y = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    const PROCHE = [[0.12, 0.5, 0.42], [0, 0.46, 0]], LARGE = [[2.7, 1.55, 3.8], [0, 0.5, 0]];
    const large = async (n) => region(await shot(...LARGE, n), 0, 1, 0, 1);
    const corps = async () => region(await shot(...PROCHE), 0.156, 0.854, 0.8, 0.97);
    const fond = async () => region(await shot(...LARGE), 0.02, 0.2, 0.02, 0.2);
    const rows = () => [...document.querySelectorAll('#engine-body .row')];
    const ctl = (label) => rows().find((el) => el.querySelector('.lbl')?.textContent === label)?.querySelector('input');
    const set = (label, v) => {
      const el = ctl(label);
      if (el.type === 'checkbox') { el.checked = v; el.dispatchEvent(new Event('change')); }
      else { el.value = String(v); el.dispatchEvent(new Event('input')); }
    };
    const y0 = Y(await large(30));
    S.engine.show(true); S.engine.refresh();
    const sections = document.querySelectorAll('#engine-body .sec').length, controles = rows().length;
    const ouvert = !document.getElementById('engine').hidden;
    const y1 = Y(await large(30));
    const c0 = await corps();
    set('Couleur du liquide', '#1048c8'); const c1 = await corps(); set('Couleur du liquide', '#891f0d');
    const e0 = Y(await large()); set('Exposition', 2); const e1 = Y(await large()); set('Exposition', 1);
    const h0 = B.key.position.y; B.key.shadow.needsUpdate = false;
    set('Élévation du soleil', 70);
    const soleil = { h0: +h0.toFixed(3), h1: +B.key.position.y.toFixed(3), ombre: B.key.shadow.needsUpdate, el: B.getLight().elevation };
    set('Bloom', false); const bloomPendant = B.image.ready;
    for (let k = 0; k < 200 && !B.image.ready; k++) await new Promise((res) => setTimeout(res, 25));
    const bloom = { flag: B.image.currentFlags.bloom, pendant: bloomPendant, pret: B.image.ready };
    const env0 = B.stage.environment, hi0 = B.stage.highlightEnvironment, f0 = await fond();
    set('Couleur du fond', '#3c8a46'); const f1 = await fond();
    const fondR = { f0: f0.map((v) => +v.toFixed(1)), f1: f1.map((v) => +v.toFixed(1)), memeEnv: B.stage.environment === env0 && B.stage.highlightEnvironment === hi0 };
    set('Diffusion du liquide (σs)', 0.5);
    const rb = document.getElementById('c-backlight'); rb.value = '1.5'; rb.dispatchEvent(new Event('input'));
    const diffusion = +B.glass.glass.scatter.liquid.value.x.toFixed(3);
    return {
      panneau: { sections, controles, ouvert, ecart: +Math.abs(y1 / y0 - 1).toFixed(4) },
      liquide: { rb0: +(c0[2] / c0[0]).toFixed(3), rb1: +(c1[2] / c1[0]).toFixed(3) },
      exposition: { y0: +e0.toFixed(1), y1: +e1.toFixed(1) }, soleil, bloom, fond: fondR, diffusion,
    };
  });
  await browser.close();
  const erreurs = logs.filter((l) => /pageerror|\[error\]/.test(l)).slice(0, 3);
  const P = r.panneau, F = r.fond;
  const vert = F.f1[1] - F.f1[0] > F.f0[1] - F.f0[0] + 10;
  const ok = P.sections >= 7 && P.controles >= 50 && P.ouvert && P.ecart <= 0.01
    && r.liquide.rb1 >= 1.5 * r.liquide.rb0 && r.exposition.y1 >= 1.15 * r.exposition.y0
    && r.soleil.h1 > r.soleil.h0 + 1 && r.soleil.ombre && r.soleil.el === 70
    && !r.bloom.flag && r.bloom.pret && vert && F.memeEnv && r.diffusion === 0.5 && erreurs.length === 0;
  rec('T86', 'Panneau Moteur : sept sections, 50 contrôles au moins ; ouvert sans changer l’image ; couleur du liquide, exposition, élévation du soleil, bloom et fond réglés par l’interface ; le rétroéclairage garde la diffusion du panneau',
    ok, { ...r, erreurs });
}

// ------------------------------------------------------------------ Canettes (src/studio/can.ts, ?objet=canette…)
// Aides communes : prise d'un plan fixe (chorégraphie posée par seek, puis caméra imposée), région en fractions d'image.
const canHelpers = () => {
  window.__can = {
    async shot(S, p, t, n = 12) {
      const q = S.renderer.backend.device.queue;
      S.seek(9.4);
      S.camera.position.set(...p); S.controls.target.set(...t); S.camera.lookAt(...t);
      S.bs.image.dofFocus.value = S.camera.position.distanceTo(S.controls.target);
      for (let k = 0; k < n; k++) { S.render(); await q.onSubmittedWorkDone(); await new Promise((res) => setTimeout(res, 20)); }
      const im = await window.__readCanvas();
      return { w: im.w, h: im.h, b: atob(im.b64) };
    },
    region(im, fx0, fx1, fy0, fy1) {
      const px = [];
      for (let y = Math.floor(fy0 * im.h); y < Math.floor(fy1 * im.h); y++) for (let x = Math.floor(fx0 * im.w); x < Math.floor(fx1 * im.w); x++) {
        const i = (y * im.w + x) * 4; px.push([im.b.charCodeAt(i), im.b.charCodeAt(i + 1), im.b.charCodeAt(i + 2)]);
      }
      return px;
    },
    Y: (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2],
    dY(a, b) { return +(a.reduce((s, c, i) => s + Math.abs(this.Y(c) - this.Y(b[i])), 0) / a.length).toFixed(2); },
    mY(a) { return a.reduce((s, c) => s + this.Y(c), 0) / a.length; },
    colors(im) { const c = new Set(); for (let i = 0; i < im.b.length; i += 4 * 97) c.add(im.b.slice(i, i + 3)); return c.size; },
  };
};

// T87 — géométrie de la canette et du bac (page ?objet=canette-glacons) : corps fermé sur l'axe aux deux bouts, 33 cl à
// l'échelle du studio (hauteur 115,8 mm, rayon 33,1 mm, × 0,004) ; bande imprimée sur le corps (rayon ≥ 0,9 R) ;
// couvercle au-dessus du col (y ≥ 109 mm, r ≤ 28,3 mm) ; languette sur le panneau (r ≤ 21,5 mm, au-dessus du panneau) ;
// au moins 40 glaçons, tous dans le bac (r ≤ 0,47, au-dessus du fond), aucun dans la canette (r ≥ 0,95 R sous son
// sommet), tas sous 70 % de la hauteur de la canette ; surface mouillée sur le corps (périmètre = 2πR à 1 %).
{
  const { browser, page, logs } = await open({ w: 480, h: 360, qs: C20_QS + '&objet=canette-glacons', file: 'studio.html' });
  const r = await page.evaluate(() => {
    const B = window.__studio.bs, O = B.object, C = O.can.can, T = O.can.tray, MM = 0.004;
    const pos = C.body.attributes.position, uv = C.body.attributes.uv;
    let axeBas = 0, axeHaut = 0, hauteur = 0, rayon = 0, bandeMin = 1e9, couvercleYMin = 1e9, couvercleRMax = 0;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i), v = uv.getY(i), rr = Math.hypot(x, z);
      if (v === 0) axeBas = Math.max(axeBas, rr);
      if (v === 1) axeHaut = Math.max(axeHaut, rr);
      hauteur = Math.max(hauteur, y); rayon = Math.max(rayon, rr);
      if (v >= C.printV[0] && v <= C.printV[1]) bandeMin = Math.min(bandeMin, rr);
      if (v > C.lidV) { couvercleYMin = Math.min(couvercleYMin, y); couvercleRMax = Math.max(couvercleRMax, rr); }
    }
    C.tab.computeBoundingBox();
    const tp = C.tab.attributes.position; let tabR = 0;
    for (let i = 0; i < tp.count; i++) tabR = Math.max(tabR, Math.hypot(tp.getX(i), tp.getZ(i)));
    const ip = T.ice.attributes.position; let iceRMax = 0, iceYMin = 1e9, iceYMax = 0, dansCanette = 0;
    for (let i = 0; i < ip.count; i++) {
      const x = ip.getX(i), y = ip.getY(i), z = ip.getZ(i), rr = Math.hypot(x, z);
      iceRMax = Math.max(iceRMax, rr); iceYMin = Math.min(iceYMin, y); iceYMax = Math.max(iceYMax, y);
      if (y < T.floorY + C.height && rr < 0.95 * C.radius) dansCanette++;
    }
    return {
      mm: { hauteur: +(hauteur / MM).toFixed(2), rayon: +(rayon / MM).toFixed(2), axeBas: axeBas / MM, axeHaut: axeHaut / MM,
        bandeMin: +(bandeMin / MM).toFixed(2), couvercleYMin: +(couvercleYMin / MM).toFixed(2), couvercleRMax: +(couvercleRMax / MM).toFixed(2),
        languetteR: +(tabR / MM).toFixed(2), languetteYMin: +(C.tab.boundingBox.min.y / MM).toFixed(2), panneau: +(C.lidY / MM).toFixed(2) },
      glacons: { n: T.count, rMax: +iceRMax.toFixed(4), yMin: +iceYMin.toFixed(4), yMax: +iceYMax.toFixed(4), dansCanette, fond: T.floorY },
      posCanette: O.y, hauteurCanette: C.height,
      perimetre: +B.wet.metersPerUV.x.toFixed(4), attendu: +(2 * Math.PI * C.radius).toFixed(4),
      verreVisible: B.glassMesh.visible, verreGlace: B.glassMesh.geometry === T.ice,
    };
  });
  await browser.close();
  const M = r.mm, G = r.glacons;
  const erreurs = logs.filter((l) => /pageerror|\[error\]/.test(l));
  const ok = M.axeBas < 1e-6 && M.axeHaut < 1e-6 && Math.abs(M.hauteur - 115.8) < 0.5 && Math.abs(M.rayon - 33.1) < 0.3
    && M.bandeMin >= 0.9 * 33.1 && M.couvercleYMin >= 109 && M.couvercleRMax <= 28.3
    && M.languetteR <= 21.5 && M.languetteYMin >= M.panneau
    && G.n >= 40 && G.rMax <= 0.47 && G.yMin >= G.fond - 0.003 && G.dansCanette === 0 && G.yMax <= 0.7 * r.hauteurCanette + G.fond
    && Math.abs(r.perimetre / r.attendu - 1) < 0.01 && r.posCanette === G.fond && r.verreVisible && r.verreGlace && erreurs.length === 0;
  rec('T87', 'Canette et bac : corps fermé sur l’axe, 115,8 × Ø 66,2 mm à l’échelle, bande imprimée sur le corps, couvercle et languette sur le panneau ; ≥ 40 glaçons dans le bac, hors de la canette, tas sous 70 % de sa hauteur ; surface mouillée sur le corps (périmètre 2πR)',
    ok, { ...r, erreurs: erreurs.slice(0, 3) });
}

// T88 — les quatre variantes se chargent sans erreur et rendent une image non plate. Bac : verre (glaçons) visible,
// caustiques actives, fond bleu froid ; sans bac : verre caché, caustiques coupées. Impression : vernis (clearcoat) sur le
// corps et gros plan bleu (≥ 30 % des pixels du corps avec B > 1,4 R) ; aluminium brut : sans vernis, pas bleu (≤ 5 %)
// devant le cyclorama rose. Dans le bac, l'aluminium brut reflète le fond bleu froid (mesuré : 52 % de pixels bleus) :
// la couleur n'y est pas contrôlée. Les deux finitions ont des reflets anisotropes.
{
  const out = {}; let ok = true;
  for (const id of ['canette-glacons', 'canette', 'canette-alu', 'canette-alu-glacons']) {
    const { browser, page, logs } = await open({ w: 640, h: 360, qs: C20_QS + '&objet=' + id, file: 'studio.html' });
    await page.evaluate(canHelpers);
    const r = await page.evaluate(async () => {
      const S = window.__studio, B = S.bs, K = window.__can;
      const body = S.scene.getObjectByName('canette.corps');
      const large = await K.shot(S, [0.9, 0.9, 1.9], [0, 0.25, 0]);
      // gros plan du haut du corps (au-dessus des glaçons), de face (u = 0 : logo)
      const yc = B.stage.socleTop + B.object.y + 0.33;
      const proche = K.region(await K.shot(S, [0, yc, 0.75], [0, yc, 0]), 0.42, 0.58, 0.3, 0.7);
      const bleu = proche.filter((c) => c[2] > 1.4 * c[0]).length / proche.length;
      return {
        couleurs: K.colors(large), bleu: +bleu.toFixed(3), verre: B.glassMesh.visible, caustiques: B.caustics.enabled,
        fond: '#' + B.stage.materials.cyclorama.color.getHexString(), vernis: body.material.clearcoatNode !== null,
        aniso: body.material.anisotropyNode !== null,
      };
    });
    await browser.close();
    const erreurs = logs.filter((l) => /pageerror|\[error\]/.test(l));
    const bac = id.endsWith('glacons'), imprimee = !id.startsWith('canette-alu');
    const bon = r.couleurs > 8 && erreurs.length === 0 && r.verre === bac && r.caustiques === bac
      && (bac ? r.fond === '#6d8ba6' : r.fond !== '#6d8ba6') && r.vernis === imprimee && r.aniso
      && (imprimee ? r.bleu >= 0.3 : bac || r.bleu <= 0.05);
    out[id] = { ...r, bon, erreurs: erreurs.slice(0, 3) };
    ok &&= bon;
  }
  rec('T88', 'Canettes : quatre variantes sans erreur, image non plate ; bac → glaçons visibles, caustiques, fond bleu froid ; sans bac → verre caché, caustiques coupées ; imprimée → vernis et corps bleu ; brute → sans vernis, pas bleue ; reflets anisotropes',
    ok, out);
}

// T89 — condensation sur le métal (page ?objet=canette, givre 0,6, 30 s simulées) : buée et gouttes se forment (buée
// ≥ 0,5, gouttes > 0) ; gros plan du corps : la condensation change l'image (|ΔY| ≥ 3 × le bruit de prise à prise),
// couper la buée ou les gouttes la change aussi (≥ 2 × le bruit) et les rétablir rend la luminance (± 1 %) ; les coulures
// arrivent au pied et remplissent la flaque.
{
  const { browser, page } = await open({ w: 480, h: 540, qs: C20_BASE + '&objet=canette', file: 'studio.html' });
  await page.evaluate(canHelpers);
  const r = await page.evaluate(async () => {
    const S = window.__studio, B = S.bs, K = window.__can;
    const set = (id, v) => { const el = document.getElementById(id); el.checked = v; el.dispatchEvent(new Event('change')); };
    const PROCHE = [[0.1, 0.32, 0.62], [0, 0.3, 0]];
    const corps = async (n) => K.region(await K.shot(S, ...PROCHE, n), 0.25, 0.75, 0.3, 0.8);
    const sec = await corps(30), sec2 = await corps(30);
    const givre = document.getElementById('c-frost'); givre.value = '0.6'; givre.dispatchEvent(new Event('input'));
    S.advance(30, 1 / 30);
    const ref = await corps(30), ref2 = await corps(30);
    set('o-fog', false); const sansBuee = await corps();
    set('o-fog', true); set('o-drops', false); const sansGouttes = await corps();
    set('o-drops', true); const retour = await corps(30);
    return {
      buee: +B.wet.fog.toFixed(3), gouttes: B.wet.drops.length, coulures: B.wet.drips, flaque: +B.stage.puddle.volume.toFixed(2),
      bruit: Math.max(K.dY(sec2, sec), K.dY(ref2, ref)), mouille: K.dY(ref, sec), sansBuee: K.dY(sansBuee, ref2), sansGouttes: K.dY(sansGouttes, ref2),
      retour: +Math.abs(K.mY(retour) / K.mY(ref2) - 1).toFixed(4),
    };
  });
  await browser.close();
  const ok = r.buee >= 0.5 && r.gouttes > 0 && r.mouille >= 3 * Math.max(r.bruit, 0.5) && r.sansBuee >= 2 * r.bruit && r.sansGouttes >= 2 * r.bruit
    && r.retour <= 0.01 && r.coulures > 0 && r.flaque > 0;
  rec('T89', 'Canette mouillée : buée et gouttes sur le métal (givre 0,6, 30 s), image changée par la condensation, buée et gouttes masquables puis rendues ; coulures au pied, flaque remplie',
    ok, r);
}

// T90 — dans le bac, l'eau reste entre les glaçons : coulures émises (givre 0,6, 40 s simulées) mais flaque vide.
{
  const { browser, page } = await open({ w: 320, h: 180, qs: C20_BASE + '&objet=canette-glacons', file: 'studio.html' });
  const r = await page.evaluate(() => {
    const S = window.__studio, B = S.bs;
    const givre = document.getElementById('c-frost'); givre.value = '0.6'; givre.dispatchEvent(new Event('input'));
    S.advance(40, 1 / 30);
    return { coulures: B.wet.drips, flaque: B.stage.puddle.volume, gouttes: B.wet.drops.length };
  });
  await browser.close();
  rec('T90', 'Canette dans le bac : coulures émises, flaque du socle vide (l’eau reste dans le bac)', r.coulures > 0 && r.flaque === 0, r);
}

// ------------------------------------------------------------------ T91 flaque physique (src/studio/stage.ts, option `physics`)
// Reprise du T84 de la branche r187-beta (07bd2a8). Page du lab ?flaque=physique, scène « bouteille ». Réglages par défaut :
// épaisseur 9 mm, coulure 1,6e-4 m³, évaporation 9e-5 m/s, décrochage 0,6, glissement 0,8, pied 0,1 m. Rayon
// R(n) = √(n·Vc / (π·h) + Rf²) sans plafond ; séchage : ligne accrochée puis à-coups, rayon jamais croissant ; décentrage
// du côté des coulures (masque lu sur le GPU) ; bourrelet proportionnel à l'épaisseur ; débordement au bord du socle, l'eau
// ne franchissant l'arête que par les canaux de débordement ; coulures réelles de la surface mouillée.
{
  const { browser, page } = await open({ w: 640, h: 400, qs: '?nots&noloop&gi=low&flaque=physique' });
  const r = await page.evaluate(async () => {
    const L = window.__lab;
    L.setMode('custom'); L.setCaustics(false); L.setGI(false); L.setWet({ on: false }); L.applyPreset('clair'); L.setScene('bouteille');
    const P = L.stage.puddle, f = P.film;
    const Vc = 1.6e-4, hEq = 0.009, E = 9e-5, Rf = 0.1;
    const aire = (R) => Math.PI * (R * R - Rf * Rf);
    // Croissance : 40 coulures au centre.
    P.setVolume(0);
    const radii = [];
    for (let n = 1; n <= 40; n++) { L.emitDrip(1); radii.push(P.radius); }
    const attendu = (n) => Math.sqrt((n * Vc) / (Math.PI * hEq) + Rf * Rf);
    const ecartRayon = Math.max(...radii.map((R, k) => Math.abs(R - attendu(k + 1))));
    const monotone = radii.every((v, k) => k === 0 || v > radii[k - 1]);
    const conservation = Math.abs(P.volume * Vc - f.thickness * aire(P.radius)) / (P.volume * Vc);
    // Bourrelet : pente moyenne sur la transition du bord (0,05 < W < 0,95), à plus d'1 cm à l'intérieur du rayon nominal
    // (les gouttelettes, centrées au-delà de R + 3 mm et de rayon ≤ 6 mm, n'y arrivent pas).
    const penteBord = async () => {
      const { w, h, data } = await L.readPuddle();
      const [cx, cz] = f.center, R = P.radius;
      let s = 0, n = 0;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4, W = data[i];
        const px = ((y + 0.5) / h - 0.5) * 3, pz = ((x + 0.5) / w - 0.5) * 3, rr = Math.hypot(px - cx, pz - cz);
        if (W > 0.05 && W < 0.95 && rr < R - 0.01) { s += data[i + 2]; n++; }
      }
      return s / Math.max(n, 1);
    };
    const pente0 = await penteBord(), h0 = f.thickness, R40 = P.radius, v40 = P.volume;
    // Séchage : 1 s exacte (ligne accrochée), puis 119 s.
    L.puddleStep(1);
    const v1 = P.volume, v1Attendu = v40 - (E * aire(R40) * 1) / Vc;
    const trace = [{ t: 1, R: P.radius }];
    let pente30 = 0, h30 = 0;
    for (let s = 2; s <= 120; s++) {
      L.puddleStep(1); trace.push({ t: s, R: P.radius });
      if (s === 30) { pente30 = await penteBord(); h30 = f.thickness; }
    }
    const sauts = trace.filter((p, k) => k > 0 && p.R < trace[k - 1].R).map((p) => p.t);
    const jamaisCroit = trace.every((p, k) => k === 0 || p.R <= trace[k - 1].R);
    const accrochee = trace.filter((p) => p.t < (sauts[0] ?? Infinity)).every((p) => p.R === R40);
    // Décentrage : 15 coulures à u = 0,25 (x > 0), puis 15 à u = 0,75 (symétrique) ; masque contre modèle.
    P.clear(); L.emitDrip(15, 0.25);
    const cA = [...f.center], RA = P.radius;
    const { w, h, data } = await L.readPuddle();
    let sx = 0, sz = 0, nW = 0, nan = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      for (let c = 0; c < 4; c++) if (!Number.isFinite(data[i + c])) nan++;
      if (data[i] > 0.5) { sx += ((y + 0.5) / h - 0.5) * 3; sz += ((x + 0.5) / w - 0.5) * 3; nW++; }
    }
    const centroide = [sx / nW, sz / nW], aireMasque = (nW * 9) / (w * h);
    P.clear(); L.emitDrip(15, 0.75);
    const cB = [...f.center];
    // Débordement : 400 coulures d'un coup. Sur l'anneau de l'arête (1,49 à 1,5 m), l'eau n'est que dans les canaux.
    P.clear(); P.setVolume(400);
    const deb = { R: P.radius, bord: f.edgeRadius, parti: f.overflow, reste: P.volume, canaux: f.channels.map((c) => c.theta), gouttes: f.drops.pending };
    const m = await L.readPuddle();
    let horsCanal = 0, dansCanal = 0;
    for (let y = 0; y < m.h; y++) for (let x = 0; x < m.w; x++) {
      const px = 3 * ((y + 0.5) / m.h - 0.5), pz = 3 * ((x + 0.5) / m.w - 0.5), rr = Math.hypot(px, pz);
      if (rr <= 1.49 || rr >= 1.5 || !(m.data[(y * m.w + x) * 4] > 0)) continue;
      const th = Math.atan2(px, pz);
      if (deb.canaux.some((c) => Math.abs(Math.atan2(Math.sin(th - c), Math.cos(th - c))) < 0.04)) dansCanal++; else horsCanal++;
    }
    // Coulures réelles (givre 0,6, 60 s simulées) : chaque coulure arrive avec son angle.
    P.clear();
    L.setWet({ on: false, frost: 0.6, fog: 0.75, condensation: 0.5, evaporation: 0.15, rain: 0, nucleation: 2.5, lens: 0.25, scale: 2.5 });
    const wg = L.wet(0);
    let recues = 0;
    wg.onDripEnd(() => { recues++; });
    L.wetStep(1800, 1 / 30);
    const reelles = { coulures: wg.drips, recues, volume: P.volume, centre: [...f.center], rayon: P.radius };
    L.setWet({ on: false, frost: 0 });
    P.clear();
    return {
      r1: +radii[0].toFixed(4), r10: +radii[9].toFixed(4), r40: +R40.toFixed(4), ecartRayon, monotone, conservation,
      v1, v1Attendu, sauts, jamaisCroit, accrochee,
      pente0: +pente0.toFixed(4), pente30: +pente30.toFixed(4), ratioPente: pente30 / pente0, ratioEpaisseur: h30 / h0,
      cA, cB, RA: +RA.toFixed(4), centroide, aireMasque: +aireMasque.toFixed(4), aireModele: +(Math.PI * RA * RA).toFixed(4), nan,
      deb, horsCanal, dansCanal, reelles,
    };
  });
  await browser.close();
  const ok = r.ecartRayon < 1e-9 && r.monotone && r.r40 > 1.8 * r.r10 && r.conservation < 1e-9
    && Math.abs(r.v1 - r.v1Attendu) < 1e-9 * r.v1Attendu
    && r.jamaisCroit && r.accrochee && r.sauts.length >= 2 && r.sauts[0] >= 30
    && r.pente0 > 0.05 && Math.abs(r.ratioPente - r.ratioEpaisseur) < 0.05
    && r.cA[0] > 0.05 && Math.abs(r.cA[1]) < 1e-9 && Math.abs(r.cA[0] + r.cB[0]) < 1e-12 && Math.hypot(...r.cA) <= r.RA - 0.1 + 1e-12
    && Math.abs(r.centroide[0] - r.cA[0]) < 0.02 && Math.abs(r.centroide[1]) < 0.02
    && Math.abs(r.aireMasque - r.aireModele) < 0.1 * r.aireModele && r.nan === 0
    && r.deb.R <= r.deb.bord + 1e-12 && r.deb.parti > 0 && Math.abs(r.deb.parti + r.deb.reste - 400) < 1e-9
    && r.deb.canaux.length >= 1 && r.deb.gouttes > 0 && r.horsCanal === 0 && r.dansCanal > 0
    && r.reelles.coulures >= 1 && r.reelles.recues === r.reelles.coulures && Math.abs(r.reelles.volume - r.reelles.coulures) < 1e-9;
  rec('T91', 'Flaque physique : rayon √(n·Vc/(π·h) + Rf²) sans plafond, volume conservé ; séchage à ligne accrochée (dV = E·aire·dt) puis à-coups, rayon jamais croissant ; bourrelet ∝ épaisseur (± 0,05) ; décentrage symétrique du côté des coulures, masque GPU conforme (centre ± 2 cm, aire ± 10 %) ; débordement au bord du socle, l’eau ne passe l’arête que par les canaux ; coulures réelles reçues',
    ok, r);
}

// T92 — débordement dans le Studio (flaque physique par défaut) : à 6 coulures, la mare compacte d'avant (rayon ≈ 0,15 m) ;
// curseur « Arrosage » à 80 coulures/s : la flaque grandit sans plafond jusqu'au bord du socle, puis l'eau passe l'arête
// par un canal et part en gouttes qui perlent, dévalent le flanc et s'étalent au sol, près du canal. Gros plan de l'arête :
// les gouttes changent l'image. Arrosage coupé : en 60 s, plus de goutte, canal sec, flaque revenue en deçà du bord.
{
  const { browser, page } = await open({ w: 640, h: 400, qs: C20_BASE, file: 'studio.html' });
  const r = await page.evaluate(async () => {
    const S = window.__studio, B = S.bs, P = B.stage.puddle, f = P.film, q = S.renderer.backend.device.queue;
    if (!f) return { physique: false };
    // Sans TRAA (historique temporel) : deux rendus du même état sont comparables.
    B.image.configure({ ssr: false, traa: false, dof: false, bloom: false });
    await B.prepare();
    S.seek(20.6);
    P.clear(); P.setVolume(6);
    const r6 = P.radius, r6Attendu = Math.sqrt((6 * 5.5e-5) / (Math.PI * 0.009) + 0.01);
    P.clear();
    const ctl = document.getElementById('g-pour'), inp = document.getElementById('c-pour');
    const visible = ctl.style.display !== 'none';
    inp.value = '80'; inp.dispatchEvent(new Event('input'));
    const texte = document.getElementById('v-pour').textContent, debit = f.inflow;
    const rayons = [];
    for (let s = 0; s < 24; s++) { S.advance(1, 1 / 30); rayons.push(P.radius); }
    const bord = f.edgeRadius, canaux = f.channels, top = B.stage.socleTop;
    const gouttes = f.drops.snapshot();
    const pres = (g) => canaux.some((c) => { const th = Math.atan2(g.x, g.z); return Math.abs(Math.atan2(Math.sin(th - c.theta), Math.cos(th - c.theta))) < 0.05; });
    const place = gouttes.every((g) => { const rr = Math.hypot(g.x, g.z); return rr >= 1.5 - 1e-9 && rr <= 1.56 && g.y >= 0 && g.y <= top + 1e-9; });
    const etat = {
      R: P.radius, bord, parti: f.overflow, canaux: canaux.length, force: Math.max(...canaux.map((c) => c.strength)),
      emises: f.drops.emitted, au_sol: f.drops.landed, presentes: gouttes.length, descente: gouttes.filter((g) => g.phase === 1).length,
      place, pres: gouttes.every(pres),
    };
    // Gros plan de l'arête, au canal : avec et sans les gouttes.
    const th = canaux[0]?.theta ?? 0, ex = 1.5 * Math.sin(th), ez = 1.5 * Math.cos(th);
    S.camera.position.set(ex + 0.45 * Math.sin(th) + 0.25 * Math.cos(th), 0.14, ez + 0.45 * Math.cos(th) - 0.25 * Math.sin(th));
    S.controls.target.set(ex, 0.02, ez); S.camera.lookAt(ex, 0.02, ez);
    const lire = async () => { for (let k = 0; k < 3; k++) S.render(); await q.onSubmittedWorkDone(); return atob((await window.__readCanvas()).b64); };
    const Y = (b, i) => 0.2126 * b.charCodeAt(i) + 0.7152 * b.charCodeAt(i + 1) + 0.0722 * b.charCodeAt(i + 2);
    const avec = await lire();
    f.drops.mesh.visible = false;
    const sans = await lire(), sans2 = await lire();
    f.drops.mesh.visible = true;
    let pixGouttes = 0, bruit = 0;
    for (let i = 0; i < avec.length; i += 4) {
      if (Math.abs(Y(avec, i) - Y(sans, i)) > 8) pixGouttes++;
      if (Math.abs(Y(sans2, i) - Y(sans, i)) > 8) bruit++;
    }
    // Arrosage coupé : séchage.
    inp.value = '0'; inp.dispatchEvent(new Event('input'));
    for (let s = 0; s < 6; s++) S.advance(10, 1 / 30);
    const apres = { R: P.radius, bord: f.edgeRadius, presentes: f.drops.active, attente: f.drops.pending, canaux: f.channels.length, debit: f.inflow };
    return { physique: true, r6, r6Attendu, visible, texte, debit, rayons, etat, pixGouttes, bruit, apres };
  });
  await browser.close();
  const e = r.etat ?? {};
  // Croissance : jusqu'au bord, le rayon croît à chaque seconde ; au bord, il suit le rayon de débordement (qui bouge de
  // quelques millimètres avec le centre de la flaque).
  const rayons = r.rayons ?? [], croissance = rayons.slice(0, rayons.findIndex((v) => v >= 0.97 * (e.bord ?? Infinity)) + 1);
  const ok = r.physique && Math.abs(r.r6 - r.r6Attendu) < 1e-9 && r.r6 < 0.17 && r.visible && r.texte === '80 coulures/s' && r.debit === 80
    && croissance.length >= 6 && croissance.every((v, k) => k === 0 || v > croissance[k - 1]) && Math.min(...r.rayons.slice(croissance.length)) > 1.3
    && e.R > 1.25 && Math.abs(e.R - e.bord) < 1e-9
    && e.parti > 0 && e.canaux >= 1 && e.force === 1 && e.emises > 0 && e.au_sol > 0 && e.descente > 0 && e.place && e.pres
    && r.pixGouttes >= 100 && r.bruit === 0
    && r.apres.presentes === 0 && r.apres.attente === 0 && r.apres.canaux === 0 && r.apres.R < r.apres.bord && r.apres.debit === 0;
  rec('T92', 'Débordement (Studio) : 6 coulures → mare de 0,15 m ; arrosage 80 coulures/s par le curseur → flaque sans plafond jusqu’au bord du socle (R > 1,25 m), eau qui passe l’arête par un canal, gouttes qui perlent, dévalent le flanc et s’étalent au sol près du canal, visibles en gros plan (≥ 100 px) ; arrosage coupé : gouttes et canal secs en 60 s, flaque revenue en deçà du bord',
    ok, { ...r, rayons: r.rayons?.map((v) => +v.toFixed(3)) });
}

// T79 — neutralité : terme de mousse vue de dessus présent mais à valeur neutre (amount 0) ≡ graphe sans ce terme, au bit près
// (même page, même méthode que T52). Puis le terme actif modifie l'image et sa remise à zéro redonne le neutre.
{
  const { browser, page } = await open({ w: 640, h: 360, qs: '?nots&noloop&c18' + (FXC_FALLBACK ? '&nossr' : ''), file: 'studio.html' });
  const r = await page.evaluate(async () => {
    const S = window.__studio, B = S.bs, q = S.renderer.backend.device.queue;
    // Sans TRAA (historique temporel) : chaque lecture ne dépend que de son état, donc comparable au bit près.
    B.image.configure({ ssr: false, traa: false, dof: false, bloom: false });
    await B.prepare();
    const lire = async () => { S.seek(15); for (let k = 0; k < 4; k++) S.render(); await q.onSubmittedWorkDone(); return atob((await window.__readCanvas()).b64); };
    const diff = (a, b) => { let n = 0; for (let i = 0; i < a.length; i++) if (a.charCodeAt(i) !== b.charCodeAt(i)) n++; return n; };
    // A : graphe sans le terme (page ?c18). B : terme présent, amount 0. Recompilation par le graphe seulement.
    // Les caustiques s'accumulent sur plusieurs frames (scheduler) : on les laisse converger avant la première lecture.
    // La caméra (amortissement de l'orbite) se stabilise sur quelques appels de seek : on les fait avant la lecture.
    for (let k = 0; k < 30; k++) S.seek(15);
    for (let k = 0; k < 40; k++) S.render();
    await q.onSubmittedWorkDone();
    const A = await lire();
    const A2 = await lire();
    B.glass.foamTopGraph = true;
    await S.renderer.compileAsync(S.scene, S.camera);
    B.glass.setMedium({ foamTopAmount: 0 });
    const Bv = await lire();
    const deuxFois = await lire();
    B.glass.setMedium({ foamTopAmount: 1, foamTopGain: 0 });
    const actif = await lire();
    B.glass.setMedium({ foamTopAmount: 0, foamTopGain: 1 });
    const retour = await lire();
    return { octetsAbsentDeuxFois: diff(A, A2), octetsAbsentVsNeutre: diff(A, Bv), octetsDeuxRendus: diff(Bv, deuxFois), octetsActifVsNeutre: diff(A, actif), octetsRetourVsAbsent: diff(A, retour), longueur: A.length };
  });
  await browser.close();
  rec('T79', 'Neutralité (C20) : terme de mousse vue de dessus présent à amount 0 ≡ graphe sans ce terme, au bit près (même page) ; deux rendus identiques ; terme actif modifie l’image ; retour au neutre ≡ absent',
    r.octetsAbsentVsNeutre === 0 && r.octetsDeuxRendus === 0 && r.octetsActifVsNeutre > 0 && r.octetsRetourVsAbsent === 0, r);
}

// S6 — balayage de la page Studio : chaque modèle de bouteille, chaque objet (listes lues dans la page : un objet ajouté
// est couvert sans toucher au test), et le décor « or ». Une seule page, rechargée à chaque scène. Par scène : 4 s
// simulées ; chaque tiroir et volet ouvert puis fermé ; givre allumé là où il existe (bouteilles, bières, canettes),
// caché ailleurs ; ambiances de lumière ; préréglages Rapide, Cinéma, Élevé ; mode appareil photo et mise au point au clic ;
// débouchage (bouteilles) ; image lue. Échec : erreur de page, image plate ou noire, givre proposé là où il ne doit pas.
{
  const { browser, page, logs } = await open({ w: 480, h: 270, qs: C20_BASE, file: 'studio.html' });
  const { modeles, objets } = await page.evaluate(() => ({ modeles: window.__studio.models, objets: window.__studio.objects.map((o) => [o.id, o.category]) }));
  const scenes = [...modeles.map((m) => [`&modele=${m}`, 'bouteilles']), ['&decor=or', 'bouteilles'], ...objets.map(([id, c]) => [`&objet=${id}`, c])];
  const parScene = [];
  for (const [extra, categorie] of scenes) {
    const n0 = logs.length;
    let r;
    try {
      await page.goto(`http://localhost:${process.env.PORT ?? 5173}/dist/studio.html${C20_BASE}${extra}`);
      await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 120000 });
      r = await page.evaluate(async (givreAttendu) => {
        const S = window.__studio, B = S.bs, q = () => S.renderer.backend.device.queue.onSubmittedWorkDone();
        const click = (id) => document.getElementById(id)?.click();
        S.advance(4, 1 / 30);
        let tiroirs = 0;
        for (const [b, d] of [['more', 'opts'], ['label-btn', 'label-opts'], ['cam-btn', 'cam-opts'], ['light-btn', 'light-opts'], ['engine-btn', 'engine']]) {
          if (document.getElementById(b).hidden) continue;
          click(b); S.render(); if (!document.getElementById(d).hidden) tiroirs++; click(b);
        }
        const sw = document.getElementById('t-frost');
        const givre = sw.closest('.ctl').style.display !== 'none';
        // Givre coupé à l'ouverture (FROST_DEFAULT, sans ?givre ni ?c18), parfums compris.
        const givreCoupe = S.state().frost === 0 && !sw.checked;
        if (givre) { sw.click(); S.advance(1, 1 / 30); }
        const givreOk = givre === givreAttendu && givreCoupe && (!givre || B.wet.params.frost > 0);
        for (const b of document.querySelectorAll('#p-mood button')) { b.click(); S.render(); }
        document.querySelector('#p-mood button').click();
        const presets = [...document.querySelectorAll('#gfx-quick .seg-btn')];
        for (const name of ['Rapide', 'Cinéma', 'Élevé']) { presets.find((b) => b.textContent === name).click(); await B.image.prepare(); S.advance(0.1); }
        click('o-cammode'); await B.image.prepare(); S.advance(0.3);
        const miseAuPoint = S.focusAt(0.5, 0.5) && S.focusPoint !== null;
        click('o-cammode'); await B.image.prepare();
        let mousse = null;
        if (!S.object) { S.pop(true); S.advance(2, 1 / 30); mousse = S.foam().emitted; S.recork(); }
        for (let k = 0; k < 6; k++) { S.render(); await q(); }
        const img = await window.__readCanvas(), bin = atob(img.b64);
        const cols = new Set(); let noirs = 0;
        for (let i = 0; i < bin.length; i += 4) {
          if (i % (4 * 97) === 0) cols.add(bin.slice(i, i + 3));
          if (bin.charCodeAt(i) + bin.charCodeAt(i + 1) + bin.charCodeAt(i + 2) === 0) noirs++;
        }
        return { tiroirs, givre, givreCoupe, givreOk, miseAuPoint, mousse, couleurs: cols.size, noirsPct: +(100 * noirs / (bin.length / 4)).toFixed(2) };
      // Interrupteur du givre partout sauf sur les objets du lab (parfums : présent, coupé à l'ouverture ; main.ts).
      }, categorie !== 'objets');
    } catch (e) { r = { plantage: String(e.message ?? e).slice(0, 200) }; }
    const erreurs = logs.slice(n0).filter((l) => /pageerror|\[error\]/.test(l));
    const ok = !r.plantage && erreurs.length === 0 && r.tiroirs >= 4 && r.givreOk && r.miseAuPoint && (r.mousse === null || r.mousse > 0)
      && r.couleurs > 50 && r.noirsPct < 5;
    parScene.push({ scene: extra.slice(1), ok, ...r, ...(erreurs.length ? { erreurs: erreurs.slice(0, 2) } : {}) });
  }
  await browser.close();
  const rates = parScene.filter((s) => !s.ok);
  rec('S6', `Balayage Studio : ${parScene.length} scènes (tous les modèles et objets, décor or) ; simulation, tiroirs et volets, givre partout sauf sur les objets du lab (coupé à l’ouverture), ambiances, préréglages, mode appareil photo, débouchage : aucune erreur, image ni plate ni noire`,
    rates.length === 0 && parScene.length >= 20, rates.length ? { echecs: rates, scenes: parScene.length } : { scenes: parScene.length, detail: parScene.map((s) => `${s.scene}:${s.couleurs}`) });
}

// S7 — repli des réflexions d'écran : page sans ?nossr. Sous FXC (shader SSR refusé), la page coupe l'étage au premier
// refus, puis plus aucune erreur et une image non plate. Ailleurs (DXC), le SSR compile : l'étage reste actif, sans erreur.
{
  const { browser, page, logs } = await open({ w: 480, h: 270, qs: '?nots&noloop', file: 'studio.html' });
  const avant = await page.evaluate(async () => {
    const S = window.__studio, q = () => S.renderer.backend.device.queue.onSubmittedWorkDone();
    for (let k = 0; k < 10; k++) { S.advance(0.1); await q(); await new Promise((res) => setTimeout(res, 50)); }
    await S.bs.image.prepare();
    return { ssr: S.bs.image.currentFlags.ssr };
  });
  const n0 = logs.length;
  const apres = await page.evaluate(async () => {
    const S = window.__studio;
    for (let k = 0; k < 10; k++) { S.render(); await S.renderer.backend.device.queue.onSubmittedWorkDone(); }
    const img = await window.__readCanvas(), bin = atob(img.b64);
    const cols = new Set(); for (let i = 0; i < bin.length; i += 4 * 97) cols.add(bin.slice(i, i + 3));
    return { couleurs: cols.size };
  });
  await browser.close();
  const nouvelles = logs.slice(n0).filter((l) => /pageerror|\[error\]/.test(l)).length;
  const repli = logs.some((l) => /Réflexions d’écran coupées/.test(l));
  const ok = nouvelles === 0 && apres.couleurs > 50 && (FXC_FALLBACK ? repli && !avant.ssr : avant.ssr && !repli);
  rec('S7', 'Repli des réflexions d’écran : sous FXC, l’étage est coupé au premier refus du shader, puis aucune erreur ; ailleurs, il reste actif sans erreur ; image non plate',
    ok, { fxc: FXC_FALLBACK, ssrApresChargement: avant.ssr, avertissementRepli: repli, erreursApres: nouvelles, couleurs: apres.couleurs });
}

// ------------------------------------------------------------------ Typographie en cartes volantes (C19)
// Tests T70–T75 et lint T42b : tools/tests-type.mjs (pages dist/type.html, comparaisons dans la même page).
await runTypeTests((id, name, pass, detail) => rec(id, name, pass, detail));

// ------------------------------------------------------------------ Parcours de changement d'état (audit du 2026-11-01)
// Tests E1–E10 : tools/tests-etats.mjs (serveur, pipeline, ordonnanceur, Mutracer, import d'étiquette, destruction).
const stateLogs = await runStateTests((id, name, pass, detail) => rec(id, name, pass, detail));

// Verdict : les erreurs de toutes les pages comptent (pageLogs : chaque page de open()), sauf celles qu'un test provoque
// et vérifie lui-même (S7 sous FXC : refus du shader SSR avant le repli).
const EXPECTED = FXC_FALLBACK ? /FXC compile failed|SSRNode/ : null;
const pageErrors = [...pageLogs.flat(), ...stateLogs].filter((l) => /pageerror|\[error\]/.test(l) && !EXPECTED?.test(l));
fs.writeFileSync('shots/test-results.json', JSON.stringify({ results, pageErrors }, null, 2));
console.log(`\n${results.filter((r) => r.pass).length}/${results.length} PASS`);
if (results.some((r) => !r.pass) || pageErrors.length) process.exitCode = 1;
if (pageErrors.length) console.log(`Erreurs page (${pageErrors.length}, la suite échoue) :\n` + pageErrors.join('\n'));
await browser.close();
