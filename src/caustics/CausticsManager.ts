import {
  OrthographicCamera, RenderTarget, HalfFloatType, FloatType, RGBAFormat, NearestFilter, LinearFilter, Scene, Mesh,
  PlaneGeometry, MeshBasicNodeMaterial, AdditiveBlending, BackSide, FrontSide, DoubleSide, Color, Vector3, Matrix4, TSL,
  type WebGPURenderer, type DirectionalLight, type Object3D, type Material, type Node, type Texture,
} from 'three/webgpu';
import {
  Fn, If, vec2, vec3, vec4, float, uv, uniform, texture, positionWorld, normalWorld, refract, normalize, dot,
  length, max, min, clamp, abs, exp, log, pow, select, dFdx, dFdy, varyingProperty, cameraProjectionMatrix,
  cameraViewMatrix, PI, renderGroup,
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
}

const DEFAULTS: CausticsOptions = { mapSize: 1024, gridSize: 384, extent: 2.5, center: new Vector3(0, 0.6, 0), maxRatio: 4000, dispersion: true };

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
  return new RenderTarget(size, size, { type: geo ? FloatType : HalfFloatType, format: RGBAFormat, minFilter: f, magFilter: f, generateMipmaps: false, depthBuffer: true });
}

/** Matériau de passe : écrit un vec4 calculé dans la cible (pas d'éclairage, pas de tone mapping). */
function passMaterial(output: Node, side: typeof FrontSide | typeof BackSide = FrontSide): MeshBasicNodeMaterial {
  const m = new MeshBasicNodeMaterial({ side });
  m.outputNode = output;
  return m;
}

interface SourcePass { front: MeshBasicNodeMaterial; frontParams: MeshBasicNodeMaterial; tint: MeshBasicNodeMaterial; back: MeshBasicNodeMaterial; backNormal: MeshBasicNodeMaterial }

/**
 * Caustiques par carte de lumière (une lumière directionnelle).
 *
 * Par frame, depuis la lumière (caméra orthographique) :
 *   1. récepteurs : position monde de la première surface opaque (verres masqués)
 *   2. verres, faces avant : position ; normale + ior ; teinte
 *   3. verres, faces arrière : position ; normale (orientée vers l'intérieur)
 *   4. grille de rayons : réfraction entrée → sortie (épaisseur estimée comme la passe arrière du verre),
 *      recherche du récepteur (3 itérations sur la carte de positions), splat additif des triangles déformés.
 *      Intensité = aire de départ / aire d'arrivée (dérivées écran) × transmission (Fresnel ×2, Beer-Lambert, teinte).
 * Résultat E(x) : 1 = lumière directe inchangée, < 1 ombre claire du verre, > 1 focalisation.
 * Les récepteurs ajoutent (E − 1) × diffus direct via receiverNode().
 */
export class CausticsManager {
  readonly options: CausticsOptions;
  readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 50);
  readonly receivers: RenderTarget;
  readonly frontPos: RenderTarget;
  readonly frontNrm: RenderTarget;
  readonly frontTint: RenderTarget;
  readonly backPos: RenderTarget;
  readonly backNrm: RenderTarget;
  /** Carte d'éclairement E (rgb), dans l'espace de la lumière. */
  readonly map: RenderTarget;
  enabled = true;
  /** Lab : 1 = poids de transmission forcé à 1 (test de conservation du splat). */
  readonly debugUnitWeight = uniform(0);
  /** Lab : 1 = carte d'origine des rayons (rouge = perdu sans récepteur, bleu = réflexion totale interne, vert = arrivé). */
  readonly debugOrigin = uniform(0);

  private readonly lightDir = uniform(new Vector3(0, -1, 0)).setGroup(renderGroup);
  private readonly lightColor = uniform(new Color(1, 1, 1)).setGroup(renderGroup);
  private readonly lightVP = uniform(new Matrix4()).setGroup(renderGroup);
  private readonly extentU = uniform(1).setGroup(renderGroup);
  private readonly enabledU = uniform(1).setGroup(renderGroup);
  private readonly dispersionU = uniform(0);
  private readonly attColor = uniform(new Color(1, 1, 1));
  private readonly attDist = uniform(1);
  private readonly attOn = uniform(0);
  private readonly maxRatioU = uniform(40);

  private readonly receiverMat: MeshBasicNodeMaterial;
  private readonly splatScene = new Scene();
  private readonly splatMeshes: Mesh[] = [];
  private readonly passes = new Map<Mesh, SourcePass>();
  private readonly sources: Mesh[] = [];
  private readonly savedMats: (Material | Material[])[] = [];
  private readonly savedVis: boolean[] = [];
  private readonly clear = new Color();

  constructor(readonly renderer: WebGPURenderer, options: Partial<CausticsOptions> = {}) {
    this.options = { ...DEFAULTS, ...options, center: (options.center ?? DEFAULTS.center).clone() };
    const s = this.options.mapSize;
    const f32 = renderer.hasFeature('float32-filterable');
    this.receivers = rt(s, 'geometry', f32);
    this.frontPos = rt(s, 'geometry', f32);
    this.frontNrm = rt(s, 'geometry', f32);
    this.frontTint = rt(s, 'geometry', f32);
    this.backPos = rt(s, 'geometry', f32);
    this.backNrm = rt(s, 'geometry', f32);
    this.map = rt(s, 'irradiance', f32);
    this.map.texture.name = 'caustics.E';
    this.receiverMat = passMaterial(vec4(positionWorld, 1.0));
    this.maxRatioU.value = this.options.maxRatio;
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
      const inside = abs(ndc.x).lessThan(1.0).and(abs(ndc.y).lessThan(1.0));
      const E = texture(this.map.texture, tuv).rgb;
      const R = texture(this.receivers.texture, tuv);
      // Le point doit être celui que la lumière voit en premier (sinon : pas de caustique, pas d'ombre ajoutée).
      const visible = R.w.greaterThan(0.5).and(length(R.xyz.sub(positionWorld)).lessThan(this.extentU.mul(0.02)));
      const on = inside.and(visible).and(this.enabledU.greaterThan(0.5));
      // Calculé HORS de la branche : normalWorld/normalView sont des variables partagées, initialisées à leur
      // premier usage. Lues d'abord dans le if, elles restaient nulles dans le else → éclairage noir.
      const dotNL = max(dot(normalWorld, this.lightDir.negate()), 0.0).toVar();
      // Même forme que le diffus direct de PhysicalLightingModel : irradiance × BRDF_Lambert (diffuse / π).
      const add = diffuseContribution.mul(this.lightColor).mul(dotNL).div(PI).mul(E.sub(1.0)).toVar();
      return select(on, add, vec3(0.0));
    })();
  }

  private buildSplat(): void {
    const n = this.options.gridSize;
    const geo = new PlaneGeometry(1, 1, n - 1, n - 1);
    const chans: [number, number, number, number][] = [[1, 0, 0, -1], [0, 1, 0, 0], [0, 0, 1, 1], [1, 1, 1, 0]];
    for (const [r, g, b, k] of chans) {
      const m = new Mesh(geo, this.splatMaterial(new Vector3(r, g, b), k));
      m.frustumCulled = false;
      this.splatMeshes.push(m);
      this.splatScene.add(m);
    }
  }

  /**
   * Matériau d'un tracé de grille. k = −1/0/+1 : indice rouge/moyen/bleu (convention Khronos) ; chan = canal écrit.
   * Étage vertex : rayon complet (entrée, sortie, récepteur, transmission) → varyings ; étage fragment : rapport d'aires.
   */
  private splatMaterial(chan: Vector3, k: number): MeshBasicNodeMaterial {
    const L = this.lightDir;
    const tex = (t: Texture, p: Node<'vec2'>): Node<'vec4'> => texture(t, p).level(float(0));
    const toTex = (P: Node<'vec3'>): Node<'vec2'> => {
      const c = this.lightVP.mul(vec4(P, 1.0));
      return vec2(c.x.mul(0.5).add(0.5), c.y.mul(0.5).add(0.5).oneMinus());
    };
    // Schlick, annulé quand F0 = 0 (ior = 1 : aucune interface, donc aucune réflexion même rasante).
    const schlick = (cosT: Node<'float'>, f0: Node<'float'>): Node<'float'> =>
      select(f0.greaterThan(1e-7), f0.add(f0.oneMinus().mul(pow(clamp(cosT.oneMinus(), 0.0, 1.0), 5.0))), float(0.0));
    const vOld = varyingProperty('vec2', 'cOld');
    const vNew = varyingProperty('vec2', 'cNew');
    const vW = varyingProperty('vec3', 'cW');

    // DoubleSide : au-delà du foyer, l'image s'inverse et les triangles se retournent ; en FrontSide ils seraient
    // éliminés et leur énergie perdue (mesuré : ~40 % de la lumière traversant une boule).
    const m = new MeshBasicNodeMaterial({ transparent: true, depthTest: false, depthWrite: false, side: DoubleSide });
    m.blending = AdditiveBlending;

    // Lecture filtrée normalisée par la couverture (w) : au bord d'une silhouette, le fond (0) ne tire pas la valeur vers 0.
    const geo = (t: Texture, p: Node<'vec2'>): Node<'vec3'> => { const v = tex(t, p); return v.xyz.div(max(v.w, 1e-4)); };
    m.vertexNode = Fn(() => {
      const g = uv();
      const gt = vec2(g.x, g.y.oneMinus());                       // uv texture (lignes vers le bas)
      const oldXY = g.sub(0.5).mul(this.extentU.mul(2.0));
      const F = tex(this.frontPos.texture, gt);
      const R0 = tex(this.receivers.texture, gt);
      // Par défaut, rayon direct : position EXACTE (aucune lecture de texture), donc rapport d'aires = 1 exactement.
      const clip = vec4(g.mul(2.0).sub(1.0), 0.5, 1.0).toVar();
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
        const d1 = normalize(refract(L, nF, float(1.0).div(ior)));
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
        const P4 = vec4(Q, 1.0);
        clip.assign(cameraProjectionMatrix.mul(cameraViewMatrix.mul(P4)));
        newXY.assign(cameraViewMatrix.mul(P4).xy);
        // Transmission : Fresnel (Schlick) aux deux interfaces, Beer-Lambert sur le trajet intérieur, teinte.
        const f0 = pow(ior.sub(1.0).div(ior.add(1.0)), 2.0);
        const T1 = schlick(dot(L.negate(), nF), f0).oneMinus();
        const T2 = schlick(dot(d2, nB.negate()), f0).oneMinus();
        const sigma = log(max(this.attColor as unknown as Node<'vec3'>, vec3(1e-4))).negate().div(max(float(this.attDist), 1e-4));
        const absorb = select(this.attOn.greaterThan(0.5), exp(sigma.negate().mul(t)), vec3(1.0));
        const tint = geo(this.frontTint.texture, gt);
        const hasR = tex(this.receivers.texture, toTex(Q)).w.greaterThan(0.5);
        w.assign(select(tir.or(hasR.not()), vec3(0.0), vec3(tint).mul(absorb).mul(T1.mul(T2))));
        diag.assign(select(tir, vec3(0, 0, 1), select(hasR, vec3(0, 1, 0), vec3(1, 0, 0))));
      });
      const wOut = select(this.debugUnitWeight.greaterThan(0.5), select(w.x.add(w.y).add(w.z).greaterThan(0.0), vec3(1.0), vec3(0.0)), w);
      const dbg = this.debugOrigin.greaterThan(0.5);
      vW.assign(select(dbg, diag, wOut));
      vOld.assign(oldXY);
      vNew.assign(select(dbg, oldXY, newXY));
      return select(dbg, vec4(g.mul(2.0).sub(1.0), 0.5, 1.0), clip);
    })();

    m.colorNode = Fn(() => {
      const ox = dFdx(vOld), oy = dFdy(vOld), nx = dFdx(vNew), ny = dFdy(vNew);
      const aOld = abs(ox.x.mul(oy.y).sub(ox.y.mul(oy.x)));
      const aNew = abs(nx.x.mul(ny.y).sub(nx.y.mul(ny.x)));
      const ratio = min(aOld.div(max(aNew, 1e-12)), this.maxRatioU);
      return vW.mul(ratio).mul(vec3(chan.x, chan.y, chan.z));
    })();
    return m;
  }

  private hideAllSources(extra: readonly Object3D[]): void { for (const o of extra) o.visible = false; }

  /** Calcule la carte E. `hide` : objets à masquer pendant la passe récepteurs (tous les verres, natifs compris). */
  update(scene: Scene, light: DirectionalLight, hide: readonly Object3D[] = []): void {
    const r = this.renderer;
    this.enabledU.value = this.enabled ? 1 : 0;
    if (!this.enabled || this.sources.length === 0) return;
    const o = this.options;
    // Caméra de lumière : orthographique, centrée sur la zone, alignée sur la direction de la lumière.
    const dir = new Vector3().subVectors(light.target.getWorldPosition(new Vector3()), light.getWorldPosition(new Vector3())).normalize();
    (this.lightDir.value as Vector3).copy(dir);
    (this.lightColor.value as Color).copy(light.color).multiplyScalar(light.intensity);
    const cam = this.camera;
    cam.left = -o.extent; cam.right = o.extent; cam.top = o.extent; cam.bottom = -o.extent;
    cam.near = 0.1; cam.far = o.extent * 8;
    cam.position.copy(o.center).addScaledVector(dir, -o.extent * 4);
    cam.up.set(Math.abs(dir.y) > 0.99 ? 1 : 0, Math.abs(dir.y) > 0.99 ? 0 : 1, 0);
    cam.lookAt(o.center);
    cam.updateMatrixWorld(); cam.updateProjectionMatrix();
    (this.lightVP.value as Matrix4).multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    this.extentU.value = o.extent;
    this.dispersionU.value = 0;

    const first = this.sources[0]!.material as GlassMaterial;
    const u = first.glass;
    (this.attColor.value as Color).copy(u.attenuationColor.value as Color);
    this.attDist.value = u.attenuationDistance.value as number;
    this.attOn.value = u.attenuationEnabled.value as number;
    this.dispersionU.value = o.dispersion ? (u.dispersion.value as number) : 0;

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
      // 4. Splat additif de la grille déformée.
      const disp = o.dispersion && (this.dispersionU.value as number) > 0;
      this.splatMeshes.forEach((s, i) => { s.visible = disp ? i < 3 : i === 3; });
      cam.layers.set(0);
      r.setRenderTarget(this.map); r.render(this.splatScene, cam);
    } finally {
      for (let i = 0; i < this.sources.length; i++) { this.sources[i]!.visible = this.savedVis[i]!; this.sources[i]!.material = this.savedMats[i]!; }
      hide.forEach((h, i) => { h.visible = hideVis[i]!; });
      cam.layers.mask = prevMask;
      scene.background = prevBg; scene.overrideMaterial = prevOverride;
      r.setClearColor(prevClear, prevAlpha); r.autoClear = prevAutoClear;
      r.setRenderTarget(prevTarget);
    }
  }

  dispose(): void {
    for (const t of [this.receivers, this.frontPos, this.frontNrm, this.frontTint, this.backPos, this.backNrm, this.map]) t.dispose();
    for (const m of [...this.sources]) this.removeSource(m);
    this.receiverMat.dispose();
    for (const s of this.splatMeshes) (s.material as Material).dispose();
    this.splatMeshes[0]?.geometry.dispose();
  }
}
