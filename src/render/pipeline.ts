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
import { RenderPipeline, Vector2, type WebGPURenderer, type Scene, type Camera, type Node, type Object3D } from 'three/webgpu';
import {
  pass, mrt, output, velocity, normalView, materialMetalness, materialRoughness, vec4, uniform, convertToTexture, renderGroup,
} from 'three/tsl';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { dof } from 'three/addons/tsl/display/DepthOfFieldNode.js';
import { ssr } from 'three/addons/tsl/display/SSRNode.js';
import { glassJitterUV } from '../glass/uniforms.js';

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
}

export const IMAGE_FLAGS_OFF: Readonly<ImageFlags> = { ssr: false, traa: false, dof: false, bloom: false };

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
  /** Distance de mise au point (unités monde, le long de l'axe de vue). */
  readonly dofFocus = uniform(4).setGroup(renderGroup);
  /** Distance sur laquelle le flou passe de 0 à plein (unités monde). */
  readonly dofFocalLength = uniform(0.6).setGroup(renderGroup);
  /** Ouverture : échelle du disque de flou (bokehScale). */
  readonly dofAperture = uniform(4).setGroup(renderGroup);
  /** Compensation du décalage TRAA dans le verre. false = décalage forcé à 0 (mesure de référence, T58). */
  jitter = true;
  private flags: ImageFlags | null = null;
  private traaNode: TraaInternals | null = null;
  private owned: Disposable[] = [];
  private readonly size = new Vector2();

  constructor(private readonly renderer: WebGPURenderer, private readonly scene: Scene, private readonly camera: Camera) {
    this.scenePass = pass(scene, camera);
    // Normale et métal/rugosité en HalfFloat (format par défaut de PassNode) : pas d'encodage RG16.
    this.scenePass.setMRT(mrt({
      output,
      normal: vec4(normalView, 1.0),
      velocity,
      metalrough: vec4(materialMetalness, materialRoughness, 0.0, 1.0),
    }));
    this.pipeline = new RenderPipeline(renderer, vec4(0.0, 0.0, 1.0, 1.0));
  }

  /**
   * Reconstruit le graphe si les étages changent (sinon ne fait rien). Après reconstruction, `ready` est faux jusqu'à
   * `prepare()` : la compilation asynchrone des pipelines n'est pas finie, et une frame dessinée avant est noire
   * (mesuré : 2 à 4 frames à 0, cause identifiée, voir README). Le lab rend alors en direct pendant la compilation.
   */
  configure(flags: ImageFlags): void {
    const f = this.flags;
    if (f && f.ssr === flags.ssr && f.traa === flags.traa && f.dof === flags.dof && f.bloom === flags.bloom) return;
    this.flags = { ...flags };
    this.build(this.flags);
  }

  /** Sortie avant tone mapping (tests en linéaire) ou avec (affichage). */
  setOutputTransform(on: boolean): void {
    if (this.pipeline.outputColorTransform === on) return;
    this.pipeline.outputColorTransform = on;
    this.pipeline.needsUpdate = true;
    this.compiled = false;
  }

  private compiled = false;
  private compiling: Promise<void> | null = null;

  /** Vrai quand le graphe courant est compilé (rendu possible sans frame noire). */
  get ready(): boolean { return this.compiled; }

  /**
   * Compile le quad de sortie (et, par ses dépendances, les nœuds du graphe) avant le premier rendu. Mesuré : sans
   * cette attente, les frames suivant une reconfiguration sont noires ; avec `compileAsync(quad)` ou une attente de
   * 400 ms, il n'y en a plus. Renvoie une promesse résolue quand le graphe est prêt.
   */
  prepare(): Promise<void> {
    if (this.compiled) return Promise.resolve();
    // Champ privé de RenderPipeline (r186) : quad plein écran qui exécute la sortie.
    const quad = (this.pipeline as unknown as { _quadMesh: Object3D })._quadMesh;
    this.compiling ??= this.renderer.compileAsync(quad, this.camera).then(() => {
      this.compiled = true;
      this.compiling = null;
    });
    return this.compiling;
  }

  private build(f: ImageFlags): void {
    for (const n of this.owned) n.dispose?.();
    this.owned = [];
    const sp = this.scenePass;
    const color = sp.getTextureNode('output');
    const depth = sp.getTextureNode('depth');
    let node: Node<'vec4'> = color;

    if (f.ssr) {
      const mr = sp.getTextureNode('metalrough');
      // reflectNonMetals = false (défaut de SSRNode) : seuls les métaux (metalness > 0) sont tracés. Le verre est
      // diélectrique, donc masqué. Le socle (diélectrique) ne reçoit pas de réflexion d'écran.
      // La normale est lue par texture (SSRNode lit `.rgb` et échantillonne la texture) : passer le TextureNode.
      const normalTex = sp.getTextureNode('normal') as unknown as Node<'vec3'>;
      const s = ssr(color, depth, normalTex, { camera: this.camera, metalnessNode: mr.r, roughnessNode: mr.g });
      this.owned.push(s);
      node = color.add(s.rgb);
    }

    this.traaNode = null;
    if (f.traa) {
      const t = traa(node, depth, sp.getTextureNode('velocity'), this.camera) as unknown as TraaInternals;
      this.owned.push(t);
      this.traaNode = t;
      node = t.getTextureNode();
    }

    if (f.dof) {
      const d = dof(node, sp.getViewZNode(), this.dofFocus, this.dofFocalLength, this.dofAperture);
      this.owned.push(d);
      // DepthOfFieldNode est un TempNode vec4 ; ses typings r186 ne l'exposent pas comme Node<'vec4'>.
      node = d as unknown as Node<'vec4'>;
    }

    if (f.bloom) {
      const src = convertToTexture(node);
      const b = bloom(src, this.bloomStrength, this.bloomRadius, this.bloomThreshold);
      this.owned.push(b);
      node = src.add(b);
    }

    this.pipeline.outputNode = node;
    this.pipeline.needsUpdate = true;
    this.compiled = false;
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
    const [x, y] = this.jitter ? this.jitterUV() : [0, 0];
    glassJitterUV.value.set(x, y);
    this.pipeline.render();
  }

  /** Décalage nul : à appeler pour tout rendu direct (le verre lit alors le décor sans compensation). */
  reset(): void { glassJitterUV.value.set(0, 0); }

  dispose(): void {
    for (const n of this.owned) n.dispose?.();
    this.owned = [];
    this.pipeline.dispose();
  }
}
