// Moteur de rendu « Three GPU » de la page Studio : lancer de rayons three-gpu-pathtracer (WebGPU, compute shaders).
// Essai à côté de Mutracer (pathtracer.ts), même interface et même scène : la conversion de la scène (bouteille de rendu,
// sources vraies, matériaux OpenPBR) est celle de Mutracer ; ici elle devient une scène three de MeshPhysicalMaterial,
// le seul matériau que lit ce moteur. Un renderer et un canevas propres, comme Mutracer : le temps réel n'est pas touché.
//
// Différences de fond avec Mutracer :
//   - le BVH est construit sur le fil principal (le worker de three-mesh-bvh importe « three », hors importmap) ;
//   - pas de bloom ; le débruitage n'a lieu qu'à la cible d'échantillons (pas de débruitage progressif) ;
//   - la diffusion sous la surface passe par le milieu de la transmission (KHR_materials_volume_scatter) ;
//   - les surfaces émissives ne profitent pas de l'échantillonnage des lumières (disque du rétroéclairage).
import {
  ACESFilmicToneMapping, AgXToneMapping, BufferGeometry, CineonToneMapping, ClampToEdgeWrapping, Color, DataTexture, DoubleSide, FrontSide, InstancedMesh,
  LinearToneMapping, Matrix4, Mesh, MeshPhysicalMaterial, NearestFilter, NoColorSpace, ReinhardToneMapping, RepeatWrapping, SRGBColorSpace, Scene, Texture,
  Vector2, WebGPURenderer, RectAreaLight, type DirectionalLight, type Light, type Material, type Object3D, type Side, type ToneMapping,
} from 'three/webgpu';
import { timestampOptions } from '../render/gpuFrameTime.js';
import { loadMutracer } from './loadMutracer.js';
import type { WebGPUPathTracer } from 'three-gpu-pathtracer/webgpu';
import {
  PT_STATUS_LABEL, type MT, type OpenPBR, type PathTracer, type PathTracerContext, type PathTracerProgress, type PathTracerStatus,
  type PathTracerToneMapping, type SceneConversion,
} from './pathtracer.js';
import { FOIL_MATERIAL_TAG } from './traceLabelMaps.js';

type TGP = typeof import('three-gpu-pathtracer/webgpu');
type MTTexture = InstanceType<MT['Texture']>;
/** Caméra physique du moteur (src/objects/PhysicalCamera.js, sans types propres dans le module WebGPU). */
type PhysicalCamera = import('three/webgpu').PerspectiveCamera & { fStop: number; bokehSize: number; focusDistance: number; apertureBlades: number };
type PhysicalCameraClass = new () => PhysicalCamera;

const TONE: Record<PathTracerToneMapping, ToneMapping> = {
  aces: ACESFilmicToneMapping, agx: AgXToneMapping, cineon: CineonToneMapping, reinhard: ReinhardToneMapping, linear: LinearToneMapping,
};
const TONE_OF: Partial<Record<number, PathTracerToneMapping>> = { [ACESFilmicToneMapping]: 'aces', [AgXToneMapping]: 'agx' };
/** Réseau OIDN : celui de Mutracer (mêmes poids pour les deux moteurs, relatifs au paquet). */
const OIDN_WEIGHTS = '../oidn/weights/rt_hdr_alb_nrm.tza';
/** Coupe des lucioles : la même que Mutracer (`clamping`). */
const CLAMP = 16;
/** Temps GPU visé par image (ms) : le débit prime sur la fluidité une fois l'image immobile. */
const TARGET_FRAME_MS = 66;
/**
 * Profondeur demandée → profondeur du moteur. Mutracer sépare les rebonds opaques (`bounces`) des événements du chemin
 * (min(3 × bounces, 50), transmissions comprises) ; ici tout compte comme un rebond. À profondeur égale, une bouteille
 * (6 interfaces à l'aller, autant au retour) sortirait noire : même budget d'événements que Mutracer.
 */
const pathEvents = (bounces: number): number => Math.min(bounces * 3, 50);
/** Répétition à partir de laquelle une carte de normales est plus fine que le pixel, aux cadrages du Studio. */
const FINE_TILING = 8;
/** Base de e⁻¹ : atténuation par libre parcours moyen de la diffusion sous la surface. */
const MFP_ATTENUATION = Math.exp(-1);

const STAGE_LABEL: Record<string, string> = { building: 'structure d’accélération (BVH)', compiling: 'compilation des shaders' };

/** Aspect MeshPhysicalMaterial d'un matériau OpenPBR converti. Sans texture : valeurs comparables d'une image à l'autre. */
interface Look {
  color: [number, number, number]; metalness: number; roughness: number; ior: number; specularIntensity: number;
  transmission: number; thickness: number; attenuationColor: [number, number, number]; attenuationDistance: number; dispersion: number;
  emissive: [number, number, number]; emissiveIntensity: number; clearcoat: number; clearcoatRoughness: number;
  sheen: number; sheenColor: [number, number, number]; sheenRoughness: number;
  multiscatterColor: [number, number, number]; scatterStrength: number; scatterAnisotropy: number;
  side: Side; transparent: boolean;
}

/**
 * Albédo de diffusion simple (Mutracer) → albédo multiple perçu (ce moteur l'inverse, KHR_materials_scatter ; Kulla et
 * Conty 2017). Sans cette conversion le milieu diffuse bien trop : liquide laiteux.
 */
const multiScatter = (single: number, g: number): number => {
  const k = Math.sqrt(Math.max(0, (1 - single) / Math.max(1 - g * single, 1e-4)));
  return ((1 - k) * (1 - 0.139 * k)) / (1 + 1.17 * k);
};

/** Réflectance normale d'une interface d'indice relatif `n`. */
const f0 = (n: number): number => ((n - 1) / (n + 1)) ** 2;
/**
 * Facteur du reflet de la base sous un vernis. OpenPBR (Mutracer) mesure ce reflet contre le vernis, glTF contre l'air : à
 * vernis et base de même indice, il disparaît dans le premier, il reste dans le second (voile clair sur le socle laqué).
 */
const coatedSpecular = (ior: number, coatWeight: number, coatIor: number): number =>
  f0(ior / (1 + (coatIor - 1) * coatWeight)) / Math.max(f0(ior), 1e-6);

/** OpenPBR → paramètres glTF. Le poids de base multiplie la couleur ; `unlit` : émission seule. */
function lookOf(m: OpenPBR): Look {
  const unlit = m.unlit === true;
  const k = m.baseWeight ?? 1;
  const color: [number, number, number] = unlit ? [0, 0, 0] : [m.baseColor[0] * k, m.baseColor[1] * k, m.baseColor[2] * k];
  const sss = !unlit && (m.subsurfaceWeight ?? 0) > 0;
  const volumeScatter = !sss && (m.transmissionScatter ?? [0, 0, 0]).some((v) => v > 0);
  const depth = m.transmissionDepth ?? 0;
  const transmission = unlit ? 0 : sss ? 1 : m.transmissionWeight ?? 0;
  // Diffusion sous la surface : milieu dense derrière une surface transmissive, un libre parcours par « rayon ».
  const radius = sss ? m.subsurfaceRadius ?? 1 : 0;
  const rs = m.subsurfaceRadiusScale ?? [1, 1, 1];
  const attenuationColor: [number, number, number] = sss
    ? [MFP_ATTENUATION ** (1 / Math.max(rs[0], 1e-3)), MFP_ATTENUATION ** (1 / Math.max(rs[1], 1e-3)), MFP_ATTENUATION ** (1 / Math.max(rs[2], 1e-3))]
    : depth > 0 ? [...m.transmissionColor] : [1, 1, 1];
  const scale = m.transmissionDispersionScale ?? 0, abbe = m.transmissionDispersionAbbeNumber ?? 20;
  const anisotropy = sss ? m.subsurfaceScatterAnisotropy ?? 0 : m.transmissionScatterAnisotropy ?? 0;
  return {
    color, metalness: unlit ? 0 : m.baseMetalness ?? 0, roughness: unlit ? 1 : m.specularRoughness ?? 0.3,
    ior: m.specularIor ?? 1.5,
    specularIntensity: unlit ? 0 : (m.specularWeight ?? 1) * coatedSpecular(m.specularIor ?? 1.5, m.coatWeight ?? 0, m.coatIor ?? 1.5),
    transmission,
    // Paroi épaisse (réfraction vraie) dès qu'il y a transmission : maillages fermés.
    thickness: transmission > 0 ? 1 : 0, attenuationColor,
    attenuationDistance: sss ? radius : depth > 0 ? depth : Infinity,
    dispersion: scale > 0 ? (scale * 20) / abbe : 0,
    emissive: [...m.emissionColor], emissiveIntensity: m.emissionLuminance ?? 0,
    clearcoat: unlit ? 0 : m.coatWeight ?? 0, clearcoatRoughness: m.coatRoughness ?? 0,
    sheen: unlit ? 0 : m.fuzzWeight ?? 0, sheenColor: [...(m.fuzzColor ?? [1, 1, 1])], sheenRoughness: m.fuzzRoughness ?? 0.5,
    multiscatterColor: sss ? [...m.subsurfaceColor] : volumeScatter
      ? [multiScatter(m.transmissionScatter[0], anisotropy), multiScatter(m.transmissionScatter[1], anisotropy), multiScatter(m.transmissionScatter[2], anisotropy)] : [1, 1, 1],
    scatterStrength: sss || volumeScatter ? 1 : 0, scatterAnisotropy: anisotropy,
    side: m.doubleSided ? DoubleSide : FrontSide, transparent: m.alphaMode === 'blend',
  };
}

/** Pose d'un objet de la scène d'origine : monde décomposé (la scène de rendu est à plat). */
function placeFrom(dst: Object3D, src: Object3D): void {
  src.matrixWorld.decompose(dst.position, dst.quaternion, dst.scale);
}

/** Mêmes attributs, sans partager l'objet géométrie : le BVH et les tangentes n'atteignent pas la scène temps réel. */
function shallowGeometry(src: BufferGeometry): BufferGeometry {
  const g = new BufferGeometry();
  for (const name of Object.keys(src.attributes)) g.setAttribute(name, src.getAttribute(name));
  if (src.index) g.setIndex(src.index);
  for (const gr of src.groups) g.addGroup(gr.start, gr.count, gr.materialIndex);
  g.setDrawRange(src.drawRange.start, src.drawRange.count);
  return g;
}

interface ProxyScene {
  scene: Scene;
  leftBox: RectAreaLight | null;
  materials: { m: OpenPBR; out: MeshPhysicalMaterial }[];
  /** Copies des matériaux three vernis (objets GLB) : le reflet de leur base est corrigé sans toucher au temps réel. */
  clones: MeshPhysicalMaterial[];
  geometries: BufferGeometry[];
}

export function createThreeGpuTracer(ctx: PathTracerContext, convertScene: (M: MT) => SceneConversion): PathTracer {
  const { bs, renderer: realtime, scene, camera, controls, host } = ctx;
  let status: PathTracerStatus = 'off';
  let error: string | null = null;
  let active = false;
  let maxSamples = 1024, bounces = 8, denoise = true, resolution = 1;
  let toneMapping: PathTracerToneMapping = 'aces', exposure = 1, imageSet = false;
  let stage: { name: string; value: number | null } | null = null;
  let samples = 0;
  const accum = { t0: 0, n0: 0 };
  let request = 0;

  interface Session {
    tracer: WebGPUPathTracer; renderer: WebGPURenderer; canvas: HTMLCanvasElement;
    dispose(): void;
    capture(): Promise<Blob | null>;
  }
  let session: Session | null = null;

  let lastNotify = 0, notifyTimer = 0;
  const notify = (now = false): void => {
    const t = performance.now();
    clearTimeout(notifyTimer);
    if (now || t - lastNotify > 250) { lastNotify = t; ctx.onUpdate(); return; }
    notifyTimer = window.setTimeout(() => { lastNotify = performance.now(); ctx.onUpdate(); }, 250);
  };
  const setStatus = (s: PathTracerStatus): void => { if (s !== status) { status = s; notify(true); } };

  async function open(T: TGP, M: MT, PhysicalCamera: PhysicalCameraClass, oidn: { initUNetFromURL: unknown } | null, req: number): Promise<void> {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('aucun adaptateur WebGPU');
    if (req !== request) return;
    const canvas = Object.assign(document.createElement('canvas'), { className: 'pt-canvas' });
    canvas.style.pointerEvents = 'none';
    const { maxStorageBuffersPerShaderStage, maxStorageBufferBindingSize, maxBufferSize } = adapter.limits;
    const renderer = new WebGPURenderer({ canvas, antialias: false, ...timestampOptions(true), powerPreference: 'high-performance',
      requiredLimits: { maxStorageBuffersPerShaderStage, maxStorageBufferBindingSize, maxBufferSize } });
    await renderer.init();
    if (req !== request) { renderer.dispose(); return; }
    host.append(canvas);

    const conversion = convertScene(M);
    conversion.tick();

    // Textures three des textures Mutracer de la conversion : même image, mêmes réglages.
    const textures = new Map<MTTexture, Texture>();
    const texOf = (t: MTTexture | undefined): Texture | null => {
      if (!t) return null;
      let out = textures.get(t);
      if (!out) {
        // Cartes calculées (laques, plates.ts) : données brutes ; un Texture simple les laisserait vides.
        const d = t.image as unknown as { data?: Uint8Array; width: number; height: number };
        out = d.data ? new DataTexture(d.data, d.width, d.height) : new Texture(t.image as HTMLCanvasElement);
        out.needsUpdate = true; textures.set(t, out);
      }
      else if (out.image !== t.image || out.userData.sourceVersion !== t.version) { out.image = t.image as HTMLCanvasElement; out.needsUpdate = true; }
      out.userData.sourceVersion = t.version;
      out.flipY = t.flipY;
      out.colorSpace = t.colorSpace === 'srgb' ? SRGBColorSpace : NoColorSpace;
      out.wrapS = t.wrapS === 'clamp-to-edge' ? ClampToEdgeWrapping : RepeatWrapping;
      out.wrapT = t.wrapT === 'clamp-to-edge' ? ClampToEdgeWrapping : RepeatWrapping;
      out.repeat.set(t.uvScale[0], t.uvScale[1]);
      return out;
    };
    const plateMaterials = new WeakSet<OpenPBR>();
    const applyLook = (m: OpenPBR, p: MeshPhysicalMaterial): void => {
      const L = lookOf(m);
      p.color.setRGB(...L.color); p.metalness = L.metalness; p.roughness = L.roughness; p.ior = L.ior; p.specularIntensity = L.specularIntensity;
      p.transmission = L.transmission; p.thickness = L.thickness; p.attenuationColor.setRGB(...L.attenuationColor); p.attenuationDistance = L.attenuationDistance;
      p.dispersion = L.dispersion; p.emissive.setRGB(...L.emissive); p.emissiveIntensity = L.emissiveIntensity;
      p.clearcoat = L.clearcoat; p.clearcoatRoughness = L.clearcoatRoughness; p.sheen = L.sheen; p.sheenColor.setRGB(...L.sheenColor); p.sheenRoughness = L.sheenRoughness;
      p.side = L.side; p.transparent = L.transparent;
      Object.assign(p, { multiscatterColor: new Color(...L.multiscatterColor), scatterStrength: L.scatterStrength, scatterAnisotropy: L.scatterAnisotropy });
      p.map = texOf(m.map);
      const mr = texOf(m.metallicRoughnessMap);
      p.roughnessMap = mr ?? texOf(m.roughnessMap);
      p.metalnessMap = mr ?? texOf(m.metalnessMap);
      // Carte très répétée (laques, 28 fois) : ce moteur lit ses textures sans mipmaps, le motif plus fin que le pixel donne
      // un moiré sur tout le socle. Ignorée : le reflet du vernis, qui domine ces finitions, ne dépend pas d'elle.
      p.normalMap = plateMaterials.has(m) && (m.normalMap?.uvScale[0] ?? 1) >= FINE_TILING ? null : texOf(m.normalMap);
      p.normalScale.set(m.normalScale?.[0] ?? 1, m.normalScale?.[1] ?? 1);
      p.clearcoatNormalMap = texOf(m.coatNormalMap);
      p.clearcoatNormalScale.set(m.coatNormalScale[0], m.coatNormalScale[1]);
      // Matière MaterialX : entrées branchées sur un graphe, cuites en textures dans l'espace UV de la pièce.
      const baked = conversion.bakedLook(m);
      if (baked) {
        if (Array.isArray(baked.color)) p.color.setRGB(...baked.color);
        else if (baked.color) { p.color.setRGB(1, 1, 1); p.map = baked.color; }
        if (baked.metallicRoughness) { p.roughness = 1; p.metalness = 1; p.roughnessMap = p.metalnessMap = baked.metallicRoughness; }
        if (baked.roughness !== undefined) p.roughness = baked.roughness;
        if (baked.metalness !== undefined) p.metalness = baked.metalness;
        if (baked.normal) { p.normalMap = baked.normal; p.normalScale.set(1, 1); }
        if (Array.isArray(baked.emissive)) { p.emissive.setRGB(...baked.emissive); p.emissiveIntensity = baked.emissiveIntensity ?? 1; }
        else if (baked.emissive) { p.emissive.setRGB(1, 1, 1); p.emissiveMap = baked.emissive; p.emissiveIntensity = baked.emissiveIntensity ?? 1; }
      }
      if (m.specularColor?.[2] === FOIL_MATERIAL_TAG) {
        p.specularColor.setRGB(...m.specularColor);
        p.specularColorMap = texOf(m.specularColorMap);
        p.specularIntensityMap = texOf(m.specularWeightMap);
        for (const t of [p.specularColorMap, p.specularIntensityMap]) {
          if (t) t.minFilter = t.magFilter = NearestFilter;
        }
      }
    };
    /** Signature des valeurs des matériaux convertis : relance le calcul quand un réglage change. */
    const materialKey = (list: ProxyScene['materials']): string => JSON.stringify(list.map(({ m }) =>
      [lookOf(m), m.normalMap?.uvScale, m.normalScale, m.coatNormalMap?.uvScale, m.coatNormalScale, conversion.bakedLook(m)?.version]));
    /**
     * Textures utilisées : un ensemble qui change exige une scène neuve, le tableau `textureInfo` du moteur étant dimensionné
     * à la compilation (`updateMaterials` le déborde : le socle lisait l'encre de l'étiquette quand ses cartes arrivaient après).
     */
    const textureKey = (list: ProxyScene['materials']): string =>
      list.map(({ m }) => [m.map, m.roughnessMap, m.metalnessMap, m.metallicRoughnessMap, m.normalMap, m.coatNormalMap,
        m.specularColorMap, m.specularWeightMap].map((t) => t ? `${texOf(t)?.uuid}:${t.version}` : '').join() + bakedKey(m)).join('|');
    /** Cartes cuites d'une matière MaterialX : leur arrivée exige une scène neuve, comme toute nouvelle texture. */
    const bakedKey = (m: OpenPBR): string => {
      const b = conversion.bakedLook(m);
      return b ? [b.color, b.metallicRoughness, b.normal, b.emissive].map(t => t && !Array.isArray(t) ? t.uuid : '').join(':') : '';
    };

    /** Géométrie et poses de la scène d'origine : la scène de rendu est reconstruite quand elles changent. */
    const structureKey = (): string => {
      const parts: string[] = [];
      scene.traverseVisible((o) => {
        const mesh = o as Mesh;
        if (mesh.isMesh) {
          const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          parts.push(mesh.geometry.uuid, String((mesh.geometry.getAttribute('position') as { version?: number }).version ?? 0), o.matrixWorld.elements.join(), ...materials.map(m => m.uuid));
        }
      });
      return parts.join('|');
    };
    const lightKey = (): string => {
      const parts: string[] = [];
      scene.traverseVisible((o) => {
        const l = o as Light;
        if (l.isLight && conversion.convertLight(l) !== null) {
          parts.push(l.uuid, String(l.intensity), l.color.getHexString());
          if (l !== bs.stage.rectLights[0]) parts.push(l.matrixWorld.elements.join());
        }
      });
      return parts.join('|');
    };

    /** Scène de rendu : à plat, un MeshPhysicalMaterial par matériau de la conversion. */
    const buildProxy = (): ProxyScene => {
      const out = new Scene();
      let leftBox: RectAreaLight | null = null;
      out.background = scene.background instanceof Color ? scene.background.clone() : new Color(0, 0, 0);
      const physical = new Map<Material, MeshPhysicalMaterial | null>();
      const materials: ProxyScene['materials'] = [];
      const clones: MeshPhysicalMaterial[] = [];
      const geometries = new Map<BufferGeometry, BufferGeometry>();
      const physicalOf = (src: Material): MeshPhysicalMaterial | null => {
        let p = physical.get(src);
        if (p !== undefined) return p;
        const m = conversion.convertMaterial(src);
        if (m === null) p = null;
        else if (m) {
          if (src === bs.stage.materials.socle) plateMaterials.add(m);
          p = new MeshPhysicalMaterial(); applyLook(m, p); materials.push({ m, out: p });
        }
        else {
          const s = src as MeshPhysicalMaterial;
          p = s.isMeshStandardMaterial ? s : null;
          if (p && s.clearcoat > 0) {
            p = s.clone();
            p.specularIntensity *= coatedSpecular(p.ior, p.clearcoat, 1.5);   // indice du vernis : celui que pose la conversion de Mutracer
            clones.push(p);
          }
        }
        physical.set(src, p);
        return p;
      };
      scene.updateMatrixWorld(true);
      scene.traverseVisible((o) => {
        const l = o as Light;
        if (l.isLight) {
          if (conversion.convertLight(l) === null) return;
          const copy = l.clone() as Light & { target?: Object3D };
          placeFrom(copy, l);
          out.add(copy);
          const srcTarget = (l as DirectionalLight).target;
          if (srcTarget && copy.target) { placeFrom(copy.target, srcTarget); out.add(copy.target); }
          if (l === bs.stage.rectLights[0] && copy instanceof RectAreaLight) leftBox = copy;
          return;
        }
        const mesh = o as Mesh;
        if (!mesh.isMesh || !mesh.geometry) return;
        const srcs = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        const mats = srcs.map(physicalOf);
        if (mats.some((p) => p === null)) return;
        let g = geometries.get(mesh.geometry);
        if (!g) { g = shallowGeometry(mesh.geometry); geometries.set(mesh.geometry, g); }
        const inst = mesh as InstancedMesh;
        const copy = inst.isInstancedMesh ? new InstancedMesh(g, mats[0]!, inst.count) : new Mesh(g, mats.length > 1 ? mats as MeshPhysicalMaterial[] : mats[0]!);
        if (inst.isInstancedMesh) { (copy as InstancedMesh).instanceMatrix = inst.instanceMatrix; (copy as InstancedMesh).instanceColor = inst.instanceColor; }
        copy.name = mesh.name;
        placeFrom(copy, mesh);
        out.add(copy);
      });
      out.updateMatrixWorld(true);
      return { scene: out, leftBox, materials, clones, geometries: [...geometries.values()] };
    };

    const cam = new PhysicalCamera();
    const syncCamera = (): void => {
      camera.updateMatrixWorld();
      camera.matrixWorld.decompose(cam.position, cam.quaternion, cam.scale);
      cam.fov = camera.fov; cam.aspect = camera.aspect; cam.near = camera.near; cam.far = camera.far; cam.zoom = camera.zoom;
      cam.updateProjectionMatrix(); cam.updateMatrixWorld(true);
      if (bs.image.currentFlags?.lens) {
        // Comme Mutracer : capteur recadré au format de l'image ; diamètre d'ouverture ramené aux unités de la scène.
        const lens = bs.image.lens, sensorH = camera.aspect >= 1.5 ? 36 / camera.aspect : 24;
        const focal = sensorH / (2 * Math.tan((camera.fov * Math.PI) / 360));
        cam.bokehSize = focal / lens.fNumber / lens.metersPerUnit;
        cam.focusDistance = ctx.focusDistance();
      } else cam.bokehSize = 0;
    };
    syncCamera();

    const tracer = new T.WebGPUPathTracer(renderer);
    tracer.maxBounces = pathEvents(bounces);
    tracer.maxSamples = maxSamples;
    tracer.renderScale = resolution;
    tracer.clampIndirect = CLAMP;
    // Filtre coupé (1 par défaut) : il élargit les reflets vus après un rebond diffus et efface les caustiques (Cornell Box 2026).
    tracer.filterGlossyFactor = 0;
    tracer.targetFrameTime = TARGET_FRAME_MS;
    tracer.transmissiveBackground = T.TRANSMISSIVE_BACKGROUND_ENVIRONMENT;
    const applyDenoiser = (): void => {
      const url = new URL(OIDN_WEIGHTS, import.meta.resolve('@meimu/mutracer')).href;
      tracer.setDenoiser(denoise && oidn ? new T.OIDNDenoiser({ initUNetFromURL: oidn.initUNetFromURL as never, auxWeightsUrl: url }) : null);
    };
    applyDenoiser();
    let denoiserOn = denoise;

    tracer.addEventListener('progress', (e) => {
      if (e.stage === 'building' || e.stage === 'compiling') stage = { name: e.stage, value: e.progress ?? null };
      if (e.stage === 'compiling') setStatus('compiling');
      if (e.stage === 'denoising') setStatus('denoising');
      if (e.stage === 'rendering' && e.samples) {
        const n = e.samples.avg;
        if (accum.t0 === 0 || n < samples) { accum.t0 = performance.now(); accum.n0 = n; }
        samples = n; stage = null;
        setStatus('converging');
      }
      notify();
    });
    tracer.addEventListener('complete', () => { samples = maxSamples; setStatus('finished'); });

    let proxy = buildProxy();
    let keyS = structureKey(), keyL = lightKey(), keyM = materialKey(proxy.materials), keyT = textureKey(proxy.materials);
    tracer.setScene(proxy.scene, cam);
    const rebuild = (): void => {
      const old = proxy;
      proxy = buildProxy();
      accum.t0 = 0; samples = 0;
      keyM = materialKey(proxy.materials); keyT = textureKey(proxy.materials);
      tracer.setScene(proxy.scene, cam);
      for (const g of old.geometries) g.dispose();
      for (const e of old.materials) e.out.dispose();
      for (const c of old.clones) c.dispose();
    };

    const lastCam = new Matrix4().copy(camera.matrixWorld);
    const lastBoxMatrix = bs.stage.rectLights[0]!.matrixWorld.clone();
    const lastSize = new Vector2();
    let lastAperture = cam.bokehSize, lastFocus = cam.focusDistance, lastFov = camera.fov;
    let raf = 0, lastT = performance.now();
    const pendingCaptures: Array<(blob: Blob | null) => void> = [];
    const cancelCaptures = (): void => { for (const resolve of pendingCaptures.splice(0)) resolve(null); };

    const frame = (): void => {
      raf = requestAnimationFrame(frame);
      if (session === null) return;
      const now = performance.now(), dt = Math.min((now - lastT) / 1000, 0.25);
      lastT = now;
      try {
        controls.update(dt);
        conversion.tick();
        scene.updateMatrixWorld(true);

        const r = host.getBoundingClientRect(), k = Math.min(window.devicePixelRatio, 2);
        const w = Math.max(1, Math.floor(r.width * k)), h = Math.max(1, Math.floor(r.height * k));
        if (lastSize.x !== w || lastSize.y !== h) { lastSize.set(w, h); renderer.setPixelRatio(1); renderer.setSize(w, h, false); }
        renderer.toneMapping = TONE[toneMapping];
        renderer.toneMappingExposure = exposure;
        if (tracer.maxBounces !== pathEvents(bounces)) tracer.maxBounces = pathEvents(bounces);
        if (tracer.maxSamples !== maxSamples) tracer.maxSamples = maxSamples;
        if (tracer.renderScale !== resolution) tracer.renderScale = resolution;
        if (denoiserOn !== denoise) { denoiserOn = denoise; applyDenoiser(); }

        const sk = structureKey(), lk = lightKey();
        if (sk !== keyS || lk !== keyL || textureKey(proxy.materials) !== keyT) { keyS = sk; keyL = lk; rebuild(); }
        else {
          const mk = materialKey(proxy.materials);
          if (mk !== keyM) { keyM = mk; for (const e of proxy.materials) applyLook(e.m, e.out); tracer.updateMaterials(); }
        }

        syncCamera();
        // Déplacer le panneau de studio ne modifie ni les triangles ni le BVH.
        const source = bs.stage.rectLights[0], panel = proxy.leftBox;
        if (source && panel && (source.width !== panel.width || source.height !== panel.height || !source.matrixWorld.equals(lastBoxMatrix))) {
          lastBoxMatrix.copy(source.matrixWorld);
          panel.width = source.width; panel.height = source.height;
          placeFrom(panel, source);
          panel.updateMatrixWorld(true);
          tracer.updateLights();
          accum.t0 = 0; samples = 0;
          setStatus('previewing');
        }
        if (!lastCam.equals(camera.matrixWorld) || lastAperture !== cam.bokehSize || lastFocus !== cam.focusDistance || lastFov !== camera.fov) {
          lastCam.copy(camera.matrixWorld); lastAperture = cam.bokehSize; lastFocus = cam.focusDistance; lastFov = camera.fov;
          tracer.updateCamera();
          accum.t0 = 0; samples = 0;
          setStatus('previewing');
        }
        tracer.renderSample();
        if (pendingCaptures.length) {
          const waiting = pendingCaptures.splice(0);
          canvas.toBlob(blob => { for (const resolve of waiting) resolve(blob); }, 'image/png');
        }
      } catch (e) {
        error = (e as Error).message; status = 'error'; notify(true);
        console.error('three-gpu-pathtracer :', e);
        cancelAnimationFrame(raf);
        cancelCaptures();
      }
    };

    session = {
      tracer, renderer, canvas,
      capture: () => error ? Promise.resolve(null) : new Promise(resolve => { pendingCaptures.push(resolve); }),
      dispose() {
        cancelAnimationFrame(raf);
        cancelCaptures();
        conversion.dispose();
        // Une lecture GPU en vol (compteurs, mesure du temps) serait interrompue, promesse rejetée : la file se vide d'abord.
        const device = (renderer.backend as unknown as { device: GPUDevice }).device;
        void device.queue.onSubmittedWorkDone().then(() => new Promise(r => setTimeout(r, 100))).then(() => {
          tracer.dispose();
          for (const g of proxy.geometries) g.dispose();
          for (const e of proxy.materials) e.out.dispose();
          for (const c of proxy.clones) c.dispose();
          for (const t of textures.values()) t.dispose();
          return renderer.dispose() as unknown;
        }).catch(() => { /* périphérique déjà perdu */ });
        canvas.remove();
      },
    };
    frame();
  }

  return {
    get active() { return active; },
    get status() { return status; },
    get samples() { return Math.floor(samples); },
    get progress(): PathTracerProgress {
      if (status === 'loading') return { value: null, label: 'chargement de three-gpu-pathtracer', elapsedMs: 0, etaMs: null };
      if (samples === 0 && stage) {
        const pct = stage.value === null ? '' : ` · ${Math.round(stage.value * 100)} %`;
        return { value: stage.value, label: `${STAGE_LABEL[stage.name] ?? stage.name}${pct}`, elapsedMs: 0, etaMs: null };
      }
      if (samples === 0) return { value: null, label: PT_STATUS_LABEL[status], elapsedMs: 0, etaMs: null };
      const elapsedMs = accum.t0 ? performance.now() - accum.t0 : 0;
      const done = samples - accum.n0;
      const etaMs = samples >= maxSamples ? 0 : done >= 1 && elapsedMs > 0 ? ((maxSamples - samples) * elapsedMs) / done : null;
      return { value: Math.min(1, samples / maxSamples), label: `${Math.floor(samples)} / ${maxSamples} échantillons`, elapsedMs, etaMs };
    },
    get error() { return error; },
    get session() { return session ? { engine: session.tracer, loop: session.renderer } : null; },
    get maxSamples() { return maxSamples; },
    set maxSamples(v: number) { maxSamples = v; notify(true); },
    get bounces() { return bounces; },
    set bounces(v: number) { bounces = v; },
    get denoise() { return denoise; },
    set denoise(v: boolean) { denoise = v; },
    get resolution() { return resolution; },
    set resolution(v: number) { resolution = v; },
    get toneMapping() { return toneMapping; },
    set toneMapping(v: PathTracerToneMapping) { toneMapping = v; },
    get exposure() { return exposure; },
    set exposure(v: number) { exposure = v; },
    /** Pas de bloom dans ce moteur : valeur gardée pour le panneau commun. */
    get bloom() { return 0; },
    set bloom(_v: number) { /* sans effet */ },
    async setActive(on: boolean): Promise<void> {
      if (on === active) return;
      active = on;
      const req = ++request;
      if (!on) {
        session?.dispose(); session = null;
        stage = null; accum.t0 = 0; samples = 0;
        setStatus('off');
        return;
      }
      if (!imageSet) {
        imageSet = true;
        toneMapping = TONE_OF[realtime.toneMapping] ?? 'aces';
        exposure = realtime.toneMappingExposure;
      }
      stage = null; accum.t0 = 0; samples = 0; error = null;
      setStatus('loading');
      try {
        const [T, M, cam, oidn] = await Promise.all([
          import('three-gpu-pathtracer/webgpu'),
          loadMutracer(),
          // @ts-expect-error module du paquet sans déclaration de types
          import('three-gpu-pathtracer/src/objects/PhysicalCamera.js') as Promise<{ PhysicalCamera: PhysicalCameraClass }>,
          import('oidn-webgpu').catch((e: unknown) => { console.warn('three-gpu-pathtracer : débruitage indisponible', e); return null; }),
        ]);
        if (req !== request) return;
        setStatus('preparing');
        await open(T, M, cam.PhysicalCamera, oidn as { initUNetFromURL: unknown } | null, req);
      } catch (e) {
        if (req !== request) return;
        session?.dispose(); session = null;
        active = false;
        error = (e as Error).message;
        status = 'error';
        notify(true);
        console.error('three-gpu-pathtracer :', e);
      }
    },
    async exportPNG(): Promise<void> {
      const blob = await session?.capture();
      if (!blob) return;
      const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `studio-three-gpu-${Math.floor(samples)}spp.png` });
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    },
    capture: () => session?.capture() ?? Promise.resolve(null),
  };
}
