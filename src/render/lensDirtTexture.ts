// Texture de saleté d'objectif (r187, lensDirt de three) : générée, sans fichier. lensDirt la multiplie par le halo du
// bloom ; elle n'apparaît donc qu'autour des zones lumineuses. Contenu : disques de bokeh (cercles et hexagones, bord
// un peu plus clair), poussières, et quelques traînées très faibles. Fond noir = verre propre.
import { CanvasTexture, SRGBColorSpace } from 'three/webgpu';

/** Générateur pseudo-aléatoire déterministe (mulberry32) : même texture à chaque chargement, tests reproductibles. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function polygon(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, sides: number, rot: number): void {
  ctx.beginPath();
  for (let i = 0; i < sides; i++) {
    const a = rot + (i / sides) * Math.PI * 2;
    if (i === 0) ctx.moveTo(x + r * Math.cos(a), y + r * Math.sin(a)); else ctx.lineTo(x + r * Math.cos(a), y + r * Math.sin(a));
  }
  ctx.closePath();
}

/** Texture 16:9 (1024 × 576). `seed` change le tirage. */
export function createLensDirtTexture(seed = 187): CanvasTexture {
  const w = 1024, h = 576;
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const r = rng(seed);
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, w, h);
  ctx.globalCompositeOperation = 'lighter';

  // Traînées : grandes taches très faibles (doigt essuyé), surtout vers les bords.
  for (let i = 0; i < 6; i++) {
    const x = r() < 0.5 ? r() * w * 0.3 : w - r() * w * 0.3, y = r() * h, rad = 120 + r() * 160;
    const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
    g.addColorStop(0, 'rgba(255,248,236,0.10)');
    g.addColorStop(1, 'rgba(255,248,236,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  }

  // Bokeh : disques et hexagones flous, teinte neutre à légèrement chaude, bord plus clair que le centre.
  for (let i = 0; i < 70; i++) {
    const x = r() * w, y = r() * h, rad = 6 + r() ** 2 * 46, a = 0.04 + r() * 0.16;
    const warm = r() * 20;
    const col = (k: number) => `rgba(255,${(250 - warm) | 0},${(240 - warm * 2) | 0},${(a * k).toFixed(3)})`;
    const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
    g.addColorStop(0, col(0.6));
    g.addColorStop(0.8, col(1));
    g.addColorStop(1, col(0));
    ctx.fillStyle = g;
    if (r() < 0.35) polygon(ctx, x, y, rad, 6, r() * Math.PI); else { ctx.beginPath(); ctx.arc(x, y, rad, 0, Math.PI * 2); }
    ctx.fill();
  }

  // Poussières : petits points et virgules, plus nets.
  for (let i = 0; i < 500; i++) {
    const x = r() * w, y = r() * h, rx = 0.5 + r() * 2.2, ry = rx * (0.4 + r() * 0.6);
    ctx.fillStyle = `rgba(255,252,246,${(0.08 + r() * 0.35).toFixed(3)})`;
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, r() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.name = 'lensDirt';
  return tex;
}
