// Débordement de la flaque physique (src/studio/stage.ts) : l'eau qui passe le bord du socle part en gouttes. Pas de
// simulation de fluide : chaque goutte suit un chemin fixé, en trois temps :
//   - perle : elle se forme sur l'arête (calotte qui grossit), retenue par la tension superficielle ;
//   - descente : elle dévale le flanc (4 cm), aplatie contre lui et étirée dans le sens de la pente, en accélérant ;
//   - tache : au pied du flanc, elle s'étale sur le sol en une petite tache qui rétrécit en séchant.
// Repère : celui du décor (socle centré en x = z = 0, sol en y = 0, dessus du socle en `socleTop`). Angle θ du bord :
// x = R·sin θ, z = R·cos θ (mêmes conventions que la LatheGeometry de la bouteille et le flanc du CylinderGeometry).
import { IcosahedronGeometry, InstancedMesh, Matrix4, MeshPhysicalNodeMaterial, Vector3 } from 'three/webgpu';
import { abs, dot, float, mix, normalView, normalize, positionView, pow, vec3 } from 'three/tsl';

export interface OverflowOptions {
  /** Rayon du socle (m). */
  socleRadius: number;
  /** Hauteur du dessus du socle (m) ; le flanc descend jusqu'au sol (y = 0). */
  socleTop: number;
  /** Gouttes en même temps, toutes phases (instances). Défaut 160. */
  maxDrops?: number;
  /** Graine du tirage (positions, tailles, durées). */
  seed?: number;
}

/** Goutte en cours : position sur le bord, taille, phase (0 perle, 1 descente, 2 tache) et temps dans la phase. */
interface Drop {
  theta: number;
  r: number;
  phase: 0 | 1 | 2;
  t: number;
  /** Perle : durée de formation (s). Descente : vitesse (m/s). Tache : durée de séchage (s). */
  dur: number;
  v: number;
  y: number;
  /** Écart radial de la tache au flanc (m). */
  out: number;
}

export interface Overflow {
  /** Gouttes (une instance par goutte), à ajouter au décor. */
  readonly mesh: InstancedMesh;
  /** Gouttes présentes (perles, descentes, taches). */
  readonly active: number;
  /** Gouttes en descente sur le flanc. */
  readonly running: number;
  /** Gouttes parties du bord, arrivées au sol, depuis le dernier `clear()`. */
  readonly emitted: number;
  readonly landed: number;
  /** En attente d'émission (le débit est borné ; l'attente aussi). */
  readonly pending: number;
  /** Ajoute `n` gouttes (fraction cumulée) autour de l'angle θ (rad), dispersées sur ± `spread` (rad). */
  emit(theta: number, n: number, spread: number): void;
  update(dt: number): void;
  /** Positions et phases (tests). */
  snapshot(): { x: number; y: number; z: number; phase: number; r: number }[];
  clear(): void;
  dispose(): void;
}

/** Débit maximal (gouttes/s) et attente maximale (gouttes) : au-delà, l'eau part sans goutte de plus à l'écran. */
const MAX_RATE = 24;
const MAX_PENDING = 150;
/** Rayon d'une goutte (m, échelle de la scène : quatre fois le réel, soit 1,5 à 2,5 mm réels). */
const R_MIN = 0.006;
const R_MAX = 0.01;
/** Perle sur l'arête : durée de formation (s), entre les deux bornes. */
const BEAD_MIN = 0.25;
const BEAD_MAX = 0.9;
/** Descente du flanc : vitesse de départ (m/s) et accélération (m/s², le frottement sur le vernis la limite). */
const RUN_V0 = 0.03;
const RUN_ACC = 0.35;
const RUN_VMAX = 0.3;
/** Tache au sol : durée de séchage (s), entre les deux bornes. */
const SPOT_MIN = 3;
const SPOT_MAX = 6;

/** Générateur déterministe (mulberry32). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Eau : presque pas de diffusion (couleur sombre), transparente de face, opaque en rasant (Fresnel (1 − |n·v|)³), reflets
 * nets de la scène. Même recette que le liquide du débouchage (foam.ts), sans teinte.
 */
function waterMaterial(): MeshPhysicalNodeMaterial {
  const m = new MeshPhysicalNodeMaterial({ roughness: 0.03, metalness: 0, transparent: true, depthWrite: false });
  m.name = 'debordement';
  const facing = abs(dot(normalize(normalView), normalize(positionView.negate())));
  const fres = pow(float(1).sub(facing), float(3));
  m.colorNode = vec3(0.02, 0.025, 0.03);
  m.opacityNode = mix(float(0.18), float(1), fres);
  return m;
}

export function createOverflow(opts: OverflowOptions): Overflow {
  const S = opts.socleRadius, top = opts.socleTop, max = opts.maxDrops ?? 160;
  const rand = mulberry32(opts.seed ?? 4242);
  const geo = new IcosahedronGeometry(1, 2);
  const mat = waterMaterial();
  const mesh = new InstancedMesh(geo, mat, max);
  mesh.name = 'flaque.debordement';
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.renderOrder = 1;
  const drops: Drop[] = [];
  let pending = 0, acc = 0, emitted = 0, landed = 0;
  /** Angles d'arrivée en attente (un par source) : la goutte suivante part de l'un d'eux. */
  const sources: { theta: number; spread: number; n: number }[] = [];

  const M = new Matrix4(), T = new Vector3(), U = new Vector3(0, 1, 0), D = new Vector3(), P = new Vector3();
  /** Instance k : repère (tangente, haut, radial) mis à l'échelle (st, su, sr), centre au rayon ρ et à la hauteur y. */
  const place = (k: number, theta: number, rho: number, y: number, st: number, su: number, sr: number): void => {
    const s = Math.sin(theta), c = Math.cos(theta);
    D.set(s, 0, c); T.set(c, 0, -s);
    M.makeBasis(T.multiplyScalar(st), U.set(0, su, 0), D.multiplyScalar(sr));
    M.setPosition(P.set(rho * s, y, rho * c));
    mesh.setMatrixAt(k, M);
  };

  const spawn = (): void => {
    // Source tirée au prorata de ce qu'elle a apporté.
    let tot = 0;
    for (const q of sources) tot += q.n;
    let pick = rand() * tot, src = sources[0]!;
    for (const q of sources) { pick -= q.n; if (pick <= 0) { src = q; break; } }
    src.n = Math.max(0, src.n - 1);
    if (drops.length >= max) {
      // Plus de place : la plus vieille tache disparaît (sinon, la goutte n'est pas montrée).
      const i = drops.findIndex((d) => d.phase === 2);
      if (i < 0) return;
      drops.splice(i, 1);
    }
    drops.push({
      theta: src.theta + (rand() * 2 - 1) * src.spread, r: R_MIN + (R_MAX - R_MIN) * rand(),
      phase: 0, t: 0, dur: BEAD_MIN + (BEAD_MAX - BEAD_MIN) * rand(), v: RUN_V0 * (0.6 + 0.8 * rand()), y: top, out: 0,
    });
    emitted++;
  };

  const write = (): void => {
    let k = 0;
    for (const d of drops) {
      const r = d.r;
      if (d.phase === 0) {
        // Perle à cheval sur l'arête : calotte qui grossit (de 40 % à 100 % du rayon).
        const g = 0.4 + 0.6 * Math.min(1, d.t / d.dur);
        place(k++, d.theta, S + 0.1 * r * g, top - 0.25 * r * g, r * g, 0.8 * r * g, r * g);
      } else if (d.phase === 1) {
        // Descente : aplatie contre le flanc (radial 0,55 r), étirée dans la pente selon la vitesse.
        const stretch = 1.2 + Math.min(1, d.v / RUN_VMAX) * 0.8;
        place(k++, d.theta, S + 0.3 * r, d.y, 0.85 * r, stretch * r, 0.55 * r);
      } else {
        // Tache : disque aplati au pied du flanc, qui rétrécit en séchant.
        const life = 1 - d.t / d.dur, g = Math.sqrt(Math.max(life, 0));
        const spread = Math.min(1, d.t / 0.15);
        place(k++, d.theta, S + d.out, 0.0015, (1 + 1.4 * spread) * r * g, (0.6 - 0.52 * spread) * r * g + 1e-4, (1 + 1.4 * spread) * r * g);
      }
    }
    mesh.count = k;
    mesh.instanceMatrix.needsUpdate = true;
  };

  const overflow: Overflow = {
    mesh,
    get active() { return drops.length; },
    get running() { return drops.filter((d) => d.phase === 1).length; },
    get emitted() { return emitted; },
    get landed() { return landed; },
    get pending() { return pending; },
    emit(theta, n, spread) {
      if (!(n > 0)) return;
      const add = Math.min(n, MAX_PENDING - pending);
      if (add <= 0) return;
      pending += add;
      // Même angle (à 0,05 rad près) : même source.
      const q = sources.find((s) => Math.abs(Math.atan2(Math.sin(s.theta - theta), Math.cos(s.theta - theta))) < 0.05);
      if (q) { q.n += add; q.spread = spread; } else sources.push({ theta, spread, n: add });
    },
    update(dt) {
      if (!(dt > 0)) return;
      // Émission bornée : quelques gouttes par seconde au départ, MAX_RATE quand l'attente est longue.
      if (pending > 0) {
        acc += dt * Math.min(MAX_RATE, 3 + 2 * pending);
        while (acc >= 1 && pending >= 1) { acc -= 1; pending -= 1; spawn(); }
        if (pending < 1) { acc = 0; pending = 0; sources.length = 0; }
        for (let i = sources.length - 1; i >= 0; i--) if (sources[i]!.n <= 0 && sources.length > 1) sources.splice(i, 1);
      }
      for (let i = drops.length - 1; i >= 0; i--) {
        const d = drops[i]!;
        d.t += dt;
        if (d.phase === 0) {
          if (d.t >= d.dur) { d.phase = 1; d.t = 0; d.y = top - 0.5 * d.r; }
        } else if (d.phase === 1) {
          d.v = Math.min(RUN_VMAX, d.v + RUN_ACC * dt);
          d.y -= d.v * dt;
          if (d.y <= 0.6 * d.r) {
            d.phase = 2; d.t = 0; d.dur = SPOT_MIN + (SPOT_MAX - SPOT_MIN) * rand(); d.out = 1.2 * d.r + 0.035 * rand() ** 2; d.theta += (rand() - 0.5) * 0.012;
            landed++;
          }
        } else if (d.t >= d.dur) drops.splice(i, 1);
      }
      write();
    },
    snapshot() {
      return drops.map((d) => {
        const rho = d.phase === 2 ? S + d.out : d.phase === 1 ? S + 0.3 * d.r : S;
        return { x: rho * Math.sin(d.theta), y: d.phase === 2 ? 0 : d.y, z: rho * Math.cos(d.theta), phase: d.phase, r: d.r };
      });
    },
    clear() {
      drops.length = 0; sources.length = 0;
      pending = 0; acc = 0; emitted = 0; landed = 0;
      write();
    },
    dispose() { geo.dispose(); mat.dispose(); mesh.dispose(); },
  };
  return overflow;
}
