// Pipeline d'image (C16) : passe de scène en MRT → SSR (métaux seulement) → TRAA → profondeur de champ → bloom →
// sortie (tone mapping de renderer.toneMapping, appliqué par RenderPipeline).
//
// Décalage TRAA et verre (option C, PLAN_v2.5 §3.2) : TRAA décale la projection de la caméra pendant
// `pipeline.render()` (OnBeforeRenderPipeline), la capture du décor (BackdropManager.capture, appelée AVANT)
// reste non décalée. Le verre lit donc le décor à l'endroit décalé : on lui transmet le décalage en UV
// (glassJitterUV) et il le soustrait à ses lectures (transmissionNodes.ts).
//
// Décalage de la frame (r186, examples/jsm/tsl/display/TRAANode.js, setViewOffset) : offset = Halton[i] − 0,5 px,
// projection décalée de offset/taille du drawing buffer → UV (y vers le bas) : Δ = ((0,5 − jx)/W, (0,5 − jy)/H).
// Le décalage vient de la projection (P02, P12) : constant sur l'écran, donc une seule valeur par frame.
// `i` = `_jitterIndex` de la TRAA (API interne, lue à l'instant du rendu ; incrémentée après le rendu).
import { MeshBasicNodeMaterial, DoubleSide, RenderPipeline, Vector2, type DirectionalLight, type PerspectiveCamera, type Texture, type WebGPURenderer, type Scene, type Camera, type Node, type NodeBuilder, type Object3D } from 'three/webgpu';
import {
  pass, mrt, output, velocity, normalView, materialMetalness, materialRoughness, vec4, uniform, convertToTexture, renderGroup,
  uv, vec2, vec3, float, int, smoothstep, step, abs, max, select, materialClearcoat, texture, Fn, mix, screenUV, builtinShadowContext,
} from 'three/tsl';
import { traa } from '../../vendor/r188/TRAANode.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { dof } from 'three/addons/tsl/display/DepthOfFieldNode.js';
import { ssr } from 'three/addons/tsl/display/SSRNode.js';
import { ssgi } from 'three/addons/tsl/display/SSGINode.js';
import { sss as screenShadows } from 'three/addons/tsl/display/SSSNode.js';
import { glassJitterUV } from '../glass/uniforms.js';
import { CameraLens, lensBokeh, lensOptics } from './lens.js';
import { lensDirt } from 'three/addons/tsl/display/lensDirt.js';
import { createLensDirtTexture } from './lensDirtTexture.js';
import { motionBlur } from '../../vendor/r188/MotionBlur.js';
import { subsurfaceAlbedo, type SubsurfaceStage } from './subsurface.js';

/**
 * Flou de mouvement (C19) : moyenne de `n` échantillons répartis de −½ à +½ de la vélocité (UV), centrée sur le pixel.
 * La correction officielle fusionnée pour r188 remplace notre correctif local : ni gain à vitesse nulle,
 * ni division par zéro avec un seul échantillon (vendor/r188/MotionBlur.js).
 */

/** Étages du pipeline. Changer un étage reconstruit le graphe (une compilation) ; les nombres sont des uniforms. */
export interface ImageFlags {
  /** Réflexions d'écran sur les métaux opaques (le verre, diélectrique, n'est pas réfléchi). */
  ssr: boolean;
  /** Anticrénelage temporel (sans MSAA). */
  traa: boolean;
  /** Profondeur de champ. */
  dof: boolean;
  /** Halo des zones lumineuses. */
  bloom: boolean;
  /** Flou de mouvement, d'après la vélocité de la passe de scène (C19). Après la TRAA, avant la profondeur de champ. Faux par défaut. */
  motionBlur?: boolean;
  /** Aberration chromatique liée au flou : décalage R/B radial, proportionnel au CoC de la profondeur de champ (C19). Après la profondeur de champ, avant le bloom. Faux par défaut. */
  chroma?: boolean;
  /**
   * Réflexions d'écran aussi sur les surfaces vernies (clearcoat) : le socle reflète la bouteille. Poids `coatReflect`,
   * rugosité `coatRoughness` (celle du vernis, pas de la base). N'agit qu'avec `ssr`. Faux par défaut.
   */
  coatSSR?: boolean;
  /**
   * Objectif simulé (C21, lens.ts) : profondeur de champ physique au bokeh à lames (avant la TRAA, à la place de `dof`),
   * puis distorsion, aberration chromatique latérale et vignetage (après le bloom). Réglages : `lens`. Faux par défaut.
   */
  lens?: boolean;
  /** Poussières d'objectif révélées par le bloom (r187), désactivées par défaut. */
  lensDirt?: boolean;
  /**
   * Lumière indirecte en espace écran (SSGINode de three, d'après SSRT3) : un rebond diffus entre les objets visibles,
   * et leur occlusion. N'agit que si la passe de scène range la couleur diffuse (constructeur, `albedo`). Faux par défaut.
   */
  gi?: boolean;
  /**
   * Ombres de contact (SSSNode de three, ombres en espace écran) pour la lumière `contactLight` : un court lancer de
   * rayons dans une passe de profondeur colle les petits objets à leur support, là où la carte d'ombre est trop
   * grossière. Multiplie l'ombre de cette lumière seulement. Faux par défaut.
   */
  contactShadows?: boolean;
}

export const IMAGE_FLAGS_OFF: Readonly<ImageFlags> = {
  ssr: false, traa: false, dof: false, bloom: false, motionBlur: false, chroma: false, coatSSR: false, lens: false, lensDirt: false,
  gi: false, contactShadows: false,
};

/** Champs de SSGINode (r187, sans types) réglés ici. */
interface SSGIInternals extends Disposable { getAONode(): Node<'vec4'>; getGINode(): Node<'vec4'>; sliceCount: { value: number }; stepCount: { value: number }; radius: { value: number }; giIntensity: { value: number }; aoIntensity: { value: number }; thickness: { value: number } }
/** Champs de SSSNode (r187, sans types). */
interface ContactInternals extends Disposable { maxDistance: { value: number }; thickness: { value: number }; quality: { value: number }; getTextureNode(): { sample(p: unknown): Node<'vec4'> } }

/** Nombre d'échantillons du flou de mouvement (le budget de C19 est mesuré à 16). */
const MOTION_SAMPLES = 16;

// Séquence de Halton (bases 2 et 3), identique à computeHaltonOffsets(32) de three (TAAUtils.js, non typée).
function halton(index: number, base: number): number {
  let fraction = 1, result = 0;
  while (index > 0) { fraction /= base; result += fraction * (index % base); index = Math.floor(index / base); }
  return result;
}
const HALTON = Array.from({ length: 32 }, (_, i) => [halton(i + 1, 2), halton(i + 1, 3)] as const);

/** Champ privé de TRAANode (r186) : index du décalage de la frame en cours. */
interface TraaInternals { getTextureNode(): Node<'vec4'>; _jitterIndex: number; dispose?(): void }

type Disposable = { dispose?(): void };

export class ImagePipeline {
  readonly pipeline: RenderPipeline;
  /** Passe de scène : sortie couleur, profondeur, normale (vue), vélocité, métal/rugosité. */
  readonly scenePass: ReturnType<typeof pass>;
  readonly bloomStrength = uniform(0.35).setGroup(renderGroup);
  readonly bloomRadius = uniform(0.4).setGroup(renderGroup);
  readonly bloomThreshold = uniform(0.9).setGroup(renderGroup);
  readonly lensDirtIntensity = uniform(2).setGroup(renderGroup);
  private dirtTexture: Texture | null = null;
  /** Distance de mise au point (unités monde, le long de l'axe de vue). */
  readonly dofFocus = uniform(4).setGroup(renderGroup);
  /** Distance sur laquelle le flou passe de 0 à plein (unités monde). */
  readonly dofFocalLength = uniform(0.6).setGroup(renderGroup);
  /** Ouverture : échelle du disque de flou (bokehScale). */
  readonly dofAperture = uniform(4).setGroup(renderGroup);
  /** Échelle du flou de mouvement (1 = la vélocité de la frame, en UV). Lue à chaque frame. */
  readonly motionScale = uniform(1).setGroup(renderGroup);
  /** Force de l'aberration chromatique : décalage R/B au bord de l'écran (UV) pour un CoC de 1. */
  readonly chromaStrength = uniform(0.02).setGroup(renderGroup);
  /** coatSSR : poids des réflexions d'écran sur les surfaces vernies (≈ Fresnel moyen du vernis aux angles de la scène). */
  readonly coatReflect = uniform(0.12).setGroup(renderGroup);
  /** coatSSR : rugosité utilisée pour ces réflexions (vernis du socle : 0). */
  readonly coatRoughness = uniform(0.03).setGroup(renderGroup);
  /** Objectif (étage `lens`) : profil, ouverture, gains ; la page appelle `lens.frame()` à chaque pas. */
  readonly lens = new CameraLens();
  /** Lumière indirecte (étage `gi`) : intensité du rebond et part de l'occlusion appliquée à l'image. */
  readonly giIntensity = uniform(1).setGroup(renderGroup);
  readonly giOcclusion = uniform(0.35).setGroup(renderGroup);
  /** Rayon de recherche de la lumière indirecte (unités du monde) ; lu à la construction de l'étage. */
  giRadius = 0.6;
  /** Lumière des ombres de contact (étage `contactShadows`) : à fournir avant le `configure` qui l'active. */
  contactLight: DirectionalLight | null = null;
  /** Longueur des ombres de contact et épaisseur supposée des objets (unités du monde), lues à la construction. */
  contactDistance = 0.08;
  contactThickness = 0.012;
  /** Passe de profondeur des ombres de contact (créée à la première activation). */
  private depthPass: ReturnType<typeof pass> | null = null;
  /** Couleur diffuse rangée dans les canaux libres de la passe de scène (normale.a, vitesse.zw). */
  readonly albedoPacked: boolean;
  /** Compensation du décalage TRAA dans le verre. false = décalage forcé à 0 (mesure de référence, T58). */
  jitter = true;
  private flags: Required<ImageFlags> | null = null;
  private traaNode: TraaInternals | null = null;
  private owned: Disposable[] = [];
  private readonly size = new Vector2();

  /**
   * `subsurface` : diffusion d'écran (subsurface.ts). Ajoute la cible `sss` à la passe de scène, soit 40 octets par
   * échantillon : le device doit avoir demandé `maxColorAttachmentBytesPerSample` (32 par défaut en WebGPU).
   */
  constructor(private readonly renderer: WebGPURenderer, private readonly scene: Scene, private readonly camera: Camera,
    readonly subsurface: SubsurfaceStage | null = null, gbuffer: { albedo?: boolean } = {}) {
    // Couleur diffuse de chaque matériau (étages `gi` et diffusion) dans les canaux libres de deux cibles : aucun octet de
    // plus par échantillon. Lue par SSRNode et la TRAA : normale.rgb et vitesse.xy seulement.
    const packed = this.albedoPacked = !!subsurface || !!gbuffer.albedo;
    this.scenePass = pass(scene, camera);
    // Normale et métal/rugosité en HalfFloat (format par défaut de PassNode) : pas d'encodage RG16.
    const targets = mrt({
      output,
      // Matériaux diffusants : leur couleur diffuse dans les canaux libres (normale.a, vitesse.zw), relue par l'étage `sss`.
      normal: packed ? vec4(normalView, subsurfaceAlbedo().r) : vec4(normalView, 1.0),
      velocity: packed ? vec4((velocity as unknown as Node<'vec4'>).xy, subsurfaceAlbedo().gb) : velocity,
      // b : vernis (clearcoat) pour coatSSR ; canal sans autre lecteur.
      // `ssrExclude` (0 à 1) : part de la surface laissée aux SSR ; le dessus d'un piédestal miroir (pedestalMirror.ts) en sort.
      metalrough: Fn(([], builder: NodeBuilder) => {
        const keep = builder.material.userData.ssrExclude as Node<'float'> | undefined;
        return keep ? vec4(materialMetalness.mul(keep), materialRoughness, materialClearcoat.mul(keep), 1.0) : vec4(materialMetalness, materialRoughness, materialClearcoat, 1.0);
      })(),
      // Diffus et identifiant des matériaux diffusants ; rien ailleurs (alpha 0 : pixel ignoré par l'étage).
      ...(subsurface ? { sss: Fn(([], builder: NodeBuilder) => (builder.material.userData.sssOutput as Node<'vec4'> | undefined) ?? vec4(0))() } : {}),
    });
    if (subsurface) targets.setClearColor('sss', 0, 0);
    this.scenePass.setMRT(targets);
    this.pipeline = new RenderPipeline(renderer, vec4(0.0, 0.0, 1.0, 1.0));
  }

  /**
   * Reconstruit le graphe si les étages changent (sinon ne fait rien). Après reconstruction, `ready` est faux jusqu'à
   * `prepare()` : la compilation asynchrone des pipelines n'est pas finie, et une frame dessinée avant est noire
   * (mesuré : 2 à 4 frames à 0, cause identifiée, voir README). Le lab rend alors en direct pendant la compilation.
   */
  configure(flags: ImageFlags): void {
    const n: Required<ImageFlags> = {
      ssr: flags.ssr, traa: flags.traa, dof: flags.dof, bloom: flags.bloom,
      motionBlur: flags.motionBlur ?? false, chroma: flags.chroma ?? false, coatSSR: flags.coatSSR ?? false,
      lens: flags.lens ?? false, lensDirt: flags.lensDirt ?? false,
      gi: flags.gi ?? false, contactShadows: flags.contactShadows ?? false,
    };
    const f = this.flags;
    if (f && f.ssr === n.ssr && f.traa === n.traa && f.dof === n.dof && f.bloom === n.bloom
      && f.motionBlur === n.motionBlur && f.chroma === n.chroma && f.coatSSR === n.coatSSR && f.lens === n.lens && f.lensDirt === n.lensDirt
      && f.gi === n.gi && f.contactShadows === n.contactShadows) return;
    this.flags = { ...n };
    this.build(this.flags);
  }

  /** Étages en place (null avant le premier `configure`). */
  get currentFlags(): Readonly<Required<ImageFlags>> | null { return this.flags; }

  /** Sortie avant tone mapping (tests en linéaire) ou avec (affichage). */
  setOutputTransform(on: boolean): void {
    if (this.pipeline.outputColorTransform === on) return;
    this.pipeline.outputColorTransform = on;
    this.pipeline.needsUpdate = true;
    this.compiled = false;
    this.graph++;
  }

  private compiled = false;
  /** Génération du graphe : avance à chaque reconstruction, pour écarter une compilation lancée sur un graphe précédent. */
  private graph = 0;
  /** frameId du dernier rendu (voir render). */
  private lastFrameId = -1;
  private compiling: { graph: number; done: Promise<void> } | null = null;

  /** Vrai quand le graphe courant est compilé (rendu possible sans frame noire). */
  get ready(): boolean { return this.compiled; }

  /**
   * Compile le quad de sortie (et, par ses dépendances, les nœuds du graphe) avant le premier rendu. Mesuré : sans
   * cette attente, les frames suivant une reconfiguration sont noires ; avec `compileAsync(quad)` ou une attente de
   * 400 ms, il n'y en a plus. Renvoie une promesse résolue quand le graphe courant est prêt : un graphe reconfiguré
   * pendant la compilation est compilé à son tour. Un échec rejette la promesse, et l'appel suivant recompile.
   */
  prepare(): Promise<void> {
    if (this.compiled) return Promise.resolve();
    const graph = this.graph;
    if (this.compiling?.graph === graph) return this.compiling.done;
    // Champ privé de RenderPipeline (r186) : quad plein écran qui exécute la sortie.
    const quad = (this.pipeline as unknown as { _quadMesh: Object3D })._quadMesh;
    const done: Promise<void> = this.renderer.compileAsync(quad, this.camera).then(() => {
      if (this.compiling?.done === done) this.compiling = null;
      if (graph !== this.graph) return this.prepare();
      this.compiled = true;
    }, (e: unknown) => {
      if (this.compiling?.done === done) this.compiling = null;
      throw e;
    });
    this.compiling = { graph, done };
    return done;
  }


  private build(f: Required<ImageFlags>): void {
    for (const n of this.owned) n.dispose?.();
    this.owned = [];
    const sp = this.scenePass;
    // Ombres de contact : passe de profondeur (matière unique, deux faces), lancer de rayons vers la lumière, puis
    // multiplication de l'ombre de cette seule lumière dans la passe de scène (contexte d'ombre de three).
    if (f.contactShadows && this.contactLight) {
      if (!this.depthPass) {
        this.depthPass = pass(this.scene, this.camera);
        this.depthPass.transparent = false;
        this.depthPass.overrideMaterial = new MeshBasicNodeMaterial({ side: DoubleSide });
      }
      const s = screenShadows(this.depthPass.getTextureNode('depth'), this.camera, this.contactLight) as unknown as ContactInternals;
      s.maxDistance.value = this.contactDistance; s.thickness.value = this.contactThickness; s.quality.value = 0.6;
      this.owned.push(s);
      sp.contextNode = builtinShadowContext(s.getTextureNode().sample(screenUV).r, this.contactLight);
    } else sp.contextNode = null;
    const color = sp.getTextureNode('output');
    const depth = sp.getTextureNode('depth');
    let node: Node<'vec4'> = color;

    if (f.ssr) {
      const mr = sp.getTextureNode('metalrough');
      // reflectNonMetals = false (défaut de SSRNode) : seuls les métaux (metalness > 0) sont tracés. Le verre est
      // diélectrique, donc masqué. Le socle (diélectrique) n'en reçoit qu'avec coatSSR (vernis).
      // La normale est lue par texture (SSRNode lit `.rgb` et échantillonne la texture) : passer le TextureNode.
      const normalTex = sp.getTextureNode('normal') as unknown as Node<'vec3'>;
      // coatSSR : les surfaces vernies (canal b) sont tracées avec le poids et la rugosité du vernis ; les métaux gardent
      // leur métal et leur rugosité. Sans coatSSR, entrées d'origine.
      const metal = f.coatSSR ? max(mr.r, mr.b.mul(this.coatReflect)) : mr.r;
      const rough = f.coatSSR ? select(mr.r.greaterThan(0.0), mr.g, this.coatRoughness) : mr.g;
      const s = ssr(color, depth, normalTex, { camera: this.camera, metalnessNode: metal, roughnessNode: rough });
      // coatSSR : le socle couvre une grande partie de l'image ; tracé en demi-résolution (reflet doux), coût ÷ 4 environ.
      if (f.coatSSR) s.resolutionScale = 0.5;
      this.owned.push(s);
      node = color.add(s.rgb);
    }

    // Diffusion sous la surface : avant la TRAA, qui moyenne son motif tournant.
    if (this.subsurface) {
      const n = sp.getTextureNode('normal') as unknown as { sample(p: unknown): Node<'vec4'> };
      const v = sp.getTextureNode('velocity') as unknown as { sample(p: unknown): Node<'vec4'> };
      node = this.subsurface.node(node, sp.getTextureNode('sss'), depth, this.camera, (p) => vec3(n.sample(p).a, v.sample(p).zw), sp.getTextureNode('normal')) as Node<'vec4'>;
    }

    // Lumière indirecte : la SSGI rassemble la lumière rendue autour du pixel (un rebond) ; le rebond revient multiplié par
    // la couleur diffuse du pixel, l'occlusion n'assombrit qu'une part de l'image (les fruits ont la leur, calculée).
    if (f.gi && this.albedoPacked) {
      const nTex = sp.getTextureNode('normal') as unknown as { sample(p: unknown): Node<'vec4'> };
      const vTex = sp.getTextureNode('velocity') as unknown as { sample(p: unknown): Node<'vec4'> };
      const g = ssgi(color, depth, sp.getTextureNode('normal'), this.camera as PerspectiveCamera) as unknown as SSGIInternals & Node<'vec4'>;
      g.sliceCount.value = 2; g.stepCount.value = 10; g.radius.value = this.giRadius; g.giIntensity.value = 10; g.aoIntensity.value = 1;
      this.owned.push(g);
      const albedo = vec3(nTex.sample(uv()).a, vTex.sample(uv()).zw);
      // Le nœud lui-même vaut sa texture d'occlusion (rouge) : rebond et occlusion se lisent chacun sur sa texture.
      const ao = g.getAONode().r, bounce = g.getGINode().rgb;
      node = vec4(node.rgb.mul(mix(float(1), ao, this.giOcclusion)).add(albedo.mul(bounce).mul(this.giIntensity)), node.a) as unknown as Node<'vec4'>;
    }

    // Bokeh de l'objectif avant la TRAA : la rotation des échantillons change à chaque frame, la TRAA en lisse le bruit.
    if (f.lens) node = lensBokeh(node, sp.getViewZNode(), this.lens.u);

    this.traaNode = null;
    if (f.traa) {
      const t = traa(node, depth, sp.getTextureNode('velocity'), this.camera) as unknown as TraaInternals;
      this.owned.push(t);
      this.traaNode = t;
      node = t.getTextureNode();
    }

    // Flou de mouvement (C19) : vélocité en UV = vélocité NDC × (½, −½), comme TRAANode. Étage absent si le drapeau est faux.
    if (f.motionBlur) {
      const vel = sp.getTextureNode('velocity') as unknown as { rg: Node<'vec2'> };
      const velUV = vel.rg.mul(vec2(0.5, -0.5)).mul(this.motionScale);
      node = motionBlur(convertToTexture(node), velUV, int(MOTION_SAMPLES));
    }

    if (f.dof && !f.lens) {
      const d = dof(node, sp.getViewZNode(), this.dofFocus, this.dofFocalLength, this.dofAperture);
      this.owned.push(d);
      // DepthOfFieldNode est un TempNode vec4 ; ses typings r186 ne l'exposent pas comme Node<'vec4'>.
      node = d as unknown as Node<'vec4'>;
    }

    // Aberration chromatique liée au flou (C19) : CoC recalculé comme la profondeur de champ (même formule, mêmes
    // uniforms), décalage radial de R (vers l'extérieur) et de B (vers le centre) proportionnel au CoC : nul sur le net.
    // Chaque étage lit la sortie du précédent : le bloom part de l'image aberrée (sinon il écraserait l'aberration).
    if (f.chroma) {
      const src = convertToTexture(node);
      const viewZ = sp.getViewZNode();
      // Fond sans géométrie (profondeur 1) : traité comme net. Sinon ses pixels, au CoC maximal, iraient chercher l'encre
      // voisine et borderaient de couleur le texte posé dans le plan net (mesuré : liseré jaune/cyan).
      const geom = float(1).sub(step(float(0.999999), depth.sample(uv()).r));
      const coc = smoothstep(float(0), this.dofFocalLength, abs(viewZ.negate().sub(this.dofFocus))).mul(geom);
      const offset = uv().sub(0.5).mul(this.chromaStrength).mul(coc);
      const r = src.sample(uv().add(offset)).r;
      const b = src.sample(uv().sub(offset)).b;
      const g = src.sample(uv()).g;
      const a = src.sample(uv()).a;
      node = vec4(r, g, b, a) as unknown as Node<'vec4'>;
    }

    if (f.bloom) {
      const src = convertToTexture(node);
      const b = bloom(src, this.bloomStrength, this.bloomRadius, this.bloomThreshold);
      this.owned.push(b);
      node = src.add(b);
      if (f.lensDirt) {
        this.dirtTexture ??= createLensDirtTexture();
        // Le halo apporte de la lumière, sans changer l'alpha de la scène.
        node = vec4(node.rgb.add(lensDirt(b, texture(this.dirtTexture), this.lensDirtIntensity).rgb), node.a);
      }
    }

    // Optique de l'objectif en dernier : géométrie et vignetage s'appliquent à toute la lumière qui atteint le capteur.
    if (f.lens) node = lensOptics(node, this.lens.u);

    this.pipeline.outputNode = node;
    this.pipeline.needsUpdate = true;
    this.compiled = false;
    this.graph++;
  }

  /** Décalage TRAA de la frame en UV (vecteur nul sans TRAA). Lu avant le rendu, comme TRAA le fera. */
  jitterUV(): [number, number] {
    const t = this.traaNode;
    if (!t) return [0, 0];
    const size = this.renderer.getDrawingBufferSize(this.size);
    const [jx, jy] = HALTON[t._jitterIndex % HALTON.length]!;
    return [(0.5 - jx!) / size.x, (0.5 - jy!) / size.y];
  }

  /**
   * Rendu du pipeline dans la cible courante, à appeler après `prepare()` (sinon frames noires, voir `configure`).
   * Les passes préalables (captures, ombres, GI) sont faites avant.
   */
  render(): void {
    if (!this.flags) this.configure(IMAGE_FLAGS_OFF);
    this.subsurface?.tick();
    // Une frame par rendu. PassNode (updateBefore de type FRAME) ne refait la passe de scène qu'une fois par frameId, et
    // frameId n'avance qu'avec la boucle interne du renderer (requestAnimationFrame). Deux rendus dans le même tick
    // (tests, captures, préchauffage) relisaient l'image précédente, selon la charge du GPU (T72 instable, première image
    // lue « plate »). Champ privé de Renderer (r186) : `_nodes.nodeFrame`.
    const frame = (this.renderer as unknown as { _nodes: { nodeFrame: { frameId: number } } })._nodes.nodeFrame;
    if (frame.frameId === this.lastFrameId) frame.frameId++;
    this.lastFrameId = frame.frameId;
    // r187 enregistre le callback TRAA pendant la construction des shaders, après les callbacks « avant »
    // de la première frame d'un nouveau contexte. Cette frame n'a pas de décalage caméra à compenser.
    // Même invalidation que RenderPipeline._update() ; contrôlée sur la passe réelle par test:r187.
    const p = this.pipeline as unknown as { _toneMapping: number; _outputColorSpace: string };
    const rebuild = this.pipeline.needsUpdate || p._toneMapping !== this.renderer.toneMapping
      || p._outputColorSpace !== this.renderer.outputColorSpace;
    const [x, y] = this.jitter && !rebuild ? this.jitterUV() : [0, 0];
    glassJitterUV.value.set(x, y);
    this.pipeline.render();
  }

  /** Décalage nul : à appeler pour tout rendu direct (le verre lit alors le décor sans compensation). */
  reset(): void { glassJitterUV.value.set(0, 0); }

  dispose(): void {
    for (const n of this.owned) n.dispose?.();
    this.owned = [];
    // RenderPipeline.dispose ne libère que le matériau du quad : la passe de scène (et sa cible MRT) est à nous.
    this.scenePass.dispose();
    this.dirtTexture?.dispose();
    this.dirtTexture = null;
    this.depthPass?.dispose();
    this.depthPass = null;
    this.pipeline.dispose();
  }
}
