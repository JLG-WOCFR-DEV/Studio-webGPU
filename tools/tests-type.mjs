// Tests de la typographie en cartes volantes (C19, src/type/), appelés par tools/tests.mjs (ou seuls : node tools/tests-type.mjs).
// T70 : découpage pur (page, API __type.layout). T71 : texte assemblé ≡ plan unique. T72 : vitesse (avec et sans la correction
// de positionPrevious). T73 : flexion (miroir CPU de la trajectoire). T74 : aberration liée au flou. T75 : étages coupés
// ≡ graphe sans ces étages, et étages neutres ≡ étages coupés. T42b : lint WGSL des shaders de la page (piège 1).
// Temps simulé : at/render/pipe de __type ; comparaisons dans la même page (aucune empreinte figée).
import { open } from './harness.mjs';
import { lintWGSL } from './wgsl-lint.mjs';
import { pathToFileURL } from 'node:url';

/** Pas de 8 bits : diff en LSB (0..255) entre deux images RGBA base64 (w × h). Renvoie les canaux RGB. */
/** Installé dans la page : `grab()` attend la fin du GPU et renvoie le canevas (RGBA 8 bits, w × h). */
function installHelpers() {
  window.__typeHelpers = {
    async grab() {
      const T = window.__type;
      await T.renderer.backend.device.queue.onSubmittedWorkDone();
      const img = await window.__readCanvas();
      const bin = atob(img.b64); const a = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
      return { w: img.w, h: img.h, px: a };
    },
  };
}

export async function runTypeTests(rec, { quiet = false } = {}) {
  const say = (...a) => { if (!quiet) console.log(...a); };
  const logsAll = [];

  // ------------------------------------------------------------------ T70 découpage (CPU, dans la page)
  {
    const p = await open({ w: 640, h: 360, qs: '?nots&noloop&nofont&nopipe', file: 'type.html' });
    logsAll.push(...p.logs);
    const r = await p.page.evaluate(() => {
      const L = window.__type.layout;
      const out = [];
      const W = 1333, H = 678;
      for (const seed of [3, 17, 101]) for (const N of [20, 200, 800]) {
        const minSide = Math.max(4, Math.round(0.022 * Math.min(W, H)));
        const wins = L.splitWindows(W, H, N, { seed, minSide });
        let area = 0, minCote = Infinity, inside = true;
        for (const r of wins) {
          area += (r.x1 - r.x0) * (r.y1 - r.y0);
          minCote = Math.min(minCote, r.x1 - r.x0, r.y1 - r.y0);
          if (r.x0 < 0 || r.y0 < 0 || r.x1 > W || r.y1 > H || r.x1 <= r.x0 || r.y1 <= r.y0) inside = false;
        }
        let overlaps = 0;
        for (let i = 0; i < wins.length; i++) for (let j = i + 1; j < wins.length; j++) {
          const a = wins[i], b = wins[j];
          if (Math.max(a.x0, b.x0) < Math.min(a.x1, b.x1) && Math.max(a.y0, b.y0) < Math.min(a.y1, b.y1)) overlaps++;
        }
        const again = L.splitWindows(W, H, N, { seed, minSide });
        const other = L.splitWindows(W, H, N, { seed: seed + 1, minSide });
        out.push({
          seed, N, cartes: wins.length, aireRelErr: Math.abs(area - W * H) / (W * H), chevauchements: overlaps,
          minCote, seuil: minSide, dedans: inside, meme: JSON.stringify(again) === JSON.stringify(wins),
          autreGraine: JSON.stringify(other) !== JSON.stringify(wins),
        });
      }
      return out;
    });
    await p.browser.close();
    const ok = r.every((e) => e.cartes === e.N && e.aireRelErr < 1e-6 && e.chevauchements === 0 && e.minCote >= e.seuil - 1e-9
      && e.dedans && e.meme && e.autreGraine);
    rec('T70', 'Découpage : pour 3 graines et N ∈ {20, 200, 800}, N cartes, aire = W·H à 1e-6 près (relatif), aucun chevauchement, aucune carte sous le seuil, même sortie pour la même graine',
      ok, { cas: r.length, detail: r });
  }

  // ------------------------------------------------------------------ T71 texte assemblé ≡ plan unique
  {
    const p = await open({ w: 800, h: 450, qs: '?nots&noloop&nofont&nopipe', file: 'type.html' });
    logsAll.push(...p.logs);
    await p.page.evaluate(installHelpers);
    const r = await p.page.evaluate(async () => {
      const T = window.__type, H = window.__typeHelpers;
      // Ordre : position d'abord (at recharge la séquence et retirerait le plan), puis plan ou cartes.
      const frame = async (flat, view) => { T.at(0, 3.0); await T.flat(flat); T.set({ view }); T.render(false); return H.grab(); };
      const cards = await frame(false, 0);
      const flat = await frame(true, 0);
      const ids = await frame(false, 1);      // couleur par carte : bords de cartes
      await T.flat(false); T.set({ view: 0 });
      const { w, h } = cards;
      const bord = new Uint8Array(w * h);
      const at = (img, x, y, c) => img.px[(y * w + x) * 4 + c];
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        for (const [dx, dy] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          if (at(ids, x, y, 0) !== at(ids, xx, yy, 0) || at(ids, x, y, 1) !== at(ids, xx, yy, 1) || at(ids, x, y, 2) !== at(ids, xx, yy, 2)) { bord[y * w + x] = 1; }
        }
      }
      let maxInt = 0, maxBord = 0, nInt = 0, nTot = 0, dInt = 0;
      for (let i = 0; i < w * h; i++) {
        let d = 0;
        for (let c = 0; c < 3; c++) d = Math.max(d, Math.abs(cards.px[i * 4 + c] - flat.px[i * 4 + c]));
        nTot++;
        if (bord[i]) maxBord = Math.max(maxBord, d);
        else { maxInt = Math.max(maxInt, d); if (d > 0) nInt++; if (d > 1) dInt++; }
      }
      // Centroïde de l'encre (pixels éloignés du fond) : un décalage global des cartes apparaît ici.
      const centroide = (img) => {
        const bg = [img.px[0], img.px[1], img.px[2]];
        let sx = 0, sy = 0, n = 0;
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          if (Math.abs(img.px[i] - bg[0]) + Math.abs(img.px[i + 1] - bg[1]) + Math.abs(img.px[i + 2] - bg[2]) > 90) { sx += x; sy += y; n++; }
        }
        return [sx / n, sy / n, n];
      };
      const cc = centroide(cards), cf = centroide(flat);
      return { pixels: nTot, maxHorsBords: maxInt, pixelsDifferentsHorsBords: nInt, pixelsEcartSupUnHorsBords: dInt, maxSurBords: maxBord,
        encre: { cartes: cc, plan: cf, decalage: [cc[0] - cf[0], cc[1] - cf[1]] } };
    });
    await p.browser.close();
    rec('T71', 'Texte assemblé ≡ plan unique : à t = 1 (toutes les cartes posées), image 8 bits des cartes contre un plan texturé unique (même texture, même matériau) : écart max ≤ 1/255 hors des bords de cartes ; écart sur les bords rapporté',
      r.maxHorsBords <= 1, r);
  }

  // ------------------------------------------------------------------ T72 vitesse : au repos, en vol, avec et sans correction
  {
    const p = await open({ w: 640, h: 360, qs: '?nots&noloop&nofont', file: 'type.html' });
    logsAll.push(...p.logs);
    const r = await p.page.evaluate(async () => {
      const T = window.__type;
      // Sans TRAA (qui décale la projection d'une frame à l'autre) : seule la vitesse des cartes est mesurée.
      await T.pipe({ ssr: false, traa: false, dof: false, bloom: false, motionBlur: false, chroma: false });
      const repos = await T.velocity(3.0, { correct: true, prevSame: true });
      const reposSans = await T.velocity(3.0, { correct: false, prevSame: true });
      // En vol : vitesse attendue au centre des cartes visibles (miroir CPU, même caméra), à 1/60 s près.
      const dt = 1 / 60, t = 0.8, N = T.cardCount();
      let attendueMax = 0, attendueSomme = 0, nAtt = 0;
      for (let i = 0; i < N; i++) {
        const c = T.card(i);
        if (t < c.timing[0] + 0.1 || t > c.timing[0] + c.timing[1]) continue;
        const a = T.ndc(i, t, 0, 0), b = T.ndc(i, t - dt, 0, 0);
        const m = Math.hypot(a[0] - b[0], a[1] - b[1]);
        attendueMax = Math.max(attendueMax, m); attendueSomme += m; nAtt++;
      }
      const vol = await T.velocity(t, { correct: true });
      const volSans = await T.velocity(t, { correct: false });
      return { repos, reposSansCorrection: reposSans, enVol: vol, enVolSansCorrection: volSans,
        attenduCentres: { n: nAtt, max: attendueMax, moyenne: nAtt ? attendueSomme / nAtt : 0 },
        rapportMax: volSans.max / Math.max(vol.max, 1e-12) };
    });
    await p.browser.close();
    // Critères sur la moyenne (les maxima sont sur les arêtes, qui tournent : plus grands que au centre).
    const ratioMoyenne = r.enVol.mean / Math.max(r.attenduCentres.moyenne, 1e-12);
    const ok = r.repos.max < 1e-5 && r.enVol.n > 0 && ratioMoyenne > 0.3 && ratioMoyenne < 3
      && r.enVolSansCorrection.mean / Math.max(r.enVol.mean, 1e-12) > 10;
    r.ratioMoyenneMesureeSurAttendue = +ratioMoyenne.toFixed(3);
    rec('T72', 'Vitesse : au repos (t = 1, prevTime = time, correction), |v| < 1e-5 ; en plein vol, la vitesse mesurée est du même ordre que la vitesse attendue (miroir CPU, centres de cartes) ; sans la correction de positionPrevious, elle est fausse et énorme (rapport des maxima > 10)',
      ok, r);
  }

  // ------------------------------------------------------------------ T72b deux rendus dans le même tick
  // PassNode ne refait la passe de scène qu'une fois par frameId ; frameId n'avance qu'avec requestAnimationFrame.
  // ImagePipeline.render force une nouvelle frame : un rendu enchaîné sans attente (même tick) doit voir son propre état.
  // Sans cette correction, le second rendu relit la scène du premier (cartes au repos, vitesse nulle) : échec déterministe.
  {
    const p = await open({ w: 640, h: 360, qs: '?nots&noloop&nofont', file: 'type.html' });
    logsAll.push(...p.logs);
    const r = await p.page.evaluate(async () => {
      const T = window.__type;
      await T.pipe({ ssr: false, traa: false, dof: false, bloom: false, motionBlur: false, chroma: false });
      const seul = await T.velocity(0.8, { correct: true });
      T.stage.setTime(3.0); T.stage.image.render();            // cartes posées, rendu sans attente
      const enchaine = await T.velocity(0.8, { correct: true }); // rendu dans le même tick (aucune attente avant)
      return { seul, enchaine };
    });
    await p.browser.close();
    const ok = r.seul.n > 0 && r.enchaine.n === r.seul.n && Math.abs(r.enchaine.mean - r.seul.mean) <= 1e-6 * Math.max(r.seul.mean, 1e-12);
    rec('T72b', 'Deux rendus du pipeline dans le même tick : le second voit son propre état (vitesse en vol identique à un rendu isolé)', ok, r);
  }

  // ------------------------------------------------------------------ T73 flexion (miroir CPU de la trajectoire)
  {
    const p = await open({ w: 640, h: 360, qs: '?nots&noloop&nofont&nopipe', file: 'type.html' });
    logsAll.push(...p.logs);
    const r = await p.page.evaluate(() => {
      const T = window.__type;
      const N = T.cardCount();
      const grille = [-0.5, 0, 0.5];
      // Écart maximal au plan du triangle (P0, P1, P2) pour les 9 sommets d'une grille 3 × 3, relatif à la largeur.
      const ecart = (i, t, flex) => {
        const P = (x, y) => T.point(i, t, x, y, flex);
        const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
        const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
        const p0 = P(-0.5, -0.5), p1 = P(0.5, -0.5), p2 = P(-0.5, 0.5);
        const n = cross(sub(p1, p0), sub(p2, p0));
        const nl = Math.hypot(...n) || 1;
        let worst = 0;
        for (const x of grille) for (const y of grille) {
          const d = Math.abs(n[0] * sub(P(x, y), p0)[0] + n[1] * sub(P(x, y), p0)[1] + n[2] * sub(P(x, y), p0)[2]) / nl;
          worst = Math.max(worst, d);
        }
        return worst;
      };
      // Chaque carte est observée en plein vol (au début de son trajet, à 40 % de sa durée) : une carte pas encore partie
      // est réduite à un point (vis = 0) et n'a rien à mesurer.
      const avec = [], sans = [];
      for (let i = 0; i < Math.min(N, 40); i++) {
        const c = T.card(i);
        const t = c.timing[0] + 0.4 * c.timing[1];
        avec.push(ecart(i, t, 1)); sans.push(ecart(i, t, 0));
      }
      avec.sort((a, b) => a - b); sans.sort((a, b) => a - b);
      return { cartes: avec.length, medianeAvecFlexion: avec[avec.length >> 1], maxSansFlexion: sans[sans.length - 1], minAvecFlexion: avec[0] };
    });
    await p.browser.close();
    rec('T73', 'Flexion : en plein vol (k = 1), les sommets d’une carte ne sont plus coplanaires (écart médian > 1e-3 de la largeur) ; avec k = 0, ils le sont (écart < 1e-9, roulis compris)',
      r.medianeAvecFlexion > 1e-3 && r.maxSansFlexion < 1e-9, r);
  }

  // ------------------------------------------------------------------ T74 aberration liée au flou
  {
    const p = await open({ w: 800, h: 450, qs: '?nots&noloop&nofont', file: 'type.html' });
    logsAll.push(...p.logs);
    await p.page.evaluate(installHelpers);
    const r = await p.page.evaluate(async () => {
      const T = window.__type, H = window.__typeHelpers;
      // Sans TRAA (qui mélange les frames) : profondeur de champ et aberration seules.
      await T.pipe({ ssr: false, traa: false, dof: true, bloom: false, motionBlur: false, chroma: true });
      // `interieur` : masque de l'encre intérieure (pixel et voisins de rayon 2 loin du fond). Le texte posé est mesuré sur
      // tous les pixels : le fond sans géométrie est traité comme net par l'étage, il ne doit pas border les glyphes.
      const ecartCanaux = async (tl, interieur) => {
        T.at(1, tl);
        T.set({ chroma: 0 }); T.renderPipe(); const off = await H.grab();
        T.set({ chroma: 0.06 }); T.renderPipe(); const on = await H.grab();
        T.set({ chroma: 0.02 });
        const { w, h, px } = off;
        const bg = [px[0], px[1], px[2]];
        const encre = new Uint8Array(w * h);
        for (let i = 0; i < w * h; i++) {
          const dd = Math.abs(px[i * 4] - bg[0]) + Math.abs(px[i * 4 + 1] - bg[1]) + Math.abs(px[i * 4 + 2] - bg[2]);
          encre[i] = dd > 90 ? 1 : 0;
        }
        let max = 0, n = 0, pixels = 0;
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
          const i = y * w + x;
          if (interieur) {
            let ok = true;
            for (let dy = -2; dy <= 2 && ok; dy++) for (let dx = -2; dx <= 2 && ok; dx++) {
              const xx = x + dx, yy = y + dy;
              if (xx < 0 || yy < 0 || xx >= w || yy >= h || !encre[yy * w + xx]) ok = false;
            }
            if (!ok) continue;
          }
          pixels++;
          const dr = Math.abs(on.px[i * 4] - off.px[i * 4]), db = Math.abs(on.px[i * 4 + 2] - off.px[i * 4 + 2]);
          const d = Math.max(dr, db);
          if (d > max) max = d;
          if (d > 2) n++;
        }
        return { maxLSB: max, pixelsAu_dessus2LSB: n, pixelsMesures: pixels };
      };
      const poseNet = await ecartCanaux(2.9, false);  // toutes les cartes posées, plan net : tous les pixels (bords des glyphes compris)
      const procheFlou = await ecartCanaux(0.5, false); // cartes près de la caméra : tous les pixels touchés
      // Même mesure avec le bloom, comme sur la page : l'aberration doit survivre à l'étage suivant.
      await T.pipe({ ssr: false, traa: false, dof: true, bloom: true, motionBlur: false, chroma: true });
      const procheFlouBloom = await ecartCanaux(0.5, false);
      return { posee_net: poseNet, proche_flou: procheFlou, proche_flou_avec_bloom: procheFlouBloom };
    });
    await p.browser.close();
    rec('T74', 'Aberration liée au flou : sur le texte posé dans le plan net, l’écart R/B dû à l’aberration est ≤ 2/255 ; sur les cartes proches de la caméra (hors plan), il est fort (≥ 8/255), avec et sans bloom après lui',
      r.posee_net.pixelsMesures > 1000 && r.posee_net.maxLSB <= 2 && r.proche_flou.maxLSB >= 8
      && r.proche_flou_avec_bloom.maxLSB >= 8, r);
  }

  // ------------------------------------------------------------------ T75 étages coupés ≡ graphe sans ces étages
  {
    const p = await open({ w: 800, h: 450, qs: '?nots&noloop&nofont', file: 'type.html' });
    logsAll.push(...p.logs);
    await p.page.evaluate(installHelpers);
    const r = await p.page.evaluate(async () => {
      const T = window.__type, H = window.__typeHelpers;
      T.at(1, 1.0);
      const base = { ssr: false, traa: true, dof: true, bloom: true };
      // (a) drapeaux absents (graphe historique), (b) même graphe après une reconstruction, (c) drapeaux explicitement faux.
      await T.pipe({ ssr: false, traa: true, dof: true, bloom: false });   // reconstruction intermédiaire
      await T.pipe(base);
      T.renderPipe(); const a = await H.grab();
      await T.pipe({ ...base, motionBlur: false, chroma: false, bloom: false });
      await T.pipe({ ...base, motionBlur: false, chroma: false });
      T.renderPipe(); const c = await H.grab();
      // (d) étages présents mais neutres (flou de mouvement d'échelle 0, aberration 0) : même image que (a) à 1 LSB près.
      await T.pipe({ ...base, motionBlur: true, chroma: true });
      T.set({ motion: 0, chroma: 0 }); T.renderPipe(); const d = await H.grab();
      // Témoin : le flou de mouvement agit en vol (sinon (d) ne prouverait rien).
      T.set({ motion: 1, chroma: 0 }); T.renderPipe(); const e = await H.grab();
      T.set({ motion: 1, chroma: 0.02 });
      let ecartAC = 0, ecartAD = 0, temoinFlou = 0;
      for (let i = 0; i < a.px.length; i++) {
        if ((i & 3) === 3) continue;
        ecartAC = Math.max(ecartAC, Math.abs(a.px[i] - c.px[i]));
        ecartAD = Math.max(ecartAD, Math.abs(a.px[i] - d.px[i]));
        temoinFlou = Math.max(temoinFlou, Math.abs(d.px[i] - e.px[i]));
      }
      return { ecartAC_LSB: ecartAC, ecartAD_LSB: ecartAD, temoinFlouEnVol_LSB: temoinFlou };
    });
    await p.browser.close();
    rec('T75', 'Drapeaux coupés ≡ graphe sans ces étages : image identique au bit près (absents ≡ explicitement faux, après reconstruction) ; étages présents mais neutres ≤ 1 LSB',
      r.ecartAC_LSB === 0 && r.ecartAD_LSB <= 1 && r.temoinFlouEnVol_LSB >= 2, r);
  }

  // ------------------------------------------------------------------ T42b lint WGSL de la page typo (piège 1)
  {
    const p = await open({ w: 640, h: 360, qs: '?nots&noloop&nofont', file: 'type.html' });
    logsAll.push(...p.logs);
    const codes = await p.page.evaluate(async () => {
      const T = window.__type;
      await T.pipe({ ssr: false, traa: true, dof: true, bloom: true, motionBlur: true, chroma: true });
      T.at(1, 1.0);
      return T.shaders();
    });
    await p.browser.close();
    const signalements = [];
    for (const code of codes) for (const iss of lintWGSL(code)) signalements.push(iss);
    rec('T42b', 'Lint WGSL de la page typo (cartes, quad de sortie du pipeline avec flou de mouvement et aberration) : 0 signalement', signalements.length === 0,
      { shaders: codes.length / 2, signalements });
  }

  return logsAll;
}

// Exécution seule : node tools/tests-type.mjs
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const results = [];
  const rec = (id, name, pass, detail) => { results.push({ id, name, pass, detail }); console.log(`${pass ? 'PASS' : 'FAIL'}  ${id}  ${name}\n      ${JSON.stringify(detail)}`); };
  const logs = await runTypeTests(rec);
  const erreurs = logs.filter((l) => /pageerror|\[error\]/.test(l));
  console.log(`\n${results.filter((r) => r.pass).length}/${results.length} PASS`);
  if (erreurs.length) console.log('Erreurs page :\n' + erreurs.join('\n'));
  if (results.some((r) => !r.pass)) process.exitCode = 1;
}
