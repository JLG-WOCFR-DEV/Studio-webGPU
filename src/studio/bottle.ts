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

export interface BottleOptions {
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

export function createBottle(opts: BottleOptions = {}): Bottle {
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
  };
}
