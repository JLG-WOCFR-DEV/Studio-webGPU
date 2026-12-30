// Miroir plan du dessus d'un support : piédestal des décors, ou socle du décor « studio ».
//
// Les réflexions d'écran (SSR) ne connaissent que l'image de la caméra. Sous un objet fin (verres de lunettes), le
// dessus du support doit refléter son dessous, que la caméra ne voit jamais : les rayons des SSR passaient derrière
// les verres et prenaient la monture ou le liseré clair pour le reflet (taches grises que le lancer de rayons n'a pas).
//
// Ici, l'objet est rendu une seconde fois par une caméra symétrique au plan du dessus (ReflectorNode de three, mis à
// jour à la main avant chaque image, une seule fois), dans une cible sans fond : son alpha dit où l'objet couvre le
// reflet. Le matériau du support remplace, sur ce dessus et sous l'objet seulement, la part réfléchie de sa couleur
// par celle du miroir (Fresnel de Schlick : teinte du métal, plus le vernis), floutée selon sa rugosité par les
// mipmaps de la cible et déplacée par la pente de sa normale (film d'eau). Le décor reste reflété par l'environnement,
// comme avant, et le dessus sort des SSR.
//
// Le verre custom lit une capture de ce qu'il y a derrière lui, faite pour une caméra : `camera()` donne la caméra du
// miroir, pour laquelle l'appelant refait cette capture avant `update()` (sinon le verre reflété montrerait l'arrière-plan
// de la vue principale). Cette caméra a la pose de l'image précédente : un retard d'une image pendant un mouvement.
import { Color, Vector3, type Camera, type Mesh, type MeshPhysicalNodeMaterial, type Object3D, type Scene, type Texture, type WebGPURenderer } from 'three/webgpu';
import {
  dot, float, materialClearcoat, materialClearcoatRoughness, materialColor, materialMetalness, materialRoughness, mix, mrt,
  normalView, normalWorld, output, positionView, positionWorld, reflector, smoothstep, texture, uniform, vec2, vec3, vec4,
} from 'three/tsl';
import { polarizedReflection } from '../render/polarizer.js';

/** Calque des objets rendus dans le miroir (libre : 28 poussière, 29 captures et caustiques, 30 arrière-plan seul). */
export const MIRROR_LAYER = 27;
/** Rugosité du reflet au-delà de laquelle le dessus n'est pas traité en miroir (reflet trop diffus pour valoir une passe). */
export const MIRROR_MAX_ROUGHNESS = 0.3;
/** Niveaux de mipmap par unité de rugosité : 0,22 (or poli) ≈ 1,8 niveau, un reflet légèrement adouci. */
const LOD_PER_ROUGHNESS = 8;
/** Décalage du reflet (part de l'écran) par unité de pente horizontale de la normale : ondes du film d'eau. */
const SLOPE_SHIFT = 0.04;

/** Rugosité du reflet : celle du vernis dès qu'il couvre (laques), sinon celle de la matière. */
function reflectRoughness(m: MeshPhysicalNodeMaterial): number {
  return m.clearcoat >= 0.5 ? m.clearcoatRoughness : m.roughness;
}

export class PedestalMirror {
  private readonly material: MeshPhysicalNodeMaterial;
  private readonly node: ReturnType<typeof reflector>;
  private readonly sample: { value: Texture };
  private readonly on = uniform(1);
  private readonly clear = new Color();

  /**
   * `topY` : hauteur (monde) du dessus. `gate` : condition supplémentaire (réglage de l'image) ; sans elle, le miroir
   * suit seulement la rugosité de la matière, qui peut changer (plaques du socle).
   * `samples` : MSAA de la cible miroir (1 = sans MSAA, 4 = MSAA 4x).
   */
  constructor(support: Mesh, topY: number, private readonly gate: () => boolean = () => true, samples: 1 | 4 = 4) {
    this.node = reflector({ resolutionScale: 0.5, generateMipmaps: true, bounces: false, samples: samples > 1 ? samples : 0 });
    const sample = texture(this.node.value, this.node.uvNode as never);
    this.sample = sample;
    this.material = support.material as MeshPhysicalNodeMaterial;
    const target = this.node.target;
    target.rotation.x = -Math.PI / 2;
    support.updateWorldMatrix(true, false);
    target.position.copy(support.worldToLocal(new Vector3(0, topY, 0)));
    support.add(target);

    const coat = materialClearcoat.clamp(0, 1);
    const rough = mix(materialRoughness, materialClearcoatRoughness, coat.greaterThanEqual(0.5).select(float(1), float(0)));
    const screen = this.node.uvNode as unknown as ReturnType<typeof vec2>;
    const seen = sample.sample(screen.add(normalWorld.xz.mul(SLOPE_SHIFT))).level(rough.mul(LOD_PER_ROUGHNESS));
    // Dessus seulement : face horizontale, à sa hauteur (les arêtes arrondies gardent l'environnement).
    const top = smoothstep(0.96, 0.995, normalWorld.y).mul(smoothstep(topY - 0.002, topY - 0.0005, positionWorld.y)).mul(this.on);
    const cosV = dot(normalView, positionView.normalize().negate()).clamp(0, 1);
    const grazing = float(1).sub(cosV).pow(5);
    const f0 = mix(vec3(0.04), materialColor.rgb, materialMetalness);
    const fresnel = f0.add(vec3(1).sub(f0).mul(grazing)).add(coat.mul(float(0.04).add(float(0.96).mul(grazing)))).min(1)
      .mul(mix(polarizedReflection(normalView), 1, materialMetalness.mul(coat.oneMinus())));   // filtre polarisant de l'objectif
    // Cible sans fond : couleur déjà multipliée par la couverture (noir et alpha 0 hors de l'objet, mipmaps compris).
    const cover = seen.a.mul(top);
    const composite = vec4(output.rgb.mul(vec3(1).sub(fresnel.mul(cover))).add(seen.rgb.mul(fresnel).mul(top)), output.a);
    this.material.outputNode = composite;
    // Passe de scène en MRT : la sortie y est la cible `output`, pas `outputNode`. Ailleurs (captures du verre, sans MRT),
    // `mrtNode` remplace aussi `outputNode` : la clé vide vise la cible unique, sans quoi le shader n'a aucune sortie.
    this.material.mrtNode = mrt({ output: composite, '': composite });
    this.material.userData.ssrExclude = top.oneMinus();
    this.material.needsUpdate = true;
  }

  /** Met les maillages visibles de `root` (calque 0) dans le miroir, sauf les matières à transmission de three. */
  include(root: Object3D): void {
    // Dans la cible sans fond du miroir, une transmission three (monture translucide) ne voit que du noir et y ferait un
    // liseré sombre. Le verre custom (transmission propre, `transmission` = 0 côté three) reste.
    root.traverse((o) => {
      const m = (o as Mesh).material as { transmission?: number } | undefined;
      if ((o as Mesh).isMesh && o.layers.isEnabled(0) && !((m?.transmission ?? 0) > 0)) o.layers.enable(MIRROR_LAYER);
    });
  }

  /** Le reflet est-il calculé pour cette image ? (réglage, et dessus assez lisse). */
  get active(): boolean {
    return this.gate() && reflectRoughness(this.material) <= MIRROR_MAX_ROUGHNESS;
  }

  /**
   * Caméra du miroir pour `camera` (pose de l'image précédente) : à donner à la capture du verre avant `update()`. Elle
   * reprend les calques de `camera` : la capture doit voir le décor derrière le verre, pas seulement l'objet.
   */
  camera(camera: Camera): Camera {
    const virtual = this.node.reflector.getVirtualCamera(camera);
    virtual.layers.mask = camera.layers.mask;
    return virtual;
  }

  /** Rend le reflet pour `camera`, avant l'image ; éteint le miroir quand il n'est pas `active`. */
  update(renderer: WebGPURenderer, scene: Scene, camera: Camera): void {
    const active = this.active;
    this.on.value = active ? 1 : 0;
    if (!active) return;
    const base = this.node.reflector;
    base.getVirtualCamera(camera).layers.set(MIRROR_LAYER);
    // Les lumières ne s'appliquent qu'aux caméras qui partagent leur calque.
    scene.traverse((o) => { if ((o as { isLight?: boolean }).isLight) o.layers.enable(MIRROR_LAYER); });
    const background = scene.background;
    const alpha = renderer.getClearAlpha();
    renderer.getClearColor(this.clear);
    scene.background = null;
    renderer.setClearColor(0x000000, 0);
    try {
      base.updateBefore({ renderer, scene, camera, material: this.material } as never);
    } finally {
      scene.background = background;
      renderer.setClearColor(this.clear, alpha);
    }
    this.sample.value = this.node.value;
  }

  dispose(): void {
    this.node.target.removeFromParent();
    this.node.dispose();
  }
}
