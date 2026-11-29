// Fumée volumétrique simulée (lampe à pétrole, oilLamp.ts) : fluide sur grille en compute WGSL sur le GPUDevice du
// WebGPURenderer, comme l'étage sdfgi (src/gi/sdfGI.ts). Passes et références : smoke.wgsl.ts.
//
// Pas de simulation fixe (1/60 s, au plus 3 par image, temps simulé de la page : figé sous `noloop`) :
//   vitesse — advection, rotationnel, forces (confinement, flottabilité), divergence, pression (Gauss-Seidel rouge-noir,
//   repart de la pression du pas d'avant), projection ;
//   fumée — advection MacCormack bornée sur la grille fine, décroissance, émission.
// Puis une fois par image : lumière (transmittance vers le soleil, la flamme et le haut) et volume rgba16f lu par le rendu.
//
// Rendu : une boîte (faces arrière, la caméra peut y entrer) dont le matériau marche le long du rayon de vue dans le
// volume (pas fixe, départ décalé par pixel et par image : la TRAA lisse le grain). Fumée non mélangée à la profondeur
// de la scène : la boîte commence au-dessus de la cheminée, rien d'opaque n'y entre. Couche de la poussière
// (DUST_LAYER) : vue par la caméra et par les captures du verre (fumée vue à travers une paroi), pas par les caméras
// des caustiques ni par la carte d'ombre. Les lanceurs de rayons ne la voient pas.
import {
  BackSide, BoxGeometry, Color, CustomBlending, HalfFloatType, LinearFilter, Mesh, MeshBasicNodeMaterial, OneFactor,
  OneMinusSrcAlphaFactor, RGBAFormat, Storage3DTexture, Vector3, type Texture, type WebGPURenderer,
} from 'three/webgpu';
import {
  Break, Fn, If, Loop, cameraPosition, dot, exp, float, fract, interleavedGradientNoise, max, min, mrt, positionWorld,
  screenCoordinate, smoothstep, texture3D, uniform, vec2, vec3, vec4,
} from 'three/tsl';
import { GLASS_DEPTH_OUTPUT } from '../glass/GlassMaterial.js';
import { DUST_LAYER } from './shafts.js';
import {
  ADVECT_VEL_WGSL, CLEAR_WGSL, COMPOSITE_WGSL, CURL_WGSL, DIVERGENCE_WGSL, FORCES_WGSL, LIGHT_WGSL, PRESSURE_WGSL,
  PROJECT_WGSL, SMOKE_BACK_WGSL, SMOKE_FIX_WGSL, SMOKE_FWD_WGSL, SMOKE_U_BYTES,
} from './smoke.wgsl.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
type T = any;

export interface SmokeOptions {
  /** Taille de la boîte (unités de scène) ; la grille grossière a `cells` cellules sur x et z. */
  size: Vector3;
  cells: number;
  /** Rayon de la sortie de la cheminée (jet d'air chaud) et du filet de suie (unités). */
  jetRadius: number;
  sootRadius: number;
  /** Itérations rouge-noir de la pression par pas. */
  pressureIterations?: number;
}

/** Réglages vivants (uniformes et paramètres de simulation). */
export interface SmokeSettings {
  /** Émission de suie (0 : pas de fumée, 1 : mèche un peu haute, 4 : lampe qui fume). */
  emission: number;
  /** Vitesse du jet à la sortie de la cheminée (unités/s). */
  jet: number;
  /** Flottabilité de la chaleur (unités/s²), confinement des tourbillons. */
  buoyancy: number;
  vorticity: number;
  /** Décroissance de la fumée (1/s). */
  decay: number;
}
export const SMOKE_DEFAULTS: Readonly<SmokeSettings> = { emission: 1, jet: 0.3, buoyancy: 1.6, vorticity: 12, decay: 0.12 };

const STEP = 1 / 60;
const NEUTRAL = (): T => mrt({ normal: vec4(0), velocity: vec4(0), metalrough: vec4(0), sss: vec4(0), [GLASS_DEPTH_OUTPUT]: vec4(0) });

export class SmokeVolume {
  readonly mesh: Mesh;
  readonly settings: SmokeSettings = { ...SMOKE_DEFAULTS };
  /** Lumières vues par la fumée (monde) : soleil (direction vers lui, éclairement), flamme (position, intensité), ambiance. */
  readonly keyDirection = uniform(new Vector3(0, 1, 0));
  readonly keyIrradiance = uniform(new Color(1, 1, 1));
  readonly flamePosition = uniform(new Vector3());
  readonly flameIntensity = uniform(new Color(0, 0, 0));
  readonly ambient = uniform(new Color(0.25, 0.25, 0.27));
  /** Extinction par unité de densité et d'unité de longueur ; albédo de diffusion de la suie. */
  readonly sigma = uniform(36);
  readonly albedo = uniform(new Color(0.72, 0.7, 0.68));

  private readonly device: GPUDevice;
  private readonly dimsV: [number, number, number];
  private readonly dimsS: [number, number, number];
  private readonly h: number;
  private readonly size: Vector3;
  private readonly texture: Storage3DTexture;
  private readonly bmin = uniform(new Vector3());
  private readonly bsize = uniform(new Vector3());
  private readonly frame = uniform(0);
  private readonly uData = new Float32Array(SMOKE_U_BYTES / 4);
  private readonly uBuf: GPUBuffer;
  private readonly parity: [GPUBuffer, GPUBuffer];
  private readonly buffers: GPUBuffer[] = [];
  private readonly vel: GPUBuffer; private readonly velB: GPUBuffer; private readonly curl: GPUBuffer;
  private readonly div: GPUBuffer; private readonly q: GPUBuffer; private readonly light: GPUBuffer;
  private readonly s: [GPUBuffer, GPUBuffer]; private readonly hat: GPUBuffer;
  private readonly pipes: Record<string, GPUComputePipeline> = {};
  private groups: Record<string, GPUBindGroup> | null = null;
  private cur = 0;
  private acc = 0;
  private time = 0;
  private ready = false;
  private readonly iterations: number;
  private readonly jetCells: number;
  private readonly sootCells: number;
  /** Repère : centre du bas de la boîte (sortie de la cheminée), monde. */
  readonly anchor = new Vector3();
  private readonly flameLocal = new Vector3();
  private disposed = false;

  constructor(private readonly renderer: WebGPURenderer, opts: SmokeOptions) {
    const device = (renderer.backend as unknown as { device?: GPUDevice }).device;
    if (!device) throw new Error('fumée : WebGPU requis (renderer.backend.device absent).');
    this.device = device;
    this.size = opts.size.clone();
    this.h = opts.size.x / opts.cells;
    this.dimsV = [opts.cells, Math.round(opts.size.y / this.h), Math.round(opts.size.z / this.h)];
    this.dimsS = [this.dimsV[0] * 2, this.dimsV[1] * 2, this.dimsV[2] * 2];
    this.iterations = opts.pressureIterations ?? 24;
    this.jetCells = opts.jetRadius / this.h;
    this.sootCells = opts.sootRadius / this.h;
    const nV = this.dimsV[0] * this.dimsV[1] * this.dimsV[2], nS = this.dimsS[0] * this.dimsS[1] * this.dimsS[2];
    const buf = (bytes: number, label: string): GPUBuffer => {
      const b = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, label: `fumee-${label}` });
      this.buffers.push(b);
      return b;
    };
    this.vel = buf(nV * 16, 'vitesse'); this.velB = buf(nV * 16, 'vitesse-b'); this.curl = buf(nV * 16, 'rotationnel');
    this.div = buf(nV * 4, 'divergence'); this.q = buf(nV * 4, 'pression'); this.light = buf(nV * 16, 'lumiere');
    this.s = [buf(nS * 4, 'fumee-a'), buf(nS * 4, 'fumee-b')]; this.hat = buf(nS * 4, 'fumee-pred');
    this.uBuf = device.createBuffer({ size: SMOKE_U_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, label: 'fumee-u' });
    const par = (v: number): GPUBuffer => {
      const b = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, label: `fumee-parite-${v}` });
      device.queue.writeBuffer(b, 0, new Uint32Array([v, 0, 0, 0]));
      return b;
    };
    this.parity = [par(0), par(1)];

    this.texture = new Storage3DTexture(this.dimsS[0], this.dimsS[1], this.dimsS[2]);
    this.texture.type = HalfFloatType;
    this.texture.format = RGBAFormat;
    this.texture.name = 'fumee-volume';
    this.texture.generateMipmaps = false;
    this.texture.minFilter = LinearFilter;
    this.texture.magFilter = LinearFilter;

    const code: Record<string, string> = {
      advectVel: ADVECT_VEL_WGSL, curl: CURL_WGSL, forces: FORCES_WGSL, divergence: DIVERGENCE_WGSL, pressure: PRESSURE_WGSL,
      project: PROJECT_WGSL, fwd: SMOKE_FWD_WGSL, back: SMOKE_BACK_WGSL, fix: SMOKE_FIX_WGSL, light: LIGHT_WGSL,
      composite: COMPOSITE_WGSL, clear: CLEAR_WGSL,
    };
    for (const [k, c] of Object.entries(code)) {
      this.pipes[k] = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: c, label: `fumee-${k}` }), entryPoint: 'main' }, label: `fumee-${k}` });
    }

    this.mesh = new Mesh(new BoxGeometry(this.size.x, this.size.y, this.size.z), this.createMaterial());
    this.mesh.name = 'fumée';
    this.mesh.layers.set(DUST_LAYER);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false; this.mesh.receiveShadow = false;
    this.mesh.renderOrder = 2;
    this.mesh.userData.realtimeOnly = true;
    this.mesh.userData.noSdfGI = true;
  }

  /** Grilles (grossière, fine) et mémoire GPU (Mo). */
  get stats(): { coarse: [number, number, number]; fine: [number, number, number]; memoryMB: number } {
    const nV = this.dimsV[0] * this.dimsV[1] * this.dimsV[2], nS = this.dimsS[0] * this.dimsS[1] * this.dimsS[2];
    return { coarse: [...this.dimsV], fine: [...this.dimsS], memoryMB: (nV * (16 * 4 + 8) + nS * (12 + 8)) / 2 ** 20 };
  }

  private createMaterial(): MeshBasicNodeMaterial {
    const m = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, depthTest: true, side: BackSide });
    m.blending = CustomBlending;
    m.blendSrc = OneFactor; m.blendDst = OneMinusSrcAlphaFactor;
    m.blendSrcAlpha = OneFactor; m.blendDstAlpha = OneMinusSrcAlphaFactor;
    m.name = 'fumée';
    const tex = this.texture as unknown as Texture;
    const ds = this.h * 0.75;   // ¾ de cellule grossière : 1,5 cellule fine
    const maxSteps = Math.ceil(Math.hypot(this.size.x, this.size.y, this.size.z) / ds) + 2;
    const hg = (c: T, g: number): T => float((1 - g * g) / (4 * Math.PI)).div(float(1 + g * g).sub(c.mul(2 * g)).max(1e-4).pow(1.5));
    // Deux lobes : avant marqué (fumée en contre-jour), et un peu de diffusion large.
    const phase = (c: T): T => hg(c, 0.75).mul(0.35).add(hg(c, 0.2).mul(0.65));
    m.colorNode = Fn(() => {
      const ro: T = cameraPosition, rd: T = (positionWorld as T).sub(ro).normalize().toVar();
      const inv: T = vec3(1).div(rd.add(vec3(1e-7))).toVar();
      const a0: T = (this.bmin as T).sub(ro).mul(inv), a1: T = (this.bmin as T).add(this.bsize).sub(ro).mul(inv);
      const lo: T = min(a0, a1), hi: T = max(a0, a1);
      const tN: T = max(max(lo.x, lo.y), max(lo.z, 0)).toVar(), tF: T = min(min(hi.x, hi.y), hi.z).toVar();
      const xi: T = fract(interleavedGradientNoise(vec2(screenCoordinate).add((this.frame as T).mul(5.588238))));
      const t: T = tN.add(xi.mul(ds)).toVar();
      const Tr: T = float(1).toVar(), L: T = vec3(0).toVar();
      const keyDir: T = (this.keyDirection as T).normalize().toVar();
      Loop(maxSteps, () => {
        If(t.greaterThan(tF).or(Tr.lessThan(0.004)), () => { Break(); });
        const p: T = ro.add(rd.mul(t)).toVar();
        const g: T = p.sub(this.bmin).div(this.bsize).toVar();
        const v: T = texture3D(tex, g, float(0)).toVar();
        // Fondu aux parois et au plafond : la boîte ne se devine jamais.
        const side: T = min(min(g.x, float(1).sub(g.x)), min(g.z, float(1).sub(g.z)));
        const fade: T = smoothstep(0.0, 0.1, side).mul(smoothstep(1.0, 0.8, g.y));
        const dens: T = (v.x as T).max(0).mul(this.sigma).mul(fade);
        If(dens.greaterThan(1e-3), () => {
          const toF: T = (this.flamePosition as T).sub(p).toVar();
          const d2: T = dot(toF, toF).max(1e-3);
          const sKey: T = (this.keyIrradiance as T).mul(v.y).mul(phase(dot(rd, keyDir)));
          const sFlame: T = (this.flameIntensity as T).mul(v.z).mul(phase(dot(rd, toF.normalize()))).div(d2);
          const S: T = sKey.add(sFlame).add((this.ambient as T).mul(v.w)).mul(this.albedo);
          const att: T = exp(dens.mul(ds).negate());
          L.addAssign(S.mul(Tr.mul(float(1).sub(att))));
          Tr.mulAssign(att);
        });
        t.addAssign(ds);
      });
      return vec4(L, float(1).sub(Tr));
    })();
    m.mrtNode = NEUTRAL();
    return m;
  }

  private writeUniforms(dt: number): void {
    const u = this.uData, ui = new Uint32Array(u.buffer);
    ui[0] = this.dimsV[0]; ui[1] = this.dimsV[1]; ui[2] = this.dimsV[2]; ui[3] = 0;
    ui[4] = this.dimsS[0]; ui[5] = this.dimsS[1]; ui[6] = this.dimsS[2]; ui[7] = 0;
    const S = this.settings;
    u[8] = this.h; u[9] = dt; u[10] = S.vorticity; u[11] = S.buoyancy;
    u[12] = 0.4; u[13] = 0.05; u[14] = 0.7; u[15] = S.decay;
    u[16] = this.dimsV[0] / 2; u[17] = 3; u[18] = this.dimsV[2] / 2; u[19] = this.jetCells;
    u[20] = S.jet; u[21] = S.emission; u[22] = this.time; u[23] = 3;
    const k = this.keyDirection.value as Vector3;
    u[24] = k.x; u[25] = k.y; u[26] = k.z; u[27] = this.sigma.value as number;
    // Flamme en cellules grossières (repère de la boîte, sous son fond).
    u[28] = this.flameLocal.x / this.h + this.dimsV[0] / 2; u[29] = this.flameLocal.y / this.h; u[30] = this.flameLocal.z / this.h + this.dimsV[2] / 2;
    u[31] = this.sootCells;
    this.device.queue.writeBuffer(this.uBuf, 0, u);
  }

  private bindGroups(): Record<string, GPUBindGroup> {
    if (this.groups) return this.groups;
    this.renderer.initTexture(this.texture as unknown as Texture);
    const texGPU = (this.renderer.backend as unknown as { get(o: unknown): { texture: GPUTexture } }).get(this.texture).texture;
    const d = this.device;
    const g = (pipe: string, res: (GPUBuffer | GPUTextureView)[]): GPUBindGroup => d.createBindGroup({
      layout: this.pipes[pipe]!.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: this.uBuf } }, ...res.map((r, i) => ({ binding: i + 1, resource: r instanceof GPUBuffer ? { buffer: r } : r }))],
    });
    const view = texGPU.createView({ dimension: '3d' });
    const out: Record<string, GPUBindGroup> = {
      advectVel: g('advectVel', [this.vel, this.velB]),
      curl: g('curl', [this.velB, this.curl]),
      divergence: g('divergence', [this.vel, this.div]),
      pressure0: g('pressure', [this.div, this.q, this.parity[0]]),
      pressure1: g('pressure', [this.div, this.q, this.parity[1]]),
      project: g('project', [this.q, this.vel]),
    };
    for (const c of [0, 1]) {
      const a = this.s[c]!, b = this.s[1 - c]!;
      out[`forces${c}`] = g('forces', [this.velB, this.curl, a, this.vel]);
      out[`fwd${c}`] = g('fwd', [this.vel, a, this.hat]);
      out[`back${c}`] = g('back', [this.vel, this.hat, b]);
      out[`fix${c}`] = g('fix', [this.vel, a, this.hat, b]);
      out[`light${c}`] = g('light', [a, this.light]);
      out[`composite${c}`] = g('composite', [a, this.light, view]);
    }
    this.groups = out;
    return out;
  }

  /** Remet le fluide à zéro (air immobile, sans fumée). */
  reset(): void {
    const enc = this.device.createCommandEncoder({ label: 'fumee-zero' });
    const pass = enc.beginComputePass();
    pass.setPipeline(this.pipes.clear!);
    for (const b of this.buffers) {
      const group = this.device.createBindGroup({ layout: this.pipes.clear!.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: b } }] });
      pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(Math.ceil(b.size / 4 / 256));
    }
    pass.end();
    this.device.queue.submit([enc.finish()]);
    this.acc = 0;
  }

  /**
   * Avance la simulation de `dt` secondes (temps de la page) et prépare le volume du rendu. `anchor` : sortie de la
   * cheminée (monde) ; `flame` : flamme (monde).
   */
  update(dt: number, anchor: Vector3, flame: Vector3): void {
    if (this.disposed) return;
    if (!this.ready) { this.reset(); this.ready = true; }
    this.anchor.copy(anchor);
    this.flameLocal.copy(flame).sub(anchor);
    (this.flamePosition.value as Vector3).copy(flame);
    (this.bmin.value as Vector3).set(anchor.x - this.size.x / 2, anchor.y, anchor.z - this.size.z / 2);
    (this.bsize.value as Vector3).copy(this.size);
    this.mesh.position.set(anchor.x, anchor.y + this.size.y / 2, anchor.z);
    this.frame.value = ((this.frame.value as number) + 1) % 1024;
    const groups = this.bindGroups();
    this.acc = Math.min(this.acc + Math.max(0, dt), 3 * STEP);
    const steps = Math.floor(this.acc / STEP + 1e-6);
    this.acc -= steps * STEP;
    const enc = this.device.createCommandEncoder({ label: 'fumee' });
    const wg = (n: [number, number, number]): [number, number, number] => [Math.ceil(n[0] / 4), Math.ceil(n[1] / 4), Math.ceil(n[2] / 4)];
    const wv = wg(this.dimsV), ws = wg(this.dimsS);
    // Un seul jeu d'uniformes par image (writeBuffer passe avant tout l'envoi) : les pas d'une même image partagent le
    // temps du balancement et des bouffées, sans effet visible à 60 pas par seconde.
    this.time += steps * STEP;
    this.writeUniforms(STEP);
    for (let k = 0; k < steps; k++) {
      const pass = enc.beginComputePass({ label: 'fumee-pas' });
      const run = (pipe: string, group: string, w: [number, number, number]): void => {
        pass.setPipeline(this.pipes[pipe]!); pass.setBindGroup(0, groups[group]!); pass.dispatchWorkgroups(w[0], w[1], w[2]);
      };
      const c = this.cur;
      run('advectVel', 'advectVel', wv);
      run('curl', 'curl', wv);
      run('forces', `forces${c}`, wv);
      run('divergence', 'divergence', wv);
      for (let i = 0; i < this.iterations; i++) { run('pressure', 'pressure0', wv); run('pressure', 'pressure1', wv); }
      run('project', 'project', wv);
      run('fwd', `fwd${c}`, ws);
      run('back', `back${c}`, ws);
      run('fix', `fix${c}`, ws);
      pass.end();
      this.cur = 1 - c;
    }
    const pass = enc.beginComputePass({ label: 'fumee-lumiere' });
    pass.setPipeline(this.pipes.light!); pass.setBindGroup(0, groups[`light${this.cur}`]!); pass.dispatchWorkgroups(wv[0], wv[1], wv[2]);
    pass.setPipeline(this.pipes.composite!); pass.setBindGroup(0, groups[`composite${this.cur}`]!); pass.dispatchWorkgroups(ws[0], ws[1], ws[2]);
    pass.end();
    this.device.queue.submit([enc.finish()]);
  }

  dispose(): void {
    this.disposed = true;
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    (this.mesh.material as MeshBasicNodeMaterial).dispose();
    this.texture.dispose();
    const all = [...this.buffers, this.uBuf, ...this.parity];
    void this.device.queue.onSubmittedWorkDone().then(() => { for (const b of all) b.destroy(); });
  }
}
