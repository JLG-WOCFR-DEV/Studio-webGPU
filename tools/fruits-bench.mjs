// Banc chiffré des fruits : chaque scène rendue en temps réel puis par Mutracer (référence, OpenPBR, marche aléatoire),
// même caméra, même tone mapping (ACES, le seul commun aux deux moteurs), et l'écart mesuré.
// Usage : node tools/build-fruits.mjs && node tools/fruits-bench.mjs [scène…]
// Variables : SPP (256), W (912), H (528 : tailles que Mutracer garde telles quelles), PORT (5382). Sorties : shots/fruits/bench/<scène>-rt.png, -pt.png, report.md.
// Le lancer de rayons garde son bruit à SPP échantillons : un PSNR bas peut venir de lui ; la luminance moyenne et les
// rapports par canal, eux, n'en dépendent presque pas (bruit de moyenne nulle).
// Mesures sur les fruits seulement : un troisième rendu (fruits seuls sur fond noir, sans planche ni décor) donne le
// masque ; le fond (gris en temps réel, noir dans Mutracer) et la planche ne pèsent pas. Profondeur de champ coupée
// (absente du lancer de rayons).
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { decodePNG } from './fruits-compare.mjs';

const SCENES = process.argv.slice(2).length ? process.argv.slice(2) : ['fruit-raisin-blanc', 'fruit-raisin-noir', 'fruit-raisin-rose', 'fruit-framboises',
  'fruit-groseilles', 'fruit-agrumes', 'fruit-physalis', 'fruit-maquereau', 'fruit-scans'];
const SPP = process.env.SPP ?? '256', W = process.env.W ?? '912', H = process.env.H ?? '528', PORT = process.env.PORT ?? '5382';
const OUT = 'shots/fruits/bench';
fs.mkdirSync(OUT, { recursive: true });

const NO_DOF = 'const I = S.bs.image; I.configure({ ...I.currentFlags, dof: false, lens: false });';
// Fruits seuls : tout maillage hors des fruits caché (planche comprise), fond noir, éclairage inchangé.
const ONLY_FRUITS = `${NO_DOF} const F = S.bs.object.fruit, keep = new Set(); F.group.traverse((o) => { if (o.isMesh && o.name !== 'planche') keep.add(o); });
  S.scene.traverse((o) => { if (o.isMesh && !keep.has(o)) o.visible = false; }); S.scene.background = null; S.renderer.setClearColor(0x000000, 1);`;
const shot = (scene, file, pt, evalCode = NO_DOF) => {
  const env = { ...process.env, W, H, PORT, EVAL: evalCode, ...(pt ? { SHOTS_PT: SPP } : {}) };
  if (!pt) delete env.SHOTS_PT;
  const r = spawnSync(process.execPath, ['tools/fruits-shot.mjs', scene, file, 'tm=aces'], { env, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${scene} ${pt ? 'Mutracer' : 'temps réel'} : ${r.stdout}\n${r.stderr}`);
};
const lum = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

const rows = [];
for (const scene of SCENES) {
  const rt = `${OUT}/${scene}-rt.png`, pt = `${OUT}/${scene}-pt.png`, mk = `${OUT}/${scene}-masque.png`;
  const t0 = Date.now();
  shot(scene, rt, false);
  shot(scene, mk, false, ONLY_FRUITS);
  shot(scene, pt, true);
  const a = decodePNG(fs.readFileSync(rt)), b = decodePNG(fs.readFileSync(pt)), m = decodePNG(fs.readFileSync(mk));
  // Mutracer peut arrondir sa taille : comparaison sur la zone centrale commune.
  const w = Math.min(a.w, b.w), h = Math.min(a.h, b.h), ax = (a.w - w) >> 1, ay = (a.h - h) >> 1, bx = (b.w - w) >> 1, by = (b.h - h) >> 1;
  let se = 0, la = 0, lb = 0, n = 0;
  const ca = [0, 0, 0], cb = [0, 0, 0];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = ((y + ay) * a.w + x + ax) * a.bpp, q = ((y + by) * b.w + x + bx) * b.bpp, k = ((y + ay) * m.w + x + ax) * m.bpp;
    if (lum(m.px[k], m.px[k + 1], m.px[k + 2]) < 6) continue;
    for (let c = 0; c < 3; c++) { const d = a.px[p + c] - b.px[q + c]; se += d * d; ca[c] += a.px[p + c]; cb[c] += b.px[q + c]; }
    la += lum(a.px[p], a.px[p + 1], a.px[p + 2]); lb += lum(b.px[q], b.px[q + 1], b.px[q + 2]); n++;
  }
  const psnr = 10 * Math.log10(255 ** 2 / (se / (n * 3)));
  const row = {
    scene, cover: +(n / (w * h)).toFixed(3), psnr: +psnr.toFixed(2), lumRT: +(la / n).toFixed(1), lumPT: +(lb / n).toFixed(1), ratio: +((la / lb) || 0).toFixed(3),
    rgb: ca.map((v, c) => +((v / (cb[c] || 1))).toFixed(3)), seconds: Math.round((Date.now() - t0) / 1000),
  };
  rows.push(row);
  console.log(JSON.stringify(row));
}
const md = [
  `# Banc des fruits : temps réel contre Mutracer (${SPP} spp, ${W}×${H}, ACES, pixels des fruits seulement)`, '',
  '| Scène | Part de l’image | PSNR (dB) | Luminance temps réel | Luminance Mutracer | Rapport | Rapports R, V, B |', '|---|---|---|---|---|---|---|',
  ...rows.map((r) => `| ${r.scene} | ${r.cover} | ${r.psnr} | ${r.lumRT} | ${r.lumPT} | ${r.ratio} | ${r.rgb.join(', ')} |`), '',
  'Rapport : luminance moyenne du temps réel ÷ celle de Mutracer (1 = même énergie). Mesuré le ' + new Date().toISOString().slice(0, 10) + '.',
].join('\n');
fs.writeFileSync(`${OUT}/report.md`, md + '\n');
console.log(`\n${md}`);
