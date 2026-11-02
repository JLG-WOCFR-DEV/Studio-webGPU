// Tissus au vent du décor « vent » (src/studio/decor.ts) : voilages de mousseline suspendus de part et d'autre de
// l'objet et rubans de satin noués au piédestal, soulevés par un ventilateur de studio (force, direction, rafales).
//
// Animation dans le vertex shader (TSL), sans simulation : chaque tissu est une nappe en grille dont la forme se
// reconstruit à chaque frame. Le long de la nappe (s, depuis le bord fixé), sa direction tourne d'un angle φ(s, t)
// dans le plan (direction de repos D, direction de soulèvement B) ; la position est l'intégrale de cette direction
// (somme de Riemann au point milieu, N pas). Une nappe ainsi construite garde sa longueur, quel que soit le vent : un
// déplacement ajouté à une nappe plane l'étirait (le bas d'un voile soulevé s'allongeait de 20 %). φ = soulèvement
// moyen (saturé avec la vitesse du vent, plus fort vers le bord libre) + ondes qui descendent la nappe à la vitesse du
// vent (plus amples vers le bord libre, comme un drapeau). Les rubans tournent en plus sur leur axe (torsion ψ).
//
// Normales : dérivée exacte le long de s (la direction elle-même), différence finie en travers (seconde intégrale
// décalée de ε) pour les voiles, analytique pour les rubans (étroits : φ ne dépend pas de t). Vélocité : la même forme à
// l'état de la frame précédente, écrite dans `positionPrevious` (comme le skinning de three) ; l'étage `motionBlur` et
// le TRAA voient ainsi le mouvement du tissu, pas seulement celui de la caméra.
//
// Temps simulé : l'état du vent avance avec `update(dt)` (pas de la page) ; `beforeRender()` décale l'état « précédent »
// d'une frame rendue à l'autre. Le ventilateur prend sa vitesse et sa direction en douceur (constantes de temps).
//
// Unités : celles du studio (bouteille de 1 m), monde = repère du groupe du décor.
import {
  BufferGeometry, CylinderGeometry, DoubleSide, Float32BufferAttribute, Mesh, MeshPhysicalNodeMaterial, Vector3, type Node,
} from 'three/webgpu';
import {
  Fn, Loop, abs, cos, cross, dot, float, materialColor, max, min, mix, normalLocal, normalView, positionPrevious,
  positionView, select, sin, smoothstep, tangentLocal, uniform, uv, vec3,
} from 'three/tsl';

type F = Node<'float'>;
type V3 = Node<'vec3'>;

/** Réglages du ventilateur : force (0 = arrêté, 1 = moyen), direction (degrés, 0 = vers la caméra, + vers la droite), rafales (0–1). */
export interface WindSettings { strength: number; direction: number; gusts: number }
export const WIND_DEFAULTS: Readonly<WindSettings> = { strength: 1, direction: 65, gusts: 0.5 };
export const WIND_MIN: Readonly<WindSettings> = { strength: 0, direction: -100, gusts: 0 };
export const WIND_MAX: Readonly<WindSettings> = { strength: 2, direction: 100, gusts: 1 };
export interface WindControls {
  get(): WindSettings;
  set(s: Partial<WindSettings>): void;
  /** Vent effectif (force × rafale, lissé) et phase des ondes, à l'instant simulé (tests). */
  state(): { wind: number; phase: number };
}

/** État du vent poussé au GPU : phase des ondes, vent effectif, azimut (rad). */
interface WindUniforms { phase: F; w: F; az: F }
interface WindState { phase: number; w: number; az: number }

/** Pas d'intégration le long de la nappe. */
const N = 18;
/** Constantes de temps du ventilateur (s) : vitesse, orientation. */
const SPIN_TAU = 0.7, TURN_TAU = 1.2;
const UP = new Vector3(0, 1, 0);
const v3 = (v: Vector3): V3 => vec3(v.x, v.y, v.z);
const DEG = Math.PI / 180;

/** Grille (ns × nt cellules) : uv = (travers, long) ; position de repos approximative (bornes), normale B, tangente D. */
function stripGeometry(ns: number, nt: number, rest: (s: number, t: number) => Vector3, n: Vector3, d: Vector3): BufferGeometry {
  const pos: number[] = [], nor: number[] = [], tan: number[] = [], uvs: number[] = [], idx: number[] = [];
  for (let i = 0; i <= ns; i++) for (let j = 0; j <= nt; j++) {
    const p = rest(i / ns, j / nt);
    pos.push(p.x, p.y, p.z); nor.push(n.x, n.y, n.z); tan.push(d.x, d.y, d.z, 1); uvs.push(j / nt, i / ns);
  }
  for (let i = 0; i < ns; i++) for (let j = 0; j < nt; j++) {
    const a = i * (nt + 1) + j, b = a + nt + 1;
    idx.push(a, b, a + 1, a + 1, b, b + 1);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new Float32BufferAttribute(nor, 3));
  g.setAttribute('tangent', new Float32BufferAttribute(tan, 4));
  g.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
  g.setIndex(idx);
  return g;
}

/** Direction horizontale du vent (azimut atan2(x, z)). */
const windDir = (az: F): V3 => vec3(sin(az), 0, cos(az));

// ------------------------------------------------------------------------------------------------ voilages

interface VoileSpec {
  /** Milieu du bord fixé (en haut). */
  pin: Vector3;
  /** Côté soulevé (horizontal, unitaire) : face vers la caméra. */
  billow: Vector3;
  length: number; width: number;
  /** Soulèvement maximal (rad) et graine des ondes. */
  lift: number; seed: number;
}

/**
 * Voile de mousseline : D vers le bas, B côté soulevé, W = B × D le long du bord fixé. Le vent compte à 45 % quelle que
 * soit sa direction (turbulence du ventilateur) et à 55 % selon sa part face au voile. Plis de tête (fronces) le long de
 * la largeur, portés par la normale locale.
 */
function voile(spec: VoileSpec, U: WindUniforms, P: WindUniforms, mat: MeshPhysicalNodeMaterial): Mesh {
  const D = new Vector3(0, -1, 0), B = spec.billow.clone().normalize(), W = new Vector3().crossVectors(B, D);
  const L = spec.length, Wd = spec.width, seed = spec.seed;
  const Dn = v3(D), Bn = v3(B), Wn = v3(W);
  const phi = (s: F, t: F, u: WindUniforms): F => {
    const dir = windDir(u.az);
    const a = u.w.mul(max(dot(dir, Bn), 0).mul(0.55).add(0.45));
    const side = dot(dir, Wn);
    const lift = a.mul(a).mul(-1.4).exp().oneMinus().mul(spec.lift)
      .mul(sin(t.mul(1.3).add(u.phase.mul(0.55)).add(seed)).mul(0.25).add(1));
    const shape = smoothstep(0, L, s).mul(0.65).add(0.35);
    const amp = min(a, 1.2).mul(0.12).add(0.03).mul(s.div(L));
    const waves = sin(s.mul(3.2).sub(u.phase.mul(2.0)).add(t.mul(side.mul(1.2).add(1.7))).add(seed))
      .add(sin(s.mul(5.9).sub(u.phase.mul(3.1)).sub(t.mul(2.3)).add(seed * 2.3)).mul(0.5));
    return lift.mul(shape).add(amp.mul(waves));
  };
  /** Fronces : ±3 cm, période 22 cm, un peu moins marquées vers le bas. */
  const pleat = (s: F, t: F): F => sin(t.mul((2 * Math.PI) / 0.22).add(sin(s.mul(1.1).add(seed)).mul(0.8)).add(seed))
    .mul(s.div(L).mul(-0.35).add(1)).mul(0.03);
  const EPS = 0.004;

  mat.positionNode = Fn(() => {
    const st = uv();
    const s = st.y.mul(L), t = st.x.sub(0.5).mul(Wd);
    const t2 = t.add(EPS);
    const ds = s.div(N);
    const a0 = vec3(0).toVar(), a1 = vec3(0).toVar(), ap = vec3(0).toVar();
    const dirAt = (ph: F): V3 => Dn.mul(cos(ph)).add(Bn.mul(sin(ph)));
    Loop(N, ({ i }: { i: Node<'int'> }) => {
      const si = float(i).add(0.5).mul(ds);
      a0.addAssign(dirAt(phi(si, t, U)).mul(ds));
      a1.addAssign(dirAt(phi(si, t2, U)).mul(ds));
      ap.addAssign(dirAt(phi(si, t, P)).mul(ds));
    });
    /** Bord fixé + intégrale + fronces le long de la normale locale (perpendiculaire à la direction en s). */
    const at = (acc: V3, tt: F, ph: F): V3 => v3(spec.pin).add(Wn.mul(tt)).add(acc)
      .add(Dn.mul(sin(ph).negate()).add(Bn.mul(cos(ph))).mul(pleat(s, tt)));
    const ph0 = phi(s, t, U);
    const p0 = at(a0, t, ph0), p1 = at(a1, t2, phi(s, t2, U));
    const n = cross(dirAt(ph0), p1.sub(p0).div(EPS)).normalize();
    normalLocal.assign(n);
    tangentLocal.assign(dirAt(ph0));
    positionPrevious.assign(at(ap, t, phi(s, t, P)));
    return p0;
  })();

  const rest = (fs: number, ft: number): Vector3 => spec.pin.clone().addScaledVector(D, fs * L).addScaledVector(W, (ft - 0.5) * Wd);
  const mesh = new Mesh(stripGeometry(110, 80, rest, B, D), mat);
  mesh.frustumCulled = false;   // forme du shader, loin des bornes de repos
  return mesh;
}

/**
 * Mousseline : voile translucide (plus dense de biais, comme un tissu fin vu en rasant), lustre doux, ourlets du bas et
 * des côtés plus denses et plus clairs (double épaisseur) qui accrochent la lumière.
 */
function voileMaterial(hex: string, length: number, width: number): MeshPhysicalNodeMaterial {
  const m = new MeshPhysicalNodeMaterial({
    color: hex, roughness: 0.62, metalness: 0, sheen: 1, sheenRoughness: 0.32, side: DoubleSide, transparent: true, depthWrite: false,
  });
  const st = uv();
  const edge = min(st.y.oneMinus().mul(length), abs(st.x.sub(0.5)).oneMinus().sub(0.5).mul(width));
  const hem = smoothstep(0.024, 0.012, edge);
  const facing = abs(dot(normalView, positionView.normalize()));
  m.opacityNode = mix(0.3, 0.86, facing.oneMinus().pow(1.6)).add(hem.mul(0.45)).min(0.96);
  m.colorNode = materialColor.mul(hem.mul(0.12).add(1));
  m.sheenNode = mix(materialColor, vec3(1), 0.5);
  return m;
}

// ------------------------------------------------------------------------------------------------ rubans

interface RibbonSpec {
  /** Décalage autour du bord du piédestal (rad) et lacet de la direction (rad) par rapport au vent. */
  rim: number; yaw: number;
  /** Hauteur du nœud (monde). */
  y: number;
  length: number; width: number; seed: number;
}

/**
 * Ruban de satin : part du bord du piédestal, côté sous le vent, et file dans le vent (D horizontal, B vers le haut, W
 * horizontal). Sans vent, il retombe (φ ≈ −75°) et se pose au sol ; au vent, il se tend presque à l'horizontale et
 * claque (ondes rapides vers la pointe) en vrillant sur son axe. Tangente en travers : les reflets du satin s'étirent
 * en bandes transversales aux courbures.
 */
function ribbon(spec: RibbonSpec, ctx: { radius: number; floorY: number }, U: WindUniforms, P: WindUniforms, mat: MeshPhysicalNodeMaterial): Mesh {
  const L = spec.length, Wd = spec.width, seed = spec.seed;
  const Bn = vec3(0, 1, 0);
  const phi = (s: F, u: WindUniforms): F => {
    const w = u.w;
    // Tenue : −1,3 rad sans vent (pend), ≈ +0,07 au vent moyen (flotte, à peine montant), +0,15 en rafale.
    const hold = w.mul(w).mul(-2.5).exp().oneMinus().mul(1.45).sub(1.3);
    const amp = min(w, 1.2).mul(0.42).add(0.04).mul(s.div(L).pow(0.8));
    const flutter = sin(s.mul(7.0).sub(u.phase.mul(8.5)).add(seed)).add(sin(s.mul(12.3).sub(u.phase.mul(13.1)).add(seed * 1.7)).mul(0.35));
    return hold.add(amp.mul(flutter));
  };
  const twist = (s: F, u: WindUniforms): F => min(u.w, 1.2).mul(0.9).add(0.25).mul(s.div(L))
    .mul(sin(s.mul(3.9).sub(u.phase.mul(5.0)).add(seed * 0.7)));

  mat.positionNode = Fn(() => {
    const st = uv();
    const s = st.y.mul(L), t = st.x.sub(0.5).mul(Wd);
    const ds = s.div(N);
    const frame = (u: WindUniforms) => {
      const D = windDir(u.az.add(spec.yaw));
      const pin = windDir(u.az.add(spec.rim)).mul(ctx.radius).add(vec3(0, spec.y, 0));
      return { D, pin, W0: cross(Bn, D) };
    };
    const fc = frame(U), fp = frame(P);
    const a0 = vec3(0).toVar(), ap = vec3(0).toVar();
    Loop(N, ({ i }: { i: Node<'int'> }) => {
      const si = float(i).add(0.5).mul(ds);
      const p0 = phi(si, U), pp = phi(si, P);
      a0.addAssign(fc.D.mul(cos(p0)).add(Bn.mul(sin(p0))).mul(ds));
      ap.addAssign(fp.D.mul(cos(pp)).add(Bn.mul(sin(pp))).mul(ds));
    });
    const shape = (f: typeof fc, acc: V3, u: WindUniforms) => {
      const ph = phi(s, u), ps = twist(s, u);
      const T = f.D.mul(cos(ph)).add(Bn.mul(sin(ph)));
      const Wt = f.W0.mul(cos(ps)).add(cross(T, f.W0).mul(sin(ps)));
      const raw = f.pin.add(acc).add(Wt.mul(t));
      // Posé au sol : jamais dessous, normale redressée vers le haut.
      const ground = float(ctx.floorY + 0.003);
      const p = vec3(raw.x, max(raw.y, ground), raw.z);
      const n = cross(T, Wt).normalize();
      const flat = smoothstep(ground.add(0.02), ground, raw.y);
      return { p, n: mix(n, vec3(0, select(n.y.greaterThanEqual(0), 1, -1), 0), flat).normalize(), Wt };
    };
    const cur = shape(fc, a0, U);
    normalLocal.assign(cur.n);
    tangentLocal.assign(cur.Wt);
    positionPrevious.assign(shape(fp, ap, P).p);
    return cur.p;
  })();

  const rest = (fs: number, ft: number): Vector3 => new Vector3(ctx.radius + fs * L, spec.y, (ft - 0.5) * Wd);
  const mesh = new Mesh(stripGeometry(160, 2, rest, UP, new Vector3(1, 0, 0)), mat);
  mesh.frustumCulled = false;
  mesh.castShadow = true;
  return mesh;
}

/** Satin : lustre étroit et étiré en travers (anisotropie), lisières un peu plus sombres. */
function satinMaterial(hex: string, animated: boolean): MeshPhysicalNodeMaterial {
  const m = new MeshPhysicalNodeMaterial({
    color: hex, roughness: 0.26, metalness: 0, sheen: 0.8, sheenRoughness: 0.3, anisotropy: animated ? 0.7 : 0, side: DoubleSide,
  });
  const selvedge = smoothstep(0.38, 0.48, abs(uv().x.sub(0.5)));
  m.colorNode = materialColor.mul(selvedge.mul(-0.12).add(1));
  m.sheenNode = mix(materialColor, vec3(1, 0.94, 0.82), 0.5);
  return m;
}

// ------------------------------------------------------------------------------------------------ ensemble

export interface WindCloth {
  /** Voiles, rubans et bande de satin autour du piédestal (à ajouter au groupe du décor). */
  readonly meshes: Mesh[];
  /** Matières teintables : mousseline (principale), satin. */
  readonly tint: [MeshPhysicalNodeMaterial, string][];
  readonly controls: WindControls;
  update(dt: number): void;
  beforeRender(): void;
}

export const VOILE_COLOR = '#efe4d0', SATIN_COLOR = '#c99a52';

/**
 * Deux voilages par côté (deux épaisseurs décalées : la mousseline se superpose en nappes plus denses), suspendus
 * hors champ et arrêtés à 0,4 m du sol au-dessus des rubans ; trois rubans noués au piédestal (rayon `radius`, dessus
 * en `socleTop`), qui partent sous le vent. Les voiles ne portent pas d'ombre (une mousseline la laisse passer, la carte
 * d'ombre opaque la rendait noire) ; les rubans en portent.
 */
export function createWindCloth(ctx: { socleTop: number; floorY: number; radius: number; wallZ: number }): WindCloth {
  const mk = (): WindUniforms => ({ phase: uniform(0), w: uniform(0), az: uniform(0) });
  const U = mk(), P = mk();
  const target: WindSettings = { ...WIND_DEFAULTS };
  const live: WindState = { phase: 0, w: target.strength, az: target.direction * DEG };
  let shown: WindState = { ...live };
  let simT = 0;
  const push = (u: WindUniforms, s: WindState): void => {
    (u.phase as unknown as { value: number }).value = s.phase;
    (u.w as unknown as { value: number }).value = s.w;
    (u.az as unknown as { value: number }).value = s.az;
  };
  push(U, live); push(P, live);

  const top = ctx.floorY + 3.65, z0 = ctx.wallZ + 0.16;
  const voileMats: MeshPhysicalNodeMaterial[] = [];
  const voiles = ([
    { x: -1.25, z: z0 + 0.05, width: 1.7, lift: 0.5, seed: 0.3 },
    { x: -1.0, z: z0, width: 1.45, lift: 0.42, seed: 2.1 },
    { x: 1.3, z: z0 + 0.03, width: 1.75, lift: 0.46, seed: 4.4 },
    { x: 1.05, z: z0 - 0.02, width: 1.4, lift: 0.38, seed: 5.9 },
  ]).map((v) => {
    const length = top - (ctx.socleTop + 0.4);
    const mat = voileMaterial(VOILE_COLOR, length, v.width);
    voileMats.push(mat);
    const m = voile({ pin: new Vector3(v.x, top, v.z), billow: new Vector3(0, 0, 1), length, width: v.width, lift: v.lift, seed: v.seed }, U, P, mat);
    m.name = 'voile';
    return m;
  });

  const ribbonMats: MeshPhysicalNodeMaterial[] = [];
  const bandY = ctx.floorY + 0.17;
  const ribbons = ([
    { rim: -0.12, yaw: -0.1, y: bandY + 0.015, length: 2.3, width: 0.085, seed: 0.0 },
    { rim: 0.06, yaw: 0.14, y: bandY - 0.01, length: 1.8, width: 0.07, seed: 2.6 },
    { rim: 0.2, yaw: 0.32, y: bandY + 0.005, length: 1.35, width: 0.06, seed: 5.1 },
  ]).map((r) => {
    const mat = satinMaterial(SATIN_COLOR, true);
    ribbonMats.push(mat);
    const m = ribbon(r, { radius: ctx.radius + 0.004, floorY: ctx.floorY }, U, P, mat);
    m.name = 'ruban';
    return m;
  });

  // Bande de satin nouée autour du piédestal, d'où partent les rubans.
  const bandMat = satinMaterial(SATIN_COLOR, false);
  const band = new Mesh(new CylinderGeometry(ctx.radius + 0.003, ctx.radius + 0.003, 0.075, 128, 1, true), bandMat);
  band.position.y = bandY;
  band.name = 'bande';
  band.castShadow = true; band.receiveShadow = true;

  /** Rafales : enveloppe lente et irrégulière (somme de sinus incommensurables), poussée en pointes par le carré. */
  const gust = (t: number): number => {
    const g = 0.5 + 0.5 * (0.55 * Math.sin(0.31 * t) + 0.3 * Math.sin(0.73 * t + 1.3) + 0.15 * Math.sin(1.9 * t + 0.4));
    return 1.25 * g * g - 0.3;
  };

  return {
    meshes: [...voiles, ...ribbons, band],
    tint: [...voileMats.map((m) => [m, VOILE_COLOR] as [MeshPhysicalNodeMaterial, string]),
      ...[...ribbonMats, bandMat].map((m) => [m, SATIN_COLOR] as [MeshPhysicalNodeMaterial, string])],
    controls: {
      get: () => ({ ...target }),
      set(s) {
        for (const k of ['strength', 'direction', 'gusts'] as const) {
          const v = s[k];
          if (v !== undefined && Number.isFinite(v)) target[k] = Math.min(WIND_MAX[k], Math.max(WIND_MIN[k], v));
        }
      },
      state: () => ({ wind: live.w, phase: live.phase }),
    },
    update(dt) {
      if (dt <= 0) return;
      simT += dt;
      const goal = Math.max(0, target.strength * (1 + target.gusts * gust(simT)));
      live.w += (goal - live.w) * (1 - Math.exp(-dt / SPIN_TAU));
      live.az += (target.direction * DEG - live.az) * (1 - Math.exp(-dt / TURN_TAU));
      // Ondes : fréquence qui monte avec la vitesse du vent (Strouhal), phase intégrée (aucun saut au changement de vent).
      live.phase += dt * (0.5 + 1.7 * live.w);
    },
    beforeRender() {
      push(P, shown);
      shown = { ...live };
      push(U, live);
    },
  };
}
