// Scène de la page typo (C19) : cartes volantes, caméra fixe face au plan du texte, pipeline d'image (TRAA, profondeur
// de champ, flou de mouvement, aberration liée au flou, bloom léger). Partagée par la page, les tests et le banc.
import { Scene, PerspectiveCamera, Color, CanvasTexture, LinearMipmapLinearFilter, SRGBColorSpace, Mesh, type WebGPURenderer } from 'three/webgpu';
import { ImagePipeline, type ImageFlags } from '../render/pipeline.js';
import { TypeCards, makeFlatText } from './TypeCards.js';
import { layoutSequence, planeHeight, PLANE_WIDTH, type CardData, type SequenceSpec } from './sequences.js';
import { rasterizeBlock } from './glyphTexture.js';

/** Étages de la page : tout actif (pas de réflexions d'écran : le texte n'a pas de métal, et FXC refuse le SSR). */
export const TYPE_FLAGS: ImageFlags = { ssr: false, traa: true, dof: true, bloom: true, motionBlur: true, chroma: true };

/** Pas de temps de la vitesse (s) : la frame précédente est supposée à 1/60 s. */
export const PREV_DT = 1 / 60;

/** Champ vertical (degrés) et marge autour du texte pour le cadrage. */
const FOV_Y = 30;
const MARGIN = 1.15;

interface Loaded {
  spec: SequenceSpec;
  count: number;
  tex: CanvasTexture;
  W: number;
  H: number;
  cards: CardData[];
}

export class TypeStage {
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera(FOV_Y, 1, 0.1, 100);
  readonly cards = new TypeCards();
  readonly image: ImagePipeline;
  /** Plan unique du texte (référence de T71), absent de la scène tant qu'il n'est pas demandé. */
  private flat: Mesh | null = null;
  private loaded: Loaded | null = null;
  /** Texture du texte par séquence (une seule par séquence : le nombre de cartes ne change pas le texte). */
  private readonly texts = new Map<string, { tex: CanvasTexture; W: number; H: number }>();
  private readonly bg = new Color();
  /** Distance caméra → plan (mise au point) : fixe, la caméra ne bouge pas. */
  distance = 5;

  constructor(private readonly renderer: WebGPURenderer, private readonly web: boolean) {
    this.scene.add(this.cards.mesh);
    this.scene.background = this.bg.set('#000000');
    this.image = new ImagePipeline(renderer, this.scene, this.camera);
    // Halo léger : seules les zones très claires (texte blanc sur noir) débordent.
    this.image.bloomStrength.value = 0.12;
    this.image.bloomThreshold.value = 1.2;
  }

  /** Séquence chargée (texte, cartes), ou null. */
  get current(): Loaded | null { return this.loaded; }

  /**
   * Charge une séquence : rendu du texte (canevas 2D), découpage en `count` cartes, installation sur le maillage. Le
   * résultat est gardé en cache par séquence et nombre de cartes.
   */
  load(spec: SequenceSpec, count: number = spec.cards): Loaded {
    let T = this.texts.get(spec.id);
    if (!T) {
      const r = rasterizeBlock(spec.block, this.web);
      const tex = new CanvasTexture(r.canvas);
      tex.colorSpace = SRGBColorSpace;
      tex.generateMipmaps = true;
      tex.minFilter = LinearMipmapLinearFilter;
      tex.anisotropy = this.renderer.getMaxAnisotropy();
      tex.needsUpdate = true;
      T = { tex, W: r.width, H: r.height };
      this.texts.set(spec.id, T);
    }
    const cards = layoutSequence(spec, T.W, T.H, count);
    const L: Loaded = { spec, count: cards.length, tex: T.tex, W: T.W, H: T.H, cards };
    this.loaded = L;
    this.cards.u.ink.value.set(spec.block.ink);
    this.cards.setCards(L.cards, L.tex);
    // Le plan unique suit le rapport d'aspect de la séquence : retiré, il sera refait au besoin (showFlat).
    if (this.flat) { this.scene.remove(this.flat); this.flat.geometry.dispose(); this.flat = null; }
    this.frame(L);
    return L;
  }

  /** Cadrage : caméra face au plan, à la distance qui laisse le texte entier (marge MARGIN) dans le cadre. */
  private frame(L: Loaded): void {
    const aspect = this.camera.aspect || 1;
    const hHalf = Math.atan(Math.tan((FOV_Y * Math.PI / 180) / 2) * aspect);
    const halfW = (PLANE_WIDTH / 2) * MARGIN;
    const halfH = (planeHeight(L.W, L.H) / 2) * MARGIN;
    const dW = halfW / Math.tan(hHalf);
    const dH = halfH / Math.tan((FOV_Y * Math.PI / 180) / 2);
    this.distance = Math.max(dW, dH);
    this.camera.position.set(0, 0, this.distance);
    this.camera.lookAt(0, 0, 0);
    this.camera.updateMatrixWorld();
    // Mise au point sur le plan du texte (la caméra ne bouge pas : la distance est constante).
    this.image.dofFocus.value = this.distance;
  }

  /** Dimensionne la caméra au canevas (appelé à chaque changement de taille). */
  resize(width: number, height: number): void {
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    if (this.loaded) this.frame(this.loaded);
  }

  /** Temps local de la séquence (s) : positions des cartes et vitesse (la frame précédente est à t − 1/60 s). */
  setTime(t: number): void {
    this.cards.u.time.value = t;
    this.cards.u.prevTime.value = Math.max(0, t - PREV_DT);
  }

  /** Fondu de la séquence : 0 = fond et encre noirs, 1 = pleine intensité. Le fond suit la teinte de la séquence. */
  setFade(k: number): void {
    this.cards.u.fade.value = k;
    if (this.loaded) this.scene.background = this.bg.set(this.loaded.spec.bg).multiplyScalar(k);
  }

  /** Plan unique du texte (T71) : présent dans la scène, cartes masquées. Sans argument : retire le plan. */
  showFlat(on: boolean): void {
    if (on) {
      if (!this.loaded) throw new Error('aucune séquence chargée');
      if (!this.flat) {
        this.flat = makeFlatText(this.loaded.tex, planeHeight(this.loaded.W, this.loaded.H), this.cards.u.ink);
        this.scene.add(this.flat);
      }
      this.flat.visible = true;
      this.cards.mesh.visible = false;
    } else {
      if (this.flat) this.flat.visible = false;
      this.cards.mesh.visible = true;
    }
  }

  /** Une frame à l'écran : pipeline d'image (étages de TYPE_FLAGS) ou rendu direct. `pipeline` faux = direct. */
  render(pipeline: boolean): void {
    if (pipeline) { this.image.configure(TYPE_FLAGS); this.image.render(); }
    else { this.image.reset(); this.renderer.render(this.scene, this.camera); }
  }

  dispose(): void {
    for (const T of this.texts.values()) T.tex.dispose();
    this.texts.clear();
    this.cards.dispose();
    this.image.dispose();
  }
}
