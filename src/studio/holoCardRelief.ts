// ---------------------------------------------------------------- cartes de relief procédurales
/** Hauteurs (0..1) d'une tuile raccordable de 512 px, dessinées une fois par carte. */
function proceduralCanvas(kind: string): HTMLCanvasElement {
  const size = 512, canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  let seed = 1234567;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const field = (f: (x: number, y: number) => number) => {
    const img = ctx.createImageData(size, size);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const v = Math.max(0, Math.min(255, Math.round(255 * f(x / size, y / size))));
      const i = (y * size + x) * 4;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = v; img.data[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  };
  const wrapped = (draw: (dx: number, dy: number) => void) => {
    for (const dx of [-size, 0, size]) for (const dy of [-size, 0, size]) draw(dx, dy);
  };
  ctx.fillStyle = 'rgb(128,128,128)'; ctx.fillRect(0, 0, size, size);
  if (kind === 'scratches') {
    ctx.lineCap = 'round';
    for (let i = 0; i < 260; i++) {
      const x = rnd() * size, y = rnd() * size, a = rnd() * Math.PI, l = 20 + rnd() ** 3 * 260, bend = (rnd() - 0.5) * 40;
      const shade = 150 + Math.round(rnd() * 105);
      ctx.strokeStyle = `rgb(${shade},${shade},${shade})`; ctx.lineWidth = 0.6 + rnd() * 1.4;
      wrapped((dx, dy) => {
        ctx.beginPath(); ctx.moveTo(x + dx, y + dy);
        ctx.quadraticCurveTo(x + dx + Math.cos(a) * l / 2 - Math.sin(a) * bend, y + dy + Math.sin(a) * l / 2 + Math.cos(a) * bend,
          x + dx + Math.cos(a) * l, y + dy + Math.sin(a) * l);
        ctx.stroke();
      });
    }
  } else if (kind === 'brushed') {
    const rows = Array.from({ length: size }, () => rnd());
    const phase = Array.from({ length: size }, () => rnd() * 6.283);
    field((x, y) => {
      const r = Math.floor(y * size);
      return 0.5 + 0.35 * (rows[r]! - 0.5) * 2 * (0.7 + 0.3 * Math.sin(x * 6.283 * 3 + phase[r]!));
    });
  } else if (kind === 'hammered') {
    const pts = Array.from({ length: 70 }, () => [rnd(), rnd(), 0.6 + 0.4 * rnd()] as const);
    field((x, y) => {
      let best = 9;
      for (const [px, py, s] of pts) {
        let dx = Math.abs(x - px), dy = Math.abs(y - py);
        dx = Math.min(dx, 1 - dx); dy = Math.min(dy, 1 - dy);
        best = Math.min(best, (dx * dx + dy * dy) / s);
      }
      return Math.min(1, Math.sqrt(best) * 7);
    });
  } else if (kind === 'crinkle') {
    const waves = Array.from({ length: 9 }, () => [Math.round(1 + rnd() * 6), Math.round(-6 + rnd() * 12), rnd() * 6.283] as const);
    field((x, y) => {
      let v = 0;
      for (const [kx, ky, p] of waves) v += 1 - Math.abs(Math.sin((kx * x + ky * y) * 6.283 + p));
      return v / waves.length;
    });
  } else if (kind === 'linen') {
    const n = 64, jitter = Array.from({ length: n * n }, () => rnd());
    field((x, y) => {
      const i = Math.floor(x * n), j = Math.floor(y * n);
      const fx = x * n - i, fy = y * n - j, over = (i + j) % 2 === 0;
      const thread = over ? Math.sin(Math.PI * fy) : Math.sin(Math.PI * fx);
      return 0.25 + 0.6 * thread * (0.8 + 0.2 * jitter[j * n + i]!);
    });
  } else if (kind === 'fingerprint') {
    const wob = Array.from({ length: 6 }, () => [1 + Math.floor(rnd() * 4), rnd() * 6.283] as const);
    field((x, y) => {
      const dx = (x - 0.5) / 0.32, dy = (y - 0.55) / 0.42, r = Math.hypot(dx, dy), a = Math.atan2(dy, dx);
      let w = 0;
      for (const [k, p] of wob) w += 0.02 * Math.sin(k * a + p);
      const ridges = 0.5 + 0.5 * Math.sin((r + w) * 70);
      return 0.5 + (ridges - 0.5) * Math.max(0, 1 - r ** 4);
    });
  } else if (kind === 'sandblast') {
    const n = 256, cells = Array.from({ length: n * n }, () => rnd());
    field((x, y) => {
      const i = Math.floor(x * n) % n, j = Math.floor(y * n) % n, k = (i + 1) % n, l = (j + 1) % n;
      const fx = x * n - Math.floor(x * n), fy = y * n - Math.floor(y * n);
      const a = cells[j * n + i]!, b = cells[j * n + k]!, c = cells[l * n + i]!, d = cells[l * n + k]!;
      return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
    });
  }
  return canvas;
}

export interface ImportedRelief { name: string; width: number; height: number; pixels: string }

const SIZE = 512;
const presets = new Map<string, HTMLCanvasElement>();
const importedCanvases = new WeakMap<ImportedRelief, HTMLCanvasElement>();

export function isImportedRelief(value: unknown): value is ImportedRelief {
  if (!value || typeof value !== 'object') return false;
  const { name, width, height, pixels } = value as Partial<ImportedRelief>;
  if (typeof name !== 'string' || name.length > 160 || !width || !height ||
      !Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > SIZE || height > SIZE ||
      typeof pixels !== 'string' || pixels.length !== Math.ceil(width * height / 3) * 4 || /[^A-Za-z0-9+/=]/.test(pixels)) return false;
  try { return atob(pixels).length === width * height; } catch { return false; }
}

/** Lecture partagée : copier avec drawImage pour dessiner une vignette indépendante. */
export function getReliefCanvas(kind: string, imported?: ImportedRelief): HTMLCanvasElement {
  if (kind === 'custom' && imported) {
    const cached = importedCanvases.get(imported);
    if (cached) return cached;
    if (isImportedRelief(imported)) {
      const canvas = document.createElement('canvas');
      canvas.width = imported.width; canvas.height = imported.height;
      const ctx = canvas.getContext('2d')!, image = ctx.createImageData(canvas.width, canvas.height);
      const bytes = atob(imported.pixels);
      for (let i = 0; i < bytes.length; i++) {
        image.data.fill(bytes.charCodeAt(i), i * 4, i * 4 + 3);
        image.data[i * 4 + 3] = 255;
      }
      ctx.putImageData(image, 0, 0);
      importedCanvases.set(imported, canvas);
      return canvas;
    }
  }
  const key = ['scratches', 'brushed', 'hammered', 'crinkle', 'linen', 'fingerprint', 'sandblast'].includes(kind) ? kind : 'none';
  let canvas = presets.get(key);
  if (!canvas) { canvas = proceduralCanvas(key); presets.set(key, canvas); }
  return canvas;
}

export async function importReliefFile(file: File): Promise<ImportedRelief> {
  if (!file.size || file.size > 32 * 1024 * 1024) throw new Error('Choisissez une image de moins de 32 Mio.');
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const ratio = Math.min(1, SIZE / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * ratio));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * ratio));
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#808080';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let bytes = '';
    for (let i = 0; i < data.length; i += 4) {
      bytes += String.fromCharCode(Math.round(0.2126 * data[i]! + 0.7152 * data[i + 1]! + 0.0722 * data[i + 2]!));
    }
    return { name: file.name.slice(0, 160), width: canvas.width, height: canvas.height, pixels: btoa(bytes) };
  } finally { URL.revokeObjectURL(url); }
}

/** The preset and imported height canvases are immutable. Their periodic differences
 * stay the same when only the relief strength or the physical repeat changes. */
const differences = new WeakMap<HTMLCanvasElement, Int16Array>();
function heightDifferences(source: HTMLCanvasElement): Int16Array {
  const cached = differences.get(source);
  if (cached) return cached;
  const { width, height } = source;
  const pixels = source.getContext('2d')!.getImageData(0, 0, width, height).data;
  const result = new Int16Array(width * height * 2);
  for (let y = 0; y < height; y++) {
    const top = (y + height - 1) % height * width, bottom = (y + 1) % height * width;
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const i = (row + x) * 2;
      result[i] = pixels[(row + (x + width - 1) % width) * 4]! - pixels[(row + (x + 1) % width) * 4]!;
      result[i + 1] = pixels[(bottom + x) * 4]! - pixels[(top + x) * 4]!;
    }
  }
  differences.set(source, result);
  return result;
}

/** Normale tangente périodique, avec l'axe v du matériau orienté vers le haut. */
export function bakeReliefNormal(source: HTMLCanvasElement, amplitude: number): HTMLCanvasElement {
  const { width, height } = source, canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const slopes = heightDifferences(source);
  const ctx = canvas.getContext('2d')!, image = ctx.createImageData(width, height);
  const scale = amplitude * width / (2 * 255);
  for (let j = 0; j < slopes.length; j += 2) {
    const nx = slopes[j]! * scale, ny = slopes[j + 1]! * scale;
    const inv = 1 / Math.sqrt(1 + nx * nx + ny * ny), i = j * 2;
    image.data[i] = (nx * inv + 1) * 127.5;
    image.data[i + 1] = (ny * inv + 1) * 127.5;
    image.data[i + 2] = (inv + 1) * 127.5;
    image.data[i + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}
