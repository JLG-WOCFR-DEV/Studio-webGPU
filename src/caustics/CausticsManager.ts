import {
  OrthographicCamera, PerspectiveCamera, Box3, RenderTarget, Vector2, HalfFloatType, FloatType, RGBAFormat, NearestFilter, LinearFilter, Scene, Mesh,
  InstancedBufferGeometry, BufferAttribute, StorageBufferAttribute, MeshBasicNodeMaterial, QuadMesh, NoBlending, AdditiveBlending,
  BackSide, FrontSide, DoubleSide, Color, Vector3, Matrix4, TSL,
  type WebGPURenderer, type DirectionalLight, type PointLight, type Object3D, type Material, type Node, type Texture, type ComputeNode,
} from 'three/webgpu';
import {
  Fn, If, vec2, vec3, vec4, float, uniform, texture, positionWorld, normalWorld, refract, normalize, dot,
  length, max, min, clamp, abs, exp, log, pow, sqrt, select, varyingProperty, storage, instanceIndex, vertexIndex,
  uint, PI, renderGroup, mix,
} from 'three/tsl';
import { GlassMaterial } from '../glass/GlassMaterial.js';

const { diffuseContribution } = TSL;

/** Layer sur lequel les sources de caustiques sont rendues depuis la lumière (jamais vu par les caméras applicatives). */
export const CAUSTICS_LAYER = 29;

export interface CausticsOptions {
  /** Résolution des cartes vues depuis la lumière (carré). */
  mapSize: number;
  /** Nombre de rayons par côté de la grille réfractée. */
  gridSize: number;
  /** Demi-taille (unités monde) de la zone couverte par la caméra de lumière. */
  extent: number;
  /** Centre de la zone couverte. */
  center: Vector3;
  /** Plafond du rapport d'aires (évite les points infinis aux caustiques dégénérées). [heuristique] */
  maxRatio: number;
  /** Dispersion RGB des caustiques (3 grilles au lieu d'une). */
  dispersion: boolean;
  /** Demi-angle (degrés) du cône de lumière : 0.25 = soleil (diamètre angulaire ≈ 0,5°). 0 = une seule direction. */
  softness: number;
  /** Accumulation temporelle de la carte E (une direction du cône par update). Sans effet si softness = 0. */
  accumulate: boolean;
  /**
   * Spectre continu : à chaque update accumulé, les trois tracés tirent leur longueur d'onde dans leur tiers du spectre
   * au lieu de trois indices fixes (rouge, moyen, bleu). Les franges deviennent un dégradé (rouge, jaune, blanc, cyan,
   * bleu) au lieu de trois images décalées, pour le même nombre de tracés. Sans effet hors accumulation.
   */
  spectrum: boolean;
  /** Facteur sur l'écart d'indice des caustiques (1 = celui du verre) ; > 1 : franges exagérées. [artistique] */
  dispersionScale: number;
}

const DEFAULTS: CausticsOptions = { mapSize: 1024, gridSize: 384, extent: 2.5, center: new Vector3(0, 0.6, 0), maxRatio: 4000, dispersion: true, softness: 0.25, accumulate: true, spectrum: false, dispersionScale: 1 };
/** Tracés de la grille : (canal écrit rgb, indice k) ; les trois premiers sont rouge, moyen, bleu, le dernier sans dispersion. */
const BANDS: readonly (readonly [number, number, number, number])[] = [[1, 0, 0, -1], [0, 1, 0, 0], [0, 0, 1, 1], [1, 1, 1, 0]];
/** Nombre d'or conjugué : tirage de la longueur d'onde, indépendant des suites du cône et du décalage de grille. */
const PHI = 0.6180339887498949;
/**
 * Poids rgb de la position κ ∈ [−1, 1] du spectre (−1 rouge, +1 bleu) : rouge et bleu en rampes sur leur moitié, vert en
 * chapeau. Barycentres en κ : −2/3, 0, +2/3 ; d'où le facteur 1,5 sur l'indice, qui garde l'écart rouge-bleu des tracés fixes.
 */
const spectrumRGB = (q: number): [number, number, number] => [Math.max(-q, 0), 0.5 * (1 - Math.abs(q)), Math.max(q, 0)];

/** Âge au-delà duquel la carte accumulée est considérée convergée. */
const CONVERGED_AGE = 32;
/** Poids maximal de l'historique (fenêtre effective ≈ 20 frames). */
const H_MAX = 0.95;
/** Séquence R2 (Roberts) : faible discrépance 2D. */
const R2_A = 0.7548776662466927, R2_B = 0.5698402909980532;
/**
 * Splat : un triangle déformé dont le plus grand côté fait moins de FOOT_EDGE pixels de la carte E dépose toute son
 * énergie dans le pixel qui contient son barycentre (petit triangle autour du centre de ce pixel : couverture
 * exactement 1, même quand des milliers de ces triangles s'empilent au foyer) ; un triangle plus long mais de
 * hauteur < MIN_HEIGHT px est épaissi à cette hauteur (base = plus grand côté). Au foyer, les triangles deviennent
 * bien plus petits que le pas sous-pixel du rasteriseur (1/256 px sur GPU) : dégénérés, ils n'étaient pas dessinés
 * et leur énergie disparaissait (−10 % du splat sur une boule, E max divisé par 2,5). L'énergie d'un triangle reste
 * aire_départ × poids : seule sa forme change. [heuristique : seuils]
 */
const FOOT_EDGE = 2, MIN_HEIGHT = 1;

/**
 * Cartes de positions/normales en Float32 (lecture au plus proche) : en demi-flottant, l'erreur sur une
 * position (~0.002 à 2.5 unités) atteint ~15 % du pas de grille et bruite le rapport d'aires.
 * Carte E en HalfFloat filtrée (lue en bilinéaire par les récepteurs).
 */
function rt(size: number, kind: 'geometry' | 'irradiance', filterable32: boolean): RenderTarget {
  const geo = kind === 'geometry';
  // Géométrie : Float32, filtrage linéaire si 'float32-filterable' (sinon au plus proche) — un sommet de grille
  // tombe entre deux texels ; le plus proche décale les triangles d'un sous-pixel et bruite le rapport d'aires.
  const f = geo ? (filterable32 ? LinearFilter : NearestFilter) : LinearFilter;
  return new RenderTarget(size, size, { type: geo ? FloatType : HalfFloatType, format: RGBAFormat, minFilter: f, magFilter: f, generateMipmaps: false, depthBuffer: geo });
}

/** Matériau de passe : écrit un vec4 calculé dans la cible (pas d'éclairage, pas de tone mapping). */
function passMaterial(output: Node, side: typeof FrontSide | typeof BackSide = FrontSide): MeshBasicNodeMaterial {
  const m = new MeshBasicNodeMaterial({ side });
  m.outputNode = output;
  return m;
}

interface SourcePass { front: MeshBasicNodeMaterial; frontParams: MeshBasicNodeMaterial; tint: MeshBasicNodeMaterial; back: MeshBasicNodeMaterial; backNormal: MeshBasicNodeMaterial }

/**
 * Caustiques par carte de lumière (directionnelle ou ponctuelle).
 *
 * Par frame, depuis la lumière :
 *   1. récepteurs : position monde de la première surface opaque (verres masqués)
 *   2. verres, faces avant : position ; normale + ior ; teinte
 *   3. verres, faces arrière : position ; normale (orientée vers l'intérieur)
 *   4. grille de rayons (compute, un rayon par sommet) : réfraction entrée → sortie (épaisseur estimée comme la
 *      passe arrière du verre), recherche du récepteur (3 itérations sur la carte de positions) ;
 *   5. splat additif des triangles déformés (chaque triangle lit ses trois rayons).
 *      Intensité = aire de départ / aire d'arrivée × transmission (Fresnel ×2, Beer-Lambert, teinte).
 * Résultat E(x) : 1 = lumière directe inchangée, < 1 ombre claire du verre, > 1 focalisation.
 * Les récepteurs ajoutent (E − 1) × diffus direct via receiverNode().
 */
export class CausticsManager {
  readonly options: CausticsOptions;
  readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 50);
  readonly pointCamera: PerspectiveCamera | null;
  readonly receivers: RenderTarget;
  readonly frontPos: RenderTarget;
  readonly frontNrm: RenderTarget;
  readonly frontTint: RenderTarget;
  readonly backPos: RenderTarget;
  readonly backNrm: RenderTarget;
  /** Carte d'éclairement E (rgb), dans l'espace de la lumière : la carte accumulée COURANTE (change à chaque update accumulé). */
  get map(): RenderTarget { return this.cur; }
  private _enabled = true;
  /** Active ou coupe les caustiques (met à jour l'uniforme immédiatement même si l'ordonnanceur saute update()). */
  get enabled(): boolean { return this._enabled; }
  set enabled(v: boolean) {
    this._enabled = v;
    this.enabledU.value = v ? 1 : 0;
    if (!v) this.wasEnabled = false;
  }
  /** Lab : 1 = poids de transmission forcé à 1 (test de conservation du splat). */
  readonly debugUnitWeight = uniform(0).setGroup(renderGroup);
  /** Lab : 1 = carte d'origine des rayons (rouge = perdu sans récepteur, bleu = réflexion totale interne, vert = arrivé). */
  readonly debugOrigin = uniform(0).setGroup(renderGroup);

  // Uniforms lus par le compute des rayons : groupe de rendu (rafraîchis à chaque appel, voir pièges du projet).
  private readonly lightDir = uniform(new Vector3(0, -1, 0)).setGroup(renderGroup);
  private readonly lightOrigin = uniform(new Vector3()).setGroup(renderGroup);
  private readonly tanHalfFov = uniform(0).setGroup(renderGroup);
  private readonly lightView = uniform(new Matrix4()).setGroup(renderGroup);
  /** Direction d'incidence des rayons dans le splat (perturbée dans le cône) ; lightDir reste l'axe de la caméra de lumière. */
  private readonly lightInc = uniform(new Vector3(0, -1, 0)).setGroup(renderGroup);
  private readonly lightColor = uniform(new Color(1, 1, 1)).setGroup(renderGroup);
  private readonly lightVP = uniform(new Matrix4()).setGroup(renderGroup);
  private readonly extentU = uniform(1).setGroup(renderGroup);
  private readonly enabledU = uniform(1).setGroup(renderGroup);
  private readonly dispersionU = uniform(0).setGroup(renderGroup);
  private readonly attColor = uniform(new Color(1, 1, 1)).setGroup(renderGroup);
  private readonly attDist = uniform(1).setGroup(renderGroup);
  private readonly attOn = uniform(0).setGroup(renderGroup);
  private readonly maxRatioU = uniform(40).setGroup(renderGroup);
  /** Par tracé : indice k (−1 rouge … +1 bleu, hors de ces bornes en spectre continu) et poids rgb écrit dans la carte E. */
  private readonly bandK = BANDS.map((b) => uniform(b[3]).setGroup(renderGroup));
  private readonly bandRGB = BANDS.map((b) => uniform(new Vector3(b[0], b[1], b[2])).setGroup(renderGroup));
  /**
   * Décalage de la grille de rayons, en cases. Sans lui, le bord de l'ombre du verre suit les cases de la grille et forme
   * des marches fixes ; décalé à chaque passe accumulée, il donne un bord lisse pour le même nombre de rayons.
   */
  private readonly gridShift = uniform(new Vector2()).setGroup(renderGroup);
  /** Rayons de la grille, partagés par les tracés successifs : (xy arrivée, xy départ) dans le repère de la lumière ; poids rgb. */
  private readonly rayPos: StorageBufferAttribute;
  private readonly rayW: StorageBufferAttribute;
  private readonly rayPasses: ComputeNode[] = [];

  private readonly receiverMat: MeshBasicNodeMaterial;
  private readonly accA: RenderTarget;
  private readonly accB: RenderTarget;
  private readonly frameE: RenderTarget;
  private cur: RenderTarget;
  private readonly hU = uniform(0);
  private readonly blendQuads: { quad: QuadMesh; target: RenderTarget }[] = [];
  private readonly eTexNodes: { value: Texture }[] = [];
  private _age = 0;
  private sig: number[] | null = null;
  private wasEnabled = false;
  private readonly splatScene = new Scene();
  private readonly splatMeshes: Mesh[] = [];
  private readonly passes = new Map<Mesh, SourcePass>();
  private readonly sources: Mesh[] = [];
  private readonly savedMats: (Material | Material[])[] = [];
  private readonly savedVis: boolean[] = [];
  private readonly clear = new Color();

  constructor(readonly renderer: WebGPURenderer, options: Partial<CausticsOptions> = {}, pointSource = false) {
    this.pointCamera = pointSource ? new PerspectiveCamera(95, 1, 0.01, 50) : null;
    this.options = { ...DEFAULTS, ...options, center: (options.center ?? DEFAULTS.center).clone() };
    const s = this.options.mapSize;
    const f32 = renderer.hasFeature('float32-filterable');
    this.receivers = rt(s, 'geometry', f32);
    this.frontPos = rt(s, 'geometry', f32);
    this.frontNrm = rt(s, 'geometry', f32);
    this.frontTint = rt(s, 'geometry', f32);
    this.backPos = rt(s, 'geometry', f32);
    this.backNrm = rt(s, 'geometry', f32);
    this.accA = rt(s, 'irradiance', f32);
    this.accB = rt(s, 'irradiance', f32);
    this.frameE = rt(s, 'irradiance', f32);
    this.accA.texture.name = 'caustics.E'; this.accB.texture.name = 'caustics.E.b'; this.frameE.texture.name = 'caustics.E.frame';
    this.cur = this.accA;
    // E_acc = mix(E_frame, E_prev, h) ; deux passes fixes (A→B, B→A) : aucune permutation de texture dans les matériaux de passe.
    for (const [prev, target] of [[this.accA, this.accB], [this.accB, this.accA]] as const) {
      const m = new MeshBasicNodeMaterial({ depthTest: false, depthWrite: false });
      m.blending = NoBlending;
      m.outputNode = mix(texture(this.frameE.texture).level(float(0)), texture(prev.texture).level(float(0)), this.hU);
      this.blendQuads.push({ quad: new QuadMesh(m), target });
    }
    this.receiverMat = passMaterial(vec4(positionWorld, 1.0));
    this.maxRatioU.value = this.options.maxRatio;
    const n = this.options.gridSize;
    this.rayPos = new StorageBufferAttribute(new Float32Array(n * n * 4), 4);
    this.rayW = new StorageBufferAttribute(new Float32Array(n * n * 4), 4);
    this.buildSplat();
  }

  /** Enregistre un mesh de verre comme source de caustiques (lit ior, teinte, atténuation de son GlassMaterial). */
  addSource(mesh: Mesh): void {
    if (!(mesh.material instanceof GlassMaterial)) throw new TypeError('addSource : GlassMaterial requis');
    const g = mesh.material;
    mesh.layers.enable(CAUSTICS_LAYER);
    const iorU = uniform(1.5), tintU = uniform(new Color(1, 1, 1));
    const pass: SourcePass = {
      front: passMaterial(vec4(positionWorld, 1.0)),
      frontParams: passMaterial(vec4(normalize(normalWorld), iorU)),
      tint: passMaterial(vec4(tintU, 1.0)),
      back: passMaterial(vec4(positionWorld, 1.0), BackSide),
      // Faces arrière : normalWorld est retournée (vers l'intérieur), c'est la normale attendue par refract en sortie.
      backNormal: passMaterial(vec4(normalize(normalWorld), 1.0), BackSide),
    };
    (pass as SourcePass & { sync: () => void }).sync = () => { iorU.value = g.ior; (tintU.value as Color).copy(g.color); };
    this.passes.set(mesh, pass);
    this.sources.push(mesh);
  }

  removeSource(mesh: Mesh): void {
    const p = this.passes.get(mesh);
    if (!p) return;
    for (const m of [p.front, p.frontParams, p.tint, p.back, p.backNormal]) m.dispose();
    this.passes.delete(mesh);
    this.sources.splice(this.sources.indexOf(mesh), 1);
    mesh.layers.disable(CAUSTICS_LAYER);
  }

  /** Nœud à ajouter à l'émissif d'un matériau récepteur (MeshStandard/Physical) : (E − 1) × diffus direct de la lumière. */
  receiverNode(): Node {
    return Fn(() => {
      const clip = this.lightVP.mul(vec4(positionWorld, 1.0));
      const ndc = clip.xy;
      const tuv = vec2(ndc.x.mul(0.5).add(0.5), ndc.y.mul(0.5).add(0.5).oneMinus());
      // Une case de marge : la grille décalée (gridShift) laisse au bord de la carte une bande sans rayons.
      const limit = float(1 - 2 / (this.options.gridSize - 1));
      const inside = abs(ndc.x).lessThan(limit).and(abs(ndc.y).lessThan(limit));
      const eNode = texture(this.cur.texture, tuv);
      this.eTexNodes.push(eNode);
      const E = eNode.rgb;
      // Le point doit être celui que la lumière voit en premier (sinon : pas de caustique, pas d'ombre ajoutée). Test moyenné
      // sur 9 points : un seul, tout ou rien, laissait au bord les marches de la carte, étirées sur un sol à lumière rasante.
      const receivers = texture(this.receivers.texture);
      const step = 2 / this.options.mapSize;
      const seenAt = (x: number, y: number): Node<'float'> => {
        const R = receivers.sample(tuv.add(vec2(x * step, y * step)));
        return select(R.w.greaterThan(0.5).and(length(R.xyz.sub(positionWorld)).lessThan(this.extentU.mul(0.02))), float(1), float(0));
      };
      const seen = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [0.7, 0.7], [-0.7, 0.7], [0.7, -0.7], [-0.7, -0.7]]
        .reduce<Node<'float'>>((sum, [x, y]) => sum.add(seenAt(x!, y!)), float(0)).div(9);
      const on = inside.and(this.enabledU.greaterThan(0.5));
      // Calculé HORS de la branche : normalWorld/normalView sont des variables partagées, initialisées à leur
      // premier usage. Lues d'abord dans le if, elles restaient nulles dans le else → éclairage noir.
      const dotNL = max(dot(normalWorld, this.lightDir.negate()), 0.0).toVar();
      // Même forme que le diffus direct de PhysicalLightingModel : irradiance × BRDF_Lambert (diffuse / π).
      const add = diffuseContribution.mul(this.lightColor).mul(dotNL).div(PI).mul(E.sub(1.0)).toVar();
      return select(on, add.mul(seen), vec3(0.0));
    })();
  }

  private buildSplat(): void {
    const n = this.options.gridSize;
    // Une instance par case de la grille : 6 sommets (deux triangles), positions calculées dans le vertexNode.
    const geo = new InstancedBufferGeometry();
    geo.setAttribute('position', new BufferAttribute(new Float32Array(18), 3));
    geo.instanceCount = (n - 1) * (n - 1);
    for (let i = 0; i < BANDS.length; i++) {
      this.rayPasses.push(this.rayPass(this.bandK[i]!));
      const m = new Mesh(geo, this.splatMaterial(this.bandRGB[i]!));
      m.frustumCulled = false;
      this.splatMeshes.push(m);
      this.splatScene.add(m);
    }
  }

  /**
   * Compute d'un tracé de grille, un rayon par sommet : entrée, sortie, récepteur, transmission → rayPos / rayW.
   * k = −1/0/+1 : indice rouge/moyen/bleu (convention Khronos) ; uniforme du tracé, déplacé en spectre continu.
   */
  private rayPass(k: Node<'float'>): ComputeNode {
    const n = this.options.gridSize;
    const L = this.lightDir;                                       // axe de la caméra de lumière (profondeur, cartes)
    const Li = this.lightInc;                                      // direction d'incidence des rayons (cône)
    const tex = (t: Texture, p: Node<'vec2'>): Node<'vec4'> => texture(t, p).level(float(0));
    const toTex = (P: Node<'vec3'>): Node<'vec2'> => {
      const c = this.lightVP.mul(vec4(P, 1.0));
      const ndc = this.pointCamera ? c.xy.div(max(c.w, 1e-4)) : c.xy;
      return vec2(ndc.x.mul(0.5).add(0.5), ndc.y.mul(0.5).add(0.5).oneMinus());
    };
    // Schlick, annulé quand F0 = 0 (ior = 1 : aucune interface, donc aucune réflexion même rasante).
    const schlick = (cosT: Node<'float'>, f0: Node<'float'>): Node<'float'> =>
      select(f0.greaterThan(1e-7), f0.add(f0.oneMinus().mul(pow(clamp(cosT.oneMinus(), 0.0, 1.0), 5.0))), float(0.0));
    const pos = storage(this.rayPos, 'vec4', n * n);
    const wts = storage(this.rayW, 'vec4', n * n);

    // Lecture filtrée normalisée par la couverture (w) : au bord d'une silhouette, le fond (0) ne tire pas la valeur vers 0.
    const geo = (t: Texture, p: Node<'vec2'>): Node<'vec3'> => { const v = tex(t, p); return v.xyz.div(max(v.w, 1e-4)); };
    return Fn(() => {
      const id = instanceIndex;
      const g = vec2(float(id.mod(n)), float(id.div(n))).add(this.gridShift).div(n - 1).toVar();
      const gt = vec2(g.x, g.y.oneMinus());                       // uv texture (lignes vers le bas)
      const oldXY = g.sub(0.5).mul(this.extentU.mul(2.0)).toVar();
      const F = tex(this.frontPos.texture, gt);
      const R0 = tex(this.receivers.texture, gt);
      // Par défaut, rayon direct : position EXACTE (aucune lecture de texture), donc rapport d'aires = 1 exactement.
      const newXY = vec2(oldXY).toVar();
      const w = select(R0.w.greaterThan(0.5), vec3(1.0), vec3(0.0)).toVar();
      const diag = vec3(0.0, 0.0, 0.0).toVar();
      If(F.w.greaterThan(0.5), () => {
        const Fp = F.xyz.div(F.w);
        const NP = tex(this.frontNrm.texture, gt);
        const nF = normalize(NP.xyz);
        const iorM = NP.w.div(max(F.w, 1e-4));
        const h = iorM.sub(1.0).mul(this.dispersionU).mul(0.025);
        const ior = max(iorM.add(h.mul(k)), 1.0);
        const incidence = this.pointCamera ? normalize(Fp.sub(this.lightOrigin)) : Li;
        const d1 = normalize(refract(incidence, nF, float(1.0).div(ior)));
        // Sortie : intersection du rayon réfracté avec la face arrière, par point fixe sur la carte des faces
        // arrière vue depuis la lumière (même méthode que pour les récepteurs). Une estimation à la profondeur du
        // point d'entrée seulement est fausse près du bord et produit de fausses réflexions totales internes.
        const dl = max(dot(d1, L), 1e-3);
        const t = max(dot(geo(this.backPos.texture, gt).sub(Fp), L), 0.0).div(dl).toVar();
        for (let i = 0; i < 4; i++) {
          const X = Fp.add(d1.mul(t));
          const Bs = tex(this.backPos.texture, toTex(X));
          const B = Bs.xyz.div(max(Bs.w, 1e-4));
          t.assign(select(Bs.w.greaterThan(0.5), max(t.add(dot(B.sub(X), L).div(dl)), 0.0), t));
        }
        const exitP = Fp.add(d1.mul(t));
        const nB = normalize(tex(this.backNrm.texture, toTex(exitP)).xyz);
        const d2r = refract(d1, nB, ior);
        const tir = dot(d2r, d2r).lessThan(1e-6);                    // réflexion totale interne : rien ne sort
        const d2 = normalize(select(tir, d1, d2r));
        const denom = max(dot(d2, L), 1e-3);
        // Récepteur : point fixe sur la carte de positions vue depuis la lumière (4 évaluations).
        const Q = exitP.add(d2.mul(max(dot(geo(this.receivers.texture, toTex(exitP)).sub(exitP), L), 0.0).div(denom))).toVar();
        for (let i = 0; i < 3; i++) {
          Q.assign(exitP.add(d2.mul(max(dot(geo(this.receivers.texture, toTex(Q)).sub(exitP), L), 0.0).div(denom))));
        }
        if (this.pointCamera) {
          const clip = this.lightVP.mul(vec4(Q, 1.0));
          newXY.assign(clip.xy.div(max(clip.w, 1e-4)));
        } else newXY.assign(this.lightView.mul(vec4(Q, 1.0)).xy);
        // Transmission : Fresnel (Schlick) aux deux interfaces, Beer-Lambert sur le trajet intérieur, teinte.
        const f0 = pow(ior.sub(1.0).div(ior.add(1.0)), 2.0);
        const T1 = schlick(dot(incidence.negate(), nF), f0).oneMinus();
        const T2 = schlick(dot(d2, nB.negate()), f0).oneMinus();
        const sigma = log(max(this.attColor as unknown as Node<'vec3'>, vec3(1e-4))).negate().div(max(float(this.attDist), 1e-4));
        const absorb = select(this.attOn.greaterThan(0.5), exp(sigma.negate().mul(t)), vec3(1.0));
        const tint = geo(this.frontTint.texture, gt);
        let hasR = tex(this.receivers.texture, toTex(Q)).w.greaterThan(0.5);
        let transmission = vec3(tint).mul(absorb).mul(T1.mul(T2));
        if (this.pointCamera) {
          const T = toTex(Q);
          const R = geo(this.receivers.texture, T);
          // La carte perspective représente des angles solides. Corriger le rapport d'aires des
          // triangles par le jacobien de projection, proportionnel à cos³ de l'angle à l'axe.
          const fov2 = this.tanHalfFov.mul(this.tanHalfFov);
          const projectedArea = (p: Node<'vec2'>) => dot(p, p).mul(fov2).add(1);
          transmission = transmission.mul(pow(projectedArea(newXY).div(projectedArea(oldXY)), 1.5));
          hasR = hasR.and(tir.not()).and(abs(newXY.x).lessThan(1)).and(abs(newXY.y).lessThan(1))
            .and(dot(Q.sub(this.lightOrigin), L).greaterThan(0))
            .and(length(R.sub(Q)).lessThan(length(Q.sub(this.lightOrigin)).mul(0.05)));
          // Éviter les triangles géants d'un rayon perdu qui traverse la limite de la carte.
          newXY.assign(select(hasR, newXY, oldXY));
        }
        w.assign(select(tir.or(hasR.not()), vec3(0.0), transmission));
        diag.assign(select(tir, vec3(0, 0, 1), select(hasR, vec3(0, 1, 0), vec3(1, 0, 0))));
      });
      const wOut = select(this.debugUnitWeight.greaterThan(0.5), select(w.x.add(w.y).add(w.z).greaterThan(0.0), vec3(1.0), vec3(0.0)), w);
      const dbg = this.debugOrigin.greaterThan(0.5);
      pos.element(id).assign(vec4(select(dbg, oldXY, newXY), oldXY));
      wts.element(id).assign(vec4(select(dbg, diag, wOut), 0.0));
    })().compute(n * n, [64]);
  }

  /**
   * Matériau d'un tracé de grille (chan = canal écrit) : chaque sommet lit les trois rayons de son triangle, d'où un
   * rapport d'aires exact par triangle (aire de départ / aire d'arrivée) et l'élargissement des triangles trop petits.
   */
  private splatMaterial(chan: Node<'vec3'>): MeshBasicNodeMaterial {
    const n = this.options.gridSize;
    const pos = storage(this.rayPos, 'vec4', n * n).toReadOnly();
    const wts = storage(this.rayW, 'vec4', n * n).toReadOnly();
    const vW = varyingProperty('vec3', 'cW');
    const vRatio = varyingProperty('float', 'cRatio');
    const cross2 = (a: Node<'vec2'>, b: Node<'vec2'>): Node<'float'> => a.x.mul(b.y).sub(a.y.mul(b.x));

    // DoubleSide : au-delà du foyer, l'image s'inverse et les triangles se retournent ; en FrontSide ils seraient
    // éliminés et leur énergie perdue (mesuré : ~40 % de la lumière traversant une boule).
    const m = new MeshBasicNodeMaterial({ transparent: true, depthTest: false, depthWrite: false, side: DoubleSide });
    m.blending = AdditiveBlending;

    m.vertexNode = Fn(() => {
      // Case (qx, qy) de l'instance ; triangle 0 = (c00, c10, c01), triangle 1 = (c10, c11, c01).
      const q = instanceIndex;
      const c00 = q.div(n - 1).mul(n).add(q.mod(n - 1)).toVar();
      const first = vertexIndex.lessThan(3).toVar();
      const j = vertexIndex.mod(3).toVar();
      const A = pos.element(select(first, c00, c00.add(1))).toVar();
      const B = pos.element(select(first, c00.add(1), c00.add(n + 1))).toVar();
      const C = pos.element(c00.add(n)).toVar();
      const p0 = A.xy, p1 = B.xy, p2 = C.xy;
      const aOld = abs(cross2(B.zw.sub(A.zw), C.zw.sub(A.zw))).mul(0.5);
      const aNew = abs(cross2(p1.sub(p0), p2.sub(p0))).mul(0.5).toVar();
      const P = select(j.equal(0), p0, select(j.equal(1), p1, p2)).toVar();
      const out = vec2(P).toVar();
      const aDraw = float(aNew).toVar();

      // Triangles trop petits ou trop fins en pixels de la carte E (voir FOOT_EDGE).
      const px = this.extentU.mul(2.0 / this.options.mapSize);
      const e0 = p1.sub(p0), e1 = p2.sub(p1), e2 = p0.sub(p2);
      const l0 = dot(e0, e0), l1 = dot(e1, e1), l2 = dot(e2, e2);
      const long0 = l0.greaterThanEqual(l1).and(l0.greaterThanEqual(l2)).toVar();
      const long1 = long0.not().and(l1.greaterThanEqual(l2)).toVar();
      const lMax = sqrt(max(l0, max(l1, l2))).toVar();
      If(lMax.lessThan(px.mul(FOOT_EDGE)), () => {
        // Centre du pixel qui contient le barycentre (pixels de la carte : −extent + (i + ½)·px), entouré d'un
        // équilatéral de rayon 0,3 px (sommets à 90°, 210°, 330°) : un seul centre de pixel couvert, aire comptée = px².
        const ext = vec2(this.extentU, this.extentU);
        const center = p0.add(p1).add(p2).div(3.0).add(ext).div(px).floor().add(0.5).mul(px).sub(ext);
        const dir = select(j.equal(0), vec2(0.0, 1.0), select(j.equal(1), vec2(-0.8660254, -0.5), vec2(0.8660254, -0.5)));
        out.assign(center.add(dir.mul(px.mul(0.3))));
        aDraw.assign(px.mul(px));
      }).ElseIf(aNew.mul(2.0).div(lMax).lessThan(px.mul(MIN_HEIGHT)), () => {
        // Base = plus grand côté (origine Ea, direction u), sommet opposé T reporté à MIN_HEIGHT px de la base.
        const Ea = select(long0, p0, select(long1, p1, p2));
        const u = select(long0, e0, select(long1, e1, e2)).div(lMax).toVar();
        const third = select(long0, uint(2), select(long1, uint(0), uint(1)));
        const T = select(long0, p2, select(long1, p0, p1));
        const H = px.mul(MIN_HEIGHT);
        const apex = Ea.add(u.mul(dot(T.sub(Ea), u))).add(vec2(u.y.negate(), u.x).mul(H));
        out.assign(select(j.equal(third), apex, P));
        aDraw.assign(lMax.mul(H).mul(0.5));
      });

      const WA = wts.element(select(first, c00, c00.add(1))).xyz;
      const WB = wts.element(select(first, c00.add(1), c00.add(n + 1))).xyz;
      const WC = wts.element(c00.add(n)).xyz;
      vW.assign(select(j.equal(0), WA, select(j.equal(1), WB, WC)));
      vRatio.assign(min(aOld.div(max(aDraw, 1e-20)), this.maxRatioU));
      // Repère de la lumière → NDC (caméra orthographique de demi-largeur extent) ; profondeur fixe, sans test.
      return vec4(out.div(this.extentU), 0.5, 1.0);
    })();

    m.colorNode = vW.mul(vRatio).mul(chan);
    return m;
  }

  private hideAllSources(extra: readonly Object3D[]): void { for (const o of extra) o.visible = false; }

  /** Calcule la carte E. `hide` : objets à masquer pendant la passe récepteurs (tous les verres, natifs compris). */
  update(scene: Scene, light: DirectionalLight | PointLight, hide: readonly Object3D[] = []): void {
    const r = this.renderer;
    this.enabledU.value = this.enabled ? 1 : 0;
    if (!this.enabled || this.sources.length === 0) { this.wasEnabled = false; return; }
    const o = this.options;
    const origin = light.getWorldPosition(new Vector3());
    const cam = this.pointCamera ?? this.camera;
    let dir: Vector3;
    if (cam instanceof PerspectiveCamera) {
      // Visée sur le verre courant, avec une marge pour le trajet après réfraction.
      const bounds = new Box3();
      for (const mesh of this.sources) bounds.expandByObject(mesh);
      const center = bounds.getCenter(new Vector3());
      dir = center.sub(origin);
      const distance = dir.length();
      if (distance > 1e-4) dir.divideScalar(distance);
      else dir.set(0, -1, 0);
      const radius = bounds.getSize(new Vector3()).length() / 2;
      const halfAngle = Math.asin(Math.min(0.98, radius / Math.max(distance, 1e-4)));
      cam.fov = Math.max(100, Math.min(160, (halfAngle * 180 / Math.PI + 10) * 2));
      cam.near = 0.01; cam.far = 50;
      cam.position.copy(origin);
      this.lightOrigin.value.copy(origin);
      this.tanHalfFov.value = Math.tan(cam.fov * Math.PI / 360);
    } else {
      const sun = light as DirectionalLight;
      dir = sun.target.getWorldPosition(new Vector3()).sub(origin).normalize();
      cam.left = -o.extent; cam.right = o.extent; cam.top = o.extent; cam.bottom = -o.extent;
      cam.near = 0.1; cam.far = o.extent * 8;
      cam.position.copy(o.center).addScaledVector(dir, -o.extent * 4);
    }
    this.lightDir.value.copy(dir);
    this.lightColor.value.copy(light.color).multiplyScalar(light.intensity);
    cam.up.set(Math.abs(dir.y) > 0.99 ? 1 : 0, Math.abs(dir.y) > 0.99 ? 0 : 1, 0);
    cam.lookAt(cam.position.clone().add(dir));
    cam.updateMatrixWorld(); cam.updateProjectionMatrix();
    // La caméra de lumière reste sur la direction NOMINALE (receiverNode() lit la carte avec lightVP) ; seule la
    // direction d'incidence des rayons du splat est tirée dans le cône.
    (this.lightVP.value as Matrix4).multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    (this.lightView.value as Matrix4).copy(cam.matrixWorldInverse);
    this.extentU.value = o.extent;
    this.dispersionU.value = 0;

    const first = this.sources[0]!.material as GlassMaterial;
    const u = first.glass;
    (this.attColor.value as Color).copy(u.attenuationColor.value as Color);
    this.attDist.value = u.attenuationDistance.value as number;
    this.attOn.value = u.attenuationEnabled.value as number;
    this.dispersionU.value = o.dispersion ? (u.dispersion.value as number) * o.dispersionScale : 0;

    // --- invalidation de l'accumulation -------------------------------------------------------------
    const sig: number[] = [dir.x, dir.y, dir.z, this.lightColor.value.r, this.lightColor.value.g, this.lightColor.value.b,
      o.dispersion ? 1 : 0, o.spectrum ? 1 : 0, o.softness, o.extent, o.center.x, o.center.y, o.center.z, o.maxRatio,
      this.attColor.value.r, this.attColor.value.g, this.attColor.value.b, this.attDist.value as number, this.attOn.value as number, this.dispersionU.value as number];
    for (const m of this.sources) {
      m.updateWorldMatrix(true, false);
      const g = m.material as GlassMaterial;
      sig.push(...m.matrixWorld.elements, g.ior, g.color.r, g.color.g, g.color.b);
    }
    if (!this.wasEnabled || !this.sig || this.sig.length !== sig.length || sig.some((v, i) => v !== this.sig![i])) this._age = 0;
    this.sig = sig; this.wasEnabled = true;

    // --- direction d'incidence : disque uniforme dans le cône (R2 indexée par l'âge) ---------------
    const acc = o.accumulate && o.softness > 0;
    const inc = this.lightInc.value as Vector3;
    inc.copy(dir);
    if (o.softness > 0) {
      const n = this._age + 1;
      const a = (0.5 + R2_A * n) % 1, b = (0.5 + R2_B * n) % 1;
      const rad = Math.sqrt(a) * Math.tan(o.softness * Math.PI / 180), phi = 2 * Math.PI * b;
      const up = Math.abs(dir.y) > 0.99 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
      const tu = new Vector3().crossVectors(dir, up).normalize(), tv = new Vector3().crossVectors(dir, tu);
      inc.addScaledVector(tu, rad * Math.cos(phi)).addScaledVector(tv, rad * Math.sin(phi)).normalize();
    }
    // Même suite, axes croisés : la position dans la case ne dépend pas de la direction tirée dans le cône.
    if (acc) { const n = this._age + 1; (this.gridShift.value as Vector2).set((0.25 + R2_B * n) % 1 - 0.5, (0.25 + R2_A * n) % 1 - 0.5); }
    else (this.gridShift.value as Vector2).set(0, 0);
    // Spectre : indices fixes, ou une position par tiers du spectre et par update (même décalage dans les trois tiers).
    // Poids divisés par leur somme : les trois tracés d'une image font exactement (1, 1, 1), donc E = 1 hors du verre.
    const q = [0, 1, 2].map((i) => (acc && o.spectrum ? -1 + (i + (0.5 + PHI * (this._age + 1)) % 1) * 2 / 3 : i - 1));
    const rgb = q.map((v) => (acc && o.spectrum ? spectrumRGB(v) : BANDS[Math.round(v) + 1]!));
    for (let i = 0; i < 3; i++) {
      this.bandK[i]!.value = acc && o.spectrum ? 1.5 * q[i]! : q[i]!;
      (this.bandRGB[i]!.value as Vector3).set(rgb[i]![0] / (rgb[0]![0] + rgb[1]![0] + rgb[2]![0]), rgb[i]![1] / (rgb[0]![1] + rgb[1]![1] + rgb[2]![1]), rgb[i]![2] / (rgb[0]![2] + rgb[1]![2] + rgb[2]![2]));
    }

    const prevTarget = r.getRenderTarget();
    const prevBg = scene.background, prevOverride = scene.overrideMaterial;
    const prevClear = r.getClearColor(this.clear), prevAlpha = r.getClearAlpha();
    const prevAutoClear = r.autoClear;
    const prevMask = cam.layers.mask;
    this.savedVis.length = 0; this.savedMats.length = 0;
    for (const m of this.sources) { this.savedVis.push(m.visible); this.savedMats.push(m.material); }
    const hideVis = hide.map((h) => h.visible);
    try {
      scene.background = null;
      r.setClearColor(0x000000, 0);
      r.autoClear = true;
      // 1. Récepteurs (couche par défaut, tous les verres masqués).
      this.hideAllSources(hide);
      for (const m of this.sources) m.visible = false;
      cam.layers.set(0);
      scene.overrideMaterial = this.receiverMat;
      r.setRenderTarget(this.receivers); r.render(scene, cam);
      scene.overrideMaterial = null;
      // 2–3. Verres uniquement (layer dédié), un matériau de passe par source.
      cam.layers.set(CAUSTICS_LAYER);
      for (const m of this.sources) { m.visible = true; (this.passes.get(m) as SourcePass & { sync: () => void }).sync(); }
      const run = (target: RenderTarget, pick: (p: SourcePass) => Material) => {
        for (const m of this.sources) m.material = pick(this.passes.get(m)!);
        r.setRenderTarget(target); r.render(scene, cam);
      };
      run(this.frontPos, (p) => p.front);
      run(this.frontNrm, (p) => p.frontParams);
      run(this.frontTint, (p) => p.tint);
      run(this.backPos, (p) => p.back);
      run(this.backNrm, (p) => p.backNormal);
      // 4–5. Rayons puis splat additif, tracé par tracé (les buffers de rayons sont partagés).
      const disp = o.dispersion && (this.dispersionU.value as number) > 0;
      cam.layers.set(0);
      const prev = this.cur;
      r.setRenderTarget(acc ? this.frameE : this.accA);
      for (const i of disp ? [0, 1, 2] : [3]) {
        r.compute(this.rayPasses[i]!);
        this.splatMeshes.forEach((s, j) => { s.visible = j === i; });
        r.render(this.splatScene, cam);
        r.autoClear = false;                                       // le premier tracé efface la cible, les suivants s'ajoutent
      }
      if (acc) {
        // E_acc = mix(E_frame, E_prev, h), h = min(hMax, n/(n+1)) : moyenne exacte puis lissage exponentiel.
        this.hU.value = Math.min(H_MAX, this._age / (this._age + 1));
        const bq = this.blendQuads[prev === this.accA ? 0 : 1]!;
        r.setRenderTarget(bq.target); bq.quad.render(r);
        this.cur = bq.target;
      } else this.cur = this.accA;
      for (const n of this.eTexNodes) n.value = this.cur.texture;
      this._age++;
    } finally {
      for (let i = 0; i < this.sources.length; i++) { this.sources[i]!.visible = this.savedVis[i]!; this.sources[i]!.material = this.savedMats[i]!; }
      hide.forEach((h, i) => { h.visible = hideVis[i]!; });
      cam.layers.mask = prevMask;
      scene.background = prevBg; scene.overrideMaterial = prevOverride;
      r.setClearColor(prevClear, prevAlpha); r.autoClear = prevAutoClear;
      r.setRenderTarget(prevTarget);
    }
  }

  /** Lecture seule (lint WGSL, tests) : passes plein écran (QuadMesh) d'accumulation. */
  get debugQuads(): readonly QuadMesh[] { return this.blendQuads.map((b) => b.quad); }
  /** Lecture seule (lint WGSL, tests) : maillages du splat, un par canal. */
  get debugSplatMeshes(): readonly Mesh[] { return this.splatMeshes; }
  /** Lecture seule (lint WGSL, tests) : nœuds de calcul des tracés (rayPass). */
  get debugComputes(): readonly ComputeNode[] { return this.rayPasses; }

  /** Âge de l'accumulation (nombre d'updates depuis la dernière invalidation). */
  get age(): number { return this._age; }
  /** Vrai quand la carte n'évolue plus : âge > 32 en mode accumulé, dès la première frame sinon (un ordonnanceur externe peut alors cesser d'appeler update()). */
  get converged(): boolean { return this._age >= (this.options.accumulate && this.options.softness > 0 ? CONVERGED_AGE + 1 : 1); }
  /** Repart de zéro (âge 0). */
  reset(): void { this._age = 0; }
  /** Invalide l'accumulation (à appeler si le décor récepteur change : non détecté automatiquement). */
  invalidate(): void { this._age = 0; }

  dispose(): void {
    for (const t of [this.receivers, this.frontPos, this.frontNrm, this.frontTint, this.backPos, this.backNrm, this.accA, this.accB, this.frameE]) t.dispose();
    for (const b of this.blendQuads) (b.quad.material as Material).dispose();
    for (const m of [...this.sources]) this.removeSource(m);
    this.receiverMat.dispose();
    for (const s of this.splatMeshes) (s.material as Material).dispose();
    this.splatMeshes[0]?.geometry.dispose();
    for (const c of this.rayPasses) c.dispose();
  }
}
