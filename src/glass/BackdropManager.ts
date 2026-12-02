import {
  RenderTarget, HalfFloatType, RGBAFormat, LinearFilter, LinearMipmapLinearFilter, NearestFilter, BackSide,
  Vector2, MeshBasicNodeMaterial, GreaterEqualDepth, Color as ThreeColor,
  type WebGPURenderer, type Mesh, type Scene, type Camera, type Color, type Texture, type Material,
} from 'three/webgpu';
import { uniform, mrt, output, vec4, length, positionView, normalWorldGeometry } from 'three/tsl';
import { GlassMaterial, GLASS_DEPTH_OUTPUT } from './GlassMaterial.js';
import { AFTER_GLASS_LAYER, BACKDROP_ONLY_LAYER, CLEAN_CAPTURE_LAYER, GLASS_FAR_LAYER } from './layers.js';
import { glassOptics, octEncode } from './glassOptics.js';

export interface GlassGroupOptions {
  backside: boolean;
  backsideThickness: number;
  backdropResolutionScale: number;
  backsideResolutionScale: number;
  /** null = scene.background. */
  captureBackground: Color | Texture | null;
  /** MSAA des cibles de capture (1 = aucun ; 4 = arêtes agrandies par la réfraction plus lisses, mémoire ×~4 sur les cibles). */
  captureSamples: 1 | 4;
}

export interface BackdropManagerOptions {
  backdropOnlyLayer: number;
  /**
   * Partage de la capture du décor (clean) entre groupes de mêmes réglages (échelle, MSAA, fond).
   * Valide parce que TOUS les verres sont masqués pendant cette capture : l'image est identique pour
   * chaque groupe. Passe le coût de 2G+1 à G+2 rendus (avec passe arrière). false = une capture par groupe.
   */
  shareClean: boolean;
  /**
   * Nombre maximal de niveaux de mip des cibles de capture (0 = chaîne complète). three r185/r186 génère
   * chaque niveau dans une passe de rendu : les petits niveaux coûtent surtout en passes. 8 niveaux
   * = jusqu'à 1/128 de la résolution de capture, suffisant pour la rugosité usuelle. [réglage mesuré]
   */
  maxMipLevels: number;
}

const GROUP_DEFAULTS: GlassGroupOptions = {
  backside: true,
  backsideThickness: 0.5,
  backdropResolutionScale: 0.75,
  backsideResolutionScale: 0.5,
  captureBackground: null,
  captureSamples: 1,
};

const MANAGER_DEFAULTS: BackdropManagerOptions = { backdropOnlyLayer: BACKDROP_ONLY_LAYER, shareClean: true, maxMipLevels: 8 };

function makeTarget(samples: number, count = 1): RenderTarget {
  return new RenderTarget(1, 1, {
    type: HalfFloatType, format: RGBAFormat, generateMipmaps: true, count,
    minFilter: LinearMipmapLinearFilter, magFilter: LinearFilter, depthBuffer: true, samples: samples > 1 ? samples : 0,
  });
}

/**
 * Épaisseur mesurée : la passe arrière écrit, en plus de la couleur, la distance caméra → face arrière
 * dans une 2e attache (MRT). Choix MRT plutôt que l'alpha de la cible couleur : cet alpha est lu par les
 * faces avant (accA → alpha du backdrop → diffuseColor.a) et il est moyenné par la chaîne de mips, alors
 * que la profondeur doit être lue au texel exact, sans mips ni filtrage. Le décor écrit r = 0 (« pas de
 * verre ») ; three r185/r186 efface les attaches MRT secondaires à (0, 0, 0, 1) (r186 : sauf couleur fixée par
 * mrt.setClearColor), donc r > 0 ⇔ face arrière.
 * g = distance caméra → surface visible, décor compris (0 : rien de dessiné, le fond). Les faces avant s'en servent
 * pour rejeter un point de la capture plus proche de la caméra qu'elles : un objet devant le verre (la capsule vue en
 * plongée au-dessus du goulot) ne peut pas être vu à travers lui.
 * MRTNode associe chaque sortie à la texture de MÊME NOM : textures[0] s'appelle donc 'output'.
 */
const BACKSIDE_MRT = mrt({ output, [GLASS_DEPTH_OUTPUT]: vec4(0.0, length(positionView), 0.0, 0.0) });

const fullMipCount = (w: number, h: number) => Math.floor(Math.log2(Math.max(w, h))) + 1;

/**
 * Redimensionne une cible et plafonne sa chaîne de mips. r185/r186 (Textures.getMipLevels) prend
 * `texture.mipmaps.length` comme nombre de niveaux quand ce tableau n'est pas vide ; pour une cible de
 * rendu, ces entrées ne servent qu'à la comptabilité mémoire (Info). Retourne le nombre de niveaux.
 */
function sizeTarget(rt: RenderTarget, w: number, h: number, maxMip: number): number {
  const levels = maxMip > 0 ? Math.min(maxMip, fullMipCount(w, h)) : fullMipCount(w, h);
  const cur = rt.texture.mipmaps.length || fullMipCount(rt.width, rt.height);
  if (rt.width !== w || rt.height !== h || cur !== levels) {
    const sameSize = rt.width === w && rt.height === h;
    // Entrées sans `data` : seules width/height servent (comptabilité mémoire d'Info).
    const mips = maxMip > 0 ? Array.from({ length: levels }, (_, i) => ({ width: Math.max(1, w >> i), height: Math.max(1, h >> i) })) : [];
    rt.texture.mipmaps = mips as unknown as typeof rt.texture.mipmaps;
    // setSize() ne recrée rien si les dimensions sont identiques : on libère pour réallouer avec le bon nombre de niveaux.
    if (sameSize) rt.dispose(); else rt.setSize(w, h);
  }
  return levels;
}

/** Capture du décor sans aucun verre, partagée par les groupes de même clé. */
class CleanCapture {
  readonly target: RenderTarget;
  refs = 0;
  levels = 1;
  constructor(readonly key: string, readonly scale: number, samples: number, readonly background: Color | Texture | null) {
    // 2e attache : distances (g) de la surface visible, lues par les faces arrière pour l'occultation (BACKSIDE_MRT).
    this.target = makeTarget(samples, 2);
    this.target.texture.name = 'output'; // nom imposé par MRTNode (voir BACKSIDE_MRT)
    const depth = this.target.textures[1]!;
    depth.name = GLASS_DEPTH_OUTPUT;
    depth.generateMipmaps = false; depth.minFilter = NearestFilter; depth.magFilter = NearestFilter;
  }
}

/** Un volume de verre et ses captures. Une instance de matériau appartient à un seul groupe. */
export class GlassGroup {
  readonly options: GlassGroupOptions;
  readonly back: GlassMaterial;
  readonly backsideThickness = uniform(GROUP_DEFAULTS.backsideThickness);
  /** Décor sans verre + faces arrière de CE groupe. Lue par les faces avant. Partie d'un seul rendu. */
  readonly backsideTarget: RenderTarget;
  /** @internal */ cleanCapture!: CleanCapture;
  /** @internal */ backsideLevels = 1;
  /** @internal État de la sortie exacte au dernier câblage (changé : recâbler). */ boundExit = false;
  /**
   * Face arrière la plus LOINTAINE (sortie exacte du rayon dans un verre à milieu, glassOptics.ts) : r = distance caméra →
   * face, b et a = sa normale en octaèdre ; 0 = pas de verre. Profondeur inversée (vidée à 0, test ≥), seul ce maillage.
   */
  readonly farTarget: RenderTarget;
  readonly farMaterial: MeshBasicNodeMaterial;

  constructor(readonly mesh: Mesh, readonly front: GlassMaterial, options: Partial<GlassGroupOptions>) {
    this.options = { ...GROUP_DEFAULTS, ...options };
    this.backsideTarget = makeTarget(this.options.captureSamples, 2);
    this.backsideThickness.value = this.options.backsideThickness;
    this.back = new GlassMaterial({ shared: front.glass, thicknessNode: this.backsideThickness, side: BackSide, samples: 1, role: 'back' });
    this.back.name = `${front.name || 'glass'}:back`;
    this.backsideTarget.texture.name = 'output'; // nom imposé par MRTNode (voir BACKSIDE_MRT)
    const depth = this.backsideTarget.textures[1]!;
    depth.name = GLASS_DEPTH_OUTPUT;
    depth.generateMipmaps = false; depth.minFilter = NearestFilter; depth.magFilter = NearestFilter;
    this.farTarget = new RenderTarget(1, 1, {
      type: HalfFloatType, format: RGBAFormat, generateMipmaps: false, minFilter: NearestFilter, magFilter: NearestFilter, depthBuffer: true,
    });
    this.farMaterial = new MeshBasicNodeMaterial({ side: BackSide });
    this.farMaterial.name = `${front.name || 'glass'}:far`;
    this.farMaterial.depthFunc = GreaterEqualDepth;
    const nb = octEncode(normalWorldGeometry);
    this.farMaterial.fragmentNode = vec4(length(positionView), 0.0, nb.x, nb.y);
    mesh.layers.enable(GLASS_FAR_LAYER);
  }

  /** Capture du décor sans aucun verre (éventuellement partagée avec d'autres groupes). */
  get clean(): RenderTarget { return this.cleanCapture.target; }

  /** Câblage des textures lues : fixé, aucune réaffectation par frame. */
  bindTextures(drawingBuffer: Vector2): void {
    const c = this.cleanCapture;
    this.front.backdropRefSize.value.copy(drawingBuffer);
    this.back.backdropRefSize.value.copy(drawingBuffer);
    const useBack = this.options.backside;
    // Sortie exacte du rayon (glassOptics.ts) : les faces avant calculent elles-mêmes la seconde réfraction et lisent le
    // décor sans verre ; la passe arrière ne sert plus qu'à ses distances et normales.
    this.boundExit = (glassOptics.exit.value as number) > 0.5;
    const fr = useBack && !this.boundExit ? this.backsideTarget : c.target;
    this.front.backdropTextureNode.value = fr.texture;
    this.front.backdropSize.value.set(fr.width, fr.height);
    this.front.backdropMipCount.value = fr === this.backsideTarget ? this.backsideLevels : c.levels;
    this.back.backdropTextureNode.value = c.target.texture;
    this.back.backdropSize.value.set(c.target.width, c.target.height);
    this.back.backdropMipCount.value = c.levels;
    const depth = this.backsideTarget.textures[1]!;
    this.front.backsideDepthNode.value = depth;
    this.front.backsideDepthSize.value.set(this.backsideTarget.width, this.backsideTarget.height);
    this.front.backsideDepthEnabled.value = useBack ? 1 : 0;
    // Sortie exacte du rayon : distances du décor sans verre, lues le long du rayon sorti.
    this.front.cleanDepthNode.value = c.target.textures[1]!;
    this.front.cleanSize.value.set(c.target.width, c.target.height);
    this.front.farDepthNode.value = this.farTarget.texture;
    this.front.farSize.value.set(this.farTarget.width, this.farTarget.height);
    // Faces arrière : distances de la capture du décor (occultation seulement).
    this.back.backsideDepthNode.value = c.target.textures[1]!;
    this.back.backsideDepthSize.value.set(c.target.width, c.target.height);
    this.back.backsideDepthEnabled.value = 1;
  }

  /** Attache de profondeur arrière (r = distance caméra → face arrière, 0 = pas de verre ; g = distance de la surface visible). */
  get backsideDepth(): Texture { return this.backsideTarget.textures[1]!; }

  dispose(): void { this.backsideTarget.dispose(); this.back.dispose(); this.farTarget.dispose(); this.farMaterial.dispose(); }
}

/**
 * Graphe par frame (aucune arête entre groupes) :
 *   pour chaque capture clean distincte : décor sans AUCUN verre (+BACKDROP_ONLY)
 *   pour chaque G avec passe arrière    : décor sans aucun verre + faces arrière de G (un seul rendu)
 *   puis l'APPLICATION fait son unique rendu principal.
 */
export class BackdropManager {
  readonly groups: GlassGroup[] = [];
  readonly options: BackdropManagerOptions;
  /** Lab : injecte une erreur après la première mutation d'état (test de restauration). */
  debugFailAfterMutation = false;
  private capturing = false;
  private readonly cleans = new Map<string, CleanCapture>();
  private readonly size = new Vector2(-1, -1);
  private readonly tmp = new Vector2();
  private readonly savedVisible: boolean[] = [];
  private readonly savedMaterial: (Material | Material[])[] = [];
  private readonly activeCleans = new Set<CleanCapture>();
  private readonly clearColor = new ThreeColor();
  private uid = 0;

  constructor(readonly renderer: WebGPURenderer, options: Partial<BackdropManagerOptions> | number = {}) {
    // Compatibilité : l'ancien second argument était le layer BACKDROP_ONLY.
    this.options = { ...MANAGER_DEFAULTS, ...(typeof options === 'number' ? { backdropOnlyLayer: options } : options) };
  }

  get backdropOnlyLayer(): number { return this.options.backdropOnlyLayer; }
  /** Nombre de captures clean distinctes (diagnostic). */
  get cleanCaptureCount(): number { return this.cleans.size; }

  private cleanKey(o: GlassGroupOptions): string {
    if (!this.options.shareClean) return `solo:${++this.uid}`;
    const bg = o.captureBackground === null ? 'scene' : (o.captureBackground as { uuid?: string }).uuid ?? 'bg';
    return `${o.backdropResolutionScale}|${o.captureSamples}|${bg}`;
  }

  private acquireClean(g: GlassGroup): void {
    const key = this.cleanKey(g.options);
    let c = this.cleans.get(key);
    if (!c) { c = new CleanCapture(key, g.options.backdropResolutionScale, g.options.captureSamples, g.options.captureBackground); this.cleans.set(key, c); }
    c.refs++;
    g.cleanCapture = c;
  }

  private releaseClean(g: GlassGroup): void {
    const c = g.cleanCapture;
    if (!c) return;
    if (--c.refs <= 0) { c.target.dispose(); this.cleans.delete(c.key); }
  }

  addGroup(mesh: Mesh, options: Partial<GlassGroupOptions> = {}): GlassGroup {
    const mat = mesh.material;
    if (!(mat instanceof GlassMaterial)) throw new TypeError('addGroup : mesh.material doit être un GlassMaterial');
    if (this.groups.some((g) => g.mesh === mesh)) throw new Error('addGroup : mesh déjà enregistré');
    if (this.groups.some((g) => g.front === mat)) throw new Error('addGroup : une instance de GlassMaterial appartient à un seul groupe (v1)');
    const g = new GlassGroup(mesh, mat, options);
    this.acquireClean(g);
    this.groups.push(g);
    this.size.set(-1, -1); // force le dimensionnement au prochain capture()
    return g;
  }

  setGroupOptions(g: GlassGroup, p: Partial<GlassGroupOptions>): void {
    const rekey = (p.backdropResolutionScale !== undefined && p.backdropResolutionScale !== g.options.backdropResolutionScale)
      || (p.captureBackground !== undefined && p.captureBackground !== g.options.captureBackground);
    if (p.captureSamples !== undefined && p.captureSamples !== g.options.captureSamples) {
      throw new Error('setGroupOptions : captureSamples est fixé à la création du groupe');
    }
    Object.assign(g.options, p);
    if (p.backsideThickness !== undefined) g.backsideThickness.value = p.backsideThickness;
    if (rekey) { this.releaseClean(g); this.acquireClean(g); }
    this.size.set(-1, -1);
  }

  removeGroup(g: GlassGroup): void {
    const i = this.groups.indexOf(g);
    if (i < 0) return;
    this.groups.splice(i, 1);
    g.mesh.material = g.front;
    this.releaseClean(g);
    g.dispose();
  }

  dispose(): void { for (const g of [...this.groups]) this.removeGroup(g); }

  /**
   * Échelle de rendu de la passe qui lit les captures (1 = taille du canevas). Sous suréchantillonnage temporel, la scène
   * est rendue plus petite que le canevas : les captures suivent, leurs échelles propres s'y multiplient. La taille de
   * référence des flous (`backdropRefSize`) reste celle du canevas : l'aspect du verre ne dépend pas de cette échelle.
   */
  setRenderScale(scale: number): void {
    if (scale === this.renderScale) return;
    this.renderScale = scale;
    this.size.set(0, 0);
  }
  private renderScale = 1;

  private ensureSizes(): void {
    const s = this.renderer.getDrawingBufferSize(this.tmp);
    if (s.x === this.size.x && s.y === this.size.y) {
      const exitOn = (glassOptics.exit.value as number) > 0.5;
      for (const g of this.groups) if (g.boundExit !== exitOn) g.bindTextures(s);
      return;
    }
    this.size.copy(s);
    const maxMip = this.options.maxMipLevels, k = this.renderScale;
    for (const c of this.cleans.values()) {
      c.levels = sizeTarget(c.target, Math.max(1, Math.round(s.x * c.scale * k)), Math.max(1, Math.round(s.y * c.scale * k)), maxMip);
    }
    for (const g of this.groups) {
      const sb = g.options.backsideResolutionScale * k;
      g.backsideLevels = sizeTarget(g.backsideTarget, Math.max(1, Math.round(s.x * sb)), Math.max(1, Math.round(s.y * sb)), maxMip);
      g.farTarget.setSize(Math.max(1, Math.round(s.x * sb)), Math.max(1, Math.round(s.y * sb)));
      g.bindTextures(s);
    }
  }

  capture(scene: Scene, camera: Camera): void {
    const it = this.passes(scene, camera, false);
    try { while (!it.next().done) this.renderer.render(scene, camera); } finally { it.return(); }
  }

  /**
   * Compile en asynchrone la scène pour les cibles et le MRT des captures : sans cela, ses pipelines se créent à la
   * première capture, en synchrone (images figées). L'état de chaque passe reste en place jusqu'à la fin de sa
   * compilation (three r186 construit les nœuds, donc lit le MRT, après ses attentes) : à appeler hors de la boucle de
   * rendu (une capture pendant la compilation lève l'erreur d'appel réentrant).
   */
  async compileAsync(scene: Scene, camera: Camera): Promise<void> {
    const it = this.passes(scene, camera, true);
    try { while (!it.next().done) await this.renderer.compileAsync(scene, camera); } finally { it.return(); }
  }

  /**
   * Passes des captures (clean, puis faces arrière de chaque groupe) : chaque étape du générateur met une passe en place
   * (cible, MRT, verres et calques) ; l'appelant la rend ou la compile, puis demande la suivante. État remis à la fin.
   */
  private *passes(scene: Scene, camera: Camera, compiling: boolean): Generator<void, void, void> {
    if (this.capturing) throw new Error('BackdropManager.capture : appel réentrant');
    this.capturing = true;
    const r = this.renderer;
    const groups = this.groups;
    const prevTarget = r.getRenderTarget();
    const prevMask = camera.layers.mask;
    const prevBackground = scene.background;
    const prevMRT = r.getMRT();
    this.savedVisible.length = 0;
    this.savedMaterial.length = 0;
    for (const g of groups) { this.savedVisible.push(g.mesh.visible); this.savedMaterial.push(g.mesh.material); }
    try {
      this.ensureSizes();
      for (const g of groups) g.mesh.visible = false; // TOUS les verres, quel que soit le groupe
      camera.layers.enable(this.options.backdropOnlyLayer);
      camera.layers.disable(AFTER_GLASS_LAYER);
      if (this.debugFailAfterMutation) throw new Error('erreur injectée (test de restauration)');

      // 1. Captures clean : une par clé utilisée par au moins un groupe visible.
      this.activeCleans.clear();
      for (let i = 0; i < groups.length; i++) if (this.savedVisible[i]) this.activeCleans.add(groups[i]!.cleanCapture);
      camera.layers.enable(CLEAN_CAPTURE_LAYER);
      for (const c of this.activeCleans) {
        scene.background = c.background ?? prevBackground;
        r.setRenderTarget(c.target);
        r.setMRT(BACKSIDE_MRT);
        yield; // décor sans verre (+ distances de la surface visible)
        r.setMRT(prevMRT);
      }
      camera.layers.disable(CLEAN_CAPTURE_LAYER);

      // 2. Passes arrière : une par groupe visible, chacune ne voit que ses propres faces arrière.
      for (let i = 0; i < groups.length; i++) {
        const g = groups[i]!;
        if (!this.savedVisible[i] || !g.options.backside) continue;
        g.front.copySurfaceTo(g.back);
        scene.background = g.cleanCapture.background ?? prevBackground;
        g.mesh.material = g.back;
        g.mesh.visible = true;
        r.setRenderTarget(g.backsideTarget);
        r.setMRT(BACKSIDE_MRT);
        yield; // décor + faces arrière de G (+ profondeur arrière) ; mips de la couleur en fin de rendu
        r.setMRT(prevMRT);
        g.mesh.visible = false;
        g.mesh.material = g.front;
      }

      // 3. Face arrière la plus lointaine : verres à milieu (liquide), sortie exacte active. Compilée même inactive (pas de
      //    pipeline créé en synchrone au premier usage). Seul le maillage du groupe (calque dédié), fond vide, profondeur
      //    inversée : le fragment le plus loin gagne.
      const exitOn = (glassOptics.exit.value as number) > 0.5;
      for (let i = 0; i < groups.length; i++) {
        const g = groups[i]!;
        const want = this.savedVisible[i] && exitOn && (g.front.glass.medium.enabled.value as number) > 0.5;
        g.front.farEnabled.value = want ? 1 : 0;
        if (!(want || (compiling && this.savedVisible[i]))) continue;
        // Valeur brute (getClearDepth la renverse sous tampon de profondeur inversé).
        const prevClearDepth = (r as unknown as { _clearDepth: number })._clearDepth, prevClearAlpha = r.getClearAlpha();
        r.getClearColor(this.clearColor);
        const bgNode = (scene as unknown as { backgroundNode?: unknown }).backgroundNode;
        try {
          scene.background = null;
          (scene as unknown as { backgroundNode?: unknown }).backgroundNode = null;
          camera.layers.set(GLASS_FAR_LAYER);
          r.setClearColor(0x000000, 0);
          r.setClearDepth(0);
          g.mesh.material = g.farMaterial;
          g.mesh.visible = true;
          r.setRenderTarget(g.farTarget);
          r.setMRT(null);
          yield; // faces arrière du seul verre, distance et normale de la plus lointaine
        } finally {
          r.setClearDepth(prevClearDepth);
          r.setClearColor(this.clearColor, prevClearAlpha);
          (scene as unknown as { backgroundNode?: unknown }).backgroundNode = bgNode;
          camera.layers.mask = prevMask;
          r.setMRT(prevMRT);
          g.mesh.visible = false;
          g.mesh.material = g.front;
        }
      }
    } finally {
      for (let i = 0; i < groups.length; i++) {
        groups[i]!.mesh.visible = this.savedVisible[i]!;
        groups[i]!.mesh.material = this.savedMaterial[i]!;
      }
      camera.layers.mask = prevMask;
      scene.background = prevBackground;
      r.setMRT(prevMRT);
      r.setRenderTarget(prevTarget);
      this.capturing = false;
    }
  }
}
