import { CanvasTexture, SRGBColorSpace } from 'three/webgpu';

export interface StampArtwork { name: string; width: number; height: number; alpha: Uint8Array }
export const STAMP_METALS = { gold: '#d9ad3c', silver: '#c8cbd0', copper: '#ce8867', prism: '#b5b6b8' } as const;
export interface StampSettings {
  artwork?: StampArtwork;
  metal?: keyof typeof STAMP_METALS;
  paper?: boolean;
  depthMM?: number;
}

function canvas(width: number, height: number) {
  const c = document.createElement('canvas');
  c.width = width; c.height = height;
  return c.getContext('2d')!;
}

/** Transparent artwork uses its silhouette. On solid backgrounds dark ink makes the impression. */
export function readArtwork(ctx: CanvasRenderingContext2D, name: string): StampArtwork {
  const { width, height } = ctx.canvas;
  const pixels = ctx.getImageData(0, 0, width, height).data;
  const transparent = pixels.some((value, i) => i % 4 === 3 && value < 250);
  const alpha = new Uint8Array(width * height);
  for (let i = 0; i < alpha.length; i++) {
    const p = i * 4;
    alpha[i] = transparent ? pixels[p + 3]! : Math.round(255 - (.2126 * pixels[p]! + .7152 * pixels[p + 1]! + .0722 * pixels[p + 2]!));
  }
  if (!alpha.some(a => a > 0)) throw new Error('Le motif est vide.');
  return { name, width, height, alpha };
}

export async function importStamp(file: File): Promise<StampArtwork> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const scale = Math.min(1, 768 / Math.max(image.naturalWidth, image.naturalHeight));
    const ctx = canvas(Math.max(1, Math.round(image.naturalWidth * scale)), Math.max(1, Math.round(image.naturalHeight * scale)));
    ctx.drawImage(image, 0, 0, ctx.canvas.width, ctx.canvas.height);
    return readArtwork(ctx, file.name);
  } finally { URL.revokeObjectURL(url); }
}

export function stampMask(art: StampArtwork, widthM: number, heightM: number): CanvasTexture {
  const src = canvas(art.width, art.height), pixels = src.createImageData(art.width, art.height);
  for (let i = 0; i < art.alpha.length; i++) pixels.data[i * 4 + 3] = art.alpha[i]!;
  src.putImageData(pixels, 0, 0);
  const out = canvas(512, 512);
  const factor = .84 * Math.min(widthM / art.width, heightM / art.height);
  const w = factor * art.width * 512 / widthM, h = factor * art.height * 512 / heightM;
  out.drawImage(src.canvas, (512 - w) / 2, (512 - h) / 2, w, h);
  return new CanvasTexture(out.canvas);
}

/** Both tracers and the live PBR material read the same opaque paper, metal and roughness maps. */
export function paperStampMaps(mask: HTMLCanvasElement, metal: string, foilRoughness: number) {
  const { width, height } = mask;
  const ink = mask.getContext('2d')!.getImageData(0, 0, width, height).data;
  const paper = canvas(width, height), mr = canvas(width, height);
  const colors = paper.createImageData(width, height), parameters = mr.createImageData(width, height);
  const rgb = [1, 3, 5].map(k => parseInt(metal.slice(k, k + 2), 16));
  let seed = 12345;
  const random = () => ((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296);
  const ivory = [232, 225, 208];
  for (let i = 0; i < ink.length; i += 4) {
    const a = ink[i + 3]! / 255;
    const grain = (random() - .5) * 11;
    for (let k = 0; k < 3; k++) colors.data[i + k] = (ivory[k]! + grain) * (1 - a) + rgb[k]! * a;
    colors.data[i + 3] = parameters.data[i + 3] = 255;
    parameters.data[i + 1] = 255 * ((.84 + grain * .008) * (1 - a) + foilRoughness * a);
    parameters.data[i + 2] = 255 * a;
  }
  paper.putImageData(colors, 0, 0); mr.putImageData(parameters, 0, 0);
  const color = new CanvasTexture(paper.canvas);
  color.colorSpace = SRGBColorSpace;
  return { color, metalRough: new CanvasTexture(mr.canvas) };
}

/** Original stationery artwork. Open book, rising sun and engraved lines on the leaves. */
export function bookplateStamp(): StampArtwork {
  const c = canvas(340, 440);
  c.translate(-70, -102);
  c.strokeStyle = c.fillStyle = '#fff';
  c.lineCap = c.lineJoin = 'round';
  c.lineWidth = 3;
  for (const radius of [68, 78]) {
    c.beginPath(); c.arc(240, 273, radius, Math.PI, 2 * Math.PI); c.stroke();
  }
  c.beginPath(); c.arc(240, 273, 60, Math.PI, 2 * Math.PI);
  c.bezierCurveTo(285, 228, 220, 235, 180, 273); c.closePath(); c.fill();
  for (let i = 0; i <= 24; i++) {
    const a = Math.PI + i * Math.PI / 24, r = i % 2 ? 105 : 135;
    c.beginPath(); c.moveTo(240 + 84 * Math.cos(a), 273 + 84 * Math.sin(a));
    c.lineTo(240 + r * Math.cos(a), 273 + r * Math.sin(a)); c.stroke();
  }
  for (const sign of [-1, 1]) {
    c.save(); c.translate(240, 0); c.scale(sign, 1);
    for (let j = 0; j <= 9; j++) {
      c.lineWidth = j === 0 || j === 9 ? 6 : 3;
      const y = 278 + j * 9;
      c.beginPath(); c.moveTo(0, y + 21); c.bezierCurveTo(30, y - 5, 101, y - 26, 143, y - 12); c.stroke();
    }
    c.restore();
  }
  c.textAlign = 'center'; c.font = '36px Georgia, serif'; c.fillText('EX  LIBRIS', 240, 477);
  c.lineWidth = 2;
  for (const x of [160, 257]) { c.beginPath(); c.moveTo(x, 505); c.lineTo(x + 63, 505); c.stroke(); }
  c.fillRect(237, 502, 6, 6);
  return readArtwork(c, 'Ex libris');
}
