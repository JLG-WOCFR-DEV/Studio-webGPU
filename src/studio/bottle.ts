// Bouteille de soda et capsule, procédurales (C9). Silhouette ORIGINALE : aucune forme de marque existante.
//
// Unités : le profil est dessiné en fractions de la hauteur totale H (capsule comprise, H = 1), puis mis à
// l'échelle : H_m = 0,25 m × scale (défaut 4, soit ≈ 1 m dans le lab). Rayon max du corps : 0,12 H.
//
// Le verre est un volume PLEIN et fermé : le profil part de l'axe au fond et revient à l'axe au sommet du goulot.
// Le liquide et l'air seront des milieux à l'intérieur de ce volume (C10), pas des maillages séparés.
//
// UV : uv.x = angle / 2π (couture en u = 0/1 : sommets dupliqués par LatheGeometry) ; uv.y = abscisse curviligne
// normalisée du profil, du bas vers le haut. Le profil est rééchantillonné à longueur d'arc constante : LatheGeometry
// met alors uv.y = j/(n-1), égal à cette abscisse normalisée. metersPerV = longueur du profil en mètres.

import { BufferAttribute, BufferGeometry, LatheGeometry, Vector2 } from 'three/webgpu';
import { SILHOUETTES } from './silhouettes.js';
import { CEDEA_MODELS, createCedeaBottle, isCedea, type CedeaModel } from './cedea.js';

/**
 * Modèles : `c9` (défaut, bouteille d'origine, tests du lab), `studio` (même corps, goulot à bague et capsule couronne
 * à 21 plis évasés), et quatre silhouettes extraites de « Wine Bottles 01 » (Poly Haven, CC0 ; capsule de surbouchage).
 */
export type BottleModel = 'c9' | 'studio' | 'bordelaise' | 'alsacienne' | 'bourguignonne' | 'champenoise' | CedeaModel;
export const BOTTLE_MODELS: readonly BottleModel[] = ['studio', 'c9', 'bordelaise', 'alsacienne', 'bourguignonne', 'champenoise', ...CEDEA_MODELS];

export interface BottleOptions {
  /** Modèle (défaut `c9`). */
  model?: BottleModel;
  /** Hauteur totale = 0,25 m × scale (défaut 4 : ≈ 1 m dans le lab). */
  scale?: number;
  /** Nombre de crans de la jupe de la capsule (défaut 21). */
  crimpTeeth?: number;
  /** Amplitude radiale des crans, fraction du rayon (défaut 0,04). */
  crimpDepth?: number;
}

export interface Bottle {
  /** Volume plein du verre (LatheGeometry, 128 segments, 256 points de profil). */
  glass: BufferGeometry;
  /** Capsule couronne : dessus bombé, jupe crantée et évasée vers le bas. */
  cap: BufferGeometry;
  /** Profil du verre en mètres, du bas vers le haut, équidistant (longueur d'arc). */
  profile: Vector2[];
  /** Longueur totale du profil du verre, en mètres : Δv × metersPerV ≈ abscisse curviligne en mètres. */
  metersPerV: number;
  /** Hauteur totale en mètres, capsule comprise. */
  height: number;
  /** Rayon maximal du corps, en mètres. */
  radius: number;
  /** Niveau de remplissage prévu (C10) : hauteur en mètres depuis la base du verre, dans l'épaule. */
  liquid: { fillHeight: number };
  /** Modèle construit. */
  model: BottleModel;
  /** Capsule couronne (métal) ou de surbouchage (feuille). */
  capKind: 'couronne' | 'surbouchage' | 'vis';
  /** Bas de l'étiquette (m depuis la base du verre) : sur la partie droite du corps. */
  labelBottom: number;
}

/** Point de profil : [rayon, hauteur, poids des crans] en fractions de H. Le poids (0..1) module les crans. */
type Pt = [number, number, number];

const GLASS_SEGMENTS = 128;
const GLASS_POINTS = 256;
const CAP_POINTS = 96;
const CAP_SEGMENTS_PER_TOOTH = 16;

const bump = (y: number, c: number): number => Math.exp(-(((y - c) / 0.045) ** 2));

/** Courbe de Bézier de degré quelconque, échantillonnée en n+1 points (extrémités incluses). */
function bezier(ctrl: readonly Pt[], n: number): Pt[] {
  const out: Pt[] = [];
  for (let k = 0; k <= n; k++) {
    const t = k / n;
    let pts: Pt[] = ctrl.map((p): Pt => [p[0], p[1], p[2]]);
    while (pts.length > 1) {
      const next: Pt[] = [];
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i]!, b = pts[i + 1]!;
        next.push([(1 - t) * a[0] + t * b[0], (1 - t) * a[1] + t * b[1], (1 - t) * a[2] + t * b[2]]);
      }
      pts = next;
    }
    out.push(pts[0]!);
  }
  return out;
}

/** Concatène des tronçons ; le premier point d'un tronçon est omis s'il coïncide avec le dernier. */
function join(parts: Pt[][]): Pt[] {
  const out: Pt[] = [];
  for (const part of parts) {
    for (const p of part) {
      const last = out[out.length - 1];
      if (last && last[0] === p[0] && last[1] === p[1]) continue;
      out.push(p);
    }
  }
  return out;
}

function polyLength(pts: readonly Pt[]): number {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]);
  return s;
}

/** Rééchantillonne une polyligne en n points à longueur d'arc constante (extrémités incluses). */
function resampleByArc(pts: readonly Pt[], n: number): Pt[] {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1]! + Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]));
  const total = cum[cum.length - 1]!;
  const out: Pt[] = [];
  let seg = 0;
  for (let k = 0; k < n; k++) {
    const s = (k / (n - 1)) * total;
    while (seg < pts.length - 2 && cum[seg + 1]! < s) seg++;
    const s0 = cum[seg]!, s1 = cum[seg + 1]!;
    const t = s1 > s0 ? (s - s0) / (s1 - s0) : 0;
    const a = pts[seg]!, b = pts[seg + 1]!;
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
  }
  return out;
}

/**
 * Profil du verre (fractions de H), du fond vers le goulot. Fond concave (centre à 0,026, anneau d'appui à 0),
 * corps, épaule, goulot, bague, lèvre, sommet. Tous les raccords sont tangents (aucun angle vif) : une arête
 * anguleuse fausserait la mesure d'abscisse curviligne par les cordes des points rééchantillonnés.
 */
function glassProfile(): Pt[] {
  const body: Pt[] = [];
  for (let k = 0; k <= 120; k++) {
    const y = 0.024 + ((0.6 - 0.024) * k) / 120;
    // Deux renflements doux (ceinture) sur un corps cylindrique de rayon 0,12.
    body.push([0.12 + 0.004 * (bump(y, 0.22) + bump(y, 0.4)), y, 0]);
  }
  return join([
    bezier([[0, 0.026, 0], [0.04, 0.02, 0], [0.09, 0, 0], [0.1, 0, 0]], 24), // fond concave jusqu'à l'anneau d'appui
    bezier([[0.1, 0, 0], [0.116, 0, 0], [0.12, 0.012, 0], [0.12, 0.024, 0]], 12), // arrondi du pied
    body,
    bezier([[0.12, 0.6, 0], [0.12, 0.74, 0], [0.036, 0.8, 0], [0.036, 0.86, 0]], 60), // épaule
    bezier([[0.036, 0.86, 0], [0.036, 0.906, 0]], 4),                     // goulot droit
    bezier([[0.036, 0.906, 0], [0.036, 0.912, 0], [0.039, 0.912, 0], [0.039, 0.918, 0]], 8), // bague sous la capsule
    bezier([[0.039, 0.918, 0], [0.039, 0.928, 0]], 4),
    bezier([[0.039, 0.928, 0], [0.039, 0.94, 0], [0.036, 0.946, 0], [0.03, 0.946, 0]], 8), // lèvre arrondie
    bezier([[0.03, 0.946, 0], [0, 0.946, 0]], 6),                         // sommet fermé sur l'axe
  ]);
}

/**
 * Profil de la capsule (fractions de H), de l'axe sous le couvercle vers l'axe au sommet.
 * Poids 1 sur la jupe extérieure (crans), 0 ailleurs ; le poids s'éteint dans la couronne.
 */
function capProfile(): Pt[] {
  return join([
    bezier([[0, 0.948, 0], [0.0395, 0.948, 0]], 6),                       // dessous du couvercle
    bezier([[0.0395, 0.948, 0], [0.0395, 0.925, 0]], 8),                  // paroi intérieure de la jupe
    bezier([[0.0395, 0.925, 0], [0.0445, 0.925, 1]], 6),                  // bord inférieur évasé
    bezier([[0.0445, 0.925, 1], [0.0438, 0.945, 1], [0.0425, 0.958, 1], [0.0425, 0.972, 1]], 16), // jupe
    bezier([[0.0425, 0.972, 1], [0.0428, 0.983, 0.6], [0.04, 0.997, 0.2], [0, 1, 0]], 28),        // couronne
  ]);
}

/**
 * Crans : r_i,j = r_j · (1 + depth · w_j · cos(teeth · φ_i)). Les normales sont recalculées, puis moyennées
 * sur la couture (sommets u = 0 et u = 1) pour que le lissage ne laisse pas de trait.
 */
function applyCrimp(geo: LatheGeometry, radii: readonly number[], weights: readonly number[], teeth: number, depth: number, segments: number): void {
  const pos = geo.attributes.position as BufferAttribute;
  const nor = geo.attributes.normal as BufferAttribute;
  const n = radii.length;
  for (let i = 0; i <= segments; i++) {
    const phi = (i / segments) * Math.PI * 2;
    for (let j = 0; j < n; j++) {
      const r = radii[j]! * (1 + depth * weights[j]! * Math.cos(teeth * phi));
      pos.setXYZ(i * n + j, r * Math.sin(phi), pos.getY(i * n + j), r * Math.cos(phi));
    }
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  for (let j = 0; j < n; j++) {
    const a = j, b = segments * n + j;
    const x = nor.getX(a) + nor.getX(b), y = nor.getY(a) + nor.getY(b), z = nor.getZ(a) + nor.getZ(b);
    const len = Math.hypot(x, y, z) || 1;
    nor.setXYZ(a, x / len, y / len, z / len);
    nor.setXYZ(b, x / len, y / len, z / len);
  }
  nor.needsUpdate = true;
}

/**
 * Profil du modèle `studio` : fond et corps de C9, épaule plus courte, goulot conique plus large et bague de verre
 * (bague de transfert puis lèvre ronde) aux proportions d'une bague couronne de 26 mm ; sommet du verre à 0,997 H,
 * sous la capsule.
 */
function studioGlassProfile(): Pt[] {
  const body: Pt[] = [];
  for (let k = 0; k <= 110; k++) {
    const y = 0.024 + ((0.57 - 0.024) * k) / 110;
    body.push([0.12 + 0.004 * (bump(y, 0.22) + bump(y, 0.4)), y, 0]);
  }
  return join([
    bezier([[0, 0.03, 0], [0.04, 0.024, 0], [0.09, 0, 0], [0.1, 0, 0]], 24),
    bezier([[0.1, 0, 0], [0.116, 0, 0], [0.12, 0.012, 0], [0.12, 0.024, 0]], 12),
    body,
    bezier([[0.12, 0.57, 0], [0.12, 0.7, 0], [0.056, 0.74, 0], [0.054, 0.8, 0]], 64),                 // épaule
    bezier([[0.054, 0.8, 0], [0.0525, 0.87, 0], [0.0495, 0.93, 0], [0.0495, 0.944, 0]], 24),          // goulot conique
    bezier([[0.0495, 0.944, 0], [0.0495, 0.949, 0], [0.0556, 0.948, 0], [0.0556, 0.954, 0]], 10),     // bague de transfert
    bezier([[0.0556, 0.954, 0], [0.0556, 0.958, 0]], 4),
    bezier([[0.0556, 0.958, 0], [0.0556, 0.963, 0], [0.051, 0.963, 0], [0.051, 0.967, 0]], 10),
    bezier([[0.051, 0.967, 0], [0.051, 0.975, 0]], 4),
    bezier([[0.051, 0.975, 0], [0.051, 0.979, 0], [0.0548, 0.978, 0], [0.0548, 0.984, 0]], 10),       // lèvre
    bezier([[0.0548, 0.984, 0], [0.0548, 0.989, 0]], 4),
    bezier([[0.0548, 0.989, 0], [0.0548, 0.996, 0], [0.05, 0.997, 0], [0.044, 0.997, 0]], 10),
    bezier([[0.044, 0.997, 0], [0, 0.997, 0]], 8),
  ]);
}

/**
 * Capsule couronne (modèle `studio`) : dessus plat légèrement bombé, arrondi, jupe courte qui s'évase vers le bas, bord
 * roulé, tôle de 1,5 ‰ H. Poids = amplitude des plis : 0 sur le dessus, 1 au bas de la jupe (dedans comme dehors).
 * De l'axe sous le couvercle vers l'axe au sommet (même sens que C9 : normales vers l'extérieur).
 */
function crownProfile(): Pt[] {
  return join([
    bezier([[0, 0.9985, 0], [0.055, 0.9985, 0]], 8),                                                    // dessous du couvercle
    bezier([[0.055, 0.9985, 0], [0.0566, 0.9985, 0], [0.0566, 0.996, 0.1], [0.0566, 0.993, 0.15]], 8),
    bezier([[0.0566, 0.993, 0.15], [0.0566, 0.985, 0.4], [0.0572, 0.979, 0.8], [0.0592, 0.9738, 1]], 18), // jupe, dedans
    bezier([[0.0592, 0.9738, 1], [0.06, 0.9728, 1], [0.0612, 0.9732, 1], [0.0614, 0.9745, 1]], 8),       // bord roulé
    bezier([[0.0614, 0.9745, 1], [0.06, 0.98, 0.8], [0.0594, 0.986, 0.4], [0.0594, 0.993, 0.15]], 20),   // jupe, dehors
    bezier([[0.0594, 0.993, 0.15], [0.0594, 0.9975, 0.05], [0.0585, 1, 0], [0.054, 1, 0]], 12),          // arrondi du dessus
    bezier([[0.054, 1, 0], [0.03, 1.0006, 0], [0, 1.0008, 0]], 10),                                      // dessus bombé
  ]);
}

/**
 * Plis de la capsule couronne : pli f = signe(c)·|c|^0,6 avec c = cos(dents·φ) (crêtes larges, creux francs),
 * r = r_j · (1 + depth · w_j · f) ; le bord bas descend sous les crêtes (festons) : y −= 0,0016 · w_j³ · (f + 1) / 2.
 */
function applyCrown(geo: LatheGeometry, pts: readonly Pt[], H: number, teeth: number, depth: number, segments: number): void {
  const pos = geo.attributes.position as BufferAttribute;
  const n = pts.length;
  for (let i = 0; i <= segments; i++) {
    const phi = (i / segments) * Math.PI * 2;
    const c = Math.cos(teeth * phi), f = Math.sign(c) * Math.abs(c) ** 0.6;
    for (let j = 0; j < n; j++) {
      const [r0, y0, w] = pts[j]!;
      const r = r0 * H * (1 + depth * w * f);
      const y = (y0 - 0.0016 * w ** 3 * (f + 1) / 2) * H;
      pos.setXYZ(i * n + j, r * Math.sin(phi), y, r * Math.cos(phi));
    }
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  seamNormals(geo, n, segments);
}

/** Normales moyennées sur la couture (sommets u = 0 et u = 1) : pas de trait au lissage. */
function seamNormals(geo: LatheGeometry, n: number, segments: number): void {
  const nor = geo.attributes.normal as BufferAttribute;
  for (let j = 0; j < n; j++) {
    const a = j, b = segments * n + j;
    const x = nor.getX(a) + nor.getX(b), y = nor.getY(a) + nor.getY(b), z = nor.getZ(a) + nor.getZ(b);
    const len = Math.hypot(x, y, z) || 1;
    nor.setXYZ(a, x / len, y / len, z / len);
    nor.setXYZ(b, x / len, y / len, z / len);
  }
  nor.needsUpdate = true;
}

/**
 * Profil d'une silhouette importée : fond rentrant (piqûre) de l'axe à l'anneau d'appui, profil extérieur du modèle,
 * fermeture sur l'axe au sommet de la lèvre.
 */
function silhouetteGlassProfile(glass: readonly [number, number][]): Pt[] {
  const first = glass[0]!, last = glass[glass.length - 1]!;
  const r0 = first[0];
  return join([
    bezier([[0, 0.05, 0], [0.35 * r0, 0.045, 0], [0.75 * r0, 0, 0], [0.85 * r0, 0, 0]], 24),
    bezier([[0.85 * r0, 0, 0], [0.95 * r0, 0, 0], [r0, first[1] * 0.5, 0], [r0, first[1], 0]], 8),
    glass.map(([r, y]): Pt => [r, y, 0]),
    bezier([[last[0], last[1], 0], [0.7 * last[0], last[1] + 0.0015, 0], [0, last[1] + 0.0015, 0]], 8),
  ]);
}

/** Bas de l'étiquette (m) : 0,02 H sous la fin de la partie droite du corps (rayon ≥ 97 % du maximum), au plus 0,36 H. */
function labelBottomOf(profile: readonly Vector2[], H: number, labelHeight: number): number {
  const rmax = Math.max(...profile.map((p) => p.x));
  let top = 0;
  for (const p of profile) if (p.x >= 0.97 * rmax && p.y < 0.8 * H) top = Math.max(top, p.y);
  return Math.min(0.36 * H, Math.max(0.06 * H, top - labelHeight - 0.02 * H));
}

/** Jeu minimal entre la feuille de surbouchage et le verre (fraction de H). */
const SEAL_CLEARANCE = 0.0005;

/** Rayon d'un profil [rayon, hauteur] (hauteurs croissantes) à la hauteur y, interpolé ; bornes prolongées. */
function radiusAt(profile: readonly [number, number][], y: number): number {
  let k = 1;
  while (k < profile.length - 1 && profile[k]![1] < y) k++;
  const [r0, y0] = profile[k - 1]!, [r1, y1] = profile[k]!;
  return r0 + (r1 - r0) * Math.min(1, Math.max(0, (y - y0) / (y1 - y0)));
}

/** Hauteur de l'étiquette du studio (m, pour une bouteille de 1 m) : celle de assemble.ts. */
const LABEL_HEIGHT = 0.15;

/** Modèles autres que C9 : verre (LatheGeometry, mêmes résolutions) et capsule du modèle. */
function createModel(model: Exclude<BottleModel, 'c9'>, scale: number): Bottle {
  const H = 0.25 * scale;
  const sil = model === 'studio' ? null : SILHOUETTES.find((s) => s.id === model);
  if (model !== 'studio' && !sil) throw new Error(`Modèle de bouteille inconnu : ${model}`);
  const gp = sil ? silhouetteGlassProfile(sil.glass) : studioGlassProfile();
  const gLen = polyLength(gp);
  const profile = resampleByArc(gp, GLASS_POINTS).map(([r, y]) => new Vector2(r * H, y * H));
  const glass = new LatheGeometry(profile, GLASS_SEGMENTS);
  glass.name = 'bouteille-verre';

  let cap: LatheGeometry, fill: number;
  if (!sil) {
    const teeth = 21, segments = teeth * 24;
    const cp = resampleByArc(crownProfile(), 128);
    cap = new LatheGeometry(cp.map(([r, y]) => new Vector2(r * H, y * H)), segments);
    applyCrown(cap, cp, H, teeth, 0.045, segments);
    fill = 0.66;
  } else {
    // Capsule de surbouchage : profil extérieur, du bas (rayon du verre) au sommet, fermé sur l'axe.
    // Les deux silhouettes extraites se touchent sur la lèvre (écart ≤ 0,2 ‰ H, parfois négatif) : la feuille est
    // repoussée à SEAL_CLEARANCE au-dessus du verre, sinon la lèvre (et ses gouttes) perce le haut de la capsule.
    const seal = sil.seal.map(([r, y]): [number, number] => [Math.max(r, radiusAt(sil.glass, y) + SEAL_CLEARANCE), y]);
    const s0 = seal[0]!, s1 = seal[seal.length - 1]!;
    const sp: Pt[] = join([
      [[s0[0] * 0.985, s0[1] - 0.002, 0]],   // bord bas rentré contre le verre
      seal.map(([r, y]): Pt => [r, y, 0]),
      bezier([[s1[0], s1[1], 0], [s1[0] * 0.6, s1[1] + 0.002, 0], [0, s1[1] + 0.002, 0]], 8),
    ]);
    const cp = resampleByArc(sp, 96);
    cap = new LatheGeometry(cp.map(([r, y]) => new Vector2(r * H, y * H)), 128);
    seamNormals(cap, cp.length, 128);
    // Pôle du dessus : LatheGeometry y fait tourner la normale du dernier segment avec φ (point brillant au centre).
    const nor = cap.attributes.normal as BufferAttribute;
    for (let i = 0; i <= 128; i++) nor.setXYZ(i * cp.length + cp.length - 1, 0, 1, 0);
    // Le vin monte dans le goulot, sous la capsule : la ligne de remplissage reste visible, 0,03 H sous son bord.
    fill = Math.min(sil.fill, s0[1] - 0.03);
  }
  cap.name = 'bouteille-capsule';
  return {
    glass, cap, profile, metersPerV: gLen * H, height: H,
    radius: Math.max(...profile.map((p) => p.x)),
    liquid: { fillHeight: fill * H },
    model, capKind: sil ? 'surbouchage' : 'couronne',
    // Le modèle studio garde le corps de C9 : même étiquette (0,36 H), celle que règlent les plans et les tests du studio.
    labelBottom: sil ? labelBottomOf(profile, H, LABEL_HEIGHT * scale / 4) : 0.36 * H,
  };
}

export function createBottle(opts: BottleOptions = {}): Bottle {
  const model = opts.model ?? 'c9';
  if (isCedea(model)) return createCedeaBottle(model, opts.scale ?? 4);
  if (model !== 'c9') return createModel(model, opts.scale ?? 4);
  const scale = opts.scale ?? 4;
  const teeth = opts.crimpTeeth ?? 21;
  const depth = opts.crimpDepth ?? 0.04;
  const H = 0.25 * scale; // mètres

  // Verre : profil équidistant en longueur d'arc, puis LatheGeometry (uv.y = j/(n-1) = abscisse normalisée).
  const gp = glassProfile();
  const gLen = polyLength(gp);
  const gRes = resampleByArc(gp, GLASS_POINTS);
  const profile = gRes.map(([r, y]) => new Vector2(r * H, y * H));
  const glass = new LatheGeometry(profile, GLASS_SEGMENTS);
  glass.name = 'bouteille-verre';

  // Capsule : LatheGeometry, puis crans sur la jupe.
  const cp = resampleByArc(capProfile(), CAP_POINTS);
  const capSegments = teeth * CAP_SEGMENTS_PER_TOOTH;
  const cap = new LatheGeometry(cp.map(([r, y]) => new Vector2(r * H, y * H)), capSegments);
  applyCrimp(cap, cp.map((p) => p[0] * H), cp.map((p) => p[2]), teeth, depth, capSegments);
  cap.name = 'bouteille-capsule';

  return {
    glass,
    cap,
    profile,
    metersPerV: gLen * H,
    height: H,
    radius: 0.12 * H,
    liquid: { fillHeight: 0.66 * H },
    model: 'c9', capKind: 'couronne', labelBottom: 0.36 * scale / 4,
  };
}

/**
 * Silhouette relevée sur une photo (C23, références réelles, données hors dépôt) : profil extérieur du verre en
 * fractions de la hauteur totale H (capsule comprise), du pied vers la lèvre, hauteurs croissantes ; remplissage
 * (fraction de H) et bas de l'étiquette (fraction de H).
 */
export interface CrownSilhouette {
  glass: readonly (readonly [number, number])[];
  fill: number;
  labelBottom: number;
}

/**
 * Bouteille à capsule couronne d'après une silhouette relevée : fond rentrant et fermeture de la lèvre comme les
 * silhouettes importées, capsule couronne du modèle `studio` mise à l'échelle du rayon de la lèvre (même rapport capsule
 * / lèvre) et posée sur le haut du verre. Modèle rendu : `c9` (capsule couronne, sans l'anneau imprimé du modèle studio).
 */
export function createCrownBottle(sil: CrownSilhouette, scale = 4): Bottle {
  const H = 0.25 * scale;
  const gp = silhouetteGlassProfile(sil.glass.map(([r, y]) => [r, y] as [number, number]));
  const gLen = polyLength(gp);
  const profile = resampleByArc(gp, GLASS_POINTS).map(([r, y]) => new Vector2(r * H, y * H));
  const glass = new LatheGeometry(profile, GLASS_SEGMENTS);
  glass.name = 'bouteille-verre';
  const last = sil.glass[sil.glass.length - 1]!;
  // Capsule du modèle studio : lèvre de rayon 0,0548 H, dessous de la capsule à 0,9985 H (verre à 0,997 H).
  const k = last[0] / 0.0548, top = last[1] + 0.0015 * k;
  const teeth = 21, segments = teeth * 24;
  const cp = resampleByArc(crownProfile(), 128).map(([r, y, w]): Pt => [r * k, top + (y - 0.9985) * k, w]);
  const cap = new LatheGeometry(cp.map(([r, y]) => new Vector2(r * H, y * H)), segments);
  applyCrown(cap, cp, H, teeth, 0.045, segments);
  cap.name = 'bouteille-capsule';
  return {
    glass, cap, profile, metersPerV: gLen * H, height: H,
    radius: Math.max(...profile.map((p) => p.x)),
    liquid: { fillHeight: sil.fill * H },
    model: 'c9', capKind: 'couronne', labelBottom: sil.labelBottom * H,
  };
}
