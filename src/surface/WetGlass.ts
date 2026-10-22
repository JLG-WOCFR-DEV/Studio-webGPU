// Surface mouillée d'un verre : buée, gouttelettes et gouttes qui coulent, dans l'espace UV du mesh.
//
// Deux cartes, mises à jour par des passes plein écran (QuadMesh) dans l'espace UV :
//   état   (ping-pong, RGBA16F) : r = buée f ∈ [0,1], g = couverture de microgouttes w ∈ [0,1],
//                                 b = hauteur des gouttelettes de pluie posées (mm), a = libre
//   hauteur (RGBA16F)           : r = hauteur d'eau totale (mm) = max(gouttelettes, gouttes mobiles)
// Les gouttes mobiles (≤ 64) sont simulées sur CPU (glissement/arrêt, errance, fusion) et passées en
// tableaux d'uniforms ; elles balaient la buée et les gouttelettes sur leur trajet (capsule).
//
// Physique visée, pas une simulation de fluide : la buée est une couche de gouttelettes sous-résolues
// (diffusion → flou + voile blanc + reflet mat), les gouttes visibles sont des calottes d'eau qui
// dévient la lumière (lentilles). Échelle artistique `scale` : la plaque du lab fait 2,2 m ; à l'échelle
// réelle une goutte de 2 mm ferait 1 px à la distance de la caméra.
import {
  RenderTarget, HalfFloatType, RGBAFormat, LinearFilter, MeshBasicNodeMaterial, QuadMesh, NoBlending,
  Vector2, Vector3, Vector4, Color, type Mesh, type WebGPURenderer, type Texture,
} from 'three/webgpu';
import type { GlassSurfaceInputs } from '../glass/surface.js';
import * as TSLm from 'three/tsl';

/* eslint-disable @typescript-eslint/no-explicit-any */
type T = any;
const {
  Fn, uniform, uniformArray, texture, uv, vec2, vec4, float, int, Loop, If, max, min, clamp, sqrt, fract,
  sin, dot, floor, exp, length, renderGroup, select, smoothstep, step,
} = TSLm as T;

/** Uniform relu à chaque rendu (un uniform d'objet n'est rafraîchi que si l'objet change). */
const ru = (v: unknown): T => uniform(v).setGroup(renderGroup);

export const MAX_DROPS = 64;
const MAX_IMPACTS = 32;

export interface WetOptions {
  /** Résolution des cartes (carré). */
  size: number;
  /** Graine du générateur (déterministe pour les tests). */
  seed: number;
}

/** Paramètres réglables à chaud (lus à chaque update). Unités SI sauf mention. */
export interface WetParams {
  /** Buée visée [0, 1] (0 = verre sec). */
  fogTarget: number;
  /** Vitesse d'apparition de la buée (1/s). */
  condensation: number;
  /** Vitesse d'évaporation (1/s). */
  evaporation: number;
  /** Pluie : impacts par seconde et par m². */
  rain: number;
  /** Gouttes nées de la condensation (par seconde et par m², × buée). */
  nucleation: number;
  /** Échelle artistique des gouttes (1 = réel). */
  scale: number;
  /** Profondeur de l'effet loupe des gouttes (m). */
  lensDepth: number;
  /** Opacité de la buée dense [0, 1]. */
  fogOpacity: number;
  /** Rugosité équivalente de la buée dense. */
  fogRoughness: number;
}

export const WET_DEFAULTS: WetParams = {
  fogTarget: 0, condensation: 0.5, evaporation: 0.15, rain: 0, nucleation: 0,
  // Buée : la diffusion par des gouttelettes de 10–50 µm est surtout vers l'avant → la lumière traverse,
  // floutée ; seule une petite part repart en arrière (voile blanc). D'où une opacité faible.
  scale: 2.5, lensDepth: 0.25, fogOpacity: 0.22, fogRoughness: 0.75,
};

interface Drop { x: number; y: number; px: number; py: number; r: number; vx: number; vy: number; stuck: number; phase: number; grow: number }

/** Générateur déterministe (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeRT(size: number): RenderTarget {
  return new RenderTarget(size, size, {
    type: HalfFloatType, format: RGBAFormat, depthBuffer: false, generateMipmaps: false,
    minFilter: LinearFilter, magFilter: LinearFilter,
  });
}

/**
 * Analyse du mesh : face principale (plus grand triangle non horizontal), jacobien UV → monde, d'où
 * mètres par unité d'UV et direction de la gravité dans l'espace UV (en mètres).
 */
function analyzeSurface(mesh: Mesh): { metersPerUV: Vector2; gravityUV: Vector2; gravityStrength: number } {
  const g = mesh.geometry, pos = g.attributes.position!, uvA = g.attributes.uv;
  if (!uvA) throw new Error('WetGlass : le mesh n\'a pas d\'UV');
  mesh.updateWorldMatrix(true, false);
  const idx = g.index, n = idx ? idx.count / 3 : pos.count / 3;
  const P = [new Vector3(), new Vector3(), new Vector3()], U = [new Vector2(), new Vector2(), new Vector2()];
  const e1 = new Vector3(), e2 = new Vector3(), nrm = new Vector3();
  let best = -1, bestArea = 0;
  for (let t = 0; t < n; t++) {
    for (let k = 0; k < 3; k++) { const i = idx ? idx.getX(3 * t + k) : 3 * t + k; P[k]!.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld); }
    e1.subVectors(P[1]!, P[0]!); e2.subVectors(P[2]!, P[0]!); nrm.crossVectors(e1, e2);
    const area = nrm.length() / 2; nrm.normalize();
    if (Math.abs(nrm.y) < 0.5 && area > bestArea) { bestArea = area; best = t; }
  }
  if (best < 0) return { metersPerUV: new Vector2(1, 1), gravityUV: new Vector2(0, -1), gravityStrength: 1 };
  for (let k = 0; k < 3; k++) {
    const i = idx ? idx.getX(3 * best + k) : 3 * best + k;
    P[k]!.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
    U[k]!.set(uvA.getX(i), uvA.getY(i));
  }
  // [dP/du dP/dv] = [e1 e2] · inverse([du1 du2; dv1 dv2])
  e1.subVectors(P[1]!, P[0]!); e2.subVectors(P[2]!, P[0]!);
  const du1 = U[1]!.x - U[0]!.x, dv1 = U[1]!.y - U[0]!.y, du2 = U[2]!.x - U[0]!.x, dv2 = U[2]!.y - U[0]!.y;
  const det = du1 * dv2 - du2 * dv1 || 1e-12;
  const dPdu = new Vector3().addScaledVector(e1, dv2 / det).addScaledVector(e2, -dv1 / det);
  const dPdv = new Vector3().addScaledVector(e1, -du2 / det).addScaledVector(e2, du1 / det);
  const mU = dPdu.length(), mV = dPdv.length();
  // gravité projetée sur le plan tangent, exprimée sur les axes unitaires (u, v) : espace « mètres UV »
  const grav = new Vector3(0, -1, 0);
  const tu = dPdu.clone().normalize(), tv = dPdv.clone().normalize();
  const gx = grav.dot(tu), gy = grav.dot(tv);
  const len = Math.hypot(gx, gy) || 1;
  return { metersPerUV: new Vector2(mU, mV), gravityUV: new Vector2(gx / len, gy / len), gravityStrength: Math.min(1, len) };
}

export class WetGlass {
  readonly params: WetParams = { ...WET_DEFAULTS };
  readonly drops: Drop[] = [];
  readonly metersPerUV: Vector2;
  readonly gravityUV: Vector2;
  readonly gravityStrength: number;

  readonly enabledU = ru(1);
  private readonly metersU: T;
  private readonly texelU: T;
  private readonly dtU = ru(0);
  private readonly fogTargetU = ru(0);
  private readonly condU = ru(0.5);
  private readonly evapU = ru(0.15);
  private readonly nucU = ru(0.3);
  private readonly cellU = ru(0.006);
  private readonly brushU = ru(new Vector4(0, 0, 0, 0));
  private readonly dropCountU = ru(0);
  private readonly impactCountU = ru(0);
  private readonly lensU = ru(0.25);
  private readonly fogOpU = ru(0.85);
  private readonly fogRoughU = ru(0.55);
  /** (x, y, rayon m, étirement) et (x précédent, y précédent, direction x, direction y) en UV / espace mètres-UV. */
  private readonly dropA: Vector4[] = Array.from({ length: MAX_DROPS }, () => new Vector4());
  private readonly dropB: Vector4[] = Array.from({ length: MAX_DROPS }, () => new Vector4());
  private readonly impacts: Vector4[] = Array.from({ length: MAX_IMPACTS }, () => new Vector4());
  private readonly dropAU: T = uniformArray(this.dropA, 'vec4').setGroup(renderGroup);
  private readonly dropBU: T = uniformArray(this.dropB, 'vec4').setGroup(renderGroup);
  private readonly impactU: T = uniformArray(this.impacts, 'vec4').setGroup(renderGroup);

  private readonly state: [RenderTarget, RenderTarget];
  readonly height: RenderTarget;
  private cur = 0;
  private readonly updateQuads: [QuadMesh, QuadMesh];
  private readonly heightQuad: QuadMesh;
  private readonly stateRead: T;
  private readonly fogNodes: T[] = [];
  private readonly pendingImpacts: Vector4[] = [];
  private brush: Vector4 | null = null;
  private _inputs: GlassSurfaceInputs | null = null;
  private readonly rand: () => number;
  private fogLevel = 0;
  private quiet = 0;
  /** Âge (updates) — pour les tests et l'ordonnanceur. */
  frame = 0;

  constructor(readonly renderer: WebGPURenderer, mesh: Mesh, options: Partial<WetOptions> = {}) {
    const size = options.size ?? 1024;
    this.rand = rng(options.seed ?? 1234);
    const a = analyzeSurface(mesh);
    this.metersPerUV = a.metersPerUV; this.gravityUV = a.gravityUV; this.gravityStrength = a.gravityStrength;
    this.metersU = ru(this.metersPerUV.clone());
    this.texelU = ru(new Vector2(1 / size, 1 / size));
    this.state = [makeRT(size), makeRT(size)];
    this.height = makeRT(size);
    this.state[0].texture.name = 'wet.state.a'; this.state[1].texture.name = 'wet.state.b'; this.height.texture.name = 'wet.height';
    this.updateQuads = [this.buildUpdate(this.state[0].texture), this.buildUpdate(this.state[1].texture)];
    this.stateRead = texture(this.state[0].texture);
    this.heightQuad = this.buildHeight();
    this.clear();
  }

  // ------------------------------------------------------------------ passes GPU

  /** Mise à jour de l'état (buée, microgouttes, gouttelettes de pluie) à partir de l'état précédent. */
  private buildUpdate(prevTex: Texture): QuadMesh {
    const m = new MeshBasicNodeMaterial({ depthTest: false, depthWrite: false });
    m.blending = NoBlending;
    m.outputNode = Fn(() => {
      // toVar() : sans lui, TSL émet `pm` à son premier usage — dans la boucle des impacts — et il vaut 0
      // ailleurs quand la boucle ne tourne pas (même piège que normalWorld dans une branche).
      const p = uv().toVar();
      const pm = p.mul(this.metersU).toVar();
      const prev = texture(prevTex, p).level(float(0));
      const f = float(prev.r).toVar(), w = float(prev.g).toVar(), b = float(prev.b).toVar();
      const target = this.fogTargetU;
      // buée : relaxation vers la cible (condensation si elle monte, évaporation si elle descend)
      const rate = select(target.greaterThan(f), this.condU, this.evapU);
      f.assign(target.add(f.sub(target).mul(exp(rate.mul(this.dtU).negate()))));
      // microgouttes : la buée dense coalesce lentement ; elles s'évaporent quand la buée disparaît
      w.addAssign(this.dtU.mul(this.nucU).mul(f).mul(float(0.7).sub(w).max(0.0)));
      w.subAssign(this.dtU.mul(this.evapU).mul(target.oneMinus()).mul(w));
      b.subAssign(this.dtU.mul(this.evapU).mul(0.2).mul(target.oneMinus()).mul(b));
      // impacts de pluie : calottes posées dans b (mm)
      Loop({ start: int(0), end: int(this.impactCountU), type: 'int', condition: '<' }, ({ i }: T) => {
        const imp = this.impactU.element(i);
        const d = length(pm.sub(imp.xy.mul(this.metersU)));
        const r = imp.z;
        const h = r.mul(550.0).mul(sqrt(max(float(1).sub(d.mul(d).div(r.mul(r))), 0.0)));
        b.assign(max(b, h));
        // une goutte qui tombe essuie la buée sous elle
        f.mulAssign(step(r, d));
      });
      // gouttes mobiles : la capsule balayée depuis la frame précédente essuie tout (traînée claire)
      Loop({ start: int(0), end: int(this.dropCountU), type: 'int', condition: '<' }, ({ i }: T) => {
        const A = this.dropAU.element(i), B = this.dropBU.element(i);
        const a0 = B.xy.mul(this.metersU), a1 = A.xy.mul(this.metersU);
        const ab = a1.sub(a0);
        const t = clamp(dot(pm.sub(a0), ab).div(max(dot(ab, ab), 1e-12)), 0.0, 1.0);
        const d = length(pm.sub(a0.add(ab.mul(t))));
        If(d.lessThan(A.z.mul(0.95)), () => {
          f.assign(0.0);
          w.assign(min(w, 0.12)); // traînée : quelques gouttelettes résiduelles
          b.assign(0.0);
        });
      });
      // essuyage (pointeur) : brush = (u, v, rayon m, force)
      If(this.brushU.w.greaterThan(0.0), () => {
        const d = length(pm.sub(this.brushU.xy.mul(this.metersU)));
        const k = float(1).sub(smoothstep(this.brushU.z.mul(0.6), this.brushU.z, d)).mul(this.brushU.w);
        f.mulAssign(k.oneMinus()); w.mulAssign(k.oneMinus()); b.mulAssign(k.oneMinus());
      });
      return vec4(clamp(f, 0.0, 1.0), clamp(w, 0.0, 1.0), max(b, 0.0), 1.0);
    })();
    return new QuadMesh(m);
  }

  /** Hauteur d'eau (mm) : microgouttes procédurales (Voronoï masqué par w), gouttelettes de pluie, gouttes mobiles. */
  private buildHeight(): QuadMesh {
    const m = new MeshBasicNodeMaterial({ depthTest: false, depthWrite: false });
    m.blending = NoBlending;
    const hash = (c: T, k: number): T => fract(sin(dot(c, vec2(127.1 + k, 311.7 - k))).mul(43758.5453));
    m.outputNode = Fn(() => {
      const p = uv().toVar();
      const pm = p.mul(this.metersU).toVar();
      const st = this.stateRead.sample(p).level(float(0)).toVar();
      const cs = this.cellU;
      const g = pm.div(cs), gi = floor(g);
      const hs = float(0).toVar();
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const c = gi.add(vec2(dx, dy));
        const center = c.add(vec2(hash(c, 0), hash(c, 7)).mul(0.7).add(0.15));
        const d = length(g.sub(center)).mul(cs);
        const r = cs.mul(float(0.16).add(hash(c, 13).mul(0.3)));
        const present = step(hash(c, 29), st.g).mul(step(0.001, st.g));
        hs.assign(max(hs, r.mul(300.0).mul(sqrt(max(float(1).sub(d.mul(d).div(r.mul(r))), 0.0))).mul(present)));
      }
      hs.assign(max(hs, st.b));
      // gouttes mobiles : calotte étirée vers l'arrière selon la vitesse
      Loop({ start: int(0), end: int(this.dropCountU), type: 'int', condition: '<' }, ({ i }: T) => {
        const A = this.dropAU.element(i), B = this.dropBU.element(i);
        const rel = pm.sub(A.xy.mul(this.metersU));
        const dir = B.zw;
        const along = dot(rel, dir), perp = dot(rel, vec2(dir.y.negate(), dir.x));
        const r = A.z;
        const a = select(along.lessThan(0.0), along.div(r.mul(A.w)), along.div(r));
        const q = a.mul(a).add(perp.mul(perp).div(r.mul(r)));
        hs.assign(max(hs, r.mul(600.0).mul(sqrt(max(float(1).sub(q), 0.0)))));
      });
      return vec4(hs, 0.0, 0.0, 1.0);
    })();
    return new QuadMesh(m);
  }

  // ------------------------------------------------------------------ simulation CPU

  /** Rayon critique de décrochage (m) : plus petit si la surface est verticale. */
  private rCrit(): number { return 0.0022 * this.params.scale / Math.sqrt(Math.max(this.gravityStrength, 0.05)); }

  private spawn(x: number, y: number, r: number): void {
    if (this.drops.length >= MAX_DROPS) {
      // remplace la plus petite goutte immobile
      let k = -1, rmin = Infinity;
      this.drops.forEach((d, i) => { if (d.stuck > 0 || Math.hypot(d.vx, d.vy) < 1e-4) { if (d.r < rmin) { rmin = d.r; k = i; } } });
      if (k < 0 || rmin > r) return;
      this.drops.splice(k, 1);
    }
    this.drops.push({ x, y, px: x, py: y, r, vx: 0, vy: 0, stuck: 0, phase: this.rand() * 6.28, grow: 0 });
  }

  /** Ajoute une goutte (UV, rayon m) — API du lab et des tests. */
  addDrop(u: number, v: number, radius: number): void { this.spawn(u, v, radius); }

  /** Essuie au point (UV) au prochain update ; rayon en m, force ∈ [0, 1]. */
  wipe(u: number, v: number, radius = 0.05, strength = 1): void { this.brush = new Vector4(u, v, radius, strength); }

  /** Remet le verre sec. */
  clear(): void {
    this.drops.length = 0; this.fogLevel = 0; this.pendingImpacts.length = 0;
    const r = this.renderer, prev = r.getRenderTarget(), pc = r.getClearColor(new Color()), pa = r.getClearAlpha();
    try {
      r.setClearColor(0x000000, 0);
      for (const t of [...this.state, this.height]) { r.setRenderTarget(t); r.clear(); }
    } finally { r.setRenderTarget(prev); r.setClearColor(pc, pa); }
    this.quiet = 0;
  }

  private step(dt: number): void {
    const P = this.params, mU = this.metersPerUV.x, mV = this.metersPerUV.y, area = mU * mV;
    const rc = this.rCrit(), sc = P.scale;
    // pluie : impacts ; les gros deviennent des gouttes simulées, les petits restent posés (carte b)
    let nImp = P.rain * area * dt;
    while (nImp > 0) {
      if (nImp < 1 && this.rand() > nImp) break;
      nImp -= 1;
      const u = 0.02 + 0.96 * this.rand(), v = 0.02 + 0.96 * this.rand();
      const r = (0.0004 + 0.0018 * this.rand() ** 2) * sc;
      if (r > rc * 0.75) this.spawn(u, v, r);
      else if (this.pendingImpacts.length < MAX_IMPACTS) this.pendingImpacts.push(new Vector4(u, v, r, 0));
    }
    // condensation : des gouttes naissent dans la buée dense et grossissent jusqu'à couler
    let nNuc = P.nucleation * area * this.fogLevel * dt;
    while (nNuc > 0) {
      if (nNuc < 1 && this.rand() > nNuc) break;
      nNuc -= 1;
      this.spawn(0.03 + 0.94 * this.rand(), 0.03 + 0.94 * this.rand(), rc * (0.55 + 0.3 * this.rand()));
      const d = this.drops[this.drops.length - 1];
      if (d) d.grow = 0.0006 * sc * (0.5 + this.rand());
    }
    const g = this.gravityUV;
    for (const d of this.drops) {
      d.px = d.x; d.py = d.y;
      if (d.grow > 0) d.r += d.grow * dt * this.fogLevel;
      const sliding = d.r > rc;
      let speed = 0;
      if (sliding) {
        if (d.stuck > 0) d.stuck -= dt;
        else {
          speed = Math.min(0.6, 0.06 + 40 * (d.r - rc)) * this.gravityStrength;
          if (this.rand() < dt * 1.2) d.stuck = 0.08 + 0.35 * this.rand(); // glisser-arrêter
        }
      }
      // errance latérale : la goutte suit les irrégularités du verre
      d.phase += dt * (2 + 6 * this.rand()) * (speed > 0 ? 1 : 0);
      const wob = 0.35 * Math.sin(d.phase) + 0.15 * Math.sin(d.phase * 2.7 + 1.3);
      const dx = g.x - wob * g.y, dy = g.y + wob * g.x, dl = Math.hypot(dx, dy) || 1;
      const k = 1 - Math.exp(-10 * dt);
      d.vx += (speed * dx / dl - d.vx) * k; d.vy += (speed * dy / dl - d.vy) * k;
      d.x += d.vx * dt / mU; d.y += d.vy * dt / mV;
      // volume : la traînée en laisse une partie ; la buée et les microgouttes en apportent
      const dist = Math.hypot(d.vx, d.vy) * dt;
      if (dist > 0) {
        const gain = 0.5 * this.fogLevel + (P.rain > 0 ? 0.4 : 0);
        const v3 = d.r ** 3 + dist * d.r * d.r * (gain - 0.35) * 0.9;
        d.r = Math.cbrt(Math.max(v3, 0));
      }
    }
    // fusion (n ≤ 64 : quadratique)
    for (let i = 0; i < this.drops.length; i++) for (let j = i + 1; j < this.drops.length; j++) {
      const a = this.drops[i]!, b = this.drops[j]!;
      const dm = Math.hypot((a.x - b.x) * mU, (a.y - b.y) * mV);
      if (dm < (a.r + b.r) * 0.85) {
        const keep = a.r >= b.r ? a : b, gone = keep === a ? b : a;
        keep.r = Math.cbrt(a.r ** 3 + b.r ** 3);
        gone.r = 0;
      }
    }
    for (let i = this.drops.length - 1; i >= 0; i--) {
      const d = this.drops[i]!;
      if (d.r < 0.0003 * sc || d.x < -0.05 || d.x > 1.05 || d.y < -0.05 || d.y > 1.05) this.drops.splice(i, 1);
    }
    // niveau de buée global (même relaxation que le GPU) : pilote la nucléation et le repos
    const rate = P.fogTarget > this.fogLevel ? P.condensation : P.evaporation;
    this.fogLevel = P.fogTarget + (this.fogLevel - P.fogTarget) * Math.exp(-rate * dt);
  }

  /** Avance la simulation de dt secondes et met à jour les cartes. */
  update(dt: number): void {
    dt = Math.min(Math.max(dt, 0), 1 / 20);
    const P = this.params;
    this.step(dt);
    // uniforms
    this.dtU.value = dt;
    this.fogTargetU.value = P.fogTarget; this.condU.value = P.condensation; this.evapU.value = P.evaporation;
    // coalescence lente (dizaines de secondes) : les gouttelettes visibles n'apparaissent que si la buée dure
    this.nucU.value = 0.03 * (0.5 + Math.min(2, P.condensation));
    this.cellU.value = 0.0035 * P.scale;
    this.lensU.value = P.lensDepth; this.fogOpU.value = P.fogOpacity; this.fogRoughU.value = P.fogRoughness;
    const n = Math.min(this.drops.length, MAX_DROPS);
    for (let i = 0; i < n; i++) {
      const d = this.drops[i]!;
      const sp = Math.hypot(d.vx, d.vy);
      const dir = sp > 1e-5 ? [d.vx / sp, d.vy / sp] : [this.gravityUV.x, this.gravityUV.y];
      this.dropA[i]!.set(d.x, d.y, d.r, 1 + Math.min(2.5, sp * 8));
      this.dropB[i]!.set(d.px, d.py, dir[0]!, dir[1]!);
    }
    this.dropCountU.value = n;
    const ni = Math.min(this.pendingImpacts.length, MAX_IMPACTS);
    for (let i = 0; i < ni; i++) this.impacts[i]!.copy(this.pendingImpacts[i]!);
    this.impactCountU.value = ni;
    this.pendingImpacts.length = 0;
    (this.brushU.value as Vector4).copy(this.brush ?? new Vector4(0, 0, 0, 0));
    const hadBrush = this.brush !== null;
    this.brush = null;
    // passes
    const r = this.renderer, prevRT = r.getRenderTarget();
    try {
      const next = 1 - this.cur;
      r.setRenderTarget(this.state[next]!); this.updateQuads[this.cur]!.render(r);
      this.cur = next;
      const tex = this.state[this.cur]!.texture;
      this.stateRead.value = tex;
      for (const f of this.fogNodes) f.value = tex;
      r.setRenderTarget(this.height); this.heightQuad.render(r);
    } finally { r.setRenderTarget(prevRT); }
    this.frame++;
    const active = n > 0 || ni > 0 || hadBrush || P.rain > 0 || (P.nucleation > 0 && this.fogLevel > 0.05) || Math.abs(this.fogLevel - P.fogTarget) > 0.002;
    this.quiet = active ? 0 : this.quiet + 1;
  }

  /** Vrai quand plus rien n'évolue : un ordonnanceur peut cesser d'appeler update(). */
  get idle(): boolean { return this.quiet > 60; }

  /** Niveau de buée global estimé (CPU). */
  get fog(): number { return this.fogLevel; }

  /** Lecture seule (lint WGSL, tests) : passes plein écran de mise à jour de l'état et de la hauteur. */
  get debugQuads(): readonly QuadMesh[] { return [...this.updateQuads, this.heightQuad]; }

  /** Cible d'état courante (lecture de test). */
  get stateTarget(): RenderTarget { return this.state[this.cur]!; }

  /** Entrées pour GlassMaterial.setSurface. */
  get inputs(): GlassSurfaceInputs {
    // Objet stable : GlassMaterial.setSurface compare par identité (pas de recompilation à chaque appel).
    return this._inputs ??= {
      fogNode: () => { const n = texture(this.state[this.cur]!.texture); this.fogNodes.push(n); return n; },
      heightNode: () => texture(this.height.texture),
      metersPerUV: this.metersU, texel: this.texelU,
      lensDepth: this.lensU, fogOpacity: this.fogOpU, fogRoughness: this.fogRoughU, enabled: this.enabledU,
    };
  }

  dispose(): void {
    for (const t of [...this.state, this.height]) t.dispose();
    for (const q of [...this.updateQuads, this.heightQuad]) (q.material as MeshBasicNodeMaterial).dispose();
  }
}
