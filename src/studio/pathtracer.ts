// Moteur de rendu « Mutracer » de la page Studio : lancer de rayons physique (path tracing WebGPU, @meimu/mutracer).
// Lent, pour les images finales : réfraction et absorption vraies, lumière indirecte, ombres douces des boîtes, flou
// d'objectif. Chargé à la demande (importmap de tools/build.mjs) : la page temps réel n'en télécharge rien.
//
// La scène three est convertie par THREESync, avec les corrections propres au Studio :
//   - les matériaux « node » (TSL) cachent leur aspect dans des nœuds que mutracer ne lit pas : leurs valeurs scalaires
//     (couleur, rugosité, métal, vernis, transmission, couleur uniform d'un MeshBasicNodeMaterial, textures de la
//     plaque) sont recopiées dans des OpenPBRMaterial à chaque tick (un réglage du panneau relance le calcul) ;
//   - la bouteille temps réel est un volume plein dont le milieu est calculé par le shader (C10). Ici, maillages réels,
//     présents pendant le calcul seulement : coque de verre (paroi WALL), volume du liquide jusqu'au niveau de
//     remplissage (lame d'air GAP contre la paroi : surfaces jamais confondues), couche de mousse au-dessus (beige mat,
//     diffusion sous la surface) et pellicule d'encre de l'étiquette ;
//   - l'environnement PMREM (boîtes à lumière, stage.ts) devient des sources vraies : le plafonnier et les boîtes de
//     reflets du verre (envBoxes), pondérés par l'ambiance (scene.environmentIntensity) ;
//   - le spot du rétroéclairage est sous le socle (opaque ici) : son flux passe dans le disque émissif.
// Bulles, gouttes et buée sont des effets d'écran : absentes, la buée devient une rugosité du verre.
import {
  ACESFilmicToneMapping, AgXToneMapping, BufferGeometry, Color, DoubleSide, Float32BufferAttribute, LatheGeometry, Mesh,
  MeshBasicMaterial, RectAreaLight, Vector2, Vector3, type CircleGeometry, type Light, type Material, type MeshPhysicalMaterial, type Object3D,
  type PerspectiveCamera, type Scene, type Texture, type WebGPURenderer,
} from 'three/webgpu';
import { BACKDROP_ONLY_LAYER, CLEAN_CAPTURE_LAYER } from '../glass/index.js';
import type { DecalLayout } from '../glass/surface.js';
import { FOIL_MATERIAL_TAG, TraceLabelMaps } from './traceLabelMaps.js';
import { ObjectFoilMaterial } from './objectFoil.js';
import { scatterLook, type GltfScatter } from './gltfPhysical.js';
import type { BottleScene } from './assemble.js';
import { plateLook, type PlateId } from './plates.js';
import { LIGHT_BOXES, PLATE_NORMAL_SCALE, type EnvBox, type PlateLook } from './stage.js';

import { loadMutracer, type MT } from './loadMutracer.js';
import { traceOf, type BakedLook, type MaterialXTrace } from './materialxTrace.js';
export type { MT };
export type OpenPBR = InstanceType<MT['OpenPBRMaterial']>;
type MTTexture = InstanceType<MT['Texture']>;
type RGB = [number, number, number];

/** Paroi du verre (m de scène, × 4 : 3,5 mm réels). */
const WALL = 0.014;
/** Lame d'air entre la paroi et le liquide (m). */
const GAP = 0.0015;
/** Décollement de la pellicule d'encre au-dessus du verre (m). */
const INK_LIFT = 0.0006;
/** Jeu entre le liquide et la couche de mousse posée dessus (m) : surfaces jamais confondues. */
const FOAM_GAP = 0.0002;
/** Segments de révolution de la coque et du liquide (ceux du verre, bottle.ts). */
const SEGMENTS = 128;

/**
 * Commandes de caméra synchronisées par mutracer (THREESync les met à jour à chaque tick, la boucle temps réel étant
 * arrêtée) : l'orbite, ou la caméra libre de la page. Gestes signalés par `start` et `end`.
 */
export interface PathTracerControls {
  update(deltaTime?: number): boolean | void;
  addEventListener(type: 'start' | 'end', listener: () => void): void;
  removeEventListener(type: 'start' | 'end', listener: () => void): void;
  readonly target: Vector3;
  enableDamping?: boolean;
  dampingFactor?: number;
}

export interface PathTracerContext {
  bs: BottleScene;
  renderer: WebGPURenderer;
  scene: Scene;
  camera: PerspectiveCamera;
  controls: PathTracerControls;
  host: HTMLElement;
  /** Boîtes de reflets du verre (réglages de la page) : sources vraies ici. */
  envBoxes: readonly EnvBox[];
  /** Buée effective sur le verre (0..1). */
  fog(): number;
  /** Plaque du socle. */
  plate(): PlateId;
  /** Distance de mise au point (m), celle de l'étage `dof` du temps réel. */
  focusDistance(): number;
  /** Changement d'état ou nouveaux échantillons (au plus 4 fois par seconde). */
  onUpdate(): void;
}

export type PathTracerStatus = 'off' | 'loading' | 'preparing' | 'compiling' | 'previewing' | 'converging' | 'denoising' | 'finished' | 'error';
export type PathTracerToneMapping = 'aces' | 'agx' | 'cineon' | 'reinhard' | 'linear';

/** Avancement du rendu : étape de préparation (avant la première image), puis accumulation des échantillons. */
export interface PathTracerProgress {
  /** 0..1 ; null : étape sans mesure (chargement du module). */
  value: number | null;
  /** Préparation (étape et pourcentage) ou échantillons accumulés. */
  label: string;
  /** Temps de l'accumulation en cours (ms), 0 avant le premier échantillon. */
  elapsedMs: number;
  /** Temps restant estimé (ms) d'après le débit mesuré ; null tant qu'il n'est pas mesurable. */
  etaMs: number | null;
}

export interface PathTracer {
  readonly active: boolean;
  readonly status: PathTracerStatus;
  /** Échantillons par pixel accumulés (image finale ; 0 pendant l'aperçu en mouvement). */
  readonly samples: number;
  readonly progress: PathTracerProgress;
  readonly error: string | null;
  /** Moteur et boucle mutracer en cours (tests et diagnostic), null hors calcul. */
  readonly session: { readonly engine: unknown; readonly loop: unknown } | null;
  /** Cible d'échantillons par pixel ; l'augmenter garde ceux déjà calculés. */
  maxSamples: number;
  /** Profondeur des chemins (rebonds) ; la changer relance le calcul. */
  bounces: number;
  /** Débruitage OIDN (progressif, puis final). */
  denoise: boolean;
  /** Part de la définition de l'écran calculée (0,25..1) ; la changer relance le calcul. */
  resolution: number;
  /**
   * Image du lancer de rayons, indépendante de celle du temps réel (reprise de lui à la première activation) : tone
   * mapping, exposition, bloom. Appliquée à la composition : les échantillons sont gardés.
   */
  toneMapping: PathTracerToneMapping;
  exposure: number;
  bloom: number;
  setActive(on: boolean): Promise<void>;
  /** Télécharge l'image finale (PNG, tone mapping compris). */
  exportPNG(): Promise<void>;
  /** Image affichée (PNG, tone mapping compris) ; null hors calcul. */
  capture(): Promise<Blob | null>;
}

/**
 * Conversion de la scène Studio pour un lancer de rayons : maillages de rendu ajoutés à la scène le temps du calcul et
 * correspondance des matériaux, partagés par les moteurs (ils voient ainsi la même bouteille, le même éclairage).
 */
export interface SceneConversion {
  /** Matériau converti ; null : maillage ignoré ; undefined : matériau three classique, sans conversion propre. */
  convertMaterial(src: Material): OpenPBR | null | undefined;
  /** null : lumière ignorée. */
  convertLight(l: Light): null | undefined;
  /** Relit les réglages de la page : maillages de rendu, valeurs des matériaux, intensité des boîtes. */
  tick(): void;
  /** Retire de la scène tout ce que la conversion y a ajouté. */
  dispose(): void;
  /** Matière MaterialX cuite pour Three GPU (null : pas de MaterialX, ou cuisson en cours ; elle démarre au premier appel). */
  bakedLook(m: OpenPBR): BakedLook | null;
}

export const PT_STATUS_LABEL: Record<PathTracerStatus, string> = {
  off: 'arrêté', loading: 'chargement du moteur…', preparing: 'préparation de la scène…', compiling: 'compilation des shaders…',
  previewing: 'aperçu (mouvement)', converging: 'calcul en cours', denoising: 'débruitage…', finished: 'terminé', error: 'erreur',
};
/** Étapes de préparation signalées par mutracer (événement `progress` du moteur). */
const STAGE_LABEL = { device: 'initialisation du GPU', bvh: 'structure d’accélération (BVH)', shaders: 'compilation des shaders' } as const;

// ------------------------------------------------------------------ géométrie de rendu de la bouteille

/** Normale sortante du profil en i (profil parcouru du fond vers le goulot, axe → bord → axe). */
function profileNormal(p: readonly Vector2[], i: number): Vector2 {
  const a = p[Math.max(0, i - 1)]!, b = p[Math.min(p.length - 1, i + 1)]!;
  const t = new Vector2(b.x - a.x, b.y - a.y).normalize();
  return new Vector2(t.y, -t.x);
}

/**
 * Profil décalé de `d` vers l'intérieur du volume. Les reliefs plus fins que `d` (bague du goulot, crans) feraient des
 * boucles : un point qui recule le long de la tangente du profil d'origine est retiré, puis le profil est lissé.
 */
function insetProfile(p: readonly Vector2[], d: number): Vector2[] {
  const n = p.length;
  const kept: Vector2[] = [];
  for (let i = 0; i < n; i++) {
    const q = p[i]!, nn = profileNormal(p, i);
    const r = new Vector2(i === 0 || i === n - 1 ? 0 : Math.max(0, q.x - nn.x * d), q.y - nn.y * d);
    const last = kept[kept.length - 1];
    const end = i === 0 || i === n - 1;
    if (!end && r.x < 1e-5) continue;   // point rabattu sur l'axe : révolution dégénérée
    if (last && !end && (r.x - last.x) * -nn.y + (r.y - last.y) * nn.x <= 1e-6) continue;
    kept.push(r);
  }
  for (let pass = 0; pass < 3; pass++) {
    const prev = kept.map((v) => v.clone());
    for (let i = 1; i < kept.length - 1; i++) kept[i]!.copy(prev[i - 1]!).add(prev[i]!).add(prev[i]!).add(prev[i + 1]!).multiplyScalar(0.25);
  }
  return kept;
}

/** Profil du liquide : `inner` coupé à la hauteur `h`, fermé par le disque de la surface. Null : bouteille vide. */
function liquidProfile(inner: readonly Vector2[], h: number): Vector2[] | null {
  const out: Vector2[] = [];
  for (let i = 0; i < inner.length; i++) {
    const q = inner[i]!;
    if (q.y < h) { out.push(q.clone()); continue; }
    const a = inner[i - 1];
    if (a) out.push(new Vector2(a.x + ((q.x - a.x) * (h - a.y)) / (q.y - a.y), h));
    break;
  }
  if (out.length < 2) return null;
  out.push(new Vector2(0, h));
  return out;
}

/** Profil d'une tranche de `inner` entre les hauteurs `y0` et `y1`, fermée par deux disques. Null : tranche vide. */
function sliceProfile(inner: readonly Vector2[], y0: number, y1: number): Vector2[] | null {
  const at = (a: Vector2, b: Vector2, y: number): Vector2 => new Vector2(a.x + ((b.x - a.x) * (y - a.y)) / (b.y - a.y), y);
  const out: Vector2[] = [new Vector2(0, y0)];
  for (let i = 1; i < inner.length; i++) {
    const a = inner[i - 1]!, b = inner[i]!;
    if (a.y < y0 && b.y >= y0) out.push(at(a, b, y0));
    if (b.y > y0 && b.y < y1) out.push(b.clone());
    if (a.y < y1 && b.y >= y1) { out.push(at(a, b, y1)); break; }
  }
  if (out.length < 3) return null;
  out.push(new Vector2(0, y1));
  return out;
}

/**
 * Pellicule d'encre : triangles du verre qui touchent le rectangle de l'étiquette, décollés de INK_LIFT, en UV de la
 * texture d'encre (0..1 sur le rectangle). Le rectangle est replié modulo 1 en u (layers.ts) : chaque triangle prend le
 * repli le plus proche du centre de l'étiquette.
 */
function inkSleeve(src: BufferGeometry, L: DecalLayout, foil: boolean): BufferGeometry {
  const pos = src.getAttribute('position'), nor = src.getAttribute('normal'), uv = src.getAttribute('uv');
  const index = src.getIndex();
  const P: number[] = [], N: number[] = [], T: number[] = [], tangents: number[] = [];
  const a = new Vector3(), b = new Vector3(), c = new Vector3(), u = new Vector3(), w = new Vector3(), n = new Vector3();
  const tris = (index ? index.count : pos.count) / 3;
  const uc = L.u0 + L.du / 2;
  for (let t = 0; t < tris; t++) {
    const ids = [0, 1, 2].map((k) => (index ? index.getX(3 * t + k) : 3 * t + k));
    const um = ids.reduce((s, i) => s + uv.getX(i), 0) / 3;
    const k = Math.round(um - uc);
    const s = ids.map((i) => (uv.getX(i) - L.u0 - k) / L.du), v = ids.map((i) => (uv.getY(i) - L.v0) / L.dv);
    if (Math.max(...s) < 0 || Math.min(...s) > 1 || Math.max(...v) < 0 || Math.min(...v) > 1) continue;
    const det = (s[1]! - s[0]!) * (v[2]! - v[0]!) - (s[2]! - s[0]!) * (v[1]! - v[0]!);
    if (foil && Math.abs(det) > 1e-12) {
      a.fromBufferAttribute(pos, ids[0]!);
      b.fromBufferAttribute(pos, ids[1]!).sub(a);
      c.fromBufferAttribute(pos, ids[2]!).sub(a);
      u.copy(b).multiplyScalar(v[2]! - v[0]!).addScaledVector(c, v[0]! - v[1]!).multiplyScalar(1 / det).normalize();
      w.copy(c).multiplyScalar(s[1]! - s[0]!).addScaledVector(b, s[0]! - s[2]!).multiplyScalar(1 / det).normalize();
    }
    ids.forEach((i, j) => {
      const nx = nor.getX(i), ny = nor.getY(i), nz = nor.getZ(i);
      P.push(pos.getX(i) + nx * INK_LIFT, pos.getY(i) + ny * INK_LIFT, pos.getZ(i) + nz * INK_LIFT);
      N.push(nx, ny, nz);
      T.push(s[j]!, v[j]!);
      if (foil) {
        if (Math.abs(det) <= 1e-12) {
          tangents.push(0, 0, 0, 0);
        } else {
          n.set(nx, ny, nz);
          a.copy(u).addScaledVector(n, -u.dot(n)).normalize();
          tangents.push(a.x, a.y, a.z, n.cross(a).dot(w) < 0 ? -1 : 1);
        }
      }
    });
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(P, 3));
  g.setAttribute('normal', new Float32BufferAttribute(N, 3));
  g.setAttribute('uv', new Float32BufferAttribute(T, 2));
  if (foil) g.setAttribute('tangent', new Float32BufferAttribute(tangents, 4));
  return g;
}

// ------------------------------------------------------------------ conversions

const rgb = (c: Color): RGB => [c.r, c.g, c.b];
/** Couleur d'un nœud uniform (colorNode d'un MeshBasicNodeMaterial piloté par uniform), sinon null. */
function uniformColor(node: unknown): Color | null {
  const v = (node as { value?: unknown } | null | undefined)?.value;
  return v instanceof Color ? v : null;
}
/** Couleur transmise `c` à la distance `dist` (Beer-Lambert) et diffusion σs : albédo de diffusion par canal. */
function scatterAlbedo(c: Color, dist: number, sigmaS: Vector3): RGB {
  const a = (k: number, s: number): number => { const mu = -Math.log(Math.max(k, 1e-4)) / Math.max(dist, 1e-4); return s > 0 ? s / (s + mu) : 0; };
  return [a(c.r, sigmaS.x), a(c.g, sigmaS.y), a(c.b, sigmaS.z)];
}

const TONE: Record<number, 'aces' | 'agx'> = { [ACESFilmicToneMapping]: 'aces', [AgXToneMapping]: 'agx' };

export function createPathTracer(ctx: PathTracerContext): PathTracer & { convertScene(M: MT): SceneConversion } {
  const { bs, renderer, scene, camera, controls, host } = ctx;
  const bottleMode = bs.object === null;
  let MT: MT | null = null;
  let status: PathTracerStatus = 'off';
  let error: string | null = null;
  let active = false;
  let maxSamples = 1024, bounces = 8, denoise = true, resolution = 1;
  /** Image (composition) : reprise du temps réel à la première activation (`imageSet`), puis propre au lancer de rayons. */
  let toneMapping: PathTracerToneMapping = 'aces', exposure = 1, bloom = 0, imageSet = false;
  /** Étape de préparation en cours (événement `progress`), null une fois l'accumulation commencée. */
  let stage: { name: keyof typeof STAGE_LABEL; value: number } | null = null;
  /** Accumulation en cours : début (premier échantillon), pour le temps écoulé et le débit. */
  const accum = { t0: 0, n0: 0, last: 0 };

  /** Demande d'activation en cours : avance à chaque bascule, pour écarter une activation dont le chargement a été doublé. */
  let request = 0;
  let session: { dispose(): void; loop: InstanceType<MT['RenderLoop']>; engine: InstanceType<MT['Engine']> } | null = null;

  let lastNotify = 0, notifyTimer = 0;
  const notify = (now = false): void => {
    const t = performance.now();
    if (now || t - lastNotify > 250) { lastNotify = t; clearTimeout(notifyTimer); ctx.onUpdate(); return; }
    clearTimeout(notifyTimer);
    notifyTimer = window.setTimeout(() => { lastNotify = performance.now(); ctx.onUpdate(); }, 250);
  };
  const setStatus = (s: PathTracerStatus): void => { if (s !== status) { status = s; notify(true); } };

  const denoiser = () => (denoise ? { type: 'oidn' as const, model: 'standard' as const, schedule: 'progressive' as const } : null);

  /** Débruitage appliqué à une boucle : un échec (OIDN introuvable) laisse le calcul non débruité. */
  const applyDenoiser = (loop: InstanceType<MT['RenderLoop']>): void => {
    loop.final.setDenoiser(denoiser()).catch((e: unknown) => console.warn('mutracer : débruitage indisponible', e));
  };

  function start(M: MT): void {
    // Canevas neuf à chaque calcul : engine.dispose() déconfigure le contexte WebGPU du précédent. Propre à la session :
    // sa destruction retire le sien, pas celui d'une autre.
    const canvas = Object.assign(document.createElement('canvas'), { className: 'pt-canvas' });
    canvas.style.pointerEvents = 'none';   // l'orbite reste sur le canevas temps réel, dessous
    host.append(canvas);
    // Construction ratée (moteur, synchronisation) : pas encore de session à détruire, le canevas est retiré ici.
    try { open(M, canvas); } catch (e) { canvas.remove(); throw e; }
  }

  function convertScene(M: MT): SceneConversion {
    // Rôles des matériaux de la scène (par identité) : ignorés, ou convertis par une fonction de rafraîchissement.
    const skip = new Set<Material>();
    const roles = new Map<Material, (m: OpenPBR) => void>();
    const converted = new Map<Material, OpenPBR>();
    const textures = new Map<Texture, { tex: MTTexture; version: number }>();
    /** Texture mutracer d'une texture three (image ou canvas) : relue quand three la marque à jour. */
    const texOf = (t: Texture, srgb: boolean, repeat = 1, repeatY = repeat): MTTexture => {
      let e = textures.get(t);
      if (!e) { e = { tex: new M.Texture(t.image as HTMLCanvasElement), version: t.version }; textures.set(t, e); }
      else if (e.version !== t.version) { e.version = t.version; e.tex.image = t.image as HTMLCanvasElement; e.tex.markUpdated(); }
      // Réglages écrits seulement s'ils changent : mutracer compare les tableaux de texture par identité (sinon le
      // calcul repartirait de zéro à chaque tick).
      const tex = e.tex;
      if (tex.flipY !== t.flipY) tex.flipY = t.flipY;
      if (tex.colorSpace !== (srgb ? 'srgb' : 'linear')) tex.colorSpace = srgb ? 'srgb' : 'linear';
      if (tex.uvScale[0] !== repeat || tex.uvScale[1] !== repeatY) tex.uvScale = [repeat, repeatY];
      return tex;
    };

    const glass = bs.glass, U = glass.glass, MED = U.medium, SC = U.scatter, D = glass.decalU;
    const glassLook = (m: OpenPBR, roughness: number, material = glass): void => {
      m.baseColor = [1, 1, 1];
      m.transmissionWeight = 1;
      if (bs.object?.eyewear) {
        m.baseColor = rgb(glass.color);
        // OpenPBR fallback for the coloured dielectric coating (the TSL angular node is not portable).
        m.baseMetalness = bs.object.eyewear.bronze ? 0 : .78;
        m.transmissionWeight = bs.object.eyewear.bronze ? U.transmission.value as number : .28;
      }
      m.specularIor = material.ior;
      m.specularRoughness = roughness;
      const optics = material.glass;
      const absorb = (optics.attenuationEnabled.value as number) > 0.5;
      m.transmissionColor = absorb ? rgb(optics.attenuationColor.value as Color) : [1, 1, 1];
      m.transmissionDepth = absorb ? (optics.attenuationDistance.value as number) : 0;
      const disp = optics.dispersion.value as number;
      m.transmissionDispersionScale = disp > 0 ? 1 : 0;
      m.transmissionDispersionAbbeNumber = disp > 0 ? Math.min(90, Math.max(10, 20 / disp)) : 20;
    };

    // Matériau node générique : valeurs scalaires du matériau (les nœuds TSL ne sont pas lisibles ici).
    const fromNode = (src: Material) => (m: OpenPBR): void => {
      // Carte holographique : la feuille équivalente porte le réseau que le graphe TSL cache.
      const foil = src.userData.traceFoil as ((m: OpenPBR, tex: (t: Texture, srgb: boolean) => MTTexture) => void) | undefined;
      if (foil) {
        m.doubleSided = src.side === DoubleSide;
        foil(m, texOf);
        return;
      }
      if (src instanceof ObjectFoilMaterial) {
        m.doubleSided = src.side === DoubleSide;
        src.trace(m, texOf);
        return;
      }
      const s = src as Material & Partial<{
        color: Color; roughness: number; metalness: number; emissive: Color; emissiveIntensity: number; clearcoat: number;
        clearcoatRoughness: number; transmission: number; ior: number; specularIntensity: number; sheen: number;
        sheenColor: Color; sheenRoughness: number; colorNode: unknown; isMeshBasicMaterial: boolean; isMeshPhysicalMaterial: boolean;
      }>;
      m.doubleSided = src.side === DoubleSide;
      if (s.isMeshBasicMaterial) {
        const c = uniformColor(s.colorNode) ?? s.color ?? new Color(1, 1, 1);
        const k = Math.max(c.r, c.g, c.b, 1e-6);
        m.unlit = true; m.baseWeight = 0; m.specularWeight = 0;
        m.emissionColor = [c.r / k, c.g / k, c.b / k]; m.emissionLuminance = k;
        return;
      }
      if (s.color) m.baseColor = rgb(s.color);
      m.specularRoughness = s.roughness ?? 0.5;
      m.baseMetalness = s.metalness ?? 0;
      const e = s.emissive, ei = s.emissiveIntensity ?? 1;
      const ek = e ? Math.max(e.r, e.g, e.b) : 0;
      m.emissionColor = ek > 0 && e ? [e.r / ek, e.g / ek, e.b / ek] : [1, 1, 1];
      m.emissionLuminance = ek * ei;
      if (s.isMeshPhysicalMaterial) {
        m.coatWeight = s.clearcoat ?? 0; m.coatRoughness = s.clearcoatRoughness ?? 0; m.coatIor = 1.5; m.coatDarkening = 0;
        m.transmissionWeight = s.transmission ?? 0; m.specularIor = s.ior ?? 1.5; m.specularWeight = s.specularIntensity ?? 1;
        m.fuzzWeight = s.sheen ?? 0; m.fuzzRoughness = s.sheenRoughness ?? 0.5; if (s.sheenColor) m.fuzzColor = rgb(s.sheenColor);
      }
    };

    // Plaque du socle : textures de plates.ts (même UV × répétition que le shader de stage.ts).
    const socleMat = bs.stage.materials.socle;
    let plate: { id: PlateId; look: PlateLook | null } = { id: ctx.plate(), look: null };
    const loadPlate = (id: PlateId): void => {
      plate = { id, look: null };
      void plateLook(id).then((look) => { if (plate.id === id) plate.look = look; }).catch(() => {});
    };
    loadPlate(plate.id);
    roles.set(socleMat, (m) => {
      fromNode(socleMat)(m);
      if (ctx.plate() !== plate.id) loadPlate(ctx.plate());
      const maps = plate.look?.maps, rep = plate.look?.repeat ?? 1;
      m.map = maps ? texOf(maps.color, true, rep) : undefined;
      m.roughnessMap = maps ? texOf(maps.roughness, false, rep) : undefined;
      m.normalMap = maps ? texOf(maps.normal, false, rep) : undefined;
      m.normalScale = [PLATE_NORMAL_SCALE, PLATE_NORMAL_SCALE];   // le vernis reste lisse (normale du coat sans carte)
    });

    // Canette imprimée : l'impression vit dans les nœuds TSL du corps (can.ts), que mutracer ne lit pas (la canette
    // sortait en aluminium nu). Ici, l'impression cuite sur l'UV du corps : couleur et carte métal / rugosité (G, B),
    // qui multiplient la couleur, le métal et la rugosité du matériau (posés à 1). Vernis : celui du matériau.
    const canPrint = bs.canPrint;
    if (canPrint) roles.set(canPrint.body, (m) => {
      fromNode(canPrint.body)(m);
      m.baseColor = [1, 1, 1]; m.baseMetalness = 1; m.specularRoughness = 1;
      m.map = texOf(canPrint.color, true);
      m.metallicRoughnessMap = texOf(canPrint.metalRough, false);
    });

    // Rétroéclairage : disque émissif, plus le flux du spot posé sous le socle (2π(1 − cos θ)·I réparti sur le disque).
    const disk = bs.stage.backlight.disk, spot = bs.stage.backlight.light;
    roles.set(disk.material as Material, (m) => {
      fromNode(disk.material as Material)(m);
      const r = (disk.geometry as CircleGeometry).parameters.radius;
      const area = Math.PI * r * r;
      m.emissionLuminance += (spot.intensity * 2 * Math.PI * (1 - Math.cos(spot.angle))) / (Math.PI * area);
    });

    // Rôles des maillages de la scène.
    const contents = bs.object?.barContents;
    for (const volume of [contents?.drink, ...(contents?.cubes ?? [])]) {
      if (volume) roles.set(volume.material, m => {
        glassLook(m, volume.material.roughness, volume.material);
        m.baseColor = rgb(volume.material.color);
        m.transmissionWeight = volume.material.glass.transmission.value as number;
      });
    }
    scene.traverse((o) => {
      const mesh = o as Mesh;
      if (!mesh.isMesh) return;
      for (const mat of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        if (mesh.layers.mask === 1 << BACKDROP_ONLY_LAYER || mesh.layers.mask === 1 << CLEAN_CAPTURE_LAYER || mesh.userData.realtimeOnly || mesh.name === 'bulles-co2' || mesh.name === 'bouffee-co2') skip.add(mat);
        else if (mat === glass) { if (bottleMode) skip.add(mat); else roles.set(mat, (m) => glassLook(m, glass.roughness)); }
        else if (mat.userData.subsurfaceLook) roles.set(mat, (m) => {   // fruits : profil de diffusion, mêmes paramètres que le temps réel
          fromNode(mat)(m);
          (mat.userData.subsurfaceLook as (o: OpenPBR, tex: (t: Texture, srgb: boolean) => MTTexture) => void)(m, texOf);
        });
        else if (mat.userData.reliefNormals) roles.set(mat, (m) => {   // relief gravé (bouton du flacon Lady Million)
          fromNode(mat)(m);
          m.normalMap = texOf((mat.userData.reliefNormals as () => Texture)(), false);
        });
        else if (mesh.name === 'liquide') roles.set(mat, (m) => {   // gouttes du débouchage
          m.transmissionWeight = 1; m.specularIor = MED.iorLiquid.value as number; m.specularRoughness = 0.02;
          m.transmissionColor = rgb(MED.liquidColor.value as Color); m.transmissionDepth = MED.liquidDistance.value as number;
        });
      }
    });

    // Bouteille de rendu : coque de verre, liquide, encre. Enfants du verre (même repère) ; le verre lui-même est ignoré.
    const added: Object3D[] = [];
    const proxy = (name: string, geo: BufferGeometry, look: (m: OpenPBR) => void): Mesh => {
      const mat = new MeshBasicMaterial();
      const mesh = new Mesh(geo, mat);
      mesh.name = `pt-${name}`;
      roles.set(mat, look);
      bs.glassMesh.add(mesh);
      added.push(mesh);
      return mesh;
    };
    let liquid: Mesh | null = null, foam: Mesh | null = null, liquidKey = '';
    let ink: Mesh | null = null, inkKey = '';
    let foilMaps: TraceLabelMaps | undefined;
    const shellLook = (m: OpenPBR): void => {
      const W = bs.wet.params;
      glassLook(m, Math.max(glass.roughness, ctx.fog() * W.fogRoughness));
    };
    if (bottleMode) {
      const profile = bs.bottle.profile;
      proxy('verre', bs.bottle.glass, shellLook);
      proxy('verre-int', new LatheGeometry(insetProfile(profile, WALL).reverse(), SEGMENTS), shellLook);
    }
    // Flacon Lady Million : paroi de la cavité, jus, pompe et tige en vrais volumes imbriqués.
    const inside = bs.object?.interior;
    if (inside) {
      proxy('cavite', inside.proxies.cavity, shellLook);
      proxy('tige', inside.proxies.tube, shellLook);
      proxy('jus', inside.proxies.juice, (m) => {
        m.baseColor = [1, 1, 1]; m.transmissionWeight = 1; m.specularRoughness = 0;
        m.specularIor = MED.iorLiquid.value as number;
        m.transmissionColor = rgb(inside.juice); m.transmissionDepth = inside.juiceDistance;
      });
      proxy('pompe', inside.proxies.pump, (m) => {
        m.baseColor = rgb(new Color(inside.pumpColor)); m.baseMetalness = 1; m.specularRoughness = 0.22;
      });
    }
    const drop = (mesh: Mesh | null): null => {
      if (mesh) { mesh.geometry.dispose(); mesh.removeFromParent(); added.splice(added.indexOf(mesh), 1); }
      return null;
    };
    /**
     * Liquide au niveau du milieu (repère du verre), surmonté de la bande de mousse (épaisseur du milieu) ; reconstruits
     * quand le niveau ou l'épaisseur changent. Mousse : beige mat (couleur de la mousse vue de dessus), diffusion sous la
     * surface (libre parcours court : la lumière y pénètre de quelques millimètres, bords adoucis).
     */
    const updateLiquid = (): void => {
      if (!bottleMode) return;
      const on = (MED.enabled.value as number) > 0.5;
      const h = on ? (MED.fillHeight.value as number) - bs.glassMesh.position.y : NaN;
      const th = on ? Math.max(0, MED.foamThickness.value as number) : 0;
      const key = on ? `${h.toFixed(4)}|${th.toFixed(4)}` : '';
      if (key === liquidKey) return;
      liquidKey = key;
      liquid = drop(liquid); foam = drop(foam);
      if (!on) return;
      const inner = insetProfile(bs.bottle.profile, WALL + GAP);
      const prof = liquidProfile(inner, th > 0 ? h - th : h);
      if (prof) liquid = proxy('liquide', new LatheGeometry(prof, SEGMENTS), (m) => {
        const c = MED.liquidColor.value as Color, dist = MED.liquidDistance.value as number;
        m.baseColor = [1, 1, 1]; m.transmissionWeight = 1; m.specularRoughness = 0;
        m.specularIor = MED.iorLiquid.value as number;
        m.transmissionColor = rgb(c); m.transmissionDepth = dist;
        m.transmissionScatter = scatterAlbedo(c, dist, SC.liquid.value as Vector3);
        m.transmissionScatterAnisotropy = SC.g.value as number;
      });
      const fprof = th > FOAM_GAP ? sliceProfile(inner, h - th + FOAM_GAP, h) : null;
      if (fprof) foam = proxy('mousse', new LatheGeometry(fprof, SEGMENTS), (m) => {
        const c = rgb(MED.foamTopColor.value as Color);
        m.baseColor = c;
        m.specularRoughness = 0.45; m.specularWeight = 0.5;   // film humide des bulles : reflet faible et diffus
        m.subsurfaceWeight = 1; m.subsurfaceColor = c;
        m.subsurfaceRadius = 0.004; m.subsurfaceRadiusScale = [1, 0.85, 0.6];
      });
    };
    /** Encre : pellicule reconstruite quand le rectangle de l'étiquette change. */
    const updateInk = (): void => {
      if (!bottleMode) return;
      const L = bs.label, on = L !== null && (D.enabled.value as number) > 0.5;
      const label = bs.labelLayers;
      const foil = [...label.used].some(f => f !== 'mat' && f !== 'brillant' && f !== 'fluo' && f !== 'irise' && f !== 'metal');
      const key = on && L ? `${L.u0}|${L.v0}|${L.du}|${L.dv}|${foil}` : '';
      if (key === inkKey) return;
      inkKey = key;
      if (ink) { ink.geometry.dispose(); ink.removeFromParent(); added.splice(added.indexOf(ink), 1); ink = null; }
      if (!on || !L) return;
      ink = proxy('encre', inkSleeve(bs.bottle.glass, L, foil), (m) => {
        const atlas = (t: Texture, srgb = false): MTTexture => {
          const tex = texOf(t, srgb);
          tex.wrapS = tex.wrapT = 'clamp-to-edge';
          return tex;
        };
        const c = D.inkColor.value as Color;
        m.mapAlphaUsage = 'alpha'; m.alphaMode = 'blend';
        m.baseColor = [Math.min(1, c.r), Math.min(1, c.g), Math.min(1, c.b)];
        m.map = atlas(label.ink, true);
        m.specularRoughness = 0.35;
        if (foil || label.used.has('metal')) {
          foilMaps ??= new TraceLabelMaps();
          foilMaps.update(label, L);
          m.metallicRoughnessMap = atlas(foilMaps.material);
          m.baseMetalness = m.specularRoughness = 1;
        } else {
          m.metallicRoughnessMap = undefined;
          m.baseMetalness = 0;
        }
        if (foil && foilMaps) {
          const w = L.widthM * 0.25, h = L.heightM * 0.25;
          m.map = atlas(foilMaps.color, true);
          m.specularColor = [w / (1 + w), h / (1 + h), FOIL_MATERIAL_TAG];
          m.specularColorMap = atlas(label.finish);
          m.specularWeightMap = atlas(foilMaps.center(label));
          m.normalMap = label.used.has('emboss') ? atlas(foilMaps.normal) : undefined;
        }
      });
    };
    updateLiquid();
    updateInk();

    // Boîtes de l'environnement sans RectAreaLight (plafonnier) et boîtes de reflets : sources vraies. Une boîte à
    // diffuseur (soft) a une luminance en cloche : moyenne (1 − soft/2)² de celle du centre.
    const target = new Vector3(0, bs.stage.targetY, 0);
    const boxes: { light: RectAreaLight; base: number }[] = [];
    for (const b of [...LIGHT_BOXES.filter((x) => !x.rect), ...ctx.envBoxes] as readonly EnvBox[]) {
      const base = b.intensity * (1 - (b.soft ?? 0) / 2) ** 2;
      const l = new RectAreaLight(0xffffff, base, b.w, b.h);
      l.name = 'pt-boite';
      l.position.set(b.pos[0], b.pos[1], b.pos[2]);
      l.lookAt(target);
      bs.stage.group.add(l);
      added.push(l);
      boxes.push({ light: l, base });
    }

    /** GLB : milieu diffusant (KHR_materials_scatter), lu à la conversion pour suivre un changement de variante. */
    const scatterRole = (src: Material) => (m: OpenPBR): void => {
      const s = src as MeshPhysicalMaterial;
      fromNode(src)(m);
      Object.assign(m, scatterLook(src.userData.gltfScatter as GltfScatter));
      if (s.map) m.map = texOf(s.map, true);
      if (s.roughnessMap) m.roughnessMap = texOf(s.roughnessMap, false);
      if (s.normalMap) { m.normalMap = texOf(s.normalMap, false); m.normalScale = [s.normalScale.x, s.normalScale.y]; }
    };
    /**
     * Matière MaterialX d'un objet importé : constantes OpenPBR et graphe du traducteur de Mutracer, posés une fois prêts
     * (les tableaux réécrits à chaque image relanceraient le calcul). Avant : matériau par défaut, le temps de la lecture.
     */
    const materialXTraces = new Map<OpenPBR, MaterialXTrace>();
    const materialXRole = (src: Material, trace: MaterialXTrace) => {
      let applied = false;
      return (m: OpenPBR): void => {
        materialXTraces.set(m, trace);
        if (applied) return;
        const ready = trace.mutracer(M.Texture as never);
        if (!ready) return;
        Object.assign(m, ready.values);
        if (ready.graph) m.graph = ready.graph as never;
        m.doubleSided = src.side === DoubleSide;
        applied = true;
      };
    };
    const convertMaterial = (src: Material): OpenPBR | null | undefined => {
      if (src.userData.realtimeOnly || skip.has(src)) return null;
      const trace = traceOf(src);
      const role = roles.get(src) ?? (trace ? materialXRole(src, trace) : null) ?? (src.userData.gltfScatter ? scatterRole(src) : null)
        ?? ((src as { isNodeMaterial?: boolean }).isNodeMaterial ? fromNode(src) : null);
      if (!role) return undefined;   // matériau three classique (objets GLB) : conversion de mutracer
      let m = converted.get(src);
      if (!m) {
        m = new M.OpenPBRMaterial();
        const reliefOf = src.userData.holoRelief as (() => { normal: Texture; repeat: [number, number]; foil: boolean } | null) | undefined;
        const update = reliefOf ? (out: OpenPBR) => {
          role(out);
          const relief = reliefOf();
          const physical = src as MeshPhysicalMaterial;
          out.coatWeight = physical.clearcoat;
          out.coatRoughness = physical.clearcoatRoughness;
          const normal = relief ? texOf(relief.normal, false, ...relief.repeat) : undefined;
          out.normalMap = relief?.foil ? normal : undefined;
          out.coatNormalMap = normal;
        } : role;
        converted.set(src, m); roles.set(src, update); update(m);
      }
      return m;
    };
    const convertLight = (l: Light): null | undefined => (l === spot || l === bs.glassInterior?.light ? null : undefined);
    const tick = (): void => {
      updateLiquid();
      updateInk();
      for (const [src, m] of converted) roles.get(src)?.(m);
      for (const b of boxes) b.light.intensity = b.base * scene.environmentIntensity;
    };
    const dispose = (): void => {
      foilMaps?.dispose();
      for (const o of added) {
        o.removeFromParent();
        const mesh = o as Mesh;
        if (mesh.isMesh) { if (mesh.geometry !== bs.bottle.glass) mesh.geometry.dispose(); (mesh.material as Material).dispose(); }
        else (o as RectAreaLight).dispose();
      }
    };
    const bakedLook = (m: OpenPBR): BakedLook | null => materialXTraces.get(m)?.threeGpu(renderer as WebGPURenderer) ?? null;
    return { convertMaterial, convertLight, tick, dispose, bakedLook };
  }

  function open(M: MT, canvas: HTMLCanvasElement): void {
    const engine = new M.Engine({ canvas, backend: 'webgpu' });
    const offError = engine.on('error', (e) => { error = e.message; notify(true); });
    const offProgress = engine.on('progress', (p) => { stage = { name: p.stage, value: p.progress }; notify(); });
    const conversion = convertScene(M);
    const { convertMaterial, convertLight } = conversion;

    // Avant THREESync : maillages de rendu et valeurs des matériaux (même tick). Après : objectif sur la caméra convertie.
    class StudioSync extends M.Sync {
      override update(): void {
        // Canevas à la définition de l'écran ; la part calculée est `resolution` (Render.resolutionScale).
        const r = host.getBoundingClientRect(), k = Math.min(window.devicePixelRatio, 2);
        const w = Math.max(1, Math.floor(r.width * k)), h = Math.max(1, Math.floor(r.height * k));
        if (canvas.width !== w || canvas.height !== h) this.engine.display.setSize(w, h);
        conversion.tick();
        const d = this.engine.display;
        if (d.toneMapping !== toneMapping) d.toneMapping = toneMapping;
        if (d.toneMappingExposure !== exposure) d.toneMappingExposure = exposure;
        if (d.bloomIntensity !== bloom) d.bloomIntensity = bloom;
      }
    }
    class LensSync extends M.Sync {
      override update(): void {
        const cam = this.engine.camera;
        if (!cam) return;
        const lens = bs.image.lens;
        if (bs.image.currentFlags?.lens) {
          // Capteur recadré au format de l'image, comme l'étage `lens` (lens.ts) : 36 × 24 mm.
          const aspect = camera.aspect;
          cam.fStop = lens.fNumber;
          cam.sensorHeight = aspect >= 1.5 ? 36 / aspect : 24;
          cam.metersPerUnit = lens.metersPerUnit;
          cam.focusDistance = ctx.focusDistance();
        } else cam.fStop = 0;
      }
    }
    const studioSync = new StudioSync(engine);
    const threeSync = new M.THREESync(engine, { scene, camera, controls, convertMaterial, convertLight });
    const lensSync = new LensSync(engine);
    const loop = new M.RenderLoop(engine, {
      sync: [studioSync, threeSync, lensSync],
      preview: { resolutionScale: 0.5, adaptiveResolution: { targetFrameMs: 33, minScale: 0.25 }, bounces: 4, bevel: false, dispersionWavelengths: 1, directLightCandidates: 2 },
      // Budget par tuile : celui par défaut (21 ms) donne jusqu'à deux fois moins d'échantillons sur le verre, pour la même image (bench:pathtracers).
      final: { maxSamples, bounces, resolutionScale: resolution, bevel: false, clamping: 16, batchSamples: true, timeBudgetMs: 200 },
    });
    applyDenoiser(loop);
    const offStatus = loop.on('status', ({ status: s }) => {
      if (s === 'previewing') accum.t0 = 0;   // mouvement : l'accumulation repartira de zéro
      setStatus(s);
    });
    const offSample = loop.on('sample', ({ samples }) => {
      const now = performance.now();
      if (accum.t0 === 0 || samples < accum.last) { accum.t0 = now; accum.n0 = samples; }
      accum.last = samples;
      stage = null;
      notify();
    });

    loop.start();

    session = {
      engine, loop,
      dispose() {
        offStatus(); offSample(); offError(); offProgress();
        loop.dispose(); threeSync.dispose(); studioSync.dispose(); lensSync.dispose();
        engine.dispose();
        conversion.dispose();
        canvas.remove();
      },
    };
  }

  return {
    convertScene,
    get active() { return active; },
    get status() { return status; },
    get samples() { return session?.loop.samples ?? 0; },
    get progress(): PathTracerProgress {
      const n = session?.loop.samples ?? 0;
      if (status === 'loading') return { value: null, label: 'chargement du moteur', elapsedMs: 0, etaMs: null };
      if (n === 0 && stage) {
        return { value: stage.value, label: `${STAGE_LABEL[stage.name]} · ${Math.round(stage.value * 100)} %`, elapsedMs: 0, etaMs: null };
      }
      if (n === 0) return { value: null, label: PT_STATUS_LABEL[status], elapsedMs: 0, etaMs: null };
      const now = performance.now();
      const elapsedMs = accum.t0 ? now - accum.t0 : 0;
      const done = n - accum.n0;
      const etaMs = n >= maxSamples ? 0 : done >= 2 && elapsedMs > 0 ? ((maxSamples - n) * elapsedMs) / done : null;
      return { value: Math.min(1, n / maxSamples), label: `${n} / ${maxSamples} échantillons`, elapsedMs, etaMs };
    },
    get error() { return error; },
    get session() { return session; },
    get maxSamples() { return maxSamples; },
    set maxSamples(v: number) { maxSamples = v; if (session) session.loop.final.maxSamples = v; notify(true); },
    get bounces() { return bounces; },
    set bounces(v: number) { bounces = v; if (session) session.loop.final.bounces = v; },
    get denoise() { return denoise; },
    set denoise(v: boolean) { denoise = v; if (session) applyDenoiser(session.loop); },
    get resolution() { return resolution; },
    set resolution(v: number) { resolution = v; if (session) session.loop.final.resolutionScale = v; },
    get toneMapping() { return toneMapping; },
    set toneMapping(v: PathTracerToneMapping) { toneMapping = v; },
    get exposure() { return exposure; },
    set exposure(v: number) { exposure = v; },
    get bloom() { return bloom; },
    set bloom(v: number) { bloom = v; },
    async setActive(on: boolean): Promise<void> {
      if (on === active) return;
      active = on;
      const req = ++request;
      if (!on) {
        session?.dispose(); session = null;
        stage = null; accum.t0 = 0;
        setStatus('off');
        return;
      }
      if (!imageSet) {
        imageSet = true;
        toneMapping = TONE[renderer.toneMapping] ?? 'aces';
        exposure = renderer.toneMappingExposure;
      }
      stage = null; accum.t0 = 0; accum.last = 0;
      error = null;
      setStatus('loading');
      try {
        MT ??= await loadMutracer();
        // Coupé pendant le chargement, ou coupé puis rallumé : la demande la plus récente démarre seule la session.
        if (req !== request) return;
        start(MT);
        setStatus('preparing');
      } catch (e) {
        if (req !== request) return;
        session?.dispose(); session = null;
        active = false;
        error = (e as Error).message;
        status = 'error';
        notify(true);
        console.error('mutracer :', e);
      }
    },
    async capture(): Promise<Blob | null> {
      return session ? session.engine.display.toBlob(session.loop.final) : null;
    },
    async exportPNG(): Promise<void> {
      if (!session) return;
      const blob = await session.engine.display.toBlob(session.loop.final);
      const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `studio-mutracer-${session.loop.samples}spp.png` });
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    },
  };
}
