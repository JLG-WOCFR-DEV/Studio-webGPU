import { open, FXC_FALLBACK } from './harness.mjs';
const C20_BASE = '?nots&noloop' + (FXC_FALLBACK ? '&nossr' : '');
const C20_QS = C20_BASE + '&givre=0.4';

// T78 — flaque : mare compacte au ménisque bombé dont le reflet est net (reprise de la flaque par Claude après C20).
// Le reflet net du socle vient de son vernis (clearcoat) ; avec `coatNormal`, le vernis suit la pente de l'eau et le
// ménisque comme les gouttelettes accrochent les boîtes. Gros plan bas sur le pied, volume 6 dans les deux pages
// (réglages C18 `&c18` contre réglages courants). Mesures : rayon nominal, et pixels « reflet net local » (Y dépasse de 40
// la moyenne de son voisinage 9 × 9) dans la bande du pied. Neutralité des options par défaut : T56 et T56b (lab).
export async function runPuddleTest(rec, openPage = open) {
  const mesure = async (extra) => {
    const { browser, page } = await openPage({ w: 800, h: 450, qs: C20_QS + extra, file: 'studio.html' });
    const r = await page.evaluate(async () => {
      const S = window.__studio, B = S.bs, q = S.renderer.backend.device.queue;
      // La flaque seule : sans le reflet de la bouteille par le socle (coatSSR, mesuré par T80).
      B.image.configure({ ssr: !location.search.includes('nossr'), traa: true, dof: true, bloom: true, coatSSR: false });
      await B.image.prepare();
      S.seek(20.6); B.stage.puddle.setVolume(6);
      S.camera.position.set(0.62, 0.2, 0.62); S.controls.target.set(0, 0.12, 0); S.camera.lookAt(0, 0.12, 0);
      B.image.dofFocus.value = S.camera.position.distanceTo(S.controls.target);
      for (let k = 0; k < 8; k++) { S.render(); await q.onSubmittedWorkDone(); await new Promise((res) => setTimeout(res, 30)); }
      const im = await window.__readCanvas(); const b = atob(im.b64); const W = im.w, H = im.h;
      const Y = new Float32Array(W * H);
      for (let i = 0; i < W * H; i++) Y[i] = 0.2126 * b.charCodeAt(i * 4) + 0.7152 * b.charCodeAt(i * 4 + 1) + 0.0722 * b.charCodeAt(i * 4 + 2);
      let nets = 0; const R = 4;
      for (let y = Math.floor(H * 0.6); y < Math.floor(H * 0.95); y++) for (let x = Math.floor(W * 0.2); x < Math.floor(W * 0.8); x++) {
        let s2 = 0, c = 0;
        for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) { s2 += Y[(y + dy) * W + x + dx]; c++; }
        if (Y[y * W + x] - s2 / c > 40) nets++;
      }
      return { rayon: +B.stage.puddle.radius.toFixed(4), refletsNets: nets };
    });
    await browser.close();
    return r;
  };
  const avant = await mesure('&c18');
  const apres = await mesure('');
  const ok = apres.rayon <= 0.7 * avant.rayon && apres.refletsNets >= 1.4 * avant.refletsNets;
  rec('T78', 'Flaque : mare compacte (rayon ≤ 70 % des réglages C18 à volume égal) au ménisque dont le reflet est net (reflets nets locaux ≥ × 1,4 dans la bande du pied)',
    ok, { avant, apres });
}

