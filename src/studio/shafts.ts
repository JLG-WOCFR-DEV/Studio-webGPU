// Rayons de lumière du Studio : ce que la scène ajoute à l'étage `godrays` du pipeline (src/render/lightShafts.ts).
//
// - Poussière en suspension : des grains (sprites instanciés, ≤ MAX_MOTES) flottent lentement dans une boîte autour de
//   l'objet. Ils ne s'allument que dans la lumière du soleil (même carte d'ombre que les rayons) et scintillent face
//   à lui (phase de Henyey-Greenstein, rotation des paillettes). Hors du faisceau, ils sont invisibles, comme dans une
//   pièce réelle. Mouvement calculé dans le shader à partir du temps simulé : aucun coût CPU par grain.
// - Cache (« gobo », ou cucoloris des plateaux photo) : une plaque percée tenue entre le soleil et l'objet, qui suit
//   sa direction. Elle découpe la lumière en faisceaux (fenêtre, store, feuillage) et dessine leur motif sur le décor.
//   Elle n'est rendue que dans la carte d'ombre (couche GOBO_LAYER, ajoutée à la caméra d'ombre seule) : la caméra ne
//   la voit pas. Les caustiques ont leurs propres cartes et ne la voient pas non plus.
//
// Les grains sont additifs, sans écriture de profondeur, sur leur propre couche (DUST_LAYER, activée sur la caméra de la
// page) : hors des passes de caustiques. Dans la passe MRT, ils n'écrivent que la couleur (alpha nul sur les autres sorties).
import {
  AdditiveBlending, DoubleSide, Mesh, MeshBasicNodeMaterial, Path, Shape, ShapeGeometry, Sprite, SpriteNodeMaterial, Vector3,
  type Camera, type DirectionalLight, type Scene,
} from 'three/webgpu';
import {
  Fn, float, vec2, vec3, vec4, uniform, hash, instanceIndex, uv, sin, mod, smoothstep, varying, cameraPosition, dot,
  reference, mrt, lightShadowMatrix, renderGroup, min, step,
} from 'three/tsl';
import { LiveShadowMap } from '../render/lightShafts.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
type T = any;

/** Couche du cache : vue par la caméra d'ombre du soleil seulement. */
export const GOBO_LAYER = 29;
/** Couche de la poussière : vue par la caméra de la page, pas par les caméras des caustiques. */
export const DUST_LAYER = 28;
const MAX_MOTES = 4000;

export type GoboId = 'aucun' | 'fenetre' | 'store' | 'feuillage';
export const GOBOS: readonly { id: GoboId; label: string }[] = [
  { id: 'aucun', label: 'Aucun' }, { id: 'fenetre', label: 'Fenêtre' }, { id: 'store', label: 'Store' }, { id: 'feuillage', label: 'Feuillage' },
];

export interface ShaftSettings {
  /** Poussière : part des grains affichés (0 = aucune, 1 = MAX_MOTES). */
  dust: number;
  /** Taille des grains (×). */
  dustSize: number;
  /** Éclat des grains (×). */
  dustBrightness: number;
  /** Vitesse de la dérive (×). */
  dustSpeed: number;
  gobo: GoboId;
}
export const SHAFT_DEFAULTS: Readonly<ShaftSettings> = { dust: 0.22, dustSize: 0.6, dustBrightness: 0.7, dustSpeed: 1, gobo: 'fenetre' };

/** Plaque du cache (unités de scène) : plus large que la boîte d'ombre du Studio (6,4), percée au centre. */
const GOBO_SIZE = 9;
/** Distance du cache au centre de l'objet, vers le soleil (dans la boîte d'ombre : near = 1 à 8 unités du soleil). */
const GOBO_DISTANCE = 3;

const rect = (x: number, y: number, w: number, h: number): Path => {
  const p = new Path();
  p.moveTo(x, y); p.lineTo(x, y + h); p.lineTo(x + w, y + h); p.lineTo(x + w, y); p.closePath();
  return p;
};

/** Contour plein du cache et ses ouvertures (repère du cache : x à droite, y en haut, centré sur l'axe de la lumière). */
function goboShape(id: Exclude<GoboId, 'aucun'>): Shape {
  const s = GOBO_SIZE / 2;
  const shape = new Shape();
  shape.moveTo(-s, -s); shape.lineTo(s, -s); shape.lineTo(s, s); shape.lineTo(-s, s); shape.closePath();
  if (id === 'fenetre') {
    // Deux croisées côte à côte (≈ 2 × 1,3 unités), quatre carreaux chacune, séparées par un trumeau.
    const pane = 0.42, ph = 0.63, bar = 0.05, gap = 0.22, win = 2 * pane + bar;
    for (const cx of [-(win + gap) / 2, (win + gap) / 2]) {
      for (const px of [cx - bar / 2 - pane, cx + bar / 2]) {
        for (const py of [-bar / 2 - ph, bar / 2]) shape.holes.push(rect(px, py, pane, ph));
      }
    }
  } else if (id === 'store') {
    // Store vénitien : lames horizontales de 0,08, interstices de 0,06, sur 2,2 × 2,2.
    const w = 2.2, slat = 0.08, gap = 0.06;
    for (let y = -1.1; y + gap <= 1.1; y += slat + gap) shape.holes.push(rect(-w / 2, y, w, gap));
  } else {
    // Feuillage : trouées rondes de tailles mêlées (graine fixe), plus serrées au centre.
    let seed = 7;
    const rnd = (): number => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
    const holes: [number, number, number][] = [];
    for (let k = 0; holes.length < 70 && k < 4000; k++) {
      const a = rnd() * Math.PI * 2, d = Math.sqrt(rnd()) * 1.7, r = 0.03 + rnd() * rnd() * 0.16;
      const x = Math.cos(a) * d, y = Math.sin(a) * d;
      if (holes.every(([hx, hy, hr]) => Math.hypot(hx - x, hy - y) > hr + r + 0.03)) holes.push([x, y, r]);
    }
    for (const [x, y, r] of holes) { const p = new Path(); p.absarc(x, y, r, 0, Math.PI * 2, true); shape.holes.push(p); }
  }
  return shape;
}

export class LightShaftSet {
  readonly dust: Sprite;
  private readonly gobo: Mesh;
  private readonly goboMaterial = new MeshBasicNodeMaterial({ color: 0x000000, side: DoubleSide });
  private readonly dustMaterial: SpriteNodeMaterial;
  private readonly shadow: LiveShadowMap;
  private readonly time = uniform(0).setGroup(renderGroup);
  private readonly size = uniform(1).setGroup(renderGroup);
  private readonly brightness = uniform(1).setGroup(renderGroup);
  private readonly toLight = uniform(new Vector3(0, 1, 0)).setGroup(renderGroup);
  private readonly lastDir = new Vector3();
  private settings: ShaftSettings = { ...SHAFT_DEFAULTS };
  private goboId: GoboId | null = null;

  /**
   * `focus` : centre de l'objet (le cache vise ce point) ; boîte de la poussière en monde (min, max).
   * `camera` : caméra de la page (reçoit la couche de la poussière).
   */
  constructor(scene: Scene, private readonly light: DirectionalLight, private readonly camera: Camera,
    private readonly focus: Vector3, box: { min: Vector3; max: Vector3 }) {
    this.shadow = new LiveShadowMap(light);

    // ---------------------------------------------------------------- poussière
    const m = new SpriteNodeMaterial({ transparent: true, depthWrite: false, blending: AdditiveBlending });
    const bMin: T = vec3(box.min.x, box.min.y, box.min.z), bSize: T = vec3(box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z);
    const id = instanceIndex;
    const h = (k: number): T => hash(id.add(k * 7919));
    const t = this.time;
    // Dérive : deux sinusoïdes par axe (périodes de 20 à 60 s), descente ou montée lente, rebouclée dans la boîte.
    const rel: T = vec3(h(1), h(2), h(3)).mul(bSize);
    const wob = (a: number, b: number, amp: number): T => sin(t.mul(h(a).mul(0.2).add(0.1)).add(h(b).mul(6.283)))
      .mul(amp).add(sin(t.mul(h(b).mul(0.35).add(0.15)).add(h(a).mul(6.283))).mul(amp * 0.45));
    const fall = h(4).sub(0.62).mul(0.035);
    const ry: T = mod(rel.y.add(t.mul(fall)).add(wob(5, 6, 0.04)), bSize.y);
    const local = vec3(mod(rel.x.add(wob(7, 8, 0.12)), bSize.x), ry, mod(rel.z.add(wob(9, 10, 0.12)), bSize.z));
    const world = bMin.add(local);
    m.positionNode = world;
    // Tailles mêlées : beaucoup de grains fins, quelques gros (fibres, paillettes).
    const grain = h(11).pow(3).mul(2.2).add(0.6).mul(0.006).mul(this.size);
    m.scaleNode = vec2(grain, grain);
    const pW: T = varying(world);
    const fadeBox = (v: T, s: T): T => smoothstep(0, 0.12, min(v.div(s), v.div(s).oneMinus()));
    // Un grain tout près de l'objectif ferait une grosse tache floue : il s'efface à l'approche de la caméra.
    const fade: T = varying(fadeBox(local.x, bSize.x).mul(fadeBox(local.y, bSize.y)).mul(fadeBox(local.z, bSize.z)).mul(smoothstep(0.4, 1.2, world.sub(cameraPosition).length())));
    const twinkle: T = varying(sin(t.mul(h(12).mul(3).add(0.5)).add(h(13).mul(6.283))).mul(0.5).add(0.5).pow(2).mul(0.85).add(0.15));
    const lit = Fn(() => {
      const c = (lightShadowMatrix(light) as T).mul(vec4(pW, 1)).xyz;
      const inside = step(0, c.x).mul(step(c.x, 1)).mul(step(0, c.y)).mul(step(c.y, 1)).mul(step(c.z, 1));
      return this.shadow.compareAt(c).mul(inside);
    });
    const g = float(0.6), view = pW.sub(cameraPosition).normalize();
    const phase = float(1 - 0.36).div(float(1.36).sub(g.mul(2).mul(dot(view, this.toLight))).max(1e-3).pow(1.5));
    const r = uv().sub(0.5).length().mul(2);
    const disc = smoothstep(1, 0, r).pow(2);
    const sun: T = reference('color', 'color', light).setGroup(renderGroup).mul(reference('intensity', 'float', light).setGroup(renderGroup));
    m.colorNode = vec4(sun.mul(lit()).mul(phase.min(6)).mul(twinkle).mul(fade).mul(this.brightness), 1);
    m.opacityNode = disc;
    // Passe MRT : couleur seulement (alpha nul, mélange additif) ; normale, vitesse et métal intacts.
    m.mrtNode = mrt({ normal: vec4(0), velocity: vec4(0), metalrough: vec4(0) });
    this.dustMaterial = m;
    this.dust = new Sprite(m);
    this.dust.name = 'poussiere';
    this.dust.count = 0;
    this.dust.frustumCulled = false;
    this.dust.layers.set(DUST_LAYER);
    this.dust.renderOrder = 2;
    camera.layers.enable(DUST_LAYER);
    scene.add(this.dust);

    // ---------------------------------------------------------------- cache
    this.gobo = new Mesh(new ShapeGeometry(goboShape('fenetre')), this.goboMaterial);
    this.gobo.name = 'cache-lumiere';
    this.gobo.castShadow = true;
    this.gobo.layers.set(GOBO_LAYER);
    this.gobo.visible = false;
    scene.add(this.gobo);
    this.apply();
  }

  get(): ShaftSettings { return { ...this.settings }; }

  /** Profondeur (carte d'ombre, 0–1) du plan du cache, 0 sans cache : début du milieu des rayons (LightShafts.mediumStart). */
  get mediumStart(): number {
    if (!this.gobo.visible) return 0;
    const L = this.light, cam = L.shadow.camera;
    const d = this.lastDir.dot(this._v.copy(L.position).sub(this.gobo.position));
    return Math.min(1, Math.max(0, (d - cam.near) / (cam.far - cam.near)));
  }
  private readonly _v = new Vector3();

  set(patch: Partial<ShaftSettings>): void {
    this.settings = { ...this.settings, ...patch };
    this.apply();
  }

  /** Les rayons de l'image sont-ils actifs ? Sans eux, la poussière et le cache restent éteints. */
  enabled = false;

  setEnabled(on: boolean): void {
    if (on === this.enabled) return;
    this.enabled = on;
    this.apply();
  }

  private apply(): void {
    const S = this.settings, on = this.enabled;
    this.dust.count = on ? Math.round(MAX_MOTES * Math.min(1, Math.max(0, S.dust))) : 0;
    this.dust.visible = this.dust.count > 0;
    this.size.value = S.dustSize;
    this.brightness.value = S.dustBrightness;
    const gobo = on ? S.gobo : 'aucun';
    if (gobo !== this.goboId) {
      if (gobo !== 'aucun') {
        this.gobo.geometry.dispose();
        this.gobo.geometry = new ShapeGeometry(goboShape(gobo), 24);
      }
      this.gobo.visible = gobo !== 'aucun';
      // La caméra d'ombre garde son propre masque seulement avec le cache (sinon three y copie celui de la caméra rendue).
      if (this.gobo.visible) this.light.shadow.camera.layers.enable(GOBO_LAYER);
      else this.light.shadow.camera.layers.disable(GOBO_LAYER);
      this.goboId = gobo;
      this.lastDir.set(0, 0, 0);
      this.light.shadow.needsUpdate = true;
    }
  }

  /** Une fois par pas simulé : temps de la poussière, cache aligné sur le soleil. */
  update(dt: number): void {
    this.time.value = (this.time.value as number) + dt * this.settings.dustSpeed;
    const dir = (this.toLight.value as Vector3).copy(this.light.position).sub(this.light.target.position).normalize();
    if (this.gobo.visible && dir.distanceToSquared(this.lastDir) > 1e-10) {
      this.lastDir.copy(dir);
      this.gobo.position.copy(this.focus).addScaledVector(dir, GOBO_DISTANCE);
      // Plaque face au soleil, son « haut » vers le zénith (soleil presque vertical : vers −z).
      this.gobo.up.set(0, 1, 0);
      if (Math.abs(dir.y) > 0.98) this.gobo.up.set(0, 0, -1);
      this.gobo.lookAt(this.focus);
      this.gobo.updateMatrixWorld();
      this.light.shadow.needsUpdate = true;
    }
    this.shadow.update();
  }

  dispose(): void {
    this.dust.removeFromParent();
    this.gobo.removeFromParent();
    this.camera.layers.disable(DUST_LAYER);
    this.light.shadow.camera.layers.disable(GOBO_LAYER);
    this.dustMaterial.dispose();
    this.goboMaterial.dispose();
    this.gobo.geometry.dispose();
    this.shadow.dispose();
  }
}
