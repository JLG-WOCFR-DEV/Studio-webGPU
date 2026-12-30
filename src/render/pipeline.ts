// Pipeline d'image (C16) : passe de scène en MRT → SSR (métaux seulement) → TRAA → profondeur de champ → bloom →
// sortie (tone mapping de renderer.toneMapping, appliqué par RenderPipeline).
//
// Décalage TRAA et verre (option C, PLAN_v2.5 §3.2) : TRAA décale la projection de la caméra pendant
// `pipeline.render()` (OnBeforeRenderPipeline), la capture du décor (BackdropManager.capture, appelée AVANT)
// reste non décalée. Le verre lit donc le décor à l'endroit décalé : on lui transmet le décalage en UV
// (glassJitterUV) et il le soustrait à ses lectures (transmissionNodes.ts).
//
// Décalage de la frame (r188, examples/jsm/tsl/display/TRAANode.js) : offset = Halton[i] − 0,5 px, appliqué par une
// translation de la matrice de projection (r187 : setViewOffset, même décalage) de offset/taille du drawing buffer
// → UV (y vers le bas) : Δ = ((0,5 − jx)/W, (0,5 − jy)/H).
// Le décalage vient de la projection (P02, P12) : constant sur l'écran, donc une seule valeur par frame.
// `i` = `_jitterIndex` de la TRAA (API interne, lue à l'instant du rendu ; incrémentée après le rendu).
//
// Suréchantillonnage temporel (TAAU, `setUpscaling`) : la passe de scène et les étages placés avant l'anticrénelage sont
// rendus à `renderScale` fois la taille du canevas ; TAAUNode de three reconstruit l'image à la taille du canevas avec
// son historique, à la place de la TRAA. Les étages suivants (flou, bloom, objectif) restent en pleine taille. Le
// décalage se compte alors en pixels de la passe de scène : W et H ci-dessus sont ceux de l'entrée de la TAAU.
import { HalfFloatType, Matrix4, MeshBasicNodeMaterial, DoubleSide, RenderPipeline, Vector2, type DirectionalLight, type PerspectiveCamera, type Texture, type WebGPURenderer, type Scene, type Camera, type Node, type NodeBuilder, type Object3D, type MeshPhysicalNodeMaterial } from 'three/webgpu';
import {
  pass, mrt, output, velocity, normalView, materialMetalness, materialRoughness, vec4, uniform, convertToTexture, renderGroup,
  uv, vec2, vec3, float, int, smoothstep, step, abs, max, select, materialClearcoat, materialClearcoatRoughness, texture, Fn, mix, screenUV, builtinShadowContext, builtinAOContext, context, rtt,
} from 'three/tsl';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import { taau as motionTaau } from 'three-advanced-techniques/rendering/taau/TAAUNode.js';
import { taau } from 'three/addons/tsl/display/TAAUNode.js';
import { dof } from 'three/addons/tsl/display/DepthOfFieldNode.js';
import { ssr as stockSSR } from 'three/addons/tsl/display/SSRNode.js';
import { ssgi } from 'three/addons/tsl/display/SSGINode.js';
import { sss as screenShadows } from 'three/addons/tsl/display/SSSNode.js';
import {
  bloom as fastBloom,
  motionBlur as tileMotionBlur,
  ssr as newtonSSR,
  ssrGBuffer,
  ssrComposite,
  xeGTAO,
} from 'three-advanced-techniques';
import { glassJitterUV } from '../glass/uniforms.js';
import { CameraLens, lensBokeh, lensBokehSplit, lensOptics } from './lens.js';
import { lensDirt } from 'three/addons/tsl/display/lensDirt.js';
import { createLensDirtTexture } from './lensDirtTexture.js';
import { painterly } from './painterly.js';
import type { SceneReflections } from './scene-reflections.js';
import type { LightShafts } from './lightShafts.js';
import { subsurfaceAlbedo, type SubsurfaceStage } from './subsurface.js';
import type { Material } from 'three/webgpu';
import { SdfGI, sdfGIExcluded } from '../gi/sdfGI.js';

/**
 * Flou de mouvement (C19) : moyenne de `n` échantillons répartis de −½ à +½ de la vélocité (UV), centrée sur le pixel.
 * Addon de three r188 (correction #35290) : ni gain à vitesse nulle, ni division par zéro avec un seul échantillon.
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
  /** Touches de peinture et grain fixe en sortie du pipeline. Faux par défaut. */
  painterly?: boolean;
  /**
   * Rayons de lumière (lightShafts.ts) : diffusion du soleil dans l'air, en volume sur sa carte d'ombre. Avant la TRAA,
   * qui lisse le grain de l'échantillonnage. N'agit que si `shafts` est fourni. Faux par défaut.
   */
  godrays?: boolean;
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
  /**
   * Occlusion ambiante XeGTAO (demi-résolution + accumulation temporelle SVGF), appliquée uniquement à l'éclairage
   * ambiant/indirect via `builtinAOContext` (ne salit ni la lumière directe, ni le spéculaire, ni les caustiques).
   * Partage la passe de profondeur opaque de `contactShadows`. Faux par défaut.
   */
  ao?: boolean;
}

export const IMAGE_FLAGS_OFF: Readonly<ImageFlags> = {
  ssr: false, traa: false, dof: false, bloom: false, motionBlur: false, chroma: false, coatSSR: false, lens: false, lensDirt: false,
  godrays: false, gi: false, contactShadows: false, ao: false, painterly: false,
};

/** Champs de SSGINode (r187, sans types) réglés ici. */
interface SSGIInternals extends Disposable { getAONode(): Node<'vec4'>; getGINode(): Node<'vec4'>; sliceCount: { value: number }; stepCount: { value: number }; radius: { value: number }; giIntensity: { value: number }; aoIntensity: { value: number }; thickness: { value: number } }
/** Champs de SSSNode (r187, sans types). */
interface ContactInternals extends Disposable { maxDistance: { value: number }; thickness: { value: number }; quality: { value: number }; getTextureNode(): { sample(p: unknown): Node<'vec4'> } }

/**
 * Poids de base de l'image courante dans la TAAU. Le défaut de TAAUNode (0,025) accumule plus longtemps : mesuré à 67 %
 * sur la bouteille givrée, il laisse l'image plus floue en orbite (34,0 dB contre le plein format, 35,0 dB à 0,05) sans
 * gain au repos (37,8 dB contre 38,4 dB). 0,05 est le poids de base de la TRAA, et donne la même stabilité d'une image à
 * la suivante qu'elle (58 dB). Au-delà, le grain des effets tirés au sort revient (54 dB à 0,1, 51 dB à 0,2).
 */
const TAAU_FRAME_WEIGHT = 0.05;

/**
 * TAAU « mouvement net » (three-advanced-techniques) : réglages en mouvement (ceux du nœud, poids de base de la TRAA) et
 * réglages au repos, appliqués quand la caméra n'a pas bougé depuis TAAU_REST_FRAMES images et que la page ne signale
 * aucun mouvement d'objet (`stillScene`). Ce sont des uniformes : basculer ne recompile rien.
 *
 * Au repos, mesuré en boucle réelle à 67 % (tools/bench-taau-stability.mjs, 1280 × 720, RTX 4080 ; dragon, bouteille,
 * boule, prisme), contre les réglages en mouvement :
 *   - écart entre deux images : 50,1 → 60,7 dB (dragon), 58,6 → 62,4, 60,8 → 68,4, 59,8 → 63,2 dB ; le mode « Standard »
 *     fait 57,7, 62,0, 65,5 et 63,3 dB ;
 *   - scintillement moyen divisé par 2 à 3, pires pixels (99,9e centile) 8,0 → 2,2 niveaux sur le dragon ;
 *   - justesse contre la pleine résolution : 36,9 / 44,8 / 47,2 / 48,6 dB, toujours au-dessus de « Standard ».
 * Ce qui compte, par ordre d'effet :
 *   - depthRejectTolerance 0,1 : la profondeur dilatée change d'un décalage à l'autre sur les silhouettes ; à 2 %, ces
 *     pixels passaient pour découverts à chaque image, perdaient leur verrou et repartaient de l'image courante ;
 *   - poids 0,01 jusqu'à 48 images, boîte de couleur RGB seule (la boîte YCoCg en plus rognait l'historique un peu
 *     autrement à chaque décalage) ;
 *   - verrou des détails fins sans test de forme, jamais levé par la luminance (reflets fins du verre) ;
 *   - noyau un peu plus large (σ 0,6 pixel de sortie au lieu de 0,47) : l'image courante varie moins d'un décalage à
 *     l'autre ; le détail revient par l'accumulation.
 */
const TAAU_MOTION = {
  currentFrameWeight: TAAU_FRAME_WEIGHT, maxAccumulation: 16, depthRejectTolerance: 0.02, kernelSigma: 0.47,
  lockDetection: 1, lockThreshold: 0.2, lockLumaTolerance: 0.1, clipColorSpace: 'ycocg',
} as const;
const TAAU_REST = {
  currentFrameWeight: 0.01, maxAccumulation: 48, depthRejectTolerance: 0.1, kernelSigma: 0.6,
  lockDetection: 0, lockThreshold: 0.1, lockLumaTolerance: 1, clipColorSpace: 'rgb',
} as const;
/** Images sans mouvement de caméra avant de passer aux réglages du repos. */
const TAAU_REST_FRAMES = 3;

/** Nombre d'échantillons du flou de mouvement (le budget de C19 est mesuré à 16). */
const MOTION_SAMPLES = 16;

// Séquence de Halton (bases 2 et 3), identique à computeHaltonOffsets(32) de three (TAAUtils.js, non typée).
function halton(index: number, base: number): number {
  let fraction = 1, result = 0;
  while (index > 0) { fraction /= base; result += fraction * (index % base); index = Math.floor(index / base); }
  return result;
}
const HALTON = Array.from({ length: 32 }, (_, i) => [halton(i + 1, 2), halton(i + 1, 3)] as const);

/** Champ privé de TRAANode et de TAAUNode (r188) : index du décalage de la frame en cours. */
interface TraaInternals { getTextureNode(): Node<'vec4'>; _jitterIndex: number; dispose?(): void }
/** Étage dont la taille suit `resolutionScale` (SSRNode, SSGINode, SSSNode) et sa part de l'échelle de rendu. */
interface ScaledStage { node: { resolutionScale: number }; factor: number }
/** Cible à échelle réglable : passe de scène, passe de profondeur, composition avant la TAAU. */
interface Scalable { setResolutionScale(scale: number): unknown; renderTarget: { width: number; height: number } | null }

type Disposable = { dispose?(): void };

export class ImagePipeline {
  /** Reflets de scène facultatifs ; le pipeline photographique reste partagé. */
  reflections: SceneReflections | null = null;
  /** Rayons de lumière du soleil (étage `godrays`) ; à fournir avant le `configure` qui l'active. */
  shafts: LightShafts | null = null;
  readonly pipeline: RenderPipeline;
  /** Passe de scène : sortie couleur, profondeur, normale (vue), vélocité, métal/rugosité. */
  readonly scenePass: ReturnType<typeof pass>;
  readonly bloomStrength = uniform(0.35).setGroup(renderGroup);
  readonly bloomRadius = uniform(0.4).setGroup(renderGroup);
  readonly bloomThreshold = uniform(0.9).setGroup(renderGroup);
  readonly lensDirtIntensity = uniform(2).setGroup(renderGroup);
  readonly painterlyIntensity = uniform(0.75).setGroup(renderGroup);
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
  /** Occlusion ambiante XeGTAO (étage `ao`) : rayon (unités monde) et intensité. */
  aoRadius = 0.35;
  aoIntensity = 1.0;
  /** Lumière des ombres de contact (étage `contactShadows`) : à fournir avant le `configure` qui l'active. */
  contactLight: DirectionalLight | null = null;
  /** Longueur des ombres de contact et épaisseur supposée des objets (unités du monde), lues à la construction. */
  contactDistance = 0.08;
  contactThickness = 0.012;
  /** Passe de profondeur opaque partagée entre `contactShadows` et `ao` (XeGTAO). */
  private depthPass: ReturnType<typeof pass> | null = null;
  private fastBloomNode: { strength: number; radius: number; threshold: number } | null = null;
  private motionBlurNode: { objectAmount: number; cameraRotationAmount: number; cameraTranslationAmount: number } | null = null;
  private aoNode: { radius: number; intensity: number } | null = null;
  /**
   * Lumière indirecte SDF (src/gi/sdfGI.ts), hors des ImageFlags (les préréglages de la page n'y touchent pas) : voir
   * `setSdfGI`. L'étage survit aux reconstructions du graphe (ses volumes ne dépendent pas des autres étages).
   */
  private sdfgiOn = false;
  private sdfgiStage: SdfGI | null = null;
  /** Racines des objets mobiles transmises à l'étage sdfgi (objet posé, plateau tournant) ; à fournir avant de l'activer. */
  sdfgiDynamicRoots: Object3D[] = [];
  private readonly maxAttachmentBytes: number;
  private mrtNewtonSSR = false;
  /** Couleur diffuse rangée dans les canaux libres de la passe de scène (normale.a, vitesse.zw). */
  readonly albedoPacked: boolean;
  /** Compensation du décalage TRAA dans le verre. false = décalage forcé à 0 (mesure de référence, T58). */
  jitter = true;
  private flags: Required<ImageFlags> | null = null;
  private traaNode: TraaInternals | null = null;
  /** Suréchantillonnage demandé (`setUpscaling`) et échelle de rendu demandée (`setRenderScale`). */
  private upscaling = false;
  private motionReconstruction = false;
  /** Résolution « mouvement net » (three-advanced-techniques) en place ; null sinon. Réglages numériques = uniformes. */
  private motionResolve: (Record<string, unknown> & { currentFrameWeight: unknown; maxAccumulation: unknown }) | null = null;
  /** Réglages appliqués à la TAAU « mouvement net » (null : pas encore), images de caméra immobile, dernière pose. */
  private taauRest: boolean | null = null;
  private stillFrames = 0;
  private readonly lastCameraPose = new Matrix4();
  private readonly lastCameraProjection = new Matrix4();
  /**
   * La page le met à faux quand quelque chose bouge sous une caméra fixe (plateau tournant, objet en main) : la TAAU garde
   * alors ses réglages de mouvement (un historique long traînerait derrière l'objet).
   */
  stillScene = true;
  private scale = 1;
  /** Entrée de la TAAU (passe de scène ou composition), dont la taille fixe le décalage ; null sans TAAU. */
  private taauInput: Scalable | null = null;
  /** Composition des étages placés avant la TAAU, rendue à l'échelle de la scène ; null s'il n'y en a pas. */
  private composite: (Scalable & Disposable) | null = null;
  private scaled: ScaledStage[] = [];
  private owned: Disposable[] = [];
  private readonly size = new Vector2();

  /**
   * `subsurface` : diffusion d'écran (subsurface.ts). Ajoute la cible `sss` à la passe de scène, soit 40 octets par
   * échantillon : le device doit avoir demandé `maxColorAttachmentBytesPerSample` (32 par défaut en WebGPU).
   */
  constructor(private readonly renderer: WebGPURenderer, private readonly scene: Scene, private readonly camera: Camera,
    private subsurfaceStage: SubsurfaceStage | null = null, gbuffer: { albedo?: boolean } = {}) {
    // Couleur diffuse de chaque matériau (étages `gi` et diffusion) dans les canaux libres de deux cibles : aucun octet de
    // plus par échantillon. Lue par SSRNode et la TRAA : normale.rgb et vitesse.xy seulement.
    this.albedoPacked = !!subsurfaceStage || !!gbuffer.albedo;
    // Rendu sans GPU (tests sous Node, backend absent) : valeur minimale garantie par WebGPU.
    this.maxAttachmentBytes = (renderer.backend as unknown as { device?: { limits?: { maxColorAttachmentBytesPerSample?: number } } } | undefined)?.device?.limits?.maxColorAttachmentBytesPerSample ?? 32;
    this.scenePass = pass(scene, camera);
    this.mrtNewtonSSR = this.canUseNewtonSSR();
    this.scenePass.setMRT(this.sceneTargets(this.mrtNewtonSSR));
    this.pipeline = new RenderPipeline(renderer, vec4(0.0, 0.0, 1.0, 1.0));
  }

  private canUseNewtonSSR(): boolean {
    if (this.reflections) return false;
    const needed = 30 + (this.albedoPacked ? 8 : 0) + (this.subsurfaceStage ? 8 : 0);
    return this.maxAttachmentBytes >= needed;
  }

  get subsurface(): SubsurfaceStage | null { return this.subsurfaceStage; }

  /**
   * Ajoute l'étage de diffusion en cours de route (une compilation, puis `prepare`). Réservé à un pipeline qui range la
   * couleur diffuse (`gbuffer.albedo`) : sans elle, la passe de scène entière changerait de contenu.
   */
  setSubsurface(stage: SubsurfaceStage): void {
    if (this.subsurfaceStage === stage || !this.albedoPacked) return;
    this.subsurfaceStage = stage;
    this.mrtNewtonSSR = this.canUseNewtonSSR();
    this.scenePass.setMRT(this.sceneTargets(this.mrtNewtonSSR));
    // La cible gagne une texture : reconstruite au rendu suivant.
    this.scenePass.renderTarget.dispose();
    if (this.flags) this.build(this.flags);
  }

  /** Cibles de la passe de scène. */
  private sceneTargets(useNewtonSSR: boolean): ReturnType<typeof mrt> {
    const packed = this.albedoPacked, subsurface = this.subsurfaceStage;
    if (useNewtonSSR) {
      // Newton SSR (three-advanced-techniques) : ssrNormals (8 B) + ssrDepth (2 B) + ssrSpecular (4 B) = 14 B.
      // Le verre custom (GlassMaterial) et le dessus miroir (ssrExclude de pedestalMirror.ts) sont masqués de ssrSpecular.
      const gbuf = ssrGBuffer() as { ssrNormals: Node; ssrDepth: Node; ssrSpecular: Node<'vec4'> };
      const ssrSpecular = Fn(([], builder: NodeBuilder) => {
        const material = builder.material as MeshPhysicalNodeMaterial;
        if (material.type === 'GlassMaterial') return vec4(0, 0, 0, 1);
        const keep = material.userData.ssrExclude as Node<'float'> | undefined;
        return keep ? vec4(gbuf.ssrSpecular.rgb.mul(keep.max(0).sqrt()), gbuf.ssrSpecular.a) : gbuf.ssrSpecular;
      })();
      const targets = mrt({
        output,
        ...(packed ? { normal: vec4(normalView, subsurfaceAlbedo().r) } : {}),
        velocity: packed ? vec4((velocity as unknown as Node<'vec4'>).xy, subsurfaceAlbedo().gb) : velocity,
        ssrNormals: gbuf.ssrNormals,
        ssrDepth: gbuf.ssrDepth,
        ssrSpecular,
        ...(subsurface ? { sss: Fn(([], builder: NodeBuilder) => (builder.material.userData.sssOutput as Node<'vec4'> | undefined) ?? vec4(0))() } : {}),
      });
      if (subsurface) targets.setClearColor('sss', 0, 0);
      return targets;
    }
    // Normale et métal/rugosité en HalfFloat (format par défaut de PassNode) : pas d'encodage RG16.
    const targets = mrt({
      output,
      // Matériaux diffusants : leur couleur diffuse dans les canaux libres (normale.a, vitesse.zw), relue par l'étage `sss`.
      normal: packed ? vec4(normalView, subsurfaceAlbedo().r) : vec4(normalView, 1.0),
      velocity: packed ? vec4((velocity as unknown as Node<'vec4'>).xy, subsurfaceAlbedo().gb) : velocity,
      // b : vernis (clearcoat) pour coatSSR ; canal sans autre lecteur.
      metalrough: Fn(([], builder: NodeBuilder) => {
        const material = builder.material as MeshPhysicalNodeMaterial;
        const coat = material.userData.localCoatSSR ? material.clearcoatNode as Node<'float'> | null : null;
        // `ssrExclude` (0 à 1) : part de la surface laissée aux SSR ; le dessus d'un piédestal miroir (pedestalMirror.ts) en sort.
        const keep = material.userData.ssrExclude as Node<'float'> | undefined;
        const metal = keep ? materialMetalness.mul(keep) : materialMetalness, varnish = coat ?? materialClearcoat;
        return vec4(metal, materialRoughness, keep ? varnish.mul(keep) : varnish, coat ? materialClearcoatRoughness : float(1));
      })(),
      // Diffus et identifiant des matériaux diffusants ; rien ailleurs (alpha 0 : pixel ignoré par l'étage).
      ...(subsurface ? { sss: Fn(([], builder: NodeBuilder) => (builder.material.userData.sssOutput as Node<'vec4'> | undefined) ?? vec4(0))() } : {}),
    });
    if (subsurface) targets.setClearColor('sss', 0, 0);
    return targets;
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
      lens: flags.lens ?? false, lensDirt: flags.lensDirt ?? false, godrays: flags.godrays ?? false,
      gi: flags.gi ?? false, contactShadows: flags.contactShadows ?? false, ao: flags.ao ?? false, painterly: flags.painterly ?? false,
    };
    const f = this.flags;
    if (f && f.ssr === n.ssr && f.traa === n.traa && f.dof === n.dof && f.bloom === n.bloom
      && f.motionBlur === n.motionBlur && f.chroma === n.chroma && f.coatSSR === n.coatSSR && f.lens === n.lens && f.lensDirt === n.lensDirt
      && f.godrays === n.godrays && f.gi === n.gi && f.contactShadows === n.contactShadows && f.ao === n.ao && f.painterly === n.painterly) return;
    this.flags = { ...n };
    this.build(this.flags);
  }

  /**
   * Bokeh de l'objectif à couches avant / arrière séparées par le plan net (lens.ts, `lensBokehSplit`) ; faux : couches
   * relatives au pixel (`lensBokeh`). Défaut : `?bokehsplit`, sinon vrai. Changer reconstruit le graphe si l'étage `lens`
   * est en place (une compilation, puis `prepare`).
   */
  get bokehSplit(): boolean { return this.lens.split; }
  setBokehSplit(on: boolean): void {
    if (this.lens.split === on) return;
    this.lens.split = on;
    if (this.flags?.lens) this.build(this.flags);
  }

  /** Étages en place (null avant le premier `configure`). */
  get currentFlags(): Readonly<Required<ImageFlags>> | null { return this.flags; }

  /**
   * Lumière indirecte SDF (src/gi/sdfGI.ts) : volume de sondes tracées dans une SDF de la scène, en compute sur le device
   * de three. Changer cet état reconstruit le graphe (une compilation, puis `prepare`). Faux par défaut.
   */
  setSdfGI(on: boolean): void {
    if (this.sdfgiOn === on) return;
    this.sdfgiOn = on;
    if (this.sdfgiStage) this.sdfgiStage.enabled = on;
    if (this.flags) this.build(this.flags);
  }

  get sdfgiActive(): boolean { return this.sdfgiOn; }

  /** L'étage sdfgi (null tant qu'il n'a jamais été activé). */
  get sdfgi(): SdfGI | null { return this.sdfgiStage; }

  private ensureSdfGI(): SdfGI {
    this.sdfgiStage ??= new SdfGI(this.renderer, this.scene);
    this.sdfgiStage.dynamicRoots = this.sdfgiDynamicRoots;
    this.sdfgiStage.enabled = true;
    return this.sdfgiStage;
  }

  /**
   * Suréchantillonnage temporel : la TAAU remplace la TRAA et la scène est rendue à `renderScale`. Sans l'étage `traa`,
   * la demande est gardée mais reste sans effet. Changer cet état reconstruit le graphe (une compilation, puis `prepare`).
   */
  setUpscaling(on: boolean, motionReconstruction = false): void {
    if (this.upscaling === on && this.motionReconstruction === motionReconstruction) return;
    this.motionReconstruction = motionReconstruction;
    this.upscaling = on;
    if (this.flags?.traa) this.build(this.flags);
  }

  /** Nœud de la TAAU « mouvement net » en place (réglages numériques modifiables à chaud), null sinon. */
  get motionTaau(): Record<string, unknown> | null { return this.motionResolve; }

  /** Vrai quand la TAAU est en place (demandée, et étage `traa` actif). */
  get upscalingActive(): boolean { return this.upscaling && !!this.flags?.traa; }

  /**
   * Échelle de rendu de la scène (0,25 à 1), en part de la taille du canevas sur chaque axe. Sans effet tant que la
   * TAAU n'est pas en place. Ne change pas le graphe : les cibles sont redimensionnées à l'image suivante.
   */
  setRenderScale(scale: number): void {
    const s = Math.min(1, Math.max(0.25, scale));
    if (s === this.scale) return;
    this.scale = s;
    this.scaleDirty = true;
  }

  /** Échelle de rendu effective : celle demandée sous TAAU, 1 sinon. Les captures du verre la suivent. */
  get renderScale(): number { return this.upscalingActive ? this.scale : 1; }

  /**
   * Appliquée au rendu suivant, pas à la reconstruction : `prepare()` fait encore tourner les nœuds du graphe précédent
   * (compileAsync de r188), et une TRAA dont la passe de scène vient de changer de taille copie une profondeur de la
   * mauvaise taille (erreur de validation WebGPU, mesurée au passage 100 % → 67 %).
   */
  private scaleDirty = false;
  private applyScale(): void {
    this.scaleDirty = false;
    const k = this.renderScale;
    this.scenePass.setResolutionScale(k);
    this.depthPass?.setResolutionScale(k);
    this.composite?.setResolutionScale(k);
    for (const s of this.scaled) s.node.resolutionScale = s.factor * k;
  }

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


  private asTexture(node: Node<'vec4'>): ReturnType<typeof convertToTexture> {
    const src = convertToTexture(node);
    // Seule la cible créée ici nous appartient. Une entrée déjà échantillonnable reste gérée par son étage.
    if (src !== node && src.isRTTNode) this.owned.push(src);
    return src;
  }

  private build(f: Required<ImageFlags>): void {
    this.reflections?.configure(f.ssr);
    for (const n of this.owned) n.dispose?.();
    this.owned = [];
    this.scaled = [];
    this.composite = null;
    this.taauInput = null;
    this.fastBloomNode = null;
    this.motionBlurNode = null;
    this.aoNode = null;
    const up = this.upscaling && f.traa;
    const sp = this.scenePass;
    const wantNewton = this.canUseNewtonSSR();
    if (wantNewton !== this.mrtNewtonSSR) {
      this.mrtNewtonSSR = wantNewton;
      sp.setMRT(this.sceneTargets(wantNewton));
      sp.renderTarget.dispose();
    }
    // Passe de profondeur opaque partagée entre les ombres de contact (`contactShadows`) et XeGTAO (`ao`).
    const ensureDepthPass = (): ReturnType<typeof pass> => {
      if (!this.depthPass) {
        this.depthPass = pass(this.scene, this.camera);
        this.depthPass.transparent = false;
        this.depthPass.overrideMaterial = new MeshBasicNodeMaterial({ side: DoubleSide });
        this.depthPass.contextNode = context({ getAO: null }) as never;
      }
      return this.depthPass;
    };
    let ctxNode: Node | null = null;
    if (f.contactShadows && this.contactLight) {
      const dp = ensureDepthPass();
      const s = screenShadows(dp.getTextureNode('depth'), this.camera, this.contactLight) as unknown as ContactInternals;
      s.maxDistance.value = this.contactDistance; s.thickness.value = this.contactThickness; s.quality.value = 0.6;
      this.owned.push(s);
      this.scaled.push({ node: s as unknown as ScaledStage['node'], factor: 1 });
      ctxNode = builtinShadowContext(s.getTextureNode().sample(screenUV).r, this.contactLight) as unknown as Node;
    }
    // Lumière indirecte SDF : irradiance ajoutée à l'indirect diffus (contexte `getGI` de three, après l'AO), occlusion
    // SDF facultative multipliée à celle de XeGTAO sur l'ambiant seul. Direct, spéculaire, caustiques et verre intacts.
    const sdf = this.sdfgiOn ? this.ensureSdfGI() : null;
    const sdfAO = sdf ? sdf.aoNode() as Node<'float'> : null;
    if (f.ao) {
      const dp = ensureDepthPass();
      const ao = xeGTAO(dp.getTextureNode('depth'), this.camera as PerspectiveCamera, {
        radius: this.aoRadius,
        intensity: this.aoIntensity,
        power: 1.8,
        resolutionScale: 0.5,
      });
      this.owned.push(ao);
      // XeGTAO se cale sur le drawing buffer (pas sur depthPass) : suivre renderScale évite de tourner en 1:1 à 50 %.
      this.scaled.push({ node: ao as unknown as ScaledStage['node'], factor: 0.5 });
      this.aoNode = ao as unknown as { radius: number; intensity: number };
      const xeAO = ao.getMaterialAONode();
      const matAO = sdfAO ? (xeAO as unknown as Node<'float'>).mul(sdfAO) as unknown as typeof xeAO : xeAO;
      ctxNode = ctxNode
        ? (builtinAOContext(matAO, ctxNode as never) as unknown as Node)
        : (builtinAOContext(matAO) as unknown as Node);
    }
    if (sdf && sdfAO) {
      const gi = sdf.giNode() as Node<'vec3'>;
      type Hook = (input: Node | null, builder: { material: Material }) => Node | null;
      const value: Record<string, Hook> = {
        getGI: (input, { material }) => (sdfGIExcluded(material) ? input : input ? (input as Node<'vec3'>).add(gi) as unknown as Node : gi),
      };
      if (!f.ao) value.getAO = (input, { material }) => (sdfGIExcluded(material) ? input : input ? (input as Node<'float'>).mul(sdfAO) as unknown as Node : sdfAO);
      ctxNode = context(ctxNode as never, value as never) as unknown as Node;
    }
    sp.contextNode = ctxNode as never;
    // PassNode (r188, _getContextNode) garde le contexte fusionné en cache tant que sa `version` ne change pas, sans regarder
    // `contextNode` : sans cette invalidation, activer à chaud XeGTAO, les ombres de contact ou sdfgi laissait l'ancien
    // contexte aux matériaux (mesuré sur sdfgi : aucune lumière indirecte tant que l'étage n'était pas actif au chargement).
    sp.needsUpdate = true;
    const color = sp.getTextureNode('output');
    const depth = sp.getTextureNode('depth');
    let node: Node<'vec4'> = color;

    if (f.ssr && this.mrtNewtonSSR) {
      // SSRNode (et sa ColorPyramidNode) suivent déjà la taille de scenePass (donc renderScale) et tracent à 0.5x de ce G-buffer.
      const refl = newtonSSR(color, sp, {
        thickness: 0.15,
        roughnessCutoff: 0.6,
        roughnessFadeStart: 0.25,
        resolutionScale: 0.5,
      });
      this.owned.push(refl);
      node = ssrComposite(color, refl, this.scene.environment, {
        environmentIntensity: () => this.scene.environmentIntensity,
        environmentRotation: this.scene.environmentRotation,
      }) as unknown as Node<'vec4'>;
    } else if (f.ssr && (!this.reflections || f.coatSSR)) {
      const mr = sp.getTextureNode('metalrough');
      // reflectNonMetals = false (défaut de SSRNode) : seuls les métaux (metalness > 0) sont tracés. Le verre est
      // diélectrique, donc masqué. Le socle (diélectrique) n'en reçoit qu'avec coatSSR (vernis).
      // La normale est lue par texture (SSRNode lit `.rgb` et échantillonne la texture) : passer le TextureNode.
      const normalTex = sp.getTextureNode('normal') as unknown as Node<'vec3'>;
      // coatSSR : les surfaces vernies (canal b) sont tracées avec le poids et la rugosité du vernis ; les métaux gardent
      // leur métal et leur rugosité. Sans coatSSR, entrées d'origine.
      // Le SSR avancé traite le lobe de base. Conserver le chemin du vernis séparé, sans doubler les métaux.
      const metal = this.reflections ? mr.b.mul(this.coatReflect).mul(mr.r.oneMinus())
        : f.coatSSR ? max(mr.r, mr.b.mul(this.coatReflect)) : mr.r;
      // Alpha vaut 1 par défaut ; l'eau peut fournir sa propre rugosité du vernis.
      const coatRough = select(mr.a.lessThan(1.0), mr.a, this.coatRoughness);
      const rough = this.reflections ? coatRough
        : f.coatSSR ? select(mr.r.greaterThan(0.0), mr.g, coatRough) : mr.g;
      const s = stockSSR(color, depth, normalTex, { camera: this.camera, metalnessNode: metal, roughnessNode: rough });
      // coatSSR : le socle couvre une grande partie de l'image ; tracé en demi-résolution (reflet doux), coût ÷ 4 environ.
      this.scaled.push({ node: s, factor: f.coatSSR ? 0.5 : 1 });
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
    // la couleur diffuse du pixel. Lorsque XeGTAO (`ao`) est actif sur l'ambiant, ne pas remultiplier l'AO en post-process.
    if (f.gi && this.albedoPacked) {
      const nTex = sp.getTextureNode('normal') as unknown as { sample(p: unknown): Node<'vec4'> };
      const vTex = sp.getTextureNode('velocity') as unknown as { sample(p: unknown): Node<'vec4'> };
      const g = ssgi(color, depth, sp.getTextureNode('normal'), this.camera as PerspectiveCamera) as unknown as SSGIInternals & Node<'vec4'>;
      g.sliceCount.value = 2; g.stepCount.value = 10; g.radius.value = this.giRadius; g.giIntensity.value = 10; g.aoIntensity.value = 1;
      this.owned.push(g);
      this.scaled.push({ node: g as unknown as ScaledStage['node'], factor: 1 });
      const albedo = vec3(nTex.sample(uv()).a, vTex.sample(uv()).zw);
      const bounce = g.getGINode().rgb;
      const base = f.ao ? node.rgb : node.rgb.mul(mix(float(1), g.getAONode().r, this.giOcclusion));
      node = vec4(base.add(albedo.mul(bounce).mul(this.giIntensity)), node.a) as unknown as Node<'vec4'>;
    }

    // Rayons de lumière : radiance diffusée ajoutée à la scène (et à ses reflets d'écran), avant la TRAA et le flou.
    if (f.godrays && this.shafts) node = vec4(node.rgb.add(this.shafts.node(depth)), node.a) as unknown as Node<'vec4'>;

    // Bokeh de l'objectif avant la TRAA : la rotation des échantillons change à chaque frame, la TRAA en lisse le bruit.
    if (f.lens) node = (this.lens.split ? lensBokehSplit : lensBokeh)(node, sp.getViewZNode(), this.lens.u);

    this.traaNode = null;
    this.motionResolve = null;
    this.taauRest = null;
    if (f.traa) {
      let t: TraaInternals;
      if (up) {
        // L'entrée de la TAAU doit avoir la taille de la scène : les étages d'avant sont composés dans une cible à la même
        // échelle (convertToTexture en ferait une à la taille du canevas, et la TAAU ne suréchantillonnerait plus rien).
        let input: Node<'vec4'> = color;
        if (node !== color) {
          const c = rtt(node, null, null, { resolutionScale: this.scale });
          this.composite = c as unknown as Scalable & Disposable;
          this.owned.push(this.composite);
          input = c as unknown as Node<'vec4'>;
        }
        this.taauInput = this.composite ?? (sp as unknown as Scalable);
        if (this.motionReconstruction) {
          const resolve = motionTaau(input as Parameters<typeof motionTaau>[0], depth, sp.getTextureNode('velocity'), this.camera as Parameters<typeof motionTaau>[3],
            { ...TAAU_MOTION, jitterPhases: HALTON.length });
          // Glass captures need the same phase before the resolve applies its camera offset.
          this.motionResolve = resolve as unknown as NonNullable<ImagePipeline['motionResolve']>;
          const phase = resolve as typeof resolve & { clearViewOffset(): void };
          const clear = phase.clearViewOffset.bind(phase);
          let index = 0;
          phase.clearViewOffset = () => { clear(); index = (index + 1) % HALTON.length; };
          t = { get _jitterIndex() { return index; }, getTextureNode: () => resolve.getTextureNode() as Node<'vec4'>,
            dispose: () => resolve.dispose() };
        } else {
          t = taau(input as unknown as Parameters<typeof taau>[0], depth, sp.getTextureNode('velocity'), this.camera) as unknown as TraaInternals;
          // Lu à la compilation du nœud (constante du shader).
          (t as unknown as { currentFrameWeight: number }).currentFrameWeight = TAAU_FRAME_WEIGHT;
        }
      } else {
        const traaInput = this.mrtNewtonSSR && f.ssr && node !== color
          ? rtt(node, null, null, { type: HalfFloatType })
          : node;
        if (traaInput !== node) this.owned.push(traaInput as unknown as Disposable);
        t = traa(traaInput as unknown as Node<'vec4'>, depth, sp.getTextureNode('velocity'), this.camera) as unknown as TraaInternals;
      }
      this.owned.push(t);
      this.traaNode = t;
      node = t.getTextureNode();
    }

    // Flou de mouvement par tuiles compute (McGuire/Guertin/Jimenez, three-advanced-techniques) : silhouettes propres et ciel corrigé.
    if (f.motionBlur) {
      const scale = this.motionScale.value as number;
      const mb = tileMotionBlur(this.asTexture(node), depth, this.camera, {
        velocityNode: sp.getTextureNode('velocity'),
        shutterAngle: 180,
        samples: MOTION_SAMPLES,
        objectAmount: scale,
        cameraRotationAmount: scale,
        cameraTranslationAmount: scale,
      });
      this.owned.push(mb);
      this.motionBlurNode = mb as unknown as { objectAmount: number; cameraRotationAmount: number; cameraTranslationAmount: number };
      node = mb as unknown as Node<'vec4'>;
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
      const src = this.asTexture(node);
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
      const src = this.asTexture(node);
      // Bloom 8 passes (three-advanced-techniques) : parité visuelle > 62 dB avec BloomNode 12 passes, −13 % temps GPU.
      const b = fastBloom(src, {
        strength: this.bloomStrength.value as number,
        radius: this.bloomRadius.value as number,
        threshold: this.bloomThreshold.value as number,
      });
      this.owned.push(b);
      this.fastBloomNode = b as unknown as { strength: number; radius: number; threshold: number };
      node = src.add(b) as unknown as Node<'vec4'>;
      if (f.lensDirt) {
        this.dirtTexture ??= createLensDirtTexture();
        // Le halo apporte de la lumière, sans changer l'alpha de la scène.
        node = vec4(node.rgb.add(lensDirt(b as never, texture(this.dirtTexture), this.lensDirtIntensity).rgb), node.a);
      }
    }

    // Optique de l'objectif : géométrie et vignetage s'appliquent à toute la lumière qui atteint le capteur.
    if (f.lens) node = lensOptics(node, this.lens.u);

    if (f.painterly) {
      const src = this.asTexture(node);
      node = painterly(src, this.painterlyIntensity);
    }

    this.scaleDirty = true;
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
    // TAAU : le décalage se compte en pixels de son entrée, à la taille qu'elle a au moment du rendu (comme TAAUNode).
    const input = this.taauInput?.renderTarget;
    if (input && this.motionReconstruction) {
      // Le resolve calcule son jitter avant le premier rendu de la cible et avant son redimensionnement.
      const scale = this.renderScale;
      size.set(Math.max(1, Math.floor(size.x * scale)), Math.max(1, Math.floor(size.y * scale)));
    } else if (input && input.width > 0) size.set(input.width, input.height);
    const [jx, jy] = HALTON[t._jitterIndex % HALTON.length]!;
    return [(0.5 - jx!) / size.x, (0.5 - jy!) / size.y];
  }

  /**
   * Rendu du pipeline dans la cible courante, à appeler après `prepare()` (sinon frames noires, voir `configure`).
   * Les passes préalables (captures, ombres, GI) sont faites avant.
   */
  /**
   * TAAU « mouvement net » : réglages du repos après TAAU_REST_FRAMES images de caméra immobile (pose et projection, hors
   * décalage sous-pixel, retiré après chaque rendu), réglages de mouvement dès qu'elle bouge.
   */
  private updateTaauRest(): void {
    const cam = this.camera as Camera & { projectionMatrix: Matrix4 };
    cam.updateMatrixWorld();
    const same = cam.matrixWorld.equals(this.lastCameraPose) && cam.projectionMatrix.equals(this.lastCameraProjection);
    this.lastCameraPose.copy(cam.matrixWorld);
    this.lastCameraProjection.copy(cam.projectionMatrix);
    this.stillFrames = same && this.stillScene ? this.stillFrames + 1 : 0;
    const rest = this.stillFrames >= TAAU_REST_FRAMES;
    if (rest === this.taauRest || !this.motionResolve) return;
    this.taauRest = rest;
    Object.assign(this.motionResolve, rest ? TAAU_REST : TAAU_MOTION);
  }

  /** Vrai quand la TAAU « mouvement net » tourne avec ses réglages du repos (caméra immobile). */
  get taauAtRest(): boolean { return this.taauRest === true; }

  render(): void {
    if (!this.flags) this.configure(IMAGE_FLAGS_OFF);
    if (this.scaleDirty) this.applyScale();
    if (this.fastBloomNode) {
      this.fastBloomNode.strength = this.bloomStrength.value as number;
      this.fastBloomNode.radius = this.bloomRadius.value as number;
      this.fastBloomNode.threshold = this.bloomThreshold.value as number;
    }
    if (this.motionBlurNode) {
      const s = this.motionScale.value as number;
      this.motionBlurNode.objectAmount = s;
      this.motionBlurNode.cameraRotationAmount = s;
      this.motionBlurNode.cameraTranslationAmount = s;
    }
    if (this.aoNode) {
      this.aoNode.radius = this.aoRadius;
      this.aoNode.intensity = this.aoIntensity;
    }
    if (this.motionResolve) this.updateTaauRest();
    if (this.sdfgiOn) this.sdfgiStage?.update();
    this.reflections?.beforeRender();
    this.subsurface?.tick();
    if (this.flags!.godrays) this.shafts?.update();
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
    if (this.reflections?.render) this.reflections.render(() => this.pipeline.render());
    else this.pipeline.render();
  }

  /** Décalage nul : à appeler pour tout rendu direct (le verre lit alors le décor sans compensation). */
  reset(): void { glassJitterUV.value.set(0, 0); }

  dispose(): void {
    this.reflections?.dispose();
    this.reflections = null;
    for (const n of this.owned) n.dispose?.();
    this.owned = [];
    // RenderPipeline.dispose ne libère que le matériau du quad : la passe de scène (et sa cible MRT) est à nous.
    this.scenePass.dispose();
    this.dirtTexture?.dispose();
    this.dirtTexture = null;
    this.shafts?.dispose();
    this.shafts = null;
    this.depthPass?.dispose();
    this.depthPass = null;
    this.sdfgiStage?.dispose();
    this.sdfgiStage = null;
    this.pipeline.dispose();
  }
}
