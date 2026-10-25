// Découpage du texte en cartes (C19, CPU, pur) : subdivision récursive d'un rectangle en fenêtres irrégulières à coupes
// droites. Graine déterministe (mulberry32) : même graine, même découpage. Aucun DOM ici (testable seul, T70).
//
// Unités : pixels de la texture du texte, origine en haut à gauche (comme le canevas 2D).

/** Fenêtre de la texture, en pixels : [x0, x1[ × [y0, y1[. */
export interface Window {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface SplitOptions {
  /** Graine du générateur (entier). */
  seed: number;
  /** Côté minimal d'une fenêtre (pixels) : aucune fenêtre ne descend sous ce seuil. */
  minSide: number;
  /** Bornes de la position d'une coupe, en fraction du côté coupé (proportions bornées). Défauts 0,3 et 0,7. */
  minFrac?: number;
  maxFrac?: number;
}

/** Générateur pseudo-aléatoire déterministe (mulberry32), valeurs dans [0, 1[. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Découpe le rectangle [0, W] × [0, H] en `count` fenêtres (au plus, si le seuil l'empêche). À chaque pas, on coupe une
 * fenêtre parmi les plus grandes (score aire × (0,4 + 0,6 · aléa)) selon une direction tirée au sort, à une position
 * bornée par `minFrac`/`maxFrac` et par le seuil `minSide`. Les fenêtres couvrent le rectangle sans trou ni chevauchement.
 */
export function splitWindows(W: number, H: number, count: number, opts: SplitOptions): Window[] {
  const rnd = mulberry32(opts.seed);
  const m = opts.minSide;
  const minFrac = opts.minFrac ?? 0.3;
  const maxFrac = opts.maxFrac ?? 0.7;
  const wins: Window[] = [{ x0: 0, y0: 0, x1: W, y1: H }];
  while (wins.length < count) {
    let best = -1, bestScore = -1;
    for (let i = 0; i < wins.length; i++) {
      const r = wins[i]!;
      const w = r.x1 - r.x0, h = r.y1 - r.y0;
      if (w < 2 * m && h < 2 * m) continue;
      const score = w * h * (0.4 + 0.6 * rnd());
      if (score > bestScore) { bestScore = score; best = i; }
    }
    if (best < 0) break;
    const r = wins[best]!;
    const w = r.x1 - r.x0, h = r.y1 - r.y0;
    const canX = w >= 2 * m, canY = h >= 2 * m;
    const vertical = canX && canY ? rnd() < 0.5 : canX;   // coupe verticale : sépare gauche et droite
    if (vertical) {
      const L = w;
      const lo = Math.max(minFrac, m / L), hi = Math.min(maxFrac, 1 - m / L);
      const xm = r.x0 + L * (lo + (hi - lo) * rnd());
      wins[best] = { x0: r.x0, y0: r.y0, x1: xm, y1: r.y1 };
      wins.push({ x0: xm, y0: r.y0, x1: r.x1, y1: r.y1 });
    } else {
      const L = h;
      const lo = Math.max(minFrac, m / L), hi = Math.min(maxFrac, 1 - m / L);
      const ym = r.y0 + L * (lo + (hi - lo) * rnd());
      wins[best] = { x0: r.x0, y0: r.y0, x1: r.x1, y1: ym };
      wins.push({ x0: r.x0, y0: ym, x1: r.x1, y1: r.y1 });
    }
  }
  return wins;
}

/** Règle d'arrivée : ordre de départ des cartes (rang de 0 à 1, petit = part en premier). */
export type ArrivalRule = 'leftToRight' | 'centerOut' | 'random';

/** Rang d'arrivée de chaque fenêtre, dans [0, 1]. Déterministe (graine). */
export function arrivalRanks(wins: readonly Window[], W: number, H: number, rule: ArrivalRule, seed: number): number[] {
  const rnd = mulberry32(seed ^ 0x9e3779b9);
  const raw = wins.map((r) => {
    const cx = (r.x0 + r.x1) / 2, cy = (r.y0 + r.y1) / 2;
    if (rule === 'leftToRight') return cx / W + 0.02 * rnd();
    if (rule === 'centerOut') return Math.hypot((cx / W - 0.5) * 2, (cy / H - 0.5) * 2) / Math.SQRT2 + 0.02 * rnd();
    return rnd();
  });
  const lo = Math.min(...raw), hi = Math.max(...raw);
  const span = hi - lo || 1;
  return raw.map((v) => (v - lo) / span);
}
