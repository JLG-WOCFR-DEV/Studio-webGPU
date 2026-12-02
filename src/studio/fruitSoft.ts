// Fruits mous : les fruits scannés (pomme, poires, citrons, litchi) s'enfoncent sous le pointeur et reprennent leur forme.
// Glissé, le pointeur porte le fruit ; relâché, le fruit tombe, s'écrase à l'arrivée et reste où il s'arrête.
//
// Physique : Jolt 1.1.1 (corps mous), chargé à la demande ; la page ne le télécharge que pour une scène de fruits scannés.
//   - Chaque fruit a une cage : une icosphère de 642 sommets ajustée à la peau du scan (rayon par direction), simulée
//     comme un corps mou sous pression. Le maillage du scan (des milliers de sommets) n'est pas simulé : il suit la cage.
//   - Posé, un fruit est fixé par son dessous ; porté, il est tenu par les sommets de la cage voisins du point saisi.
//   - Jolt ne fait pas se toucher deux corps mous : pendant qu'un fruit est libre, les fruits posés sont doublés d'une
//     enveloppe convexe fixe, sur laquelle il bute et roule.
//   - Le doigt est une bille cinématique poussée le long du rayon du pointeur.
//   - Unités de la scène (1 unité = 250 mm) dans le repère du groupe des fruits ; gravité et tolérances converties.
// Rendu : chaque sommet du scan est lié au triangle de la cage qu'il regarde depuis le centre. Il reçoit le déplacement
// de ce triangle depuis la pose de repos de la cage (relevée après stabilisation) : à l'arrêt, le scan est intact au bit
// près. Le déplacement d'ensemble d'un fruit libre (translation et rotation ajustées sur la cage) va à la transformation
// du maillage, pas à ses sommets. Les normales suivent la variation des normales de la cage (les normales du scan ne sont pas recalculées : ses
// coutures d'UV se verraient).
// Limites connues : pas de contact avec les grappes, les baies et le rebord de la planche (dessus plat) ; un fruit posé
// ne bouge pas quand un autre le heurte ; les cartes d'épaisseur de la diffusion ne suivent pas la déformation.
import { Matrix4, Quaternion, Raycaster, Vector2, Vector3, type BufferAttribute, type Camera, type Group, type Mesh } from 'three/webgpu';
import type JoltModule from 'jolt-physics';

type JoltApi = typeof JoltModule;

const MM = 1 / 250;
// Chute de présentation en gros plan : environ 25 mm pendant les premières 100 ms.
const GRAVITY = 0.55 * 9.81 * 1000 * MM;
const STEP = 1 / 120;
const MAX_STEPS = 4;
const LAYER_STATIC = 0, LAYER_MOVING = 1;
const DETAIL = 3;
/** Pression interne d'un fruit de référence (page d'essai public/essai-jolt.html : ellipsoïde de 40 mm, volume 0,0148). */
const PRESSURE = 4, PRESSURE_VOLUME = 0.0148;
const EDGE_COMPLIANCE = 2e-6, BEND_COMPLIANCE = 1.5e-5;
const FINGER_RADIUS = 9 * MM;
/** Enfoncement maximal du doigt, en part du plus petit demi-axe du fruit, et temps pour l'atteindre (s). */
const PRESS_DEPTH = 0.075, PRESS_TIME = 0.25;
const SETTLE_STEPS = 90;
/** Sommets de la cage fixés à la planche : ceux dont la hauteur sur la sphère unité est sous ce seuil. */
const ANCHOR_BELOW = -0.8;
/** Après le relâchement, le suivi s'arrête quand Jolt endort le corps, au plus tard après ce délai (s). */
const RELEASE_TIMEOUT = 5;
/** Jolt endort le corps avant le retour complet (creux résiduel de quelques mm) : le reste s'efface en ce temps (s). */
const FADE_TIME = 0.35;
/** Glissement du pointeur (px) au-delà duquel l'appui devient un porté. */
const CARRY_AFTER = 8;
/** Prise : sommets de la cage à moins de cette part du plus petit demi-axe autour du point saisi (6 au moins). */
const GRIP = 0.5, GRIP_MIN = 6, GRIP_MAX = 48;
/** Vitesse maximale de la prise (unités/s : 1,5 m/s) et hauteur maximale du porté au-dessus de la planche. */
const CARRY_SPEED = 6, CARRY_HEIGHT = 1.6;
/** Part du déplacement de la prise donnée d'office à tout le fruit, et vitesse maximale transmise au lâcher (unités/s). */
const CARRY_FOLLOW = 0.85, THROW_MAX = 5;
/** Un fruit lâché est suivi jusqu'à ce que Jolt l'endorme, au plus tard après ce délai (s). */
const FALL_TIMEOUT = 10;
/** Dessous fixé d'un fruit reposé : sommets à moins de cette part du plus petit demi-axe au-dessus du point le plus bas. */
const ANCHOR_HEIGHT = 0.2;
/** Enveloppe d'un fruit posé : les 162 premiers sommets de la cage (icosphère de niveau 2 ; Jolt limite à 256). */
const HULL_POINTS = 162;

interface Cage { unit: Float32Array; faces: Uint16Array; levels: number[][] }

/** Icosphère indexée ; `levels[d]` : faces du niveau d (les 4 enfants de la face k sont 4k … 4k + 3 au niveau suivant). */
function icosphere(detail: number): Cage {
  const t = (1 + Math.sqrt(5)) / 2;
  const v: number[][] = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]];
  let f: number[] = [0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11, 1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8, 3, 9, 4, 3, 4, 2, 3, 2, 6, 3, 6, 8, 3, 8, 9, 4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1];
  const unit = (p: number[]): number[] => { const l = Math.hypot(p[0]!, p[1]!, p[2]!); return [p[0]! / l, p[1]! / l, p[2]! / l]; };
  for (let i = 0; i < v.length; i++) v[i] = unit(v[i]!);
  const levels = [f];
  for (let d = 0; d < detail; d++) {
    const mid = new Map<number, number>(), next: number[] = [];
    const m = (a: number, b: number): number => {
      const k = a < b ? a * 65536 + b : b * 65536 + a;
      let i = mid.get(k);
      if (i === undefined) { i = v.length; mid.set(k, i); v.push(unit([v[a]![0]! + v[b]![0]!, v[a]![1]! + v[b]![1]!, v[a]![2]! + v[b]![2]!])); }
      return i;
    };
    for (let k = 0; k < f.length; k += 3) {
      const a = f[k]!, b = f[k + 1]!, c = f[k + 2]!, ab = m(a, b), bc = m(b, c), ca = m(c, a);
      next.push(a, ab, ca, b, bc, ab, c, ca, bc, ab, bc, ca);
    }
    f = next; levels.push(f);
  }
  return { unit: new Float32Array(v.flat()), faces: new Uint16Array(f), levels };
}

interface World {
  J: JoltApi;
  jolt: JoltModule.JoltInterface;
  bodies: JoltModule.BodyInterface;
  quat: JoltModule.Quat;
  finger: JoltModule.Body;
  contacts: Set<number>;
  listener: JoltModule.SoftBodyContactListenerJS;
  /** Dessus de la planche, et demi-étendue permise au porté autour du centre. */
  floorY: number; range: number;
}

interface Soft {
  mesh: Mesh;
  body: JoltModule.Body;
  motion: JoltModule.SoftBodyMotionProperties;
  position: BufferAttribute; normal: BufferAttribute;
  restPosition: Float32Array; restNormal: Float32Array;
  /** Par sommet du scan : trois sommets de la cage, leurs poids, et la part du déplacement reçue. */
  bindIndex: Uint16Array; bindWeight: Float32Array; bindGain: Float32Array;
  /** Pose de repos de la cage autour de son barycentre `origin` (repère du scan), et ses normales. */
  refCage: Float32Array; refCageNormal: Float32Array; origin: Vector3;
  /** Cage lue dans Jolt (repère du groupe), puis ramenée dans le repère du scan (`local`). */
  cage: Float32Array; local: Float32Array; cageNormal: Float32Array;
  /** Pose du fruit : barycentre de la cage et rotation depuis la pose d'origine. */
  at: Vector3; turn: Quaternion;
  center: Vector3; half: Vector3;
  invMass: number;
  /** Libre : dessous non fixé (porté, en chute ou en train de se poser) ; la pose suit la cage. */
  free: boolean;
  /** Posé sur un autre fruit : relâché quand un fruit est emporté. */
  perched: boolean;
  /** Enveloppe convexe fixe du fruit posé, et sa présence dans le monde. */
  hull: JoltModule.Body; hullIn: boolean;
  /** Le maillage affiché diffère du scan d'origine. */
  deformed: boolean;
  /** Temps écoulé depuis le dernier appui (s) ; −1 : au repos. */
  idle: number;
  /** Part du déplacement de la cage appliquée au scan : 1 pendant la simulation, puis 1 → 0 quand le reste s'efface. */
  fade: number;
  fading: boolean;
  maxShift: number;
}

export interface FruitSoftness {
  /** Désactivé : le pointeur retrouve l'orbite sur les fruits ; les fruits déjà déformés finissent de revenir. */
  enabled: boolean;
  /** Gestes permis : enfoncer (appui maintenu) et porter (glissé ; seul, il saisit dès l'appui). */
  allowPress: boolean; allowCarry: boolean;
  /** Un fruit est en cours d'appui ou de retour de forme. */
  readonly busy: boolean;
  /** Charge Jolt et prépare les cages (appelé seul au premier appui ; à lancer plus tôt pour éviter l'attente). */
  prepare(): Promise<void>;
  update(dt: number): void;
  /** Essais : appui vertical au sommet du fruit `index`, puis relâchement. */
  pressTop(index: number): Promise<void>;
  /** Essais : saisit le fruit `index` par le dessus et le porte de (dx, dy, dz) unités ; `release` le lâche. */
  carry(index: number, dx: number, dy: number, dz: number): Promise<void>;
  release(): void;
  state(): { ready: boolean; pressing: number; carrying: boolean; fruits: { name: string; active: boolean; free: boolean; shiftMm: number; atMm: number[]; turnDeg: number; vertices: number }[]; stepMs: number; syncMs: number };
  dispose(): void;
}

export function createFruitSoftness(o: {
  group: Group; meshes: readonly Mesh[]; camera: Camera; canvas: HTMLElement;
  /** Appelé à chaque geste sur un fruit (suspend la chorégraphie de la caméra). */
  onGesture(): void;
  /** Orbite coupée pendant l'appui. */
  setOrbit(on: boolean): void;
  /** La forme d'un fruit a changé dans l'image (ombres à refaire). */
  onDeform(): void;
}): FruitSoftness {
  const cage = icosphere(DETAIL);
  const cageCount = cage.unit.length / 3;
  let world: World | null = null, loading: Promise<void> | null = null, disposed = false;
  const softs: Soft[] = [];
  let accumulator = 0, stepMs = 0, syncMs = 0;
  const radius = new Float32Array(cageCount);
  // Appui en cours, dans le repère du groupe : point touché, direction du rayon, enfoncement.
  const press = { index: -1, pointer: -1, hit: new Vector3(), dir: new Vector3(), depth: 0, armed: false, downX: 0, downY: 0, wantCarry: false };
  // Porté en cours : sommets tenus, leur écart au point saisi, position de la prise et sa cible, plan du glissement.
  const carry = { on: false, grip: [] as number[], offset: [] as number[], handle: new Vector3(), goal: new Vector3(), planeAt: new Vector3(), planeN: new Vector3(), low: 0, speed: new Vector3() };
  const neighbours: number[][] = Array.from({ length: cageCount }, () => []);
  for (let k = 0; k < cage.faces.length; k += 3) for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) {
    const i = cage.faces[k + a]!, j = cage.faces[k + b]!;
    if (i !== j && !neighbours[i]!.includes(j)) neighbours[i]!.push(j);
  }
  const rot = new Matrix4(), dq = new Quaternion(), axis = new Vector3();
  const fingerAt = new Vector3(0, 40, 0), fingerGoal = new Vector3();

  /** Normales par sommet de la cage (somme des normales de faces, pondérée par l'aire). */
  const cageNormals = (p: Float32Array, out: Float32Array): void => {
    out.fill(0);
    const f = cage.faces;
    for (let k = 0; k < f.length; k += 3) {
      const a = f[k]! * 3, b = f[k + 1]! * 3, c = f[k + 2]! * 3;
      const ux = p[b]! - p[a]!, uy = p[b + 1]! - p[a + 1]!, uz = p[b + 2]! - p[a + 2]!;
      const vx = p[c]! - p[a]!, vy = p[c + 1]! - p[a + 1]!, vz = p[c + 2]! - p[a + 2]!;
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      for (const i of [a, b, c]) { out[i] = out[i]! + nx; out[i + 1] = out[i + 1]! + ny; out[i + 2] = out[i + 2]! + nz; }
    }
    for (let i = 0; i < out.length; i += 3) {
      const l = Math.hypot(out[i]!, out[i + 1]!, out[i + 2]!) || 1;
      out[i] = out[i]! / l; out[i + 1] = out[i + 1]! / l; out[i + 2] = out[i + 2]! / l;
    }
  };

  const readCage = (s: Soft): void => {
    const verts = s.motion.GetVertices(), c = s.body.GetPosition(), cx = c.GetX(), cy = c.GetY(), cz = c.GetZ();
    for (let i = 0; i < cageCount; i++) {
      const p = verts.at(i).mPosition;
      s.cage[3 * i] = cx + p.GetX(); s.cage[3 * i + 1] = cy + p.GetY(); s.cage[3 * i + 2] = cz + p.GetZ();
    }
  };

  /** Lie chaque sommet du scan au triangle de la cage vu depuis le centre, dans la direction du sommet. */
  const bind = (s: Soft): void => {
    const n = s.restPosition.length / 3, u = cage.unit, c = s.center, h = s.half;
    // Face contenant la direction d : les trois produits mixtes ont le signe de l'orientation de la face.
    const inside = (f: number[], k: number, dx: number, dy: number, dz: number, w: Float32Array): number => {
      const a = f[k]! * 3, b = f[k + 1]! * 3, cc = f[k + 2]! * 3;
      const ax = u[a]!, ay = u[a + 1]!, az = u[a + 2]!, bx = u[b]!, by = u[b + 1]!, bz = u[b + 2]!, cx = u[cc]!, cy = u[cc + 1]!, cz = u[cc + 2]!;
      w[0] = dx * (by * cz - bz * cy) + dy * (bz * cx - bx * cz) + dz * (bx * cy - by * cx);
      w[1] = dx * (cy * az - cz * ay) + dy * (cz * ax - cx * az) + dz * (cx * ay - cy * ax);
      w[2] = dx * (ay * bz - az * by) + dy * (az * bx - ax * bz) + dz * (ax * by - ay * bx);
      return Math.min(w[0], w[1], w[2]);
    };
    const w = new Float32Array(3), best = new Float32Array(3);
    for (let i = 0; i < n; i++) {
      const dx = (s.restPosition[3 * i]! - c.x) / h.x, dy = (s.restPosition[3 * i + 1]! - c.y) / h.y, dz = (s.restPosition[3 * i + 2]! - c.z) / h.z;
      const len = Math.hypot(dx, dy, dz) || 1e-9;
      let face = 0;
      for (let d = 0; d <= DETAIL; d++) {
        const f = cage.levels[d]!, from = d === 0 ? 0 : face * 4, count = d === 0 ? 20 : 4;
        let pick = from, score = -Infinity;
        for (let k = 0; k < count; k++) {
          const sc = inside(f, (from + k) * 3, dx, dy, dz, w);
          if (sc > score) { score = sc; pick = from + k; if (d === DETAIL) best.set(w); }
        }
        face = pick;
      }
      const f = cage.faces, sum = Math.max(best[0]! + best[1]! + best[2]!, 1e-12);
      for (let k = 0; k < 3; k++) { s.bindIndex[3 * i + k] = f[face * 3 + k]!; s.bindWeight[3 * i + k] = Math.max(best[k]!, 0) / sum; }
      s.bindGain[i] = len;
    }
    // Cage ajustée à la peau : par sommet de la cage, le plus grand rayon des points du scan qui s'y rattachent. Sans
    // cela la cage est l'ellipsoïde de la boîte, bien plus ventru qu'une poire : couchée, elle flotterait par le col.
    const r = radius.fill(0);
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) {
      const j = s.bindIndex[3 * i + k]!;
      if (s.bindWeight[3 * i + k]! > 0.15 && s.bindGain[i]! > r[j]!) r[j] = s.bindGain[i]!;
    }
    const around = (j: number): number[] => neighbours[j]!.map((q) => r[q]!).filter((x) => x > 0).sort((a, b) => a - b);
    for (let pass = 0; pass < 3; pass++) for (let j = 0; j < cageCount; j++) if (!r[j]) { const a = around(j); r[j] = a.length ? a[a.length >> 1]! : 0; }
    // Saillies fines (queue) : ramenées près de la médiane des voisins, la cage reste lisse.
    const smooth = Float32Array.from(r, (x, j) => { const a = around(j); return a.length ? Math.max(0.3, Math.min(x || 1, 1.12 * a[a.length >> 1]!)) : x || 1; });
    r.set(smooth);
    // Les points sous la peau (cœur du scan, queue rentrée) bougent moins que la surface ; plafonné pour les saillies.
    for (let i = 0; i < n; i++) {
      const skin = s.bindWeight[3 * i]! * r[s.bindIndex[3 * i]!]! + s.bindWeight[3 * i + 1]! * r[s.bindIndex[3 * i + 1]!]! + s.bindWeight[3 * i + 2]! * r[s.bindIndex[3 * i + 2]!]!;
      s.bindGain[i] = Math.min(s.bindGain[i]! / skin, 1.15);
    }
  };

  /** Pose d'un fruit libre : barycentre de la cage, et rotation la plus proche de sa déformation (Müller 2016, reprise d'une image à l'autre). */
  const fitPose = (s: Soft): void => {
    const c = s.cage, q = s.refCage;
    let cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < cageCount; i++) { cx += c[3 * i]!; cy += c[3 * i + 1]!; cz += c[3 * i + 2]!; }
    cx /= cageCount; cy /= cageCount; cz /= cageCount;
    const A = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let i = 0; i < cageCount; i++) {
      const px = c[3 * i]! - cx, py = c[3 * i + 1]! - cy, pz = c[3 * i + 2]! - cz, qx = q[3 * i]!, qy = q[3 * i + 1]!, qz = q[3 * i + 2]!;
      const d = [px * qx, px * qy, px * qz, py * qx, py * qy, py * qz, pz * qx, pz * qy, pz * qz];
      for (let k = 0; k < 9; k++) A[k] = A[k]! + d[k]!;
    }
    for (let it = 0; it < 8; it++) {
      const e = rot.makeRotationFromQuaternion(s.turn).elements;
      let ox = 0, oy = 0, oz = 0, dot = 0;
      for (let j = 0; j < 3; j++) {
        const rx = e[4 * j]!, ry = e[4 * j + 1]!, rz = e[4 * j + 2]!, ax = A[j]!, ay = A[3 + j]!, az = A[6 + j]!;
        ox += ry * az - rz * ay; oy += rz * ax - rx * az; oz += rx * ay - ry * ax; dot += rx * ax + ry * ay + rz * az;
      }
      const k = 1 / (Math.abs(dot) + 1e-12), w = Math.hypot(ox, oy, oz) * k;
      if (w < 1e-6) break;
      s.turn.premultiply(dq.setFromAxisAngle(axis.set(ox, oy, oz).normalize(), w)).normalize();
    }
    s.at.set(cx, cy, cz);
  };

  /** Cage dans le repère du scan (pose retirée), et transformation du maillage. */
  const toLocal = (s: Soft): void => {
    const e = rot.makeRotationFromQuaternion(s.turn).elements, c = s.cage, l = s.local, o3 = s.origin;
    for (let i = 0; i < cageCount; i++) {
      const px = c[3 * i]! - s.at.x, py = c[3 * i + 1]! - s.at.y, pz = c[3 * i + 2]! - s.at.z;
      l[3 * i] = e[0]! * px + e[1]! * py + e[2]! * pz; l[3 * i + 1] = e[4]! * px + e[5]! * py + e[6]! * pz; l[3 * i + 2] = e[8]! * px + e[9]! * py + e[10]! * pz;
    }
    s.mesh.quaternion.copy(s.turn);
    s.mesh.position.copy(o3).applyQuaternion(s.turn).negate().add(s.at);
  };

  /** Applique au scan le déplacement de la cage depuis sa pose de repos. */
  const sync = (s: Soft, read = true): void => {
    const t0 = performance.now();
    if (read) { readCage(s); if (s.free) fitPose(s); toLocal(s); cageNormals(s.local, s.cageNormal); }
    const fade = s.fade;
    const P = s.position.array as Float32Array, N = s.normal.array as Float32Array, n = s.restPosition.length / 3;
    const { local: cg, refCage: rc, cageNormal: cn, refCageNormal: rn, bindIndex: bi, bindWeight: bw, bindGain: bg, restPosition: rp, restNormal: rN } = s;
    let maxShift = 0;
    for (let i = 0; i < n; i++) {
      const a = bi[3 * i]! * 3, b = bi[3 * i + 1]! * 3, c = bi[3 * i + 2]! * 3, wa = bw[3 * i]!, wb = bw[3 * i + 1]!, wc = bw[3 * i + 2]!, g = bg[i]! * fade;
      const dx = g * (wa * (cg[a]! - rc[a]!) + wb * (cg[b]! - rc[b]!) + wc * (cg[c]! - rc[c]!));
      const dy = g * (wa * (cg[a + 1]! - rc[a + 1]!) + wb * (cg[b + 1]! - rc[b + 1]!) + wc * (cg[c + 1]! - rc[c + 1]!));
      const dz = g * (wa * (cg[a + 2]! - rc[a + 2]!) + wb * (cg[b + 2]! - rc[b + 2]!) + wc * (cg[c + 2]! - rc[c + 2]!));
      P[3 * i] = rp[3 * i]! + dx; P[3 * i + 1] = rp[3 * i + 1]! + dy; P[3 * i + 2] = rp[3 * i + 2]! + dz;
      const shift = dx * dx + dy * dy + dz * dz;
      if (shift > maxShift) maxShift = shift;
      const nx = rN[3 * i]! + fade * (wa * (cn[a]! - rn[a]!) + wb * (cn[b]! - rn[b]!) + wc * (cn[c]! - rn[c]!));
      const ny = rN[3 * i + 1]! + fade * (wa * (cn[a + 1]! - rn[a + 1]!) + wb * (cn[b + 1]! - rn[b + 1]!) + wc * (cn[c + 1]! - rn[c + 1]!));
      const nz = rN[3 * i + 2]! + fade * (wa * (cn[a + 2]! - rn[a + 2]!) + wb * (cn[b + 2]! - rn[b + 2]!) + wc * (cn[c + 2]! - rn[c + 2]!));
      const l = Math.hypot(nx, ny, nz) || 1;
      N[3 * i] = nx / l; N[3 * i + 1] = ny / l; N[3 * i + 2] = nz / l;
    }
    s.maxShift = Math.sqrt(maxShift);
    s.position.needsUpdate = true; s.normal.needsUpdate = true;
    s.deformed = true;
    syncMs += (performance.now() - t0 - syncMs) * 0.1;
    o.onDeform();
  };

  const createWorld = async (): Promise<World> => {
    // Spécificateur en variable : aucun build n'embarque Jolt (3 Mo, et son chargeur vise aussi Node). La page le résout
    // par son importmap (tools/build.mjs) ; une page sans cette entrée n'a pas de fruits mous (erreur consignée).
    const spec = 'jolt-physics';
    const J = await ((await import(spec)) as { default: typeof JoltModule }).default();
    const settings = new J.JoltSettings();
    const pairs = new J.ObjectLayerPairFilterTable(2);
    pairs.EnableCollision(LAYER_STATIC, LAYER_MOVING);
    pairs.EnableCollision(LAYER_MOVING, LAYER_MOVING);
    const broad = new J.BroadPhaseLayerInterfaceTable(2, 2);
    broad.MapObjectToBroadPhaseLayer(LAYER_STATIC, new J.BroadPhaseLayer(0));
    broad.MapObjectToBroadPhaseLayer(LAYER_MOVING, new J.BroadPhaseLayer(1));
    settings.mObjectLayerPairFilter = pairs;
    settings.mBroadPhaseLayerInterface = broad;
    settings.mObjectVsBroadPhaseLayerFilter = new J.ObjectVsBroadPhaseLayerFilterTable(broad, 2, pairs, 2);
    const jolt = new J.JoltInterface(settings);
    J.destroy(settings);
    const system = jolt.GetPhysicsSystem(), bodies = system.GetBodyInterface();
    const contacts = new Set<number>();
    const listener = new J.SoftBodyContactListenerJS();
    listener.OnSoftBodyContactValidate = () => J.SoftBodyValidateResult_AcceptContact;
    listener.OnSoftBodyContactAdded = body => { contacts.add(body); };
    system.SetSoftBodyContactListener(listener);
    const g = new J.Vec3(0, -GRAVITY, 0); system.SetGravity(g); J.destroy(g);
    // Tolérance de pénétration par défaut : 2 cm, pensée pour le mètre. Ici 0,5 mm.
    const ps = system.GetPhysicsSettings(); ps.mPenetrationSlop = 0.5 * MM; system.SetPhysicsSettings(ps);
    const quat = new J.Quat(0, 0, 0, 1);
    // Sol : le dessus de la planche, au point le plus bas des fruits (ils y ont été posés par createFruitScene).
    let floorY = Infinity;
    for (const m of o.meshes) { m.geometry.computeBoundingBox(); floorY = Math.min(floorY, m.geometry.boundingBox!.min.y); }
    const body = (shape: JoltModule.Shape, x: number, y: number, z: number, motion: number, layer: number): JoltModule.Body => {
      const p = new J.RVec3(x, y, z), cs = new J.BodyCreationSettings(shape, p, quat, motion, layer);
      cs.mFriction = 0.8;
      const b = bodies.CreateBody(cs);
      J.destroy(cs); J.destroy(p);
      bodies.AddBody(b.GetID(), J.EActivation_Activate);
      return b;
    };
    const box = (hx: number, hy: number, hz: number, x: number, y: number, z: number): void => {
      const half = new J.Vec3(hx, hy, hz);
      body(new J.BoxShape(half, Math.min(0.002, 0.5 * hy)), x, y, z, J.EMotionType_Static, LAYER_STATIC);
      J.destroy(half);
    };
    // Planche : pavé de son emprise, dessus plat à la hauteur des fruits ; autour et plus bas, le socle.
    const board = o.group.getObjectByName('planche') as Mesh | undefined;
    let range = 3;
    if (board) {
      board.geometry.computeBoundingBox();
      const b = board.geometry.boundingBox!, low = b.min.y + board.position.y;
      const hx = 0.5 * (b.max.x - b.min.x), hz = 0.5 * (b.max.z - b.min.z), hy = Math.max(0.5 * (floorY - low), 0.004);
      box(hx, hy, hz, 0.5 * (b.max.x + b.min.x) + board.position.x, floorY - hy, 0.5 * (b.max.z + b.min.z) + board.position.z);
      box(20, 0.5, 20, 0, floorY - 2 * hy - 0.5, 0);
      range = 1.25 * Math.max(hx, hz);
    } else box(20, 0.5, 20, 0, floorY - 0.5, 0);
    const finger = body(new J.SphereShape(FINGER_RADIUS), fingerAt.x, fingerAt.y, fingerAt.z, J.EMotionType_Kinematic, LAYER_MOVING);
    return { J, jolt, bodies, quat, finger, floorY, range, contacts, listener };
  };

  const createSoft = (w: World, mesh: Mesh): Soft => {
    const { J, bodies } = w, g = mesh.geometry;
    g.computeBoundingBox();
    const box = g.boundingBox!, center = box.getCenter(new Vector3()), half = box.getSize(new Vector3()).multiplyScalar(0.5);
    const position = g.getAttribute('position') as BufferAttribute, normal = g.getAttribute('normal') as BufferAttribute, n = position.count;
    const s = {
      mesh, position, normal,
      restPosition: (position.array as Float32Array).slice(), restNormal: (normal.array as Float32Array).slice(),
      bindIndex: new Uint16Array(n * 3), bindWeight: new Float32Array(n * 3), bindGain: new Float32Array(n),
      refCage: new Float32Array(cageCount * 3), refCageNormal: new Float32Array(cageCount * 3), origin: new Vector3(),
      cage: new Float32Array(cageCount * 3), local: new Float32Array(cageCount * 3), cageNormal: new Float32Array(cageCount * 3),
      at: new Vector3(), turn: new Quaternion(),
      center, half, invMass: 0, free: false, perched: false, hullIn: false, deformed: false, idle: -1, fade: 1, fading: false, maxShift: 0,
    } as unknown as Soft;
    bind(s);
    // Cage au repos (autour du centre de la boîte), son volume, sa masse à la densité de l'eau (unités de 250 mm), bornée.
    const start = new Float32Array(cageCount * 3);
    for (let i = 0; i < cageCount; i++) {
      start[3 * i] = cage.unit[3 * i]! * half.x * radius[i]!; start[3 * i + 1] = cage.unit[3 * i + 1]! * half.y * radius[i]!; start[3 * i + 2] = cage.unit[3 * i + 2]! * half.z * radius[i]!;
    }
    let volume = 0;
    for (let k = 0; k < cage.faces.length; k += 3) {
      const a = cage.faces[k]! * 3, b = cage.faces[k + 1]! * 3, c = cage.faces[k + 2]! * 3;
      volume += (start[a]! * (start[b + 1]! * start[c + 2]! - start[b + 2]! * start[c + 1]!) + start[a + 1]! * (start[b + 2]! * start[c]! - start[b]! * start[c + 2]!) + start[a + 2]! * (start[b]! * start[c + 1]! - start[b + 1]! * start[c]!)) / 6;
    }
    volume = Math.abs(volume);
    const mass = Math.min(0.5, Math.max(0.03, volume * 0.25 ** 3 * 1000));
    s.invMass = cageCount / mass;
    const shared = new J.SoftBodySharedSettings();
    const sv = new J.SoftBodySharedSettingsVertex();
    for (let i = 0; i < cageCount; i++) {
      sv.mInvMass = s.invMass;
      sv.mPosition.x = start[3 * i]!; sv.mPosition.y = start[3 * i + 1]!; sv.mPosition.z = start[3 * i + 2]!;
      shared.mVertices.push_back(sv);
    }
    J.destroy(sv);
    const face = new J.SoftBodySharedSettingsFace(0, 0, 0, 0);
    for (let k = 0; k < cage.faces.length; k += 3) {
      face.set_mVertex(0, cage.faces[k]!); face.set_mVertex(1, cage.faces[k + 1]!); face.set_mVertex(2, cage.faces[k + 2]!);
      shared.AddFace(face);
    }
    J.destroy(face);
    const attr = new J.SoftBodySharedSettingsVertexAttributes();
    attr.mCompliance = attr.mShearCompliance = EDGE_COMPLIANCE; attr.mBendCompliance = BEND_COMPLIANCE;
    shared.CreateConstraints(attr, 1, J.SoftBodySharedSettings_EBendType_Distance);
    J.destroy(attr);
    shared.Optimize();
    const p = new J.RVec3(center.x, center.y, center.z);
    const cs = new J.SoftBodyCreationSettings(shared, p, w.quat, LAYER_MOVING);
    cs.mPressure = PRESSURE * volume / PRESSURE_VOLUME;
    cs.mNumIterations = 12;
    cs.mLinearDamping = 0.9;
    cs.mFriction = 0.8;
    cs.mRestitution = 0.02;
    cs.mVertexRadius = 0.4 * MM; cs.mUpdatePosition = true;
    const body = bodies.CreateSoftBody(cs);
    J.destroy(cs); J.destroy(p);
    bodies.AddBody(body.GetID(), J.EActivation_Activate);
    s.body = body; s.motion = J.castObject(body.GetMotionProperties(), J.SoftBodyMotionProperties);
    // Dessous du fruit fixé à la planche (masse inverse nulle) : sans cela un petit fruit léger (litchi, poire couchée)
    // file de sous le doigt au lieu de s'enfoncer (essai du 17 nov. : 34 à 58 mm de fuite). Fixé après la création : Jolt
    // ne relie pas entre eux les sommets déjà fixes dans les réglages, et une fois libérés ils s'envolaient.
    const verts = s.motion.GetVertices();
    for (let i = 0; i < cageCount; i++) if (cage.unit[3 * i + 1]! < ANCHOR_BELOW) verts.at(i).mInvMass = 0;
    return s;
  };

  const prepare = (): Promise<void> => loading ??= (async () => {
    const w = await createWorld();
    if (disposed) return;
    for (const m of o.meshes) softs.push(createSoft(w, m));
    // Stabilisation : la cage se pose et prend sa forme sous pression ; cette pose devient la référence (déplacement nul).
    for (let i = 0; i < SETTLE_STEPS; i++) w.jolt.Step(STEP, 1);
    for (const s of softs) {
      readCage(s);
      const c = s.cage, m = s.origin.set(0, 0, 0);
      for (let i = 0; i < cageCount; i++) { m.x += c[3 * i]!; m.y += c[3 * i + 1]!; m.z += c[3 * i + 2]!; }
      m.multiplyScalar(1 / cageCount); s.at.copy(m);
      for (let i = 0; i < cageCount; i++) { s.refCage[3 * i] = c[3 * i]! - m.x; s.refCage[3 * i + 1] = c[3 * i + 1]! - m.y; s.refCage[3 * i + 2] = c[3 * i + 2]! - m.z; }
      cageNormals(s.refCage, s.refCageNormal);
      w.bodies.DeactivateBody(s.body.GetID());
      // Enveloppe convexe du fruit posé, hors du monde tant qu'aucun fruit n'est libre.
      const hs = new w.J.ConvexHullShapeSettings(), pt = new w.J.Vec3(0, 0, 0);
      for (let i = 0; i < HULL_POINTS; i++) { pt.Set(s.refCage[3 * i]!, s.refCage[3 * i + 1]!, s.refCage[3 * i + 2]!); hs.mPoints.push_back(pt); }
      hs.mMaxConvexRadius = 0.002;
      const made = hs.Create();
      if (made.HasError()) throw new Error(`enveloppe de ${s.mesh.name} : ${made.GetError().c_str()}`);
      const p = new w.J.RVec3(m.x, m.y, m.z), cs = new w.J.BodyCreationSettings(made.Get(), p, w.quat, w.J.EMotionType_Static, LAYER_STATIC);
      cs.mFriction = 0.8;
      s.hull = w.bodies.CreateBody(cs);
      w.J.destroy(cs); w.J.destroy(p); w.J.destroy(pt);
    }
    world = w;
  })();

  const moveFinger = (w: World, x: number, y: number, z: number, teleport: boolean): void => {
    const p = new w.J.RVec3(x, y, z);
    if (teleport) w.bodies.SetPosition(w.finger.GetID(), p, w.J.EActivation_Activate);
    else w.bodies.MoveKinematic(w.finger.GetID(), p, w.quat, STEP);
    w.J.destroy(p);
    fingerAt.set(x, y, z);
  };

  /** Remet le scan sur ses sommets d'origine et la cage sur sa pose de repos, à l'arrêt. */
  const rest = (w: World, s: Soft): void => {
    (s.position.array as Float32Array).set(s.restPosition); (s.normal.array as Float32Array).set(s.restNormal);
    s.position.needsUpdate = true; s.normal.needsUpdate = true;
    // Pose de repos de la cage, portée à la pose du fruit.
    const e = rot.makeRotationFromQuaternion(s.turn).elements, r = s.refCage, t = s.cage;
    let low = Infinity;
    for (let i = 0; i < cageCount; i++) {
      const x = r[3 * i]!, y = r[3 * i + 1]!, z = r[3 * i + 2]!;
      t[3 * i] = s.at.x + e[0]! * x + e[4]! * y + e[8]! * z; t[3 * i + 1] = s.at.y + e[1]! * x + e[5]! * y + e[9]! * z; t[3 * i + 2] = s.at.z + e[2]! * x + e[6]! * y + e[10]! * z;
      low = Math.min(low, t[3 * i + 1]!);
    }
    const verts = s.motion.GetVertices(), c = s.body.GetPosition(), cx = c.GetX(), cy = c.GetY(), cz = c.GetZ();
    // Un fruit qui vient de se poser est fixé par son nouveau dessous, comme à l'origine.
    const pin = low + ANCHOR_HEIGHT * Math.min(s.half.x, s.half.y, s.half.z);
    for (let i = 0; i < cageCount; i++) {
      const v = verts.at(i), x = t[3 * i]! - cx, y = t[3 * i + 1]! - cy, z = t[3 * i + 2]! - cz;
      v.mPosition.Set(x, y, z); v.mPreviousPosition.Set(x, y, z); v.mVelocity.Set(0, 0, 0);
      if (s.free) v.mInvMass = t[3 * i + 1]! < pin ? 0 : s.invMass;
    }
    w.bodies.DeactivateBody(s.body.GetID());
    if (s.free) {
      s.free = false; s.perched = low > w.floorY + 3 * MM;
      const p = new w.J.RVec3(s.at.x, s.at.y, s.at.z), q = new w.J.Quat(s.turn.x, s.turn.y, s.turn.z, s.turn.w);
      w.bodies.SetPositionAndRotation(s.hull.GetID(), p, q, w.J.EActivation_DontActivate);
      w.J.destroy(p); w.J.destroy(q);
    }
    toLocal(s);
    s.deformed = false; s.maxShift = 0; s.idle = -1; s.fade = 1; s.fading = false;
    o.onDeform();
  };

  const beginPress = (index: number, hit: Vector3, dir: Vector3): void => {
    press.index = index; press.hit.copy(hit); press.dir.copy(dir).normalize(); press.depth = 0; press.armed = false; press.wantCarry = false;
    carry.goal.copy(hit);
    void prepare();
  };
  /** Libère le dessous d'un fruit : il suit la gravité, sa pose suit la cage. */
  const unpin = (w: World, s: Soft): void => {
    const verts = s.motion.GetVertices();
    for (let i = 0; i < cageCount; i++) verts.at(i).mInvMass = s.invMass;
    s.free = true; s.perched = false;
    w.bodies.ActivateBody(s.body.GetID());
  };
  /** L'appui devient un porté : le doigt se retire, les sommets voisins du point saisi sont tenus. */
  const beginCarry = (w: World, s: Soft): void => {
    if (s.fading) rest(w, s);
    moveFinger(w, 0, 40, 0, true);
    unpin(w, s);
    // Les fruits posés sur un autre perdent peut-être leur appui : ils retombent.
    for (const other of softs) if (other !== s && other.perched && other.idle < 0) { unpin(w, other); other.idle = 0; }
    readCage(s);
    const c = s.cage, h = press.hit, far = GRIP * Math.min(s.half.x, s.half.y, s.half.z);
    const byDistance = Array.from({ length: cageCount }, (_, i) => [Math.hypot(c[3 * i]! - h.x, c[3 * i + 1]! - h.y, c[3 * i + 2]! - h.z), i] as const).sort((a, b) => a[0] - b[0]);
    carry.grip = byDistance.filter(([d], k) => k < GRIP_MIN || (d < far && k < GRIP_MAX)).map(([, i]) => i);
    carry.offset = carry.grip.flatMap((i) => [c[3 * i]! - h.x, c[3 * i + 1]! - h.y, c[3 * i + 2]! - h.z]);
    carry.low = Math.min(...carry.grip.map((_, k) => carry.offset[3 * k + 1]!));
    const verts = s.motion.GetVertices();
    for (const i of carry.grip) verts.at(i).mInvMass = 0;
    carry.handle.copy(h); carry.speed.set(0, 0, 0);
    carry.on = true;
  };
  /** Cible de la prise, bornée : au-dessus de la planche, pas trop haut, pas trop loin du centre. */
  const setGoal = (w: World, x: number, y: number, z: number): void => {
    carry.goal.set(Math.max(-w.range, Math.min(w.range, x)), Math.max(w.floorY + 2 * MM - carry.low, Math.min(w.floorY + CARRY_HEIGHT, y)), Math.max(-w.range, Math.min(w.range, z)));
  };
  const endPress = (): void => {
    if (press.index < 0) return;
    const s = softs[press.index];
    if (s) s.idle = 0;
    if (carry.on && s) {
      // Lâcher : la prise se défait, le fruit garde l'élan du geste.
      const verts = s.motion.GetVertices(), t = carry.speed.clampLength(0, THROW_MAX).multiplyScalar(CARRY_FOLLOW);
      for (const i of carry.grip) verts.at(i).mInvMass = s.invMass;
      for (let i = 0; i < cageCount; i++) { const v = verts.at(i).mVelocity; v.Set(v.GetX() + t.x, v.GetY() + t.y, v.GetZ() + t.z); }
    }
    carry.on = false; press.wantCarry = false;
    press.index = -1; press.pointer = -1;
    if (world) moveFinger(world, 0, 40, 0, true);
  };

  const update = (dt: number): void => {
    const w = world;
    if (!w || disposed) return;
    const pressed = press.index >= 0 ? softs[press.index]! : null;
    if (pressed && press.wantCarry && !carry.on) { beginCarry(w, pressed); setGoal(w, carry.goal.x, carry.goal.y, carry.goal.z); }
    const live = softs.filter((s) => s === pressed || (s.idle >= 0 && s.idle < (s.free ? FALL_TIMEOUT : RELEASE_TIMEOUT) && s.body.IsActive()));
    // Fin d'un retour de forme (corps endormi par Jolt, ou délai passé) : le creux qui reste s'efface, puis le scan
    // reprend exactement ses sommets d'origine et la cage sa pose de repos, là où le fruit s'est arrêté s'il était libre.
    for (const s of softs) if (s.idle >= 0 && !live.includes(s)) {
      if (!s.fading) { s.fading = true; readCage(s); if (s.free) fitPose(s); toLocal(s); cageNormals(s.local, s.cageNormal); w.bodies.DeactivateBody(s.body.GetID()); }
      s.fade = Math.max(0, s.fade - dt / FADE_TIME);
      if (s.fade > 0) sync(s, false); else rest(w, s);
    }
    // Enveloppes des fruits posés : présentes tant qu'un fruit est libre, sauf celle d'un fruit en cours de simulation.
    const anyFree = live.some((s) => s.free);
    for (const s of softs) {
      const want = anyFree && !live.includes(s) && !s.fading;
      if (want !== s.hullIn) { if (want) w.bodies.AddBody(s.hull.GetID(), w.J.EActivation_DontActivate); else w.bodies.RemoveBody(s.hull.GetID()); s.hullIn = want; }
    }
    if (!live.length) { accumulator = 0; return; }
    if (pressed && carry.on) { pressed.idle = 0; w.bodies.ActivateBody(pressed.body.GetID()); }
    else if (pressed) {
      if (pressed.fading) rest(w, pressed);
      pressed.idle = 0;
      w.bodies.ActivateBody(pressed.body.GetID());
      if (!press.armed) {
        // Départ : bille tangente à la peau, du côté du pointeur.
        fingerGoal.copy(press.hit).addScaledVector(press.dir, -FINGER_RADIUS);
        moveFinger(w, fingerGoal.x, fingerGoal.y, fingerGoal.z, true);
        press.armed = true;
      }
      const reach = PRESS_DEPTH * Math.min(pressed.half.x, pressed.half.y, pressed.half.z);
      press.depth = Math.min(reach, press.depth + (reach / PRESS_TIME) * dt);
      fingerGoal.copy(press.hit).addScaledVector(press.dir, press.depth - FINGER_RADIUS);
    }
    for (const s of softs) if (s !== pressed && s.idle >= 0) s.idle += dt;
    accumulator += Math.min(dt, MAX_STEPS * STEP);
    while (accumulator >= STEP) {
      if (pressed && carry.on) {
        // La prise rejoint sa cible en douceur et à vitesse bornée ; les sommets tenus la suivent d'un bloc.
        const d = carry.goal.clone().sub(carry.handle).multiplyScalar(0.25), reach = CARRY_SPEED * STEP;
        if (d.length() > reach) d.setLength(reach);
        carry.handle.add(d);
        carry.speed.lerp(d.clone().multiplyScalar(1 / STEP), 0.2);
        const verts = pressed.motion.GetVertices(), c = pressed.body.GetPosition(), cx = c.GetX(), cy = c.GetY(), cz = c.GetZ();
        // Le reste du fruit accompagne la prise pour l'essentiel : tiré par la seule prise (12 mm par pas, plus de deux
        // mailles de la cage), il se retournait et la pression le faisait éclater (essai du 17 nov.). Le reste du
        // mouvement passe par les contraintes : le fruit ballotte un peu.
        const fx = CARRY_FOLLOW * d.x, fy = CARRY_FOLLOW * d.y, fz = CARRY_FOLLOW * d.z;
        for (let i = 0; i < cageCount; i++) {
          const v = verts.at(i);
          if (v.mInvMass > 0) { const q = v.mPosition; q.Set(q.GetX() + fx, q.GetY() + fy, q.GetZ() + fz); }
        }
        for (let k = 0; k < carry.grip.length; k++) {
          const v = verts.at(carry.grip[k]!);
          v.mPosition.Set(carry.handle.x + carry.offset[3 * k]! - cx, carry.handle.y + carry.offset[3 * k + 1]! - cy, carry.handle.z + carry.offset[3 * k + 2]! - cz);
          v.mVelocity.Set(0, 0, 0);
        }
      } else if (pressed) {
        // Le doigt rejoint sa cible à vitesse bornée : un saut ferait traverser la peau.
        const d = fingerGoal.clone().sub(fingerAt), reach = 0.6 * STEP;
        if (d.length() > reach) d.setLength(reach);
        moveFinger(w, fingerAt.x + d.x, fingerAt.y + d.y, fingerAt.z + d.z, false);
      }
      const t0 = performance.now();
      // La pulpe dissipe la compression pendant le contact, y compris sur un autre fruit.
      // En vol, le lancer conserve son élan et sa gravité.
      for (const s of live) {
        const landing = s.free && s !== pressed && w.contacts.has(w.J.getPointer(s.body));
        s.motion.SetLinearDamping(landing ? 24 : 0.9);
      }
      w.contacts.clear();
      w.jolt.Step(STEP, 1);
      stepMs += (performance.now() - t0 - stepMs) * 0.05;
      accumulator -= STEP;
    }
    for (const s of live) sync(s);
  };

  // --- Pointeur : appui sur un fruit scanné. Écoute en capture, avant l'orbite. ---
  const raycaster = new Raycaster(), ndc = new Vector2(), local = new Vector3(), localDir = new Vector3();
  const inverse = new Matrix4(), forward = new Vector3();
  /** Rayon du pointeur ; `localDir` : sa direction dans le repère du groupe. */
  const aim = (e: PointerEvent): void => {
    const r = o.canvas.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -(((e.clientY - r.top) / r.height) * 2 - 1));
    raycaster.setFromCamera(ndc, o.camera);
    o.group.updateWorldMatrix(true, false);
    inverse.copy(o.group.matrixWorld).invert();
    localDir.copy(raycaster.ray.direction).transformDirection(inverse);
  };
  const pick = (e: PointerEvent): { index: number; hit: Vector3; dir: Vector3 } | null => {
    aim(e);
    const hit = raycaster.intersectObjects(o.meshes as Mesh[], false)[0];
    if (!hit) return null;
    local.copy(hit.point).applyMatrix4(inverse);
    return { index: o.meshes.indexOf(hit.object as Mesh), hit: local.clone(), dir: localDir.clone() };
  };
  const down = (e: PointerEvent): void => {
    if (!api.enabled || !(api.allowPress || api.allowCarry) || disposed || e.button !== 0 || press.index >= 0) return;
    const p = pick(e);
    if (!p) return;
    e.stopImmediatePropagation(); e.preventDefault();
    try { o.canvas.setPointerCapture(e.pointerId); } catch { /* pointeur synthétique ou déjà relâché : le geste continue sans capture */ }
    o.setOrbit(false); o.onGesture();
    beginPress(p.index, p.hit, p.dir);
    press.pointer = e.pointerId; press.downX = e.clientX; press.downY = e.clientY;
    // Plan du porté : vertical, face à la caméra, par le point saisi (monter le pointeur soulève le fruit). Vue plongeante :
    // plan perpendiculaire au regard.
    o.camera.getWorldDirection(forward);
    const y = forward.y; forward.y = 0;
    if (forward.length() < 0.35) forward.y = y;
    carry.planeN.copy(forward).transformDirection(inverse);
    carry.planeAt.copy(p.hit);
    if (!api.allowPress) press.wantCarry = true;
  };
  const move = (e: PointerEvent): void => {
    if (press.index < 0 || e.pointerId !== press.pointer) return;
    e.stopImmediatePropagation();
    o.onGesture();
    // Au-delà de quelques pixels, l'appui devient un porté : la prise suit le pointeur dans le plan du geste.
    if (!press.wantCarry && api.allowCarry && Math.hypot(e.clientX - press.downX, e.clientY - press.downY) > CARRY_AFTER) press.wantCarry = true;
    if (!press.wantCarry) return;
    aim(e);
    local.copy(raycaster.ray.origin).applyMatrix4(inverse);
    const along = localDir.dot(carry.planeN);
    if (Math.abs(along) < 1e-4) return;
    const t = carry.planeAt.clone().sub(local).dot(carry.planeN) / along;
    if (t <= 0) return;
    local.addScaledVector(localDir, t);
    if (world && carry.on) setGoal(world, local.x, local.y, local.z); else carry.goal.copy(local);
  };
  const up = (e: PointerEvent): void => {
    if (press.index < 0 || e.pointerId !== press.pointer) return;
    e.stopImmediatePropagation();
    if (o.canvas.hasPointerCapture(e.pointerId)) o.canvas.releasePointerCapture(e.pointerId);
    endPress();
    o.setOrbit(true);
  };
  o.canvas.addEventListener('pointerdown', down, { capture: true });
  o.canvas.addEventListener('pointermove', move, { capture: true });
  o.canvas.addEventListener('pointerup', up, { capture: true });
  o.canvas.addEventListener('pointercancel', up, { capture: true });

  const api: FruitSoftness = {
    enabled: true, allowPress: true, allowCarry: true,
    get busy() { return press.index >= 0 || softs.some((s) => s.idle >= 0); },
    prepare, update,
    async pressTop(index) {
      await prepare();
      const s = softs[index];
      if (!s) return;
      beginPress(index, new Vector3(s.center.x, s.center.y + s.half.y, s.center.z), new Vector3(0, -1, 0));
    },
    async carry(index, dx, dy, dz) {
      await prepare();
      const s = softs[index];
      if (!s) return;
      if (press.index !== index) {
        endPress();
        const e = rot.makeRotationFromQuaternion(s.turn).elements;
        let top = 0;
        for (let i = 1; i < cageCount; i++) if (e[1]! * s.refCage[3 * i]! + e[5]! * s.refCage[3 * i + 1]! + e[9]! * s.refCage[3 * i + 2]! > e[1]! * s.refCage[3 * top]! + e[5]! * s.refCage[3 * top + 1]! + e[9]! * s.refCage[3 * top + 2]!) top = i;
        const hit = new Vector3(s.refCage[3 * top]!, s.refCage[3 * top + 1]!, s.refCage[3 * top + 2]!).applyQuaternion(s.turn).add(s.at);
        beginPress(index, hit, new Vector3(0, -1, 0));
        press.wantCarry = true;
        update(0);
      }
      if (world) setGoal(world, press.hit.x + dx, press.hit.y + dy, press.hit.z + dz);
    },
    release: endPress,
    state: () => ({
      ready: world !== null, pressing: press.index, carrying: carry.on, stepMs: +stepMs.toFixed(3), syncMs: +syncMs.toFixed(3),
      fruits: softs.map((s) => ({
        name: s.mesh.name, active: s.body.IsActive(), free: s.free, shiftMm: +(s.maxShift / MM).toFixed(2),
        atMm: [s.at.x, s.at.y, s.at.z].map((x) => +(x / MM).toFixed(1)), turnDeg: +(2 * Math.acos(Math.min(1, Math.abs(s.turn.w))) * 180 / Math.PI).toFixed(1), vertices: s.position.count,
      })),
    }),
    dispose() {
      disposed = true;
      o.canvas.removeEventListener('pointerdown', down, { capture: true });
      o.canvas.removeEventListener('pointermove', move, { capture: true });
      o.canvas.removeEventListener('pointerup', up, { capture: true });
      o.canvas.removeEventListener('pointercancel', up, { capture: true });
      if (world) {
        world.J.destroy(world.jolt);
        world.J.destroy(world.listener);
      }
      world = null;
    },
  };
  return api;
}
