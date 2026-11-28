// Étiquette en calques du studio : textes, images, filets et code-barres posés directement sur la bouteille.
//
// Chaque calque est placé dans le repère de la surface : angle autour de l'axe (`turn`, degrés, 0 = face aux plans de
// la chorégraphie), hauteur de son centre (`y`, m depuis la base du verre), rotation dans le plan de la surface (`rot`,
// degrés, sens trigonométrique) et taille en mètres le long de la surface. Tous les calques sont dessinés dans UNE
// texture d'encre (RGB = couleur, alpha = couverture) qui couvre leur rectangle englobant en UV de la bouteille. u est
// l'angle et v l'abscisse curviligne du profil : un calque suit les courbes du verre (corps, épaule, col). Sa largeur
// est corrigée par le rayon à la hauteur de son centre ; ses proportions sont justes en son centre, et un grand calque
// sur une forme très courbée se déforme comme une sérigraphie.
//
// Une seconde texture (finitions, filtrage au plus proche, sans mip) porte l'identifiant de finition de chaque texel
// dans le canal R ((id × 16 + variante) / 255), ainsi que l'orientation et l'échelle du motif dans G et B (surface.ts).
import { CanvasTexture, NearestFilter, NoColorSpace, SRGBColorSpace, Vector2, Vector3 } from 'three/webgpu';
import type { DecalLayout } from '../glass/surface.js';
import { LABEL_TEXT } from './label.js';

// ============================================================================ modèle
export type LayerKind = 'text' | 'image' | 'rule' | 'barcode';
export type LayerAlign = 'left' | 'center' | 'right';

import { FINISHES, type Finish } from '../glass/printFinish.js';
export { FINISHES, type Finish };
export const PATTERN_SCALE_RANGE = { min: 0.25, max: 4 } as const;
export const PRISM_PATTERNS = ['parallel', 'concentric', 'radial'] as const;
export const EMBOSS_MODES = ['raised', 'recessed'] as const;
export const VOLUME_MODES = ['reflection', 'rainbow'] as const;
export const VOLUME_SUBJECTS = ['saturn', 'emblem'] as const;

export interface Layer {
  id: string;
  kind: LayerKind;
  /** Centre : angle autour de l'axe (degrés, 0 = face aux plans) et hauteur (m, base du verre à 0). */
  turn: number;
  y: number;
  /** Rotation dans le plan de la surface (degrés, sens trigonométrique). */
  rot: number;
  /** Hauteur le long de la surface (m) : corps du texte, hauteur de l'image, épaisseur du filet, hauteur des barres. */
  size: number;
  /** Largeur (m) : filet et code-barres (textes et images : déduite du contenu). */
  width: number;
  /** Couleur de l'encre (#rrggbb), ou teinte de la feuille pour une image gaufrée. */
  color: string;
  finish: Finish;
  /** Orientation du motif par rapport au calque (degrés, sens trigonométrique). */
  patternAngle: number;
  /** Taille du motif par rapport à celle de la finition d'origine. */
  patternScale: number;
  prismPattern: (typeof PRISM_PATTERNS)[number];
  embossMode: (typeof EMBOSS_MODES)[number];
  volumeMode: (typeof VOLUME_MODES)[number];
  volumeSubject: (typeof VOLUME_SUBJECTS)[number];
  hidden: boolean;
  /** Texte : lignes séparées par \n. */
  text: string;
  /** Texte : identifiant de police (FONTS), graisse, italique, interlettrage (em), contour (em, 0 = plein), alignement. */
  font: string;
  weight: number;
  italic: boolean;
  spacing: number;
  outline: number;
  align: LayerAlign;
  /** Texte d'une ligne : courbure (degrés d'arc couverts ; > 0 en arche, < 0 en creux). */
  arc: number;
  /** Image : identifiant dans `LayerLabel.images`. */
  image: string;
}

/** Hauteur du verre à partir de laquelle un rayon compte (m) : évite les divisions par un rayon nul au goulot. */
const MIN_RADIUS = 0.01;
/** Interligne des textes de plusieurs lignes (em) et hauteur d'une ligne pour l'encombrement (em). */
const LINE_HEIGHT = 1.3;
const LINE_BOX = 1.2;

let nextId = 1;
/** Identifiant de calque unique dans la page. */
export function layerId(): string { return `c${Date.now().toString(36)}${(nextId++).toString(36)}`; }

/** Nouveau calque d'un type, valeurs par défaut puis `patch`. */
export function newLayer(kind: LayerKind, patch: Partial<Layer> = {}): Layer {
  const base: Layer = {
    id: layerId(), kind, turn: 0, y: 0.5, rot: 0, size: kind === 'text' ? 0.03 : kind === 'rule' ? 0.003 : 0.06,
    width: kind === 'rule' ? 0.2 : kind === 'barcode' ? 0.06 : 0, color: '#ffffff', finish: 'mat',
    patternAngle: 0, patternScale: 1, hidden: false,
    prismPattern: 'parallel', embossMode: 'raised', volumeMode: 'reflection', volumeSubject: 'saturn',
    text: kind === 'text' ? 'Texte' : '', font: 'segoe-ui', weight: 700, italic: false, spacing: 0, outline: 0, align: 'center', arc: 0,
    image: '',
  };
  return { ...base, ...patch };
}

/** Calque nettoyé (JSON importé) : champs manquants complétés, valeurs bornées ; null si le type est inconnu. */
export function sanitizeLayer(o: unknown): Layer | null {
  if (!o || typeof o !== 'object') return null;
  const r = o as Partial<Layer>;
  if (!r.kind || !['text', 'image', 'rule', 'barcode'].includes(r.kind)) return null;
  const d = newLayer(r.kind);
  const num = (v: unknown, def: number, lo: number, hi: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : def);
  const s = (v: unknown, def: string): string => (typeof v === 'string' ? v : def);
  return {
    ...d, id: s(r.id, d.id) || d.id,
    turn: num(r.turn, 0, -180, 180), y: num(r.y, d.y, -1, 10), rot: num(r.rot, 0, -180, 180),
    size: num(r.size, d.size, 0.0005, 2), width: num(r.width, d.width, 0, 5),
    color: /^#[0-9a-f]{6}$/i.test(s(r.color, '')) ? s(r.color, '').toLowerCase() : d.color,
    finish: FINISHES.includes(r.finish as Finish) ? r.finish as Finish : 'mat', hidden: r.hidden === true,
    patternAngle: num(r.patternAngle, d.patternAngle, -180, 180),
    patternScale: num(r.patternScale, d.patternScale, PATTERN_SCALE_RANGE.min, PATTERN_SCALE_RANGE.max),
    prismPattern: r.prismPattern === 'concentric' || r.prismPattern === 'radial' ? r.prismPattern : 'parallel',
    embossMode: r.embossMode === 'recessed' ? 'recessed' : 'raised',
    volumeMode: r.volumeMode === 'rainbow' ? 'rainbow' : 'reflection',
    volumeSubject: r.volumeSubject === 'emblem' ? 'emblem' : 'saturn',
    text: s(r.text, d.text).slice(0, 400), font: s(r.font, d.font), weight: num(r.weight, d.weight, 100, 900),
    italic: r.italic === true, spacing: num(r.spacing, 0, -0.2, 1), outline: num(r.outline, 0, 0, 0.3),
    align: r.align === 'left' || r.align === 'right' ? r.align : 'center', arc: num(r.arc, 0, -300, 300), image: s(r.image, ''),
  };
}

// ============================================================================ polices
export interface FontDef {
  label: string;
  /** Famille CSS (avec repli). */
  family: string;
  /** Famille Google Fonts (paramètre `family=` de l'API CSS2), chargée à la première utilisation. */
  google?: string;
  group: 'Système' | 'Cursive' | 'Classique' | 'Bâton' | 'Affiche' | 'Importée';
}

/** Polices proposées : familles système, et Google Fonts sous licence libre (OFL), chargées à la demande. */
export const FONTS: Record<string, FontDef> = {
  'segoe-script': { label: 'Cursive système', family: '"Segoe Script", "Brush Script MT", "Lucida Handwriting", cursive', group: 'Système' },
  'segoe-ui': { label: 'Segoe UI', family: '"Segoe UI", "Helvetica Neue", Arial, sans-serif', group: 'Système' },
  georgia: { label: 'Georgia', family: 'Georgia, "Times New Roman", serif', group: 'Système' },
  pacifico: { label: 'Pacifico', family: '"Pacifico", cursive', google: 'Pacifico', group: 'Cursive' },
  lobster: { label: 'Lobster', family: '"Lobster", cursive', google: 'Lobster', group: 'Cursive' },
  dancing: { label: 'Dancing Script', family: '"Dancing Script", cursive', google: 'Dancing+Script:wght@400..700', group: 'Cursive' },
  vibes: { label: 'Great Vibes', family: '"Great Vibes", cursive', google: 'Great+Vibes', group: 'Cursive' },
  playfair: { label: 'Playfair Display', family: '"Playfair Display", serif', google: 'Playfair+Display:ital,wght@0,400..900;1,400..900', group: 'Classique' },
  abril: { label: 'Abril Fatface', family: '"Abril Fatface", serif', google: 'Abril+Fatface', group: 'Classique' },
  cinzel: { label: 'Cinzel', family: '"Cinzel", serif', google: 'Cinzel:wght@400..900', group: 'Classique' },
  montserrat: { label: 'Montserrat', family: '"Montserrat", sans-serif', google: 'Montserrat:ital,wght@0,100..900;1,100..900', group: 'Bâton' },
  oswald: { label: 'Oswald', family: '"Oswald", sans-serif', google: 'Oswald:wght@200..700', group: 'Bâton' },
  bebas: { label: 'Bebas Neue', family: '"Bebas Neue", sans-serif', google: 'Bebas+Neue', group: 'Affiche' },
  anton: { label: 'Anton', family: '"Anton", sans-serif', google: 'Anton', group: 'Affiche' },
  righteous: { label: 'Righteous', family: '"Righteous", sans-serif', google: 'Righteous', group: 'Affiche' },
};

/** Police importée (FontFace déjà ajoutée à document.fonts) : ajoutée au catalogue sous `id`. */
export function registerFont(id: string, label: string, family: string): void {
  FONTS[id] = { label, family: `"${family}", sans-serif`, group: 'Importée' };
}

/** Déclaration CSS `font` d'un calque de texte au corps `px`. */
function fontCss(l: Layer, px: number): string {
  const f = FONTS[l.font] ?? FONTS['segoe-ui']!;
  return `${l.italic ? 'italic ' : ''}${Math.round(l.weight)} ${px.toFixed(2)}px ${f.family}`;
}

const linked = new Set<string>();
const pending = new Map<string, Promise<boolean>>();
/** Polices déjà demandées et réglées (chargées ou indisponibles) : plus de demande, donc plus de redessin. */
const settled = new Set<string>();
/**
 * Charge la police d'un calque (feuille Google Fonts liée une fois, puis la graisse et le style demandés) ; résout à
 * true quand elle vient d'être chargée (un nouveau dessin est utile), false si elle l'était déjà ou est indisponible.
 */
function ensureFont(l: Layer): Promise<boolean> | null {
  const f = FONTS[l.font];
  if (!f || typeof document === 'undefined' || !document.fonts) return null;
  const spec = fontCss(l, 64);
  if (settled.has(spec)) return null;
  const known = pending.get(spec);
  if (known) return known;
  // Avant la feuille Google, check() répond vrai (aucune face connue) : la feuille est liée d'abord.
  if (f.google && !linked.has(f.google)) {
    linked.add(f.google);
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = `https://fonts.googleapis.com/css2?family=${f.google}&display=block`;
    document.head.append(link);
  } else if (document.fonts.check(spec)) return null;
  const p = (async () => {
    // La feuille liée doit être lue avant que document.fonts connaisse la famille : quelques essais espacés.
    for (let k = 0; k < 20; k++) {
      try { const got = await document.fonts.load(spec); if (got.length > 0) return true; } catch { return false; }
      await new Promise((r) => setTimeout(r, 150));
    }
    return false;
  })().then((ok) => { pending.delete(spec); settled.add(spec); return ok; });
  pending.set(spec, p);
  return p;
}

// ============================================================================ repère de la bouteille
export interface BottleFrame {
  /** Profil du verre (m, x = rayon, y = hauteur), équidistant en longueur d'arc : v = indice / (n − 1). */
  profile: readonly Vector2[];
  /** Longueur du profil (m) : Δv × metersPerV = abscisse curviligne. */
  metersPerV: number;
  /** u de la face visible des plans de la chorégraphie (turn = 0). */
  frontU: number;
}

/** v (0–1) de la hauteur y : premier passage du profil à cette hauteur (côté corps). */
function vOfY(f: BottleFrame, y: number): number {
  const p = f.profile, n = p.length;
  let j = 0;
  while (j < n - 2 && (p[j + 1]?.y ?? Infinity) < y) j++;
  const a = p[j]!, b = p[j + 1]!;
  const t = b.y > a.y ? Math.min(Math.max((y - a.y) / (b.y - a.y), 0), 1) : 0;
  return (j + t) / (n - 1);
}

/** Point du profil à v : rayon et hauteur (m). */
function profileAt(f: BottleFrame, v: number): { r: number; y: number } {
  const p = f.profile, n = p.length;
  const j = Math.min(Math.max(v * (n - 1), 0), n - 1);
  const j0 = Math.min(Math.floor(j), n - 2), t = j - j0;
  const a = p[j0]!, b = p[j0 + 1]!;
  return { r: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

/** Angle ramené dans [−180, 180[. */
export function wrapDeg(a: number): number { return ((((a + 180) % 360) + 360) % 360) - 180; }

// ============================================================================ dessin
/** Générateur déterministe (barres du code-barres, graine tirée de l'identifiant du calque). */
function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}
function hashId(id: string): number { let h = 2166136261; for (const c of id) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; }

/** Dimensions d'une image du canvas (px). */
function imageSize(img: CanvasImageSource): { w: number; h: number } {
  const o = img as { naturalWidth?: number; naturalHeight?: number; width?: unknown; height?: unknown };
  return { w: o.naturalWidth || (typeof o.width === 'number' ? o.width : 0), h: o.naturalHeight || (typeof o.height === 'number' ? o.height : 0) };
}

/** Glyphes d'une ligne au corps courant du contexte : largeurs et largeur totale (interlettrage `sp` px). */
function glyphs(ctx: CanvasRenderingContext2D, line: string, sp: number): { chars: string[]; w: number[]; total: number } {
  const chars = [...line];
  const w = chars.map((c) => ctx.measureText(c).width);
  const total = w.reduce((a, b) => a + b, 0) + sp * Math.max(0, chars.length - 1);
  return { chars, w, total };
}

/** Texte d'une ligne en arc, centré sur (0, 0) : chaque glyphe sur le cercle, tourné selon sa tangente. */
function drawArcLine(ctx: CanvasRenderingContext2D, line: string, sp: number, arcDeg: number, paint: (s: string) => void): void {
  const g = glyphs(ctx, line, sp);
  const th = (arcDeg * Math.PI) / 180;
  const R = g.total / th;                         // signé : > 0 arche (centre en dessous), < 0 creux
  const sag = R * (1 - Math.cos(th / 2));
  let x = -g.total / 2;
  ctx.textAlign = 'center';
  g.chars.forEach((c, i) => {
    const xc = x + g.w[i]! / 2;
    const a = xc / R;
    ctx.save();
    ctx.translate(R * Math.sin(a), R * (1 - Math.cos(a)) - sag / 2);
    ctx.rotate(a);
    paint(c);
    ctx.restore();
    x += g.w[i]! + sp;
  });
}

/** Encombrement (m) d'un calque avant rotation : largeur et hauteur ; null si rien à dessiner. */
type Extent = { w: number; h: number };

/** Surface de dessin : encre et finitions, chacune avec sa taille. */
interface Target { ctx: CanvasRenderingContext2D; W: number; H: number; kind: 'ink' | 'finish' | 'centers' }

function hasFinishCenter(l: Layer): boolean {
  return l.finish === 'vortex' || l.finish === 'volume' || (l.finish === 'holo' && l.prismPattern !== 'parallel');
}

/** Centre du calque sur 10 bits par coordonnée UV, plus taille en mètres sur 4 bits logarithmiques. */
function finishCenterColor(u: number, v: number, e: Extent): string {
  const x = Math.round(Math.max(0, Math.min(1, u)) * 1023);
  const y = Math.round(Math.max(0, Math.min(1, v)) * 1023);
  const size = Math.max(0, Math.min(15, Math.round(2 * Math.log2(Math.min(e.w, e.h) / 0.001))));
  return `rgb(${x >> 2},${y >> 2},${((x & 3) << 6) | ((y & 3) << 4) | size})`;
}

function finishColor(l: Layer): string {
  let variant = 0;
  if (l.finish === 'holo') variant = PRISM_PATTERNS.indexOf(l.prismPattern);
  if (l.finish === 'emboss') variant = EMBOSS_MODES.indexOf(l.embossMode);
  if (l.finish === 'volume') variant = VOLUME_MODES.indexOf(l.volumeMode) + 2 * VOLUME_SUBJECTS.indexOf(l.volumeSubject);
  const id = FINISHES.indexOf(l.finish) * 16 + variant;
  const angle = Math.round((l.rot + l.patternAngle) * (256 / 360)) & 255;
  const scale = Math.round(Math.log2(l.patternScale) * 63) + 128;
  return `rgb(${id},${angle},${scale})`;
}

function makeFinishTexture(w: number, h: number, name: string): CanvasTexture {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const tex = new CanvasTexture(c);
  tex.name = name;
  tex.colorSpace = NoColorSpace;
  tex.minFilter = NearestFilter;
  tex.magFilter = NearestFilter;
  tex.generateMipmaps = false;
  return tex;
}

/** Étiquette en calques : textures d'encre et de finitions, encombrement et sélection des calques. */
export class LayerLabel {
  /** Texture d'encre (RGB sRGB = couleur, alpha = couverture), mip-mappée (le relief lit un niveau flou). */
  readonly ink: CanvasTexture;
  /** Texture de finitions (R = identifiant, G = orientation, B = échelle), au plus proche. */
  readonly finish: CanvasTexture;
  /** Centres des calques en UV de l'atlas, présents avec les motifs spirale, volume et prisme non parallèle. */
  get finishCenters(): CanvasTexture | null { return this.centers; }
  /** Images des calques (identifiant → image décodée). */
  readonly images = new Map<string, CanvasImageSource>();
  /** Appelé quand une police vient d'être chargée : l'étiquette doit être redessinée. */
  onFontLoaded: (() => void) | null = null;
  /** Rectangle de l'étiquette en UV au dernier dessin (null : aucun calque visible). */
  layout: DecalLayout | null = null;
  /** Finitions des calques visibles au dernier dessin. */
  used: ReadonlySet<Finish> = new Set();
  private readonly measure: CanvasRenderingContext2D;
  private readonly extents = new Map<string, Extent>();
  private readonly masks = new Map<string, { canvas: HTMLCanvasElement; image: CanvasImageSource; draw: number }>();
  private drawNumber = 0;
  private centers: CanvasTexture | null = null;

  constructor(readonly frame: BottleFrame, opts: { width?: number; height?: number } = {}) {
    const mk = (w: number, h: number): HTMLCanvasElement => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
    this.ink = new CanvasTexture(mk(opts.width ?? 4096, opts.height ?? 2048));
    this.ink.name = 'label.layers.ink';
    this.ink.colorSpace = SRGBColorSpace;
    // Le canevas couvre le rectangle des calques, quelles que soient ses proportions : une étiquette haute et étroite
    // (CEDEA : 14 × 40 cm sur 4096 × 2048) a six fois plus de texels en largeur qu'en hauteur. Sans filtrage anisotrope,
    // le mip suit la largeur et la hauteur tombe à quelques dizaines de texels : bords du logo en escalier.
    this.ink.anisotropy = 16;
    this.finish = makeFinishTexture((opts.width ?? 4096) / 2, (opts.height ?? 2048) / 2, 'label.layers.finish');
    this.measure = mk(8, 8).getContext('2d')!;
  }

  /** Rayon du verre à la hauteur y (m), borné à MIN_RADIUS. */
  radiusAt(y: number): number { return Math.max(MIN_RADIUS, profileAt(this.frame, vOfY(this.frame, y)).r); }

  /** Hauteur la plus haute du verre (m). */
  get top(): number { return Math.max(...this.frame.profile.map((p) => p.y)); }

  /** Point de surface (u, v) → position d'un calque (angle depuis la face, hauteur). */
  surfaceOf(u: number, v: number): { turn: number; y: number } {
    return { turn: wrapDeg((u - this.frame.frontU) * 360), y: profileAt(this.frame, v).y };
  }

  /** Encombrement d'un calque (m, avant rotation), mesuré au corps courant de sa police. */
  extentOf(l: Layer): Extent | null {
    if (l.kind === 'rule' || l.kind === 'barcode') return l.width > 0 && l.size > 0 ? { w: l.width, h: l.size } : null;
    if (l.kind === 'image') {
      const img = this.images.get(l.image);
      const s = img ? imageSize(img) : { w: 0, h: 0 };
      return s.w && s.h ? { w: (l.size * s.w) / s.h, h: l.size } : null;
    }
    const lines = l.text.split('\n');
    if (!l.text.trim()) return null;
    const ctx = this.measure, px = 100;
    ctx.font = fontCss(l, px);
    const sp = l.spacing * px;
    const wPx = Math.max(...lines.map((ln) => glyphs(ctx, ln, sp).total));
    let w = (wPx / px) * l.size, h = l.size * (LINE_BOX + LINE_HEIGHT * (lines.length - 1));
    if (lines.length === 1 && Math.abs(l.arc) >= 1) {
      const th = (Math.abs(l.arc) * Math.PI) / 180, R = w / th;
      const half = Math.min(th / 2, Math.PI);
      w = (half >= Math.PI / 2 ? 2 * R : 2 * R * Math.sin(half)) + l.size;
      h += R * (1 - Math.cos(half));
    }
    return { w: w + l.outline * l.size, h: h + l.outline * l.size };
  }

  /**
   * Dessine les calques (le premier sous les suivants) et place le rectangle de l'étiquette sur leur encombrement.
   * Renvoie le rectangle en UV (null : aucun calque visible). Les polices pas encore chargées sont demandées ;
   * `onFontLoaded` est appelé à leur arrivée.
   */
  draw(layers: readonly Layer[]): DecalLayout | null {
    this.drawNumber++;
    const F = this.frame, mpv = F.metersPerV;
    const vis = layers.filter((l) => !l.hidden);
    for (const l of vis) if (l.kind === 'text') ensureFont(l)?.then((fresh) => { if (fresh) this.onFontLoaded?.(); });
    // Encombrement de chaque calque, tourné : angle (degrés) et v.
    this.extents.clear();
    let t0 = Infinity, t1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    const items: { l: Layer; e: Extent; vC: number; r: number }[] = [];
    for (const l of vis) {
      const e = this.extentOf(l);
      if (!e) continue;
      this.extents.set(l.id, e);
      const a = (l.rot * Math.PI) / 180, c = Math.abs(Math.cos(a)), s = Math.abs(Math.sin(a));
      const W = e.w * c + e.h * s, H = e.w * s + e.h * c;
      const r = this.radiusAt(l.y), vC = vOfY(F, l.y);
      const dT = ((W / 2) / (2 * Math.PI * r)) * 360 * 1.02;
      const dV = ((H / 2) / mpv) * 1.02;
      t0 = Math.min(t0, l.turn - dT); t1 = Math.max(t1, l.turn + dT);
      v0 = Math.min(v0, vC - dV); v1 = Math.max(v1, vC + dV);
      items.push({ l, e, vC, r });
    }
    const ink = this.ink.image as HTMLCanvasElement, fin = this.finish.image as HTMLCanvasElement;
    const ic = ink.getContext('2d')!, fc = fin.getContext('2d')!;
    ic.setTransform(1, 0, 0, 1, 0, 0); ic.clearRect(0, 0, ink.width, ink.height);
    fc.setTransform(1, 0, 0, 1, 0, 0); fc.clearRect(0, 0, fin.width, fin.height);
    this.ink.needsUpdate = true; this.finish.needsUpdate = true;
    this.used = new Set(items.map((i) => i.l.finish));
    if (items.some(({ l }) => hasFinishCenter(l))) {
      this.centers ??= makeFinishTexture(fin.width, fin.height, 'label.layers.finishCenters');
    } else if (this.centers) {
      this.centers.dispose();
      this.centers = null;
    }
    if (!items.length) { this.layout = null; this.masks.clear(); return null; }
    // Tour complet au plus (la couverture est repliée modulo 1 en u ; du < 1 pour le test d'appartenance).
    if (t1 - t0 > 359.5) { const m = (t0 + t1) / 2; t0 = m - 179.75; t1 = m + 179.75; }
    v0 = Math.max(0, v0); v1 = Math.min(1, v1);
    const du = (t1 - t0) / 360, dv = Math.max(v1 - v0, 1e-4);
    const u0 = F.frontU + t0 / 360;
    const rMid = profileAt(F, (v0 + v1) / 2).r;
    this.layout = { u0, v0, du, dv, widthM: Math.max(du * 2 * Math.PI * Math.max(rMid, MIN_RADIUS), 1e-3), heightM: dv * mpv };
    const targets: Target[] = [{ ctx: ic, W: ink.width, H: ink.height, kind: 'ink' }, { ctx: fc, W: fin.width, H: fin.height, kind: 'finish' }];
    if (this.centers) {
      const c = this.centers.image as HTMLCanvasElement, ctx = c.getContext('2d')!;
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, c.width, c.height);
      targets.push({ ctx, W: c.width, H: c.height, kind: 'centers' });
      this.centers.needsUpdate = true;
    }
    for (const { l, e, vC, r } of items) {
      const u = (l.turn - t0) / 360 / du, v = (vC - v0) / dv;
      const finish = finishColor(l);
      for (const T of targets) {
        if (T.kind === 'centers' && !hasFinishCenter(l)) continue;
        const cx = u * T.W, cy = (1 - v) * T.H;
        const sy = T.H / (dv * mpv);                        // px par mètre, le long du profil
        const sx = T.W / (du * 2 * Math.PI * r);            // px par mètre, autour de l'axe (rayon au centre)
        T.ctx.setTransform(1, 0, 0, 1, cx, cy);
        T.ctx.scale(sx / sy, 1);
        T.ctx.rotate((-l.rot * Math.PI) / 180);
        const maskColor = T.kind === 'ink' ? undefined : T.kind === 'finish' ? finish : finishCenterColor(u, v, e);
        this.paint(T, l, e, sy, maskColor);
      }
    }
    for (const [key, mask] of this.masks) if (mask.draw !== this.drawNumber) this.masks.delete(key);
    return this.layout;
  }

  /** Dessin d'un calque dans le repère local (origine au centre, 1 m = `k` px, y vers le bas). */
  private paint(T: Target, l: Layer, e: Extent, k: number, maskColor?: string): void {
    const ctx = T.ctx;
    const fill = maskColor ?? l.color;
    ctx.fillStyle = fill;
    ctx.strokeStyle = fill;
    // Finitions : tracé élargi de ~1,5 texel, pour que les bords lissés de l'encre lisent la finition de leur calque.
    const grow = maskColor ? 3 : 0;
    if (l.kind === 'rule') {
      ctx.fillRect((-e.w / 2) * k - grow / 2, (-e.h / 2) * k - grow / 2, e.w * k + grow, e.h * k + grow);
      return;
    }
    if (l.kind === 'barcode') {
      const rand = rng(hashId(l.id));
      const w = e.w * k, h = e.h * k, unit = Math.max(w / 120, 0.5);
      let x = -w / 2;
      while (x < w / 2) {
        const bw = unit * (1 + Math.floor(rand() * 3)), gap = unit * (1 + Math.floor(rand() * 2));
        if (rand() > 0.3) ctx.fillRect(x - grow / 2, -h / 2 - grow / 2, Math.min(bw, w / 2 - x) + grow, h + grow);
        x += bw + gap;
      }
      return;
    }
    if (l.kind === 'image') {
      const img = this.images.get(l.image);
      if (!img) return;
      const w = e.w * k, h = e.h * k;
      const tint = maskColor ?? (l.finish === 'emboss' ? l.color : undefined);
      ctx.drawImage(tint ? this.maskOf(l.image, img, tint) : img, -w / 2, -h / 2, w, h);
      return;
    }
    // Texte
    const px = l.size * k;
    ctx.font = fontCss(l, px);
    ctx.textBaseline = 'middle';
    const sp = l.spacing * px;
    const hollow = l.outline > 0;
    ctx.lineWidth = (hollow ? l.outline * px : 0) + grow;
    ctx.lineJoin = 'round';
    const paint = (s: string, x = 0, y = 0): void => {
      if (!hollow) ctx.fillText(s, x, y);
      if (hollow || grow) ctx.strokeText(s, x, y);
    };
    const lines = l.text.split('\n');
    if (lines.length === 1 && Math.abs(l.arc) >= 1) { drawArcLine(ctx, lines[0]!, sp, l.arc, (c) => paint(c)); return; }
    const blockW = (e.w - l.outline * l.size) * k;
    lines.forEach((line, i) => {
      const y = (i - (lines.length - 1) / 2) * LINE_HEIGHT * px;
      const g = glyphs(ctx, line, sp);
      const left = l.align === 'left' ? -blockW / 2 : l.align === 'right' ? blockW / 2 - g.total : -g.total / 2;
      if (sp === 0) { ctx.textAlign = 'left'; paint(line, left, y); return; }
      ctx.textAlign = 'left';
      let x = left;
      g.chars.forEach((c, j) => { paint(c, x, y); x += g.w[j]! + sp; });
    });
  }

  /** Masque d'une image pour la texture de finitions : sa couverture, remplie du code de finition. */
  private maskOf(id: string, img: CanvasImageSource, color: string): HTMLCanvasElement {
    const key = `${id}:${color}`;
    const hit = this.masks.get(key);
    if (hit?.image === img) { hit.draw = this.drawNumber; return hit.canvas; }
    const s = imageSize(img);
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.min(1024, s.w)); c.height = Math.max(1, Math.round((c.width * s.h) / Math.max(1, s.w)));
    const g = c.getContext('2d')!;
    g.drawImage(img, 0, 0, c.width, c.height);
    g.globalCompositeOperation = 'source-in';
    g.fillStyle = color;
    g.fillRect(0, 0, c.width, c.height);
    this.masks.set(key, { canvas: c, image: img, draw: this.drawNumber });
    return c;
  }

  /** Oublie les masques d'une image (image remplacée ou retirée). */
  forgetImage(id: string): void { for (const k of [...this.masks.keys()]) if (k.startsWith(id + ':')) this.masks.delete(k); this.images.delete(id); }

  /** Position (m) d'un point de surface dans le repère local d'un calque : x le long du tour, y vers le haut. */
  private local(l: Layer, u: number, v: number): { x: number; y: number } {
    const s = this.surfaceOf(u, v);
    const r = this.radiusAt(l.y);
    const dx = (wrapDeg(s.turn - l.turn) / 360) * 2 * Math.PI * r;
    const dy = (v - vOfY(this.frame, l.y)) * this.frame.metersPerV;
    const a = (-l.rot * Math.PI) / 180;
    return { x: dx * Math.cos(a) - dy * Math.sin(a), y: dx * Math.sin(a) + dy * Math.cos(a) };
  }

  /** Calque visible le plus haut sous le point de surface (u, v), ou null. Encombrements du dernier dessin. */
  hit(layers: readonly Layer[], u: number, v: number): string | null {
    for (let i = layers.length - 1; i >= 0; i--) {
      const l = layers[i]!, e = this.extents.get(l.id);
      if (l.hidden || !e) continue;
      const p = this.local(l, u, v);
      if (Math.abs(p.x) <= e.w / 2 && Math.abs(p.y) <= e.h / 2) return l.id;
    }
    return null;
  }

  /**
   * Contour d'un calque sur le verre (repère de la bouteille, m) : `n` points par côté, dans l'ordre. Vide si le calque
   * n'a pas d'encombrement.
   */
  outline(l: Layer, n = 8): Vector3[] {
    const e = this.extents.get(l.id) ?? this.extentOf(l);
    if (!e) return [];
    const a = (l.rot * Math.PI) / 180, r = this.radiusAt(l.y), vC = vOfY(this.frame, l.y);
    const corners: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    const out: Vector3[] = [];
    for (let k = 0; k < 4; k++) {
      const [ax, ay] = corners[k]!, [bx, by] = corners[(k + 1) % 4]!;
      for (let i = 0; i < n; i++) {
        const t = i / n;
        const x = ((ax + (bx - ax) * t) * e.w) / 2, y = ((ay + (by - ay) * t) * e.h) / 2;
        const dx = x * Math.cos(a) - y * Math.sin(a), dy = x * Math.sin(a) + y * Math.cos(a);
        const q = ((this.frame.frontU + (l.turn + (dx / (2 * Math.PI * r)) * 360) / 360) % 1) * 2 * Math.PI;
        const p = profileAt(this.frame, Math.min(1, Math.max(0, vC + dy / this.frame.metersPerV)));
        // Un peu au-dessus du verre (1 %) : le contour ne passe pas sous la surface.
        out.push(new Vector3(p.r * 1.01 * Math.sin(q), p.y, p.r * 1.01 * Math.cos(q)));
      }
    }
    return out;
  }

  /**
   * Étiquette d'origine (C13) en calques : filets, marque en cursive, slogan, mentions, code-barres et pied de page,
   * aux places de l'ancienne étiquette (30 × 15 cm de scène, bas à `bottom`).
   */
  classic(bottom: number): Layer[] {
    const k = 0.3 / 2048;                                    // m par px de l'ancienne texture 2048 × 1024
    const yC = bottom + 0.075, r = this.radiusAt(yC);
    const at = (px: number, py: number): { turn: number; y: number } => ({ turn: ((px - 1024) * k / (2 * Math.PI * r)) * 360, y: yC - (py - 512) * k });
    const ui = 'segoe-ui';
    return [
      newLayer('rule', { id: 'filet-haut', ...at(1024, 121), width: 1608 * k, size: 22 * k }),
      newLayer('text', { id: 'marque', ...at(1024, 440), text: LABEL_TEXT.brand, font: 'segoe-script', weight: 400, italic: true, size: 290 * k }),
      newLayer('text', { id: 'slogan', ...at(1024, 616), text: LABEL_TEXT.slogan, font: ui, weight: 600, size: 70 * k }),
      newLayer('rule', { id: 'filet-milieu', ...at(1024, 694), width: 928 * k, size: 8 * k }),
      newLayer('text', { id: 'mentions', ...at(710, 846), text: LABEL_TEXT.mentions.join('\n'), font: ui, weight: 400, size: 30 * k, align: 'left' }),
      newLayer('barcode', { id: 'code-barres', ...at(1650, 834), width: 360 * k, size: 172 * k }),
      newLayer('text', { id: 'pied', ...at(1024, 973), text: LABEL_TEXT.footer, font: ui, weight: 600, size: 34 * k }),
    ];
  }

  dispose(): void { this.ink.dispose(); this.finish.dispose(); this.centers?.dispose(); }
}
