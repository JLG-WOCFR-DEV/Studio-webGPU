// Flacon de parfum « For Her » (Rabanne ; catégorie « Parfums » du studio), modélisé dans Blender
// (tools/parfum-blender.py, rendu de référence shots/parfum-for-her.png) : corps en cristal taillé comme une pierre,
// bague, col et capot dorés. Comme le verre tulipe, le corps est un volume plein : le jus ambré, le fond de cristal
// clair et le haut fumé sont le milieu composite (C10) selon la hauteur, pas des maillages imbriqués.
//
// Corps : antiprisme taillé, anneaux de N sommets (RINGS, décalage d'un demi-pas d'un anneau à l'autre), facettes
// triangulaires planes (normales par face), faces plates en haut et en bas. RINGS, WOBBLE et les profils dorés sont
// ceux du script Blender : les garder identiques.
//
// Chaînon (signature du flacon) : une attache étroite (deux tiges jointes) part de la bague, descend le long de la
// couronne et tient un gros maillon ovale posé devant la face avant ; tubes dorés fusionnés au capot. La marque est
// gravée sur le col (`engraveBrand`) : masque de texte en canevas, plus sombre et satiné que l'or poli.
//
// Unités : mètres ici (× SCALE dans objects.ts), Y vers le haut, base du flacon à y = 0, face avant vers +Z.
import {
  BufferAttribute, BufferGeometry, CanvasTexture, CatmullRomCurve3, ExtrudeGeometry, LatheGeometry, NoColorSpace, Path, Shape,
  TorusGeometry, TubeGeometry, Vector2, Vector3,
  MeshPhysicalNodeMaterial, type Texture,
} from 'three/webgpu';
import {
  atan, dot, float, fract, length, materialColor, materialRoughness, max, mix, normalLocal, normalView, pow, positionLocal, sin, step,
  texture, vec2, vec3,
} from 'three/tsl';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/** Hauteur du corps en cristal, rayon à la ceinture, sommets par anneau. */
export const PERFUME_BODY_HEIGHT = 0.096;
const R = 0.0353, N = 8;
/**
 * Anneaux du fond au col : hauteur / hauteur du corps, rayon / R, décalage en demi-pas. Taille des photos : base claire
 * en pointes (fond, chanfrein, haut du fond épais), deux rangs de losanges jusqu'à la ceinture (0,64), couronne en
 * cerf-volant jusqu'au col. Profil convexe.
 */
const RINGS: readonly [number, number, 0 | 1][] = [
  [0.000, 0.70, 0], [0.030, 0.74, 1], [0.170, 0.82, 0], [0.400, 0.92, 1], [0.640, 1.00, 0], [0.820, 0.93, 1],
  [0.940, 0.66, 0], [1.000, 0.48, 1],
];
/** Taille irrégulière : rayon × (1 + WOBBLE·sin(3θ + 1,7·j)). */
const WOBBLE = 0.035;
/**
 * Arêtes adoucies (verre poli au feu) : chanfrein de 0,5 mm entre facettes, aux normales interpolées d'une facette à
 * l'autre (arrondi à l'éclairage) ; limité à 40 % du rayon inscrit des petites facettes.
 */
const CHAMFER = 0.0005;
/**
 * Fond intérieur du jus presque plat, à peine relevé vers les parois : il remonte de BOWL × r² (m, r en m), ≈ 2 mm à
 * 2,8 cm de l'axe, comme sur les photos (fond droit, coins arrondis). 11 (≈ 9 mm) dessinait une cuvette exagérée.
 */
export const PERFUME_BOWL = 2.5;
/** Jus (hauteurs relatives au corps) : fond épais en cristal clair, haut fumé (bande sombre) jusqu'au col. */
export const PERFUME_JUICE_BOTTOM = 0.17, PERFUME_SMOKE_FROM = 0.62;
/**
 * Collerette, bague, col et capot dorés : profil (r, y au-dessus du corps), d'un seul tenant. Collerette plate de
 * 0,8 mm sous la bague ; filet entre le col et le capot ; chanfrein en haut du capot.
 */
const GOLD_PROFILE: readonly [number, number][] = [
  [0.0, 0.0], [0.0172, 0.0], [0.0174, 0.0004], [0.0170, 0.0008], [0.0182, 0.0010], [0.0193, 0.0018], [0.0197, 0.0038],
  [0.0193, 0.0058], [0.0180, 0.0070], [0.0165, 0.0073], [0.0158, 0.0073], [0.0160, 0.0076], [0.0160, 0.0124],
  [0.0157, 0.0127], [0.0154, 0.0129], [0.0154, 0.0131], [0.0161, 0.0134], [0.0161, 0.0400], [0.0158, 0.0408],
  [0.0150, 0.0412], [0.0, 0.0413],
];
/** Marque gravée sur le col : bande (y au-dessus du corps), rayon du col, longueur d'arc du texte. */
const BRAND = { y0: 0.0080, y1: 0.0120, radius: 0.0160, arc: 0.0200 };
/** Monogramme du dessus du capot : bas du disque plat (y au-dessus du corps), demi-côté du carré du dessin. */
const MONOGRAM = { y: 0.0411, half: 0.0095 };
/** Maillon ovale : demi-largeur et demi-hauteur de l'axe du tube, rayon du tube, centre (y), jeu devant la face. */
const LINK = { a: 0.0105, b: 0.0172, tube: 0.0023, y: 0.0608, gap: 0.0004 };
/** Attache : demi-écart des tiges, rayon des tiges, haut (y au-dessus du corps, z devant la bague), jeu sur la couronne. */
const STAPLE = { a: 0.0024, tube: 0.0009, top: 0.0030, topZ: 0.0210, clear: 0.0013 };
/**
 * Maillon serti de « Pure Diamonds » (gros plan) : bande plate (largeur, épaisseur, adoucissement des arêtes) ; 20
 * emplacements de pierres sur son axe, les deux du haut vides ; diamètre des pierres / largeur de la bande.
 */
const BAND = { width: 0.0066, depth: 0.0028, bevel: 0.0004, slots: 20, stone: 0.62 };

function ringVertex(j: number, i: number, scale: number): Vector3 {
  const [zr, rr, half] = RINGS[j]!;
  const t = (2 * Math.PI * (i + 0.5 * half)) / N;
  const r = rr * R * (1 + WOBBLE * Math.sin(3 * t + 1.7 * j)) * scale;
  return new Vector3(r * Math.cos(t), zr * PERFUME_BODY_HEIGHT * scale, -r * Math.sin(t));
}

/** Facettes du corps : sommets (anneau j, index i → j·N + i ; fond N·anneaux, col +1), triangles orientés vers l'extérieur. */
function bodyFacets(scale: number): { verts: Vector3[]; tris: [number, number, number][] } {
  const last = RINGS.length - 1, nRing = RINGS.length * N;
  const verts: Vector3[] = [];
  for (let j = 0; j <= last; j++) for (let i = 0; i < N; i++) verts.push(ringVertex(j, i, scale));
  verts.push(new Vector3(0, 0, 0), new Vector3(0, PERFUME_BODY_HEIGHT * scale, 0));
  const v = (j: number, i: number): number => j * N + (i % N);
  const raw: [number, number, number][] = [];
  for (let j = 0; j < last; j++) {
    const a = RINGS[j]![2], b = RINGS[j + 1]![2];
    for (let i = 0; i < N; i++) {
      if (b > a) raw.push([v(j, i), v(j, i + 1), v(j + 1, i)], [v(j + 1, i), v(j, i + 1), v(j + 1, i + 1)]);
      else if (b < a) raw.push([v(j, i), v(j, i + 1), v(j + 1, i + 1)], [v(j + 1, i), v(j, i), v(j + 1, i + 1)]);
      else raw.push([v(j, i), v(j, i + 1), v(j + 1, i + 1)], [v(j, i), v(j + 1, i + 1), v(j + 1, i)]);
    }
  }
  for (let i = 0; i < N; i++) raw.push([nRing, v(0, i + 1), v(0, i)], [nRing + 1, v(last, i), v(last, i + 1)]);
  return { verts, tris: orientOutward(verts, raw, new Vector3(0, 0.5 * PERFUME_BODY_HEIGHT * scale, 0)) };
}

/** Volume convexe : un triangle dont la normale regarde vers `centre` est retourné (sommets permutés). */
export function orientOutward(verts: readonly Vector3[], raw: readonly [number, number, number][], centre: Vector3): [number, number, number][] {
  const e1 = new Vector3(), e2 = new Vector3(), c = new Vector3();
  return raw.map(([p, q, r]): [number, number, number] => {
    e1.subVectors(verts[q]!, verts[p]!); e2.subVectors(verts[r]!, verts[p]!);
    c.copy(verts[p]!).add(verts[q]!).add(verts[r]!).divideScalar(3).sub(centre);
    return e1.cross(e2).dot(c) < 0 ? [p, r, q] : [p, q, r];
  });
}

/**
 * Corps facetté aux arêtes adoucies (non indexé, sans UV : objects.ts lui donne ses UV cylindriques). Chaque facette est
 * rentrée de la largeur du chanfrein (coin au point à cette distance des deux côtés, sur la bissectrice) et garde sa
 * normale ; une bande relie deux facettes voisines le long de leur arête commune (normales de chaque facette de son
 * côté : l'éclairage s'y arrondit), un éventail ferme le trou laissé à chaque sommet (normale moyenne au centre).
 */
export function perfumeBodyGeometry(scale: number): BufferGeometry {
  const { verts, tris } = bodyFacets(scale);
  return softFacets(verts, tris, CHAMFER * scale);
}

/**
 * Facettes adoucies d'un volume (sommets, triangles orientés vers l'extérieur) : chanfrein de largeur `chamfer` (au plus
 * 40 % du rayon inscrit des petites facettes), normales interpolées d'une facette à l'autre. Non indexé, sans UV.
 */
export function softFacets(verts: readonly Vector3[], tris: readonly [number, number, number][], chamfer: number): BufferGeometry {
  const pos: number[] = [], nrm: number[] = [];
  const emit = (p: Vector3, n: Vector3): void => { pos.push(p.x, p.y, p.z); nrm.push(n.x, n.y, n.z); };
  /** Triangle avec normales par sommet, retourné si son orientation contredit `out` (direction extérieure). */
  const tri = (a: Vector3, na: Vector3, b: Vector3, nb: Vector3, c: Vector3, nc: Vector3, out: Vector3): void => {
    const n = new Vector3().subVectors(b, a).cross(new Vector3().subVectors(c, a));
    if (n.dot(out) < 0) { emit(a, na); emit(c, nc); emit(b, nb); } else { emit(a, na); emit(b, nb); emit(c, nc); }
  };
  const normals = tris.map(([p, q, r]) =>
    new Vector3().subVectors(verts[q]!, verts[p]!).cross(new Vector3().subVectors(verts[r]!, verts[p]!)).normalize());
  // Coins rentrés : corner[f][k] pour le sommet tris[f][k].
  const corners = tris.map((t) => {
    const P = t.map((k) => verts[k]!);
    const per = P[0]!.distanceTo(P[1]!) + P[1]!.distanceTo(P[2]!) + P[2]!.distanceTo(P[0]!);
    const inR = (2 * 0.5 * new Vector3().subVectors(P[1]!, P[0]!).cross(new Vector3().subVectors(P[2]!, P[0]!)).length()) / per;
    const w = Math.min(chamfer, 0.4 * inR);
    return P.map((A, k) => {
      const u1 = P[(k + 1) % 3]!.clone().sub(A).normalize(), u2 = P[(k + 2) % 3]!.clone().sub(A).normalize();
      const sin = new Vector3().crossVectors(u1, u2).length();
      return A.clone().addScaledVector(u1.add(u2), w / Math.max(sin, 1e-4));
    });
  });
  // Facettes rentrées.
  tris.forEach((_, f) => {
    const C = corners[f]!, n = normals[f]!;
    tri(C[0]!, n, C[1]!, n, C[2]!, n, n);
  });
  // Bandes le long des arêtes : chaque arête est partagée par deux facettes.
  const edges = new Map<string, { f: number; a: number; b: number }>();
  tris.forEach((t, f) => {
    for (let k = 0; k < 3; k++) {
      const a = t[k]!, b = t[(k + 1) % 3]!, key = a < b ? `${a}-${b}` : `${b}-${a}`;
      const other = edges.get(key);
      if (!other) { edges.set(key, { f, a: k, b: (k + 1) % 3 }); continue; }
      const g = other.f, nf = normals[f]!, ng = normals[g]!, out = nf.clone().add(ng);
      const ka = t.indexOf(a), kb = t.indexOf(b), ga = tris[g]!.indexOf(a), gb = tris[g]!.indexOf(b);
      const Fa = corners[f]![ka]!, Fb = corners[f]![kb]!, Ga = corners[g]![ga]!, Gb = corners[g]![gb]!;
      tri(Fa, nf, Fb, nf, Gb, ng, out);
      tri(Fa, nf, Gb, ng, Ga, ng, out);
    }
  });
  // Éventails aux sommets : coins des facettes incidentes, rangés autour de la normale moyenne.
  verts.forEach((_, vi) => {
    const inc: { p: Vector3; n: Vector3 }[] = [];
    tris.forEach((t, f) => { const k = t.indexOf(vi); if (k >= 0) inc.push({ p: corners[f]![k]!, n: normals[f]! }); });
    if (inc.length < 3) return;
    const nAvg = inc.reduce((s, x) => s.add(x.n), new Vector3()).normalize();
    const C = inc.reduce((s, x) => s.add(x.p), new Vector3()).divideScalar(inc.length);
    const ax = new Vector3().subVectors(inc[0]!.p, C).projectOnPlane(nAvg).normalize();
    const ay = new Vector3().crossVectors(nAvg, ax);
    const ang = (p: Vector3): number => { const d = p.clone().sub(C); return Math.atan2(d.dot(ay), d.dot(ax)); };
    inc.sort((x, y) => ang(x.p) - ang(y.p));
    for (let k = 0; k < inc.length; k++) {
      const x = inc[k]!, y = inc[(k + 1) % inc.length]!;
      tri(C, nAvg, x.p, x.n, y.p, y.n, nAvg);
    }
  });
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nrm), 3));
  return g;
}

/**
 * Boucle en stade (deux droites, deux demi-cercles) : centre `c`, grand axe `u` (demi-longueur `half`), petit axe `v`
 * (demi-largeur `a`, rayon des demi-cercles), en tube de rayon `tube`.
 */
function stadiumTube(c: Vector3, u: Vector3, v: Vector3, half: number, a: number, tube: number): BufferGeometry {
  const s = half - a, pts: Vector3[] = [];
  const at = (du: number, dv: number): Vector3 => c.clone().addScaledVector(u, du).addScaledVector(v, dv);
  for (let k = 0; k < 6; k++) pts.push(at(-s + (2 * s * k) / 6, a));
  for (let k = 0; k < 12; k++) { const f = (Math.PI * k) / 12; pts.push(at(s + a * Math.sin(f), a * Math.cos(f))); }
  for (let k = 0; k < 6; k++) pts.push(at(s - (2 * s * k) / 6, -a));
  for (let k = 0; k < 12; k++) { const f = (Math.PI * k) / 12; pts.push(at(-s - a * Math.sin(f), -a * Math.cos(f))); }
  return new TubeGeometry(new CatmullRomCurve3(pts, true, 'centripetal'), 192, tube, 20, true);
}

/**
 * Chaînon : maillon ovale dans le plan de la face avant, juste devant le point le plus avancé des anneaux qu'il couvre
 * en hauteur ; attache de la bague au haut du maillon, écartée de `clear` des sommets avant des anneaux qu'elle
 * survole. Le maillon recule s'il le faut pour que l'attache, droite, passe au-dessus de la couronne.
 */
function chainLayout(): { linkZ: number; top: Vector2; bottomY: number } {
  const HB = PERFUME_BODY_HEIGHT;
  const frontOf = (j: number): Vector3 => Array.from({ length: N }, (_, i) => ringVertex(j, i, 1)).reduce((p, q) => (q.z > p.z ? q : p));
  const top = new Vector2(HB + STAPLE.top, STAPLE.topZ);
  const bottomY = LINK.y + LINK.b - 0.0015;
  let front = 0, needZ = 0;
  RINGS.forEach(([zr], j) => {
    const y = zr * HB, f = frontOf(j);
    // Anneaux couverts par le maillon (± son tube) : il passe devant.
    if (y > LINK.y - LINK.b - LINK.tube && y < LINK.y + LINK.b + LINK.tube) front = Math.max(front, f.z);
    // Anneaux survolés par l'attache : z du bas de l'attache pour que sa droite passe à `clear` devant leur sommet.
    if (y > bottomY && y < top.x) needZ = Math.max(needZ, top.y + ((f.z + STAPLE.clear - top.y) * (top.x - bottomY)) / (top.x - y));
  });
  return { linkZ: Math.max(front + LINK.tube + LINK.gap, needZ), top, bottomY };
}

function chainGeometries(scale: number, jeweled: boolean): BufferGeometry[] {
  const { linkZ, top, bottomY } = chainLayout();
  const S = (p: Vector3): Vector3 => p.multiplyScalar(scale);
  if (jeweled) return [wrappingStaple(scale), jeweledBand(scale), ...settings(scale)];
  const t3 = new Vector3(0, top.x, top.y), b3 = new Vector3(0, bottomY, linkZ);
  const axis = t3.clone().sub(b3), half = axis.length() / 2;
  const staple = stadiumTube(S(t3.clone().add(b3).multiplyScalar(0.5)), axis.normalize(), new Vector3(1, 0, 0),
    half * scale, STAPLE.a * scale, STAPLE.tube * scale);
  const link = stadiumTube(S(new Vector3(0, LINK.y, linkZ)), new Vector3(0, 1, 0), new Vector3(1, 0, 0),
    LINK.b * scale, LINK.a * scale, LINK.tube * scale);
  return [link, staple];
}

/**
 * Attache double de « Pure Diamonds » (photo) : elle entoure la barre du haut de la bande sertie, comme un maillon de
 * chaîne. Les deux tiges descendent devant la bande, passent sous la barre dans l'ouverture en reculant vers le flacon,
 * et s'y rejoignent en U derrière le plan de la bande ; en haut, un U les rejoint dans la bague. Une seule boucle fermée.
 */
function wrappingStaple(scale: number): BufferGeometry {
  const { linkZ, top } = chainLayout();
  const a = STAPLE.a, ao = LINK.a + LINK.tube;
  const yOut = LINK.y + (LINK.b - LINK.a) + ao, yIn = yOut - BAND.width;   // bord haut et bord intérieur de la barre
  const back = linkZ - LINK.tube;                                         // dos de la bande
  const zF = back + BAND.depth + STAPLE.tube + 0.0002;                     // devant la bande
  const zB = back + 0.0008;                                                // derrière la barre, dans l'ouverture
  const yLow = yIn - 0.0026;                                               // bas de l'U, sous la barre
  const side = (x: number): [number, number, number][] => [
    [x, top.x, top.y], [x, yOut + 0.0015, zF], [x, yIn + 0.0006, zF], [x, yIn - 0.0012, (zF + zB) / 2 + 0.0004], [x, yLow + 0.0006, zB],
  ];
  const pts: [number, number, number][] = [...side(a)];
  for (let k = 1; k < 8; k++) { const f = (Math.PI * k) / 8; pts.push([a * Math.cos(f), yLow + 0.0006 - 0.8 * a * Math.sin(f), zB]); }
  pts.push(...side(-a).reverse());
  for (let k = 1; k < 8; k++) { const f = Math.PI + (Math.PI * k) / 8; pts.push([a * Math.cos(f), top.x - 0.8 * a * Math.sin(f), top.y]); }
  const curve = new CatmullRomCurve3(pts.map(([x, y, z]) => new Vector3(x * scale, y * scale, z * scale)), true, 'centripetal');
  return new TubeGeometry(curve, 320, STAPLE.tube * scale, 16, true);
}

/** Contour en stade (demi-largeur `a`, demi-longueur droite `s`) centré sur l'origine, dans le plan xy. */
function stadiumPath(target: Shape | Path, a: number, s: number): void {
  target.moveTo(a, -s);
  target.lineTo(a, s);
  target.absarc(0, s, a, 0, Math.PI, false);
  target.lineTo(-a, -s);
  target.absarc(0, -s, a, Math.PI, 2 * Math.PI, false);
}

/**
 * Maillon serti de « Pure Diamonds » (gros plan) : bande d'or plate en stade, même encombrement que le maillon rond,
 * large de BAND.width, épaisse de BAND.depth, arêtes adoucies ; dos sur le dos du maillon rond.
 */
function jeweledBand(scale: number): BufferGeometry {
  const { linkZ } = chainLayout();
  const ao = LINK.a + LINK.tube, s = LINK.b - LINK.a, ai = ao - BAND.width;
  const shape = new Shape();
  stadiumPath(shape, ao, s);
  const hole = new Path();
  stadiumPath(hole, ai, s);
  shape.holes.push(hole);
  const bev = BAND.bevel;
  const g = new ExtrudeGeometry(shape, {
    depth: BAND.depth - 2 * bev, bevelEnabled: true, bevelThickness: bev, bevelSize: bev, bevelSegments: 3, curveSegments: 32,
  });
  g.translate(0, LINK.y, linkZ - LINK.tube + bev);
  g.scale(scale, scale, scale);
  return g;
}

/**
 * Pierres de « Pure Diamonds » : BAND.slots emplacements à pas régulier sur l'axe de la bande, symétriques autour du
 * haut ; les deux du haut, sous l'attache, restent vides (18 pierres, comme sur le gros plan). Centre (x, y) et z de la
 * face avant de la bande.
 */
function stoneSlots(): { x: number; y: number; z: number; r: number }[] {
  const { linkZ } = chainLayout();
  const a = LINK.a + LINK.tube - BAND.width / 2, s = LINK.b - LINK.a;
  const P = 4 * s + 2 * Math.PI * a;
  /** Point de l'axe du stade à l'abscisse curviligne t (0 : bas du côté droit, sens trigonométrique). */
  const at = (t: number): [number, number] => {
    t = ((t % P) + P) % P;
    if (t < 2 * s) return [a, -s + t];
    t -= 2 * s;
    if (t < Math.PI * a) { const f = t / a; return [a * Math.cos(f), s + a * Math.sin(f)]; }
    t -= Math.PI * a;
    if (t < 2 * s) return [-a, s - t];
    const f = (t - 2 * s) / a;
    return [-a * Math.cos(f), -s - a * Math.sin(f)];
  };
  const topT = 2 * s + (Math.PI * a) / 2, pitch = P / BAND.slots;
  const front = linkZ - LINK.tube + BAND.depth;
  const out: { x: number; y: number; z: number; r: number }[] = [];
  for (let k = 0; k < BAND.slots; k++) {
    if (k === 0 || k === BAND.slots - 1) continue;   // de part et d'autre du haut : sous l'attache
    const [x, dy] = at(topT + (k + 0.5) * pitch);
    out.push({ x, y: LINK.y + dy, z: front, r: (BAND.width / 2) * BAND.stone });
  }
  return out;
}

/** Chatons d'or : un anneau autour de chaque pierre, posé sur la bande. */
function settings(scale: number): BufferGeometry[] {
  return stoneSlots().map(({ x, y, z, r }) => {
    const g = new TorusGeometry(r * 1.06 * scale, r * 0.16 * scale, 8, 28);
    g.translate(x * scale, y * scale, (z + r * 0.12) * scale);
    return g.toNonIndexed();
  });
}

/**
 * Strass de « Pure Diamonds » : taille brillant (table, couronne en 16 facettes, rondiste, pavillon enfoncé dans la
 * bande), facettes planes ; tournés d'une pierre à l'autre (éclats différents).
 */
export function perfumeJewelsGeometry(scale: number): BufferGeometry {
  const stones = stoneSlots().map(({ x, y, z, r }, k) => {
    // Profil d'une taille brillant, du bas vers le haut (sens du tour : faces vers l'extérieur ; à l'envers, les faces
    // tournées vers la caméra étaient éliminées) : pavillon, rondiste, couronne en deux étages, table. Table à peine
    // bombée (centre 0,05 r plus haut que son bord) : 16 coins plans d'orientations voisines mais distinctes, qui
    // prennent chacun leur clarté (étoile de facettes à bords droits). Plate, elle prenait une seule teinte, et l'étoile
    // dessinée par-dessus en UV se tordait d'un triangle à l'autre (rosace).
    const prof = [[0, -0.62], [0.42, -0.4], [1, 0], [1, 0.1], [0.8, 0.28], [0.48, 0.42], [0, 0.47]].map(([px, py]) => new Vector2(px! * r * scale, py! * r * scale));
    const g = new LatheGeometry(prof, 16, k * 0.37).toNonIndexed();
    g.rotateX(Math.PI / 2);   // axe de la pierre vers l'avant (+Z)
    g.translate(x * scale, y * scale, (z + r * 0.12) * scale);
    g.computeVertexNormals();
    return g;
  });
  const merged = mergeGeometries(stones);
  if (!merged) throw new Error('strass du parfum : fusion des géométries impossible');
  return merged;
}

/**
 * Collerette, bague, col et capot dorés (tour) posés sur le corps, et chaînon : une seule géométrie (même or). Serti
 * (`jeweled`, « Pure Diamonds ») : bande plate et chatons au lieu du maillon rond.
 */
export function perfumeCapGeometry(scale: number, jeweled = false): BufferGeometry {
  const pts = GOLD_PROFILE.map(([r, y]) => new Vector2(r * scale, (y + PERFUME_BODY_HEIGHT) * scale));
  // Toutes sans index : l'extrusion de la bande n'en a pas, et la fusion exige le même choix pour toutes.
  const parts = [new LatheGeometry(pts, 96), ...chainGeometries(scale, jeweled)].map((g) => (g.index ? g.toNonIndexed() : g));
  const merged = mergeGeometries(parts);
  if (!merged) throw new Error('capot du parfum : fusion des géométries impossible');
  return merged;
}

/**
 * Marque gravée sur le col du capot (repère du capot, à l'échelle `scale`) : masque de texte en canevas posé sur la
 * bande du col face à +Z (u = angle × rayon / arc, v = hauteur dans la bande). Les lettres sont plus sombres et satinées
 * que l'or poli. Renvoie le changement de texte (sans recompilation : canevas redessiné).
 */
export function engraveBrand(mat: MeshPhysicalNodeMaterial, scale: number): { setText(text: string): void } {
  const canvas = document.createElement('canvas');
  canvas.width = 1024; canvas.height = 204;   // rapport arc / hauteur de la bande
  const ctx = canvas.getContext('2d')!;
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = NoColorSpace;
  tex.anisotropy = 8;
  const y0 = (PERFUME_BODY_HEIGHT + BRAND.y0) * scale, y1 = (PERFUME_BODY_HEIGHT + BRAND.y1) * scale;
  const p = positionLocal;
  const tu = atan(p.x, p.z).mul(BRAND.radius / BRAND.arc).add(0.5);
  const tv = p.y.sub(y0).div(y1 - y0);
  const inside = step(0, tu).mul(step(tu, 1)).mul(step(0, tv)).mul(step(tv, 1)).mul(step(0.97 * BRAND.radius * scale, length(p.xz)));
  const band = texture(tex, vec2(tu, tv)).r.mul(inside);
  // Monogramme sur le disque du dessus (initiale de la marque, comme le « R » du capot) : vu de face, lisible.
  const mono = document.createElement('canvas');
  mono.width = mono.height = 256;
  const mctx = mono.getContext('2d')!;
  const mtex = new CanvasTexture(mono);
  mtex.colorSpace = NoColorSpace;
  mtex.anisotropy = 8;
  const half = MONOGRAM.half * scale;
  const muv = vec2(p.x.div(2 * half).add(0.5), p.z.div(-2 * half).add(0.5));
  const onTop = step((PERFUME_BODY_HEIGHT + MONOGRAM.y) * scale, p.y).mul(step(length(p.xz), half));
  const m = max(band, texture(mtex, muv).r.mul(onTop));
  mat.colorNode = mix(materialColor, materialColor.mul(0.3), m);
  mat.roughnessNode = mix(materialRoughness, float(0.55), m);
  const font = (px: number): string => `500 ${px}px 'Century Gothic', 'Futura', 'Avenir Next', 'Segoe UI', sans-serif`;
  return {
    setText(text: string) {
      const t = text.trim();
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      mctx.fillStyle = '#000';
      mctx.fillRect(0, 0, mono.width, mono.height);
      if (t) {
        ctx.fillStyle = mctx.fillStyle = '#fff';
        ctx.textAlign = mctx.textAlign = 'center'; ctx.textBaseline = mctx.textBaseline = 'middle';
        ctx.font = font(140);
        // Texte trop long : resserré en largeur pour tenir dans l'arc.
        const w = ctx.measureText(t).width, k = Math.min(1, (canvas.width * 0.94) / w);
        ctx.setTransform(k, 0, 0, 1, canvas.width / 2, canvas.height / 2 + 6);
        ctx.fillText(t, 0, 0);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        mctx.font = font(200);
        mctx.fillText(t[0]!.toUpperCase(), mono.width / 2, mono.height / 2 + 10);
      }
      tex.needsUpdate = true;
      mtex.needsUpdate = true;
    },
  };
}

/**
 * Matière des strass : verre taillé sur fond miroir. Une pierre réelle renvoie, facette par facette, du clair ou du sombre
 * (lumière réfléchie à l'intérieur) : chaque facette (normale plate) tire une clarté au hasard de son orientation, et
 * quelques-unes s'allument quand elles regardent la caméra (éclats qui scintillent au mouvement). Par-dessus : reflets
 * de `envMap` (vernis net) et irisation légère (éclats colorés).
 */
export function createJewelMaterial(envMap: Texture | null): MeshPhysicalNodeMaterial {
  const m = new MeshPhysicalNodeMaterial({
    color: '#ffffff', metalness: 0.35, roughness: 0.08, clearcoat: 1, clearcoatRoughness: 0.02, iridescence: 0.6, iridescenceIOR: 1.8,
  });
  m.name = 'strass';
  if (envMap) m.envMap = envMap;
  // Clarté propre à chaque facette (normale plate : constante sur la facette), table comprise (coins de la table
  // bombée). Contraste resserré (du gris au blanc) : du noir au blanc, les petites facettes scintillaient au décalage TRAA.
  const k = fract(sin(dot(normalLocal, vec3(12.9898, 78.233, 37.719))).mul(43758.5453));
  m.colorNode = mix(vec3(0.2, 0.2, 0.23), vec3(1.1, 1.1, 1.1), k);
  const facing = max(dot(normalView, vec3(0, 0, 1)), 0);
  m.emissiveNode = vec3(1, 0.98, 0.95).mul(pow(k, float(6)).mul(pow(facing, float(4))).mul(0.6));
  return m;
}
