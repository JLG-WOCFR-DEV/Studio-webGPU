// Étiquette imprimée sur le verre de la bouteille (C13), version du lab : marque « La Breizh », slogan, mentions et
// code-barres fictifs ; aucune reproduction de logo, de typographie ou de mise en page déposés. La page Studio pose
// une étiquette en calques (src/studio/layers.ts), dont l'étiquette d'origine reprend cette mise en page.
//
// La texture est un CanvasTexture 2048 × 1024 : le CANAL ALPHA est la couverture de l'encre (1 = encre opaque) et le
// RGB (sRGB) sa couleur, multipliée par la couleur d'encre du matériau (ici blanc : l'encre du matériau seule). Le
// rectangle de l'étiquette est placé en UV de la bouteille : `labelLayout` convertit une hauteur en mètres (repère de
// la bouteille, base du verre à y = 0) en coordonnées de v par la longueur d'arc du profil, et une largeur en mètres
// en largeur de u par le rayon du corps. La largeur est repliée modulo 1 (fract) : une étiquette à cheval sur la
// couture est dessinée une seule fois, sans répétition.
import { CanvasTexture, SRGBColorSpace, Vector2 } from 'three/webgpu';
import type { DecalLayout } from '../glass/surface.js';

/** Dimensions de la texture d'encre (px). */
export const LABEL_WIDTH = 2048;
export const LABEL_HEIGHT = 1024;

/** Point de la texture certainement couvert par l'encre (filet supérieur, pleine épaisseur) : sonde des tests. */
export const LABEL_PROBE_INK = { x: 1024, y: 121 };

/** Textes fictifs (marque et mentions inventées). */
export const LABEL_TEXT = {
  brand: 'La Breizh',
  slogan: 'Pétillante, sans histoire',
  mentions: [
    'Boisson gazeuse aromatisée. Marque fictive, rendu graphique.',
    'Ingrédients imaginaires : eau gazéifiée, sucre, acide fictif, arôme « agrume-lune ».',
    'Contenance : 330 ml. Conserver à l’abri de la lumière. Recyclable (pictogramme inventé).',
    'Lot FX-0000 · à boire de préférence avant la fin du monde.',
    'Mentions factices. Aucune valeur nutritionnelle réelle.',
  ],
  footer: '330 ML · FICTIF',
} as const;

/** Générateur déterministe (code-barres et répartition des barres). */
function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}

/**
 * Dessine l'étiquette : nom de marque en cursive (police système), slogan, filets, mentions en petits caractères,
 * code-barres aléatoire SANS chiffres (aucun numéro de produit réel) et pied de page. Encre blanche, fond transparent.
 */
function drawLabel(ctx: CanvasRenderingContext2D, seed: number): void {
  const W = LABEL_WIDTH, H = LABEL_HEIGHT;
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#ffffff';
  ctx.textBaseline = 'alphabetic';
  // Filet supérieur (sonde d'encre au centre)
  ctx.fillRect(220, LABEL_PROBE_INK.y - 11, 1608, 22);
  // Nom de marque, grande cursive centrée
  ctx.textAlign = 'center';
  ctx.font = 'italic 290px "Segoe Script", "Brush Script MT", "Lucida Handwriting", "Monotype Corsiva", cursive';
  ctx.fillText(LABEL_TEXT.brand, W / 2, 530, 1640);
  // Slogan
  ctx.font = '600 70px "Segoe UI", "Helvetica Neue", Arial, sans-serif';
  ctx.fillText(LABEL_TEXT.slogan, W / 2, 640);
  // Filet intermédiaire
  ctx.fillRect(560, 690, 928, 8);
  // Mentions, à gauche, petits caractères
  ctx.textAlign = 'left';
  ctx.font = '30px "Segoe UI", "Helvetica Neue", Arial, sans-serif';
  LABEL_TEXT.mentions.forEach((line, i) => ctx.fillText(line, 190, 770 + i * 44, 1040));
  // Code-barres à droite (barres pleines, aucun chiffre), zone de silence incluse
  const rand = rng(seed);
  let x = 1470;
  const top = 748, bottom = 920;
  while (x < 1830) {
    const w = 4 + Math.floor(rand() * 9);
    const gap = 4 + Math.floor(rand() * 7);
    if (rand() > 0.35) ctx.fillRect(x, top, Math.min(w, 1830 - x), bottom - top);
    x += w + gap;
  }
  // Pied de page
  ctx.textAlign = 'center';
  ctx.font = '600 34px "Segoe UI", "Helvetica Neue", Arial, sans-serif';
  ctx.fillText(LABEL_TEXT.footer, W / 2, 985);
}

/** Texture d'encre de l'étiquette (alpha = couverture). Le canvas est créé à la demande (navigateur). `seed` : barres. */
export function createLabelTexture(opts: { seed?: number } = {}): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = LABEL_WIDTH;
  canvas.height = LABEL_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('label: contexte 2D indisponible');
  drawLabel(ctx, opts.seed ?? 13);
  const tex = new CanvasTexture(canvas);
  tex.name = 'label.ink';
  tex.colorSpace = SRGBColorSpace;
  // Étiquette vue en biais sur le cylindre : filtrage anisotrope, sinon le texte s'empâte (mip choisi sur l'axe le plus serré).
  tex.anisotropy = 16;
  tex.needsUpdate = true;
  return tex;
}

/** Profil (mètres, du bas vers le haut, équidistant en longueur d'arc) : v de la hauteur y, par interpolation. */
function vOfHeight(profile: readonly Vector2[], y: number): number {
  const n = profile.length;
  let j = 0;
  while (j < n - 2 && (profile[j + 1]?.y ?? Infinity) < y) j++;
  const a = profile[j]!, b = profile[j + 1]!;
  const t = b.y > a.y ? Math.min(Math.max((y - a.y) / (b.y - a.y), 0), 1) : 0;
  return (j + t) / (n - 1);
}

/** Rayon du profil à la hauteur y (mètres). */
function radiusOfHeight(profile: readonly Vector2[], y: number): number {
  const n = profile.length;
  let j = 0;
  while (j < n - 2 && (profile[j + 1]?.y ?? Infinity) < y) j++;
  const a = profile[j]!, b = profile[j + 1]!;
  const t = b.y > a.y ? Math.min(Math.max((y - a.y) / (b.y - a.y), 0), 1) : 0;
  return a.x + (b.x - a.x) * t;
}

export interface LabelPlacement {
  /** Centre de l'étiquette en u (0 à 1) : face visible depuis la caméra. */
  centreU: number;
  /** Largeur sur la surface, en mètres (arc). */
  widthM: number;
  /** Hauteur, en mètres. Le canvas est 2:1 : la hauteur doit être la moitié de la largeur. */
  heightM: number;
  /** Hauteur du bord bas, en mètres au-dessus de la base du verre. */
  yBottom: number;
}

/** Rectangle de l'étiquette en UV, plus les sondes de test (UV) : une sonde sur l'encre, une sur le verre voisin. */
export interface LabelLayoutFull extends DecalLayout {
  probeInk: Vector2;
  probeGlass: Vector2;
}

/**
 * Placement en UV de l'étiquette sur le corps de la bouteille. `profile` et `metersPerV` viennent de `createBottle`.
 * La sonde « verre voisin » est à 4 mm au-dessus du bord haut, hors du rectangle.
 */
export function labelLayout(profile: readonly Vector2[], metersPerV: number, p: LabelPlacement): LabelLayoutFull {
  const yTop = p.yBottom + p.heightM;
  const yMid = p.yBottom + p.heightM / 2;
  const v0 = vOfHeight(profile, p.yBottom);
  const v1 = vOfHeight(profile, yTop);
  const dv = v1 - v0;
  const metersU = 2 * Math.PI * radiusOfHeight(profile, yMid);   // mètres par unité de u au centre de l'étiquette
  const du = p.widthM / metersU;
  const u0 = p.centreU - du / 2;
  const heightMeters = dv * metersPerV;                          // hauteur réelle le long du profil
  const uvOf = (x: number, y: number): Vector2 => new Vector2(u0 + (x / LABEL_WIDTH) * du, v0 + (1 - y / LABEL_HEIGHT) * dv);
  const ink = uvOf(LABEL_PROBE_INK.x, LABEL_PROBE_INK.y);
  const glass = new Vector2(p.centreU, v1 + 0.004 / metersPerV);
  return { u0, v0, du, dv, widthM: p.widthM, heightM: heightMeters, probeInk: ink, probeGlass: glass };
}
