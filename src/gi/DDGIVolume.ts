// Illumination globale temps réel par volume de sondes (DDGI, Majercik et al. 2019), en compute WebGPU / TSL.
//
// Par frame :
//   1. tracé : chaque sonde lance R rayons (spirale de Fibonacci tournée aléatoirement) dans un BVH logiciel ;
//      au point touché : albédo (atlas cuit depuis les matériaux) × (soleil avec rayon d'ombre + irradiance du
//      volume de la frame précédente = rebonds multiples par rétroaction) ; rayon perdu : environnement.
//   2. mise à jour : atlas octaédriques irradiance (8×8 + bord) et visibilité (moments de distance 16×16 + bord),
//      mélange temporel (hystérésis), écriture ping-pong.
//   3. matériaux : l'irradiance IBL diffuse est remplacée par l'interpolation trilinéaire des 8 sondes voisines,
//      pondérée par la visibilité (test de Chebyshev) et l'orientation ; la radiance spéculaire de l'environnement
//      est atténuée dans le même rapport (occlusion spéculaire).
//
// Limites : soleil directionnel unique ; le verre n'est pas dans le BVH (la lumière qui le traverse est l'affaire
// des caustiques) ; géométrie statique (reconstruire après déplacement) ; albédo diffus seulement (pas de spéculaire
// au point touché).
import {
  StorageBufferAttribute, StorageTexture, RenderTarget, HalfFloatType, LinearFilter, Mesh, Scene, PlaneGeometry,
  OrthographicCamera, MeshBasicNodeMaterial, DoubleSide, Vector3, Matrix3, Color, EnvironmentNode,
  type WebGPURenderer, type DirectionalLight, type Texture, type Material, type NodeMaterial,
} from 'three/webgpu';
import * as TSLm from 'three/tsl';
import { buildBVH, gatherTriangles, randomRotation, type BVHData } from './bvh.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
// Graphes TSL internes : typés `any` (les génériques de @types/three ne suivent pas les opérations sur entiers).
type T = any;
const {
  Fn, If, Loop, Break, vec2, vec3, vec4, float, int, ivec2, uniform, texture, textureLoad, textureStore, storage,
  instancedArray, instanceIndex, uv, normalize, dot, cross, length, max, min, clamp, abs, mix, select, floor, pow,
  sqrt, cos, sin, atan, acos, PI, positionWorld, normalWorld, cameraPosition, pmremTexture, renderGroup,
} = TSLm as T;

/** Uniform du groupe « render » : relu à chaque rendu (un uniform d'objet n'est rafraîchi que si l'objet change). */
const ru = (v: unknown): T => uniform(v).setGroup(renderGroup);

export interface DDGIOptions {
  /** Coin minimum et maximum de la grille de sondes (monde). */
  min: Vector3; max: Vector3;
  /** Pas visé entre sondes ; le nombre de sondes par axe en découle. */
  spacing: number;
  /** Rayons par sonde et par frame. */
  rays: number;
  /** Mélange temporel (0 = aucune mémoire). */
  hysteresis: number;
  /** Pas maximum du parcours sans pile (garde-fou). */
  maxSteps: number;
  /** Frames d'accumulation après invalidation avant de déclarer le volume convergé (ordonnanceur). */
  convergeFrames: number;
}

const DEFAULTS: DDGIOptions = { min: new Vector3(-4, 0.15, -3.2), max: new Vector3(4, 3.6, 3.8), spacing: 0.5, rays: 96, hysteresis: 0.97, maxSteps: 1024, convergeFrames: 96 };
const IRR = 8, VIS = 16; // texels intérieurs par tuile (+ 1 de bord de chaque côté)
const FLAG_UNLIT = 1, FLAG_DOUBLE = 2;

export interface DDGIMeshInfo { mesh: Mesh; unlit: boolean; doubleSided: boolean }

export class DDGIVolume {
  readonly options: DDGIOptions;
  /** 0/1 : bascule instantanée IBL ↔ GI (aucune recompilation). */
  readonly enabledU = ru(1);
  /** Rebonds multiples (rétroaction du volume dans le tracé). */
  readonly bounceU = ru(1);
  /** Occlusion spéculaire de l'environnement par le rapport irradiance GI / IBL. */
  readonly specOccU = ru(1);
  enabled = true;
  frame = 0;
  bvh: BVHData | null = null;
  counts = new Vector3(1, 1, 1);

  private readonly originU = ru(new Vector3());
  private readonly spacingU = ru(new Vector3(1, 1, 1));
  private readonly countsU = ru(new Vector3(1, 1, 1));
  private readonly irrSizeU = ru(new Vector3(1, 1, 0));
  private readonly visSizeU = ru(new Vector3(1, 1, 0));
  private readonly rotU = uniform(new Matrix3());
  private readonly hystU = uniform(0.95);
  private readonly raysU = uniform(96, 'int');
  private readonly sunDirU = uniform(new Vector3(0, 1, 0));
  private readonly sunColorU = uniform(new Color(0, 0, 0));
  private readonly envIntensityU = uniform(1);
  private readonly maxDistU = uniform(1);

  private irr: [StorageTexture, StorageTexture];
  private vis: [StorageTexture, StorageTexture];
  private cur = 0;
  /** Nœuds de base lus par les matériaux : leur `.value` suit l'atlas courant (les clones échantillonnés suivent). */
  private readonly irrRead: T;
  private readonly visRead: T;
  private rays: T = null;
  private nodesBuf: T = null;
  private trisBuf: T = null;
  private meshBuf: T = null;
  private passes: Array<{ trace: T; irr: T; vis: T }> = [];
  private readonly albedo: RenderTarget;
  private readonly env: RenderTarget;
  private readonly envMat = new MeshBasicNodeMaterial();
  private envSource: Texture | null | undefined = undefined;
  private readonly quadScene = new Scene();
  private readonly quadCam = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly envTexU: T;
  private probeCount = 1;

  constructor(readonly renderer: WebGPURenderer, options: Partial<DDGIOptions> = {}) {
    this.options = { ...DEFAULTS, ...options, min: (options.min ?? DEFAULTS.min).clone(), max: (options.max ?? DEFAULTS.max).clone() };
    this.irr = [this.storageTex(1, 1), this.storageTex(1, 1)];
    this.vis = [this.storageTex(1, 1), this.storageTex(1, 1)];
    this.irrRead = texture(this.irr[0]);
    this.visRead = texture(this.vis[0]);
    this.albedo = new RenderTarget(1024, 1024, { type: HalfFloatType, magFilter: LinearFilter, minFilter: LinearFilter, depthBuffer: false });
    this.env = new RenderTarget(128, 64, { type: HalfFloatType, magFilter: LinearFilter, minFilter: LinearFilter, depthBuffer: false });
    // Environnement → équirectangulaire basse résolution (lu par les rayons perdus). Ligne 0 = haut.
    this.envTexU = texture(this.env.texture);
    const quad = new Mesh(new PlaneGeometry(2, 2), this.envMat);
    quad.frustumCulled = false;
    this.quadScene.add(quad);
    this.layout();
  }

  private storageTex(w: number, h: number): StorageTexture {
    const t = new StorageTexture(w, h);
    t.type = HalfFloatType;
    t.generateMipmaps = false;
    (t as unknown as { mipmapsAutoUpdate: boolean }).mipmapsAutoUpdate = false;
    return t;
  }

  /** Recalcule la grille, les atlas et les passes compute (à appeler après changement d'options). */
  layout(): void {
    const o = this.options;
    const ext = o.max.clone().sub(o.min);
    const n = new Vector3(Math.max(2, Math.round(ext.x / o.spacing) + 1), Math.max(2, Math.round(ext.y / o.spacing) + 1), Math.max(2, Math.round(ext.z / o.spacing) + 1));
    this.counts.copy(n);
    this.probeCount = n.x * n.y * n.z;
    this.countsU.value.copy(n);
    this.originU.value.copy(o.min);
    this.spacingU.value.set(ext.x / (n.x - 1), ext.y / (n.y - 1), ext.z / (n.z - 1));
    const sp = this.spacingU.value;
    this.maxDistU.value = 1.5 * Math.sqrt(sp.x * sp.x + sp.y * sp.y + sp.z * sp.z);
    const tilesX = n.x * n.y, tilesY = n.z;
    for (const t of [...this.irr, ...this.vis]) t.dispose();
    this.irr = [this.storageTex(tilesX * (IRR + 2), tilesY * (IRR + 2)), this.storageTex(tilesX * (IRR + 2), tilesY * (IRR + 2))];
    this.vis = [this.storageTex(tilesX * (VIS + 2), tilesY * (VIS + 2)), this.storageTex(tilesX * (VIS + 2), tilesY * (VIS + 2))];
    this.irrSizeU.value.set(tilesX * (IRR + 2), tilesY * (IRR + 2), 0);
    this.visSizeU.value.set(tilesX * (VIS + 2), tilesY * (VIS + 2), 0);
    this.raysU.value = o.rays;
    this.rays = instancedArray(this.probeCount * o.rays, 'vec4');
    this.cur = 0;
    this.irrRead.value = this.irr[0];
    this.visRead.value = this.vis[0];
    this.passes = [];
    this.frame = 0;
  }

  /** Géométrie tracée (statique) : BVH + table des meshes + atlas d'albédo cuit depuis les matériaux. */
  setGeometry(meshes: readonly Mesh[]): void {
    const infos: DDGIMeshInfo[] = meshes.map((m) => {
      const mat = m.material as Material & { isMeshBasicNodeMaterial?: boolean; isMeshBasicMaterial?: boolean };
      return { mesh: m, unlit: !!(mat.isMeshBasicNodeMaterial || mat.isMeshBasicMaterial), doubleSided: mat.side === DoubleSide };
    });
    const src = gatherTriangles(meshes);
    this.bvh = buildBVH(src);
    const g = Math.max(1, Math.ceil(Math.sqrt(meshes.length)));
    const tile = 1 / g;
    const info = new Float32Array(Math.max(1, meshes.length) * 8);
    infos.forEach((f, i) => {
      const tx = (i % g) * tile, ty = Math.floor(i / g) * tile;
      info.set([tx, ty, tile, (f.unlit ? FLAG_UNLIT : 0) | (f.doubleSided ? FLAG_DOUBLE : 0), 1, 1, 1, 0], i * 8);
    });
    this.nodesBuf = storage(new StorageBufferAttribute(this.bvh.nodes, 4), 'vec4').toReadOnly();
    this.trisBuf = storage(new StorageBufferAttribute(this.bvh.tris, 4), 'vec4').toReadOnly();
    this.meshBuf = storage(new StorageBufferAttribute(info, 4), 'vec4').toReadOnly();
    this.bakeAlbedo(infos, g);
    this.passes = [];
    this.frame = 0;
  }

  /** Remet l'historique à zéro (la frame suivante n'hérite de rien). */
  reset(): void { this.frame = 0; this.age = 0; this.sinceInvalidation = 0; }
  /** Vrai quand l'accumulation a tourné assez de frames depuis la dernière invalidation. */
  get converged(): boolean { return this.passes.length > 0 && this.sinceInvalidation >= this.options.convergeFrames; }
  /** Recommence la moyenne temporelle en gardant l'atlas courant comme source des rebonds (convergence sans biais). */
  restartAverage(): void { this.age = 0; }

  private bakeAlbedo(infos: DDGIMeshInfo[], g: number): void {
    const scene = new Scene();
    const tile = 1 / g;
    const mats: MeshBasicNodeMaterial[] = [];
    infos.forEach((f, i) => {
      const src = f.mesh.material as NodeMaterial & { color?: Color; map?: Texture | null };
      const m = new MeshBasicNodeMaterial({ side: DoubleSide, depthTest: false, depthWrite: false });
      const off = vec2((i % g) * tile, Math.floor(i / g) * tile);
      m.vertexNode = Fn(() => {
        const st = vec2(off.x.add(uv().x.mul(tile)), off.y.add(uv().y.oneMinus().mul(tile)));
        return vec4(st.x.mul(2).sub(1), st.y.mul(-2).add(1), 0.5, 1);
      })();
      const tint = uniform((src.color ?? new Color(1, 1, 1)).clone());
      const col: T = src.colorNode ?? (src.map ? texture(src.map).rgb.mul(tint) : tint);
      m.colorNode = vec4(vec3(col), 1);
      mats.push(m);
      const bm = new Mesh(f.mesh.geometry, m);
      bm.frustumCulled = false;
      scene.add(bm);
    });
    const r = this.renderer, prevRT = r.getRenderTarget(), prevTM = r.toneMapping;
    try {
      r.setRenderTarget(this.albedo);
      r.setClearColor(0x000000, 0); r.clear();
      r.render(scene, this.quadCam);
    } finally { r.setRenderTarget(prevRT); r.toneMapping = prevTM; for (const m of mats) m.dispose(); }
  }

  private bakeEnv(envTex: Texture | null): void {
    if (envTex) {
      this.envMat.colorNode = Fn(() => {
        const s = uv().x, t = uv().y.oneMinus();
        const th = t.mul(PI), ph = s.mul(PI.mul(2)).sub(PI);
        const d = vec3(sin(th).mul(cos(ph)), cos(th), sin(th).mul(sin(ph)));
        return pmremTexture(envTex, d, float(0.05));
      })();
    } else this.envMat.colorNode = vec3(0);
    this.envMat.needsUpdate = true;
    const r = this.renderer, prev = r.getRenderTarget();
    try { r.setRenderTarget(this.env); r.render(this.quadScene, this.quadCam); } finally { r.setRenderTarget(prev); }
    this.envSource = envTex;
  }

  // ------------------------------------------------------------------ helpers TSL

  private static octEncode(n: T): T {
    const l1 = abs(n.x).add(abs(n.y)).add(abs(n.z));
    const p = vec2(n.x, n.y).div(l1).toVar();
    const sgn = vec2(select(p.x.greaterThanEqual(0), 1.0, -1.0), select(p.y.greaterThanEqual(0), 1.0, -1.0));
    const folded = vec2(float(1).sub(abs(p.y)), float(1).sub(abs(p.x))).mul(sgn);
    return select(n.z.lessThan(0), folded, p);
  }

  private static octDecode(e: T): T {
    const z = float(1).sub(abs(e.x)).sub(abs(e.y));
    const sgn = vec2(select(e.x.greaterThanEqual(0), 1.0, -1.0), select(e.y.greaterThanEqual(0), 1.0, -1.0));
    const folded = vec2(float(1).sub(abs(e.y)), float(1).sub(abs(e.x))).mul(sgn);
    const xy = select(z.lessThan(0), folded, e);
    return normalize(vec3(xy.x, xy.y, z));
  }

  /** Direction du rayon r d'une sonde : spirale de Fibonacci, tournée par la rotation de la frame. */
  private rayDir(r: T): T {
    const R = float(this.raysU);
    const rf = float(r);
    const z = float(1).sub(rf.mul(2).add(1).div(R));
    const rad = sqrt(max(float(1).sub(z.mul(z)), 0));
    const ph = rf.mul(2.399963229728653);
    return this.rotU.mul(vec3(rad.mul(cos(ph)), rad.mul(sin(ph)), z));
  }

  private equirect(d: T): T {
    const s = atan(d.z, d.x).add(PI).div(PI.mul(2));
    const t = acos(clamp(d.y, -1, 1)).div(PI);
    return texture(this.env.texture, vec2(s, t)).level(float(0)).rgb;
  }

  /**
   * Parcours sans pile. anyHit : s'arrête au premier triangle (rayon d'ombre).
   * Renvoie des variables : t (∞ si rien), tri (−1), u, v.
   */
  private traverse(o: T, d: T, tMax: T, anyHit: boolean): { t: T; tri: T; u: T; v: T } {
    const inv = vec3(1).div(select(abs(d).lessThan(vec3(1e-8)), vec3(1e-8).mul(select(d.lessThan(vec3(0)), vec3(-1), vec3(1))), d)).toVar();
    const idx = int(0).toVar();
    const best = float(tMax).toVar();
    const tri = int(-1).toVar(), bu = float(0).toVar(), bv = float(0).toVar();
    Loop(this.options.maxSteps, () => {
      If(idx.lessThan(0), () => { Break(); });
      const a = this.nodesBuf.element(idx.mul(2)).toVar();
      const b = this.nodesBuf.element(idx.mul(2).add(1)).toVar();
      const t0 = a.xyz.sub(o).mul(inv), t1 = b.xyz.sub(o).mul(inv);
      const tn = max(max(min(t0.x, t1.x), min(t0.y, t1.y)), max(min(t0.z, t1.z), 0));
      const tf = min(min(max(t0.x, t1.x), max(t0.y, t1.y)), min(max(t0.z, t1.z), best));
      If(tn.lessThanEqual(tf), () => {
        If(b.w.greaterThanEqual(0), () => {
          const st = int(floor(b.w.div(8)));
          const cnt = int(b.w).sub(st.mul(8));
          Loop(cnt, ({ i }: { i: T }) => {
            const q = st.add(i).mul(4);
            const v0 = this.trisBuf.element(q), e1 = this.trisBuf.element(q.add(1)).xyz, e2 = this.trisBuf.element(q.add(2)).xyz;
            const p = cross(d, e2);
            const det = dot(e1, p);
            const id = float(1).div(select(abs(det).lessThan(1e-12), float(1e-12), det));
            const s = o.sub(v0.xyz);
            const u = dot(s, p).mul(id);
            const qv = cross(s, e1);
            const v = dot(d, qv).mul(id);
            const t = dot(e2, qv).mul(id);
            const ok = abs(det).greaterThan(1e-12).and(u.greaterThanEqual(0)).and(v.greaterThanEqual(0)).and(u.add(v).lessThanEqual(1))
              .and(t.greaterThan(1e-4)).and(t.lessThan(best));
            If(ok, () => { best.assign(t); tri.assign(st.add(i)); bu.assign(u); bv.assign(v); });
          });
          if (anyHit) If(tri.greaterThanEqual(0), () => { Break(); });
          idx.assign(int(a.w));
        }).Else(() => { idx.assign(idx.add(1)); });
      }).Else(() => { idx.assign(int(a.w)); });
    });
    return { t: best, tri, u: bu, v: bv };
  }

  /**
   * Irradiance E (W·m⁻² équivalent three : même échelle que l'irradiance IBL × π) au point P de normale N,
   * vu depuis V (direction vers l'observateur), lue dans les atlas donnés.
   */
  private sampleVolume(P: T, N: T, V: T, irrTex: T, visTex: T): T {
    const sp = this.spacingU, n = this.countsU;
    const minSp = min(sp.x, min(sp.y, sp.z));
    const biased = P.add(N.mul(0.2).add(V.mul(0.8)).mul(minSp.mul(0.3))).toVar();
    const g = clamp(biased.sub(this.originU).div(sp), vec3(0), n.sub(1.0001)).toVar();
    const base = floor(min(g, n.sub(2))).toVar();
    const alpha = clamp(g.sub(base), vec3(0), vec3(1)).toVar();
    const sum = vec3(0).toVar(), wsum = float(0).toVar();
    const irrSize = vec2(this.irrSizeU.x, this.irrSizeU.y), visSize = vec2(this.visSizeU.x, this.visSizeU.y);
    const octN = DDGIVolume.octEncode(N);
    for (let k = 0; k < 8; k++) {
      const off = vec3(k & 1, (k >> 1) & 1, (k >> 2) & 1);
      const pi = base.add(off);
      const pPos = this.originU.add(pi.mul(sp));
      const tw = mix(vec3(1).sub(alpha), alpha, off);
      const trilin = tw.x.mul(tw.y).mul(tw.z);
      const toProbe = normalize(pPos.sub(P));
      const ws = dot(toProbe, N).add(1).mul(0.5);
      const w = ws.mul(ws).add(0.2).toVar();
      const tileX = pi.x.add(pi.y.mul(n.x)), tileY = pi.z;
      // visibilité (moments)
      const pp = biased.sub(pPos);
      const dist = length(pp);
      const ov = DDGIVolume.octEncode(pp.div(max(dist, 1e-5)));
      const vuv = vec2(tileX.mul(VIS + 2).add(1).add(ov.x.mul(0.5).add(0.5).mul(VIS)), tileY.mul(VIS + 2).add(1).add(ov.y.mul(0.5).add(0.5).mul(VIS))).div(visSize);
      const m = texture(visTex, vuv).level(float(0)).xy;
      const variance = abs(m.y.sub(m.x.mul(m.x)));
      const dd = max(dist.sub(m.x), 0);
      const cheb = variance.div(variance.add(dd.mul(dd)).add(1e-6));
      const vis = select(dist.greaterThan(m.x), max(cheb.mul(cheb).mul(cheb), 0.05), float(1));
      w.mulAssign(vis);
      w.assign(max(w, 1e-6));
      w.assign(select(w.lessThan(0.2), w.mul(w).mul(w).div(0.04), w));
      w.mulAssign(trilin);
      const iuv = vec2(tileX.mul(IRR + 2).add(1).add(octN.x.mul(0.5).add(0.5).mul(IRR)), tileY.mul(IRR + 2).add(1).add(octN.y.mul(0.5).add(0.5).mul(IRR))).div(irrSize);
      const e = texture(irrTex, iuv).level(float(0)).rgb;
      sum.addAssign(e.mul(w));
      wsum.addAssign(w);
    }
    return sum.div(max(wsum, 1e-6)).mul(PI);
  }

  // ------------------------------------------------------------------ passes compute

  private buildPasses(): void {
    const R = this.options.rays;
    const n = this.countsU;
    for (const k of [0, 1]) {
      const srcIrr = texture(this.irr[k]!), srcVis = texture(this.vis[k]!);
      const dstIrr = this.irr[1 - k]!, dstVis = this.vis[1 - k]!;
      const rays = this.rays;

      const trace = Fn(() => {
        const id = int(instanceIndex);
        const probe = id.div(R), r = id.sub(probe.mul(R));
        const nx = int(n.x), ny = int(n.y);
        const px = probe.sub(probe.div(nx).mul(nx));
        const py = probe.div(nx).sub(probe.div(nx).div(ny).mul(ny));
        const pz = probe.div(nx.mul(ny));
        const o = this.originU.add(vec3(float(px), float(py), float(pz)).mul(this.spacingU)).toVar();
        const d = this.rayDir(r).toVar();
        const h = this.traverse(o, d, float(1e30), false);
        const L = vec3(0).toVar(), dist = float(1e4).toVar();
        If(h.tri.greaterThanEqual(0), () => {
          const q = h.tri.mul(4);
          const v0m = this.trisBuf.element(q), e1u = this.trisBuf.element(q.add(1)), e2v = this.trisBuf.element(q.add(2)), uv12 = this.trisBuf.element(q.add(3));
          const mesh = int(v0m.w);
          const mi = this.meshBuf.element(mesh.mul(2));
          const flags = int(mi.w);
          const nG = normalize(cross(e1u.xyz, e2v.xyz)).toVar();
          const back = dot(nG, d).greaterThan(0);
          const dbl = flags.bitAnd(FLAG_DOUBLE).greaterThan(0);
          If(back.and(dbl.not()), () => {
            dist.assign(h.t.mul(-0.2)); // face arrière d'un volume fermé : sonde à l'intérieur
          }).Else(() => {
            const N = select(back, nG.negate(), nG).toVar();
            const w0 = float(1).sub(h.u).sub(h.v);
            const huv = clamp(vec2(e1u.w, e2v.w).mul(w0).add(uv12.xy.mul(h.u)).add(uv12.zw.mul(h.v)), vec2(0), vec2(1));
            const st = vec2(mi.x.add(huv.x.mul(mi.z)), mi.y.add(huv.y.oneMinus().mul(mi.z)));
            const alb = texture(this.albedo.texture, st).level(float(0)).rgb.mul(this.meshBuf.element(mesh.mul(2).add(1)).xyz).toVar();
            If(flags.bitAnd(FLAG_UNLIT).greaterThan(0), () => { L.assign(alb); }).Else(() => {
              const P = o.add(d.mul(h.t)).toVar();
              const nl = max(dot(N, this.sunDirU), 0).toVar();
              const vis = float(0).toVar();
              If(nl.greaterThan(0), () => {
                const sh = this.traverse(P.add(N.mul(2e-3)), this.sunDirU, float(1e30), true);
                vis.assign(select(sh.tri.lessThan(0), float(1), float(0)));
              });
              const Esun = vec3(this.sunColorU).mul(nl.mul(vis));
              const Eind = this.sampleVolume(P, N, d.negate(), srcIrr, srcVis).mul(this.bounceU);
              L.assign(alb.div(PI).mul(Esun.add(Eind)));
            });
            dist.assign(h.t);
          });
        }).Else(() => {
          L.assign(this.equirect(d).mul(this.envIntensityU));
        });
        rays.element(id).assign(vec4(L, dist));
      })().compute(this.probeCount * R, [64]);

      const update = (S: number, dst: StorageTexture, src: T, visibility: boolean): T => {
        const tile = S + 2, B = S + 1;
        const W = this.irrSizeU, Wv = this.visSizeU;
        return Fn(() => {
          const id = int(instanceIndex);
          const Wd = int(visibility ? Wv.x : W.x);
          const x = id.sub(id.div(Wd).mul(Wd)), y = id.div(Wd);
          const tx = x.div(tile), ty = y.div(tile);
          const lx = x.sub(tx.mul(tile)), ly = y.sub(ty.mul(tile));
          // Bord octaédrique : chaque texel de bord reprend la valeur du texel intérieur correspondant.
          const sx = lx.toVar(), sy = ly.toVar();
          const cx = lx.equal(0).or(lx.equal(B)), cy = ly.equal(0).or(ly.equal(B));
          If(cx.and(cy), () => {
            sx.assign(select(lx.equal(0), int(S), int(1))); sy.assign(select(ly.equal(0), int(S), int(1)));
          }).ElseIf(ly.equal(0), () => { sx.assign(int(B).sub(lx)); sy.assign(int(1)); })
            .ElseIf(ly.equal(B), () => { sx.assign(int(B).sub(lx)); sy.assign(int(S)); })
            .ElseIf(lx.equal(0), () => { sx.assign(int(1)); sy.assign(int(B).sub(ly)); })
            .ElseIf(lx.equal(B), () => { sx.assign(int(S)); sy.assign(int(B).sub(ly)); });
          const oct = vec2(float(sx.sub(1)).add(0.5), float(sy.sub(1)).add(0.5)).div(S).mul(2).sub(1);
          const dir = DDGIVolume.octDecode(oct).toVar();
          const probe = tx.add(ty.mul(int(n.x).mul(int(n.y))));
          const acc = vec3(0).toVar(), ws = float(0).toVar();
          Loop(R, ({ i }: { i: T }) => {
            const rd = this.rayDir(i);
            const ray = rays.element(probe.mul(R).add(i));
            const c = max(dot(dir, rd), 0);
            if (visibility) {
              const w = pow(c, 50.0);
              const dd = min(abs(ray.w), this.maxDistU);
              acc.addAssign(vec3(dd, dd.mul(dd), 0).mul(w));
              ws.addAssign(w);
            } else {
              acc.addAssign(ray.xyz.mul(c));
              ws.addAssign(c);
            }
          });
          const fresh = acc.div(max(ws, 1e-4));
          const prev = textureLoad(src.value as Texture, ivec2(tx.mul(tile).add(sx), ty.mul(tile).add(sy))).xyz;
          const outv = mix(fresh, prev, this.hystU);
          textureStore(dst, ivec2(x, y), vec4(outv, 1));
        })().compute((dst.image as { width: number; height: number }).width * (dst.image as { width: number; height: number }).height, [64]);
      };
      this.passes.push({ trace, irr: update(IRR, dstIrr, srcIrr, false), vis: update(VIS, dstVis, srcVis, true) });
    }
  }

  /**
   * Une frame de GI : tracé + mise à jour + bascule ping-pong. Le soleil et l'environnement sont lus sur la scène.
   * `iterations` > 1 sert à converger d'un coup (tests, changement de scène).
   */
  private lightSig: number[] = [];
  private age = 0;
  private sinceInvalidation = 0;

  update(scene: Scene, sun: DirectionalLight | null, iterations = 1): void {
    if (!this.enabled || !this.bvh) return;
    const env = (scene.environment as Texture | null) ?? null;
    if (env !== this.envSource) this.bakeEnv(env);
    this.envIntensityU.value = env ? scene.environmentIntensity : 0;
    if (sun) {
      sun.updateMatrixWorld(); sun.target.updateMatrixWorld();
      this.sunDirU.value.setFromMatrixPosition(sun.matrixWorld).sub(new Vector3().setFromMatrixPosition(sun.target.matrixWorld)).normalize();
      this.sunColorU.value.copy(sun.color).multiplyScalar(sun.visible ? sun.intensity : 0);
    } else this.sunColorU.value.setRGB(0, 0, 0);
    if (this.passes.length === 0) this.buildPasses();
    // Hystérésis en rampe : h_n = min(h, n/(n+1)) = moyenne exacte tant que n < 1/(1−h), puis lissage exponentiel.
    // Sans rampe, la toute première frame (un seul tirage) pèse encore h^59 ≈ 17 % après 60 frames.
    // Éclairage changé (soleil, environnement) : l'âge retombe à 3, sinon l'ancien éclairage persiste ~1/(1−h)
    // frames (33 à h = 0,97). [heuristique, cf. DDGI §5 « adaptive hysteresis »]
    const d = this.sunDirU.value, c = this.sunColorU.value;
    const sig = [d.x, d.y, d.z, c.r, c.g, c.b, this.envIntensityU.value];
    if (this.lightSig.length && sig.some((v, k) => Math.abs(v - this.lightSig[k]!) > 1e-4 * (1 + Math.abs(v)))) { this.age = Math.min(this.age, 3); this.sinceInvalidation = 0; }
    this.lightSig = sig;
    for (let it = 0; it < iterations; it++) {
      randomRotation(this.rotU.value);
      if (this.frame === 0) { this.age = 0; this.sinceInvalidation = 0; }
      this.hystU.value = Math.min(this.options.hysteresis, this.age / (this.age + 1));
      this.age++; this.sinceInvalidation++;
      const p = this.passes[this.cur]!;
      this.renderer.compute(p.trace);
      this.renderer.compute(p.irr);
      this.renderer.compute(p.vis);
      this.cur = 1 - this.cur;
      this.irrRead.value = this.irr[this.cur];
      this.visRead.value = this.vis[this.cur];
      this.frame++;
    }
  }

  /** Irradiance GI au fragment courant (espace monde). */
  irradianceNode(): T {
    return this.sampleVolume(positionWorld, normalize(normalWorld), normalize(cameraPosition.sub(positionWorld)), this.irrRead, this.visRead);
  }

  /** Branche le volume sur un matériau standard/physique : l'irradiance IBL diffuse est remplacée par la GI. */
  applyTo(material: NodeMaterial): void {
    const gi = this;
    const proto = Object.getPrototypeOf(material) as { setupEnvironment(this: NodeMaterial, b: unknown): EnvironmentNode | null };
    (material as unknown as { setupEnvironment(b: unknown): unknown }).setupEnvironment = function (this: NodeMaterial, builder: unknown) {
      const e = proto.setupEnvironment.call(this, builder);
      return new GIEnvironmentNode(e ? e.envNode : null, gi);
    };
    const key = material.customProgramCacheKey.bind(material);
    material.customProgramCacheKey = () => `${key()}|ddgi`;
    material.needsUpdate = true;
  }

  /** Lecture CPU de l'atlas d'irradiance courant (tests). Retourne E (× π) d'une sonde dans la direction donnée. */
  async readProbe(index: number, dir: Vector3): Promise<[number, number, number]> {
    const n = this.counts, tilesX = n.x * n.y;
    const tx = index % tilesX, ty = Math.floor(index / tilesX);
    const l1 = Math.abs(dir.x) + Math.abs(dir.y) + Math.abs(dir.z);
    let ox = dir.x / l1, oy = dir.y / l1;
    if (dir.z < 0) { const a = (1 - Math.abs(oy)) * (ox >= 0 ? 1 : -1), b = (1 - Math.abs(ox)) * (oy >= 0 ? 1 : -1); ox = a; oy = b; }
    const px = Math.min(IRR - 1, Math.floor((ox * 0.5 + 0.5) * IRR)) + 1 + tx * (IRR + 2);
    const py = Math.min(IRR - 1, Math.floor((oy * 0.5 + 0.5) * IRR)) + 1 + ty * (IRR + 2);
    const tex = this.irr[this.cur]!;
    const buf = await (this.renderer as unknown as { backend: { copyTextureToBuffer(t: Texture, x: number, y: number, w: number, h: number): Promise<ArrayBufferView> } })
      .backend.copyTextureToBuffer(tex, px, py, 1, 1);
    const half = new Uint16Array(buf.buffer, buf.byteOffset, 4);
    const f = (h: number) => { const s = h >> 15, e = (h >> 10) & 31, m = h & 1023; return (s ? -1 : 1) * (e === 0 ? m / 1024 * 2 ** -14 : e === 31 ? Infinity : (1 + m / 1024) * 2 ** (e - 15)); };
    return [f(half[0]!) * Math.PI, f(half[1]!) * Math.PI, f(half[2]!) * Math.PI];
  }

  get stats(): { probes: number; rays: number; tris: number; nodes: number; counts: [number, number, number] } {
    return { probes: this.probeCount, rays: this.probeCount * this.options.rays, tris: this.bvh?.triCount ?? 0, nodes: this.bvh?.nodeCount ?? 0, counts: [this.counts.x, this.counts.y, this.counts.z] };
  }

  /** Textures exposées pour les vignettes de debug. */
  get textures(): { irradiance: Texture; visibility: Texture; albedo: Texture; env: Texture } {
    return { irradiance: this.irr[this.cur]!, visibility: this.vis[this.cur]!, albedo: this.albedo.texture, env: this.env.texture };
  }

  dispose(): void {
    for (const t of [...this.irr, ...this.vis]) t.dispose();
    this.albedo.dispose(); this.env.dispose(); this.envMat.dispose();
  }
}

/** Environnement dont l'irradiance diffuse est remplacée par celle du volume (radiance spéculaire conservée, occultée). */
class GIEnvironmentNode extends EnvironmentNode {
  constructor(envNode: unknown, readonly gi: DDGIVolume) { super(envNode as never); }
  override setup(builder: T): T {
    const ctx = builder.context;
    // r188 (three #35570) : l'environnement rejoint `irradiance` avec les autres sources ; r187 le tient à part.
    const separate = ctx.iblIrradiance !== undefined;
    const before = separate ? null : ctx.irradiance.toVar();
    if (this.envNode) super.setup(builder);
    const E = (this.gi as unknown as { irradianceNode(): T }).irradianceNode().toVar();
    const env = separate ? ctx.iblIrradiance : ctx.irradiance.sub(before).toVar();
    const lum = (c: T) => dot(c, vec3(0.2126, 0.7152, 0.0722));
    const occ = clamp(lum(E).div(max(lum(env), 1e-4)), 0, 1);
    // select et non mix : GI coupée, l'atlas peut contenir n'importe quoi (NaN × 0 = NaN avec mix).
    const on = this.gi.enabledU.greaterThan(0.5);
    ctx.radiance.mulAssign(select(on.and(this.gi.specOccU.greaterThan(0.5)), occ, float(1)));
    if (separate) ctx.iblIrradiance.assign(select(on, E, env));
    else ctx.irradiance.assign(before.add(select(on, E, env)));
    return null;
  }
}

