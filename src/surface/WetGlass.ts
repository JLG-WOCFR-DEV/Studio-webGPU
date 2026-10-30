// Surface mouillée d'un verre : buée, gouttelettes et gouttes qui coulent, dans l'espace UV du mesh.
//
// Deux cartes GPU, mises à jour par des passes plein écran (QuadMesh) dans l'espace UV :
//   état   (ping-pong, RGBA16F) : r = buée f ∈ [0,1], g = couverture de microgouttes w ∈ [0,1],
//                                 b = hauteur des gouttelettes posées (mm), a = libre
//   hauteur (RGBA16F)           : r = hauteur d'eau totale (mm) = max(gouttelettes, gouttes mobiles)
// Les gouttes mobiles (≤ 64) sont simulées sur CPU, puis passées en tableaux d'uniforms ; elles balaient la buée
// et les gouttelettes sur leur trajet (capsule).
//
// Gravité locale (C12) : une carte d'écoulement 64×64, construite sur CPU, donne en chaque texel la gravité projetée
// sur la surface (direction en mètres-UV, intensité = norme ∈ [0, 1]) et la longueur du parallèle de chaque ligne v.
// Les gouttes lisent la carte (bilinéaire) à leur position : elles ralentissent quand la surface devient plate.
// Les passes GPU gardent une seule métrique, celle du plus grand parallèle (le corps de la bouteille) : les cellules
// de Voronoï et les capsules sont donc comprimées en u là où la surface se rétrécit (limite, voir le README).
//
// Couture (option wrapU, vraie pour la bouteille) : positions modulo 1 en u ; les différences en u sont ramenées
// dans [−0,5 ; 0,5[ avant conversion en mètres ; les cellules de Voronoï sont en nombre entier sur la circonférence.
//
// Physique visée, pas une simulation de fluide : la buée est une couche de gouttelettes sous-résolues
// (diffusion → flou + voile blanc + reflet mat), les gouttes visibles sont des calottes d'eau qui dévient la lumière.
// Échelle artistique `scale` : la plaque du lab fait 2,2 m ; à l'échelle réelle une goutte de 2 mm ferait 1 px.
import {
  RenderTarget, HalfFloatType, RGBAFormat, LinearFilter, RepeatWrapping, MeshBasicNodeMaterial, QuadMesh, NoBlending,
  Vector2, Vector3, Vector4, Color, type BufferAttribute, type Mesh, type WebGPURenderer, type Texture,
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
/** Résolution de la carte d'écoulement (CPU). */
const FLOW_N = 64;
/** Deux faces sont dans la même « nappe » si leurs normales font moins de ~37°. */
const SHEET_COS = 0.8;
/** Pied du verre (C15) : sous cette hauteur v, là où la gravité projetée est faible, une goutte descend à FOOT_SPEED. */
const FOOT_V = 0.12;
/** Vitesse de descente au pied (m/s, dans le sens de −v) : elle atteint le bord en quelques secondes. */
const FOOT_SPEED = 0.03;

export interface WetOptions {
  /** Résolution des cartes (carré). */
  size: number;
  /** Graine du générateur (déterministe pour les tests). */
  seed: number;
  /** Couture en u (surface périodique, ex. bouteille) : positions et voisinages modulo 1 en u. */
  wrapU: boolean;
  /** Givre fin au fragment (paramètres `grain`, `grainCell`) ; faux : graphe du verre inchangé. */
  grain: boolean;
  /** Masques d'affichage de la buée et des gouttes (`setShow`) ; faux : graphe du verre inchangé. */
  show: boolean;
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
  /**
   * Rugosité des reflets de la buée dense, si elle diffère de `fogRoughness` (qui floute aussi la transmission) : un voile
   * plus rugueux en reflet qu'en transmission étale les boîtes en taches larges et douces. Négatif : `fogRoughness`.
   */
  fogSheen: number;
  /**
   * Givre [0, 1] (C12) : pilote ensemble la buée cible (≥ 0,9·givre), la couverture initiale de microgouttes
   * (0,9·givre à la remise à zéro), la nucléation et le relief des microgouttes. Les effets visibles (voile, givre fin,
   * reflet, nucléation, relief) suivent un givre « apparent » qui rejoint ce paramètre avec l'inertie de la buée
   * (`frostLevel`) : un curseur qu'on pousse fait monter le givre en quelques secondes, pas d'un coup.
   * 0 = sans givre : résultats de la v2.6 inchangés.
   */
  frost: number;
  /**
   * Gain du reflet des gouttes (C20) : multiplie l'intensité du reflet, 0,6 × givre (1 = valeur de la v2.6, au bit près).
   * Ne touche que le reflet (uniform glint) : la forme et la position des gouttes sont inchangées.
   */
  glint: number;
  /**
   * Givre fin [0, 1] (option `grain`) : semis de microgouttelettes sous la taille des cellules de la carte, calculé
   * au fragment ; il s'éteint quand une cellule couvre moins de ~2 px. Multiplié par min(1, 2,5 × givre).
   */
  grain: number;
  /** Taille des cellules du givre fin (m, unités de la scène ; l'échelle `scale` ne s'applique pas). */
  grainCell: number;
}

export const WET_DEFAULTS: WetParams = {
  fogTarget: 0, condensation: 0.5, evaporation: 0.15, rain: 0, nucleation: 0,
  // Buée : la diffusion par des gouttelettes de 10–50 µm est surtout vers l'avant → la lumière traverse,
  // floutée ; seule une petite part repart en arrière (voile blanc). D'où une opacité faible.
  scale: 2.5, lensDepth: 0.25, fogOpacity: 0.22, fogRoughness: 0.75, fogSheen: -1, frost: 0, glint: 1,
  grain: 1, grainCell: 0.004,
};

interface Drop {
  x: number; y: number; px: number; py: number; r: number; vx: number; vy: number; stuck: number; phase: number; grow: number;
  /** Chemin parcouru depuis la dernière gouttelette posée (m) et seuil de la prochaine (m). */
  trail: number; nextTrail: number;
  /** Vrai une fois la goutte sortie par le bas (v < 0,02) : l'événement n'est émis qu'une fois. */
  ended: boolean;
  /** Âge (s) : une goutte qui naît gonfle à partir de rien (pas d'apparition d'un bloc). */
  age: number;
}

/** Une goutte naissante gonfle de 0 à sa taille en ce temps (s). */
const DROP_FADE_S = 0.6;
/**
 * Cellule des microgouttes (m, × échelle). Fixe : elle dépendait du givre, et chaque changement du givre redessinait
 * tout le semis (les gouttelettes sautaient d'un coup ailleurs). La densité vient de la couverture, pas de la grille.
 */
const CELL_M = 0.0027;
/** Taux de rattrapage du givre apparent (1/s) : montée = a + b × condensation, descente = a + b × évaporation. */
const FROST_RISE = [0.3, 0.6] as const;
const FROST_FALL = [0.2, 0.8] as const;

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

function makeRT(size: number, wrapU: boolean): RenderTarget {
  const rt = new RenderTarget(size, size, {
    type: HalfFloatType, format: RGBAFormat, depthBuffer: false, generateMipmaps: false,
    minFilter: LinearFilter, magFilter: LinearFilter,
  });
  if (wrapU) rt.texture.wrapS = RepeatWrapping;
  return rt;
}

// ------------------------------------------------------------------ carte d'écoulement (CPU)

interface FlowEntry { nx: number; ny: number; nz: number; area: number; gx: number; gy: number; mu: number; mv: number }
interface FlowMap {
  /** Composantes de la gravité projetée (espace mètres-UV, vecteur moyen pondéré par l'aire), par texel. */
  vx: Float32Array; vy: Float32Array;
  /** Longueur du parallèle (m par unité de u) pour chaque ligne v. */
  rowMU: Float32Array;
  /** Plus grand parallèle (m) : métrique des passes GPU en u. */
  cMax: number;
  /** Longueur de la courbe méridienne (m) : métrique en v. */
  mV: number;
}

function clampIndex(i: number): number { return Math.min(Math.max(i, 0), FLOW_N - 1); }

/**
 * Carte d'écoulement : pour chaque triangle, gravité (0, −1, 0) projetée sur le plan de la face, exprimée sur les
 * tangentes unitaires dP/du et dP/dv (espace mètres-UV). Rasterisée dans une grille 64×64 (les triangles sans centre
 * de texel reçoivent le texel de leur barycentre). Quand plusieurs faces recouvrent un texel (solide fermé : UV
 * superposées), seule la nappe de la face la plus grande est gardée (normales à moins de ~37°).
 */
function buildFlow(mesh: Mesh): FlowMap {
  const N = FLOW_N;
  const g = mesh.geometry, pos = g.attributes.position as BufferAttribute | undefined, uvA = g.attributes.uv as BufferAttribute | undefined;
  if (!pos || !uvA) throw new Error('WetGlass : le mesh n\'a pas d\'UV');
  mesh.updateWorldMatrix(true, false);
  const idx = g.index, nT = idx ? idx.count / 3 : pos.count / 3;
  const cells: FlowEntry[][] = Array.from({ length: N * N }, () => []);
  const P = [new Vector3(), new Vector3(), new Vector3()];
  const uvs: Array<[number, number]> = [[0, 0], [0, 0], [0, 0]];
  const e1 = new Vector3(), e2 = new Vector3(), nrm = new Vector3(), dPdu = new Vector3(), dPdv = new Vector3();
  const tu = new Vector3(), tv = new Vector3(), gt = new Vector3();
  for (let t = 0; t < nT; t++) {
    for (let k = 0; k < 3; k++) {
      const i = idx ? idx.getX(3 * t + k) : 3 * t + k;
      P[k]!.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
      uvs[k]![0] = uvA.getX(i); uvs[k]![1] = uvA.getY(i);
    }
    e1.subVectors(P[1]!, P[0]!); e2.subVectors(P[2]!, P[0]!); nrm.crossVectors(e1, e2);
    const twiceArea = nrm.length();
    if (twiceArea < 1e-12) continue;
    const area = twiceArea / 2; nrm.divideScalar(twiceArea);
    const [u0, v0] = uvs[0]!;
    const [u1, v1] = uvs[1]!;
    const [u2, v2] = uvs[2]!;
    const du1 = u1 - u0, dv1 = v1 - v0, du2 = u2 - u0, dv2 = v2 - v0;
    const det = du1 * dv2 - du2 * dv1;
    if (Math.abs(det) < 1e-14) continue;
    // [dP/du dP/dv] = [e1 e2] · inverse([du1 du2; dv1 dv2])
    dPdu.set(0, 0, 0).addScaledVector(e1, dv2 / det).addScaledVector(e2, -dv1 / det);
    dPdv.set(0, 0, 0).addScaledVector(e1, -du2 / det).addScaledVector(e2, du1 / det);
    const mu = dPdu.length(), mv = dPdv.length();
    if (mu < 1e-12 || mv < 1e-12) continue;
    tu.copy(dPdu).divideScalar(mu); tv.copy(dPdv).divideScalar(mv);
    // gravité (0, −1, 0) projetée sur le plan de la face : g − (g·n)·n, avec g·n = −n.y
    gt.set(0, -1, 0).addScaledVector(nrm, nrm.y);
    const ga = gt.dot(tu), gb = gt.dot(tv);
    const entry: FlowEntry = { nx: nrm.x, ny: nrm.y, nz: nrm.z, area, gx: ga, gy: gb, mu, mv };
    // rasterisation dans la grille (coordonnées de texel)
    const gx = [u0 * N, u1 * N, u2 * N], gy = [v0 * N, v1 * N, v2 * N];
    const i0 = clampIndex(Math.floor(Math.min(gx[0]!, gx[1]!, gx[2]!))), i1 = clampIndex(Math.floor(Math.max(gx[0]!, gx[1]!, gx[2]!)));
    const j0 = clampIndex(Math.floor(Math.min(gy[0]!, gy[1]!, gy[2]!))), j1 = clampIndex(Math.floor(Math.max(gy[0]!, gy[1]!, gy[2]!)));
    const denom = (gy[1]! - gy[2]!) * (gx[0]! - gx[2]!) + (gx[2]! - gx[1]!) * (gy[0]! - gy[2]!);
    let hits = 0;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const cx = i + 0.5, cy = j + 0.5;
      const l0 = ((gy[1]! - gy[2]!) * (cx - gx[2]!) + (gx[2]! - gx[1]!) * (cy - gy[2]!)) / denom;
      const l1 = ((gy[2]! - gy[0]!) * (cx - gx[2]!) + (gx[0]! - gx[2]!) * (cy - gy[2]!)) / denom;
      const l2 = 1 - l0 - l1;
      if (l0 >= -1e-9 && l1 >= -1e-9 && l2 >= -1e-9) { cells[j * N + i]!.push(entry); hits++; }
    }
    if (hits === 0) {
      const ci = clampIndex(Math.floor((gx[0]! + gx[1]! + gx[2]!) / 3)), cj = clampIndex(Math.floor((gy[0]! + gy[1]! + gy[2]!) / 3));
      cells[cj * N + ci]!.push(entry);
    }
  }
  const vx = new Float32Array(N * N), vy = new Float32Array(N * N);
  const rowSum = new Float64Array(N), rowCnt = new Float64Array(N);
  let mvSum = 0, mvCnt = 0;
  for (let k = 0; k < N * N; k++) {
    const L = cells[k]!;
    if (L.length === 0) continue;
    let dom = L[0]!;
    for (const e of L) if (e.area > dom.area) dom = e;
    let sx = 0, sy = 0, sA = 0, smu = 0, smv = 0;
    for (const e of L) {
      if (e.nx * dom.nx + e.ny * dom.ny + e.nz * dom.nz < SHEET_COS) continue;
      sx += e.gx * e.area; sy += e.gy * e.area; sA += e.area; smu += e.mu * e.area; smv += e.mv * e.area;
    }
    if (sA <= 0) continue;
    vx[k] = sx / sA; vy[k] = sy / sA;
    const j = Math.floor(k / N);
    rowSum[j]! += smu / sA; rowCnt[j]! += 1;
    mvSum += smv / sA; mvCnt++;
  }
  if (mvCnt === 0) throw new Error('WetGlass : aucune face exploitable (carte d\'écoulement vide)');
  const rowMU = new Float32Array(N);
  for (let j = 0; j < N; j++) rowMU[j] = rowCnt[j]! > 0 ? rowSum[j]! / rowCnt[j]! : NaN;
  // lignes sans donnée (bords de la grille) : valeur de la ligne la plus proche
  for (let j = 0; j < N; j++) if (Number.isNaN(rowMU[j])) {
    let s = j; while (s > 0 && Number.isNaN(rowMU[s])) s--;
    let e = j; while (e < N - 1 && Number.isNaN(rowMU[e])) e++;
    rowMU[j] = Number.isNaN(rowMU[s]!) ? rowMU[e]! : Number.isNaN(rowMU[e]!) ? rowMU[s]! : (j - s <= e - j ? rowMU[s]! : rowMU[e]!);
  }
  let cMax = 0;
  for (const m of rowMU) cMax = Math.max(cMax, m);
  return { vx, vy, rowMU, cMax, mV: mvSum / mvCnt };
}

/** Interpolation bilinéaire d'une carte N×N (lignes v, colonnes u). Couture : bouclage en u si wrapU. */
function bilinear(map: Float32Array, u: number, v: number, wrapU: boolean): number {
  const N = FLOW_N;
  const fx = u * N - 0.5, fy = Math.min(Math.max(v * N - 0.5, 0), N - 1);
  const i0 = Math.floor(fx), tx = fx - i0, j0 = Math.floor(fy), ty = fy - j0;
  const wi = (i: number): number => (wrapU ? ((i % N) + N) % N : clampIndex(i));
  const a = wi(i0), b = wi(i0 + 1), c = clampIndex(j0), d = clampIndex(j0 + 1);
  const at = (i: number, j: number): number => map[j * N + i]!;
  return (1 - ty) * ((1 - tx) * at(a, c) + tx * at(b, c)) + ty * ((1 - tx) * at(a, d) + tx * at(b, d));
}

export class WetGlass {
  readonly params: WetParams = { ...WET_DEFAULTS };
  readonly drops: Drop[] = [];
  /** Métrique des passes GPU : mètres du plus grand parallèle (u) et de la courbe méridienne (v). */
  readonly metersPerUV: Vector2;
  /** Couture en u (surface périodique). */
  readonly wrapU: boolean;
  private readonly flowX: Float32Array;
  private readonly flowY: Float32Array;
  private readonly rowMU: Float32Array;
  private readonly dripListeners: ((u: number) => void)[] = [];
  private dripCount = 0;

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
  private readonly fogSheenU = ru(-1);
  /** Couture (0/1), nombre de cellules en u (entier, couture), givre, gain de hauteur des microgouttes. */
  private readonly wrapOnU = ru(0);
  private readonly nUU = ru(1);
  private readonly frostU = ru(0);
  /** Givre apparent : rejoint `params.frost` avec l'inertie de la buée ; pilote tout ce qui se voit. */
  private frostLevel = 0;
  private readonly dropletGainU = ru(300);
  /** Reflet des gouttes : direction de la lumière (monde, unitaire, vers la lumière) et intensité. */
  private readonly lightDirU = ru(new Vector3(0, 1, 0));
  private readonly glintU = ru(0);
  /** Givre fin : taille de cellule (m) et intensité. */
  private readonly grainU = ru(new Vector2(0.004, 0));
  private readonly grainOn: boolean;
  private readonly showU = ru(new Vector2(1, 1));
  private readonly showOn: boolean;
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
    this.wrapU = options.wrapU === true;
    this.grainOn = options.grain === true;
    this.showOn = options.show === true;
    this.rand = rng(options.seed ?? 1234);
    const flow = buildFlow(mesh);
    this.flowX = flow.vx; this.flowY = flow.vy; this.rowMU = flow.rowMU;
    this.metersPerUV = new Vector2(flow.cMax, flow.mV);
    this.metersU = ru(this.metersPerUV.clone());
    this.texelU = ru(new Vector2(1 / size, 1 / size));
    this.wrapOnU.value = this.wrapU ? 1 : 0;
    this.state = [makeRT(size, this.wrapU), makeRT(size, this.wrapU)];
    this.height = makeRT(size, this.wrapU);
    this.state[0].texture.name = 'wet.state.a'; this.state[1].texture.name = 'wet.state.b'; this.height.texture.name = 'wet.height';
    this.updateQuads = [this.buildUpdate(this.state[0].texture), this.buildUpdate(this.state[1].texture)];
    this.stateRead = texture(this.state[0].texture);
    this.heightQuad = this.buildHeight();
    this.clear();
  }

  // ------------------------------------------------------------------ passes GPU

  /** Différence de positions (u, v) convertie en mètres ; en u ramenée dans [−0,5 ; 0,5[ si la couture est active. */
  private wrapVec(d: T): T {
    const du = select(this.wrapOnU.greaterThan(0.5), d.x.sub(floor(d.x.add(0.5))), d.x);
    return vec2(du, d.y).mul(this.metersU);
  }

  /** Facteur de rythme local de la buée, moyenne ≈ 1 : 0,35 + 1,3 × bruit (deux octaves, périodique en u). */
  private patch(p: T): T {
    const hash = (c: T): T => fract(sin(dot(c, vec2(127.1, 311.7))).mul(43758.5453));
    const octave = (nx: number, ny: number, k: number): T => {
      const g = vec2(p.x.mul(nx), p.y.mul(ny)).add(k);
      const i = floor(g), f = g.sub(i);
      const w = f.mul(f).mul(f.mul(-2.0).add(3.0));
      // indice en u replié sur nx cellules : le bruit raccorde à la couture
      const cx = (o: number): T => i.x.add(o).sub(float(nx).mul(floor(i.x.add(o).sub(k).div(nx))));
      const h = (ox: number, oy: number): T => hash(vec2(cx(ox), i.y.add(oy)));
      const a = h(0, 0).add(h(1, 0).sub(h(0, 0)).mul(w.x));
      const b = h(0, 1).add(h(1, 1).sub(h(0, 1)).mul(w.x));
      return a.add(b.sub(a).mul(w.y));
    };
    const n = octave(5, 8, 0).mul(0.65).add(octave(11, 17, 0).mul(0.35));
    return n.mul(1.3).add(0.35);
  }

  /** Mise à jour de l'état (buée, microgouttes, gouttelettes de pluie) à partir de l'état précédent. */
  private buildUpdate(prevTex: Texture): QuadMesh {
    const m = new MeshBasicNodeMaterial({ depthTest: false, depthWrite: false });
    m.blending = NoBlending;
    m.outputNode = Fn(() => {
      // toVar() : sans lui, TSL émet une sous-expression partagée à son premier usage — dans une boucle ou une
      // branche qui peut ne pas tourner — et elle vaut 0 ailleurs (piège 1, _COMMUN.md).
      const p = uv().toVar();
      const prev = texture(prevTex, p).level(float(0));
      const f = float(prev.r).toVar(), w = float(prev.g).toVar(), b = float(prev.b).toVar();
      const target = this.fogTargetU;
      // buée : relaxation vers la cible (condensation si elle monte, évaporation si elle descend). Le rythme varie par
      // plaques (bruit de valeur à deux octaves, périodique en u) : la buée prend d'abord par îlots qui s'étendent et se
      // rejoignent, comme sur un vrai verre froid, au lieu de monter partout à la fois.
      const rate = select(target.greaterThan(f), this.condU, this.evapU).mul(this.patch(p)).toVar('wetRate');
      f.assign(target.add(f.sub(target).mul(exp(rate.mul(this.dtU).negate()))));
      // microgouttes : la buée dense coalesce lentement ; elles s'évaporent quand la buée disparaît (givre : beaucoup moins)
      w.addAssign(this.dtU.mul(this.nucU).mul(f).mul(float(0.7).sub(w).max(0.0)));
      w.subAssign(this.dtU.mul(this.evapU).mul(target.oneMinus()).mul(this.frostU.oneMinus()).mul(w));
      b.subAssign(this.dtU.mul(this.evapU).mul(0.2).mul(target.oneMinus()).mul(b));
      // impacts (pluie et gouttelettes posées par les traînées) : calottes posées dans b (mm)
      Loop({ start: int(0), end: int(this.impactCountU), type: 'int', condition: '<' }, ({ i }: T) => {
        const imp = this.impactU.element(i);
        const d = length(this.wrapVec(p.sub(imp.xy))).toVar();
        const r = imp.z;
        const h = r.mul(550.0).mul(sqrt(max(float(1).sub(d.mul(d).div(r.mul(r))), 0.0)));
        b.assign(max(b, h));
        // une goutte qui tombe essuie la buée sous elle
        f.mulAssign(step(r, d));
      });
      // gouttes mobiles : la capsule balayée depuis la frame précédente essuie tout (traînée claire)
      Loop({ start: int(0), end: int(this.dropCountU), type: 'int', condition: '<' }, ({ i }: T) => {
        const A = this.dropAU.element(i), B = this.dropBU.element(i);
        const ab = this.wrapVec(A.xy.sub(B.xy)).toVar();
        const rel = this.wrapVec(p.sub(B.xy)).toVar();
        const t = clamp(dot(rel, ab).div(max(dot(ab, ab), 1e-12)), 0.0, 1.0);
        const d = length(rel.sub(ab.mul(t))).toVar();
        If(d.lessThan(A.z.mul(0.95)), () => {
          f.assign(0.0);
          w.assign(min(w, 0.12)); // traînée : quelques gouttelettes résiduelles
          b.assign(0.0);
        });
      });
      // essuyage (pointeur) : brush = (u, v, rayon m, force)
      If(this.brushU.w.greaterThan(0.0), () => {
        const d = length(this.wrapVec(p.sub(this.brushU.xy)));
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
      const st = this.stateRead.sample(p).level(float(0)).toVar();
      const cs = this.cellU;
      const wrapOn = this.wrapOnU.greaterThan(0.5);
      // Grille de Voronoï : g.x = u · Nx (Nx = nombre de cellules en u : entier avec couture, C/cs sinon), g.y = v · mV / cs.
      // Un pas de g.x vaut sx = C / Nx mètres, un pas de g.y vaut cs mètres.
      const C = this.metersU.x, mVn = this.metersU.y;
      const Nx = select(wrapOn, this.nUU, C.div(cs)).toVar('wetNx');
      const sx = C.div(Nx).toVar('wetSx');
      const g = vec2(p.x.mul(Nx), p.y.mul(mVn).div(cs)).toVar('wetG');
      const gi = floor(g).toVar('wetGi');
      const hs = float(0).toVar();
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const c = gi.add(vec2(dx, dy));
        const cw = vec2(select(wrapOn, c.x.sub(Nx.mul(floor(c.x.div(Nx)))), c.x), c.y);
        const center = c.add(vec2(hash(cw, 0), hash(cw, 7)).mul(0.7).add(0.15));
        const dgx = g.x.sub(center.x);
        const dgxw = select(wrapOn, dgx.sub(Nx.mul(floor(dgx.div(Nx).add(0.5)))), dgx);
        const d = length(vec2(dgxw.mul(sx), g.y.sub(center.y).mul(cs)));
        // croissance : une gouttelette naît quand la couverture dépasse son seuil (hash 29), puis grossit sur 0,2 de
        // couverture (rayon de 40 % à 100 %, hauteur de 0 au plein) ; elle apparaissait d'un bloc
        const grow = smoothstep(hash(cw, 29), hash(cw, 29).add(0.2), st.g).mul(step(0.001, st.g));
        const r = cs.mul(float(0.16).add(hash(cw, 13).mul(0.3))).mul(grow.mul(0.6).add(0.4));
        hs.assign(max(hs, r.mul(this.dropletGainU).mul(sqrt(max(float(1).sub(d.mul(d).div(r.mul(r))), 0.0))).mul(grow)));
      }
      hs.assign(max(hs, st.b));
      // gouttes mobiles : calotte étirée vers l'arrière selon la vitesse
      Loop({ start: int(0), end: int(this.dropCountU), type: 'int', condition: '<' }, ({ i }: T) => {
        const A = this.dropAU.element(i), B = this.dropBU.element(i);
        const rel = this.wrapVec(p.sub(A.xy)).toVar();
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

  /** Buée visée effective : la buée réglée, et au moins le givre. */
  private get fogTarget(): number { return Math.max(this.params.fogTarget, this.params.frost); }

  /** Rayon critique de décrochage (m) pour une intensité de gravité b ∈ [0, 1] : plus petit si la surface est verticale. */
  private rCritAt(b: number): number { return 0.0022 * this.params.scale / Math.sqrt(Math.max(b, 0.05)); }

  /** Gravité locale au point (u, v) : direction (mètres-UV, unitaire) et intensité. */
  flowAt(u: number, v: number): { dx: number; dy: number; b: number } {
    const x = bilinear(this.flowX, u, v, this.wrapU), y = bilinear(this.flowY, u, v, this.wrapU);
    const b = Math.hypot(x, y);
    return b > 1e-9 ? { dx: x / b, dy: y / b, b } : { dx: 0, dy: -1, b: 0 };
  }

  /** Longueur du parallèle (m par unité de u) à la hauteur v : métrique locale du CPU. */
  metersLocal(v: number): number {
    const N = FLOW_N, fy = Math.min(Math.max(v * N - 0.5, 0), N - 1), j0 = Math.floor(fy), ty = fy - j0;
    const a = this.rowMU[clampIndex(j0)]!, b = this.rowMU[clampIndex(j0 + 1)]!;
    return a + (b - a) * ty;
  }

  private spawnU(): number { return this.wrapU ? this.rand() : 0.02 + 0.96 * this.rand(); }

  private spawn(x: number, y: number, r: number): void {
    if (this.drops.length >= MAX_DROPS) {
      // remplace la plus petite goutte immobile
      let k = -1, rmin = Infinity;
      this.drops.forEach((d, i) => { if (d.stuck > 0 || Math.hypot(d.vx, d.vy) < 1e-4) { if (d.r < rmin) { rmin = d.r; k = i; } } });
      if (k < 0 || rmin > r) return;
      this.drops.splice(k, 1);
    }
    this.drops.push({
      x, y, px: x, py: y, r, vx: 0, vy: 0, stuck: 0, phase: this.rand() * 6.28, grow: 0,
      trail: 0, nextTrail: r * (0.8 + 1.6 * this.rand()), ended: false, age: 0,
    });
  }

  /** Ajoute une goutte (UV, rayon m) — API du lab et des tests. */
  addDrop(u: number, v: number, radius: number): void { this.spawn(u, v, radius); }

  /** Essuie au point (UV) au prochain update ; rayon en m, force ∈ [0, 1]. */
  wipe(u: number, v: number, radius = 0.05, strength = 1): void { this.brush = new Vector4(u, v, radius, strength); }

  /** Abonnement à la fin de coulure : u (∈ [0, 1]) de chaque goutte qui sort par le bas (v < 0,02), une fois par goutte. */
  onDripEnd(cb: (u: number) => void): () => void {
    this.dripListeners.push(cb);
    return () => { const i = this.dripListeners.indexOf(cb); if (i >= 0) this.dripListeners.splice(i, 1); };
  }

  /** Nombre de gouttes sorties par le bas depuis la création. */
  get drips(): number { return this.dripCount; }

  /**
   * Remet le verre à zéro. Givre : la couverture de microgouttes part de 0,9 × givre (bouteille sortie du froid).
   */
  clear(): void {
    this.drops.length = 0; this.fogLevel = 0; this.pendingImpacts.length = 0;
    const r = this.renderer, prev = r.getRenderTarget(), pc = r.getClearColor(new Color()), pa = r.getClearAlpha();
    const w0 = 0.9 * this.params.frost;
    this.frostLevel = this.params.frost;
    try {
      for (const t of this.state) { r.setRenderTarget(t); r.setClearColor(new Color(0, w0, 0), 0); r.clear(); }
      r.setRenderTarget(this.height); r.setClearColor(0x000000, 0); r.clear();
    } finally { r.setRenderTarget(prev); r.setClearColor(pc, pa); }
    this.quiet = 0;
  }

  private step(dt: number): void {
    const P = this.params, sc = P.scale, C = this.metersPerUV.x, mV = this.metersPerUV.y, area = C * mV;
    const wrap = this.wrapU;
    // givre apparent : rejoint le givre réglé (montée au rythme de la condensation, descente à celui de l'évaporation)
    const up = P.frost > this.frostLevel;
    const kF = up ? FROST_RISE[0] + FROST_RISE[1] * P.condensation : FROST_FALL[0] + FROST_FALL[1] * P.evaporation;
    this.frostLevel = P.frost + (this.frostLevel - P.frost) * Math.exp(-kF * dt);
    const F = this.frostLevel;
    // perles de givre (C12, b) : gouttes rondes immobiles (r < rc), posées en impacts ; nombre ∝ givre × buée × surface
    let nBead = 120 * F * this.fogLevel * area * dt;
    while (nBead > 0) {
      if (nBead < 1 && this.rand() > nBead) break;
      nBead -= 1;
      const u = this.spawnU(), v = 0.02 + 0.96 * this.rand();
      const r = (0.0008 + 0.0014 * this.rand() ** 2) * sc;
      if (this.pendingImpacts.length < MAX_IMPACTS) this.pendingImpacts.push(new Vector4(u, v, r, 0));
    }
    // pluie : impacts ; les gros deviennent des gouttes simulées, les petits restent posés (carte b)
    let nImp = P.rain * area * dt;
    while (nImp > 0) {
      if (nImp < 1 && this.rand() > nImp) break;
      nImp -= 1;
      const u = this.spawnU(), v = 0.02 + 0.96 * this.rand();
      const r = (0.0004 + 0.0018 * this.rand() ** 2) * sc;
      if (r > this.rCritAt(this.flowAt(u, v).b) * 0.75) this.spawn(u, v, r);
      else if (this.pendingImpacts.length < MAX_IMPACTS) this.pendingImpacts.push(new Vector4(u, v, r, 0));
    }
    // condensation : des gouttes naissent dans la buée dense (plus nombreuses avec le givre) et grossissent jusqu'à couler
    let nNuc = P.nucleation * area * this.fogLevel * (1 + 3 * F) * dt;
    while (nNuc > 0) {
      if (nNuc < 1 && this.rand() > nNuc) break;
      nNuc -= 1;
      const u = wrap ? this.rand() : 0.03 + 0.94 * this.rand(), v = 0.03 + 0.94 * this.rand();
      // sous le décrochage : la goutte naît petite (et gonfle de rien, DROP_FADE_S), grossit avec la buée, puis coule
      // (traînée claire). Elle naissait juste au-dessus du décrochage : une grosse goutte surgissait et filait aussitôt.
      const rc0 = this.rCritAt(this.flowAt(u, v).b);
      this.spawn(u, v, rc0 * (0.55 + 0.2 * this.rand()));
      const d = this.drops[this.drops.length - 1];
      if (d) d.grow = 0.0009 * sc * (0.6 + this.rand());
    }
    for (const d of this.drops) {
      d.px = d.x; d.py = d.y;
      d.age += dt;
      if (d.grow > 0) d.r += d.grow * dt * this.fogLevel;
      // pied (C15) : là où la gravité projetée est tombée (v < FOOT_V, intensité < 0,5 : le fond de la bouteille), la goutte
      // ne peut plus décrocher ni fondre ; elle descend droit à FOOT_SPEED jusqu'au bord (v < 0,02) et émet onDripEnd.
      const fl0 = this.flowAt(d.x, d.y);
      const foot = d.y < FOOT_V && fl0.b < 0.5;
      const fl = foot ? { dx: 0, dy: -1, b: 1 } : fl0, B = fl.b;
      const rc = this.rCritAt(B);
      const mUL = this.metersLocal(d.y);
      const sliding = d.r > rc || foot;
      let speed = 0;
      if (sliding) {
        if (foot) speed = FOOT_SPEED;
        else if (d.stuck > 0) d.stuck -= dt;
        else {
          speed = Math.min(0.6, 0.06 + 40 * (d.r - rc)) * B;
          if (this.rand() < dt * 1.2) d.stuck = 0.08 + 0.35 * this.rand(); // glisser-arrêter
        }
      }
      // errance latérale : la goutte suit les irrégularités du verre (aucune au pied)
      d.phase += dt * (2 + 6 * this.rand()) * (speed > 0 ? 1 : 0);
      const wob = foot ? 0 : 0.35 * Math.sin(d.phase) + 0.15 * Math.sin(d.phase * 2.7 + 1.3);
      const dx = fl.dx - wob * fl.dy, dy = fl.dy + wob * fl.dx, dl = Math.hypot(dx, dy) || 1;
      const k = 1 - Math.exp(-10 * dt);
      d.vx += (speed * dx / dl - d.vx) * k; d.vy += (speed * dy / dl - d.vy) * k;
      d.x += d.vx * dt / mUL; d.y += d.vy * dt / mV;
      if (wrap) d.x -= Math.floor(d.x);
      // volume : la traînée en laisse une partie ; la buée et les microgouttes en apportent
      const sp = Math.hypot(d.vx, d.vy), dist = sp * dt;
      if (dist > 0 && !foot) {
        const gain = 0.5 * this.fogLevel + (P.rain > 0 ? 0.4 : 0);
        const v3 = d.r ** 3 + dist * d.r * d.r * (gain - 0.35) * 0.9;
        d.r = Math.cbrt(Math.max(v3, 0));
      }
      // traînée perlée (C12) : une gouttelette posée à intervalles irréguliers, 2,5 rayons derrière la goutte (hors de
      // la capsule de la frame suivante, donc conservée)
      if (sp > 1e-6) {
        d.trail += dist;
        if (d.trail >= d.nextTrail) {
          d.trail = 0; d.nextTrail = d.r * (0.8 + 1.6 * this.rand());
          const D = 2.5 * d.r, ux = d.vx / sp, uy = d.vy / sp;
          if (this.pendingImpacts.length < MAX_IMPACTS) {
            this.pendingImpacts.push(new Vector4(d.x - ux * D / mUL, d.y - uy * D / mV, (0.0004 + 0.0006 * this.rand()) * sc, 0));
          }
        }
      }
      // fin de coulure (C12, F) : sortie par le bas, événement émis une seule fois
      if (!d.ended && d.y < 0.02 && d.vy < 0) {
        d.ended = true; this.dripCount++;
        const u = wrap ? d.x - Math.floor(d.x) : Math.min(Math.max(d.x, 0), 1);
        for (const f of this.dripListeners) f(u);
      }
    }
    // fusion (n ≤ 64 : quadratique)
    for (let i = 0; i < this.drops.length; i++) for (let j = i + 1; j < this.drops.length; j++) {
      const a = this.drops[i]!, b = this.drops[j]!;
      let dxu = a.x - b.x;
      if (wrap) dxu -= Math.round(dxu);
      const dm = Math.hypot(dxu * C, (a.y - b.y) * mV);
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
    const fogT = this.fogTarget;
    const rate = fogT > this.fogLevel ? P.condensation : P.evaporation;
    this.fogLevel = fogT + (this.fogLevel - fogT) * Math.exp(-rate * dt);
  }

  /** Avance la simulation de dt secondes et met à jour les cartes. */
  update(dt: number): void {
    dt = Math.min(Math.max(dt, 0), 1 / 20);
    const P = this.params;
    this.step(dt);
    // uniforms
    this.dtU.value = dt;
    this.fogTargetU.value = this.fogTarget; this.condU.value = P.condensation; this.evapU.value = P.evaporation;
    this.frostU.value = P.frost;
    // coalescence lente (dizaines de secondes) : les gouttelettes visibles n'apparaissent que si la buée dure ;
    // avec le givre, la couverture se renouvelle (équilibre w ≈ 0,5)
    const F = this.frostLevel;
    this.nucU.value = 0.03 * (0.5 + Math.min(2, P.condensation)) * (1 + 9 * F);
    const cs = P.scale * CELL_M;
    this.cellU.value = cs;
    this.nUU.value = Math.max(4, Math.round(this.metersPerUV.x / cs));
    this.dropletGainU.value = 300 * (1 + F);
    this.glintU.value = 0.6 * F * P.glint;
    (this.grainU.value as Vector2).set(P.grainCell, P.grain * Math.min(1, 2.5 * F));
    this.lensU.value = P.lensDepth; this.fogRoughU.value = P.fogRoughness; this.fogSheenU.value = P.fogSheen;
    // voile du givre : la buée dense réduit la transmission (le reste devient le diffus éclairé du matériau, C12)
    this.fogOpU.value = P.fogOpacity + (0.75 - P.fogOpacity) * F;
    const n = Math.min(this.drops.length, MAX_DROPS);
    for (let i = 0; i < n; i++) {
      const d = this.drops[i]!;
      const fl = this.flowAt(d.x, d.y);
      const sp = Math.hypot(d.vx, d.vy);
      const dir = sp > 1e-5 ? [d.vx / sp, d.vy / sp] : [fl.dx, fl.dy];
      // naissance : la goutte gonfle de rien (rayon affiché, et capsule d'essuyage avec lui)
      const t = Math.min(1, d.age / DROP_FADE_S), born = t * t * (3 - 2 * t);
      this.dropA[i]!.set(d.x, d.y, d.r * born, 1 + Math.min(2.5, sp * 8));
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
    const P2 = this.params;
    const active = n > 0 || ni > 0 || hadBrush || P2.rain > 0 || P2.frost > 0 || (P2.nucleation > 0 && this.fogLevel > 0.05)
      || Math.abs(this.fogLevel - this.fogTarget) > 0.002;
    this.quiet = active ? 0 : this.quiet + 1;
  }

  /** Direction de la lumière principale (monde, vers la lumière) pour le reflet des gouttes. */
  setLight(dir: Vector3): void { (this.lightDirU.value as Vector3).copy(dir).normalize(); }

  /**
   * Affichage (option `show`) : buée et givre (x), gouttes et traînées (y), de 0 à 1. La simulation n'est pas touchée :
   * réafficher montre l'état courant.
   */
  setShow(fog: number, drops: number): void { (this.showU.value as Vector2).set(fog, drops); }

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
      lensDepth: this.lensU, fogOpacity: this.fogOpU, fogRoughness: this.fogRoughU, fogSheen: this.fogSheenU, enabled: this.enabledU,
      lightDir: this.lightDirU, glint: this.glintU,
      ...(this.grainOn ? { grain: this.grainU } : {}),
      ...(this.showOn ? { show: this.showU } : {}),
    };
  }

  dispose(): void {
    for (const t of [...this.state, this.height]) t.dispose();
    for (const q of [...this.updateQuads, this.heightQuad]) (q.material as MeshBasicNodeMaterial).dispose();
  }
}
