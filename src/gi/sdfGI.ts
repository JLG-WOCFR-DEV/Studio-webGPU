// Étage `sdfgi` : lumière indirecte diffuse (et occlusion ambiante facultative) par un volume de sondes tracées dans une
// SDF, en compute WGSL sur le GPUDevice du WebGPURenderer (renderer.backend.device). Portage des passes de Fast-SDF-AO
// (wrong-nebula, prototype du 28 nov. 2026, proto-render-2026-11-28/BILAN.md) ; détails des passes : sdfGI.wgsl.ts.
//
// Ce qui change par rapport au prototype (moteur autonome, son device, son G-buffer, Z-up) :
//   - même device que three : les passes sont soumises avant la passe de scène, sur la même file ; l'atlas des sondes est
//     une Storage3DTexture de three, écrite par notre compute et lue par les matériaux comme une texture ordinaire ;
//   - Y-up, distance non signée (surfaces ouvertes du Studio), lumières de la scène ;
//   - sondes fixes dans le monde (une par voxel), pas de traçage par pixel : rien n'est retracé en orbite, et une fois
//     convergé (`targetFrames` frames) l'étage ne lance plus aucun calcul ;
//   - injection : contexte `getGI` de three r188 (OcclusionAwareIrradianceNode), qui AJOUTE l'irradiance à l'indirect
//     diffus des matériaux (× couleur diffuse / π) sans la multiplier par l'AO. Le direct, le spéculaire, les caustiques,
//     le verre (GlassMaterial, transmission, transparent) n'en reçoivent rien.
//
// Objets mobiles (bouteille manipulée, plateau tournant) : SDF statique de la scène + SDF de l'objet dans son repère
// local, cuite une fois et suivie par sa matrice (rigide). Aucun recalcul de SDF pendant une orbite, une rotation ou une
// manipulation : seules les sondes sont retracées (mélange temporel) tant que l'objet bouge, puis l'étage se rendort.
// Le socle qui tourne avec le plateau est un cylindre : une rotation autour de son axe ne change pas sa SDF (ignorée).
// Tout autre déplacement d'un objet du décor relance une cuisson complète, 400 ms après le dernier mouvement.
//
// Limites (voir aussi le rapport) : albédo par matériau (couleur × moyenne de la carte), pas les graphes procéduraux ;
// l'IBL n'est pas réinjectée (comme la lightmap) ; l'objet mobile éclaire sans ombre portée sur lui-même ; les rendus hors
// passe de scène (capture du décor vu à travers le verre, reflets de scène) ne reçoivent pas l'étage.
import {
  Box3, Color, HalfFloatType, Matrix3, Matrix4, Mesh, NearestFilter, RGBAFormat, SRGBColorSpace, Storage3DTexture, Vector3,
  type BufferGeometry, type Material, type Node, type Object3D, type Scene, type Texture, type WebGPURenderer,
} from 'three/webgpu';
import { Fn, abs, clamp, float, floor, ivec3, max, min, normalWorld, positionWorld, renderGroup, smoothstep, texture3D, uniform, vec3, vec4 } from 'three/tsl';
import { buildBVH, randomRotation } from './bvh.js';
import {
  BAKE_DIST_WGSL, BAKE_OBJ_WGSL, BAKE_SURF_WGSL, BAKE_U_BYTES, CLEAR_ATLAS_WGSL, DIRECT_WGSL, INJECT_WGSL, MAX_LIGHTS, TRACE_WGSL, U_BYTES,
} from './sdfGI.wgsl.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
type T = any;

export interface SdfGIOptions {
  /** Région utile (monde) : le cyclorama s'étend sur 60 m, la grille reste autour du produit (comme la lightmap). */
  region?: Box3;
  /** Pas visé des sondes (m). 0,1 : 80 × 56 × 80 sondes sur la région par défaut. */
  cell?: number;
  /** Plafond du nombre de sondes. */
  maxProbes?: number;
}

export interface SdfGIStats {
  state: 'attente' | 'cuisson' | 'convergence' | 'convergé' | 'mouvement' | 'erreur';
  error: string;
  /** Cuisson complète (CPU + GPU, ms) et ses parts. */
  bakeMs: number; cpuMs: number; gpuMs: number;
  bakes: number;
  probes: number; dims: [number, number, number]; sdfDims: [number, number, number]; objDims: [number, number, number];
  cell: number;
  staticTris: number; objectTris: number; meshes: number; lights: number;
  /** Mémoire GPU de l'étage (Mo). */
  memoryMB: number;
  /** Frames tracées depuis la dernière remise à zéro, et frames tracées au total. */
  frames: number; tracedFrames: number;
}

interface MeshEntry { mesh: Mesh; matrix: Float32Array; albedo: string }
interface LightRecord { data: Float32Array; count: number }

const REGION = new Box3(new Vector3(-4, -0.4, -4), new Vector3(4, 5, 4));
const STATIC_CLIP = 1.0;
const MAX_TRIS_PER_MESH = 40_000;
/** Seuil des voxels de surface, en pas de sonde (≥ ½ diagonale : tout point de surface a un voxel marqué à côté). */
const SURF_THRESHOLD = 0.9;

type Layout = Array<'uniform' | 'storage' | 'rstorage' | 'tex3d' | 'sampler' | 'w3d16f' | 'w3d8'>;

function createLayout(device: GPUDevice, kinds: Layout): GPUBindGroupLayout {
  return device.createBindGroupLayout({
    entries: kinds.map((k, binding): GPUBindGroupLayoutEntry => {
      const visibility = GPUShaderStage.COMPUTE;
      switch (k) {
        case 'uniform': return { binding, visibility, buffer: { type: 'uniform' } };
        case 'storage': return { binding, visibility, buffer: { type: 'storage' } };
        case 'rstorage': return { binding, visibility, buffer: { type: 'read-only-storage' } };
        case 'tex3d': return { binding, visibility, texture: { sampleType: 'float', viewDimension: '3d' } };
        case 'sampler': return { binding, visibility, sampler: { type: 'filtering' } };
        case 'w3d16f': return { binding, visibility, storageTexture: { access: 'write-only', format: 'rgba16float', viewDimension: '3d' } };
        case 'w3d8': return { binding, visibility, storageTexture: { access: 'write-only', format: 'rgba8unorm', viewDimension: '3d' } };
      }
    }),
  });
}

/** Moyenne linéaire d'une carte de couleur (8 × 8 pixels), mise en cache ; null si l'image n'est pas lisible. */
const mapAverages = new Map<string, [number, number, number] | null>();
function averageMap(tex: Texture | null | undefined): [number, number, number] | null {
  if (!tex) return null;
  const key = `${tex.uuid}:${tex.version}`;
  if (mapAverages.has(key)) return mapAverages.get(key)!;
  let out: [number, number, number] | null = null;
  try {
    const img = tex.image as T;
    let px: Uint8ClampedArray | null = null;
    if (img && typeof img.width === 'number' && (typeof ImageBitmap !== 'undefined' && img instanceof ImageBitmap
      || typeof HTMLImageElement !== 'undefined' && img instanceof HTMLImageElement
      || typeof HTMLCanvasElement !== 'undefined' && img instanceof HTMLCanvasElement
      || typeof OffscreenCanvas !== 'undefined' && img instanceof OffscreenCanvas)) {
      const c = new OffscreenCanvas(8, 8), g = c.getContext('2d')!;
      g.drawImage(img, 0, 0, 8, 8);
      px = g.getImageData(0, 0, 8, 8).data;
    } else if (img?.data && img.width && img.height && img.data.length >= img.width * img.height * 4 && img.data instanceof Uint8Array) {
      px = new Uint8ClampedArray(64 * 4);
      for (let k = 0; k < 64; k++) {
        const x = Math.floor(((k % 8) + 0.5) / 8 * img.width), y = Math.floor((Math.floor(k / 8) + 0.5) / 8 * img.height);
        px.set(img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4), k * 4);
      }
    }
    if (px) {
      const srgb = tex.colorSpace === SRGBColorSpace, acc = [0, 0, 0];
      const lin = (v: number): number => { const c = v / 255; return srgb ? (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4) : c; };
      for (let k = 0; k < 64; k++) for (let c = 0; c < 3; c++) acc[c]! += lin(px[k * 4 + c]!);
      out = [acc[0]! / 64, acc[1]! / 64, acc[2]! / 64];
    }
  } catch { out = null; }
  mapAverages.set(key, out);
  return out;
}

/** Couleur diffuse (linéaire) et émission d'un matériau, telles que le volume les voit. */
function materialColors(m: Material): { albedo: [number, number, number]; emissive: [number, number, number] } {
  const mm = m as T;
  const c: Color = mm.color?.isColor ? mm.color : new Color(0.7, 0.7, 0.7);
  const metal = typeof mm.metalness === 'number' ? mm.metalness : 0;
  const avg = averageMap(mm.map) ?? [1, 1, 1];
  const k = Math.max(0, 1 - metal);
  const albedo: [number, number, number] = [Math.min(0.95, c.r * avg[0] * k), Math.min(0.95, c.g * avg[1] * k), Math.min(0.95, c.b * avg[2] * k)];
  const e: Color | undefined = mm.emissive?.isColor ? mm.emissive : undefined;
  const ei = typeof mm.emissiveIntensity === 'number' ? mm.emissiveIntensity : 1;
  const eavg = averageMap(mm.emissiveMap) ?? [1, 1, 1];
  const emissive: [number, number, number] = e ? [e.r * ei * eavg[0], e.g * ei * eavg[1], e.b * ei * eavg[2]] : [0, 0, 0];
  return { albedo, emissive };
}

/** Matériau qui ne reçoit pas l'étage (verre, transparence) : même règle à l'injection et au recensement. */
export function sdfGIExcluded(material: Material): boolean {
  const m = material as T;
  return m.transparent === true || m.isGlassMaterial === true || m.type === 'GlassMaterial' || (m.transmission ?? 0) > 0 || !!m.userData?.noSdfGI;
}

/** Surface opaque éclairée, vue par le volume. */
function isReceiver(o: Object3D): o is Mesh {
  const mesh = o as T;
  if (!mesh.isMesh || mesh.isInstancedMesh || mesh.isSkinnedMesh || mesh.isBatchedMesh || o.userData.noSdfGI) return false;
  const m = mesh.material as T;
  if (!m || Array.isArray(m) || m.visible === false || m.colorWrite === false || m.wireframe) return false;
  if (m.lights !== true || sdfGIExcluded(m)) return false;
  const g = mesh.geometry as BufferGeometry;
  return !!g?.attributes?.position && (g.index ? g.index.count : g.attributes.position.count) >= 3;
}

/** Géométries qu'une rotation autour de leur axe Y local ne change pas (socle du plateau tournant). */
function isAxisSymmetric(g: BufferGeometry): boolean {
  return g.type === 'CylinderGeometry' || g.type === 'LatheGeometry' || g.type === 'SphereGeometry';
}

/** Vrai si `next` = `prev` × rotation autour de l'axe Y local (translation et autres axes inchangés). */
function onlyAxisRotation(prev: Float32Array, next: ArrayLike<number>): boolean {
  const a = new Matrix4().fromArray(prev), b = new Matrix4().fromArray(next);
  const r = a.clone().invert().multiply(b).elements;
  const tol = 1e-4;
  // Colonne Y inchangée, translation nulle, rotation dans le plan XZ.
  return Math.abs(r[4]!) < tol && Math.abs(r[5]! - 1) < tol && Math.abs(r[6]!) < tol
    && Math.abs(r[1]!) < tol && Math.abs(r[9]!) < tol
    && Math.abs(r[12]!) < tol && Math.abs(r[13]!) < tol && Math.abs(r[14]!) < tol
    && Math.abs(r[0]! * r[0]! + r[2]! * r[2]! - 1) < 1e-3;
}

function triCount(g: BufferGeometry): number {
  const n = (g.index ? g.index.count : g.attributes.position!.count) - (g.drawRange.start ?? 0);
  const range = g.drawRange;
  return Math.max(0, Math.floor(Math.min(n, range.count === Infinity ? n : range.count) / 3));
}

/** Triangles des meshes dans un repère (`toSpace(mesh)`), filtrés par une boîte (null : tous). */
function gather(meshes: readonly Mesh[], toSpace: (m: Mesh) => Matrix4, box: Box3 | null): { pos: Float32Array; uv: Float32Array; mesh: Uint32Array } {
  const pos: number[] = [], ids: number[] = [];
  const v = [new Vector3(), new Vector3(), new Vector3()], tb = new Box3();
  meshes.forEach((m, id) => {
    const M = toSpace(m), g = m.geometry, p = g.attributes.position!, idx = g.index;
    const start = g.drawRange.start ?? 0;
    const n = triCount(g);
    // Maillages denses (scans, capsule de 128 k triangles) : un triangle sur `stride`. Les triangles gardés sont plus
    // proches entre eux qu'un pas de grille, la distance à la surface n'en souffre pas, et le BVH (CPU) se construit vite.
    const stride = Math.max(1, Math.ceil(n / MAX_TRIS_PER_MESH));
    for (let k = 0; k < n; k += stride) {
      for (let c = 0; c < 3; c++) {
        const j = start + k * 3 + c;
        const i = idx ? idx.getX(j) : j;
        v[c]!.fromBufferAttribute(p, i).applyMatrix4(M);
      }
      if (box) { tb.makeEmpty(); tb.expandByPoint(v[0]!).expandByPoint(v[1]!).expandByPoint(v[2]!); if (!tb.intersectsBox(box)) continue; }
      pos.push(v[0]!.x, v[0]!.y, v[0]!.z, v[1]!.x, v[1]!.y, v[1]!.z, v[2]!.x, v[2]!.y, v[2]!.z);
      ids.push(id);
    }
  });
  return { pos: new Float32Array(pos), uv: new Float32Array(ids.length * 6), mesh: new Uint32Array(ids) };
}

export class SdfGI {
  /** Intensité de la lumière indirecte ajoutée (1 : physique). */
  readonly intensity = uniform(1).setGroup(renderGroup);
  /** Part de l'occlusion ambiante SDF appliquée à l'ambiant (0 : sans AO). */
  readonly aoStrength = uniform(0).setGroup(renderGroup);
  /** Racines des objets mobiles (bouteille, fruits, objet du plateau) : SDF locale suivie par leur matrice. */
  dynamicRoots: Object3D[] = [];
  /** Rayons par sonde et par frame, frames avant de s'arrêter, gain des rebonds, rayon de l'AO (m). */
  raysPerFrame = 16;
  targetFrames = 64;
  bounceGain = 1;
  aoRadius = 0.6;
  /** Boîtes à lumière (RectAreaLight) injectées. Faux : mêmes sources que la lightmap (soleil et projecteurs seuls). */
  includeRectLights = true;
  /** Frames tracées d'un coup à la cuisson. */
  bakeFrames = 16;
  enabled = true;
  readonly stats: SdfGIStats = {
    state: 'attente', error: '', bakeMs: 0, cpuMs: 0, gpuMs: 0, bakes: 0, probes: 0, dims: [0, 0, 0], sdfDims: [0, 0, 0], objDims: [0, 0, 0],
    cell: 0, staticTris: 0, objectTris: 0, meshes: 0, lights: 0, memoryMB: 0, frames: 0, tracedFrames: 0,
  };

  private readonly device: GPUDevice;
  private readonly region: Box3;
  private readonly bmin = new Vector3();
  private readonly bsize = new Vector3();
  private cell = 0.1;
  private dims: [number, number, number] = [1, 1, 1];
  private sdfDims: [number, number, number] = [1, 1, 1];
  private readonly atlas: Storage3DTexture;
  private readonly bminU = uniform(new Vector3()).setGroup(renderGroup);
  private readonly bsizeU = uniform(new Vector3(1, 1, 1)).setGroup(renderGroup);
  private readonly dimsU = uniform(new Vector3(1, 1, 1)).setGroup(renderGroup);
  private readonly cellU = uniform(0.1).setGroup(renderGroup);
  /** 0 tant qu'aucune cuisson n'a abouti (l'atlas est vide de toute façon). */
  private readonly readyU = uniform(0).setGroup(renderGroup);
  /** Diagnostic : irradiance constante ajoutée (vérifie l'injection `getGI` indépendamment des sondes). */
  readonly debugU = uniform(new Vector3()).setGroup(renderGroup);
  private atlasGPU: GPUTexture | null = null;
  private gi: Node | null = null;
  private ao: Node | null = null;

  // GPU
  private readonly sampler: GPUSampler;
  private readonly uBuf: GPUBuffer;
  private readonly uData = new ArrayBuffer(U_BYTES);
  private layouts!: Record<'bakeDist' | 'bakeObj' | 'bakeSurf' | 'direct' | 'inject' | 'trace' | 'clear', GPUBindGroupLayout>;
  private pipes!: Record<'bakeDist' | 'bakeObj' | 'bakeSurf' | 'direct' | 'inject' | 'trace' | 'clear', GPUComputePipeline>;
  private sdfTex: GPUTexture | null = null;
  private objSdfTex: GPUTexture | null = null;
  private objAlbTex: GPUTexture | null = null;
  private surfBuf: GPUBuffer | null = null;
  private directBuf: GPUBuffer | null = null;
  private shBuf: GPUBuffer | null = null;
  private radBuf: GPUBuffer | null = null;
  private groups: { direct: GPUBindGroup; inject: GPUBindGroup; trace: GPUBindGroup; clear: GPUBindGroup } | null = null;

  // Scène
  private statics: MeshEntry[] = [];
  private objectRoot: Object3D | null = null;
  private objectMeshes: MeshEntry[] = [];
  private readonly objMin = new Vector3();
  private readonly objSize = new Vector3(1, 1, 1);
  private objPad = 0;
  private objCell = 0.01;
  private objDims: [number, number, number] = [1, 1, 1];
  private readonly objMatrix = new Matrix4();
  private lights: LightRecord = { data: new Float32Array(MAX_LIGHTS * 16), count: 0 };
  private frames = 0;
  private baking: Promise<void> | null = null;
  private baked = false;
  private dueAt = -1;
  private lightsDirty = true;
  private objectMoved = false;
  private sceneCheck = 0;
  private sceneSignature = '';
  private readonly rot = new Matrix3();
  private disposed = false;

  constructor(private readonly renderer: WebGPURenderer, private readonly scene: Scene, opts: SdfGIOptions = {}) {
    const device = (renderer.backend as unknown as { device?: GPUDevice }).device;
    if (!device) throw new Error('sdfgi : WebGPU requis (renderer.backend.device absent).');
    this.device = device;
    this.region = (opts.region ?? REGION).clone();
    // Grille des sondes fixée à la construction (les matériaux en dépendent) ; la cuisson la recentre sur le décor.
    const size = this.region.getSize(new Vector3());
    const maxProbes = opts.maxProbes ?? 400_000;
    this.cell = Math.max(opts.cell ?? 0.1, Math.cbrt((size.x * size.y * size.z) / maxProbes));
    this.dims = [Math.min(128, Math.ceil(size.x / this.cell)), Math.min(128, Math.ceil(size.y / this.cell)), Math.min(128, Math.ceil(size.z / this.cell))];
    this.sdfDims = [Math.min(256, this.dims[0] * 2), Math.min(256, this.dims[1] * 2), Math.min(256, this.dims[2] * 2)];
    this.atlas = new Storage3DTexture(this.dims[0], this.dims[1], this.dims[2] * 4);
    this.atlas.type = HalfFloatType;
    this.atlas.format = RGBAFormat;
    this.atlas.name = 'sdfgi-atlas';
    this.atlas.generateMipmaps = false;
    // Filtres « nearest » : three ne lie alors aucun sampler à l'atlas (WGSLNodeBuilder._needsSampler), lu par textureLoad.
    this.atlas.minFilter = NearestFilter;
    this.atlas.magFilter = NearestFilter;
    this.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge', addressModeW: 'clamp-to-edge' });
    this.uBuf = device.createBuffer({ size: U_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, label: 'sdfgi-u' });
    this.initPipelines();
    this.stats.probes = this.dims[0] * this.dims[1] * this.dims[2];
    this.stats.dims = [...this.dims]; this.stats.sdfDims = [...this.sdfDims]; this.stats.cell = this.cell;
  }

  private initPipelines(): void {
    const d = this.device;
    this.layouts = {
      bakeDist: createLayout(d, ['uniform', 'rstorage', 'rstorage', 'rstorage', 'storage']),
      bakeObj: createLayout(d, ['uniform', 'rstorage', 'rstorage', 'rstorage', 'storage', 'w3d8']),
      bakeSurf: createLayout(d, ['uniform', 'rstorage', 'rstorage', 'rstorage', 'storage']),
      direct: createLayout(d, ['uniform', 'tex3d', 'sampler', 'tex3d', 'tex3d', 'rstorage', 'storage']),
      inject: createLayout(d, ['uniform', 'rstorage', 'rstorage', 'rstorage', 'storage']),
      trace: createLayout(d, ['uniform', 'tex3d', 'sampler', 'tex3d', 'tex3d', 'rstorage', 'rstorage', 'storage', 'w3d16f']),
      clear: createLayout(d, ['uniform', 'w3d16f']),
    };
    const make = (key: keyof SdfGI['layouts'], code: string): GPUComputePipeline => d.createComputePipeline({
      label: `sdfgi-${key}`, layout: d.createPipelineLayout({ bindGroupLayouts: [this.layouts[key]] }),
      compute: { module: d.createShaderModule({ code, label: `sdfgi-${key}` }), entryPoint: 'main' },
    });
    this.pipes = {
      bakeDist: make('bakeDist', BAKE_DIST_WGSL), bakeObj: make('bakeObj', BAKE_OBJ_WGSL), bakeSurf: make('bakeSurf', BAKE_SURF_WGSL),
      direct: make('direct', DIRECT_WGSL), inject: make('inject', INJECT_WGSL), trace: make('trace', TRACE_WGSL), clear: make('clear', CLEAR_ATLAS_WGSL),
    };
  }

  // ------------------------------------------------------------------ matériaux

  /** Irradiance indirecte (E, vec3) au point ombré : à ajouter par le contexte `getGI`. */
  giNode(): Node {
    if (this.gi) return this.gi;
    this.buildNodes();
    return this.gi!;
  }

  /** Occlusion ambiante SDF (float, 1 = dégagé) pondérée par `aoStrength`. */
  aoNode(): Node {
    if (this.ao) return this.ao;
    this.buildNodes();
    return this.ao!;
  }

  private buildNodes(): void {
    const atlas = texture3D(this.atlas as unknown as Texture) as T;
    const sample = Fn(() => {
      const n = (normalWorld as T).normalize().toVar();
      // Décalage le long de la normale de la norme L1 de n en pas de sonde : les 8 sondes interpolées sont toutes devant
      // le plan tangent (aucune sonde derrière une paroi plane), d'où ni fuite ni assombrissement par l'intérieur des objets.
      const off = (this.cellU as T).mul((abs(n.x) as T).add(abs(n.y)).add(abs(n.z))).mul(1.02);
      const g = (positionWorld as T).add(n.mul(off)).sub(this.bminU).div(this.bsizeU).toVar();
      // Fondu aux bords du volume (et à zéro en dehors).
      const edge = min(min(min(g.x, g.y), g.z), min(min((float(1) as T).sub(g.x), (float(1) as T).sub(g.y)), (float(1) as T).sub(g.z)));
      const fade = (smoothstep(0, (float(3) as T).div(this.dimsU.x), edge) as T).mul(this.readyU);
      // Interpolation trilinéaire à la main par textureLoad : aucun sampler. Les fruits sont déjà à 16 samplers par étage
      // (limite D3D12) ; l'atlas ne compte que comme texture échantillonnée (24 demandées par la page).
      const dims = this.dimsU as T;
      const gv = (g.mul(dims) as T).sub(0.5).toVar();
      const base = floor(gv).toVar();
      const f = gv.sub(base).toVar();
      const hi = dims.sub(1);
      const nz = dims.z;
      const acc = [vec4(0).toVar(), vec4(0).toVar(), vec4(0).toVar(), vec4(0).toVar()] as T[];
      for (let k = 0; k < 8; k++) {
        const o = [k & 1, (k >> 1) & 1, k >> 2] as const;
        const c = clamp(base.add(vec3(o[0], o[1], o[2])), vec3(0), hi).toVar();
        const w = (o[0] ? f.x : (float(1) as T).sub(f.x)).mul(o[1] ? f.y : (float(1) as T).sub(f.y)).mul(o[2] ? f.z : (float(1) as T).sub(f.z));
        for (let sl = 0; sl < 4; sl++) {
          const coord = (ivec3 as T)(c.x, c.y, sl ? c.z.add(nz.mul(sl)) : c.z);
          acc[sl]!.addAssign(atlas.load(coord).mul(w));
        }
      }
      const [c0, c1, c2, c3] = acc as [T, T, T, T];
      const e = vec3(
        c0.r.mul(0.886227).add(c1.xyz.dot(n).mul(1.023328)),
        c0.g.mul(0.886227).add(c2.xyz.dot(n).mul(1.023328)),
        c0.b.mul(0.886227).add(c3.xyz.dot(n).mul(1.023328)));
      const vis = c0.a.mul(0.886227).add(vec3(c1.a, c2.a, c3.a).dot(n).mul(1.023328)).div(Math.PI);
      return vec4((max(e, vec3(0)) as T).mul(fade), (clamp(vis, 0, 1) as T).sub(1).mul(fade).add(1));
    });
    const s = sample().toVar('sdfgiSample') as T;
    this.gi = s.xyz.mul(this.intensity).add(this.debugU) as Node;
    this.ao = (float(1) as T).sub((float(1) as T).sub(s.w).mul(this.aoStrength)) as Node;
  }

  // ------------------------------------------------------------------ cycle

  /** Relance la cuisson complète (SDF, surfaces, sondes) à la prochaine frame. */
  rebake(): void { this.dueAt = 0; }

  get ready(): boolean { return this.baked; }

  /**
   * À appeler à chaque frame avant la passe de scène. Ne soumet rien une fois convergé et immobile. Une cuisson en cours
   * garde l'atlas précédent jusqu'à son remplacement (pas d'image noire pendant un recalcul).
   */
  update(): void {
    if (this.disposed || !this.enabled) return;
    if (this.baking) return;
    const now = performance.now();
    if (!this.baked && this.dueAt < 0 && this.stats.state !== 'erreur') this.dueAt = 0;
    // Recensement périodique du décor (objets ajoutés, retirés, déplacés, couleurs changées).
    if (this.baked && ++this.sceneCheck % 20 === 0) {
      const sig = this.signature();
      if (sig !== this.sceneSignature) { this.sceneSignature = sig; this.dueAt = now + 400; }
    }
    if (this.baked) this.checkStatics(now);
    if (this.dueAt >= 0 && now >= this.dueAt) { this.dueAt = -1; this.baking = this.bake().finally(() => { this.baking = null; }); return; }
    if (!this.baked) return;
    this.checkLights();
    this.checkObject();
    const tracing = this.frames < this.targetFrames || this.lightsDirty || this.objectMoved;
    if (!tracing) { this.stats.state = this.dueAt >= 0 ? 'mouvement' : 'convergé'; return; }
    const enc = this.device.createCommandEncoder({ label: 'sdfgi-frame' });
    this.encodeFrame(enc, this.lightsDirty || this.objectMoved);
    this.device.queue.submit([enc.finish()]);
    this.stats.state = this.objectMoved ? 'mouvement' : 'convergence';
    this.lightsDirty = false;
    this.objectMoved = false;
  }

  /** Une frame de sondes : uniforms, (direct), injection, traçage. */
  private encodeFrame(enc: GPUCommandEncoder, withDirect: boolean): void {
    randomRotation(this.rot);
    this.writeUniforms(1 / (this.frames + 1));
    const [nx, ny, nz] = this.dims, wg = [Math.ceil(nx / 4), Math.ceil(ny / 4), Math.ceil(nz / 4)] as const;
    const pass = enc.beginComputePass({ label: 'sdfgi' });
    if (withDirect) { pass.setPipeline(this.pipes.direct); pass.setBindGroup(0, this.groups!.direct); pass.dispatchWorkgroups(...wg); }
    pass.setPipeline(this.pipes.inject); pass.setBindGroup(0, this.groups!.inject); pass.dispatchWorkgroups(...wg);
    pass.setPipeline(this.pipes.trace); pass.setBindGroup(0, this.groups!.trace); pass.dispatchWorkgroups(...wg);
    pass.end();
    this.frames++;
    this.stats.frames = this.frames;
    this.stats.tracedFrames++;
  }

  /**
   * Mesure : `n` frames de sondes (direct compris si `withDirect`), temps GPU moyen par frame (ms, attente de la file).
   * Les sondes continuent de converger pendant la mesure.
   */
  async measure(n = 32, withDirect = false): Promise<number> {
    if (!this.baked) return NaN;
    await this.device.queue.onSubmittedWorkDone();
    const t0 = performance.now();
    for (let i = 0; i < n; i++) {
      const enc = this.device.createCommandEncoder();
      this.encodeFrame(enc, withDirect);
      this.device.queue.submit([enc.finish()]);
    }
    await this.device.queue.onSubmittedWorkDone();
    return (performance.now() - t0) / n;
  }

  /** Diagnostic : relit les volumes (voxels de surface, direct, sondes actives) et en donne des statistiques. */
  async debugStats(): Promise<Record<string, number>> {
    if (!this.surfBuf || !this.directBuf || !this.shBuf) return {};
    const d = this.device;
    const read = async (src: GPUBuffer): Promise<Float32Array> => {
      const dst = d.createBuffer({ size: src.size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const e = d.createCommandEncoder(); e.copyBufferToBuffer(src, 0, dst, 0, src.size); d.queue.submit([e.finish()]);
      await dst.mapAsync(GPUMapMode.READ);
      const out = new Float32Array(dst.getMappedRange().slice(0)); dst.unmap(); dst.destroy();
      return out;
    };
    const [surf, direct, sh] = await Promise.all([read(this.surfBuf), read(this.directBuf), read(this.shBuf)]);
    const N = this.dims[0] * this.dims[1] * this.dims[2];
    let nSurf = 0, dirMax = 0, dirSum = 0, shMax = 0, shSum = 0, nActive = 0, albSum = 0;
    for (let i = 0; i < N; i++) {
      if (surf[i * 12 + 3]! > 0.5) { nSurf++; albSum += surf[i * 12]!; const v = direct[i * 4]!; dirMax = Math.max(dirMax, v); dirSum += v; }
      const l0 = sh[i * 16]!;
      if (l0 !== 0) { nActive++; shMax = Math.max(shMax, l0); shSum += l0; }
    }
    const atlasNow = (this.renderer.backend as unknown as { get(o: unknown): { texture?: GPUTexture } }).get(this.atlas).texture;
    return { atlasSame: atlasNow === this.atlasGPU ? 1 : 0, ready: this.readyU.value as number, nSurf, albedoRMean: albSum / Math.max(1, nSurf), directRMax: dirMax, directRMean: dirSum / Math.max(1, nSurf), nActive, shL0RMax: shMax, shL0RMean: shSum / Math.max(1, nActive), lights: this.lights.count };
  }

  /** Remet le compteur de convergence à `k` frames (au plus) : les sondes se remettent à jour en douceur. */
  private soften(k: number): void { this.frames = Math.min(this.frames, k); }

  private checkLights(): void {
    const rec = this.collectLights();
    const prev = this.lights;
    let changed = rec.count !== prev.count;
    for (let i = 0; !changed && i < rec.count * 16; i++) if (Math.abs(rec.data[i]! - prev.data[i]!) > 1e-5) changed = true;
    if (changed) { this.lights = rec; this.lightsDirty = true; this.soften(3); }
  }

  private checkObject(): void {
    const root = this.objectRoot;
    if (!root) return;
    root.updateWorldMatrix(true, false);
    if (!this.objMatrix.equals(root.matrixWorld)) {
      this.objMatrix.copy(root.matrixWorld);
      this.objectMoved = true;
      this.soften(6);
    }
    // Pièces de l'objet déplacées l'une par rapport à l'autre (bouchon qui saute…) : nouvelle cuisson.
    const inv = root.matrixWorld.clone().invert(), rel = new Matrix4();
    for (const e of this.objectMeshes) {
      e.mesh.updateWorldMatrix(true, false);
      rel.multiplyMatrices(inv, e.mesh.matrixWorld);
      let moved = false;
      for (let i = 0; i < 16; i++) if (Math.abs(rel.elements[i]! - e.matrix[i]!) > 1e-4) { moved = true; break; }
      if (moved) { e.matrix.set(rel.elements); this.dueAt = performance.now() + 400; }
    }
  }

  private checkStatics(now: number): void {
    for (const e of this.statics) {
      const m = e.mesh;
      m.updateWorldMatrix(true, false);
      const el = m.matrixWorld.elements;
      let same = true;
      for (let i = 0; i < 16; i++) if (Math.abs(el[i]! - e.matrix[i]!) > 1e-6) { same = false; break; }
      if (same) continue;
      if (isAxisSymmetric(m.geometry) && onlyAxisRotation(e.matrix, el)) { e.matrix.set(el); continue; }
      e.matrix.set(el);
      this.dueAt = now + 400;
    }
  }

  /** Lumières de la scène, rangées comme `Light` (sdfGI.wgsl.ts). */
  private collectLights(): LightRecord {
    const data = new Float32Array(MAX_LIGHTS * 16);
    let count = 0;
    const p = new Vector3(), q = new Vector3();
    this.scene.traverseVisible((o) => {
      const l = o as T;
      if (!l.isLight || count >= MAX_LIGHTS || !(l.intensity > 0)) return;
      const kind = l.isDirectionalLight ? 0 : l.isRectAreaLight ? 3 : l.isSpotLight ? 2 : l.isPointLight ? 1 : -1;
      if (kind < 0 || (kind === 3 && !this.includeRectLights)) return;
      l.updateWorldMatrix(true, false);
      p.setFromMatrixPosition(l.matrixWorld);
      const o16 = count * 16;
      data[o16] = p.x; data[o16 + 1] = p.y; data[o16 + 2] = p.z; data[o16 + 3] = kind;
      if (kind === 0 || kind === 2) {
        l.target.updateWorldMatrix(true, false);
        q.setFromMatrixPosition(l.target.matrixWorld);
        const dir = kind === 0 ? p.clone().sub(q).normalize() : q.clone().sub(p).normalize();
        data[o16 + 4] = dir.x; data[o16 + 5] = dir.y; data[o16 + 6] = dir.z;
        if (kind === 2) data[o16 + 7] = Math.cos(l.angle);
      } else if (kind === 3) {
        const z = new Vector3().setFromMatrixColumn(l.matrixWorld, 2).normalize().negate();
        data[o16 + 4] = z.x; data[o16 + 5] = z.y; data[o16 + 6] = z.z;
      }
      const c = l.color as Color;
      data[o16 + 8] = c.r * l.intensity; data[o16 + 9] = c.g * l.intensity; data[o16 + 10] = c.b * l.intensity;
      if (kind === 2) data[o16 + 11] = Math.cos(l.angle * (1 - l.penumbra));
      data[o16 + 12] = l.distance ?? 0; data[o16 + 13] = l.decay ?? 2;
      if (kind === 3) data[o16 + 14] = l.width * l.height;
      count++;
    });
    this.stats.lights = count;
    return { data, count };
  }

  private writeUniforms(alpha: number): void {
    const f = new Float32Array(this.uData), u = new Uint32Array(this.uData);
    const [nx, ny, nz] = this.dims, sc = this.bsize.x / this.sdfDims[0];
    f.set([this.bmin.x, this.bmin.y, this.bmin.z, this.cell], 0);
    f.set([this.bsize.x, this.bsize.y, this.bsize.z, sc], 4);
    u.set([nx, ny, nz, this.lights.count], 8);
    u.set([this.sdfDims[0], this.sdfDims[1], this.sdfDims[2], this.objectRoot && this.objSdfTex ? 1 : 0], 12);
    f.set([alpha, this.raysPerFrame, this.aoRadius, this.bounceGain], 16);
    const diag = this.bsize.length();
    f.set([Math.min(diag, 8), this.cell * 3.6, this.stats.tracedFrames, this.objCell], 20);
    const r = this.rot.elements; // colonne majeure : lignes = (r0, r3, r6)…
    f.set([r[0]!, r[3]!, r[6]!, 0, r[1]!, r[4]!, r[7]!, 0, r[2]!, r[5]!, r[8]!, 0], 24);
    // Objet : monde → local (inverse), local → monde (rotation, échelle uniforme).
    const M = this.objectRoot ? this.objMatrix : new Matrix4();
    const inv = M.clone().invert().elements;
    f.set([inv[0]!, inv[4]!, inv[8]!, inv[12]!, inv[1]!, inv[5]!, inv[9]!, inv[13]!, inv[2]!, inv[6]!, inv[10]!, inv[14]!], 36);
    const s = new Vector3().setFromMatrixScale(M), sc0 = Math.cbrt(Math.abs(s.x * s.y * s.z)) || 1;
    const m = M.elements;
    f.set([m[0]! / s.x, m[4]! / s.y, m[8]! / s.z, sc0, m[1]! / s.x, m[5]! / s.y, m[9]! / s.z, 0, m[2]! / s.x, m[6]! / s.y, m[10]! / s.z, 0], 48);
    f.set([this.objMin.x, this.objMin.y, this.objMin.z, this.objPad, this.objSize.x, this.objSize.y, this.objSize.z, 0], 60);
    f.set(this.lights.data, 68);
    this.device.queue.writeBuffer(this.uBuf, 0, this.uData);
  }

  /** Empreinte du décor : meshes recensés et leurs couleurs. */
  private signature(): string {
    const parts: string[] = [];
    const dyn = new Set<Object3D>();
    for (const r of this.dynamicRoots) r.traverse((o) => dyn.add(o));
    this.scene.traverseVisible((o) => {
      if (!isReceiver(o)) return;
      const c = materialColors(o.material as Material);
      parts.push(`${o.uuid}${dyn.has(o) ? '*' : ''}:${c.albedo.map((v) => v.toFixed(3)).join(',')}:${c.emissive.map((v) => v.toFixed(2)).join(',')}`);
    });
    return parts.join('|');
  }

  // ------------------------------------------------------------------ cuisson

  private async bake(): Promise<void> {
    const t0 = performance.now();
    this.stats.state = 'cuisson';
    try {
      this.sceneSignature = this.signature();
      // 1. Recensement : décor statique (monde), objet mobile (repère local de sa racine).
      const dyn = new Set<Object3D>();
      for (const r of this.dynamicRoots) r.traverse((o) => dyn.add(o));
      const statics: Mesh[] = [];
      this.scene.traverseVisible((o) => { if (isReceiver(o) && !dyn.has(o)) statics.push(o); });
      let root: Object3D | null = null;
      const objMeshes: Mesh[] = [];
      for (const r of this.dynamicRoots) {
        r.traverseVisible((o) => { if (isReceiver(o)) objMeshes.push(o); });
        if (objMeshes.length) { root = r; break; }
      }
      if (!statics.length) throw new Error('aucune surface opaque dans le décor');
      // 2. Volume : union des surfaces dans la région, grille de taille fixe recentrée.
      const box = new Box3(), mb = new Box3();
      for (const m of statics) {
        m.updateWorldMatrix(true, false);
        if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
        mb.copy(m.geometry.boundingBox!).applyMatrix4(m.matrixWorld);
        box.union(mb);
      }
      box.intersect(this.region);
      if (box.isEmpty()) box.copy(this.region);
      const center = box.getCenter(new Vector3());
      this.bsize.set(this.dims[0] * this.cell, this.dims[1] * this.cell, this.dims[2] * this.cell);
      // La grille (dims × pas) couvre la région, donc la boîte des surfaces : centrée sur elle.
      this.bmin.copy(center).addScaledVector(this.bsize, -0.5);
      const gridBox = new Box3(this.bmin.clone(), this.bmin.clone().add(this.bsize));
      const staticBox = gridBox.clone().expandByScalar(STATIC_CLIP);

      // 3. Triangles, tables des matériaux, BVH (CPU).
      const tc = performance.now();
      const stat = gather(statics, (m) => m.matrixWorld, staticBox);
      if (!stat.mesh.length) throw new Error('aucun triangle dans le volume');
      const statBVH = buildBVH(stat);
      const statMeshes = new Float32Array(statics.length * 8);
      statics.forEach((m, i) => { const c = materialColors(m.material as Material); statMeshes.set([...c.albedo, 0, ...c.emissive, 0], i * 8); });
      let objBVH: ReturnType<typeof buildBVH> | null = null, objTable: Float32Array | null = null;
      const objEntries: MeshEntry[] = [];
      if (root) {
        root.updateWorldMatrix(true, true);
        const inv = root.matrixWorld.clone().invert();
        const rel = (m: Mesh): Matrix4 => new Matrix4().multiplyMatrices(inv, m.matrixWorld);
        const obj = gather(objMeshes, rel, null);
        if (obj.mesh.length) {
          objBVH = buildBVH(obj);
          objTable = new Float32Array(objMeshes.length * 8);
          objMeshes.forEach((m, i) => { const c = materialColors(m.material as Material); objTable!.set([...c.albedo, 0, ...c.emissive, 0], i * 8); });
          const lb = new Box3();
          for (let k = 0; k < obj.pos.length; k += 3) lb.expandByPoint(new Vector3(obj.pos[k], obj.pos[k + 1], obj.pos[k + 2]));
          const ext = lb.getSize(new Vector3()), maxExt = Math.max(ext.x, ext.y, ext.z, 1e-3);
          this.objPad = Math.max(0.06, maxExt * 0.08);
          lb.expandByScalar(this.objPad);
          const osz = lb.getSize(new Vector3());
          this.objCell = Math.max(Math.max(osz.x, osz.y, osz.z) / 96, 0.004);
          this.objDims = [Math.max(2, Math.ceil(osz.x / this.objCell)), Math.max(2, Math.ceil(osz.y / this.objCell)), Math.max(2, Math.ceil(osz.z / this.objCell))];
          this.objMin.copy(lb.min);
          this.objSize.set(this.objDims[0] * this.objCell, this.objDims[1] * this.objCell, this.objDims[2] * this.objCell);
          for (const m of objMeshes) objEntries.push({ mesh: m, matrix: new Float32Array(rel(m).elements), albedo: '' });
          this.stats.objectTris = obj.mesh.length;
        }
      }
      if (!objBVH) { root = null; this.stats.objectTris = 0; this.objDims = [1, 1, 1]; }
      const cpuMs = performance.now() - tc;

      // 4. GPU.
      const tg = performance.now();
      const d = this.device;
      this.releaseVolumes();
      const N = this.dims[0] * this.dims[1] * this.dims[2];
      this.surfBuf = d.createBuffer({ size: N * 48, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC, label: 'sdfgi-surf' });
      this.directBuf = d.createBuffer({ size: N * 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC, label: 'sdfgi-direct' });
      this.radBuf = d.createBuffer({ size: N * 16, usage: GPUBufferUsage.STORAGE, label: 'sdfgi-rad' });
      this.shBuf = d.createBuffer({ size: N * 64, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC, label: 'sdfgi-sh' });
      this.sdfTex = this.bakeDistance(statBVH, statMeshes, this.sdfDims, this.bmin, this.bsize, STATIC_CLIP, null);
      if (objBVH && objTable) {
        this.objAlbTex = d.createTexture({ size: this.objDims, dimension: '3d', format: 'rgba8unorm', usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING, label: 'sdfgi-obj-albedo' });
        this.objSdfTex = this.bakeDistance(objBVH, objTable, this.objDims, this.objMin, this.objSize, this.objPad * 4, this.objAlbTex);
      } else {
        this.objAlbTex = d.createTexture({ size: [1, 1, 1], dimension: '3d', format: 'rgba8unorm', usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING, label: 'sdfgi-obj-albedo' });
        this.objSdfTex = d.createTexture({ size: [1, 1, 1], dimension: '3d', format: 'r16float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST, label: 'sdfgi-obj-sdf' });
      }
      this.bakeSurface(statBVH, statMeshes);
      // Atlas de three : créé maintenant, écrit par notre compute.
      this.renderer.initTexture(this.atlas as unknown as Texture);
      const atlasGPU = (this.renderer.backend as unknown as { get(o: unknown): { texture: GPUTexture } }).get(this.atlas).texture;
      this.atlasGPU = atlasGPU;
      const view = (t: GPUTexture): GPUTextureView => t.createView({ dimension: '3d' });
      const sdfEntries = (): GPUBindGroupEntry[] => [
        { binding: 0, resource: { buffer: this.uBuf } }, { binding: 1, resource: view(this.sdfTex!) }, { binding: 2, resource: this.sampler },
        { binding: 3, resource: view(this.objSdfTex!) }, { binding: 4, resource: view(this.objAlbTex!) },
      ];
      this.groups = {
        direct: d.createBindGroup({ layout: this.layouts.direct, entries: [...sdfEntries(), { binding: 5, resource: { buffer: this.surfBuf } }, { binding: 6, resource: { buffer: this.directBuf } }] }),
        inject: d.createBindGroup({ layout: this.layouts.inject, entries: [{ binding: 0, resource: { buffer: this.uBuf } }, { binding: 1, resource: { buffer: this.surfBuf } },
          { binding: 2, resource: { buffer: this.directBuf } }, { binding: 3, resource: { buffer: this.shBuf } }, { binding: 4, resource: { buffer: this.radBuf } }] }),
        trace: d.createBindGroup({ layout: this.layouts.trace, entries: [...sdfEntries(), { binding: 5, resource: { buffer: this.surfBuf } }, { binding: 6, resource: { buffer: this.radBuf } },
          { binding: 7, resource: { buffer: this.shBuf } }, { binding: 8, resource: view(atlasGPU) }] }),
        clear: d.createBindGroup({ layout: this.layouts.clear, entries: [{ binding: 0, resource: { buffer: this.uBuf } }, { binding: 1, resource: view(atlasGPU) }] }),
      };
      this.objectRoot = root;
      this.objectMeshes = objEntries;
      if (root) this.objMatrix.copy(root.matrixWorld);
      this.statics = statics.map((m) => ({ mesh: m, matrix: new Float32Array(m.matrixWorld.elements), albedo: '' }));
      this.lights = this.collectLights();
      // Sondes : remise à zéro, puis `bakeFrames` frames d'un coup (direct à la première).
      this.frames = 0;
      this.writeUniforms(1);
      const enc = d.createCommandEncoder({ label: 'sdfgi-reset' });
      enc.clearBuffer(this.shBuf);
      const cp = enc.beginComputePass();
      cp.setPipeline(this.pipes.clear); cp.setBindGroup(0, this.groups.clear);
      cp.dispatchWorkgroups(Math.ceil(this.dims[0] / 4), Math.ceil(this.dims[1] / 4), Math.ceil(this.dims[2] * 4 / 4));
      cp.end();
      d.queue.submit([enc.finish()]);
      for (let i = 0; i < this.bakeFrames; i++) {
        const e = d.createCommandEncoder({ label: 'sdfgi-bake-frame' });
        this.encodeFrame(e, i === 0);
        d.queue.submit([e.finish()]);
      }
      await d.queue.onSubmittedWorkDone();
      this.lightsDirty = false;
      this.objectMoved = false;
      this.bminU.value.copy(this.bmin);
      this.bsizeU.value.copy(this.bsize);
      this.dimsU.value.set(this.dims[0], this.dims[1], this.dims[2]);
      this.cellU.value = this.cell;
      this.readyU.value = 1;
      this.baked = true;
      const gpuMs = performance.now() - tg;
      Object.assign(this.stats, {
        error: '', bakeMs: performance.now() - t0, cpuMs, gpuMs, bakes: this.stats.bakes + 1, staticTris: stat.mesh.length,
        meshes: statics.length + objMeshes.length, objDims: [...this.objDims], memoryMB: this.memoryMB(), state: 'convergence',
      });
    } catch (e) {
      this.stats.state = 'erreur';
      this.stats.error = e instanceof Error ? e.message : String(e);
      console.warn('sdfgi : cuisson impossible', e);
    }
  }

  /** SDF non signée d'un BVH dans une grille (r16float filtrable) ; `albedo` : texture rgba8 à remplir (objet). */
  private bakeDistance(bvh: ReturnType<typeof buildBVH>, table: Float32Array, dims: [number, number, number], gmin: Vector3, gsize: Vector3, clip: number, albedo: GPUTexture | null): GPUTexture {
    const d = this.device, [nx, ny, nz] = dims;
    const bytesPerRow = Math.ceil((Math.ceil(nx / 2) * 4) / 256) * 256;
    const out = d.createBuffer({ size: bytesPerRow * ny * nz, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC, label: 'sdfgi-bake-out' });
    const nodes = this.upload(bvh.nodes), tris = this.upload(bvh.tris), meshes = this.upload(table);
    const tex = d.createTexture({ size: dims, dimension: '3d', format: 'r16float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST, label: albedo ? 'sdfgi-obj-sdf' : 'sdfgi-sdf' });
    const key = albedo ? 'bakeObj' : 'bakeDist';
    const entries: GPUBindGroupEntry[] = [
      { binding: 1, resource: { buffer: nodes } }, { binding: 2, resource: { buffer: tris } },
      { binding: 3, resource: { buffer: meshes } }, { binding: 4, resource: { buffer: out } },
      ...(albedo ? [{ binding: 5, resource: albedo.createView({ dimension: '3d' }) }] : []),
    ];
    this.dispatchSlabs(key, entries, [Math.ceil(nx / 2), ny, nz], (z0) => {
      const f = new Float32Array(BAKE_U_BYTES / 4), u = new Uint32Array(f.buffer);
      f.set([gmin.x, gmin.y, gmin.z, clip, gsize.x, gsize.y, gsize.z, 0], 0);
      u.set([nx, ny, nz, bytesPerRow / 4, bvh.nodeCount, z0, 0, 0], 8);
      return f;
    });
    const enc = d.createCommandEncoder();
    enc.copyBufferToTexture({ buffer: out, bytesPerRow, rowsPerImage: ny }, { texture: tex }, dims);
    d.queue.submit([enc.finish()]);
    void d.queue.onSubmittedWorkDone().then(() => { out.destroy(); nodes.destroy(); tris.destroy(); meshes.destroy(); });
    return tex;
  }

  /** Voxels de surface de la grille des sondes (albédo, normale, émission). */
  private bakeSurface(bvh: ReturnType<typeof buildBVH>, table: Float32Array): void {
    const nodes = this.upload(bvh.nodes), tris = this.upload(bvh.tris), meshes = this.upload(table);
    const [nx, ny, nz] = this.dims;
    const entries: GPUBindGroupEntry[] = [
      { binding: 1, resource: { buffer: nodes } }, { binding: 2, resource: { buffer: tris } },
      { binding: 3, resource: { buffer: meshes } }, { binding: 4, resource: { buffer: this.surfBuf! } },
    ];
    this.dispatchSlabs('bakeSurf', entries, [nx, ny, nz], (z0) => {
      const f = new Float32Array(BAKE_U_BYTES / 4), u = new Uint32Array(f.buffer);
      f.set([this.bmin.x, this.bmin.y, this.bmin.z, 0, this.bsize.x, this.bsize.y, this.bsize.z, this.cell * SURF_THRESHOLD], 0);
      u.set([nx, ny, nz, 0, bvh.nodeCount, z0, 0, 0], 8);
      return f;
    });
    void this.device.queue.onSubmittedWorkDone().then(() => { nodes.destroy(); tris.destroy(); meshes.destroy(); });
  }

  /**
   * Cuisson par tranches de z, une soumission par tranche : aucune passe ne dure assez pour déclencher la remise à zéro
   * du GPU par le pilote (TDR, 2 s sous Windows).
   */
  private dispatchSlabs(key: 'bakeDist' | 'bakeObj' | 'bakeSurf', entries: GPUBindGroupEntry[], threads: [number, number, number], uniforms: (z0: number) => Float32Array): void {
    const d = this.device, slab = 16;
    for (let z0 = 0; z0 < threads[2]; z0 += slab) {
      const ub = d.createBuffer({ size: BAKE_U_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      d.queue.writeBuffer(ub, 0, uniforms(z0));
      const bg = d.createBindGroup({ layout: this.layouts[key], entries: [{ binding: 0, resource: { buffer: ub } }, ...entries] });
      const enc = d.createCommandEncoder({ label: `sdfgi-${key}` });
      const pass = enc.beginComputePass();
      pass.setPipeline(this.pipes[key]); pass.setBindGroup(0, bg);
      pass.dispatchWorkgroups(Math.ceil(threads[0] / 4), Math.ceil(threads[1] / 4), Math.ceil(Math.min(slab, threads[2] - z0) / 4));
      pass.end();
      d.queue.submit([enc.finish()]);
      void d.queue.onSubmittedWorkDone().then(() => ub.destroy());
    }
  }

  private upload(arr: Float32Array): GPUBuffer {
    const b = this.device.createBuffer({ size: Math.max(16, Math.ceil(arr.byteLength / 16) * 16), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(b, 0, arr as unknown as BufferSource);
    return b;
  }

  private memoryMB(): number {
    const N = this.dims[0] * this.dims[1] * this.dims[2];
    const sdf = this.sdfDims[0] * this.sdfDims[1] * this.sdfDims[2] * 2;
    const obj = this.objDims[0] * this.objDims[1] * this.objDims[2] * (2 + 4);
    const buffers = N * (48 + 16 + 16 + 64);
    const atlas = N * 4 * 8;
    return (sdf + obj + buffers + atlas) / (1024 * 1024);
  }

  private releaseVolumes(): void {
    for (const b of [this.surfBuf, this.directBuf, this.radBuf, this.shBuf]) b?.destroy();
    for (const t of [this.sdfTex, this.objSdfTex, this.objAlbTex]) t?.destroy();
    this.surfBuf = this.directBuf = this.radBuf = this.shBuf = null;
    this.sdfTex = this.objSdfTex = this.objAlbTex = null;
    this.groups = null;
  }

  dispose(): void {
    this.disposed = true;
    void (this.baking ?? Promise.resolve()).then(() => {
      this.releaseVolumes();
      this.uBuf.destroy();
      this.atlas.dispose();
    });
  }
}
