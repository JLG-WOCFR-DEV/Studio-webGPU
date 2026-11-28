// Agrume à éplucher : on arrache l'écorce morceau par morceau, puis on détache les quartiers (scène « Orange à éplucher »).
//
// Écorce : un morceau saisi se décolle depuis le bord le plus proche du point saisi. Le front de décollement avance avec le
// glissé du pointeur ; derrière lui, le morceau s'enroule (cintrage de rayon constant, puis lambeau droit). Relâché en
// route, il reste à moitié décollé et se reprend plus tard. Quand le front a traversé le morceau, celui-ci se détache, se
// détend (il garde un pli léger) et suit le pointeur ; relâché, il tombe.
// Quartiers : un quartier assez découvert se tire ; il résiste sur 12 mm puis cède et suit le pointeur.
// Morceaux tombés : corps rigides Jolt (enveloppe convexe), qu'on peut reprendre et relâcher.
// Repère : celui du groupe des fruits, unités de la scène (1 unité = 250 mm), comme src/studio/fruitSoft.ts.
// Limites connues : le fruit entamé ne se porte pas ; un quartier retiré ne laisse pas ses voisins s'affaisser ; l'écorce
// encore en place n'arrête pas les morceaux qui tombent (les quartiers, eux, font obstacle) ; planche à dessus plat.
import { Matrix4, Raycaster, Vector2, Vector3, type BufferAttribute, type Camera, type Group, type Mesh } from 'three/webgpu';
import type JoltModule from 'jolt-physics';
import type { PeelableFruit } from './fruits.js';

type JoltApi = typeof JoltModule;

const MM = 1 / 250;
const GRAVITY = 9.81 * 1000 * MM;
const STEP = 1 / 120;
const MAX_STEPS = 4;
const LAYER_STATIC = 0, LAYER_MOVING = 1;
/** Cintrage de l'écorce derrière le front : rayon, et angle au bout duquel le lambeau reste droit (rad). */
const CURL_RADIUS = 12 * MM, CURL_ANGLE = 1.7;
/** Avance du front (longueur d'arc) par longueur de glissé. */
const PEEL_GAIN = 1.3;
/** Pli gardé par un morceau détaché (part du cintrage), et temps de détente (s). */
const CURL_REST = 0.3, RELAX_TIME = 0.3;
/** Quartier : glissé au bout duquel il cède, part du glissé suivie avant, part de sa surface couverte qui le retient. */
const TEAR = 12 * MM, RESIST = 0.35, COVERED = 0.4;
/** Vitesse maximale transmise au lâcher (unités/s), hauteur maximale du porté, points de l'enveloppe (Jolt : 256 au plus). */
const THROW_MAX = 5, CARRY_HEIGHT = 1.6, HULL_DIRS = 96;

type PieceState = 'on' | 'held' | 'free';

interface Piece {
  kind: 'peel' | 'segment';
  fruit: PeelableFruit;
  mesh: Mesh;
  position: BufferAttribute; normal: BufferAttribute;
  rest: Float32Array; restNormal: Float32Array;
  /** Direction du milieu du morceau (unitaire, repère du fruit). */
  dir: Vector3;
  state: PieceState;
  /** Écorce : sens du décollement (tangent en `dir`), troisième axe, angle de chaque sommet le long de ce sens. */
  axis: Vector3 | null; side: Vector3; phi: Float32Array; phiMin: number; phiMax: number;
  /** Écorce : angle du front (au-delà de phiMax : détaché) et part du cintrage (1 pendant qu'on tire). */
  front: number; curl: number;
  /** Corps rigide du morceau tombé, et point du maillage où se trouve son origine. */
  body: JoltModule.Body | null; pivot: Vector3;
  /** Quartier en place : enveloppe fixe, obstacle pour les morceaux qui tombent. */
  anchor: JoltModule.Body | null;
}

interface World { J: JoltApi; jolt: JoltModule.JoltInterface; bodies: JoltModule.BodyInterface; floorY: number; range: number }

export interface FruitPeeling {
  /** Désactivé : le pointeur retrouve l'orbite sur l'agrume ; les morceaux en chute finissent de tomber. */
  enabled: boolean;
  readonly busy: boolean;
  /** Charge Jolt (appelé seul au premier morceau détaché ; à lancer plus tôt pour éviter l'attente). */
  prepare(): Promise<void>;
  update(dt: number): void;
  /** Essais : décolle le morceau d'écorce `index` de la part `amount` (0 à 1) ; à 1, il se détache et tombe. */
  peel(index: number, amount: number): Promise<void>;
  /** Essais : tire le quartier `index` de (dx, dy, dz) unités et le lâche ; faux s'il est retenu par l'écorce. */
  pull(index: number, dx: number, dy: number, dz: number): Promise<boolean>;
  state(): { ready: boolean; holding: string | null; stepMs: number; pieces: { name: string; state: PieceState; peeled: number; atMm: number[]; active: boolean }[] };
  dispose(): void;
}

export function createFruitPeeling(o: {
  group: Group; fruits: readonly PeelableFruit[]; camera: Camera; canvas: HTMLElement;
  /** Appelé à chaque geste (suspend la chorégraphie de la caméra). */
  onGesture(): void;
  /** Orbite coupée pendant le geste. */
  setOrbit(on: boolean): void;
  /** Un morceau a bougé ou changé de forme (ombres à refaire). */
  onChange(): void;
}): FruitPeeling {
  let world: World | null = null, loading: Promise<void> | null = null, disposed = false;
  let accumulator = 0, stepMs = 0;
  const pieces: Piece[] = [];
  for (const fruit of o.fruits) {
    const make = (kind: Piece['kind'], mesh: Mesh, dir: Vector3): void => {
      const position = mesh.geometry.getAttribute('position') as BufferAttribute, normal = mesh.geometry.getAttribute('normal') as BufferAttribute;
      mesh.geometry.computeBoundingSphere();
      pieces.push({
        kind, fruit, mesh, position, normal, rest: (position.array as Float32Array).slice(), restNormal: (normal.array as Float32Array).slice(),
        dir: dir.clone().normalize(), state: 'on', axis: null, side: new Vector3(), phi: new Float32Array(0), phiMin: 0, phiMax: 0, front: 0, curl: 1,
        body: null, pivot: new Vector3(), anchor: null,
      });
    };
    fruit.peels.forEach((m, i) => make('peel', m, fruit.peelDirs[i]!));
    fruit.segments.forEach((m, i) => make('segment', m, fruit.segmentDirs[i]!));
  }
  const meshes = pieces.map((p) => p.mesh);
  // Geste en cours : morceau, mode, point saisi et cible du pointeur (repère du groupe), plan du glissé.
  const hand = {
    piece: null as Piece | null, pointer: -1, mode: 'peel' as 'peel' | 'pull' | 'stuck' | 'hold',
    grab: new Vector3(), goal: new Vector3(), planeAt: new Vector3(), planeN: new Vector3(), base: new Vector3(), startFront: 0, low: 0, speed: new Vector3(),
  };
  const a3 = new Vector3(), b3 = new Vector3(), c3 = new Vector3();

  // --- Écorce : décollement ---
  /** Fixe le sens du décollement et range les sommets le long de ce sens. */
  const setAxis = (pc: Piece, p: Vector3): void => {
    pc.axis = p.clone().addScaledVector(pc.dir, -p.dot(pc.dir)).normalize();
    pc.side.crossVectors(pc.dir, pc.axis);
    const n = pc.rest.length / 3, c = pc.dir, ax = pc.axis;
    pc.phi = new Float32Array(n);
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < n; i++) {
      const x = pc.rest[3 * i]!, y = pc.rest[3 * i + 1]!, z = pc.rest[3 * i + 2]!;
      const f = Math.atan2(x * ax.x + y * ax.y + z * ax.z, x * c.x + y * c.y + z * c.z);
      pc.phi[i] = f; lo = Math.min(lo, f); hi = Math.max(hi, f);
    }
    pc.phiMin = lo; pc.phiMax = hi; pc.front = lo;
  };
  /**
   * Morceau décollé jusqu'au front : devant, les sommets d'origine ; derrière, la feuille s'enroule autour d'un axe
   * parallèle au front, posé à `CURL_RADIUS` au-dessus de l'écorce (zeste à l'intérieur du pli), puis file droit.
   */
  const deform = (pc: Piece): void => {
    const P = pc.position.array as Float32Array, N = pc.normal.array as Float32Array, R0 = pc.rest, N0 = pc.restNormal, phi = pc.phi, n = phi.length;
    const c = pc.dir, p = pc.axis!, w = pc.side, front = Math.min(pc.front, pc.phiMax), cf = Math.cos(front), sf = Math.sin(front), R = pc.fruit.radius;
    const nx = c.x * cf + p.x * sf, ny = c.y * cf + p.y * sf, nz = c.z * cf + p.z * sf;
    const px = -c.x * sf + p.x * cf, py = -c.y * sf + p.y * cf, pz = -c.z * sf + p.z * cf;
    const fx = nx * R, fy = ny * R, fz = nz * R, rho = CURL_RADIUS / pc.curl, cap = CURL_ANGLE * pc.curl;
    for (let i = 0; i < n; i++) {
      const k = 3 * i;
      if (phi[i]! >= front) { P[k] = R0[k]!; P[k + 1] = R0[k + 1]!; P[k + 2] = R0[k + 2]!; N[k] = N0[k]!; N[k + 1] = N0[k + 1]!; N[k + 2] = N0[k + 2]!; continue; }
      const rx = R0[k]! - fx, ry = R0[k + 1]! - fy, rz = R0[k + 2]! - fz;
      const a = Math.max(0, -(rx * px + ry * py + rz * pz)), h = rx * nx + ry * ny + rz * nz, l = rx * w.x + ry * w.y + rz * w.z;
      const th = Math.min(a / rho, cap), extra = a - rho * th, s = Math.sin(th), co = Math.cos(th), r2 = rho - h;
      const X = -r2 * s - extra * co, Y = rho - r2 * co + extra * s;
      P[k] = fx + px * X + nx * Y + w.x * l; P[k + 1] = fy + py * X + ny * Y + w.y * l; P[k + 2] = fz + pz * X + nz * Y + w.z * l;
      const np = N0[k]! * px + N0[k + 1]! * py + N0[k + 2]! * pz, nn = N0[k]! * nx + N0[k + 1]! * ny + N0[k + 2]! * nz, nl = N0[k]! * w.x + N0[k + 1]! * w.y + N0[k + 2]! * w.z;
      const np2 = np * co + nn * s, nn2 = -np * s + nn * co;
      N[k] = px * np2 + nx * nn2 + w.x * nl; N[k + 1] = py * np2 + ny * nn2 + w.y * nl; N[k + 2] = pz * np2 + nz * nn2 + w.z * nl;
    }
    pc.position.needsUpdate = true; pc.normal.needsUpdate = true;
    // Le lancer de rayon du pointeur teste d'abord cette sphère.
    pc.mesh.geometry.computeBoundingSphere();
    o.onChange();
  };
  const peeled = (pc: Piece): number => pc.kind !== 'peel' ? 0 : pc.state !== 'on' ? 1 : pc.axis ? (pc.front - pc.phiMin) / Math.max(1e-6, pc.phiMax - pc.phiMin) : 0;
  /** Part de la surface d'un quartier encore sous l'écorce : sept points de son dos, chacun sous le morceau le plus proche. */
  const covered = (pc: Piece): number => {
    const up = a3.set(0, 1, 0), turn = b3.crossVectors(up, pc.dir).normalize();
    let hidden = 0, count = 0;
    for (const [lat, lon] of [[-1, 0], [-0.55, 0], [0, 0], [0.55, 0], [1, 0], [0, -0.2], [0, 0.2]] as const) {
      c3.copy(pc.dir).multiplyScalar(Math.cos(lat)).addScaledVector(up, Math.sin(lat)).addScaledVector(turn, lon).normalize();
      let over: Piece | null = null, score = -Infinity;
      for (const q of pieces) if (q.kind === 'peel' && q.fruit === pc.fruit) { const sc = q.dir.dot(c3); if (sc > score) { score = sc; over = q; } }
      if (over && peeled(over) < 0.5) hidden++;
      count++;
    }
    return hidden / count;
  };

  // --- Physique des morceaux détachés ---
  const createWorld = async (): Promise<World> => {
    // Spécificateur en variable : aucun build n'embarque Jolt ; la page le résout par son importmap (tools/build.mjs).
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
    const g = new J.Vec3(0, -GRAVITY, 0); system.SetGravity(g); J.destroy(g);
    const ps = system.GetPhysicsSettings(); ps.mPenetrationSlop = 0.5 * MM; system.SetPhysicsSettings(ps);
    // Sol : le dessus de la planche, au point le plus bas des fruits (posés par createFruitScene).
    let floorY = Infinity;
    for (const pc of pieces) for (let i = 1; i < pc.rest.length; i += 3) floorY = Math.min(floorY, pc.rest[i]! + pc.fruit.center.y);
    const quat = new J.Quat(0, 0, 0, 1);
    const box = (hx: number, hy: number, hz: number, x: number, y: number, z: number): void => {
      const half = new J.Vec3(hx, hy, hz), p = new J.RVec3(x, y, z);
      const cs = new J.BodyCreationSettings(new J.BoxShape(half, Math.min(0.002, 0.5 * hy)), p, quat, J.EMotionType_Static, LAYER_STATIC);
      cs.mFriction = 0.8;
      bodies.AddBody(bodies.CreateBody(cs).GetID(), J.EActivation_DontActivate);
      J.destroy(cs); J.destroy(p); J.destroy(half);
    };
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
    J.destroy(quat);
    return { J, jolt, bodies, floorY, range };
  };

  /** Corps d'un morceau : enveloppe convexe de ses sommets actuels (les plus lointains dans 96 directions), autour de leur milieu. */
  const makeBody = (w: World, pc: Piece, fixed: boolean): JoltModule.Body => {
    const { J } = w, P = pc.position.array as Float32Array, n = P.length / 3, picked = new Set<number>();
    for (let d = 0; d < HULL_DIRS; d++) {
      const y = 1 - (2 * (d + 0.5)) / HULL_DIRS, r = Math.sqrt(1 - y * y), a = d * 2.39996323, dx = r * Math.cos(a), dz = r * Math.sin(a);
      let best = 0, score = -Infinity;
      for (let i = 0; i < n; i++) { const sc = P[3 * i]! * dx + P[3 * i + 1]! * y + P[3 * i + 2]! * dz; if (sc > score) { score = sc; best = i; } }
      picked.add(best);
    }
    const g = pc.pivot.set(0, 0, 0);
    for (const i of picked) { g.x += P[3 * i]!; g.y += P[3 * i + 1]!; g.z += P[3 * i + 2]!; }
    g.multiplyScalar(1 / picked.size);
    const hs = new J.ConvexHullShapeSettings(), pt = new J.Vec3(0, 0, 0);
    for (const i of picked) { pt.Set(P[3 * i]! - g.x, P[3 * i + 1]! - g.y, P[3 * i + 2]! - g.z); hs.mPoints.push_back(pt); }
    hs.mMaxConvexRadius = 0.002;
    const made = hs.Create();
    if (made.HasError()) throw new Error(`enveloppe de ${pc.mesh.name} : ${made.GetError().c_str()}`);
    const at = a3.copy(g).applyQuaternion(pc.mesh.quaternion).add(pc.mesh.position);
    const p = new J.RVec3(at.x, at.y, at.z), q = new J.Quat(pc.mesh.quaternion.x, pc.mesh.quaternion.y, pc.mesh.quaternion.z, pc.mesh.quaternion.w);
    const cs = new J.BodyCreationSettings(made.Get(), p, q, fixed ? J.EMotionType_Static : J.EMotionType_Dynamic, fixed ? LAYER_STATIC : LAYER_MOVING);
    cs.mFriction = 0.8; cs.mRestitution = 0.05; cs.mLinearDamping = 0.2; cs.mAngularDamping = 0.6;
    const body = w.bodies.CreateBody(cs);
    J.destroy(cs); J.destroy(p); J.destroy(q); J.destroy(pt);
    return body;
  };

  const prepare = (): Promise<void> => loading ??= (async () => {
    const w = await createWorld();
    if (disposed) return;
    for (const pc of pieces) if (pc.kind === 'segment' && pc.state === 'on') {
      pc.anchor = makeBody(w, pc, true);
      w.bodies.AddBody(pc.anchor.GetID(), w.J.EActivation_DontActivate);
    }
    world = w;
  })();

  /** Le morceau détaché passe du pointeur à la physique, avec l'élan du geste. */
  const drop = (w: World, pc: Piece, speed: Vector3): void => {
    if (pc.kind === 'peel' && pc.curl > CURL_REST) { pc.curl = CURL_REST; deform(pc); }
    const { J } = w;
    if (!pc.body) pc.body = makeBody(w, pc, false);
    else {
      const at = a3.copy(pc.pivot).applyQuaternion(pc.mesh.quaternion).add(pc.mesh.position);
      const p = new J.RVec3(at.x, at.y, at.z), q = new J.Quat(pc.mesh.quaternion.x, pc.mesh.quaternion.y, pc.mesh.quaternion.z, pc.mesh.quaternion.w);
      w.bodies.SetPositionAndRotation(pc.body.GetID(), p, q, J.EActivation_DontActivate);
      J.destroy(p); J.destroy(q);
    }
    w.bodies.AddBody(pc.body.GetID(), J.EActivation_Activate);
    const t = b3.copy(speed).clampLength(0, THROW_MAX), v = new J.Vec3(t.x, t.y, t.z);
    w.bodies.SetLinearVelocity(pc.body.GetID(), v);
    // Un peu de rotation : le morceau ne tombe pas comme une pierre.
    v.Set(-1.5 * t.z + 0.6, 0.4, 1.5 * t.x - 0.6);
    w.bodies.SetAngularVelocity(pc.body.GetID(), v);
    J.destroy(v);
    pc.state = 'free';
  };
  /** Le morceau quitte le fruit (ou la planche) et suit le pointeur. */
  const hold = (pc: Piece): void => {
    if (pc.state === 'free' && pc.body && world) world.bodies.RemoveBody(pc.body.GetID());
    if (pc.anchor && world) { world.bodies.RemoveBody(pc.anchor.GetID()); world.bodies.DestroyBody(pc.anchor.GetID()); }
    pc.anchor = null;
    pc.state = 'held';
    hand.mode = 'hold'; hand.base.copy(pc.mesh.position); hand.grab.copy(hand.goal); hand.speed.set(0, 0, 0);
    // Point le plus bas du morceau sous l'origine de son maillage : il ne passe pas sous la planche.
    const P = pc.position.array as Float32Array, e = new Matrix4().makeRotationFromQuaternion(pc.mesh.quaternion).elements;
    let low = Infinity;
    for (let i = 0; i < P.length; i += 3) low = Math.min(low, e[1]! * P[i]! + e[5]! * P[i + 1]! + e[9]! * P[i + 2]!);
    hand.low = low;
    void prepare();
  };
  const release = (): void => {
    const pc = hand.piece;
    hand.piece = null; hand.pointer = -1;
    if (!pc || pc.state !== 'held') return;
    const speed = hand.speed.clone();
    if (world) drop(world, pc, speed);
    else void prepare().then(() => { if (world && !disposed && pc.state === 'held' && hand.piece !== pc) drop(world, pc, speed); });
  };

  const update = (dt: number): void => {
    if (disposed) return;
    const pc = hand.piece;
    if (pc) {
      const d = a3.copy(hand.goal).sub(hand.grab), pull = d.length();
      if (hand.mode === 'peel') {
        // Saisi près de son milieu, le morceau se décolle dans le sens du glissé.
        if (!pc.axis && pull > 2 * MM) setAxis(pc, d.lengthSq() - d.dot(pc.dir) ** 2 > 1e-10 ? d : b3.set(pc.dir.y, pc.dir.z, pc.dir.x));
        if (pc.axis) {
          const front = hand.startFront + PEEL_GAIN * pull / pc.fruit.radius;
          if (front > pc.front) { pc.front = front; deform(pc); }
          if (pc.front >= pc.phiMax) hold(pc);
        }
      } else if (hand.mode === 'pull') {
        if (pull >= TEAR) hold(pc);
        else { pc.mesh.position.copy(pc.fruit.center).addScaledVector(d, RESIST); o.onChange(); }
      } else if (hand.mode === 'stuck') {
        pc.mesh.position.copy(pc.fruit.center).addScaledVector(d, Math.min(0.1, 1.5 * MM / Math.max(pull, 1e-9)));
        o.onChange();
      } else {
        const w = world, floor = w ? w.floorY : pc.fruit.center.y - pc.fruit.radius, range = w ? w.range : 3;
        const goal = b3.copy(hand.base).add(d), before = c3.copy(pc.mesh.position);
        goal.set(Math.max(-range, Math.min(range, goal.x)), Math.max(floor + 1 * MM - hand.low, Math.min(floor + CARRY_HEIGHT, goal.y)), Math.max(-range, Math.min(range, goal.z)));
        pc.mesh.position.lerp(goal, 1 - Math.exp(-dt * 25));
        if (dt > 0) hand.speed.lerp(before.sub(pc.mesh.position).multiplyScalar(-1 / dt), 0.3);
        o.onChange();
      }
    }
    for (const q of pieces) {
      // Morceau d'écorce détaché : il se détend en gardant un pli.
      if (q.kind === 'peel' && q.state === 'held' && q.curl > CURL_REST) { q.curl = Math.max(CURL_REST, q.curl - (1 - CURL_REST) * dt / RELAX_TIME); deform(q); }
      // Quartier relâché avant d'avoir cédé : il revient en place.
      if (q.kind === 'segment' && q.state === 'on' && q !== pc && q.mesh.position.distanceToSquared(q.fruit.center) > 0) {
        q.mesh.position.lerp(q.fruit.center, 1 - Math.exp(-dt * 18));
        if (q.mesh.position.distanceTo(q.fruit.center) < 0.02 * MM) q.mesh.position.copy(q.fruit.center);
        o.onChange();
      }
    }
    const w = world;
    if (!w) return;
    const live = pieces.filter((q) => q.state === 'free' && q.body?.IsActive());
    if (!live.length) { accumulator = 0; return; }
    accumulator += Math.min(dt, MAX_STEPS * STEP);
    while (accumulator >= STEP) {
      const t0 = performance.now();
      w.jolt.Step(STEP, 1);
      stepMs += (performance.now() - t0 - stepMs) * 0.05;
      accumulator -= STEP;
    }
    for (const q of live) {
      const p = q.body!.GetPosition(), r = q.body!.GetRotation();
      q.mesh.quaternion.set(r.GetX(), r.GetY(), r.GetZ(), r.GetW());
      q.mesh.position.copy(q.pivot).applyQuaternion(q.mesh.quaternion).negate().add(a3.set(p.GetX(), p.GetY(), p.GetZ()));
    }
    o.onChange();
  };

  // --- Pointeur : écoute en capture, avant l'orbite. ---
  const raycaster = new Raycaster(), ndc = new Vector2(), local = new Vector3(), localDir = new Vector3();
  const inverse = new Matrix4(), forward = new Vector3();
  const aim = (e: PointerEvent): void => {
    const r = o.canvas.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -(((e.clientY - r.top) / r.height) * 2 - 1));
    raycaster.setFromCamera(ndc, o.camera);
    o.group.updateWorldMatrix(true, true);
    inverse.copy(o.group.matrixWorld).invert();
    localDir.copy(raycaster.ray.direction).transformDirection(inverse);
  };
  /** Saisit un morceau au point `hit` (repère du groupe). */
  const begin = (pc: Piece, hit: Vector3): void => {
    hand.piece = pc; hand.grab.copy(hit); hand.goal.copy(hit); hand.speed.set(0, 0, 0);
    if (pc.state === 'free') hold(pc);
    else if (pc.kind === 'peel') {
      hand.mode = 'peel';
      if (!pc.axis) {
        // Le décollement part du bord le plus proche du point saisi et traverse le morceau.
        const g = a3.copy(hit).sub(pc.mesh.position).normalize(), t = b3.copy(pc.dir).multiplyScalar(pc.dir.dot(g)).sub(g);
        if (t.length() > 0.12) setAxis(pc, t);
      }
      hand.startFront = pc.axis ? pc.front : 0;
    } else hand.mode = covered(pc) <= COVERED ? 'pull' : 'stuck';
  };
  const down = (e: PointerEvent): void => {
    if (!api.enabled || disposed || e.button !== 0 || hand.piece) return;
    aim(e);
    const hit = raycaster.intersectObjects(meshes, false)[0];
    if (!hit) return;
    const pc = pieces[meshes.indexOf(hit.object as Mesh)];
    if (!pc || pc.state === 'held') return;
    e.stopImmediatePropagation(); e.preventDefault();
    try { o.canvas.setPointerCapture(e.pointerId); } catch { /* pointeur synthétique : le geste continue sans capture */ }
    o.setOrbit(false); o.onGesture();
    local.copy(hit.point).applyMatrix4(inverse);
    // Plan du glissé : vertical, face à la caméra, par le point saisi ; vue plongeante : perpendiculaire au regard.
    o.camera.getWorldDirection(forward);
    const y = forward.y; forward.y = 0;
    if (forward.length() < 0.35) forward.y = y;
    hand.planeN.copy(forward).transformDirection(inverse);
    hand.planeAt.copy(local);
    hand.pointer = e.pointerId;
    begin(pc, local);
  };
  const move = (e: PointerEvent): void => {
    if (!hand.piece || e.pointerId !== hand.pointer) return;
    e.stopImmediatePropagation();
    o.onGesture();
    aim(e);
    local.copy(raycaster.ray.origin).applyMatrix4(inverse);
    const along = localDir.dot(hand.planeN);
    if (Math.abs(along) < 1e-4) return;
    const t = hand.planeAt.clone().sub(local).dot(hand.planeN) / along;
    if (t > 0) hand.goal.copy(local).addScaledVector(localDir, t);
  };
  const up = (e: PointerEvent): void => {
    if (!hand.piece || e.pointerId !== hand.pointer) return;
    e.stopImmediatePropagation();
    if (o.canvas.hasPointerCapture(e.pointerId)) o.canvas.releasePointerCapture(e.pointerId);
    release();
    o.setOrbit(true);
  };
  o.canvas.addEventListener('pointerdown', down, { capture: true });
  o.canvas.addEventListener('pointermove', move, { capture: true });
  o.canvas.addEventListener('pointerup', up, { capture: true });
  o.canvas.addEventListener('pointercancel', up, { capture: true });

  const peels = pieces.filter((p) => p.kind === 'peel'), segments = pieces.filter((p) => p.kind === 'segment');
  const api: FruitPeeling = {
    enabled: true,
    get busy() { return hand.piece !== null || pieces.some((p) => p.state === 'held' || (p.state === 'free' && !!p.body?.IsActive())); },
    prepare, update,
    async peel(index, amount) {
      const pc = peels[index];
      if (!pc || pc.state !== 'on') return;
      if (!pc.axis) setAxis(pc, Math.abs(pc.dir.y) < 0.9 ? new Vector3(0, -1, 0) : new Vector3(1, 0, 0));
      pc.front = Math.max(pc.front, pc.phiMin + Math.min(1, amount) * (pc.phiMax - pc.phiMin));
      deform(pc);
      if (amount < 1) return;
      await prepare();
      if (!world) return;
      pc.state = 'held';
      drop(world, pc, new Vector3().copy(pc.dir).multiplyScalar(0.4));
    },
    async pull(index, dx, dy, dz) {
      const pc = segments[index];
      if (!pc || pc.state !== 'on' || covered(pc) > COVERED) return false;
      await prepare();
      if (!world) return false;
      hand.piece = pc; hand.goal.copy(pc.mesh.position);
      hold(pc);
      pc.mesh.position.x += dx; pc.mesh.position.y += dy; pc.mesh.position.z += dz;
      release();
      return true;
    },
    state: () => ({
      ready: world !== null, holding: hand.piece ? hand.piece.mesh.name : null, stepMs: +stepMs.toFixed(3),
      pieces: pieces.map((p) => ({
        name: p.mesh.name, state: p.state, peeled: +peeled(p).toFixed(2), active: !!p.body?.IsActive(),
        atMm: [p.mesh.position.x, p.mesh.position.y, p.mesh.position.z].map((x) => +(x / MM).toFixed(1)),
      })),
    }),
    dispose() {
      disposed = true;
      o.canvas.removeEventListener('pointerdown', down, { capture: true });
      o.canvas.removeEventListener('pointermove', move, { capture: true });
      o.canvas.removeEventListener('pointerup', up, { capture: true });
      o.canvas.removeEventListener('pointercancel', up, { capture: true });
      if (world) world.J.destroy(world.jolt);
      world = null;
    },
  };
  return api;
}
