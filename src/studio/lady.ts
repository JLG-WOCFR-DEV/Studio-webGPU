// Flacon « Lady Million » (Rabanne ; catégorie « Parfums » du studio), relevé sur un flacon réel (photos et vidéo du
// 3 novembre 2026) : un diamant taillé à symétrie d'ordre 4, plan carré aux angles abattus, aussi large que haut.
//
// Capot en or champagne, 41 % de la hauteur :
//   bouton-poussoir : la « table » octogonale gravée « Lady MILLION », repliée sur la facette arrière en un trapèze gravé
//   « rabanne » ; il est détouré d'une fente noire de 0,5 mm ;
//   couronne : sur chacun des 4 côtés, un triangle dont la base est un côté de la plaque et la pointe au milieu du
//   rondiste, deux flancs de part et d'autre, et une bande d'angle qui part du coin coupé de la plaque ;
//   bande droite au bas du capot ; orifice du diffuseur sur le triangle avant.
// Verre, 59 % de la hauteur : rondiste droit, pavillon en miroir de la couronne, petit fond en pointe très plate. Dedans,
// une cavité lisse qui suit le pavillon à 4 mm de la paroi, le jus, la pompe et sa tige.
//
// Il n'a pas de fond plat : il se pose sur le flanc, sur un triangle du pavillon, l'axe couché à 55° (photos du flacon
// sur la table). La pose est dans la géométrie (`posed`) : pour le moteur, le flacon reste un objet droit, sans inclinaison
// à gérer, et le niveau du jus est horizontal dans le monde. Pose de présentation : l'orifice en bas, la plaque vers
// l'avant, lisible.
//
// Le verre reste un volume plein pour le matériau du moteur. Cavité, jus et pompe sont des maillages vus seulement à
// travers les facettes qui les réfractent (couches de capture). Le jus y est un filtre multiplicatif dont l'épaisseur est
// calculée par rayon (`ladyInterior`), sous la surface libre du milieu du verre : il suit donc la manipulation du flacon.
// Le lancer de rayons reçoit, lui, de vrais volumes imbriqués (`proxies`).
//
// Unités : mètres ici (× scale). Avant la pose : Y vers le haut, axe du flacon, fond à y = 0, orifice vers +Z, retour
// « rabanne » vers −Z. Flacon de 8,5 cm de large (revendeurs), 8,75 cm le long de son axe (rapport mesuré de profil).
import {
  AdditiveBlending, BufferAttribute, BufferGeometry, CanvasTexture, CatmullRomCurve3, Color, CustomBlending, DoubleSide, LatheGeometry,
  Matrix4, Mesh, MeshBasicNodeMaterial, MeshPhysicalNodeMaterial, MeshStandardNodeMaterial, NoColorSpace, OneFactor, SrcColorFactor, TubeGeometry,
  Vector2, Vector3, ZeroFactor, type MeshPhysicalNodeMaterial as PhysicalMaterial, type Texture,
} from 'three/webgpu';
import {
  abs, bumpMap, cameraPosition, clamp, dot, float, materialColor, max, min, mix, mrt, normalize, output, positionWorld, pow, sqrt, texture,
  uniform, vec3, vec4,
} from 'three/tsl';
import { BACKDROP_ONLY_LAYER, CLEAN_CAPTURE_LAYER } from '../glass/layers.js';
import { GLASS_DEPTH_OUTPUT } from '../glass/GlassMaterial.js';
import { liquidCoordinate } from '../glass/liquidSurface.js';
import type { GlassUniforms } from '../glass/uniforms.js';
import { orientOutward, softFacets } from './perfume.js';

/** Demi-largeur du flacon, au milieu des côtés. */
const R = 0.0425;
/** Hauteurs (profil du flacon réel, en fraction de 8,75 cm : 0, 0,27, 0,505, 0,59, 0,6875, 1). */
const Y = { apex: -0.002, culet: 0, pavilion: 0.0236, girdle: 0.0442, glassTop: 0.0517, capBand: 0.0602, table: 0.0875 };
/**
 * Rondiste vu de dessus, côté avant, en × R : le milieu du côté en (0, 1), le pied de la bande d'angle en (±x, z). `z` < 1
 * fait les arêtes peu marquées du triangle et de ses flancs (à 1, le côté serait une seule facette plane).
 */
const RIM = { x: 0.64, z: 0.955 };
/** Octogones : plaque du bouton, taille du pavillon, fond. Demi-côté et coin coupé, en × R. */
const PLATE = { half: 0.56, cut: 0.125 }, WAIST = { half: 0.66, cut: 0.16 }, CULET = { half: 0.28, cut: 0.08 };
/** Retour arrière du bouton : part de la longueur du triangle arrière qu'il couvre, depuis la pliure. */
const FLAP = 0.4;
/** Fente autour du bouton : largeur et profondeur de son fond noir (m). */
const SLOT = { width: 0.0005, depth: 0.0005 };
/** Chanfreins : verre poli au feu, or poli, bouton. */
const CHAMFER = { glass: 0.0004, cap: 0.00045, button: 0.0003 };
/** Orifice du diffuseur : à `at` de la hauteur du triangle avant, demi-largeur et demi-longueur du stade, jonc doré (m). */
const HOLE = { at: 0.52, ax: 0.00125, ay: 0.0019, rim: 0.00032 };
/** Profil de la cavité [rayon, y], du fond au sommet : 4 mm de verre sur le pavillon, 107 ml ; arrondi par `smooth`. */
const CAVITY: readonly (readonly [number, number])[] = [
  [0, 0.0065], [0.0095, 0.0065], [0.0135, 0.0085], [0.0236, 0.0236], [0.0368, 0.0415], [0.0382, 0.0445], [0.0362, 0.0478], [0.026, 0.0486], [0, 0.0486],
];
/** Exposant du plan en coussin de la cavité. */
const CAVITY_PLAN = 2.5;
/** Niveau du jus au-dessus de la table (m) : 90 % de la cavité, petite poche d'air sous le capot comme sur les photos. */
const JUICE_LEVEL = 0.0502;
/** Pellicule d'air entre verre et jus (lancer de rayons). */
const JUICE_GAP = 0.0002;
/** Pompe : col (rayon, bas), tige (rayon, bas). */
const PUMP = { radius: 0.0034, bottom: 0.0462, tube: 0.0006, tubeBottom: 0.0085 };
/** Ellipsoïde qui enveloppe la cavité, pour l'épaisseur de jus traversée : centre sur l'axe, demi-axes (m). */
const JUICE_VOLUME = { y: 0.0265, a: 0.037, b: 0.0245 };
/** Pose sur le flanc : axe couché vers l'avant (rad), sur le triangle avant du pavillon. */
const TILT = (55 * Math.PI) / 180;
/** Force de la lueur du jus (lumière renvoyée par les facettes arrière). */
const GLOW = 0.7;

type Tri = [number, number, number];
const P3 = (x: number, y: number, z: number, scale: number): Vector3 => new Vector3(x * scale, y * scale, z * scale);
const mod = (i: number, n: number): number => ((i % n) + n) % n;
/** Quart de tour `k` du point (x, z) autour de Y : k = 0 avant (+Z), 1 droite, 2 arrière, 3 gauche. */
const turn = (k: number, x: number, z: number): [number, number] => {
  const q = mod(k, 4);
  return q === 0 ? [x, z] : q === 1 ? [z, -x] : q === 2 ? [-x, -z] : [-z, x];
};
/** Rondiste (12 sommets) : pied gauche de la bande d'angle, milieu du côté, pied droit, côté par côté (sens horaire). */
function rim12(k: number, i: 0 | 1 | 2, y: number, scale: number, grow = 1): Vector3 {
  const [x, z] = i === 1 ? turn(k, 0, 1) : turn(k, (i - 1) * RIM.x, RIM.z);
  return P3(x * R * grow, y, z * R * grow, scale);
}
/** Octogone (8 sommets) : les deux extrémités du côté k. */
function oct8(k: number, i: 0 | 1, o: { half: number; cut: number }, y: number, scale: number): Vector3 {
  const [x, z] = turn(k, (i * 2 - 1) * (o.half - o.cut), o.half);
  return P3(x * R, y, z * R, scale);
}

const REST = new Matrix4().makeRotationX(TILT);
/** Hauteur dont il faut remonter le flacon couché pour que son point le plus bas touche la table (m). */
const LIFT = -Math.min(...[0, 1, 2, 3].flatMap((k) => [
  oct8(k, 0, CULET, Y.culet, 1), oct8(k, 1, CULET, Y.culet, 1), oct8(k, 0, WAIST, Y.pavilion, 1), oct8(k, 1, WAIST, Y.pavilion, 1), rim12(k, 1, Y.girdle, 1),
]).map((p) => p.applyMatrix4(REST).y));
/** Géométrie du flacon droit (× scale) couchée dans sa pose sur la table. */
const posed = (g: BufferGeometry, scale: number): BufferGeometry => g.applyMatrix4(REST).translate(0, LIFT * scale, 0);

/** Facettes d'un côté entre un octogone et le rondiste : triangle central, flancs, bande d'angle vers le côté suivant. */
function crownTris(o: (k: number, i: number) => number, g: (k: number, i: number) => number, k: number): Tri[] {
  return [[o(k, 0), o(k, 1), g(k, 1)], [o(k, 0), g(k, 1), g(k, 0)], [o(k, 1), g(k, 2), g(k, 1)],
    [o(k, 1), o(k + 1, 0), g(k + 1, 0)], [o(k, 1), g(k + 1, 0), g(k, 2)]];
}

/** Verre : fond en pointe très plate, pavillon en miroir de la couronne, rondiste droit, dessus plat (caché par le capot). */
export function ladyGlassGeometry(scale: number): BufferGeometry {
  const v: Vector3[] = [];
  const C = (k: number, i: number): number => 2 * mod(k, 4) + i;
  const W = (k: number, i: number): number => 8 + C(k, i);
  const G = (k: number, i: number): number => 16 + 3 * mod(k, 4) + i;
  const B = (k: number, i: number): number => 28 + 3 * mod(k, 4) + i;
  for (let k = 0; k < 4; k++) for (const i of [0, 1] as const) v.push(oct8(k, i, CULET, Y.culet, scale));
  for (let k = 0; k < 4; k++) for (const i of [0, 1] as const) v.push(oct8(k, i, WAIST, Y.pavilion, scale));
  for (let k = 0; k < 4; k++) for (const i of [0, 1, 2] as const) v.push(rim12(k, i, Y.girdle, scale));
  for (let k = 0; k < 4; k++) for (const i of [0, 1, 2] as const) v.push(rim12(k, i, Y.glassTop, scale));
  const bottom = v.push(new Vector3(0, Y.apex * scale, 0)) - 1, top = v.push(new Vector3(0, Y.glassTop * scale, 0)) - 1;
  const raw: Tri[] = [];
  for (let k = 0; k < 4; k++) {
    raw.push(...crownTris(W, G, k));
    // Fond : éventail, trapèzes du côté et du coin jusqu'à la taille.
    raw.push([bottom, C(k, 0), C(k, 1)], [bottom, C(k, 1), C(k + 1, 0)]);
    raw.push([C(k, 0), C(k, 1), W(k, 1)], [C(k, 0), W(k, 1), W(k, 0)]);
    raw.push([C(k, 1), C(k + 1, 0), W(k + 1, 0)], [C(k, 1), W(k + 1, 0), W(k, 1)]);
    // Rondiste droit et dessus.
    const g = [G(k, 0), G(k, 1), G(k, 2), G(k + 1, 0)], b = [B(k, 0), B(k, 1), B(k, 2), B(k + 1, 0)];
    for (let i = 0; i < 3; i++) raw.push([g[i]!, g[i + 1]!, b[i + 1]!], [g[i]!, b[i + 1]!, b[i]!], [top, b[i]!, b[i + 1]!]);
  }
  return posed(softFacets(v, orientOutward(v, raw, new Vector3(0, 0.55 * Y.girdle * scale, 0)), CHAMFER.glass * scale), scale);
}

/** Plan incliné du triangle arrière : pliure du bouton (au milieu, m), direction descendante et normale extérieure. */
function flapPlane(): { fold: Vector3; down: Vector3; normal: Vector3; length: number } {
  const fold = new Vector3(0, Y.table, -PLATE.half * R), tip = new Vector3(0, Y.capBand, -R);
  const down = tip.clone().sub(fold), length = down.length();
  down.normalize();
  return { fold, down, normal: new Vector3(0, -down.z, down.y), length };
}

/**
 * Contour du bouton (10 sommets, sens horaire vu de dessus, à partir du coin avant gauche), rentré de `inset` (m) et
 * enfoncé de `sink` (m) : 8 sommets dans le plan de la plaque, 2 au bas du retour arrière.
 */
function pressOutline(inset: number, sink: number): Vector3[] {
  const P = PLATE.half * R - inset, Q = PLATE.cut * R - 0.586 * inset;
  const { fold, down, normal, length } = flapPlane();
  const y = Y.table - sink;
  // Coins arrière de la plaque (pliure) et bas du retour : sur les arêtes du triangle arrière, rentrés de `inset`.
  const edge = (PLATE.half - PLATE.cut) * R, xFold = edge - (inset > 0 ? 1.15 * inset : 0), s = FLAP * length - inset;
  const xLow = edge * (1 - FLAP) - (inset > 0 ? 1.15 * inset : 0);
  const low = (x: number): Vector3 => new Vector3(x, 0, 0).add(fold).addScaledVector(down, s).addScaledVector(normal, -sink);
  return [
    new Vector3(-(P - Q), y, P), new Vector3(P - Q, y, P),                        // avant
    new Vector3(P, y, P - Q), new Vector3(P, y, -(P - Q)),                        // droite
    new Vector3(xFold, y, -P), low(xLow), low(-xLow), new Vector3(-xFold, y, -P), // pliure et retour
    new Vector3(-P, y, -(P - Q)), new Vector3(-P, y, P - Q),                      // gauche
  ];
}

/** Volume sous un contour de bouton : dessus (plaque et retour), flanc, dessous à `depth`. */
function pressSolid(top: Vector3[], depth: number, scale: number, chamfer: number): BufferGeometry {
  const { normal } = flapPlane();
  const v = top.map((p) => p.clone().multiplyScalar(scale));
  const n = v.length;
  top.forEach((p, i) => { v.push(p.clone().addScaledVector(i === 5 || i === 6 ? normal : new Vector3(0, 1, 0), -depth).multiplyScalar(scale)); });
  const centre = v.push(new Vector3(0, top[0]!.y * scale, 0)) - 1;
  const under = v.push(new Vector3(0, (top[0]!.y - depth) * scale, 0)) - 1;
  const raw: Tri[] = [];
  const plate = [0, 1, 2, 3, 4, 7, 8, 9];
  plate.forEach((p, i) => { const q = plate[(i + 1) % plate.length]!; raw.push([centre, p, q], [under, p + n, q + n]); });
  raw.push([4, 5, 6], [4, 6, 7], [4 + n, 5 + n, 6 + n], [4 + n, 6 + n, 7 + n]);
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; raw.push([i, j, j + n], [i, j + n, i + n]); }
  return softFacets(v, orientOutward(v, raw, new Vector3(0, (top[0]!.y - 0.4 * depth) * scale, -0.002 * scale)), chamfer * scale);
}

/** Canevas de gravure, déplié : le retour arrière (bande du haut), puis la plaque, continus à la pliure. */
const SHEET = { width: 1024, plate: 1024, flap: 300 };

/** Bouton-poussoir : plaque gravée et retour arrière, UV sur le canevas de gravure déplié. */
export function ladyButtonGeometry(scale: number): BufferGeometry {
  const g = pressSolid(pressOutline(SLOT.width, 0), 0.0016, scale, CHAMFER.button);
  const { fold, down } = flapPlane(), half = (PLATE.half * R - SLOT.width) * scale, H = SHEET.plate + SHEET.flap;
  const pos = g.attributes.position!, uv = new Float32Array(pos.count * 2), perUnit = SHEET.width / (2 * half), p = new Vector3();
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i);
    const onFlap = p.z < fold.z * scale;
    const y = onFlap ? SHEET.flap - p.clone().addScaledVector(fold, -scale).dot(down) * perUnit : SHEET.flap + (p.z / (2 * half) + 0.5) * SHEET.plate;
    uv[2 * i] = p.x / (2 * half) + 0.5; uv[2 * i + 1] = 1 - y / H;
  }
  g.setAttribute('uv', new BufferAttribute(uv, 2));
  return posed(g, scale);
}

/** Fond noir de la fente : le contour de la couronne, enfoncé de la profondeur de la fente. */
function ladySlotGeometry(scale: number): BufferGeometry {
  return posed(pressSolid(pressOutline(0, SLOT.depth), 0.001, scale, 0.00001), scale);
}

/** Couronne : bande droite, triangles, flancs, bandes d'angle, ouverte sur le bouton ; fond plat vu à travers le verre. */
function ladyCrownGeometry(scale: number): BufferGeometry {
  const v: Vector3[] = [];
  const T = (k: number, i: number): number => 2 * mod(k, 4) + i;
  const G = (k: number, i: number): number => 8 + 3 * mod(k, 4) + i;
  const L = (k: number, i: number): number => 20 + 3 * mod(k, 4) + i;
  for (let k = 0; k < 4; k++) for (const i of [0, 1] as const) v.push(oct8(k, i, PLATE, Y.table, scale));
  for (let k = 0; k < 4; k++) for (const i of [0, 1, 2] as const) v.push(rim12(k, i, Y.capBand, scale));
  // Bas de la bande un rien plus large que le verre, posé 0,2 mm au-dessus : pas de faces confondues.
  for (let k = 0; k < 4; k++) for (const i of [0, 1, 2] as const) v.push(rim12(k, i, Y.glassTop + 0.0002, scale, 1.002));
  // Bas du retour arrière, sur les arêtes du triangle arrière.
  const fa = v.push(v[T(2, 0)]!.clone().lerp(v[G(2, 1)]!, FLAP)) - 1, fb = v.push(v[T(2, 1)]!.clone().lerp(v[G(2, 1)]!, FLAP)) - 1;
  const base = v.push(new Vector3(0, (Y.glassTop + 0.0002) * scale, 0)) - 1;
  const raw: Tri[] = [];
  for (let k = 0; k < 4; k++) {
    if (k === 2) {
      const a = T(2, 0), b = T(2, 1), m = G(2, 1);
      raw.push([fa, fb, m], [a, fa, G(2, 0)], [fa, m, G(2, 0)], [b, G(2, 2), fb], [fb, G(2, 2), m]);
      raw.push([b, T(3, 0), G(3, 0)], [b, G(3, 0), G(2, 2)]);
    } else raw.push(...crownTris(T, G, k));
    const g = [G(k, 0), G(k, 1), G(k, 2), G(k + 1, 0)], l = [L(k, 0), L(k, 1), L(k, 2), L(k + 1, 0)];
    for (let i = 0; i < 3; i++) raw.push([l[i]!, l[i + 1]!, g[i + 1]!], [l[i]!, g[i + 1]!, g[i]!], [base, l[i + 1]!, l[i]!]);
  }
  const tris = orientOutward(v, raw, new Vector3(0, 0.5 * (Y.glassTop + Y.table) * scale, 0));
  // Paroi de la fente, tournée vers l'intérieur du contour : elle ferme l'arête de la couronne (chanfrein de la lèvre).
  // pressOutline suit le contour de T(0, 0) à T(3, 1), retour arrière de `fa`… : même ordre que `outline`.
  const outline = [T(0, 0), T(0, 1), T(1, 0), T(1, 1), T(2, 0), fa, fb, T(2, 1), T(3, 0), T(3, 1)];
  const first = v.length;
  v.push(...pressOutline(0, SLOT.depth + 0.0003).map((p) => p.multiplyScalar(scale)));
  const inside = new Vector3(0, (Y.table - 0.002) * scale, -0.004 * scale), e1 = new Vector3(), e2 = new Vector3(), mid = new Vector3();
  outline.forEach((p, i) => {
    const q = outline[(i + 1) % outline.length]!, a = first + i, b = first + ((i + 1) % outline.length);
    for (const t of [[p, q, b], [p, b, a]] as Tri[]) {
      e1.subVectors(v[t[1]]!, v[t[0]]!); e2.subVectors(v[t[2]]!, v[t[0]]!);
      mid.copy(v[t[0]]!).add(v[t[1]]!).add(v[t[2]]!).divideScalar(3);
      tris.push(e1.cross(e2).dot(inside.clone().sub(mid)) > 0 ? t : [t[0], t[2], t[1]]);
    }
  });
  return posed(softFacets(v, tris, CHAMFER.cap * scale), scale);
}

/** Orifice : jonc doré en stade et fond noir brillant, posés sur le triangle avant. */
function ladyHoleGeometries(scale: number): { rim: BufferGeometry; well: BufferGeometry } {
  const tip = new Vector3(0, Y.capBand, R), top = new Vector3(0, Y.table, PLATE.half * R);
  const up = top.clone().sub(tip).normalize(), across = new Vector3(1, 0, 0);
  const normal = new Vector3().crossVectors(across, up).normalize();
  if (normal.z < 0) normal.negate();
  const c = tip.clone().lerp(top, HOLE.at);
  const s = HOLE.ay - HOLE.ax;
  const stadium: Vector3[] = [];
  for (let k = 0; k < 28; k++) {
    const f = (2 * Math.PI * k) / 28, dy = Math.sin(f);
    stadium.push(c.clone().addScaledVector(across, HOLE.ax * Math.cos(f)).addScaledVector(up, HOLE.ax * dy + s * Math.sign(dy)));
  }
  const rim = new TubeGeometry(new CatmullRomCurve3(stadium, true, 'centripetal'), 96, HOLE.rim, 10, true);
  rim.scale(scale, scale, scale);
  const pos: number[] = [], nrm: number[] = [];
  const lift = c.clone().addScaledVector(normal, 0.00008);
  stadium.forEach((p, k) => {
    const q = stadium[(k + 1) % stadium.length]!;
    // Triangle tourné vers l'extérieur : sens du stade vu depuis la normale.
    const a = p.clone().addScaledVector(normal, 0.00008), b = q.clone().addScaledVector(normal, 0.00008);
    const facing = new Vector3().subVectors(a, lift).cross(new Vector3().subVectors(b, lift)).dot(normal) > 0;
    for (const w of facing ? [lift, a, b] : [lift, b, a]) { pos.push(w.x * scale, w.y * scale, w.z * scale); nrm.push(normal.x, normal.y, normal.z); }
  });
  const well = new BufferGeometry();
  well.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  well.setAttribute('normal', new BufferAttribute(new Float32Array(nrm), 3));
  return { rim: posed(rim, scale), well: posed(well, scale) };
}

/** Pièces du capot autour du bouton (repère du capot) : couronne, fente, orifice. */
export function ladyCapParts(scale: number, color: string): { name: string; geometry: BufferGeometry; color: string; metalness: number; roughness: number }[] {
  const hole = ladyHoleGeometries(scale);
  return [
    { name: 'couronne', geometry: ladyCrownGeometry(scale), color, metalness: 1, roughness: 0.12 },
    { name: 'fente du bouton', geometry: ladySlotGeometry(scale), color: '#030302', metalness: 0, roughness: 0.75 },
    { name: 'jonc de l’orifice', geometry: hole.rim, color, metalness: 1, roughness: 0.1 },
    { name: 'orifice', geometry: hole.well, color: '#020202', metalness: 0, roughness: 0.18 },
  ];
}

/** Rayon relatif du plan de la cavité à l'angle t (1 sur les axes, coins en coussin). */
const cushion = (t: number): number => (Math.abs(Math.cos(t)) ** CAVITY_PLAN + Math.abs(Math.sin(t)) ** CAVITY_PLAN) ** (-1 / CAVITY_PLAN);

/** Volume à plan en coussin : profil [rayon, y] du bas vers le haut, faces vers l'extérieur (ou l'intérieur). */
function cushionVolume(profile: readonly (readonly [number, number])[], scale: number, inward = false): BufferGeometry {
  const seg = 72, pos: number[] = [], idx: number[] = [];
  for (const [r, y] of profile) for (let i = 0; i <= seg; i++) {
    const t = (2 * Math.PI * i) / seg, k = r * cushion(t);
    pos.push(k * Math.cos(t) * scale, y * scale, k * Math.sin(t) * scale);
  }
  const row = seg + 1;
  for (let j = 0; j + 1 < profile.length; j++) for (let i = 0; i < seg; i++) {
    const a = j * row + i, b = a + 1, c = a + row, d = c + 1;
    if (inward) idx.push(a, b, c, b, d, c); else idx.push(a, c, b, b, c, d);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Profil de la cavité, du fond au sommet, arrondi (coupe de coins), rentré de `inset`. */
function cavityProfile(inset = 0): [number, number][] {
  let p = CAVITY.map(([r, y]): [number, number] => [Math.max(0, r - inset), y < JUICE_VOLUME.y ? y + inset : y - inset]);
  for (let pass = 0; pass < 3; pass++) {
    const next: [number, number][] = [p[0]!];
    for (let i = 0; i + 1 < p.length; i++) {
      const [ax, ay] = p[i]!, [bx, by] = p[i + 1]!;
      next.push([0.75 * ax + 0.25 * bx, 0.75 * ay + 0.25 * by], [0.25 * ax + 0.75 * bx, 0.25 * ay + 0.75 * by]);
    }
    next.push(p[p.length - 1]!);
    p = next;
  }
  return p;
}

export interface LadyInterior {
  /** Maillages des captures : pompe, jus (filtre), reflets de la cavité et de la tige. */
  meshes(medium: GlassUniforms['medium'], environment: Texture | null, baseY: number): Mesh[];
  /** Volumes du lancer de rayons (repère du verre). */
  proxies: { cavity: BufferGeometry; juice: BufferGeometry; pump: BufferGeometry; tube: BufferGeometry };
  /** Niveau du jus et point le plus bas de la cavité, au-dessus de la table (unités de scène). */
  fill: number;
  floor: number;
  /** Couleur du jus après `juiceDistance` unités de scène ; couleur de la pompe. */
  juice: Color;
  juiceDistance: number;
  pumpColor: string;
}

/**
 * Cavité, jus et pompe. Jus : filtre posé sur la capture, couleur^(longueur / distance) ; longueur : corde du rayon de vue
 * dans l'ellipsoïde de JUICE_VOLUME (repère du flacon droit), sous la surface libre du milieu (repère de repos du verre,
 * comme le milieu composite).
 */
export function ladyInterior(scale: number, juice: Color, distance: number): LadyInterior {
  const pumpColor = '#e8c8a0';
  const profile = cavityProfile();
  const cavity = posed(cushionVolume(profile, scale), scale);
  cavity.computeBoundingBox();
  // Jus du lancer de rayons : la cavité rentrée de la pellicule d'air, aplatie au niveau (horizontal, flacon couché).
  const juiceVolume = posed(cushionVolume(cavityProfile(JUICE_GAP), scale), scale);
  const surface = juiceVolume.attributes.position!;
  for (let i = 0; i < surface.count; i++) surface.setY(i, Math.min(surface.getY(i), JUICE_LEVEL * scale));
  juiceVolume.computeVertexNormals();
  const pump = posed(new LatheGeometry(([
    [0.0001, PUMP.bottom], [PUMP.radius * 0.75, PUMP.bottom], [PUMP.radius, PUMP.bottom + 0.0012], [PUMP.radius, Y.glassTop],
  ] as const).map(([r, y]) => new Vector2(r * scale, y * scale)), 32), scale);
  const tube = posed(new TubeGeometry(new CatmullRomCurve3([
    new Vector3(0, PUMP.bottom, 0), new Vector3(0.0004, 0.025, -0.0002), new Vector3(0.0014, PUMP.tubeBottom + 0.002, -0.0006), new Vector3(0.002, PUMP.tubeBottom, -0.0008),
  ].map((p) => p.multiplyScalar(scale))), 40, PUMP.tube * scale, 10, false), scale);
  return {
    proxies: { cavity: posed(cushionVolume(profile, scale, true), scale), juice: juiceVolume, pump, tube },
    fill: JUICE_LEVEL * scale, floor: cavity.boundingBox!.min.y,
    juice, juiceDistance: distance, pumpColor,
    meshes(md, environment, baseY) {
      // Rayon de vue dans le repère de repos.
      const toRest = md.inverseMotion;
      const eye = toRest.mul(vec4(cameraPosition, 1)).xyz;
      const dir = normalize(toRest.mul(vec4(positionWorld, 1)).xyz.sub(eye));
      // Ellipsoïde posé sur l'axe du flacon droit : le rayon y revient par l'inverse de la pose (longueurs conservées).
      const unpose = uniform(REST.clone().invert());
      const eyeUpright = unpose.mul(vec4(eye.sub(vec3(0, baseY + LIFT * scale, 0)), 1)).xyz, dirUpright = unpose.mul(vec4(dir, 0)).xyz;
      const axes = vec3(JUICE_VOLUME.a * scale, JUICE_VOLUME.b * scale, JUICE_VOLUME.a * scale);
      const q = eyeUpright.sub(vec3(0, JUICE_VOLUME.y * scale, 0)).div(axes), w = dirUpright.div(axes);
      const a = dot(w, w), b = dot(q, w), c = dot(q, q).sub(1);
      const root = sqrt(max(b.mul(b).sub(a.mul(c)), 0));
      const t0 = b.negate().sub(root).div(a), t1 = b.negate().add(root).div(a);
      const h0 = liquidCoordinate(md, eye.add(dir.mul(t0))), h1 = liquidCoordinate(md, eye.add(dir.mul(t1)));
      const wet = clamp(md.fillHeight.sub(min(h0, h1)).div(max(abs(h1.sub(h0)), 1e-5)), 0, 1);
      const filter = new MeshBasicNodeMaterial();
      filter.name = 'jus';
      const through = pow(uniform(juice), vec3(t1.sub(t0).mul(wet).div(distance)));
      filter.colorNode = through;
      filter.transparent = true; filter.depthWrite = false; filter.toneMapped = false; filter.fog = false;
      filter.blending = CustomBlending;
      filter.blendSrc = ZeroFactor; filter.blendDst = SrcColorFactor;
      filter.blendSrcAlpha = ZeroFactor; filter.blendDstAlpha = OneFactor;
      // Lueur du jus : la lumière que les facettes arrière renvoient vers l'œil (réflexion totale) après la traversée du
      // jus. Le filtre seul ne montre que le décor derrière le flacon, noir sur la plaque laquée. Métal mat teinté par le
      // jus : environnement flou selon la direction de vue, ajouté à la capture.
      const glow = new MeshPhysicalNodeMaterial({ color: 0xffffff, roughness: 0.6, metalness: 1 });
      glow.name = 'lueur du jus';
      // Trajet complet (aller vers la facette arrière et retour) : jamais plus clair que le jus sur `distance`.
      glow.colorNode = pow(uniform(juice), vec3(t1.sub(t0).mul(wet).div(distance).add(1.8))).mul(wet).mul(GLOW);
      if (environment) glow.envMap = environment;
      glow.transparent = true; glow.depthWrite = false; glow.blending = AdditiveBlending;
      // Reflets de la paroi de la cavité (verre vers air ou jus) et de la tige, ajoutés à la capture.
      const glint = new MeshPhysicalNodeMaterial({ color: 0x000000, roughness: 0.03, metalness: 0, ior: 1.75, side: DoubleSide });
      glint.name = 'reflets de la cavité';
      if (environment) glint.envMap = environment;
      glint.transparent = true; glint.depthWrite = false; glint.blending = AdditiveBlending;
      const metal = new MeshStandardNodeMaterial({ color: pumpColor, metalness: 1, roughness: 0.22 });
      metal.name = 'pompe';
      if (environment) metal.envMap = environment;
      // Pas de distance écrite (g = 0, le fond) : les faces arrière du verre rejetteraient ces pièces, plus proches qu'elles.
      // Clé vide : texture sans nom d'une cible hors MRT (sonde d'environnement), qui sinon laisserait une sortie vide.
      for (const m of [filter, glow, glint, metal]) m.mrtNode = mrt({ output, '': output, [GLASS_DEPTH_OUTPUT]: vec4(0) });
      const juiceMesh = new Mesh(cavity, filter);
      juiceMesh.renderOrder = 1;
      const glowMesh = new Mesh(cavity, glow);
      glowMesh.renderOrder = 2;
      const glintMesh = new Mesh(cavity, glint);
      glintMesh.renderOrder = 3;
      const stem = glint.clone();
      stem.ior = 1.45;
      stem.mrtNode = glint.mrtNode;
      const stemMesh = new Mesh(tube, stem);
      stemMesh.renderOrder = 3;
      const pumpMesh = new Mesh(pump, metal);
      juiceMesh.name = 'jus'; glowMesh.name = 'lueur du jus'; glintMesh.name = 'reflets de la cavité'; stemMesh.name = 'tige'; pumpMesh.name = 'pompe';
      // Le filtre et les reflets ne vont que dans la capture sans verre : les faces arrière la lisent déjà, et ces
      // matériaux transparents effaceraient leur profondeur (attache sans mélange) dans la passe arrière.
      for (const m of [juiceMesh, glowMesh, glintMesh, stemMesh]) m.layers.set(CLEAN_CAPTURE_LAYER);
      pumpMesh.layers.set(BACKDROP_ONLY_LAYER);
      return [pumpMesh, juiceMesh, glowMesh, glintMesh, stemMesh];
    },
  };
}

/** Arabesques, en pixels du relevé sur la photo de dessus (origine décalée de `SURVEY`) : largeur de trait, Bézier. */
const SURVEY = { x: 110, y: 335, width: 1190, height: 1105 };
/** Pente des normales de la gravure (lancer de rayons). */
const RELIEF = 3;
const LADY_SWASHES: readonly (readonly [number, readonly number[]])[] = [
  [8, [310, 690, 380, 668, 430, 700, 500, 722, 540, 735, 570, 745, 592, 745]],
  [8, [500, 820, 530, 770, 590, 750, 650, 755, 730, 762, 780, 795, 860, 795, 930, 795, 990, 770, 1030, 722]],
];
const FLOURISHES: readonly (readonly [number, readonly number[]])[] = [
  [11, [500, 975, 570, 1020, 640, 1060, 720, 1098]],
  [8, [720, 1098, 800, 1040, 900, 985, 985, 990, 1055, 1000, 1055, 1080, 985, 1105, 900, 1130, 810, 1115, 730, 1090]],
  [8, [730, 1090, 640, 1088, 560, 1040, 475, 1062, 410, 1085, 420, 1162, 482, 1166, 560, 1172, 640, 1135, 705, 1090]],
  [8, [680, 1130, 760, 1150, 830, 1210, 830, 1270, 830, 1332, 750, 1372, 700, 1332, 660, 1300, 680, 1240, 730, 1240, 772, 1240, 772, 1292, 740, 1292]],
  [7, [520, 1190, 498, 1232, 552, 1262, 592, 1240, 622, 1220, 602, 1198, 575, 1205]],
  [6, [705, 1092, 712, 1050, 732, 1020, 762, 1026, 792, 1036, 762, 1058, 745, 1046]],
];

/** Trace une suite de courbes de Bézier du relevé (point de départ, puis triplets). */
function trace(ctx: CanvasRenderingContext2D, pts: readonly number[], width: number): void {
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(pts[0]!, pts[1]!);
  for (let i = 2; i + 5 < pts.length; i += 6) ctx.bezierCurveTo(pts[i]!, pts[i + 1]!, pts[i + 2]!, pts[i + 3]!, pts[i + 4]!, pts[i + 5]!);
  ctx.stroke();
}

/**
 * Gravure du bouton (repère du capot, à l'échelle `scale`) : « Lady » en écriture anglaise, « MILLION » en capitales à
 * empattements, arabesques tracées d'après la photo ; « rabanne » sur le retour arrière, lisible depuis l'arrière. C'est
 * un vrai creux : le canevas sert de carte de relief, légèrement flou pour le biseau des lettres. Texte d'une marque
 * autre : premier mot en anglaise, le reste en capitales, sans les traits propres à « Lady ».
 */
export function engraveLadyTable(mat: PhysicalMaterial, scale: number): { setText(text: string): void } {
  const canvas = document.createElement('canvas');
  canvas.width = SHEET.width; canvas.height = SHEET.plate + SHEET.flap;
  const ctx = canvas.getContext('2d')!;
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = NoColorSpace;
  tex.anisotropy = 8;
  const sheet = texture(tex);
  mat.normalNode = bumpMap(sheet.r.oneMinus(), float(0.002 * scale));
  mat.colorNode = mix(materialColor, materialColor.mul(0.7), sheet.r);
  // Lancer de rayons (qui ne lit pas les nœuds) : carte de normales du même relief, calculée à la première demande.
  const normalCanvas = document.createElement('canvas');
  normalCanvas.width = canvas.width; normalCanvas.height = canvas.height;
  const normals = new CanvasTexture(normalCanvas);
  normals.colorSpace = NoColorSpace;
  let stale = true;
  mat.userData.reliefNormals = (): CanvasTexture => {
    if (!stale) return normals;
    stale = false;
    const W = canvas.width, H = canvas.height, src = ctx.getImageData(0, 0, W, H).data;
    const out = new ImageData(W, H), height = (x: number, y: number): number => src[4 * (Math.max(0, Math.min(H - 1, y)) * W + Math.max(0, Math.min(W - 1, x)))]!;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      // Creux : la pente suit le masque, vers le bas du canevas pour l'axe V inversé.
      const dx = (height(x + 1, y) - height(x - 1, y)) / 255 * RELIEF, dy = (height(x, y - 1) - height(x, y + 1)) / 255 * RELIEF;
      const k = 1 / Math.hypot(dx, dy, 1), i = 4 * (y * W + x);
      out.data[i] = 127.5 + 127.5 * dx * k; out.data[i + 1] = 127.5 + 127.5 * dy * k; out.data[i + 2] = 127.5 + 127.5 * k; out.data[i + 3] = 255;
    }
    normalCanvas.getContext('2d')!.putImageData(out, 0, 0);
    normals.needsUpdate = true;
    return normals;
  };
  return {
    setText(text: string) {
      const words = text.trim().split(/\s+/).filter(Boolean);
      stale = true;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.filter = 'none';
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = ctx.strokeStyle = '#fff';
      ctx.lineCap = ctx.lineJoin = 'round';
      ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
      ctx.filter = 'blur(1.5px)';
      // Repère du relevé.
      const toSurvey = (): void => ctx.setTransform(SHEET.width / SURVEY.width, 0, 0, SHEET.plate / SURVEY.height, -SURVEY.x * SHEET.width / SURVEY.width, SHEET.flap - SURVEY.y * SHEET.plate / SURVEY.height);
      const fit = (t: string, font: string, x: number, y: number, maxW: number, weight = 0): void => {
        ctx.font = font;
        const k = maxW / ctx.measureText(t).width;
        ctx.save();
        ctx.transform(k, 0, 0, 1, x, y);
        ctx.fillText(t, 0, 0);
        if (weight) { ctx.lineWidth = weight; ctx.strokeText(t, 0, 0); }
        ctx.restore();
      };
      toSurvey();
      if (words.length) {
        const rest = words.slice(1).join(' ').toUpperCase();
        fit(words[0]!, "400 430px 'Edwardian Script ITC', 'Palace Script MT', 'Brush Script MT', 'Segoe Script', cursive", 715, rest ? 690 : 880, 800, 3);
        if (rest) fit(rest, "700 180px 'Times New Roman', Georgia, serif", 712, 965, 885);
      }
      if (/^lady$/i.test(words[0] ?? '')) for (const [w, pts] of LADY_SWASHES) trace(ctx, pts, w);
      for (const [w, pts] of FLOURISHES) trace(ctx, pts, w);
      // Retour arrière, au-dessus de la pliure : l'inscription se lit depuis l'arrière, tête-bêche par rapport à la plaque.
      ctx.setTransform(-1, 0, 0, -1, SHEET.width / 2, SHEET.flap - 150);
      fit('rabanne', "700 74px 'Century Gothic', 'Segoe UI', Arial, sans-serif", 0, 0, 470);
      tex.needsUpdate = true;
    },
  };
}
