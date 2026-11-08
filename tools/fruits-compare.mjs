// Planche de comparaison de deux captures (avant/après, temps réel/lancer de rayons) : côte à côte, plus l'écart.
// Usage : node tools/fruits-compare.mjs gauche.png droite.png sortie.png
import fs from 'node:fs';
import zlib from 'node:zlib';
import { writePNG } from './harness.mjs';

/** PNG 8 bits RGB ou RGBA, sans entrelacement (ceux du harnais). */
export function decodePNG(buf) {
  let p = 8, w = 0, h = 0, bpp = 4;
  const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), type = buf.toString('latin1', p + 4, p + 8), data = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); const ct = data[9]; bpp = ct === 6 ? 4 : ct === 2 ? 3 : 0; if (data[8] !== 8 || !bpp) throw new Error(`PNG non géré : ${data[8]} bits, type ${ct}`); }
    else if (type === 'IDAT') idat.push(data);
    p += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat)), stride = w * bpp, px = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[dst + x - bpp] : 0, b = y ? px[dst + x - stride] : 0, c = x >= bpp && y ? px[dst + x - stride - bpp] : 0;
      const v = raw[src + x];
      let r;
      if (f === 0) r = v; else if (f === 1) r = v + a; else if (f === 2) r = v + b; else if (f === 3) r = v + ((a + b) >> 1);
      else { const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c); r = v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); }
      px[dst + x] = r & 255;
    }
  }
  return { w, h, bpp, px };
}

if (process.argv[1]?.endsWith('fruits-compare.mjs')) {
  const [l, r, out] = process.argv.slice(2);
  const A = decodePNG(fs.readFileSync(l)), B = decodePNG(fs.readFileSync(r));
  if (A.w !== B.w || A.h !== B.h) throw new Error('tailles différentes');
  const W = A.w * 3, H = A.h, img = new Uint8Array(W * H * 4);
  let changed = 0, sum = 0, se = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < A.w; x++) {
    const i = (y * A.w + x), a = i * A.bpp, b = i * B.bpp;
    let d = 0;
    for (let c = 0; c < 3; c++) { const e = B.px[b + c] - A.px[a + c]; d += Math.abs(e); se += e * e; }
    d /= 3; sum += d; if (d > 4) changed++;
    for (let c = 0; c < 3; c++) {
      img[(y * W + x) * 4 + c] = A.px[a + c];
      img[(y * W + x + A.w) * 4 + c] = B.px[b + c];
    }
    // Écart amplifié ×4 : rouge où la droite est plus claire, bleu où elle est plus sombre.
    const lum = (p, k) => 0.2126 * p[k] + 0.7152 * p[k + 1] + 0.0722 * p[k + 2];
    const s = (lum(B.px, b) - lum(A.px, a)) * 4;
    const o = (y * W + x + 2 * A.w) * 4;
    img[o] = Math.min(255, Math.max(0, s)); img[o + 2] = Math.min(255, Math.max(0, -s)); img[o + 1] = Math.min(255, Math.abs(s) * 0.25);
    for (let k = 0; k < 3; k++) img[(y * W + x) * 4 + 3] = img[(y * W + x + A.w) * 4 + 3] = img[o + 3] = 255;
  }
  writePNG(out, W, H, Buffer.from(img));
  const n = A.w * A.h;
  console.log(JSON.stringify({ changed: +(changed / n).toFixed(4), meanAbs: +(sum / n).toFixed(2), psnr: +(10 * Math.log10(255 * 255 / (se / n / 3))).toFixed(2) }));
}
