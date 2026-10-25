// Texte en texture (C19) : un bloc de texte rendu dans un canevas 2D (alpha conservé : fond transparent, encre opaque).
// Polices OFL chargées depuis Google Fonts au moment de l'exécution (balise <link> dans le modèle HTML, rien dans le dépôt).
// Si le chargement échoue ou dépasse 3 s, on se replie sur les familles génériques serif et sans-serif gras. `?nofont`
// force ce repli (les tests ne dépendent pas du réseau).
import type { Face, TextBlock } from './sequences.js';

/** Délai maximal d'attente des polices (ms) avant le repli. */
export const FONT_TIMEOUT_MS = 3000;
/** Côté maximal de la texture (px). */
export const MAX_TEXTURE_SIDE = 4096;

/** Police CSS d'un bloc : Google Font si `web`, sinon repli générique (serif, ou sans-serif gras). */
export function cssFont(block: Pick<TextBlock, 'face' | 'weight'>, sizePx: number, web: boolean): string {
  if (web) return `${block.weight} ${sizePx}px ${block.face}`;
  return block.face === 'Cinzel' ? `${block.weight} ${sizePx}px serif` : `900 ${sizePx}px sans-serif`;
}

/**
 * Charge les polices des blocs (document.fonts.load) avec un délai de 3 s. Renvoie vrai si chaque police est
 * disponible après l'attente ; faux sinon (échec réseau, délai, `noFont`). Aucun fichier de police n'est ajouté au dépôt.
 */
export async function loadTypeFonts(blocks: readonly TextBlock[], noFont: boolean): Promise<boolean> {
  if (noFont || !('fonts' in document)) return false;
  const specs = blocks.map((b) => cssFont(b, 100, true));
  try {
    const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('délai dépassé')), FONT_TIMEOUT_MS));
    await Promise.race([Promise.all(specs.map((s) => document.fonts.load(s))), timeout]);
  } catch {
    return false;
  }
  return specs.every((s) => document.fonts.check(s));
}

export interface GlyphRaster {
  canvas: HTMLCanvasElement;
  /** Taille du bloc (px). L'alpha est nul hors de l'encre. */
  width: number;
  height: number;
  /** Vrai si la police web a servi (sinon repli générique). */
  web: boolean;
}

/**
 * Rend le bloc dans un canevas. Le bloc est cadré sur l'encre (hauteur des ascendants et descendants réels, marge
 * de 6 % du corps). Si le côté dépasse `maxSide`, le corps est réduit jusqu'à tenir.
 */
export function rasterizeBlock(block: TextBlock, web: boolean, maxSide: number = MAX_TEXTURE_SIDE): GlyphRaster {
  const canvas = document.createElement('canvas');
  const g = canvas.getContext('2d');
  if (!g) throw new Error('canevas 2D indisponible');
  let size = block.sizePx;
  for (let attempt = 0; attempt < 6; attempt++) {
    g.font = cssFont(block, size, web);
    g.letterSpacing = `${(block.tracking * size).toFixed(2)}px`;
    let advance = 0, asc = 0, desc = 0;
    for (const line of block.lines) {
      const m = g.measureText(line);
      advance = Math.max(advance, m.width);
      asc = Math.max(asc, m.actualBoundingBoxAscent);
      desc = Math.max(desc, m.actualBoundingBoxDescent);
    }
    const pad = Math.round(0.06 * size);
    const lh = block.lineHeight * size;
    const W = Math.ceil(advance + 2 * pad);
    const H = Math.ceil(asc + desc + (block.lines.length - 1) * lh + 2 * pad);
    if (Math.max(W, H) > maxSide && attempt < 5) { size *= (maxSide / Math.max(W, H)) * 0.98; continue; }
    canvas.width = W;
    canvas.height = H;
    // Redimensionner le canevas réinitialise le contexte : réglages à refaire.
    g.font = cssFont(block, size, web);
    g.letterSpacing = `${(block.tracking * size).toFixed(2)}px`;
    g.fillStyle = block.ink;
    g.textBaseline = 'alphabetic';
    g.textAlign = block.align;
    const x = block.align === 'left' ? pad : block.align === 'right' ? W - pad : W / 2;
    block.lines.forEach((line, i) => g.fillText(line, x, pad + asc + i * lh));
    return { canvas, width: W, height: H, web };
  }
  throw new Error('rendu du texte impossible');
}
